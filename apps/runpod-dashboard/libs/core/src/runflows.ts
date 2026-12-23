/**
 * Run workflows (ADR-037): list the graphs in a pod's Workflows panel, and (next) run chosen ones on that pod, logging every error to the history.
 * The panel holds UI graphs; ComfyUI queues only API graphs, so running converts each one first (see ADR-037).
 */
import { writtenFiles, madeOf } from './writers.js'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { configDir } from './paths.js'
import { CoreError } from './errors.js'
import * as history from './history.js'
import * as failures from './failures.js'
import * as mounts from './mounts.js'
import * as pods from './pods.js'
import * as rp from './runpod.js'
import * as podpull from './podpull.js'
import * as podmodels from './podmodels.js'
import * as foreignpaths from './foreignpaths.js'
import * as modelsonly from './modelsonly.js'
import * as podconfigs from './podconfigs.js'
import * as podvolume from './podvolume.js'
import * as modelsmount from './modelsmount.js'
import * as nodecheck from './nodecheck.js'
import * as shots from './shots.js'
import * as outputruns from './outputruns.js'
import * as autosync from './autosync.js'
import * as sync from './sync.js'
import * as ui2api from './ui2api.js'
import * as cards from './cards.js'
import * as idle from './idle.js'
import * as autochunk from './autochunk.js'
import * as chunkrecord from './chunkrecord.js'
import * as jobsregistry from './jobsregistry.js'
import * as livecomfy from './livecomfy.js'
import * as settings from './settings.js'

export interface WorkflowFile {
  /** Path under the panel's `workflows/`, e.g. `rounds/brynley-comfy-2026-10-22/cgi-042/cgi-042-common-nodes-v13.json`. */
  path: string
  /** Its folder: the shot or round the graph belongs to (`''` for the top level). */
  group: string
  name: string
  size: number | null
  modified: number | null
}
export interface WorkflowList { pod_id: string; pod_name: string; count: number; workflows: WorkflowFile[] }

/** Not graphs: the inputs manifests ADR-033 writes, and API-format twins (`*_api.json`, `*-api.json`) which are already what ComfyUI queues. */
/** A file that sits beside a shot's graph but is not one: the handoff manifest (it names the graph and its API twin with checksums). */
export const isHandoff = (p: string) => /(^|\/)handoff\.json$/i.test(p)
/** True for an API-format graph: every value is a node with a class_type (what ComfyUI queues as it is). */
export const isApiFormat = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x) && !('nodes' in (x as object)) && Object.keys(x as object).length > 0 && Object.values(x as Record<string, unknown>).every((v) => !!v && typeof v === 'object' && typeof (v as { class_type?: unknown }).class_type === 'string')
/** An API-format twin of a graph (`x_api.json`, `x-api.json`, or just `api.json`): already what ComfyUI queues, not a UI graph. */
export const isApiTwin = (p: string) => /(^|[-_/])api\.json$/i.test(p)
/** Reference material beside a shot (`<shot>/references/*.json`): notes about the shot, not graphs. */
export const isReference = (p: string) => /(^|\/)references\//i.test(p)
const isGraphPath = (p: string) => /\.json$/i.test(p) && !/-inputs-manifest\.json$/i.test(p) && !isApiTwin(p) && !isHandoff(p) && !isReference(p)

export function toFiles(raw: unknown): WorkflowFile[] {
  const rows = Array.isArray(raw) ? raw : []
  const out: WorkflowFile[] = []
  for (const r of rows) {
    const path = typeof r === 'string' ? r : (r as { path?: string })?.path
    if (!path || !isGraphPath(path)) continue
    const slash = path.lastIndexOf('/')
    const o = typeof r === 'object' ? (r as { size?: number; modified?: number }) : {}
    out.push({ path, group: slash < 0 ? '' : path.slice(0, slash), name: path.slice(slash + 1), size: o.size ?? null, modified: o.modified ?? null })
  }
  return out.sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name))
}

/** The graphs in a running pod's Workflows panel (its `comfy-shared/workflows`), grouped by folder. */
export async function list(podId: string, client?: rp.RunPodClient, fetchFn: typeof fetch = fetch): Promise<WorkflowList> {
  const cfg = mounts.load()
  if (mounts.dryRun(cfg)) {
    const w = toFiles([{ path: 'rounds/simulated-round/cgi-042/cgi-042-stereo-v01.json', size: 1000, modified: 0 }, { path: 'rounds/simulated-round/cgi-042/cgi-042-common-nodes-v13.json', size: 2000, modified: 0 }])
    return { pod_id: podId, pod_name: 'simulated', count: w.length, workflows: w }
  }
  const pod = await pods.get(podId, client)
  if (pod.status !== 'running' || !pod.web_ui_url) throw new CoreError(409, `Pod ${podId} is not running: start it to list its workflows`)
  const base = pod.web_ui_url.replace(/\/$/, '')
  const r = await fetchFn(`${base}/api/userdata?dir=workflows&recurse=true&split=false&full_info=true`, { signal: AbortSignal.timeout(15_000) })
  // ComfyUI answers 404 "Directory not found" when user/default/workflows does not exist yet (a fresh ComfyUI): that is an empty panel, not a failure.
  if (r.status === 404) return { pod_id: podId, pod_name: pod.name, count: 0, workflows: [] }
  if (r.status !== 200) throw new CoreError(502, `ComfyUI answered HTTP ${r.status} listing its workflows`)
  const w = toFiles(await r.json())
  return { pod_id: podId, pod_name: pod.name, count: w.length, workflows: w }
}

// ----- the pod's model choice (ADR-042) -----

/** The pod's chosen VAE / diffusion model (empty slots: the graphs keep their own) and the files its ComfyUI offers for each. */
export interface PodModels { pod_id: string; chosen: podmodels.Choice; choices: Record<podmodels.Slot, string[]>; running: boolean }
export async function models(podId: string, client?: rp.RunPodClient, fetchFn: typeof fetch = fetch): Promise<PodModels> {
  const chosen = podmodels.effective(podId)
  if (mounts.dryRun(mounts.load())) return { pod_id: podId, chosen, running: true, choices: { vae: ['simulated_vae.safetensors', 'ae.safetensors'], diffusion_model: ['simulated_model_fp16.safetensors'] } }
  const pod = await pods.get(podId, client)
  if (pod.status !== 'running' || !pod.web_ui_url) return { pod_id: podId, chosen, running: false, choices: { vae: [], diffusion_model: [] } }
  return { pod_id: podId, chosen, running: true, choices: await podmodels.choices(pod.web_ui_url.replace(/\/$/, ''), fetchFn) }
}
/** Choose the pod's files: a slot with a name sets it, an empty one clears it. Our side only, no spend. */
export const setModels = (podId: string, choice: podmodels.Choice): podmodels.Choice => podmodels.set(podId, choice)

// ----- running -----

