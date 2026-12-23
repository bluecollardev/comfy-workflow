/**
 * Output sources (docs/ADR-045, the spirit of ADR-017's adapters, for a run's OUTPUT files): where the Outputs gallery gets its runs.
 *   pod-history  the running pod's own ComfyUI history (comfyruns.ts), unchanged
 *   saved        the record the app keeps past a stop (outputruns.ts), unchanged
 *   volume-s3    the files on the network volume under comfy-shared/output/, listed over RunPod's S3 API with no pod (read-only, no spend)
 * Every source answers with the same OutputRun shape, tagged with its `source`, and `address` says where its files are fetched from.
 * volume-s3 serves bytes through `s3file://<volume>/<key>` (electron/main.cjs): `guardS3FileUrl` and `signGet` here decide what may be read and
 * sign the read; the keys and the signature stay in the main process. Nothing here writes, renames or deletes on the volume.
 */
import { CoreError, bad } from './errors.js'
import { isOcio } from './ocionodes.js'
import * as comfyruns from './comfyruns.js'
import * as imports from './imports.js'
import * as mounts from './mounts.js'
import * as outputruns from './outputruns.js'
import * as pods from './pods.js'
import * as podpull from './podpull.js'
import * as settings from './settings.js'
import * as volumeround from './volumeround.js'
import { signHeaders } from './s3presign.js'

export type SourceId = 'pod-history' | 'saved' | 'volume-s3'
export interface OutputFile { filename: string; subfolder: string; type: 'output' | 'temp'; bytes?: number; modified?: string }
export interface OutputRun {
  prompt_id: string; workflow: string | null; started_at: string | null; duration_s?: number | null; files: OutputFile[]
  source: SourceId
  /** volume-s3: the folder under output/ this run is (a frame sequence, a video folder) */
  folder?: string
}
export interface OutputCtx { pod_id?: string; volume_id?: string; shot?: string; round?: string }
export interface ListOpts extends volumeround.VolumeOpts { /** a folder listing run as a job: called about once a second with the answer so far while the deep listing runs (`onListing` is the same one level down, from a source) */ onPartial?: (a: Answer) => void; onListing?: (l: OutputListing) => void; /** how often a snapshot is sent (ms; default 700) */ partialEveryMs?: number; /** a folder: how long its deep listing (everything below it) may run before the answer is the part read so far (default DEEP_BUDGET_MS) */ deepBudgetMs?: number; prefix?: string; /** volume-s3: the WHOLE comfy-shared/output/ tree in one recursive listing ("All outputs"), see listAll */ all?: boolean; /** with `all`: start the listing as a job and return `{ job_id }` (outputsJob / outputsStatus) */ job?: boolean; /** stops an `all` listing */ signal?: AbortSignal; /** `all`: how many lines the listing has produced so far */ onProgress?: (lines: number) => void }
export interface OutputListing { source: SourceId; runs: OutputRun[]; /** volume-s3: the folders under `prefix` (names) */ folders: string[]; /** `all`: false when the listing stopped counting at the hard limit (total is then a floor) */ total_exact?: boolean; /** volume-s3: per folder name, what a one-key probe found (`empty: true` is a shell with no files; absent when unknown). `folders` stays an array of names. */ folder_info?: Record<string, { empty?: boolean }>; /** volume-s3: the prefix listed, relative to output/ ('' = the root) */ prefix: string; capped: boolean; total: number; start_note?: string; /** volume-s3 folder: the deep listing was cut short (too slow, or RunPod's S3 went quiet): the folders are whole, the runs are the start of the folder (or only its own files). `partial_reason` says why. */ partial?: boolean; partial_reason?: string }
export interface OutputSource {
  id: SourceId; name: string; hint: string
  available(ctx: OutputCtx, opts?: ListOpts): Promise<{ ok: boolean; reason: string }>
  list(ctx: OutputCtx, opts?: ListOpts): Promise<OutputListing>
  /** The fetchable base for this source's files: a pod's https address, or `s3file://<volume>`; '' when none can serve them now. */
  address(file: OutputFile | null, ctx: OutputCtx, opts?: ListOpts): Promise<string>
}

export const OUTPUT_ROOT = 'comfy-shared/output'
/** A folder is shown at once from its own level; the listing of everything below it may take this long, then what it has printed is used. */
export const DEEP_BUDGET_MS = 20_000, STREAM_BUDGET_MS = 60_000   // a window that is shown what arrives (a job) can wait longer
export const MAX_OBJECTS = 3000
export const MAX_OBJECTS_ALL = 25_000, HARD_LIMIT = 200_000, ALL_CACHE_MS = 60_000
export const PRIORITY: SourceId[] = ['pod-history', 'saved', 'volume-s3']
const listing = (source: SourceId, runs: OutputRun[]): OutputListing => ({ source, runs, folders: [], prefix: '', capped: false, total: runs.length })
const when = (r: OutputRun) => r.started_at || ''

// ----- pod-history and saved: the two existing readers, wrapped -----

