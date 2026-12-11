/**
 * Before a pod is rented: what a run would write over, and what on the volume would make it fail (docs/ADR-091). The graph says where it writes; the folders are listed.
 *  - files an overwriting writer would replace, and anything that cannot be checked: the run waits for a person's yes.
 *  - frames already in a never-overwrite writer's folder: the run is likely to stop with "frames exist". Frames are NEVER removed here.
 *  - an unfinished depth cache (no report, or fewer depth frames than it says): the cache node stops with "cache folder is not empty". Its files may be cleared, on a yes.
 */
import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { CoreError } from './errors.js'
import { isOcio } from './ocionodes.js'
import * as history from './history.js'
import * as modelsonly from './modelsonly.js'
import * as mounts from './mounts.js'
import * as podpull from './podpull.js'
import * as volumeround from './volumeround.js'
import { configDir } from './paths.js'

export interface Problem {
  shot: string
  /** overwrite: existing files this run writes over. may-overwrite: files in the folder of a writer whose behaviour the app does not know. frames-exist: a never-overwrite writer's folder has frames. cache-unfinished: blocks. unchecked: it could not be looked at. */
  code: 'overwrite' | 'may-overwrite' | 'frames-exist' | 'cache-unfinished' | 'unchecked'
  /** what an approval names: the folder (or `unchecked:<shot>`) */ folder: string
  files: number; message: string
  /** only an unfinished depth cache */ clearable: boolean
  /** a person's yes lets the run start; an unfinished cache cannot be approved, only cleared */ approvable: boolean
}
export interface Writer { node: string; folder: string; /** never: refuses existing files. overwrites: replaces them. unknown: not known to the app */ mode: 'never' | 'overwrites' | 'unknown'; /** which file names it writes (overwrites only) */ match?: string }
export interface Targets { writers: Writer[]; caches: string[]; /** a writer whose destination is wired in from another node: it cannot be read from the graph */ unreadable: string[] }