/** One file a run produced, as ComfyUI's history names it: fetched with GET /view?filename=&subfolder=&type=. `output` is a saved result, `temp` a preview node's file. */
export interface OutputFile { filename: string; subfolder: string; type: 'output' | 'temp'; kind: 'image' | 'video' | 'audio' | 'other'; node?: string }
export interface RunResult { /** the pod ran out of memory on this graph (container killed, or a memory error): trying again on the same card cannot help; the queue retries on a bigger one */ oom?: boolean; /** what kind of failure it was: oom, restart, transient, graph */ failure_kind?: string; /** when a transient failure will be tried again */ retry_at?: string; /** the failure in words: stage, node, message, missing models, recovery, retryable (what the MCP shows) */ failure_text?: string; /** what to do about it, whether trying again can help, the model files it is missing and the node's type (from the failures log) */ recovery?: string; retryable?: boolean; missing_models?: failures.MissingModel[]; node_type?: string; /** where it failed (load, validate, queue, execute): kept for the failures log */ stage?: failures.Stage; /** when this graph started (ISO), for its elapsed time */ started_at?: string; /** the model files the pod's choice put into this graph, and what was left alone */ models?: string[]; path: string; state: 'pending' | 'running' | 'done' | 'failed' | 'skipped'; prompt_id?: string; seconds?: number; error?: string; node?: string; outputs?: number; files?: OutputFile[] }
export interface RunJob {
  id: string; pod_id: string; pod_name: string; /** the pod's ComfyUI address: where each result's files are fetched (GET /view) */ base_url?: string; state: 'running' | 'done' | 'failed' | 'cancelled'; started_at: string; finished_at?: string
  results: RunResult[]; ok: number; failed: number; error?: string
  /** One line per step, newest last (at most 500): what the window's log shows and the MCP returns. */ log: LogLine[]
}
export interface LogLine { ts: string; level: 'info' | 'warn' | 'error'; text: string; /** the graph it is about; none for the run as a whole */ path?: string }
export interface RunOpts {
  /** ADR-091: a person approved writing over existing files */ overwriteOk?: boolean
  /** ADR-091: the caller already checked (the queue), or this continues a run under way (reattach, split ranges) */ preflighted?: boolean
  /** how the pod's outputs are checked before a manual run; tests inject it */ preflight?: (volumeId: string, graphs: { path: string; text: string | null }[]) => Promise<{ folder: string; message: string; approvable: boolean }[]>
  /** the other ComfyUI instances of the pod as base URLs (default: probed, see lanesOf); tests inject them */ lanes?: string[]
  /** waits before the retries of a transient failure (default 5 then 20 minutes); tests pass short ones */ backoffMs?: number[]
  /** how long to wait for a starting ComfyUI to answer before the first graph (default 5 minutes), and how often to ask (default 5 s) */ waitComfyMs?: number; pollComfyMs?: number; /** how many times to try the graph conversion (default 8) and the wait between tries (default 30 s) */ convertTries?: number; convertWaitMs?: number; /** the graph fetch: tries (default 3), the first wait for an answer (default 60 s, longer each try) and the pause between tries (default 10 s) */ fetchTries?: number; fetchTimeoutMs?: number; fetchWaitMs?: number
  /** a graph that neither runs nor is in the queue for this long has stalled (default 10 minutes) */ stallMs?: number
  /** how long ComfyUI may stay silent (a restart, a busy proxy) while a graph runs before the graph is failed (default 3 minutes): the poll asks again meanwhile */ outageMs?: number
  /** the pod's own log lines since a time (RunPod's system log: `triggered memory limits (OOM)`), to tell an out-of-memory kill from a plain 5xx; tests inject one */ oomEvidence?: (podId: string, sinceIso: string) => Promise<string[]>
  /** which try this is (1 = the first; a retry of a failure passes the next) */ attempt?: number
  client?: rp.RunPodClient; fetchFn?: typeof fetch
  /** false: do not compare the graph with the pod's node list (GET /object_info) before queueing it */ nodeCheck?: boolean
  /** How a UI graph becomes an API graph; default: the pod's own Chromium if the image has it, else Chrome on this PC. Tests inject one. */
  convert?: (graph: unknown, ctx: { base: string; podId: string }) => Promise<Record<string, unknown>>
  /** Project root for the locked-shot rule (client-approved shots are never run by us). */
  projectRoot?: string | null
  /** How long one graph may run before the wait gives up (the prompt keeps running on the pod). */
  graphTimeoutS?: number
  pollMs?: number
  approvedBy?: string
  /** ADR-056: chunked, RAM-guarded runs are the default for every graph; 'off' runs it the old way (whole, no guard). Absent: the setting (on unless chunked_runs is switched off). */ chunking?: 'on' | 'off'
  /** the container's RAM now; default: its cgroup over SSH, else ComfyUI's system_stats. Tests inject one. */ ram?: (podId: string) => Promise<autochunk.RamNow | null>
  /** who asked (the queue task and import), kept in a chunked run's record so a re-attached run can be linked to its task again (ADR-056, "Re-attach after a restart") */ meta?: chunkrecord.Meta
  /** graph path -> the frame range to run (source frame numbers of the graph's window, inclusive): only those frames, numbered as a whole run would number them, so several runs on several pods can fill one folder (ADR-056, "Ranges and splitting one element across pods"). Needs chunking; a range outside the graph's window fails that graph with 422. */ ranges?: Record<string, { first: number; last: number }>
  /** the websocket to ComfyUI for live progress (tests give a fake; default: the runtime's WebSocket) */ wsFactory?: (url: string) => livecomfy.WsLike
  /** graph path -> the plan of a chunked run that another process started and left (see reattach.ts): continue it instead of starting over */ resume?: Record<string, { cp: autochunk.Checkpoint; from: string }>
}
/** What a chunked run knows about itself for the Queue: the element, frames done and in all, chunk k of n, an average rate and ETA, and ComfyUI's own step events (livecomfy). */
export interface RunProgress { element: string; frames_done: number; frames_total: number; chunk: number; chunks: number; rate_spf?: number; eta?: string; live?: jobsregistry.Live; started_at: string }
interface Internal { job: RunJob; abort: AbortController; prog?: Record<string, RunProgress> }
const jobs = new Map<string, Internal>()
idle.addBusyCheck((podId) => [...jobs.values()].some((i) => i.job.pod_id === podId && i.job.state === 'running'))   // a pod with a run on it is working, whether or not ComfyUI answers the idle probe in time
const view = (i: Internal): RunJob => JSON.parse(JSON.stringify(i.job))
const LOG_MAX = 500
function note(i: Internal, text: string, path?: string, level: LogLine['level'] = 'info') {
  const log = i.job.log; log.push({ ts: new Date().toISOString(), level, text, ...(path ? { path } : {}) })
  if (log.length > LOG_MAX) log.splice(0, log.length - LOG_MAX)
}
/** `cgi-072__backhalf-b__base_v008.json` -> `cgi-072 backhalf-b`: the shot and the element a graph renders. */
export function elementOf(path: string): string {
  const base = path.slice(path.lastIndexOf('/') + 1).replace(/\.json$/i, '')
  const parts = base.split('__')
  return parts.length >= 2 ? `${parts[0]} ${parts[1]}` : base
}
/** Frames done, frames in all, chunk k of n, an average rate and an ETA from a run's checkpoint. */
/** `base`: a run another process started and this one adopted measures its rate from the moment it attached (the frames done and the time then), not from frames it did not do. */
export function progressOf(pg: RunProgress, cp: autochunk.Checkpoint, t0: number, nowMs: number = Date.now(), base?: { at: number; done: number }): void {
  const first = cp.range?.first ?? cp.win.first, last = cp.range?.last ?? cp.win.last
  pg.frames_total = Math.max(0, last - first + 1)
  let done = 0
  for (const [k, v] of Object.entries(cp.states)) { if (v.state !== 'done') continue; const m = /^(\d+)-(\d+)$/.exec(k); if (m) done += Number(m[2]) - Number(m[1]) + 1 }
  pg.frames_done = Math.min(pg.frames_total, done)
  pg.chunks = cp.plan.length; pg.chunk = Math.min(pg.chunks, Object.values(cp.states).filter((s) => s.state === 'done').length + 1)
  const since = base?.at ?? t0, fresh = pg.frames_done - (base?.done ?? 0), secs = (nowMs - since) / 1000
  if (fresh > 0 && secs > 0) { pg.rate_spf = Math.round((10 * secs) / fresh) / 10; pg.eta = new Date(nowMs + (pg.frames_total - pg.frames_done) * (secs / fresh) * 1000).toISOString() } else { delete pg.rate_spf; delete pg.eta }
}
/** One line per render run for the Queue (Generations): the app's own runs (started through its window, its queue or its MCP endpoint) and those of another process (the tool server, a script) from the shared registry. */
export interface RunJobRow {
  job_id: string; pod_id: string; pod_name: string; element: string; path: string; state: 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted'; started_at: string; finished_at?: string
  external: boolean; origin?: string; client?: string; /** the graphs of the run: finished ok, failed, and all of them (a run with one failed graph is `done`; these say so) */ ok?: number; failed?: number; total?: number; frames_done?: number; frames_total?: number; chunk?: number; chunks?: number; rate_spf?: number; eta?: string; live?: jobsregistry.Live; error?: string; seconds?: number
}
export function jobsList(limit = 30): RunJobRow[] {
  const rows: RunJobRow[] = []
  const own = new Set<string>()
  for (const i of jobs.values()) {
    const j = i.job; own.add(j.id)
    const bad = j.results.filter((x) => x.state === 'failed')
    const run = (j.state !== 'running' && bad[0]) || (j.results.find((x) => i.prog?.[x.path] && j.state === 'running' && x.stage !== undefined && !x.error && !x.files) ?? j.results.find((x) => i.prog?.[x.path]) ?? j.results[0])   // a finished run with a failed graph is named by the graph that failed
    const why = j.error ?? (bad[0]?.error ? `${elementOf(bad[0].path)}: ${bad[0].error}${bad.length > 1 ? ` (and ${bad.length - 1} more failed)` : ''}` : '')
    const pg = run ? i.prog?.[run.path] : undefined
    rows.push({ job_id: j.id, pod_id: j.pod_id, pod_name: j.pod_name, element: pg?.element ?? (run ? elementOf(run.path) : ''), path: run?.path ?? '', state: j.state, started_at: j.started_at, ...(j.finished_at ? { finished_at: j.finished_at } : {}), external: false, ok: j.ok, failed: j.failed, total: j.results.length,
      ...(pg ? { frames_done: pg.frames_done, frames_total: pg.frames_total, chunk: pg.chunk, chunks: pg.chunks, ...(pg.rate_spf !== undefined ? { rate_spf: pg.rate_spf } : {}), ...(pg.eta ? { eta: pg.eta } : {}), ...(pg.live ? { live: pg.live } : {}) } : {}), ...(why ? { error: why } : {}), ...(run?.seconds ? { seconds: run.seconds } : {}) })
  }
  for (const x of jobsregistry.externals('render')) {
    if (!x.label.startsWith('chunked run') || own.has(x.id)) continue
    const r = x.run
    rows.push({ job_id: x.id, pod_id: r?.pod_id ?? '', pod_name: r?.pod_name ?? '', element: r?.element ?? elementOf(x.label.replace(/^chunked run /, '')), path: r?.path ?? '', state: (x.interrupted ? 'interrupted' : x.state === 'done' ? 'done' : 'running'), started_at: x.started_at, external: true, origin: x.origin, ...(x.mcp_client ? { client: x.mcp_client } : {}),
      ...(r ? { frames_done: r.frames_done, frames_total: r.frames_total, chunk: r.chunk, chunks: r.chunks, ...(r.rate_spf !== undefined ? { rate_spf: r.rate_spf } : {}) } : {}), ...(x.live ? { live: x.live } : {}) })
  }
  // Finished runs from before this app started (or on another PC's history): the History keeps one `run` line per graph, so those older than the oldest run held in memory fill the list after a restart
  const since = rows.filter((r) => !r.external).map((r) => r.started_at).sort()[0] ?? '9999'
  try {
    for (const e of history.list({ kind: 'job', limit: 400 })) {
      if (e.kind !== 'job' || e.job !== 'run' || !e.what) continue
      const at = e.started_at ?? e.ts
      if (at >= since) continue
      rows.push({ job_id: `history-${e.ts}-${e.pod_id ?? ''}-${e.what}`, pod_id: e.pod_id ?? '', pod_name: e.pod_name ?? '', element: elementOf(e.what), path: e.what, state: e.state, started_at: at, finished_at: e.ts, external: false, origin: 'history', ...(e.error ? { error: e.error } : {}) })
    }
  } catch { /* no History file: only the runs in memory */ }
  return rows.sort((a, b) => (b.state === 'running' ? 1 : 0) - (a.state === 'running' ? 1 : 0) || b.started_at.localeCompare(a.started_at)).slice(0, limit)
}
/** The runs under way in this process (docs/ADR-098: nothing is removed from a cache one of them uses). */
export const activeRuns = (): { id: string; pod_id: string; paths: string[] }[] => [...jobs.values()].filter((i) => i.job.state === 'running').map((i) => ({ id: i.job.id, pod_id: i.job.pod_id, paths: i.job.results.map((r) => r.path) }))
export function job(id: string): RunJob | null { const i = jobs.get(id); return i ? view(i) : null }
/** The pod's current run: the one still running, else the newest. Lets the window find its run again after it was closed (the jobs live here, in the core, not in the window). */
export function latest(podId: string): RunJob | null {
  let best: Internal | null = null
  for (const i of jobs.values()) {
    if (i.job.pod_id !== podId) continue
    if (!best || (i.job.state === 'running') > (best.job.state === 'running') || ((i.job.state === 'running') === (best.job.state === 'running') && i.job.started_at >= best.job.started_at)) best = i
  }
  return best ? view(best) : null
}
/** Cancel a run of another process (the tool server, a script): its owner is asked through the shared registry and acts on its next heartbeat. `own: false` says it was not ours. */
export async function cancelAny(id: string): Promise<{ ok: boolean; own: boolean }> {
  if (jobs.has(id)) { cancel(id); return { ok: true, own: true } }
  return { ok: await jobsregistry.requestCancel(id), own: false }
}
export function cancel(id: string): RunJob {
  const i = jobs.get(id); if (!i) throw new CoreError(404, `No such run: ${id}`)
  if (i.job.state === 'running') i.abort.abort()
  return view(i)
}

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((res) => { const t = setTimeout(res, ms); signal.addEventListener('abort', () => { clearTimeout(t); res() }, { once: true }) })