const runningBase = async (ctx: OutputCtx, opts: ListOpts): Promise<string> => {
  try {
    if (ctx.pod_id) { const p = await pods.get(ctx.pod_id, opts.client); if (p.status === 'running' && p.web_ui_url) return p.web_ui_url.replace(/\/$/, '') }
    if (ctx.volume_id) { const all = await pods.list(opts.client); return all.find((p) => p.status === 'running' && p.web_ui_url && p.volume_id === ctx.volume_id)?.web_ui_url?.replace(/\/$/, '') || '' }
  } catch { /* no pod answers: no base */ }
  return ''
}

export const podHistory: OutputSource = {
  id: 'pod-history', name: 'Pod history', hint: "The running pod's own ComfyUI history.",
  async available(ctx, opts = {}) {
    if (!ctx.pod_id) return { ok: false, reason: 'No pod named.' }
    try { const p = await pods.get(ctx.pod_id, opts.client); return p.status === 'running' && p.web_ui_url ? { ok: true, reason: '' } : { ok: false, reason: `Pod ${ctx.pod_id} is not running: start it to read its ComfyUI history.` } } catch (e) { return { ok: false, reason: (e as Error).message } }
  },
  async list(ctx, opts = {}) {
    if (!ctx.pod_id) throw bad('pod-history needs a pod_id')
    const runs = await comfyruns.runs(ctx.pod_id, opts.client)
    return listing('pod-history', runs.filter((r) => r.status === 'success').map((r) => ({
      prompt_id: r.prompt_id, workflow: r.workflow || null, started_at: r.started_at, duration_s: r.duration_s,
      files: r.outputs.filter((o) => o.type === 'output' || o.type === 'temp').map((o) => ({ filename: o.filename, subfolder: o.subfolder || '', type: o.type as 'output' | 'temp' })), source: 'pod-history' as const,
    })).filter((r) => r.files.length))
  },
  address: (_f, ctx, opts = {}) => runningBase(ctx.pod_id ? { pod_id: ctx.pod_id } : ctx, opts),
}

export const saved: OutputSource = {
  id: 'saved', name: 'Saved record', hint: 'What past runs wrote, kept by the app past a stop.',
  async available() { return { ok: true, reason: '' } },
  async list(ctx) {
    const rows = outputruns.saved({ ...(ctx.pod_id ? { pod_id: ctx.pod_id } : {}), ...(ctx.volume_id ? { volume_id: ctx.volume_id } : {}) })
    return listing('saved', rows.map((r) => ({ prompt_id: r.prompt_id, workflow: r.workflow, started_at: r.started_at, duration_s: r.duration_s, files: r.files.map((f) => ({ filename: f.filename, subfolder: f.subfolder, type: 'output' as const })), source: 'saved' as const })).filter((r) => r.files.length))
  },
  address: (_f, ctx, opts = {}) => runningBase(ctx, opts),
}

// ----- volume-s3 -----

/** A folder name or path relative to output/: no dots-dots, no backslash, no control characters. */
export function cleanPrefix(p: string | undefined): string {
  const v = String(p ?? '').replace(/^\/+|\/+$/g, '')
  if (!v) return ''
  if (v.split('/').some((s) => !s || s === '..' || s === '.') || /[\\\u0000-\u001f]/.test(v) || v.length > 280) throw bad(`Not a folder under ${OUTPUT_ROOT}/: ${p}`)
  return v
}

const seenVolumes = new Set<string>()
/** The volumes this app knows: the configuration's, the saved runs', and any a listing already reached through a pod or an explicit id RunPod answered for. */
export function knownVolumes(): string[] {
  const c = mounts.load(), ids = new Set<string>([c.shared_volume_id, c.network_volume_id, ...seenVolumes].filter(Boolean).map((x) => String(x).trim()))
  for (const r of outputruns.load()) if (r.volume_id) ids.add(r.volume_id)
  return [...ids]
}

async function volumeOfCtx(ctx: OutputCtx, opts: ListOpts): Promise<string> {
  if (ctx.volume_id) return ctx.volume_id.trim()
  if (ctx.pod_id) { try { const p = await pods.get(ctx.pod_id, opts.client); if (p.volume_id) return p.volume_id } catch { /* fall through to the default */ } }
  return volumeround.defaultVolumeId()
}

const baseName = (k: string) => k.slice(k.lastIndexOf('/') + 1)
const dirName = (k: string) => (k.includes('/') ? k.slice(0, k.lastIndexOf('/')) : '')

