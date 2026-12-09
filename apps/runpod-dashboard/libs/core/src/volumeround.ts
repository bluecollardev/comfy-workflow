/**
 * Rounds that already sit on a network volume (docs/ADR-044): Binc's graphs under `comfy-shared/workflows/<round>/<shot>/` on the
 * Shared volume. Everything here READS: it lists by prefix over RunPod's S3 API from this PC (no pod, no spend), asks the round
 * adapter (`brynley-rounds-layout`) what the listing is, and checks a round's models against the volume's model list. It never
 * writes, renames, moves or deletes anything on the volume (Binc's rules: nothing is overwritten; locked shots are never run).
 *
 * Listing speed: a listing of the whole volume pages 1,000 objects per call and takes minutes, so only
 * `comfy-shared/workflows/<round>/` is ever listed, and each round's listing is cached for a minute or two.
 */
import { CoreError, bad } from './errors.js'
import * as governance from './governance.js'
import * as history from './history.js'
import * as imports from './imports.js'
import * as modelsonly from './modelsonly.js'
import * as mounts from './mounts.js'
import * as podpull from './podpull.js'
import * as settings from './settings.js'

export const WORKFLOWS_KEY = 'comfy-shared/workflows'
/** Binc's rules: client-approved shots are never edited or run by us. The adapter says the same; this is the core's own copy, so a replaced adapter cannot unlock one. */
export const LOCKED_SHOTS = new Set(['cgi-042'])
/** Approved graphs live in `<shot>/04_GRAPH/` (area-pipeline): anything under it is locked. */
export const isLockedPath = (p: string): boolean => p.toUpperCase().split('/').includes('04_GRAPH')
/** How long a graph runs when the History has no run to go by. */
export const DEFAULT_SECONDS_PER_GRAPH = 600
export const CACHE_MS = 90_000

export interface VolumeOpts extends podpull.Opts { now?: () => Date; fresh?: boolean; /** a folder under comfy-shared/workflows/ that holds the rounds (`canalv2`); default the ROUNDS_ROOT setting, else none: the rounds sit directly in workflows/ */ root?: string; /** the round adapter that describes a listing; default the ROUNDS_ADAPTER setting, else brynley-rounds-layout */ adapter?: string }
export interface RoundInfo extends imports.RoundDescription { volume_id: string; /** the graphs' paths as the pod's Workflows panel names them, per shot */ by_shot: Record<string, string[]> }

/** The volume a volume source reads when none is named: the Shared volume, else the default one. */
export function defaultVolumeId(): string { const c = mounts.load(); return modelsonly.usable(c.shared_volume_id, c.network_volume_id) }   // never a Models Only one: it has no outputs (docs/ADR-097)

