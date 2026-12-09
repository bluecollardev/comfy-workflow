/**
 * After a shot run that succeeded, remove the depth cache's working passes (raw/, med/, fwd/) from the network volume (docs/ADR-098). OFF unless a person switched it on.
 * The cache node reuses a finished cache from DEPTH_CACHE_REPORT.json and depth/ alone, so those, and everything else in the folder, stay.
 *
 * This deletes files, so it only ever does LESS when in doubt: anything that cannot be read, listed or understood removes nothing, and the History says why.
 * Only keys that were listed, of the form <cache>/(raw|med|fwd)/<number>.exr, are removed, one by one; never a recursive delete. A failure here never fails a run.
 */
import { existsSync, readFileSync } from 'node:fs'
import { appendFile, mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as chunkrecord from './chunkrecord.js'
import { bad } from './errors.js'
import * as history from './history.js'
import * as modelsonly from './modelsonly.js'
import * as mounts from './mounts.js'
import { configDir, depthCleanupFile, queueFile } from './paths.js'
import * as podpull from './podpull.js'
import * as podvolume from './podvolume.js'
import * as preflight from './preflight.js'
import * as publish from './publish.js'
import * as shots from './shots.js'
import * as volumeround from './volumeround.js'

// ----- the switch: its own file, outside the Default Configuration, so no save, import, reset or MCP tool can change it -----
export interface Setting { enabled: boolean }
/** Off for anything but a file that clearly says on. */
export function enabled(): boolean {
  try { const d = JSON.parse(readFileSync(depthCleanupFile(), 'utf8')) as { version?: unknown; clear_depth_working?: unknown }; return d?.version === 1 && d.clear_depth_working === true } catch { return false }
}
export const get = (): Setting => ({ enabled: enabled() })
/** The window's switch (never an MCP tool). */
export async function set(on: unknown): Promise<Setting> {
  if (typeof on !== 'boolean') throw bad('Clear Depth Working Passes is on or off')
  const was = enabled(), f = depthCleanupFile(), tmp = `${f}.${process.pid}.tmp`
  await mkdir(dirname(f), { recursive: true })
  await writeFile(tmp, JSON.stringify({ version: 1, clear_depth_working: on }) + '\n', { mode: 0o600 })
  await rename(tmp, f)
  if (was !== on) history.record({ kind: 'change', area: 'configuration', action: `clear depth working passes after a run turned ${on ? 'on' : 'off'}`, what: 'Default Configuration' })
  return get()
}

// ----- the removal -----
export interface Ran {
  volume_id: string
  /** '' for a run started by hand */ shot: string
  /** the graphs that finished, as the Workflows panel names them */ graphs: string[]
  /** what the History calls this run */ what: string
  /** the queue task and the run job this is about: not counted as "another run" */ task_id?: string; job_id?: string
  pod_id?: string
  /** only a frame range of a graph ran: part of a shot, never cleared after */ ranged?: boolean
}

const OUTPUT = 'comfy-shared/output/'
const PASSES = 'raw|med|fwd'
const MORE_WEIGHTS = /\.(pt2|tensors|sft|ggml|pickle|h5|npz|npy)$/i
const isWeight = (k: string) => preflight.WEIGHTS.test(k) || MORE_WEIGHTS.test(k) || publish.isWeight(k)
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const mentions = (path: string, shot: string) => path.split('/').some((s) => s === shot || (s.startsWith(shot) && /^[._-]/.test(s.slice(shot.length))))
const why = (e: unknown) => publish.redact(String((e as Error)?.message ?? e)).slice(0, 300)
const size = (n: number) => (n >= 1e6 ? `${n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} MB`} (${n} bytes)` : `${n} bytes`)
const note = (action: string, what: string, detail: string) => { try { history.record({ kind: 'change', area: 'volume', action, what, detail }) } catch { /* the History never fails a run */ } }
const kept = (what: string, run: string, reason: string) => note('kept depth working passes', what, `nothing removed (${run}): ${reason}`)

type Graphs = (volumeId: string, path: string) => Promise<string>
const graphReader = (opts: volumeround.VolumeOpts): Graphs => {
  const seen = new Map<string, Promise<string>>()
  return (volumeId, path) => { const k = `${volumeId}/${path}`; let got = seen.get(k); if (!got) { got = preflight.readKey(volumeId, `comfy-shared/workflows/${path}`, opts); seen.set(k, got) } return got }
}

/** Does this graph use the cache folder? A graph that cannot be understood throws: not knowing is never "no". */
function usesCache(text: string, dir: string): boolean {
  const { caches, unclear } = preflight.depthCachesOf(text)
  if (unclear.length) throw new Error(unclear[0])
  // any other way of naming it (a Load node, $OUTPUT, a relative path)
  const flat = JSON.stringify(JSON.parse(text)).replace(/\\\\/g, '/').replace(/\/{2,}/g, '/')
  return caches.some((c) => c.folder === dir) || new RegExp(`${esc(dir.slice(OUTPUT.length))}(?=["/])`).test(flat)
}

/** Who else is, or will be, working with this cache or its shot: a reason in words, or '' for nobody. Anything that cannot be looked at is a reason. */
async function otherUser(r: Ran, dir: string, read: Graphs): Promise<string> {
  const rel = dir.slice(OUTPUT.length)
  const sameShot = (shot: string) => !!shot && (shot === r.shot || mentions(rel, shot))
  const graphsUse = async (who: string, volumeId: string, paths: string[]): Promise<string> => {
    if (r.shot && paths.some((p) => mentions(p, r.shot))) return `${who} runs a graph of ${r.shot}`
    if (volumeId && volumeId !== r.volume_id) return ''
    for (let i = 0; i < paths.length; i += 8) {
      const got = await Promise.all(paths.slice(i, i + 8).map(async (p) => { try { return usesCache(await read(r.volume_id, p), dir) ? `${who} uses this cache (${p})` : '' } catch (e) { return `${who}: its graph ${p} could not be checked (${why(e)})` } }))
      const hit = got.find(Boolean)
      if (hit) return hit
    }
    return ''
  }
  // the queue (this process's, or the owner's file)
  if (existsSync(queueFile())) { try { const q = JSON.parse(readFileSync(queueFile(), 'utf8')) as { tasks?: unknown }; if (!Array.isArray(q.tasks)) throw new Error('no tasks list') } catch (e) { return `the queue file could not be read (${why(e)})` } }
  const queue = await import('./queue.js')
  const view = queue.list()
  for (const t of view.tasks) {
    if (t.kind !== 'run' || t.id === r.task_id || !['running', 'waiting', 'held', 'interrupted'].includes(t.state)) continue
    const who = `the queue task ${t.round} ${t.shot ?? ''} (${t.state})`
    if (sameShot(t.shot ?? '')) return `${who} is of the same shot`
    if (!t.graphs) { if (t.state === 'interrupted') continue; return `${who}: its graphs are not known yet` }
    const hit = await graphsUse(who, view.imports.find((i) => i.id === t.import_id)?.volume_id ?? '', t.graphs)
    if (hit) return hit
  }
  // runs of this process: by hand, a frame range of a split, a chunked job
  const [runflows, chunking, runsplit] = await Promise.all([import('./runflows.js'), import('./chunking.js'), import('./runsplit.js')])
  for (const j of runflows.activeRuns()) {
    if (j.id === r.job_id) continue
    const hit = await graphsUse(`a run under way on pod ${j.pod_id}`, podvolume.recall(j.pod_id), j.paths)
    if (hit) return hit
  }
  for (const j of chunking.activeRuns()) {
    if (j.path === 'graph') return `a chunked job is running on pod ${j.pod_id} with a graph that cannot be checked`
    const hit = await graphsUse(`a chunked job on pod ${j.pod_id}`, podvolume.recall(j.pod_id), [j.path])
    if (hit) return hit
  }
  for (const j of runsplit.status().filter((x) => x.state === 'running')) {
    const hit = await graphsUse(`the split run ${j.id}`, '', [j.path])
    if (hit) return hit
  }
  // chunked runs of any process on this PC (also one whose process stopped: its chunks may still run on the pod)
  const records = await chunkrecord.list()
  if (records.corrupt.length) return `a chunked run's record cannot be read (${records.corrupt[0]})`
  for (const c of records.records) {
    if (c.state !== 'running' || c.job_id === r.job_id) continue
    const hit = await graphsUse(`a chunked run on pod ${c.pod_name || c.pod_id}`, podvolume.recall(c.pod_id), c.job_paths.slice(c.index))
    if (hit) return hit
  }
  return ''
}

function lockedReason(r: Ran, dir: string, texts: string[]): string {
  const names = [dir, r.shot, ...r.graphs]
  if (names.some((n) => volumeround.isLockedPath(n) || [...volumeround.LOCKED_SHOTS].some((s) => n.toLowerCase().includes(s.toLowerCase())))) return 'a locked shot'
  const tracker = shots.lockedShots(mounts.load().folders?.project)
  const locked = [...tracker.shots].filter((s) => [...names, ...texts].some((n) => shots.shotsNamed(n).includes(s) || mentions(n, s)))
  return locked.length ? `a locked shot (${locked.join(', ')}, in the project tracker)` : ''
}

interface Cache { folder: string; first?: number; last?: number }
async function clearOne(r: Ran, cache: Cache, texts: string[], read: Graphs, opts: volumeround.VolumeOpts): Promise<void> {
  const dir = cache.folder
  const keep = (reason: string) => kept(dir, r.what, reason)
  if (!dir.startsWith(OUTPUT) || !/\/depth_cache[^/]*$/.test(dir)) return keep('only a depth_cache folder under comfy-shared/output is cleared')
  if (dir.split('/').some((s) => /^(models|tensors)$/i.test(s))) return keep('a models or tensors folder is never touched')
  const locked = lockedReason(r, dir, texts)
  if (locked) return keep(locked)
  const named = new RegExp(`${esc(dir.slice(dir.lastIndexOf('/') + 1))}/+(${PASSES})(?![A-Za-z0-9_])`)
  if (texts.some((t) => named.test(JSON.stringify(JSON.parse(t))))) return keep('a graph of this run reads or writes raw, med or fwd itself')

  const files = (await preflight.list(r.volume_id, dir, opts)).filter((f) => f.key.startsWith(`${dir}/`))
  const pass = new RegExp(`^${esc(dir)}/(${PASSES})/\\d+\\.exr$`)
  const working = files.filter((f) => pass.test(f.key))
  if (!working.length) return   // nothing to remove (already cleared)
  const weight = files.find((f) => isWeight(f.key))
  if (weight) return keep(`the folder holds a model weight file (${weight.key}), and weights are never deleted`)

  const reportKey = `${dir}/DEPTH_CACHE_REPORT.json`
  if (!files.some((f) => f.key === reportKey)) return keep('there is no DEPTH_CACHE_REPORT.json: the cache is not finished')
  let report: { frames?: unknown; first?: unknown; last?: unknown; params?: unknown }
  try { report = JSON.parse(await preflight.readKey(r.volume_id, reportKey, opts)) } catch (e) { return keep(`the report could not be read (${why(e)})`) }
  const { frames, first, last, params } = report ?? {}
  if (!Number.isInteger(frames) || !Number.isInteger(first) || !Number.isInteger(last) || (frames as number) < 1 || (last as number) - (first as number) + 1 !== frames || !params || typeof params !== 'object') return keep('the report does not say its frame count and range clearly')
  if ((cache.first !== undefined && cache.first !== first) || (cache.last !== undefined && cache.last !== last)) return keep(`the report is for frames ${first}-${last}, the graph for ${cache.first}-${cache.last}`)
  const depth = files.filter((f) => f.key.startsWith(`${dir}/depth/`))
  const numbers = new Set<number>()
  for (const f of depth) {
    const m = /^(\d+)\.exr$/.exec(f.key.slice(dir.length + '/depth/'.length))
    if (m && f.bytes > 0 && Number(m[1]) >= (first as number) && Number(m[1]) <= (last as number)) numbers.add(Number(m[1]))
  }
  if (depth.length !== frames || numbers.size !== frames) return keep(`depth/ holds ${depth.length} file(s), ${numbers.size} of them whole frames of ${first}-${last}; the report says ${frames}`)

  const busy = await otherUser(r, dir, read)
  if (busy) return keep(busy)
  const a = await podpull.s3ReadAccess(r.volume_id, opts)
  if (!a.ok) return keep(a.reason)
  // looked at again at the last moment: the listing and the checks took a while
  if (!enabled() || mounts.dryRun(mounts.load())) return
  const late = await otherUser(r, dir, read)
  if (late) return keep(late)

  // written down before anything goes; if it cannot be, nothing goes
  const log = join(configDir(), `deleted-depth-caches-${new Date().toISOString().slice(0, 10)}.tsv`)
  await mkdir(configDir(), { recursive: true })
  await appendFile(log, working.map((f) => `${r.volume_id}\t${f.key}\n`).join(''))
  const aws = opts.aws ?? podpull.defaultAws
  const gone: typeof working = [], failed: string[] = []
  for (let i = 0; i < working.length; i += 8) {
    await Promise.all(working.slice(i, i + 8).map(async (f) => {
      const ok = await aws(['s3', 'rm', `s3://${a.bucket}/${f.key}`, '--only-show-errors', '--endpoint-url', a.endpoint, '--region', a.region], { AWS_ACCESS_KEY_ID: a.id, AWS_SECRET_ACCESS_KEY: a.secret }, { stallMs: 30_000 }).then((x) => x.code === 0, () => false)
      if (ok) gone.push(f); else failed.push(f.key)
    }))
    if (failed.length >= 8) break   // the volume is refusing: stop asking
  }
  const left = working.length - gone.length
  if (left) await appendFile(log, working.filter((f) => !gone.includes(f)).map((f) => `${r.volume_id}\t${f.key}\tNOT REMOVED\n`).join('')).catch(() => undefined)
  const bytes = gone.reduce((n, f) => n + f.bytes, 0)
  note(gone.length ? 'cleared depth working passes' : 'could not remove depth working passes', dir, `${gone.length} file(s), ${size(bytes)} removed from raw, med and fwd; depth/ and the report are kept (${r.what})${left ? `; ${left} could not be removed` : ''}; the list is in ${log}`)
}

/** One removal per cache folder at a time in this process. */
const working = new Map<string, Promise<void>>()
function oneAtATime(key: string, fn: () => Promise<void>): Promise<void> {
  const next: Promise<void> = (working.get(key) ?? Promise.resolve()).then(fn).finally(() => { if (working.get(key) === next) working.delete(key) })
  working.set(key, next.catch(() => undefined))
  return next
}

/** A run succeeded: remove the working passes of the depth caches its graphs build. Does nothing unless the switch is on; never throws. */
export async function afterSuccess(r: Ran, opts: volumeround.VolumeOpts = {}): Promise<void> {
  try {
    if (!enabled() || mounts.dryRun(mounts.load()) || !r.volume_id || !r.graphs.length) return
    const no = modelsonly.deleteRefusal(r.volume_id, 'removing depth working passes'); if (no) return kept(r.volume_id, r.what, no)
    const read = graphReader(opts)
    const texts: string[] = [], caches = new Map<string, Cache>()
    for (const g of r.graphs) {
      try {
        const text = await read(r.volume_id, g)
        const found = preflight.depthCachesOf(text)
        if (found.unclear.length) return kept(g, r.what, found.unclear[0])
        texts.push(text)
        for (const c of found.caches) {
          const had = caches.get(c.folder)
          if (had && (had.first !== c.first || had.last !== c.last)) return kept(c.folder, r.what, 'two graphs of this run build this cache with different frame ranges')
          caches.set(c.folder, c)
        }
      } catch (e) { return kept(g, r.what, `the graph could not be read, so what it uses is not known (${why(e)})`) }
    }
    if (!caches.size) return
    const seen = r.pod_id ? podvolume.recall(r.pod_id) : ''
    for (const c of caches.values()) {
      if (r.ranged) { kept(c.folder, r.what, 'only a frame range ran: part of a shot'); continue }
      if (seen && seen !== r.volume_id) { kept(c.folder, r.what, `the pod's volume (${seen}) is not the one this run is recorded on (${r.volume_id})`); continue }
      try { await oneAtATime(`${r.volume_id}/${c.folder}`, () => clearOne(r, c, texts, read, opts)) } catch (e) { kept(c.folder, r.what, why(e)) }
    }
  } catch (e) { kept(r.what, r.what, why(e)) }
}