/** Where a pod's work lives (ADR-082): output/<top>/<round>/<shot>/ or <round>/ when the pod has a round (the folder is named exactly like the round), else the first output/<top>/<shot>/ (the pod's round's folder first, then the highest-sorted top folder). */
export async function startPrefix(volumeId: string, ctx: OutputCtx, opts: ListOpts): Promise<{ prefix: string; note?: string }> {
  const ok = (s: string) => !!s && /^[\w.\/-]{1,120}$/.test(s) && !s.includes('..')
  const shot = (ctx.shot || '').trim(), round = (ctx.round || '').trim()
  const hasShot = !!shot && shot !== 'All Shots' && ok(shot) && !shot.includes('/'), hasRound = ok(round) && !round.startsWith('/')
  if (!hasShot && !hasRound) return { prefix: '' }
  const top = (await volumeround.listPrefix(volumeId, OUTPUT_ROOT, { recursive: false }, opts)).filter((k) => k.key.endsWith('/')).map((k) => k.key.slice(OUTPUT_ROOT.length + 1, -1)).sort()
  // every top-level folder is a candidate (a volume holds dozens: the round's folder is usually under one that does not carry its name, e.g. canalv2-production); the ones named like the round go first, the rest are read eight at a time
  // the volume source names a round with its project folder (`canalv2/<round>`, ADR-073; docs/CANALV2-VOLUME-CONTRACT.md): its outputs are then at output/<project>/<round>/
  const cut = hasRound ? round.indexOf('/') : -1, project = cut > 0 ? round.slice(0, cut) : '', bare = cut > 0 ? round.slice(cut + 1) : round
  const named = (t: string) => !!bare && t.includes(bare)
  const ordered = [...(project && top.includes(project) ? [project] : []), ...top.filter((t) => t !== project && !t.startsWith('.') && named(t)), ...top.filter((t) => t !== project && !t.startsWith('.') && !named(t)).reverse()]
  const subs = new Map<string, string[]>()
  const subOf = async (t: string) => { if (!subs.has(t)) subs.set(t, (await volumeround.listPrefix(volumeId, `${OUTPUT_ROOT}/${t}`, { recursive: false }, opts)).map((k) => k.key)); return subs.get(t)! }
  const firstWith = async (want: (t: string, keys: string[]) => boolean): Promise<string | null> => {
    for (let i = 0; i < ordered.length; i += 8) {
      const batch = ordered.slice(i, i + 8), keys = await Promise.all(batch.map((t) => subOf(t).catch(() => [] as string[])))
      const hit = batch.findIndex((t, j) => want(t, keys[j])); if (hit >= 0) return batch[hit]
    }
    return null
  }
  if (hasRound) {
    const t = await firstWith((t, keys) => keys.includes(`${OUTPUT_ROOT}/${t}/${bare}/`))
    if (t) {
      if (hasShot) {
        const inner = (await volumeround.listPrefix(volumeId, `${OUTPUT_ROOT}/${t}/${bare}`, { recursive: false }, opts)).map((k) => k.key)
        if (inner.includes(`${OUTPUT_ROOT}/${t}/${bare}/${shot}/`)) return { prefix: `${t}/${bare}/${shot}`, note: `Started in ${t}/${bare}/${shot}, the pod's round and shot.` }
      }
      return { prefix: `${t}/${bare}`, note: `Started in ${t}/${bare}, the pod's round.` }
    }
  }
  if (hasRound) {
    // no folder is named after the round: ask the output adapter where the round's graphs write (ADR-089)
    const found = await writtenFolder(volumeId, round, opts).catch(() => null)
    // a project's own folder (output/canalv2) is where all its rounds write, not this round's outputs: a round named `<project>/<round>` whose folder is gone has none here (the window then looks for its copy in a storage)
    if (found && !(project && !found.folder.includes('/'))) {
      if (hasShot) {
        const inner = (await volumeround.listPrefix(volumeId, `${OUTPUT_ROOT}/${found.folder}`, { recursive: false }, opts)).map((k) => k.key)
        if (inner.includes(`${OUTPUT_ROOT}/${found.folder}/${shot}/`)) return { prefix: `${found.folder}/${shot}`, note: `Started in ${found.folder}/${shot}, where the pod's round writes (${found.adapter}).` }
      }
      return { prefix: found.folder, note: `Started in ${found.folder}, where the pod's round writes (${found.adapter}).` }
    }
  }
  if (!hasShot) return { prefix: '', note: `No output folder for the round ${round} yet: showing the top level.` }
  const ts = await firstWith((t, keys) => keys.includes(`${OUTPUT_ROOT}/${t}/${shot}/`))
  if (ts) return { prefix: `${ts}/${shot}`, note: `Started in ${ts}/${shot}, the pod's shot.` }
  return { prefix: '', note: `No output folder for the shot ${shot}: showing the top level.` }
}

/** The folder under output/ a round's graphs write to, when it exists on the volume: a few of its graphs are read and handed to the output adapter. */
async function writtenFolder(volumeId: string, round: string, opts: ListOpts): Promise<{ folder: string; adapter: string } | null> {
  const base = `comfy-shared/workflows/${round}`
  const graphs = (await volumeround.listPrefix(volumeId, base, { recursive: true }, opts)).map((k) => k.key).filter((k) => /\.json$/i.test(k) && !/([_-]api|api|handoff|manifest)\.json$/i.test(k)).slice(0, 3)
  if (!graphs.length) return null
  const acc = await podpull.s3ReadAccess(volumeId, opts).catch(() => null)
  if (!acc || !acc.ok) return null
  const aws = opts.aws ?? podpull.defaultAws
  const read = await Promise.all(graphs.map(async (key) => { const r = await aws(['s3', 'cp', `s3://${acc.bucket}/${key}`, '-', '--endpoint-url', acc.endpoint, '--region', acc.region], { AWS_ACCESS_KEY_ID: acc.id, AWS_SECRET_ACCESS_KEY: acc.secret }, { stallMs: 20_000 }); return { path: key.slice(base.length + 1), shot: key.split('/').slice(-2)[0], text: r.code === 0 ? r.stdout : '' } }))
  const { folders, adapter } = await imports.locateOutputs(read, { round })
  for (const folder of folders) {
    if ((await volumeround.listPrefix(volumeId, `${OUTPUT_ROOT}/${folder}`, { recursive: false }, opts)).length) return { folder, adapter }
  }
  return null
}