/** A rounds folder as a clean relative path: one or more plain folder names (`canalv2`, `bh/canalv2`), never `..`; '' for none. */
export function cleanRoot(raw: string): string {
  const r = String(raw ?? '').trim().replace(/^\/+|\/+$/g, '')
  if (!r) return ''
  for (const seg of r.split('/')) if (!/^[A-Za-z0-9][\w.-]{0,80}$/.test(seg)) throw bad(`Not a rounds folder: ${r}`)
  return r
}
/** The prefix of the rounds' folder: comfy-shared/workflows, or comfy-shared/workflows/<root>. */
export const workflowsBase = (root = ''): string => { const r = cleanRoot(root); return r ? `${WORKFLOWS_KEY}/${r}` : WORKFLOWS_KEY }
/** The folder a call or the ROUNDS_ROOT setting forces for every round (`canalv2`); undefined when neither does: then each round carries its own folder in its id (`canalv2/<round>`, see roundFolders). */
export const forcedRoot = (opts: { root?: string } = {}): string | undefined => { const v = opts.root ?? (settings.lookup('ROUNDS_ROOT') || undefined); return v === undefined ? undefined : cleanRoot(v) }
/** The folders under workflows/ that the built-in and your round adapters claim as theirs (an adapter's `root`: nf-rounds-layout claims `canalv2`), plus ROUNDS_ROOT when set. Nothing to set up: the adapters bring their paths. */
export async function claimedRoots(opts: { root?: string } = {}): Promise<{ root: string; adapter: string; adapters: string[] }[]> {
  const out: { root: string; adapter: string; adapters: string[] }[] = []
  for (const a of await imports.list()) if (a.kind === 'round' && !a.error && a.root) {
    const r = cleanRoot(a.root); if (!r) continue
    const c = out.find((x) => x.root === r)
    if (c) c.adapters.push(a.id); else out.push({ root: r, adapter: a.id, adapters: [a.id] })
  }
  const f = forcedRoot(opts)
  if (f && !out.some((x) => x.root === f)) out.push({ root: f, adapter: '', adapters: [] })
  return out
}
/** Which adapter describes a round and which folder it sits in. Folder: the forced one (call or ROUNDS_ROOT), else the one in the round's id (`canalv2/<round>`), else workflows/ itself. Adapter: the call's, else ROUNDS_ADAPTER, else the adapter that claims the folder, else brynley-rounds-layout. */
export async function roundsSetup(opts: { root?: string; adapter?: string } = {}, round = ''): Promise<{ adapter: string; root: string; name: string }> {
  const parts = round.split('/').filter(Boolean), name = parts[parts.length - 1] ?? '', embedded = parts.slice(0, -1).join('/')
  const root = forcedRoot(opts) ?? embedded
  const adapter = (opts.adapter || settings.lookup('ROUNDS_ADAPTER') || (root ? (await claimedRoots({})).find((c) => c.root === root)?.adapter : '') || 'brynley-rounds-layout').trim()
  return { adapter, root, name: forcedRoot(opts) !== undefined ? round : name }
}

export const roundName = (r: string): string => { if (!/^[A-Za-z0-9][\w.-]{0,80}$/.test(r) || r.includes('..')) throw bad(`Not a round folder name: ${r}`); return r }
/** A round's id: its folder name, or `<folder under workflows/>/<round>` when the adapter's folder holds it (canalv2/nf-4k-v18_pod_...). */
export const roundId = (r: string): string => { const parts = String(r).split('/'); if (parts.length > 3 || !parts.every((x) => /^[A-Za-z0-9][\w.-]{0,80}$/.test(x))) throw bad(`Not a round folder name: ${r}`); return r }

const cache = new Map<string, { at: number; files: { path: string; bytes: number }[] }>()
const listCache = new Map<string, { at: number; keys: { key: string; bytes: number; modified?: string }[] }>()
export const forgetCache = () => { cache.clear(); listCache.clear() }
const nowMs = (o: VolumeOpts) => (o.now ?? (() => new Date()))().getTime()

/** Whether the volume can be listed from here at no cost, and why not. */
export async function availability(volumeId?: string, opts: VolumeOpts = {}): Promise<{ ok: boolean; reason: string; volume_id: string }> {
  const id = (volumeId || defaultVolumeId()).trim()
  if (!id) return { ok: false, reason: 'No network volume: set a Shared or default volume in Configuration.', volume_id: '' }
  try { const a = await podpull.volumeS3(id, opts); return { ok: a.ok, reason: a.reason, volume_id: id } } catch (e) { return { ok: false, reason: (e as Error).message, volume_id: id } }
}

/** The files of one round, paths relative to the round folder. One prefix listing (cached for CACHE_MS). */
export async function roundFiles(volumeId: string, round: string, opts: VolumeOpts = {}): Promise<{ path: string; bytes: number }[]> {
  roundId(round)
  const base = workflowsBase(forcedRoot(opts) ?? '')
  const key = `${volumeId}|${base}|${round}`, hit = cache.get(key)
  if (!opts.fresh && hit && nowMs(opts) - hit.at < CACHE_MS) return hit.files
  const prefix = `${base}/${round}/`
  const keys = await podpull.listVolumeKeys(volumeId, prefix, { recursive: true }, opts)
  if (keys === null) throw new CoreError(409, (await availability(volumeId, opts)).reason || 'This volume cannot be listed over the S3 API.')
  const files = keys.filter((k) => k.key.startsWith(prefix) && !k.key.endsWith('/')).map((k) => ({ path: k.key.slice(prefix.length), bytes: k.bytes }))
  cache.set(key, { at: nowMs(opts), files })
  return files
}