/** POST a graph to ComfyUI's /prompt. A heavy graph can take longer than the wait to validate (many outputs, models loading): the request is aborted but ComfyUI may have queued it anyway, and a retry would queue it twice. So after an abort, look for this run's own prompt in the pod's queue (it carries `extra_data.pod_manager.workflow`) and use it. */
export async function postPrompt(fetchFn: typeof fetch, base: string, api: unknown, path: string, timeoutMs = 120_000): Promise<{ status: number; body: unknown }> {
  const extra = { pod_manager: { workflow: path } }
  try {
    const q = await fetchFn(`${base}/prompt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: api, client_id: 'pod-manager-runflows', extra_data: extra }), signal: AbortSignal.timeout(timeoutMs) })
    return { status: q.status, body: await q.json().catch(() => ({})) }
  } catch (e) {
    if (!/aborted|timeout|timed out/i.test((e as Error).message)) throw e
    for (let k = 0; k < 3; k++) {
      try {
        const qs = (await (await fetchFn(`${base}/queue`, { signal: AbortSignal.timeout(20_000) })).json()) as { queue_running?: unknown[][]; queue_pending?: unknown[][] }
        const hit = [...(qs.queue_running ?? []), ...(qs.queue_pending ?? [])].find((x) => (x?.[3] as { pod_manager?: { workflow?: string } } | undefined)?.pod_manager?.workflow === path)
        if (hit) return { status: 200, body: { prompt_id: hit[1], adopted: true } }
      } catch { /* the pod is slow: ask again */ }
      await new Promise((r) => setTimeout(r, 3000))
    }
    throw e
  }
}
/** What ComfyUI left out of an accepted prompt: a 200 can still carry `node_errors` for outputs it will ignore (a model missing from a loader's list, say). */
export function ignoredOutputs(body: unknown): string {
  const ne = Object.entries((body as { node_errors?: Record<string, { class_type?: string; errors?: { message?: string; details?: string }[] }> })?.node_errors || {})
  if (!ne.length) return ''
  const [id, e] = ne.find(([, x]) => x.errors?.length) ?? ne[0], first = e.errors?.[0]
  return `ComfyUI accepted the graph but ignored ${ne.length} output(s) that failed validation, so their files will not be written: node ${id} (${e.class_type || '?'}): ${first?.message || ''}${first?.details ? ` ${first.details}` : ''}`.trim()
}

/** The first thing wrong with a rejected prompt, in words: ComfyUI's 400 names the invalid nodes. */
export function describeRejection(body: unknown): { text: string; node?: string } {
  const b = body as { error?: { message?: string; details?: string }; node_errors?: Record<string, { class_type?: string; errors?: { message?: string; details?: string }[] }> }
  const ne = Object.entries(b?.node_errors || {})
  if (ne.length) {
    const [id, e] = ne[0]
    const first = e.errors?.[0]
    return { text: `${b.error?.message || 'Prompt rejected'}: node ${id} (${e.class_type || '?'}): ${first?.message || ''}${first?.details ? ` ${first.details}` : ''}${ne.length > 1 ? ` (and ${ne.length - 1} more node${ne.length > 2 ? 's' : ''})` : ''}`.trim(), node: id }
  }
  return { text: b?.error?.message ? `${b.error.message}${b.error.details ? `: ${b.error.details}` : ''}` : 'ComfyUI rejected the prompt' }
}

const KIND_BY_EXT: Record<string, OutputFile['kind']> = { png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', bmp: 'image', avif: 'image', mp4: 'video', webm: 'video', mov: 'video', m4v: 'video', wav: 'audio', mp3: 'audio', flac: 'audio', ogg: 'audio', m4a: 'audio' }
export const kindOf = (filename: string): OutputFile['kind'] => KIND_BY_EXT[(filename.split('.').pop() || '').toLowerCase()] ?? 'other'
/** The files a finished run produced: every item with a filename under a node's outputs (images, gifs, videos, audio, files), the saved ones first. The `input` echoes of a loader node are the source media, not a result, and are left out. */
export function filesOf(outputs: Record<string, unknown> | undefined, api?: unknown): OutputFile[] {
  const out: OutputFile[] = []
  for (const [node, v] of Object.entries(outputs || {})) {
    if (!v || typeof v !== 'object') continue
    for (const list of Object.values(v as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue
      for (const it of list as { filename?: unknown; subfolder?: unknown; type?: unknown }[]) {
        if (!it || typeof it !== 'object' || typeof it.filename !== 'string') continue
        const type = it.type === 'temp' ? 'temp' : it.type === 'output' ? 'output' : null
        if (!type) continue
        out.push({ filename: it.filename, subfolder: typeof it.subfolder === 'string' ? it.subfolder : '', type, kind: kindOf(it.filename), node })
      }
    }
  }
  for (const w of writtenFiles(outputs, api)) if (!out.some((f) => f.filename === w.filename && f.subfolder === w.subfolder)) out.push({ filename: w.filename, subfolder: w.subfolder, type: 'output', kind: kindOf(w.filename), node: w.node })   // a writer that reports only its first file and a count (writers.ts)
  return out.sort((a, b) => Number(a.type === 'temp') - Number(b.type === 'temp'))
}

/** Read one finished history entry into ok / the failure ComfyUI recorded. */
export function outcomeOf(entry: { status?: { status_str?: string; completed?: boolean; messages?: [string, Record<string, unknown>?][] }; outputs?: Record<string, unknown>; prompt?: unknown[] } | undefined): { done: boolean; error?: string; node?: string; outputs: number; files?: OutputFile[] } | null {
  if (!entry) return null
  const st = entry.status
  const err = (st?.messages || []).find((m) => m[0] === 'execution_error')?.[1] as { exception_message?: string; node_id?: string; node_type?: string } | undefined
  if (st?.status_str === 'error' || err) return { done: true, error: `${err?.exception_message ?? 'The run failed'}${err?.node_type ? ` (node ${err.node_id}, ${err.node_type})` : ''}`.trim(), node: err?.node_id, outputs: 0 }
  if (st?.status_str === 'success' || st?.completed) return { done: true, outputs: Object.keys(entry.outputs || {}).length, files: filesOf(entry.outputs, entry.prompt?.[2]) }
  return null
}

/** A panel graph as an API graph ready to queue: fetched from the pod, converted, the pod's model choice applied, the locked-shot rule checked. */
export async function apiGraph(podId: string, path: string, base: string, o: RunOpts, fetchFn: typeof fetch): Promise<{ api: Record<string, unknown>; models?: string[]; foreign?: string[]; rewrites?: foreignpaths.Rewrite[]; ui: unknown }> {
  // a ComfyUI that is busy or still loading can take longer than 30 s to hand over a 40 KB graph: ask again (up to 3 times, the wait growing) before the graph is failed with "The operation was aborted due to timeout"
  const getJson = async (url: string) => {
    for (let k = 1; ; k++) {
      try { const x = await fetchFn(url, { signal: AbortSignal.timeout((o.fetchTimeoutMs ?? 60_000) * k) }); if (x.status !== 200) throw new CoreError(502, `ComfyUI answered HTTP ${x.status} for ${url.replace(base, '')}`); return await x.json() } catch (e) {
        if (k >= (o.fetchTries ?? 6) || !/aborted|timeout|timed out|fetch failed|ECONN|answered HTTP (404|502|503|504)/i.test((e as Error).message)) throw e   // a cold pod answers 502/404 while ComfyUI and its workflow files come up: ask again
        await new Promise((r) => setTimeout(r, o.fetchWaitMs ?? 20_000))
      }
    }
  }
  const ui = await getJson(`${base}/api/userdata/${encodeURIComponent(`workflows/${path}`)}`)
  let api: Record<string, unknown> = {}
  if (!Array.isArray((ui as { nodes?: unknown }).nodes)) {
    // not a UI graph: an API-format file (api.json) is what ComfyUI queues as it is, so run it without the converter; anything else (handoff.json, a manifest) is not a graph
    if (isApiFormat(ui)) api = structuredClone(ui)
    else throw new CoreError(422, `${path} is not a graph (it is neither a UI graph nor an API graph${isHandoff(path) ? ': it is the handoff manifest that names the graph' : ''}).`)
  } else {
    // a fresh pod's ComfyUI page may need more than the converter's own 60 s to come up (Page.wait_for_function: Timeout): try the conversion again, a few times, before the graph is failed
    let tries = 0
    for (;;) {
      try { api = await (o.convert ?? defaultConvert)(ui, { base, podId }); break } catch (e) {
        const msg = (e as Error).message
        if (/no API graph/i.test(msg)) {   // the pod's page could not build the graph (a custom node it lacks, say): the API twin beside it, when there is one, is what ComfyUI queues as it is
          const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : ''
          const twin = await getJson(`${base}/api/userdata/${encodeURIComponent(`workflows/${dir}api.json`)}`).catch(() => null)
          if (isApiFormat(twin)) { api = structuredClone(twin); break }
        }
        tries++; if (tries >= (o.convertTries ?? 8) || !/wait_for_function|Timeout \d+ms exceeded|net::ERR|Target (page|closed)/i.test(msg)) throw e
        await new Promise((r) => setTimeout(r, o.convertWaitMs ?? 20_000))
      }
    }
  }
  const chosen = podmodels.apply(api, podmodels.effective(podId))   // the pod's own VAE / diffusion model (ADR-042)
  const models = chosen.applied.length || chosen.skipped.length ? [...chosen.applied.map((a) => `${a.slot}: ${a.to} (was ${a.from || 'unset'})`), ...chosen.skipped] : undefined
  const rewrites = foreignpaths.rewriteForeignModelPaths(api), foreign = rewrites.map(foreignpaths.describe)   // a model path saved on another machine becomes the pod's own
  const gate = shots.lockedIn(api, o.projectRoot)
  if (gate.locked.length) throw new CoreError(403, `Refused: the graph names locked shot${gate.locked.length === 1 ? '' : 's'} ${gate.locked.join(', ')}; client-approved shots are never run by us.`)
  return { api, models, ...(foreign.length ? { foreign, rewrites } : {}), ui }
}

/** The pod's own log lines (RunPod's system log and the container's) since `sinceIso`, read for a few seconds: where "triggered memory limits (OOM)" and "exit code 137" show up when the container is killed. Never throws. */
const defaultEvidence = (client?: rp.RunPodClient) => async (podId: string, sinceIso: string): Promise<string[]> => {
  const out: string[] = [], since = Date.parse(sinceIso) || 0, ac = new AbortController(), t = setTimeout(() => ac.abort(), 12_000)
  try { await pods.logs(podId, { tail: 600 }, (e) => { const at = Date.parse(e.ts); if (!Number.isFinite(at) || at >= since - 60_000) out.push(`${e.ts} ${e.line}`) }, ac.signal, client) } catch { /* what arrived is kept */ } finally { clearTimeout(t) }
  return out
}

// ----- how long a graph took last time (its hard time limit is 3x that), kept in the config folder -----
const durFile = () => join(configDir(), 'graph-durations.json')
let durations: Map<string, number> | null = null
async function loadDurations(): Promise<Map<string, number>> { if (durations) return durations; durations = new Map(); try { for (const [k, v] of Object.entries(JSON.parse(await readFile(durFile(), 'utf8')) as Record<string, number>)) if (typeof v === 'number' && v > 0) durations.set(k, v) } catch { /* none yet */ } return durations }
const graphSeconds = async (path: string): Promise<number | null> => (await loadDurations()).get(path) ?? null
async function rememberSeconds(path: string, seconds: number): Promise<void> { try { const m = await loadDurations(); m.set(path, Math.max(0.01, seconds)); const f = durFile(), t = `${f}.${process.pid}.tmp`; await mkdir(dirname(f), { recursive: true }); await writeFile(t, JSON.stringify(Object.fromEntries(m))); await rename(t, f) } catch { /* a missing record only makes the limit 2 hours */ } }
export const resetDurations = (): void => { durations = null }
/** What the pod's ComfyUI has (GET /object_info), kept 10 minutes per pod: the next graphs on the pod do not ask again. */
const infoCache = new Map<string, { at: number; info: nodecheck.ObjectInfo }>()
export const resetNodeInfo = (): void => infoCache.clear()
/** The graph against the pod's own nodes, before it is queued: a missing node type or a value that cannot fit its input fails the graph now, with the likely cause, instead of ComfyUI refusing it after the pod has been paid for. A pod that does not answer /object_info is not a reason to stop: the check is skipped. */
async function checkNodes(i: Internal, r: RunResult, base: string, api: Record<string, unknown>, o: RunOpts, fetchFn: typeof fetch): Promise<void> {
  if (o.nodeCheck === false) return
  let info = infoCache.get(base)?.at && Date.now() - infoCache.get(base)!.at < 600_000 ? infoCache.get(base)!.info : null
  if (!info) {
    try {
      const x = await fetchFn(`${base}/object_info`, { signal: AbortSignal.timeout(o.fetchTimeoutMs ?? 60_000) })
      const j = x.status === 200 ? await x.json() : null
      if (j && typeof j === 'object' && !Array.isArray(j) && Object.keys(j).length) { info = j as nodecheck.ObjectInfo; infoCache.set(base, { at: Date.now(), info }) }
    } catch { /* not answered: skipped */ }
  }
  if (!info) { note(i, 'Node check skipped: the pod did not give its node list', r.path); return }
  const issues = nodecheck.check(api, info)
  for (const w of issues.filter((x) => x.severity === 'warning').slice(0, 5)) note(i, `Note: ${w.text}`, r.path, 'warn')
  const why = nodecheck.describe(issues)
  if (why) { r.stage = 'validate'; r.node = issues.find((x) => x.severity === 'error')?.node_id; throw new CoreError(422, why) }
}

async function runOne(i: Internal, r: RunResult, base: string, o: RunOpts, fetchFn: typeof fetch) {
  const signal = i.abort.signal
  const getJson = async (url: string) => { const x = await fetchFn(url, { signal: AbortSignal.timeout(30_000) }); if (x.status !== 200) throw new CoreError(502, `ComfyUI answered HTTP ${x.status} for ${url.replace(base, '')}`); return x.json() }
  note(i, 'Converting the graph to an API graph', r.path); r.stage = 'load'
  const { api, models, foreign, rewrites, ui } = await apiGraph(i.job.pod_id, r.path, base, o, fetchFn)
  for (const f of foreign ?? []) note(i, `Model path from another machine rewritten: ${f}`, r.path, 'warn')
  const absent = await foreignpaths.missingOnVolume(modelsmount.podVolumes(i.job.pod_id), rewrites ?? [])   // the model is not there: say so now, not after the node fails on the pod
  if (absent.length) { r.stage = 'load'; throw new CoreError(409, foreignpaths.missingText(absent)) }
  if (models) { r.models = models; note(i, `Pod models applied: ${models.join('; ')}`, r.path) }
  await checkNodes(i, r, base, api, o, fetchFn)
  if ((o.chunking ?? (settings.chunkedRuns() ? 'on' : 'off')) === 'on') return runChunked(i, r, base, o, fetchFn, api, ui)   // the default path (ADR-056)
  r.stage = 'queue'
  const q = await postPrompt(fetchFn, base, api, r.path)
  const qb = q.body
  if (q.status !== 200) { const d = describeRejection(qb); r.node = d.node; if (q.status === 400) r.stage = 'validate'; throw new CoreError(q.status === 400 ? 400 : 502, q.status === 400 ? d.text : `ComfyUI answered HTTP ${q.status} for /prompt: ${d.text}`) }   // a 400 names the invalid nodes: the graph is wrong; any other answer is the pod
  r.prompt_id = (qb as { prompt_id: string }).prompt_id
  note(i, `${(qb as { adopted?: boolean }).adopted ? 'Already queued on the pod (the request timed out but ComfyUI had it)' : 'Queued on the pod'} as prompt ${r.prompt_id}`, r.path); r.stage = 'execute'
  { const ig = ignoredOutputs(qb); if (ig) note(i, ig, r.path, 'warn') }
  const t0 = Date.now(), prev = await graphSeconds(r.path), limit = o.graphTimeoutS !== undefined ? o.graphTimeoutS * 1000 : prev ? Math.max(1000, Math.round(3 * prev * 1000)) : 2 * 3600 * 1000, stallMs = o.stallMs ?? 10 * 60_000   // a hard limit: 3x the last successful run of this graph, else 2 hours
  let beat = t0, lastAlive = t0, outageAt = 0, wasDown = false
  for (;;) {
    if (signal.aborted) { await fetchFn(`${base}/interrupt`, { method: 'POST' }).catch(() => {}); throw new CoreError(499, 'cancelled') }
    // a heavy graph keeps ComfyUI so busy that a poll can time out, and a crash makes the proxy answer 502 until the container is back: neither is the end of the graph. Ask again for up to `outageMs`.
    let h: Record<string, Parameters<typeof outcomeOf>[0]> = {}
    try { h = (await getJson(`${base}/history/${r.prompt_id}`)) as typeof h; if (outageAt) { outageAt = 0; wasDown = true } } catch (e) {
      if (signal.aborted) throw e
      outageAt ||= Date.now()
      if (Date.now() - outageAt > (o.outageMs ?? 180_000)) throw new CoreError(502, `ComfyUI stopped answering for ${Math.round((Date.now() - outageAt) / 1000)} s while the graph ran (${(e as Error).message}); the pod's container was probably killed or restarted (its system log says why).`)
      if (Date.now() - beat >= 30_000) { beat = Date.now(); note(i, `ComfyUI does not answer (${(e as Error).message}): asking again`, r.path, 'warn') }
      await sleep(o.pollMs ?? 2000, signal); continue
    }
    const out = outcomeOf(h?.[r.prompt_id])
    if (out) { r.seconds = Math.round((Date.now() - t0) / 100) / 10; r.outputs = out.outputs; r.files = out.files; r.node = out.node; if (out.error) throw new CoreError(500, out.error); void rememberSeconds(r.path, r.seconds); try { autosync.notifyOutputs(i.job.pod_id, null, out.files ?? []) } catch { /* Auto sync never fails a run */ }; void outputruns.ctxFor(i.job.pod_id, o.client).then((ctx) => outputruns.record(ctx, [{ prompt_id: r.prompt_id!, status: 'success', workflow: r.path, started_at: new Date(t0).toISOString(), duration_s: r.seconds, outputs: (out.files || []).map((f) => ({ filename: f.filename, subfolder: f.subfolder, type: f.type })) }]))   // saved outputs
    note(i, `Finished in ${r.seconds} s, ${out.outputs} output${out.outputs === 1 ? '' : 's'}`, r.path); return }
    // ComfyUI answered again after a silence and has no record of the prompt: it restarted and the graph is lost (history and queue live in its memory). Say so now, not after ten minutes of stall.
    if (wasDown) {
      wasDown = false
      try { const qq = (await getJson(`${base}/queue`)) as { queue_running?: unknown[][]; queue_pending?: unknown[][] }; const held = [...(qq.queue_running ?? []), ...(qq.queue_pending ?? [])].some((e) => e?.[1] === r.prompt_id); if (!held && !outcomeOf(h?.[r.prompt_id])) throw new CoreError(502, `ComfyUI restarted while the graph ran: prompt ${r.prompt_id} is gone (the pod's container was killed or restarted; its system log says why).`) } catch (e) { if (e instanceof CoreError && /restarted while/.test(e.message)) throw e }
    }
    // a stall: the pod's queue no longer holds the prompt and ComfyUI has no result for it, for ten minutes
    try { const qq = (await getJson(`${base}/queue`)) as { queue_running?: unknown[][]; queue_pending?: unknown[][] }; const held = [...(qq.queue_running ?? []), ...(qq.queue_pending ?? [])].some((e) => e?.[1] === r.prompt_id); if (held) lastAlive = Date.now() } catch { lastAlive = Date.now() }   // no answer: not proof of a stall
    if (Date.now() - lastAlive > stallMs) throw new CoreError(504, `Stalled: prompt ${r.prompt_id} is neither running nor queued on the pod and has no result after ${Math.round(stallMs / 60000)} minutes (the pod may have restarted).`)
    if (Date.now() - beat >= 30_000) { beat = Date.now(); note(i, `Still running: ${Math.round((beat - t0) / 1000)} s`, r.path) }
    if (Date.now() - t0 > limit) throw new CoreError(504, `Still running after ${Math.round(limit / 60000)} minutes; it keeps running on the pod (prompt ${r.prompt_id}).`)
    await sleep(o.pollMs ?? 2000, signal)
  }
}