/** The colour a graph states it writes its frames in: the output colour space of its OCIO sequence writers that run. '' when it states none. */
export function graphColourOf(text: string): string {
  try {
    const g = JSON.parse(text), nodes = [...(g.nodes ?? []), ...(g.definitions?.subgraphs ?? []).flatMap((s: { nodes?: unknown[] }) => s.nodes ?? [])] as { type?: string; mode?: number; widgets_values?: unknown[] }[]
    return [...new Set(nodes.filter((n) => isOcio(n.type, 'OCIOWrite') && !n.mode && n.widgets_values?.[3] === 'sequence').map((n) => String(n.widgets_values?.[2] ?? '').trim()).filter(Boolean))].join(', ')
  } catch { return '' }
}
const colourCache = new Map<string, { at: number; colours: Record<string, string> }>()
/** Per shot of a round on a volume: what its graphs state about colour (ADR-090). A shot whose graphs cannot be read is left out: not known is not "states none". */
export async function graphColours(volumeId: string, round: string, opts: ListOpts = {}): Promise<Record<string, string>> {
  const at = `${volumeId}/${round}`, hit = colourCache.get(at)
  if (hit && !opts.fresh && !opts.aws && Date.now() - hit.at < 5 * 60_000) return hit.colours
  const base = `comfy-shared/workflows/${round}`
  const keys = (await volumeround.listPrefix(volumeId, base, { recursive: true }, opts)).map((k) => k.key).filter((k) => /\.json$/i.test(k) && !/([_-]api|api|handoff|manifest)\.json$/i.test(k)).slice(0, 400)
  const acc = keys.length ? await podpull.s3ReadAccess(volumeId, opts).catch(() => null) : null
  if (!acc || !acc.ok) return {}
  const aws = opts.aws ?? podpull.defaultAws, colours: Record<string, string> = {}
  for (let i = 0; i < keys.length; i += 8) {
    await Promise.all(keys.slice(i, i + 8).map(async (key) => {
      const r = await aws(['s3', 'cp', `s3://${acc.bucket}/${key}`, '-', '--endpoint-url', acc.endpoint, '--region', acc.region], { AWS_ACCESS_KEY_ID: acc.id, AWS_SECRET_ACCESS_KEY: acc.secret }, { stallMs: 20_000 })
      const shot = key.slice(base.length + 1).split('/')[0]
      if (r.code !== 0 || !shot) return
      colours[shot] = [colours[shot], graphColourOf(r.stdout)].filter(Boolean).join(', ')
    }))
  }
  colourCache.set(at, { at: Date.now(), colours })
  return colours
}

/** The files of a listing grouped into runs by folder, newest first (what the deep listing and the "all" listing both do). */
function buildRuns(id: string, shown: { key: string; bytes: number; modified?: string }[]): OutputRun[] {
  const groups = new Map<string, OutputFile[]>()
  for (const f of shown) {
    const dir = dirName(f.key.slice(OUTPUT_ROOT.length + 1))
    const arr = groups.get(dir) || []; arr.push({ filename: baseName(f.key), subfolder: dir, type: 'output', bytes: f.bytes, ...(f.modified ? { modified: f.modified } : {}) }); groups.set(dir, arr)
  }
  return [...groups].map(([dir, fs]) => {
    fs.sort((a, b) => a.filename.localeCompare(b.filename))
    const newest = fs.reduce((m, f) => (f.modified && f.modified > m ? f.modified : m), '')
    return { prompt_id: `volume:${id}:${dir || '.'}`, workflow: null, started_at: newest || null, files: fs, source: 'volume-s3' as const, folder: dir }
  }).sort((a, b) => when(b).localeCompare(when(a)))
}