/** Any prefix of a volume, listed read-only over the S3 API (`aws s3 ls`), cached for CACHE_MS. One level (`recursive: false`: folders end in a slash, bytes 0) or everything under it. Used by the outputs source (docs/ADR-045). */
export async function listPrefix(volumeId: string, prefix: string, o: { recursive?: boolean } = {}, opts: VolumeOpts = {}): Promise<{ key: string; bytes: number; modified?: string }[]> {
  const key = `${volumeId}|${prefix}|${o.recursive === false ? 'l1' : 'rec'}`, hit = listCache.get(key)
  if (!opts.fresh && hit && nowMs(opts) - hit.at < CACHE_MS) return hit.keys
  const keys = await podpull.listVolumeKeys(volumeId, prefix, o, opts)
  if (keys === null) throw new CoreError(409, (await availability(volumeId, opts)).reason || 'This volume cannot be listed over the S3 API.')
  listCache.set(key, { at: nowMs(opts), keys })
  return keys
}

/** One folder of a volume, one level, read-only: `aws s3 ls` of that prefix, so it answers at once however big the volume is (the explorer opens a folder at a time; there are no rolled-up sizes). `path` is a pod path (`/workspace/comfy-shared/workflows`) or a key; folders come first. */
export interface VolumeLevel { path: string; folders: { name: string; path: string }[]; files: { name: string; bytes: number; modified?: string }[]; truncated: boolean }
export const LEVEL_MAX = 5000
export async function level(volumeId: string, path = '', opts: VolumeOpts = {}): Promise<VolumeLevel> {
  const rel = String(path || '').replace(/^\/+/, '').replace(/^workspace(\/|$)/, '').replace(/\/+$/, '')
  const segs = rel ? rel.split('/') : []
  if (segs.some((x) => !x || x === '.' || x === '..' || /[\u0000-\u001f\\]/.test(x))) throw bad(`Not a folder of the volume: ${path}`)
  const keys = await listPrefix(volumeId, rel, { recursive: false }, opts)
  const base = rel ? `${rel}/` : ''
  const folders: VolumeLevel['folders'] = [], files: VolumeLevel['files'] = []
  for (const k of keys) {
    if (!k.key.startsWith(base) || k.key === base) continue
    const name = k.key.slice(base.length)
    if (k.key.endsWith('/')) { const n = name.replace(/\/$/, ''); if (n && !n.includes('/')) folders.push({ name: n, path: `/workspace/${base}${n}` }) }
    else if (name && !name.includes('/')) files.push({ name, bytes: k.bytes, ...(k.modified ? { modified: k.modified } : {}) })
  }
  folders.sort((a, b) => a.name.localeCompare(b.name)); files.sort((a, b) => a.name.localeCompare(b.name))
  const truncated = folders.length + files.length > LEVEL_MAX
  return { path: `/workspace${rel ? `/${rel}` : ''}`, folders: folders.slice(0, LEVEL_MAX), files: files.slice(0, Math.max(0, LEVEL_MAX - folders.length)), truncated }
}