/** The container's RAM: its cgroup over SSH (the real limit), else what ComfyUI reports (on these pods the same figure). Null when neither answers: the guard is then off and the run says so. */
async function readContainerRam(podId: string, base: string, fetchFn: typeof fetch): Promise<autochunk.RamNow | null> {
  try { const r = await (await import('./chunking.js')).readRam(podId); if (r) return { used: r.used, limit: r.limit, pct: r.pct } } catch { /* fall through */ }
  try { const s = ((await (await fetchFn(`${base}/system_stats`, { signal: AbortSignal.timeout(40_000) })).json()) as { system?: { ram_total?: number; ram_free?: number } }).system; if (s?.ram_total) { const used = s.ram_total - (s.ram_free ?? 0); return { used, limit: s.ram_total, pct: Math.round(used / s.ram_total * 1000) / 10 } } } catch { /* unreadable */ }
  return null
}

/**
 * The other ComfyUI instances of a pod (docker/entrypoint.sh starts one per GPU: 8188, 8189, ...; ports are exposed on pods made by this version). Each answers `/system_stats`; the first that does not ends the list.
 * A pod made earlier has only 8188, and a local or test URL has no port in its host: both give an empty list, one instance, as before. `o.lanes` replaces the probe (tests); POD_MANAGER_LANES=1 turns the probe off.
 */