// ----- "All outputs": the whole output/ tree of the volume in one listing -----
const allCache = new Map<string, { at: number; listing: OutputListing }>(), allRunning = new Map<string, AbortController>()
/** Every file under comfy-shared/output/ in ONE recursive listing (never one call per folder), parsed in chunks with yields, grouped into runs by folder like the deep listing. At most MAX_OBJECTS_ALL files are materialised; `total` counts what the listing found up to HARD_LIMIT (`total_exact` says if it stopped). Cached 60 s per volume (`fresh` bypasses); a second request for the same volume cancels the one still running; `signal` stops it. folder_info comes free from the listing: every folder found, empty or not. */
export async function listAll(id: string, opts: ListOpts = {}): Promise<OutputListing> {
  const nowMs = (opts.now ?? (() => new Date()))().getTime(), hit = allCache.get(id)
  if (!opts.fresh && hit && nowMs - hit.at < ALL_CACHE_MS) return hit.listing
  allRunning.get(id)?.abort()
  const ac = new AbortController(); allRunning.set(id, ac)
  const stop = () => ac.abort(); opts.signal?.addEventListener('abort', stop, { once: true }); if (opts.signal?.aborted) ac.abort()
  try {
    const r = await podpull.listVolumeKeysChunked(id, OUTPUT_ROOT, { signal: ac.signal, ...(opts.onProgress ? { onSeen: opts.onProgress } : {}), keep: MAX_OBJECTS_ALL, hardLimit: HARD_LIMIT }, opts)
    if (r === null) throw new CoreError(409, (await volumeround.availability(id, opts)).reason || 'This volume cannot be listed over the S3 API.')
    const runs = buildRuns(id, r.keys), folder_info: Record<string, { empty?: boolean }> = {}
    for (const [d, n] of r.dirs) folder_info[d] = { empty: n === 0 }
    const folders = [...r.dirs.keys()].filter((d) => !d.includes('/')).sort()
    const listing: OutputListing = { source: 'volume-s3', runs, folders, folder_info, prefix: '', capped: r.counted > MAX_OBJECTS_ALL, total: r.counted, total_exact: !r.limited, all: true } as OutputListing
    allCache.set(id, { at: nowMs, listing }); return listing
  } finally { opts.signal?.removeEventListener('abort', stop); if (allRunning.get(id) === ac) allRunning.delete(id) }
}
/** The frame files (DPX, PNG) under a folder of output/, grouped by folder. Only they take a place under the cap: previews, proxies and other hidden folders never crowd a render's frames out (a volume holds more files than the whole-tree listing keeps). */
export async function listFrames(id: string, prefix = '', opts: ListOpts = {}): Promise<{ folder: string; files: { filename: string; modified?: string }[] }[]> {
  const base = prefix ? `${OUTPUT_ROOT}/${prefix}` : OUTPUT_ROOT
  const match = (key: string) => /\d\.(dpx|png)$/i.test(key) && !key.slice(OUTPUT_ROOT.length + 1).split('/').some((s) => s.startsWith('.'))
  const r = await podpull.listVolumeKeysChunked(id, base, { keep: HARD_LIMIT, hardLimit: HARD_LIMIT, match }, opts)
  if (r === null) throw new CoreError(409, (await volumeround.availability(id, opts)).reason || 'This volume cannot be listed over the S3 API.')
  if (r.limited) console.warn(`frame search of ${base}: stopped at ${HARD_LIMIT} files, later folders were not looked at`)
  // `aws s3 ls` prints THIS computer's local time: stated here with its zone, so "was this frame written during the run" holds on any computer
  return buildRuns(id, r.keys).map((run) => ({ folder: run.folder ?? '', files: run.files.map((f) => ({ filename: f.filename, ...(f.modified ? { modified: new Date(f.modified).toISOString() } : {}) })) }))
}
export const forgetAll = (): void => { allCache.clear(); for (const c of allRunning.values()) c.abort(); allRunning.clear() }