/** What the round is, from its listing, by the round adapter; the locked rules are applied again here (the core does not trust a replaced adapter to lock). */
export async function describeRound(volumeId: string, round: string, opts: VolumeOpts = {}): Promise<RoundInfo> {
  const files = await roundFiles(volumeId, round, opts)
  const { adapter, root, name } = await roundsSetup(opts, round)
  // Several adapters may own one folder (canalv2: the nf adapter and the canal one): unless one was named, each describes the listing and the one that finds the most graphs wins
  const named = opts.adapter || settings.lookup('ROUNDS_ADAPTER')
  const owners = !named && root ? ((await claimedRoots({})).find((c) => c.root === root)?.adapters ?? []) : []
  let d = await imports.describeRound(files, { round: name, adapter, parent: root })
  if (owners.length > 1) for (const other of owners.filter((o) => o !== adapter)) { const x = await imports.describeRound(files, { round: name, adapter: other, parent: root }); if (x.graphs.length > d.graphs.length) d = x }
  // A named adapter (a call's, or the ROUNDS_ADAPTER setting) must not hide a round another adapter can read: when it finds nothing, the round adapters are asked and the one that finds the most wins
  if (named && !d.graphs.length) {
    const own = root ? ((await claimedRoots({})).find((c) => c.root === root)?.adapters ?? []) : []
    const all = (await imports.list()).filter((a) => a.kind === 'round' && !a.error && a.id !== adapter)
    for (const group of [all.filter((a) => own.includes(a.id)), all.filter((a) => !own.includes(a.id))]) {   // the adapters that own the round's folder first; the others only when none of them reads it
      for (const a of group) {
        const x = await imports.describeRound(files, { round: name, adapter: a.id, parent: root }).catch(() => null)
        if (x && x.graphs.length > d.graphs.length) d = x
      }
      if (d.graphs.length) break
    }
  }
  d.graphs = d.graphs.filter((g) => !/(^|[-_/])api\.json$/i.test(g.path) && !/(^|\/)handoff\.json$/i.test(g.path) && !/(^|\/)references\//i.test(g.path))   // API-format twins (api.json, x_api.json) are not UI graphs: running one failed with "is not a UI graph"
  d.round = round   // the id the window knows it by (with its folder, when it has one)
  // a graph's path is as the pod's Workflows panel names it, relative to workflows/: under the rounds folder when there is one (whichever adapter wrote it)
  if (root) for (const g of d.graphs) g.path = `${root}/${g.path.startsWith(`${root}/`) ? g.path.slice(root.length + 1) : g.path}`
  const locked = new Set([...d.locked, ...[...LOCKED_SHOTS].filter((s) => d.shots.includes(s))])
  for (const g of d.graphs) if (isLockedPath(g.path)) locked.add(g.shot)
  const graphs = d.graphs.map((g) => ({ ...g, locked: locked.has(g.shot) || isLockedPath(g.path) }))
  const by_shot: Record<string, string[]> = {}
  for (const g of graphs) (by_shot[g.shot] ||= []).push(g.path)
  return { ...d, volume_id: volumeId, locked: [...locked].sort(), graphs, by_shot }
}

/** The folders under comfy-shared/workflows/ (one level, one call). */
export async function roundFolders(volumeId: string, opts: VolumeOpts = {}): Promise<string[]> {
  const names = (keys: { key: string }[], base: string) => keys.filter((k) => k.key.endsWith('/')).map((k) => k.key.slice(base.length + 1).replace(/\/$/, '')).filter((n) => /^[A-Za-z0-9][\w.-]{0,80}$/.test(n))
  const forced = forcedRoot(opts)
  if (forced !== undefined) {   // one folder for every round (a call's root or ROUNDS_ROOT)
    const base = workflowsBase(forced)
    const keys = await podpull.listVolumeKeys(volumeId, base, { recursive: false }, opts)
    if (keys === null) throw new CoreError(409, (await availability(volumeId, opts)).reason)
    return names(keys, base).sort()
  }
  const keys = await podpull.listVolumeKeys(volumeId, WORKFLOWS_KEY, { recursive: false }, opts)
  if (keys === null) throw new CoreError(409, (await availability(volumeId, opts)).reason)
  const claimed = await claimedRoots({})
  const out = names(keys, WORKFLOWS_KEY).filter((n) => !claimed.some((c) => c.root === n))   // a claimed folder is a place rounds sit in, not a round
  for (const c of claimed) {
    const base = workflowsBase(c.root)
    let sub: { key: string }[] | null = []
    try { sub = await podpull.listVolumeKeys(volumeId, base, { recursive: false }, opts) } catch { sub = [] }   // the folder is not on this volume: no rounds there
    for (const n of names(sub ?? [], base)) out.push(`${c.root}/${n}`)
  }
  return out.sort()
}

// ----- browsing a round's files (Import Round > Browse Files) -----

export const BROWSE_MAX_FILES = 3000
const redactS3 = (t: string): string => { let x = String(t); for (const n of ['RUNPOD_S3_ACCESS_KEY', 'RUNPOD_S3_SECRET_KEY']) { const v = settings.lookup(n); if (v) x = x.split(v).join('•••') } return x.replace(/https?:\/\/\S+/gi, '<url>') }
export interface BrowseEntry { path: string; dir: boolean; bytes: number; files?: number }
/** A round of comfy-shared/workflows/ (or one of its shots) as a read-only tree: folders with their file and byte totals, files with sizes, paths relative to the round folder.
 *  One recursive prefix listing of that round (or shot) only, never the volume; at most BROWSE_MAX_FILES files are shown (`truncated` says when more exist). A prefix with nothing in it
 *  is an empty tree, not an error (`aws s3 ls` exits 1 with no message for it); a real failure keeps RunPod's own first line, with the S3 keys and any URL struck out. */
export async function browseRound(volumeId: string, round: string, shot = '', opts: VolumeOpts = {}): Promise<{ volume_id: string; root: string; entries: BrowseEntry[]; files: number; bytes: number; truncated: boolean }> {
  roundId(round); if (shot) roundName(shot)
  const root = `${workflowsBase(forcedRoot(opts) ?? '')}/${round}${shot ? `/${shot}` : ''}`
  let keys: { key: string; bytes: number }[] | null
  try { keys = await podpull.listVolumeKeys(volumeId, `${root}/`, { recursive: true }, opts) } catch (e) {
    const m = (e as Error).message || ''
    if (/^RunPod's S3 API: aws exited 1$/.test(m)) keys = []   // nothing under that prefix
    else throw new CoreError((e as { status?: number }).status ?? 502, redactS3(m))
  }
  if (keys === null) throw new CoreError(409, redactS3((await availability(volumeId, opts)).reason || 'This volume cannot be listed over the S3 API.'))
  const base = shot ? `${root.slice(0, root.length - shot.length)}` : `${root}/`   // paths are relative to the round (a shot's start with its name)
  const all = keys.filter((k) => k.key.startsWith(`${root}/`) && !k.key.endsWith('/')).map((k) => ({ path: k.key.slice(base.length), bytes: k.bytes }))
  const truncated = all.length > BROWSE_MAX_FILES, files = all.slice(0, BROWSE_MAX_FILES).sort((a, b) => a.path.localeCompare(b.path))
  const dirs = new Map<string, { files: number; bytes: number }>()
  for (const f of files) { const p = f.path.split('/'); for (let i = 1; i < p.length; i++) { const d = p.slice(0, i).join('/'), c = dirs.get(d) || { files: 0, bytes: 0 }; c.files++; c.bytes += f.bytes; dirs.set(d, c) } }
  const seen = new Set<string>(), entries: BrowseEntry[] = []
  for (const f of files) {
    const p = f.path.split('/')
    for (let i = 1; i < p.length; i++) { const d = p.slice(0, i).join('/'); if (!seen.has(d)) { seen.add(d); entries.push({ path: d, dir: true, bytes: dirs.get(d)!.bytes, files: dirs.get(d)!.files }) } }
    entries.push({ path: f.path, dir: false, bytes: f.bytes })
  }
  return { volume_id: volumeId, root, entries, files: files.length, bytes: files.reduce((a, f) => a + f.bytes, 0), truncated }
}

// ----- the cost of running graphs (guard c) -----

/** The median seconds a graph took in the History's recorded runs (state done, a real duration), or null when none was recorded. */
export function medianSecondsPerGraph(): { seconds: number | null; samples: number } {
  const secs: number[] = []
  try {
    for (const e of history.list({ kind: 'job', limit: 5000 })) {
      if (e.kind !== 'job' || e.job !== 'run' || e.state !== 'done') continue
      const m = /(\d+(?:\.\d+)?)s\b/.exec(e.detail || '')
      const s = m ? Number(m[1]) : 0
      if (s >= 5) secs.push(s)   // a run under 5 s is a no-spend simulation, not a render
    }
  } catch { /* no History: the default stands */ }
  if (!secs.length) return { seconds: null, samples: 0 }
  secs.sort((a, b) => a - b)
  const mid = secs.length >> 1
  return { seconds: Math.round(secs.length % 2 ? secs[mid] : (secs[mid - 1] + secs[mid]) / 2), samples: secs.length }
}

/** What the USD 100 rule (Binc's agent-permissions) leaves: the agent spend cap minus what the History has spent; null when no cap is set. */
export function governanceRemainingUsd(): number | null {
  const cap = governance.spendCap()
  if (!cap) return null
  let spent = 0
  try { spent = history.spend().total } catch { /* no History */ }
  return Math.round((cap - spent) * 100) / 100
}

// ----- the preflight: the models a round's graphs name, against the volume's model list (read-only) -----

export interface ModelCheck { graph: string; models: string[]; missing: { name: string; node_type: string; reads: string[]; elsewhere: string[] }[]; error?: string }
export interface Preflight {
  /** every missing model and unreadable graph in words: stage, message, the model with where it belongs on the volume, recovery, retryable */ problems: { graph: string; stage: string; node_type: string; message: string; missing_models: { name: string; where_on_volume: string }[]; recovery: string; retryable: boolean }[]; round: string; volume_id: string; checked: number; total_graphs: number; graphs: ModelCheck[]; missing_total: number; note: string }

export interface ModelRef { name: string; node_type: string }
/** The models folders a loader node reads (ComfyUI's folder_paths). A loader not in the table is checked against every folder: a miss there is a real miss, a hit is not proof the folder is right. */
export const LOADER_FOLDERS: Record<string, string[]> = {
  CheckpointLoaderSimple: ['checkpoints'], CheckpointLoader: ['checkpoints'], ImageOnlyCheckpointLoader: ['checkpoints'], LTXVAudioVAELoader: ['checkpoints'], LTXVLoader: ['checkpoints'],
  UNETLoader: ['diffusion_models', 'unet'], DiffusionModelLoader: ['diffusion_models', 'unet'], VAELoader: ['vae'], LoraLoader: ['loras'], LoraLoaderModelOnly: ['loras'],
  CLIPLoader: ['text_encoders', 'clip'], DualCLIPLoader: ['text_encoders', 'clip'], TripleCLIPLoader: ['text_encoders', 'clip'], CLIPVisionLoader: ['clip_vision'],
  ControlNetLoader: ['controlnet'], UpscaleModelLoader: ['upscale_models'], StyleModelLoader: ['style_models'], GLIGENLoader: ['gligen'],
}
const MODEL_FILE = /\.(safetensors|ckpt|pt|pth|bin|gguf|onnx|sft)$/i
/** The model files a graph names, with the node type that names each. Both ComfyUI formats: the UI graph (nodes[].type + widgets_values) and the API one ({id: {class_type, inputs}}). */
export function modelNamesOf(graph: unknown): ModelRef[] {
  const out = new Map<string, ModelRef>()
  const add = (v: unknown, type: string) => { if (typeof v === 'string' && v.length < 300 && MODEL_FILE.test(v)) { const name = v.replace(/\\/g, '/'); out.set(`${type}|${name}`, { name, node_type: type }) } }
  const g = graph as { nodes?: { type?: string; widgets_values?: unknown }[] } & Record<string, unknown>
  if (Array.isArray(g?.nodes)) for (const n of g.nodes) { const w = n?.widgets_values; if (Array.isArray(w)) w.forEach((v) => add(v, n.type || '')); else if (w && typeof w === 'object') Object.values(w).forEach((v) => add(v, n.type || '')) }
  else for (const n of Object.values(g || {})) { const nn = n as { class_type?: string; inputs?: Record<string, unknown> }; if (nn?.inputs && typeof nn.inputs === 'object') Object.values(nn.inputs).forEach((v) => add(v, nn.class_type || '')) }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name) || a.node_type.localeCompare(b.node_type))
}