export async function lanesOf(base: string, o: { lanes?: string[] }, fetchFn: typeof fetch, max = 3): Promise<string[]> {
  if (o.lanes) return o.lanes
  if (process.env.POD_MANAGER_LANES === '1') return []
  const m = /^(https:\/\/[a-z0-9]+)-8188(\.proxy\.runpod\.net)$/i.exec(base.replace(/\/$/, ''))
  if (!m) return []
  const out: string[] = []
  for (let k = 1; k <= max; k++) {
    const u = `${m[1]}-${8188 + k}${m[2]}`
    try { const x = await fetchFn(`${u}/system_stats`, { signal: AbortSignal.timeout(8000) }); if (x.status !== 200) break; out.push(u) } catch { break }
  }
  return out
}

/**
 * One graph through the default path: autochunk.runGraph probes, plans, chunks, guards and merge-checks it. This only supplies what a pod run needs: queueing a prompt, watching it through a restart or an outage
 * (the same tolerance as a whole run), the container's RAM, and the words for the task's events and the History.
 */
async function runChunked(i: Internal, r: RunResult, base: string, o: RunOpts, fetchFn: typeof fetch, api: Record<string, unknown>, ui: unknown) {
  const signal = i.abort.signal, podId = i.job.pod_id
  const getJson = async (url: string) => { const x = await fetchFn(url, { signal: AbortSignal.timeout(30_000) }); if (x.status !== 200) throw new CoreError(502, `ComfyUI answered HTTP ${x.status} for ${url.replace(base, '')}`); return x.json() }
  const outageMs = o.outageMs ?? 180_000, stallMs = o.stallMs ?? 10 * 60_000
  const watch = new Map<string, { outageAt: number; wasDown: boolean; lastAlive: number; startedAt: number }>()
  const prev = await graphSeconds(r.path)
  const limitMs = o.graphTimeoutS !== undefined ? o.graphTimeoutS * 1000 : prev ? Math.max(1000, Math.round(3 * prev * 1000)) : 2 * 3600 * 1000   // per prompt (one chunk, never longer than the whole graph took): 3x the last run of this graph, else 2 hours
  const files: OutputFile[] = []; let outputs = 0
  const t0 = Date.now()
  const say = (text: string) => { note(i, text, r.path); try { history.record({ kind: 'change', area: 'queue', action: 'chunked run', what: r.path, detail: text, pod_id: podId } as never) } catch { /* the History never blocks a run */ } }
  const sleeper = (ms: number) => sleep(ms, signal)
  // the record another process can adopt this run from after a restart: written after every change of the plan, kept alive by a heartbeat, removed when the run ends
  const results = i.job.results, resume = o.resume?.[r.path]
  const rec = await chunkrecord.begin({ job_id: i.job.id, index: Math.max(0, results.indexOf(r)), pod_id: podId, pod_name: i.job.pod_name, base_url: base, path: r.path, job_paths: results.map((x) => x.path), ranges: o.ranges, meta: o.meta, adopted_from: resume?.from })
  const hb = setInterval(() => { void rec.beat() }, chunkrecord.HEARTBEAT_MS); hb.unref?.()
  if (resume?.from) await chunkrecord.remove(resume.from)   // this run has its own record now: the one it continues is closed (and its adoption lock with it)
  // visible to the other processes (running_jobs, the Queue): the chunk progress of this graph; `terminal` ends it
  const prog = { done: 0, total: 0, over: false }
  const pg: RunProgress = { element: elementOf(r.path), frames_done: 0, frames_total: 0, chunk: 0, chunks: 0, started_at: new Date(t0).toISOString() }
  ;(i.prog ??= {})[r.path] = pg
  // ComfyUI's own events for this client id (step k of n inside a node): quiet when the pod's proxy has no socket, the run is polled as before
  const lv = livecomfy.start({ baseUrl: base, clientId: 'pod-manager-runflows', wsFactory: o.wsFactory, onLive: (l) => { pg.live = l; rec.setLive(l) } })
  const stopTrack = jobsregistry.track({ id: rec.id, kind: 'render', trigger: 'manual', origin: o.meta?.client ? 'mcp' : 'window', ...(o.meta?.client ? { client: o.meta.client } : {}), label: `chunked run ${r.path}${resume ? ' (re-attached)' : ''}`, started_at: i.job.started_at,
    view: () => ({ state: prog.over ? 'done' : 'running', terminal: prog.over, progress: { done: prog.done, total: prog.total, unit: 'chunks' }, live: pg.live, run: { pod_id: podId, pod_name: i.job.pod_name, element: pg.element, path: r.path, frames_done: pg.frames_done, frames_total: pg.frames_total, chunk: pg.chunk, chunks: pg.chunks, rate_spf: pg.rate_spf } }), cancel: () => { i.abort.abort() } })
  // One ComfyUI instance of the pod: queue a prompt, look at its outcome, interrupt, free. `base` is the main instance (8188); `laneBases` are the others (8189, ...), one per GPU.
  // Prompt ids are unique, so one watch table serves all of them, and `laneOf` says which instance holds which prompt.
  const laneOf = new Map<string, string>()
  const io = (base: string): Pick<autochunk.RunCtx, 'submit' | 'outcome' | 'interrupt' | 'free'> => ({
    submit: async (a) => {
      r.stage = 'queue'; lv.setGraph(a)
      const q = await postPrompt(fetchFn, base, a, r.path)
      const qb = q.body
      if (q.status !== 200) { const d = describeRejection(qb); r.node = d.node; if (q.status === 400) r.stage = 'validate'; throw new CoreError(q.status === 400 ? 400 : 502, q.status === 400 ? d.text : `ComfyUI answered HTTP ${q.status} for /prompt: ${d.text}`) }
      r.prompt_id = (qb as { prompt_id: string }).prompt_id; r.stage = 'execute'
      note(i, `${(qb as { adopted?: boolean }).adopted ? 'Already queued on the pod (the request timed out but ComfyUI had it)' : 'Queued on the pod'} as prompt ${r.prompt_id}`, r.path)
      { const ig = ignoredOutputs(qb); if (ig) note(i, ig, r.path, 'warn') }
      watch.set(r.prompt_id, { outageAt: 0, wasDown: false, lastAlive: Date.now(), startedAt: Date.now() }); laneOf.set(r.prompt_id, base)
      return r.prompt_id
    },
    outcome: async (id) => {
      if (signal.aborted) { for (const b of [base, ...laneBases]) await fetchFn(`${b}/interrupt`, { method: 'POST' }).catch(() => {}); throw new CoreError(499, 'cancelled') }
      const w = watch.get(id)!
      // a prompt another process submitted: find the instance of the pod that has it (the restarted run does not know which one it was)
      if (!laneOf.has(id) && w.wasDown) { laneOf.set(id, base); for (const lb of laneBases) { try { const hh = (await getJson(`${lb}/history/${id}`)) as Record<string, unknown>; const qq = (await getJson(`${lb}/queue`)) as { queue_running?: unknown[][]; queue_pending?: unknown[][] }; if (hh?.[id] || [...(qq.queue_running ?? []), ...(qq.queue_pending ?? [])].some((e) => e?.[1] === id)) { laneOf.set(id, lb); break } } catch { /* that instance does not answer: it is not there */ } } }
      const home = laneOf.get(id) ?? base
      let h: Record<string, Parameters<typeof outcomeOf>[0]> = {}
      try { h = (await getJson(`${home}/history/${id}`)) as typeof h; if (w.outageAt) { w.outageAt = 0; w.wasDown = true } } catch (e) {
        w.outageAt ||= Date.now()
        if (Date.now() - w.outageAt > outageMs) return { error: `ComfyUI stopped answering for ${Math.round((Date.now() - w.outageAt) / 1000)} s while the graph ran (${(e as Error).message}); the pod's container was probably killed or restarted (its system log says why).` }
        return null
      }
      const out = outcomeOf(h?.[id])
      if (out) { if (out.error) { r.node = out.node; return { error: out.error } } outputs += out.outputs; files.push(...(out.files ?? [])); r.node = out.node; return 'done' }
      const held = async () => { try { const qq = (await getJson(`${home}/queue`)) as { queue_running?: unknown[][]; queue_pending?: unknown[][] }; return [...(qq.queue_running ?? []), ...(qq.queue_pending ?? [])].some((e) => e?.[1] === id) } catch { return null } }
      if (w.wasDown) { w.wasDown = false; if ((await held()) === false) return { error: `ComfyUI restarted while the graph ran: prompt ${id} is gone (the pod's container was killed or restarted; its system log says why).` } }
      const h2 = await held(); if (h2 !== false) w.lastAlive = Date.now()
      if (Date.now() - w.startedAt > limitMs) return { error: `Still running after ${Math.round(limitMs / 60000)} minutes; it keeps running on the pod (prompt ${id}).` }
      if (Date.now() - w.lastAlive > stallMs) return { error: `Stalled: prompt ${id} is neither running nor queued on the pod and has no result after ${Math.round(stallMs / 60000)} minutes (the pod may have restarted).` }
      return null
    },
    interrupt: async () => { await fetchFn(`${base}/interrupt`, { method: 'POST', signal: AbortSignal.timeout(30_000) }).catch(() => {}) },
    free: async () => { await fetchFn(`${base}/free`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(30_000) }).catch(() => {}) },
  })
  const laneBases = await lanesOf(base, o, fetchFn)
  if (laneBases.length) note(i, `The pod runs ${1 + laneBases.length} ComfyUI instances (one per GPU): windows may run on them at the same time when the RAM allows`, r.path)
  // an adopted run: the rate counts only what this process saw finish, from the first checkpoint it wrote (the frames done before it attached took someone else's time)
  let attached: { at: number; done: number } | undefined
  const attach = (cp: autochunk.Checkpoint) => { if (!resume) return undefined; if (!attached) { const x: RunProgress = { element: '', frames_done: 0, frames_total: 0, chunk: 0, chunks: 0, started_at: '' }; progressOf(x, cp, t0); attached = { at: Date.now(), done: x.frames_done } } return attached }
  const ctx: autochunk.RunCtx = {
    path: r.path, ui, api, say, sleep: sleeper, range: o.ranges?.[r.path], pollMs: o.pollMs === undefined ? undefined : o.pollMs,
    checkpoint: (cp) => { prog.total = cp.plan.length; prog.done = Object.values(cp.states).filter((s) => s.state === 'done').length; progressOf(pg, cp, t0, Date.now(), attach(cp)); return rec.update(cp) }, resume: resume?.cp,
    // a prompt another process submitted: watched like one of ours, but `wasDown` makes the first look check that the pod still has it (a restarted ComfyUI forgets it: submitted again at once, not after ten minutes)
    adopt: (id) => { watch.set(id, { outageAt: 0, wasDown: true, lastAlive: Date.now(), startedAt: Date.now() }) },
    ...io(base), lanes: laneBases.map((b) => io(b)),
    ram: async () => (o.ram ?? ((p) => readContainerRam(p, base, fetchFn)))(podId),
  }
  let sum: autochunk.RunSummary
  try { sum = await autochunk.runGraph(ctx) } catch (e) {
    clearInterval(hb); prog.over = true; stopTrack(); lv.close()
    if (signal.aborted || (e instanceof CoreError && e.status === 499)) await rec.finish(); else await rec.fail((e as Error).message)   // cancelled: nothing to adopt; failed: kept for diagnosis, never adopted
    throw e
  }
  clearInterval(hb); prog.over = true; stopTrack(); lv.close(); await rec.finish()
  r.seconds = Math.round((Date.now() - t0) / 100) / 10; r.outputs = outputs; r.files = files
  void rememberSeconds(r.path, r.seconds)
  try { autosync.notifyOutputs(podId, null, files) } catch { /* Auto sync never fails a run */ }
  void outputruns.ctxFor(podId, o.client).then((c2) => outputruns.record(c2, [{ prompt_id: r.prompt_id!, status: 'success', workflow: r.path, started_at: new Date(t0).toISOString(), duration_s: r.seconds, outputs: files.map((f) => ({ filename: f.filename, subfolder: f.subfolder, type: f.type })) }]))
  note(i, `Finished in ${r.seconds} s (${sum.text}), ${outputs} output${outputs === 1 ? '' : 's'}`, r.path)
}