const OUTPUT = 'comfy-shared/output/'
export const WEIGHTS = /\.(safetensors|ckpt|pt|pth|bin|gguf|onnx|pkl)$/i
/** Writers that refuse to write over a file (read from their code). */
const NEVER = new Set(['BincWritePlateDPXChunk', 'BincWritePlateDPX', 'BincWriteGenDPX', 'BincWriteGenDPX_v002', 'BincSaveImage16'])
/** Core savers number their files, so they never replace one; encoders of the NF pack refuse an existing file and their paths are inputs. */
const SAFE = new Set(['SaveImage', 'PreviewImage', 'SaveVideo', 'SaveAnimatedPNG', 'SaveAnimatedWEBP', 'SaveAudio', 'VHS_VideoCombine', 'BincEncodeSBSFromDPX', 'BincEncodeSpatialMVHEVCFromDPX', 'BincDepthCacheBuild'])
const clean = (k: string) => (k.split('/').includes('..') ? '' : k.replace(/\/+/g, '/').replace(/\/+$/, ''))
/** A pod path on the volume, as its key; '' when it is not under comfy-shared/output. */
const keyOf = (p: unknown): string => { const m = /^\/?(?:workspace\/)?(comfy-shared\/output(?:\/.*)?)$/.exec(typeof p === 'string' ? p.trim() : ''); return m ? clean(m[1]) : '' }
/** OCIO Write's folder: empty, $OUTPUT or a relative path is under the output folder; an absolute path is taken as written. */
const ocioFolder = (p: unknown): string => {
  const s = String(p ?? '').trim().replace(/^"|"$/g, '')
  if (/^\$OUTPUT(?=$|[/\\])/i.test(s)) return clean(`comfy-shared/output/${s.slice(7).replace(/^[/\\]+/, '')}`)
  return s.startsWith('/') ? keyOf(s) : clean(`comfy-shared/output/${s}`)
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const EXT: Record<string, string> = { exr: 'exr', tiff: 'tiff?', png: 'png', jpeg: 'jpe?g', dpx: 'dpx' }
/** The names an OCIO Write gives its files (its _write_output_paths): `<name>[_<colourspace>][.<number>].<ext>`. */
const ocioNames = (name: unknown, container: unknown, still: unknown, tagged: boolean): string => {
  const stem = esc(String(name ?? '').trim() || 'ocio_out') + (tagged ? '(_[^/]*?)?' : '')
  const ext = EXT[String(still)] ?? '[a-z0-9]+'
  if (container === 'video') return `^${stem}\\.(mov|mp4|mkv|mxf|webm|avi)$`
  if (container === 'sequence') return `^${stem}\\.\\d{4,}\\.${ext}$`
  return `^${stem}(\\.\\d{4,})?\\.${ext}$`
}
// widget order of OCIO Write, for a graph that does not name its widgets
const OCIO_ORDER = ['profile', 'input_colorspace', 'output_colorspace', 'container', 'still_format', 'video_codec', 'bit_depth', 'compression', 'auto_range', 'first_frame', 'last_frame', 'start_number', 'source_start', 'raw_data', 'colorspace_in_name', 'output_folder', 'filename']

type UiNode = { type?: string; mode?: number; widgets_values?: unknown[]; inputs?: { name?: string; link?: unknown; widget?: unknown }[] }
type Node = { type: string; names: string[]; get: (name: string) => unknown; wired: (name: string) => boolean; values: unknown[] }

function nodesOf(g: Record<string, unknown>): Node[] {
  if (Array.isArray(g.nodes)) {
    const all = [...(g.nodes as UiNode[]), ...(((g.definitions as { subgraphs?: { nodes?: UiNode[] }[] })?.subgraphs) ?? []).flatMap((s) => s.nodes ?? [])]
    return all.filter((n) => !n.mode).map((n) => {   // mode 2 muted, 4 bypassed: they do not run
      const type = String(n.type), named = (n.inputs ?? []).filter((i) => i.widget).map((i) => String(i.name))
      const order = isOcio(type, 'OCIOWrite') ? (named.includes('output_folder') && named.indexOf('output_folder') >= 10 ? named : OCIO_ORDER) : type === 'BincWritePlateDPXChunk' ? ['', 'output_folder'] : type === 'BincDepthCacheBuild' ? ['', 'first_frame', 'last_frame', 'cache_folder'] : named
      const values = n.widgets_values ?? []
      return { type, names: [...new Set([...(n.inputs ?? []).map((i) => String(i.name)), ...order.filter(Boolean)])], values: Array.isArray(values) ? values : Object.values(values), get: (k: string) => (Array.isArray(values) ? values[order.indexOf(k)] : (values as Record<string, unknown>)[k]), wired: (k: string) => (n.inputs ?? []).some((i) => i.name === k && i.link != null) }
    })
  }
  // an API-format graph: inputs by name; a wire is a [node, slot] pair
  return Object.values(g).filter((n): n is { class_type: string; inputs?: Record<string, unknown> } => !!n && typeof (n as { class_type?: unknown }).class_type === 'string').map((n) => ({
    type: n.class_type, names: Object.keys(n.inputs ?? {}), values: Object.values(n.inputs ?? {}), get: (k: string) => (n.inputs ?? {})[k], wired: (k: string) => Array.isArray((n.inputs ?? {})[k]),
  }))
}

/** An input that names where a node writes. */
const OUT_INPUT = /^(out|output|save|export|dest|destination)(_?(dir|directory|folder|path|file|root))?$|^(output_|out_|save_|export_)\w*(dir|folder|path|file)$/i
const WRITES = /write|save|export|encode|render|carry|review|stick|dump/i
const READS = /read|load|preview/i
/** Any other node: it writes when it has an output input, or its name says so. A destination that cannot be followed is "unreadable", never dropped. */
function writerOf(n: Node, out: Targets): void {
  const never = NEVER.has(n.type)
  const named = n.names.filter((k) => OUT_INPUT.test(k))
  if (named.some((k) => n.wired(k))) { out.unreadable.push(n.type); return }
  const writes = never || named.length > 0 || WRITES.test(n.type) && !READS.test(n.type)
  if (!writes && READS.test(n.type)) return
  const folders = new Set<string>()
  for (const k of named) {
    const v = n.get(k)
    if (typeof v !== 'string' || !v.trim()) continue
    const key = keyOf(v)
    if (key.startsWith(OUTPUT)) folders.add(key)
    else if (v.includes('/') || v.includes('\\')) out.unreadable.push(n.type)   // outside the output folder, relative or with ..
  }
  if (!(n.type === 'BincWritePlateDPXChunk' && folders.size)) for (const v of n.values) { const key = keyOf(v); if (key.startsWith(OUTPUT)) folders.add(key) }
  if (writes && !folders.size && !named.length && n.wired('path')) out.unreadable.push(n.type)
  for (const folder of folders) out.writers.push({ node: n.type, folder, mode: never ? 'never' : 'unknown' })
}

/** Where a graph writes. Throws when the text is not a graph: not knowing is never read as "writes nothing". */
export function targetsOf(text: string): Targets {
  const out: Targets = { writers: [], caches: [], unreadable: [] }
  const nodes = nodesOf(JSON.parse(text))
  if (!nodes.length) throw new Error('not a workflow graph')
  for (const n of nodes) {
    if (n.type === 'BincDepthCacheBuild') { const k = keyOf(n.get('cache_folder')); if (k) out.caches.push(k) }
    else if (isOcio(n.type, 'OCIOWrite')) {
      if (n.wired('output_folder') || n.wired('filename')) { out.unreadable.push(n.type); continue }
      const folder = ocioFolder(n.get('output_folder'))
      if (folder) out.writers.push({ node: n.type, folder, mode: 'overwrites', match: ocioNames(n.get('filename'), n.get('container'), n.get('still_format'), n.get('colorspace_in_name') !== false && n.get('colorspace_in_name') !== 'false') })
    } else if (!SAFE.has(n.type)) writerOf(n, out)
  }
  return out
}
/**
 * The depth caches a graph BUILDS, read strictly for removing their working passes (docs/ADR-098). Unlike `targetsOf().caches` (a warning), nothing is guessed here:
 * a folder wired in from another node, or one that is not written as /workspace/comfy-shared/output/..., is `unclear`, never skipped. Throws when the text is not a graph.
 */
export function depthCachesOf(text: string): { caches: { folder: string; first?: number; last?: number }[]; unclear: string[] } {
  const caches: { folder: string; first?: number; last?: number }[] = [], unclear: string[] = []
  const nodes = nodesOf(JSON.parse(text))
  if (!nodes.length) throw new Error('not a workflow graph')
  for (const n of nodes) {
    if (n.type !== 'BincDepthCacheBuild') continue
    if (n.wired('cache_folder')) { unclear.push('the cache folder is wired in from another node'); continue }
    const v = n.get('cache_folder'), path = typeof v === 'string' ? v.trim().replace(/\/{2,}/g, '/').replace(/\/+$/, '') : ''
    if (!path.startsWith(`/workspace/${OUTPUT}`) || path.split('/').some((s) => s === '.' || s === '..') || /[\\\u0000-\u001f]/.test(path)) { unclear.push(`the cache folder ${JSON.stringify(v ?? null)} is not a folder under /workspace/comfy-shared/output`); continue }
    const frame = (k: string) => { const x = n.get(k); return !n.wired(k) && x !== '' && x != null && Number.isInteger(Number(x)) ? Number(x) : undefined }
    caches.push({ folder: path.slice('/workspace/'.length), first: frame('first_frame'), last: frame('last_frame') })
  }
  return { caches, unclear }
}
export const merge = (all: Targets[]): Targets => ({
  writers: [...new Map(all.flatMap((t) => t.writers).map((w) => [`${w.mode}|${w.folder}|${w.match ?? ''}`, w])).values()],
  caches: [...new Set(all.flatMap((t) => t.caches))], unreadable: [...new Set(all.flatMap((t) => t.unreadable))],
})

type Listed = { key: string; bytes: number; /** as `aws s3 ls` prints it: this computer's local time */ modified?: string }[]
/** Everything under a folder of the volume (also used for a run's outputs, docs/ADR-094). Only "nothing there" is empty (aws s3 ls exits 1 and says nothing); any other failure throws, so it is never read as empty. */
export async function list(volumeId: string, folder: string, opts: volumeround.VolumeOpts = {}): Promise<Listed> {
  const a = await podpull.s3ReadAccess(volumeId, opts)
  if (!a.ok) throw new CoreError(409, a.reason)
  const r = await (opts.aws ?? podpull.defaultAws)(['s3', 'ls', `s3://${a.bucket}/${folder}/`, '--recursive', '--endpoint-url', a.endpoint, '--region', a.region], { AWS_ACCESS_KEY_ID: a.id, AWS_SECRET_ACCESS_KEY: a.secret }, { stallMs: 30_000 })
  if (r.code === 1 && !r.stderr.trim()) return []
  if (r.code !== 0) throw new CoreError(502, `${folder} could not be listed: ${r.stderr.trim().slice(0, 200) || `exit ${r.code}`}`)
  return r.stdout.split('\n').flatMap((line) => { const m = /^(\d{4}-\d\d-\d\d)\s+(\d\d:\d\d:\d\d)\s+(\d+)\s+(.+)$/.exec(line); return m && !m[4].endsWith('/') ? [{ key: m[4], bytes: Number(m[3]), modified: `${m[1]}T${m[2]}` }] : [] })
}

async function cacheState(volumeId: string, folder: string, opts: volumeround.VolumeOpts): Promise<{ files: string[]; unfinished: boolean; why: string }> {
  const files = (await list(volumeId, folder, opts)).map((k) => k.key).filter((k) => k.startsWith(`${folder}/`))
  if (!files.length) return { files, unfinished: false, why: '' }
  const depth = files.filter((k) => k.startsWith(`${folder}/depth/`)).length
  if (!files.includes(`${folder}/DEPTH_CACHE_REPORT.json`)) return { files, unfinished: true, why: `no completion report; ${depth} depth frame(s)` }
  return { files, unfinished: depth === 0, why: depth === 0 ? 'a report but no depth frames' : '' }
}

const unchecked = (shot: string, why: string): Problem => ({ shot, code: 'unchecked', folder: `unchecked:${shot}`, files: 0, clearable: false, approvable: true, message: `The app could not check what this run would write over: ${why}` })

export async function checkShot(volumeId: string, shot: string, targets: Targets, opts: volumeround.VolumeOpts = {}): Promise<Problem[]> {
  const out: Problem[] = []
  if (targets.unreadable.length) out.push(unchecked(shot, `where ${targets.unreadable.join(', ')} writes is wired in from another node.`))
  const seen = new Map<string, Listed>()
  const here = async (folder: string) => { let got = seen.get(folder); if (!got) { got = (await list(volumeId, folder, opts)).filter((k) => k.key.startsWith(`${folder}/`)); seen.set(folder, got) } return got }
  const found = new Map<string, { code: Problem['code']; folder: string; keys: Set<string>; node: string }>()
  const failed: string[] = []
  for (const w of targets.writers) {
    let all: Listed
    try { all = await here(w.folder) } catch (e) { failed.push((e as Error).message.slice(0, 200)); continue }
    const files = all.filter((k) => !k.key.slice(w.folder.length + 1).includes('/') || w.mode === 'unknown')
    const name = (k: string) => k.slice(k.lastIndexOf('/') + 1)
    const hit = w.mode === 'overwrites' ? files.filter((k) => new RegExp(w.match!, 'i').test(name(k.key))) : w.mode === 'never' ? files.filter((k) => /\.(dpx|exr|png|tiff?)$/i.test(k.key)) : files
    if (!hit.length) continue
    const code: Problem['code'] = w.mode === 'overwrites' ? 'overwrite' : w.mode === 'never' ? 'frames-exist' : 'may-overwrite'
    const at = found.get(`${code}|${w.folder}`) ?? { code, folder: w.folder, keys: new Set<string>(), node: w.node }
    for (const k of hit) at.keys.add(k.key)
    found.set(`${code}|${w.folder}`, at)
  }
  for (const f of found.values()) {
    const n = f.keys.size, dpx = [...f.keys].filter((k) => /\.dpx$/i.test(k)).length, what = dpx === n ? `${n} DPX frame(s)` : `${n} file(s)${dpx ? ` (${dpx} DPX)` : ''}`
    out.push({ shot, code: f.code, folder: f.folder, files: n, clearable: false, approvable: true, message: f.code === 'overwrite' ? `This run WRITES OVER ${what} already in ${f.folder}.` : f.code === 'may-overwrite' ? `${what} are already in ${f.folder}, and the app does not know whether ${f.node} writes over them.` : `${what} are already in ${f.folder}: ${f.node} never overwrites, so the run is likely to stop with "frames exist".` })
  }
  for (const folder of targets.caches) {
    let c: Awaited<ReturnType<typeof cacheState>>
    try { c = await cacheState(volumeId, folder, opts) } catch (e) { failed.push((e as Error).message.slice(0, 200)); continue }
    if (c.unfinished) out.push({ shot, code: 'cache-unfinished', folder, files: c.files.length, clearable: true, approvable: false, message: `The depth cache in ${folder} is unfinished (${c.why}, ${c.files.length} file(s)): the run would stop with "cache folder is not empty".` })
  }
  if (failed.length) out.push(unchecked(shot, [...new Set(failed)].join(' ')))
  return out
}

/** Graph texts of a shot -> its problems. A graph that is not one, or a folder that cannot be listed, is said as `unchecked`, never passed over. */
export async function checkTexts(volumeId: string, shot: string, texts: string[], opts: volumeround.VolumeOpts = {}): Promise<Problem[]> {
  if (!texts.length) return [unchecked(shot, 'none of its graphs could be read.')]
  const read: Targets[] = [], bad: string[] = []
  for (const t of texts) { try { read.push(targetsOf(t)) } catch (e) { bad.push((e as Error).message.slice(0, 200)) } }
  const out = read.length ? await checkShot(volumeId, shot, merge(read), opts).catch((e) => [unchecked(shot, (e as Error).message.slice(0, 300))]) : []
  if (bad.length && !out.some((p) => p.code === 'unchecked')) out.push(unchecked(shot, `${bad.length} graph(s) could not be understood.`))
  return out
}

export async function readKey(volumeId: string, key: string, opts: volumeround.VolumeOpts): Promise<string> {
  const a = await podpull.s3ReadAccess(volumeId, opts)
  if (!a.ok) throw new CoreError(409, a.reason)
  const r = await (opts.aws ?? podpull.defaultAws)(['s3', 'cp', `s3://${a.bucket}/${key}`, '-', '--endpoint-url', a.endpoint, '--region', a.region], { AWS_ACCESS_KEY_ID: a.id, AWS_SECRET_ACCESS_KEY: a.secret }, { stallMs: 20_000 })
  if (r.code !== 0) throw new CoreError(502, `${key} could not be read.`)
  return r.stdout
}

/** The exact graphs a run will send (paths under comfy-shared/workflows/, as the queue holds them). */
export async function checkGraphs(volumeId: string, shot: string, graphs: string[], opts: volumeround.VolumeOpts = {}): Promise<Problem[]> {
  if (mounts.dryRun(mounts.load())) return []
  try { return await checkTexts(volumeId, shot, await Promise.all(graphs.map((g) => readKey(volumeId, `comfy-shared/workflows/${g}`, opts))), opts) } catch (e) { return [unchecked(shot, (e as Error).message.slice(0, 300))] }
}

/** The graphs of a round on a volume, per shot (the pod-converted twins and handoff files are not graphs a person wrote). */
export async function roundGraphs(volumeId: string, round: string, shots: string[], opts: volumeround.VolumeOpts = {}): Promise<Record<string, string[]>> {
  const base = `comfy-shared/workflows/${round}`
  return (await list(volumeId, base, opts)).map((k) => k.key)
    .filter((k) => /\.json$/i.test(k) && !/([_-]api|(^|\/)api|handoff|manifest)\.json$/i.test(k) && shots.includes(k.slice(base.length + 1).split('/')[0]))
    .reduce((by, k) => { (by[k.slice(base.length + 1).split('/')[0]] ??= []).push(k.slice('comfy-shared/workflows/'.length)); return by }, {} as Record<string, string[]>)
}

/** Every problem of the shots asked about, before an import. */
export async function check(volumeId: string, round: string, shots: string[], opts: volumeround.VolumeOpts = {}): Promise<{ problems: Problem[]; checked: number }> {
  if (!shots.length || mounts.dryRun(mounts.load())) return { problems: [], checked: 0 }
  let graphs: Record<string, string[]>
  try { graphs = await roundGraphs(volumeId, round, shots, opts) } catch (e) { return { problems: shots.map((s) => unchecked(s, (e as Error).message.slice(0, 300))), checked: 0 } }
  const problems: Problem[] = []
  for (let i = 0; i < shots.length; i += 6) problems.push(...(await Promise.all(shots.slice(i, i + 6).map((shot) => checkGraphs(volumeId, shot, graphs[shot] ?? [], opts)))).flat())
  return { problems: problems.sort((a, b) => a.shot.localeCompare(b.shot, undefined, { numeric: true })), checked: shots.filter((s) => graphs[s]?.length).length }
}

/** Remove the files of an UNFINISHED depth cache, on a yes. Looked at again first; never a finished cache, a locked shot, or a folder holding weights. Every removed key is written down. */
export async function clearCache(volumeId: string, folder: string, o: { confirmed?: boolean } = {}, opts: volumeround.VolumeOpts = {}): Promise<{ removed: number; failed: string[]; left: number }> {
  modelsonly.assertNotDeletable(volumeId, 'clearing a depth cache')
  if (o.confirmed !== true) throw new CoreError(400, 'Removing files needs a yes: confirmed must be true.')
  const dir = keyOf(folder)
  if (!dir || !dir.startsWith(OUTPUT) || !/\/depth_cache[^/]*$/.test(dir)) throw new CoreError(400, 'Only a depth_cache folder under comfy-shared/output can be cleared.')
  if (volumeround.isLockedPath(dir) || dir.split('/').some((s) => volumeround.LOCKED_SHOTS.has(s))) throw new CoreError(403, 'Refused: a locked shot.')
  const queue = await import('./queue.js')
  if (queue.list().tasks.some((t) => t.state === 'running' && t.shot && dir.split('/').includes(t.shot))) throw new CoreError(409, 'A run of this shot is under way: its cache is being built, not left behind. Nothing is removed.')
  const c = await cacheState(volumeId, dir, opts)
  if (!c.unfinished) throw new CoreError(409, 'This cache is not unfinished (or is empty): nothing is removed.')
  if (c.files.some((k) => WEIGHTS.test(k))) throw new CoreError(403, 'Refused: the folder holds model weights, which are never deleted.')
  const a = await podpull.s3ReadAccess(volumeId, opts)
  if (!a.ok) throw new CoreError(409, a.reason)
  await mkdir(configDir(), { recursive: true })
  await appendFile(join(configDir(), `deleted-depth-caches-${new Date().toISOString().slice(0, 10)}.tsv`), c.files.map((k) => `${volumeId}\t${k}\n`).join(''))
  const aws = opts.aws ?? podpull.defaultAws, failed: string[] = []
  const rm = async (key: string) => (await aws(['s3', 'rm', `s3://${a.bucket}/${key}`, '--only-show-errors', '--endpoint-url', a.endpoint, '--region', a.region], { AWS_ACCESS_KEY_ID: a.id, AWS_SECRET_ACCESS_KEY: a.secret }, { stallMs: 30_000 })).code === 0
  for (let i = 0; i < c.files.length; i += 8) await Promise.all(c.files.slice(i, i + 8).map(async (k) => { if (!(await rm(k))) failed.push(k) }))
  // the emptied subfolders too (the node refuses a folder that holds even empty ones); best effort
  for (const sub of [...new Set(c.files.map((k) => k.slice(0, k.lastIndexOf('/'))))].filter((d) => d !== dir)) await rm(`${sub}/`)
  await rm(`${dir}/`)
  const left = (await list(volumeId, dir, opts)).length
  history.record({ kind: 'change', area: 'volume', action: 'cleared an unfinished depth cache', what: dir, detail: `${c.files.length - failed.length} file(s) removed (${c.why})${failed.length ? `; ${failed.length} could not be removed` : ''}` })
  return { removed: c.files.length - failed.length, failed, left }
}