export const volumeS3: OutputSource = {
  id: 'volume-s3', name: 'Network volume (S3)', hint: 'The files under comfy-shared/output/ on the volume, read over RunPod\'s S3 API with no pod.',
  async available(ctx, opts = {}) {
    const id = await volumeOfCtx(ctx, opts)
    if (!id) return { ok: false, reason: 'No network volume: the pod mounts none and no Shared or default volume is set in Configuration.' }
    const a = await volumeround.availability(id, opts)
    return { ok: a.ok, reason: a.ok ? '' : a.reason }
  },
  async list(ctx, opts = {}) {
    const id = await volumeOfCtx(ctx, opts)
    const av = await volumeS3.available({ ...ctx, volume_id: id }, opts)
    if (!av.ok) throw new CoreError(409, av.reason)
    seenVolumes.add(id)
    if (opts.all && opts.prefix === undefined) return listAll(id, opts)
    let prefix = '', note: string | undefined
    if (opts.prefix === undefined) ({ prefix, note } = await startPrefix(id, ctx, opts)); else prefix = cleanPrefix(opts.prefix)
    // The root is one level (everything below it is All Outputs). A folder is listed progressively: its own level first (one call that answers at once, however big the volume), then everything below it for the runs, for at most DEEP_BUDGET_MS.
    if (prefix) {
      const dirKey = `${OUTPUT_ROOT}/${prefix}`
      const own = await volumeround.listPrefix(id, dirKey, { recursive: false }, opts)   // the folder buttons are whole whatever the deep listing does
      const ownFolders = new Set<string>(), ownFiles: { key: string; bytes: number; modified?: string }[] = []
      for (const k of own) {
        if (!k.key.startsWith(`${dirKey}/`) || k.key === `${dirKey}/`) continue
        const rel = k.key.slice(dirKey.length + 1)
        if (k.key.endsWith('/')) { const n = rel.replace(/\/$/, ''); if (n && !n.includes('/')) ownFolders.add(n) } else if (!rel.includes('/')) ownFiles.push(k)
      }
      const snapshot = (keys: { key: string; bytes: number; modified?: string }[], total: number): OutputListing => ({ source: 'volume-s3', runs: buildRuns(id, keys), folders: [...ownFolders].sort(), folder_info: {}, prefix, capped: false, total })
      opts.onListing?.(snapshot(ownFiles, ownFiles.length))   // the folder buttons and its own files are on screen before the deep listing has printed a line
      let r: Awaited<ReturnType<typeof podpull.listVolumeKeysChunked>> = null, why = ''
      try { r = await podpull.listVolumeKeysChunked(id, dirKey, { keep: MAX_OBJECTS_ALL, hardLimit: HARD_LIMIT, budgetMs: opts.deepBudgetMs ?? (opts.onListing ? STREAM_BUDGET_MS : DEEP_BUDGET_MS), ...(opts.signal ? { signal: opts.signal } : {}), ...(opts.onProgress ? { onSeen: opts.onProgress } : {}), ...(opts.onListing ? { onPartial: (snap) => opts.onListing!(snapshot(snap.keys, snap.counted)), ...(opts.partialEveryMs !== undefined ? { partialEveryMs: opts.partialEveryMs } : {}) } : {}) }, opts) }
      catch (e) { if (opts.signal?.aborted || (e as { status?: number }).status === 499) throw e; why = (e as Error).message }   // the one-level answer stands in
      if (r === null && !why) throw new CoreError(409, (await volumeround.availability(id, opts)).reason || 'This volume cannot be listed over the S3 API.')
      const names = (r && !r.partial ? [...r.dirs.keys()].filter((d) => !d.includes('/')) : [...ownFolders]).sort(), folder_info: Record<string, { empty?: boolean }> = {}
      for (const n of names) folder_info[n] = r && (!r.partial || r.dirs.has(n)) ? { empty: r.dirs.get(n) === 0 } : {}
      if (r && !r.partial) return { source: 'volume-s3', runs: buildRuns(id, r.keys), folders: names, folder_info, prefix, capped: r.counted > r.keys.length, total: r.counted, ...(note ? { start_note: note } : {}) }
      const keys = r ? r.keys : ownFiles, counted = r ? r.counted : ownFiles.length
      const partial_reason = r ? `RunPod's S3 was slow, so only the first ${counted.toLocaleString('en-US')} files below this folder are listed` : `RunPod's S3 did not list everything below this folder (${why}), so only its folders and the files directly in it are shown`
      return { source: 'volume-s3', runs: buildRuns(id, keys), folders: names, folder_info, prefix, capped: true, total: counted, partial: true, partial_reason, ...(note ? { start_note: note } : {}) }
    }
    const base = OUTPUT_ROOT
    const keys = await volumeround.listPrefix(id, base, { recursive: false }, opts)
    const folders = new Set<string>(), files: { key: string; bytes: number; modified?: string }[] = []
    for (const k of keys) {
      if (!k.key.startsWith(`${base}/`)) continue
      const r = k.key.slice(base.length + 1)
      if (k.key.endsWith('/')) { const n = r.replace(/\/$/, ''); if (n && !n.includes('/')) folders.add(n); continue }
      files.push({ key: k.key, bytes: k.bytes, modified: k.modified })
    }
    const total = files.length, capped = total > MAX_OBJECTS
    const runs = buildRuns(id, files.slice(0, MAX_OBJECTS))
    const names = [...folders].sort(), folder_info: Record<string, { empty?: boolean }> = {}
    const acc = names.length ? await podpull.s3ReadAccess(id, opts).catch(() => null) : null
    if (acc && acc.ok) {
      const todo = names.slice(0, 200), aws = opts.aws ?? podpull.defaultAws
      let next = 0
      await Promise.all(Array.from({ length: Math.min(8, todo.length) }, async () => { while (next < todo.length) { const n = todo[next++]; const e = await podpull.probeEmpty(acc, `${base}/${n}/`, aws); folder_info[n] = e === undefined ? {} : { empty: e } } }))
    }
    return { source: 'volume-s3', runs, folders: names, folder_info, prefix, capped, total, ...(note ? { start_note: note } : {}) }
  },
  async address(_f, ctx, opts = {}) { const id = await volumeOfCtx(ctx, opts); return id ? `s3file://${id}` : '' },
}

export const SOURCES: Record<SourceId, OutputSource> = { 'pod-history': podHistory, saved, 'volume-s3': volumeS3 }
export const sources = (): OutputSource[] => PRIORITY.map((id) => SOURCES[id])

/** The combined runs, newest first, each tagged with its source. The same run in two sources shows once: live over saved over volume (by prompt id; a volume folder is the same run as a pod/saved run that wrote into it, matched by any shared file). */
export function mergeRuns(groups: Partial<Record<SourceId, OutputRun[]>> | OutputRun[][]): OutputRun[] {
  const lists: OutputRun[][] = Array.isArray(groups) ? groups : PRIORITY.map((id) => groups[id] || [])
  const ids = new Set<string>(), files = new Set<string>(), out: OutputRun[] = []
  for (const list of lists) {
    const add: OutputRun[] = []
    for (const r of list) {
      const isVol = r.source === 'volume-s3'
      if (!isVol && ids.has(r.prompt_id)) continue
      if (isVol && r.files.some((f) => files.has(`${f.subfolder}/${f.filename}`))) continue
      add.push(r)
    }
    for (const r of add) { ids.add(r.prompt_id); if (r.source !== 'volume-s3') for (const f of r.files) files.add(`${f.subfolder}/${f.filename}`); out.push(r) }
  }
  return out.map((r, i) => ({ r, i })).sort((a, b) => (when(a.r) && when(b.r) ? when(b.r).localeCompare(when(a.r)) : when(a.r) ? -1 : when(b.r) ? 1 : a.i - b.i)).map((x) => x.r)
}