/** Convert on the pod when its image has ui2api (a headless Chromium on the pod), else with Chrome on this PC. Replaced in tests. */
async function defaultConvert(graph: unknown, ctx: { base: string; podId: string }): Promise<Record<string, unknown>> {
  try {
    const raw = await rp.getPod(ctx.podId)
    const { host, port } = sync.sshTarget(raw!)
    const lines: string[] = []
    const { code } = await podpull.runSsh({ host, port, script: ui2api.podScript(graph), onLine: (l) => lines.push(l), signal: new AbortController().signal })
    if (lines.some((l) => l.startsWith('UI2API-'))) return ui2api.parsePodOutput(lines)
    throw new CoreError(501, `The pod has no ui2api (exit ${code}).`)   // an older image: fall back below
  } catch (e) {
    // the pod ran its converter and it failed (its page not ready in time, 2026-11-21: 'Timeout 60000ms' on freshly started pods): ask Chrome on this PC, which waits as long as the pod's page needs, before giving up; the pod's own answer is the one reported
    if (e instanceof CoreError && e.status === 502) { try { return await ui2api.browserConverter(ctx.base, { timeoutMs: 240_000 })(graph) } catch { throw e } }
  }
  return ui2api.browserConverter(ctx.base, { timeoutMs: 240_000 })(graph)
}