/** Check ONE round's models, read-only: each graph's JSON is read from the volume (small files, over S3, no pod) and every model it names is looked up in the volume's model list (comfy-shared/models/<folder>/). A miss says where else the same file name is: the 2026-11-17 case, LTX23_audio_vae_bf16.safetensors only in models/vae/ while LTXVAudioVAELoader reads models/checkpoints/. Lazily, per round, on demand (at most `max_graphs`, default 60): never all the graphs of the volume at once. Nothing is changed, fetched or substituted. */
export async function preflightRound(volumeId: string, round: string, o: { shots?: string[]; max_graphs?: number } = {}, opts: VolumeOpts = {}): Promise<Preflight> {
  const info = await describeRound(volumeId, round, opts)
  const have = await podpull.modelsOnVolume(volumeId, opts)
  if (have === null) throw new CoreError(409, (await availability(volumeId, opts)).reason || 'The volume cannot be listed over the S3 API.')
  const inFolder = new Set(have.map((m) => `${m.folder}/${m.name}`))
  const folders = [...new Set(have.map((m) => m.folder))]
  const wanted = info.graphs.filter((g) => !o.shots?.length || o.shots.includes(g.shot)).slice(0, o.max_graphs ?? 60)
  const graphs: ModelCheck[] = []
  for (const g of wanted) {
    try {
      const text = await podpull.readVolumeText(volumeId, `${WORKFLOWS_KEY}/${g.path}`, opts)
      if (text === null) { graphs.push({ graph: g.path, models: [], missing: [], error: 'unreadable over S3' }); continue }
      const refs = modelNamesOf(JSON.parse(text))
      const missing: ModelCheck['missing'] = []
      for (const r of refs) {
        const reads = LOADER_FOLDERS[r.node_type] ?? folders
        if (reads.some((f) => inFolder.has(`${f}/${r.name}`))) continue
        const base = r.name.split('/').pop()!
        const elsewhere = have.filter((m) => m.name === r.name || m.name.split('/').pop() === base).map((m) => `models/${m.folder}/${m.name}`)
        if (!missing.some((x) => x.name === r.name && x.node_type === r.node_type)) missing.push({ name: r.name, node_type: r.node_type, reads: reads.map((f) => `models/${f}/`), elsewhere })
      }
      graphs.push({ graph: g.path, models: [...new Set(refs.map((r) => r.name))], missing })
    } catch (e) { graphs.push({ graph: g.path, models: [], missing: [], error: (e as Error).message }) }
  }
  const problems = graphs.flatMap((g) => [...g.missing.map((m) => ({ graph: g.graph, stage: 'load' as const, node_type: m.node_type, message: `missing model ${m.name}`, missing_models: [{ name: m.name, where_on_volume: `comfy-shared/${m.reads[0] ?? 'models/'}${m.name}` }], recovery: `Fetch ${m.name} to ${m.reads[0] ?? 'models/'} on the volume${m.elsewhere?.length ? ` (it exists elsewhere on the volume: ${[].concat(m.elsewhere as never).slice(0, 2).join(', ')})` : ''} (models_fetch, or the wanted-models list), then run the graph. Not retried.`, retryable: false })), ...(g.error ? [{ graph: g.graph, stage: 'load' as const, node_type: '', message: g.error, missing_models: [], recovery: 'The graph could not be read over S3: check the volume access, then look again.', retryable: g.error !== 'unreadable over S3' ? false : true }] : [])])
  return { round, volume_id: volumeId, checked: graphs.length, problems, total_graphs: info.graphs.length, graphs, missing_total: graphs.reduce((a, g) => a + g.missing.length, 0), note: `Read-only: ${graphs.length} of ${info.graphs.length} graph(s) read from the volume, their model names looked up in comfy-shared/models/. "elsewhere" is a file of the same name in another folder than the loader reads. Nothing was changed, downloaded or substituted: fixing a miss is a separate step with its own named yes.` }
}