export interface Answer { sources: { id: SourceId; name: string; hint: string; ok: boolean; reason: string }[]; runs: OutputRun[]; folders: string[]; folder_info: Record<string, { empty?: boolean }>; prefix: string; capped: boolean; total: number; /** false when an `all` listing stopped counting at the hard limit */ total_exact: boolean; volume_id: string; start_note?: string; partial?: boolean; partial_reason?: string }
/** What the sources know: every one asked (or just `source`), a failing source reported with its reason and never throwing for the rest. */
export async function listOutputs(ctx: OutputCtx, o: ListOpts & { source?: string } = {}): Promise<Answer | { job_id: string }> {
  if (o.job) return startJob(ctx, o)
  const want = o.source ? [SOURCES[o.source as SourceId] ?? (() => { throw bad(`Unknown output source: ${o.source}. One of ${PRIORITY.join(', ')}.`) })()] : sources()
  const groups: Partial<Record<SourceId, OutputRun[]>> = {}, st: Answer['sources'] = []
  let vol: OutputListing | null = null
  const volumeId = o.onPartial ? await volumeOfCtx(ctx, o).catch(() => '') : ''
  const interim = (l: OutputListing): Answer => ({ sources: [...st, { id: 'volume-s3', name: SOURCES['volume-s3'].name, hint: SOURCES['volume-s3'].hint, ok: true, reason: '' }], runs: mergeRuns({ ...groups, 'volume-s3': l.runs }), folders: l.folders, folder_info: l.folder_info ?? {}, prefix: l.prefix, capped: l.capped, total: l.total, total_exact: true, volume_id: volumeId })
  for (const s of want) {
    try { const l = await s.list(ctx, o.onPartial && s.id === 'volume-s3' ? { ...o, onListing: (x: OutputListing) => o.onPartial!(interim(x)) } : o); groups[s.id] = l.runs; if (s.id === 'volume-s3') vol = l; st.push({ id: s.id, name: s.name, hint: s.hint, ok: true, reason: '' }) }
    catch (e) { st.push({ id: s.id, name: s.name, hint: s.hint, ok: false, reason: (e as Error).message }) }
  }
  return { sources: st, runs: mergeRuns(groups), folders: vol?.folders ?? [], folder_info: vol?.folder_info ?? {}, prefix: vol?.prefix ?? '', capped: !!vol?.capped, total: vol?.total ?? 0, total_exact: vol?.total_exact ?? true, volume_id: await volumeOfCtx(ctx, o).catch(() => ''), ...(vol?.start_note ? { start_note: vol.start_note } : {}), ...(vol?.partial ? { partial: true, partial_reason: vol.partial_reason ?? '' } : {}) }
}
/** Which sources could answer for this context, with the reason when not (no listing). */
export async function availability(ctx: OutputCtx, opts: ListOpts = {}) {
  return Promise.all(sources().map(async (s) => ({ id: s.id, name: s.name, hint: s.hint, ...(await s.available(ctx, opts).catch((e) => ({ ok: false, reason: (e as Error).message }))) })))
}

// ----- s3file:// : what may be read, and the signed read (main process only) -----

/** `s3file://<volume>/<url-encoded key>` -> { volume_id, key }, or a 403 CoreError. Only keys under comfy-shared/output/ of a volume the app knows; never `..`. */
export function guardS3FileUrl(url: string): { volume_id: string; key: string } {
  const no = (why: string) => new CoreError(403, `Only files of a known volume are served here (${why}).`)
  let u: URL
  try { u = new URL(String(url)) } catch { throw no('not a URL') }
  if (u.protocol !== 's3file:') throw no('not an s3file address')
  let key: string
  try { key = decodeURIComponent(u.pathname.replace(/^\/+/, '')) } catch { throw no('bad encoding') }
  if (u.search || u.hash) throw no('no query')
  // any file of the volume (the explorer previews plates, inputs and graphs as well as outputs; ADR-045 amendment 2026-12-03): a file, not a folder, a sane key, read-only (GET and HEAD, in the main process)
  if (!key || key.endsWith('/') || key.length > 1024) throw no('not a file')
  if (key.split('/').some((s) => !s || s === '.' || s === '..') || /[\\\u0000-\u001f]/.test(key)) throw no('bad path')
  const known = knownVolumes().find((v) => v.toLowerCase() === u.hostname.toLowerCase())
  if (!known) throw no('unknown volume')
  return { volume_id: known, key }
}