/** A range belongs to one of the chosen graphs, is two whole frame numbers (first <= last), and needs chunking on (a whole-graph run cannot honour it): refused at once, before a pod is touched. */
export function checkRanges(paths: string[], o: Pick<RunOpts, 'ranges' | 'chunking'>): void {
  const ranges = o.ranges
  if (!ranges || !Object.keys(ranges).length) return
  if (o.chunking === 'off' || (o.chunking === undefined && !settings.chunkedRuns())) throw new CoreError(400, 'A frame range needs chunked runs (the setting is off, or chunking is off for this run).')
  for (const [p, r] of Object.entries(ranges)) {
    if (!paths.includes(p)) throw new CoreError(400, `range given for ${p}, which is not one of the graphs to run`)
    const a = Number(r?.first), b = Number(r?.last)
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1) throw new CoreError(400, `range for ${p} needs whole frame numbers from 1 (first ${JSON.stringify(r?.first)}, last ${JSON.stringify(r?.last)})`)
    if (a > b) throw new CoreError(400, `range for ${p}: first (${a}) is after last (${b})`)
  }
}

/** Start running the chosen graphs, one after another, on a running pod. Returns the job at once; poll it with `job`. Every graph's outcome (and every error) is written to the History. */
const finishedListeners = new Set<(job: RunJob, ctx: { meta?: chunkrecord.Meta; approved_by?: string }) => void>()
/** Told when a run on a pod ends, however it ended (the pod run analysis, docs/ADR-092). */
export function onFinished(cb: (job: RunJob, ctx: { meta?: chunkrecord.Meta; approved_by?: string }) => void): () => void { finishedListeners.add(cb); return () => { finishedListeners.delete(cb) } }
/** Generated for a run nobody queued: what the finished graphs wrote on the pod's volume since it started. */
export async function afterRun(j: RunJob, /** only a frame range of a graph ran */ ranged = false): Promise<void> {
  const volume = podvolume.recall(j.pod_id), graphs = j.results.filter((r) => r.state === 'done').map((r) => r.path)
  if (j.state === 'cancelled' || !volume || !graphs.length || mounts.dryRun(mounts.load())) return
  const { raise } = await import('./rungenerated.js')
  const cfg = podconfigs.get(j.pod_id), own = cfg?.folders['comfy-shared'], output = cfg?.output_folder
  await raise({ volume_id: volume, shot: '', round: '', graphs, since: Date.parse(j.started_at), what: `run on ${j.pod_name}`, ...(own ? { shared: own } : {}), ...(output ? { output } : {}) })
  // docs/ADR-098: only a run in which every graph finished
  if (j.state !== 'done' || !j.results.every((r) => r.state === 'done')) return
  const { afterSuccess } = await import('./depthcleanup.js')
  await afterSuccess({ volume_id: volume, shot: '', graphs, what: `run on ${j.pod_name}`, job_id: j.id, pod_id: j.pod_id, ranged })
}
export async function guardOverwrite(volumeId: string, base: string, paths: string[], o: Pick<RunOpts, 'overwriteOk' | 'preflight'>, fetchFn: typeof fetch): Promise<void> {
  const graphs = await Promise.all(paths.map(async (path) => ({ path, text: await fetchFn(`${base}/api/userdata/${encodeURIComponent(`workflows/${path}`)}`, { signal: AbortSignal.timeout(20_000) }).then((r) => (r.ok ? r.text() : null)).catch(() => null) })))
  const check = o.preflight ?? (async (v: string, g: { path: string; text: string | null }[]) => {
    const pre = await import('./preflight.js')
    return (await Promise.all(g.map((x) => pre.checkTexts(v, x.path, x.text ? [x.text] : [])))).flat()
  })
  const found = await check(volumeId, graphs)
  const stop = found.filter((f) => !f.approvable)
  if (stop.length) throw new CoreError(409, `Not started: ${stop.map((f) => f.message).join(' ')}`)
  if (found.length && !o.overwriteOk) throw new CoreError(409, `${NEEDS_APPROVAL} ${[...new Set(found.map((f) => f.message))].join(' ')}`)
}
/** The same check for a caller that holds only the pod id. */
export async function guardPod(podId: string, paths: string[], o: Pick<RunOpts, 'overwriteOk' | 'preflight' | 'client' | 'fetchFn'> = {}): Promise<void> {
  const volumeId = podvolume.recall(podId)
  if (!volumeId || mounts.dryRun(mounts.load())) return
  const pod = await pods.get(podId, o.client)
  if (pod.status === 'running' && pod.web_ui_url) await guardOverwrite(volumeId, pod.web_ui_url.replace(/\/$/, ''), paths, o, o.fetchFn ?? fetch)
}
/** The words a refused manual run starts with; the window offers the approval on them. */
export const NEEDS_APPROVAL = 'Needs your approval before it runs.'

export async function run(podId: string, paths: string[], o: RunOpts = {}): Promise<RunJob> {
  if (!paths.length) throw new CoreError(400, 'Choose at least one workflow to run.')
  modelsonly.assertNotTarget(podconfigs.get(podId)?.network_volume_id || podvolume.recall(podId), 'running workflows on this pod (their outputs are written to its volume)')   // docs/ADR-097
  for (const p of paths) if (!isGraphPath(p) || p.includes('..') || p.startsWith('/')) throw new CoreError(400, `Not a workflow path: ${p}`)
  checkRanges(paths, o)
  const fetchFn = o.fetchFn ?? fetch
  let base = 'http://simulated', podName = 'simulated'
  if (!mounts.dryRun(mounts.load())) {
    const pod = await pods.get(podId, o.client)
    if (pod.status !== 'running' || !pod.web_ui_url) throw new CoreError(409, `Pod ${podId} is not running: start it to run workflows.`)
    base = pod.web_ui_url.replace(/\/$/, ''); podName = pod.name
    // ADR-091: a manual run that would write over existing files on the pod's volume needs a person's yes first
    const volumeId = podvolume.recall(podId)
    if (volumeId && !o.preflighted) await guardOverwrite(volumeId, base, paths, o, fetchFn)
  }
  const j: RunJob = { id: `run-${podId}-${Date.now()}`, pod_id: podId, pod_name: podName, base_url: base, state: 'running', started_at: new Date().toISOString(), results: paths.map((path) => ({ path, state: 'pending' })), ok: 0, failed: 0, log: [] }
  const i: Internal = { job: j, abort: new AbortController() }
  jobs.set(j.id, i)
  note(i, `Run started: ${paths.length} workflow${paths.length === 1 ? '' : 's'} on ${podName}`)
  void (async () => {
    // fail fast and continue (docs/ADR-050): a graph or validation error fails at once and is never retried; a transient cause (pod stopped, network, 5xx) is
    // retried at most twice, 5 then 20 minutes later, AFTER the other graphs (a failed graph never blocks the next); three graphs in a row failing for the same cause pause the dispatch once.
    // a fresh pod's ComfyUI answers 502 (or does not answer) for a minute or two after the pod is "ready", and again for a minute after its container was killed and restarted in the middle of a run:
    // wait for it before EVERY graph (up to 5 minutes each), instead of failing the graph with the proxy's 502
    const waitComfy = async (): Promise<void> => {
      const until = Date.now() + (o.waitComfyMs ?? 300_000); let first = true
      for (;;) {
        let down = false
        try { const rs = await fetchFn(`${base}/system_stats`, { signal: AbortSignal.timeout(8_000) }); down = rs.status === 502 || rs.status === 503 || rs.status === 504 } catch { down = false }   // only the proxy's own 502, 503 or 504 means "still starting"; anything else goes on
        if (!down || i.abort.signal.aborted || Date.now() > until) break
        if (first) { note(i, 'ComfyUI is not answering on the pod (starting or restarted): waiting for it'); first = false }
        await new Promise((r) => setTimeout(r, o.pollComfyMs ?? 5_000))
      }
    }
    const backoff = o.backoffMs ?? [5 * 60_000, 20 * 60_000], later: { r: RunResult; at: number; attempt: number }[] = []
    let streak: { sig: string; graphs: string[] } = { sig: '', graphs: [] }, paused = false
    const exec = async (r: RunResult, label: string, attempt: number): Promise<void> => {
      await waitComfy()
      r.state = 'running'; r.started_at = new Date().toISOString()
      note(i, label, r.path)
      history.announce({ kind: 'run', what: r.path, pod_name: podName })
      const t0 = Date.now()
      try {
        if (mounts.dryRun(mounts.load())) { await sleep(o.pollMs ?? 300, i.abort.signal); r.state = 'done'; r.seconds = 0.3; r.outputs = 1; r.files = [{ filename: 'simulated_00001_.png', subfolder: '', type: 'output', kind: 'image', node: '9' }] }
        else { await runOne(i, r, base, o, fetchFn); r.state = 'done' }
        j.ok++
      } catch (e) {
        const cancelled = e instanceof CoreError && e.status === 499
        r.state = cancelled ? 'skipped' : 'failed'
        if (!cancelled) {
          r.error = (e as Error).message; j.failed++; note(i, `Failed${r.node ? ` at node ${r.node}` : ''}: ${r.error}`, r.path, 'error')
          const nt = /\(node (\S+), ([^)]+)\)/.exec(r.error) ?? /node (\S+) \(([^)]+)\)/.exec(r.error); const stage = r.stage ?? 'load'
          const rec = failures.record({ stage, message: r.error, job_id: j.id, graph: r.path, pod_id: podId, pod_name: podName, node_id: r.node ?? nt?.[1] ?? '', node_type: nt?.[2] ?? '', log_tail: j.log.slice(-20).map((l) => l.text), quiet: true, attempt })
          r.recovery = rec.recovery; r.retryable = rec.retryable; r.missing_models = rec.missing_models; r.node_type = rec.node_type; r.failure_text = failures.describe(rec)
          // 5xx, a timeout or a restart on a heavy graph is usually the container being killed for memory: ask the pod's own log, so the failure says so and is not retried on the same card
          if (/\b5\d\d\b|aborted due to timeout|stopped answering|restarted while|ECONN|fetch failed|out of memory|OutOfMemory|\bOOM\b|RAM guard/i.test(r.error)) {
            const lines = await (o.oomEvidence ?? defaultEvidence(o.client))(podId, j.started_at).catch(() => [] as string[])
            const c = cards.classify({ message: r.error, podLog: lines }); r.failure_kind = c.kind
            if (c.kind === 'oom') {
              r.oom = true; r.retryable = false
              r.recovery = `Out of memory (${c.why}). The same card would fail again, so it is not retried here: the queue retries it with more RAM: more GPUs of the same card, then a card with more RAM per GPU (cards.escalateRam).`
              r.failure_text = `${r.failure_text}\nkind: out of memory\nrecovery: ${r.recovery}`
              note(i, `Out of memory: ${c.why}`, r.path, 'error')
            }
          }
        } else note(i, 'Cancelled: the running graph was interrupted', r.path, 'warn')
        r.seconds ??= Math.round((Date.now() - t0) / 100) / 10
      }
      try { history.record({ kind: 'job', job: 'run', state: r.state === 'done' ? 'done' : r.state === 'skipped' ? 'cancelled' : 'failed', started_at: new Date(t0).toISOString(), what: r.path, pod_id: podId, pod_name: podName, ...(r.error ? { error: r.error } : {}), ...(r.state === 'done' && madeOf(r.files) ? { made: madeOf(r.files) } : {}), detail: `${r.prompt_id ? `prompt ${r.prompt_id}; ` : ''}${r.seconds ?? 0}s${r.node ? `; node ${r.node}` : ''}` }) } catch { /* the History could not be written: the run goes on */ }

      if (r.state === 'done') streak = { sig: '', graphs: [] }
      else if (r.state === 'failed') {
        const rec = failures.classify(r.stage ?? 'load', r.error ?? ''), sig = `${r.stage ?? 'load'}:${(r.error ?? '').replace(/\b[0-9a-f]{6,}\b|\d+|node \S+/gi, '#').slice(0, 80)}`
        if (rec.retryable && !r.oom && attempt <= backoff.length) { r.retry_at = new Date(Date.now() + backoff[attempt - 1]).toISOString(); later.push({ r, at: Date.now() + backoff[attempt - 1], attempt: attempt + 1 }); note(i, `Will be tried again at ${r.retry_at} (attempt ${attempt + 1} of ${backoff.length + 1}): a transient cause`, r.path, 'warn') }
        streak = streak.sig === sig && !streak.graphs.includes(r.path) ? { sig, graphs: [...streak.graphs, r.path] } : { sig, graphs: [r.path] }
        if (streak.graphs.length >= 3 && !paused) {
          paused = true; const why = `Dispatch paused: ${streak.graphs.length} graphs in a row (${streak.graphs.join(', ')}) failed with the same cause: ${(r.error ?? '').slice(0, 200)}`
          note(i, why, undefined, 'error')
          try { history.record({ kind: 'job', job: 'run', state: 'failed', what: 'dispatch paused', pod_id: podId, pod_name: podName, error: why.slice(0, 500), detail: 'three graphs failed for the same cause; the rest of this run was not started' }) } catch { /* never breaks a run */ }
          void (async () => { try { const pub = await import('./publish.js'); await pub.notifySlack(`*RunPod Manager: dispatch paused*\n${why}`) } catch { /* Slack is not connected */ } })()
        }
      }
    }
    let k = 0
    for (const r of j.results) {
      k++
      if (paused) { r.state = 'skipped'; r.error = 'Not started: dispatch was paused after three graphs failed for the same cause'; note(i, 'Skipped (dispatch paused)', r.path, 'warn'); continue }
      if (i.abort.signal.aborted) { r.state = 'skipped'; note(i, 'Skipped (cancelled)', r.path, 'warn'); continue }
      await exec(r, `Starting ${k} of ${paths.length}`, o.attempt ?? 1)
    }
    while (later.length && !paused && !i.abort.signal.aborted) {
      later.sort((a, b) => a.at - b.at); const n = later.shift()!
      await sleep(Math.max(0, n.at - Date.now()), i.abort.signal); if (i.abort.signal.aborted) break
      j.failed = Math.max(0, j.failed - 1); n.r.state = 'running'; n.r.error = undefined; delete n.r.retry_at; await exec(n.r, `Trying again (attempt ${n.attempt})`, n.attempt)
    }
    j.state = i.abort.signal.aborted ? 'cancelled' : j.failed && !j.ok ? 'failed' : 'done'
    j.finished_at = new Date().toISOString()
    note(i, `Run ${j.state}: ${j.ok} finished, ${j.failed} failed of ${j.results.length}`, undefined, j.failed ? 'warn' : 'info')
  })().catch((e) => { j.state = 'failed'; j.error = (e as Error).message; j.finished_at = new Date().toISOString() })   // whatever throws, the run never stays 'running'
    .then(() => { for (const l of finishedListeners) { try { l(view(i), { meta: o.meta, approved_by: o.approvedBy }) } catch { /* a listener never breaks a run */ } } })
    // docs/ADR-095: Generated for what the run wrote. A run of the queue's raises it there, where the import's choices are known.
    .then(() => (o.meta?.task_id ? undefined : afterRun(view(i), !!o.ranges && Object.keys(o.ranges).length > 0))).catch(() => undefined)
  return view(i)
}