// a viewer reads many frames: the volume's record (RunPod answers it) is asked once a minute, not once a file; the cache holds the keys in this process only
const accessCache = new Map<string, { at: number; keys: string; a: Extract<Awaited<ReturnType<typeof podpull.s3ReadAccess>>, { ok: true }> }>()

/** The URL and signed headers (SigV4, Authorization header) for a read of a guarded s3file:// address, for the main process to send. RunPod's S3 API refuses a presigned query URL (401), so the signature rides in a header; it still never leaves the main process: not to a page, not to a log. */
export async function signGet(url: string, opts: { client?: volumeround.VolumeOpts['client']; aws?: podpull.AwsRunner; now?: Date; range?: string | null } = {}): Promise<{ url: string; headers: Record<string, string> }> {
  const g = guardS3FileUrl(url)
  const hit = accessCache.get(g.volume_id), keysNow = `${settings.lookup('RUNPOD_S3_ACCESS_KEY') || ''}:${settings.lookup('RUNPOD_S3_SECRET_KEY') || ''}`
  let a = hit && Date.now() - hit.at < 60_000 && hit.keys === keysNow ? hit.a : undefined
  if (!a) {
    const r = await podpull.s3ReadAccess(g.volume_id, { client: opts.client, aws: opts.aws })
    if (!r.ok) throw new CoreError(409, r.reason)
    accessCache.set(g.volume_id, { at: Date.now(), keys: keysNow, a: r }); a = r
  }
  const e = new URL(a.endpoint), range = opts.range && /^bytes=\d*-\d*$/.test(opts.range) ? opts.range : undefined
  return signHeaders({ host: e.host, path: `/${a.bucket}/${g.key}`, accessKey: a.id, secretKey: a.secret, region: a.region, now: opts.now, range })
}

// ----- the listing as a job (a live count for the window; Stop cancels it) -----
export interface OutputsJobStatus { state: 'listing' | 'done' | 'failed' | 'cancelled'; /** a folder listing, while it runs: the answer so far (the folder's own level, then the files below it as RunPod's S3 prints them), to show under the spinner */ partial_result?: Answer; /** lines the S3 listing has produced so far */ files_seen: number; /** known when the listing is done (one S3 listing has no folder count while it runs) */ folders_seen: number; elapsed_s: number; result?: Answer; error?: string }
interface OutputsJob { kind: 'all' | 'folder'; partial?: Answer; state: OutputsJobStatus['state']; files_seen: number; folders_seen: number; started: number; ended?: number; result?: Answer; error?: string; ac: AbortController }
const outJobs = new Map<string, OutputsJob>()
let outSeq = 0
function startJob(ctx: OutputCtx, o: ListOpts & { source?: string }): { job_id: string } {
  const id = `outputs-${Date.now().toString(36)}-${(outSeq++).toString(36)}`, ac = new AbortController()
  const kind: OutputsJob['kind'] = o.all ? 'all' : 'folder'
  for (const j of outJobs.values()) if (j.state === 'listing' && j.kind === kind) j.ac.abort()   // a second request of the same kind cancels the one still running (the whole tree and a folder run side by side)
  const job: OutputsJob = { kind, state: 'listing', files_seen: 0, folders_seen: 0, started: Date.now(), ac }
  outJobs.set(id, job); while (outJobs.size > 10) outJobs.delete(outJobs.keys().next().value as string)
  void (async () => {
    try {
      const { job: _j, ...rest } = o
      const res = (await listOutputs(ctx, { ...rest, source: rest.source ?? 'volume-s3', signal: ac.signal, onProgress: (n) => { job.files_seen = n }, ...(kind === 'folder' ? { onPartial: (a: Answer) => { if (job.state === 'listing') job.partial = a } } : {}) })) as Answer
      if (ac.signal.aborted) { job.state = 'cancelled'; return }
      job.result = res; delete job.partial; job.files_seen = Math.max(job.files_seen, res.total); job.folders_seen = Object.keys(res.folder_info ?? {}).length || res.folders.length; job.state = 'done'
    } catch (e) { job.state = ac.signal.aborted || (e as { status?: number }).status === 499 ? 'cancelled' : 'failed'; if (job.state === 'failed') job.error = (e as Error).message } finally { job.ended = Date.now() }
  })()
  return { job_id: id }
}
export function jobStatus(jobId: string): OutputsJobStatus {
  const j = outJobs.get(jobId); if (!j) throw new CoreError(404, `No such outputs listing: ${jobId}`)
  return { state: j.state, files_seen: j.files_seen, folders_seen: j.folders_seen, elapsed_s: Math.round(((j.ended ?? Date.now()) - j.started) / 100) / 10, ...(j.result ? { result: j.result } : j.partial && j.state === 'listing' ? { partial_result: j.partial } : {}), ...(j.error ? { error: j.error } : {}) }
}
export function jobCancel(jobId: string): OutputsJobStatus { const j = outJobs.get(jobId); if (!j) throw new CoreError(404, `No such outputs listing: ${jobId}`); if (j.state === 'listing') { j.ac.abort(); j.state = 'cancelled'; j.ended = Date.now() } return jobStatus(jobId) }
