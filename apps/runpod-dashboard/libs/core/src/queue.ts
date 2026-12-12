/**
 * The round-import queue (ADR-038): importing a round makes a `pull` task (which also places the round, ADR-033) and one `run` task per shot (ADR-037); pool pods take the tasks.
 * State lives in ~/.config/runpod-pod-manager/queue.json so it survives a restart; a task that was running then is `interrupted` (Retry runs it again). The scheduler is `tick`,
 * run on a timer while the app (or MCP server) is up. Every outside effect goes through `Deps`, so the tests run it with fakes and no pod.
 */
import { timedTick } from './ticks.js'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { CoreError } from './errors.js'
import * as failures from './failures.js'
import * as gpus from './gpus.js'
import * as cards from './cards.js'
import * as history from './history.js'
import * as autosyncstore from './autosyncstore.js'
import * as autogenerate from './autogenerate.js'
import * as modelsonly from './modelsonly.js'
import * as mounts from './mounts.js'
import * as outputseen from './outputseen.js'
import { queueFile } from './paths.js'
import * as queueowner from './queueowner.js'
import * as panama from './panama.js'
import * as podpull from './podpull.js'
import * as podrounds from './podrounds.js'
import * as pods from './pods.js'
import * as rp from './runpod.js'
import * as renders from './renders.js'
import * as publish from './publish.js'
import * as runflows from './runflows.js'
import * as runpush from './runpush.js'
import * as storage from './storage.js'
import * as syncrun from './syncrun.js'
import * as rungenerated from './rungenerated.js'
import * as depthcleanup from './depthcleanup.js'
import * as volumes from './volumes.js'
import * as volumeround from './volumeround.js'

/** `sync` (docs/ADR-095): the ticked folders copied from this PC to the volume before the runs */
export type TaskKind = 'pull' | 'run' | 'sync'
export type TaskState = 'waiting' | 'running' | 'done' | 'failed' | 'held' | 'cancelled' | 'interrupted'
export interface Task {
  id: string; import_id: string; round: string; shot: string | null; kind: TaskKind; state: TaskState
  depends_on: string[]; pod_id: string | null; pod_name: string | null
  /** `pod` while a run task waits for its pod to come up; `job` once the pull or run job exists. */
  phase?: 'pod' | 'job'; job_id?: string; graphs?: string[]
  /** The card chosen for this shot: its run gets a pod of its own with that card (no pool pod is reused). Absent = the pool, else the default card. */
  gpu?: string; price?: number | null
  /** The cards chosen for this shot, in the person's order (`gpu` is the first). Every new pod of the task asks them in this order, from the first: the first with a card free is used. */
  gpus?: string[]
  /** What happened to this task and when: pod chosen / created / resumed, pod ready, job stages, results. The Queue shows it. */
  events?: { at: string; text: string }[]
  /** ADR-091: folders a person approved writing over; those still waiting for a yes; and that this run passed the check (an automatic retry writes over its own partial output) */ overwrite_ok?: string[]; needs_approval?: string[]; preflight_ok?: boolean; /** a person retried it: what the import approved no longer covers it */ ask_again?: boolean
  /** The live stage of the pull job or the run (`pulling`, `placing`, `running 3/12 graphs`...). */
  stage?: string
  /** The card of the pod this task actually runs on, when the queue created it (the chosen card, else the pool's default): shown in the Queue for every task. */
  card?: string
  /** A pod could not be had because RunPod had no card free: the run waits and asks again (not before `retry_at`), up to MAX_CARD_WAITS times. */
  retry_at?: string; attempts?: number
  /** Out of memory (cards.ts): how many times this task moved to a bigger card (at most MAX_ESCALATIONS) and the cards that ran out, so none is asked again. */
  escalations?: number; tried_cards?: string[]
  /** GPUs on the pod this task asks for (ADR-056: RAM comes with the GPU count); absent = 1. `price` is the whole pod's, all GPUs. */ gpu_count?: number
  /** the pod the queue itself created or restarted for this task (the import forgets its list when it ends): only such a pod is stopped by a retry with more GPUs */ own_pod?: string
  /** the run failed on memory: more GPUs can help (any other failure would fail the same way) */ oom?: boolean
  /** The pod this task ran on before a person retried it: the retry takes it again (restarted if stopped) when it has the card the task wants, instead of paying for a second pod. */
  reuse_pod?: string
  /** since when checking this task has been failing (docs/ADR-088) */
  trouble_since?: string
  /** set by Retry on a task held for missing inputs: start it anyway, once */
  skip_input_guard?: boolean
  /** Generate Outputs / Publish after this run finished (Import Round options): the render on this pod, then the publish. Absent: not asked for or not reached. */
  post?: PostStep
  /** docs/ADR-094: when this task's run first started, every graph it was asked to run, and the videos generated for it: what its outputs are */ output_since?: string; output_graphs?: string[]; videos?: string[]
  /** the push of this run's outputs to the import's storages; it never changes the task's state */ push?: PushStep
  /** this run is on the list of what is kept off this PC */ kept_off?: boolean
  /** when Generated was raised for what this run wrote (docs/ADR-095) */ generated?: string
  /** this run is held because the copy before it did not finish */ held_by_sync?: boolean
  started_at?: string; finished_at?: string; error?: string; /** for a failed task: the failure in structured words (stage, node, message, missing models, recovery, retryable, text) */ failure?: failures.Explained; detail?: string; held_reason?: string
}
/** What happens on one pod after its run finished, when the import asked for Generate Outputs (and Publish). Failures are here and in the History; they never fail the run. */
export interface PostStep { state: 'rendering' | 'publishing' | 'done' | 'failed' | 'skipped'; render_job_id?: string; publish_job_ids?: string[]; /** plain words: what happened or why a step could not run */ note?: string; started_at?: string }
export interface PushStep { state: 'uploading' | 'done' | 'failed' | 'skipped'; storages: string[]; started_at: string; finished_at?: string; files?: number; bytes?: number; note?: string; /** what did not arrive: Retry Push sends only these */ missing?: storage.PodFile[] }
export interface PublishChoice { s3: boolean; slack: boolean }
export type OnOom = 'step' | 'max' | 'ask'
export interface ImportRec {
  /** ADR-091: folders the person approved writing over when they started this import */ overwrite_ok?: string[]
  id: string; round: string; approved_by: string; created_at: string; state: 'active' | 'done' | 'cancelled'
  /** Auto sync for every pod this import CREATES (docs/ADR-046), with this import's approver as the named yes; pods reused from the pool are not changed */
  auto_sync?: { pull: boolean; push: boolean }
  /** docs/ADR-094: false = the app copies nothing of this import's outputs to this PC, whatever is saved; true = the saved behaviour. Absent (imports from before): the saved behaviour. */
  sync_to_pc?: boolean
  /** the storage ids each finished run's outputs are pushed to; empty = none */
  push_to?: string[]
  /** docs/ADR-095: this import's own folder paths and sync ticks, over the Default Configuration (which they never change) */
  folders?: mounts.FolderOverride
  /** Sync Before The Run: the volume the folders are copied to, and who said yes to the plates when they go */
  sync_before?: { volume_id: string; plates_approved_by?: string }
  /** Generate Outputs: when a pod's workflows finish, render the review videos of the new DPX sequences on that pod, under `approved_by` */
  generate_outputs?: boolean
  /** Convert To Rec.709: the review and proxy videos this import generates are converted from the frames' stated colour (Gamma 2.6 P3-D65) to a Rec.709 view; off (the default) keeps the frames' signal and only states it. Needs generate_outputs. */
  convert_rec709?: boolean
  /** side by side, colour override and codecs for this import's videos */
  sbs?: mounts.SbsMode; colour_in?: string; colour_ins?: Record<string, string>; codecs?: ('h264' | 'prores422hq')[]
  /** Publish: then publish them under `approved_by` (S3, and Slack only when the Default Configuration's render.publish.slack is on); never without generate_outputs */
  publish?: PublishChoice
  /** what a step that could not run says, shown on the import's card in the Queue */
  output_notes?: string[]
  max_pods: number | null; cost_cap_usd: number | null; cap_enabled: boolean
  est_total_usd: number | null; spent_usd: number
  /** The shots this import brings: the pull copies only these (and the round's shared files), the runs are of these */
  shots?: string[]
  /** the same on every round queued by one Import Rounds action (docs/ADR-092); absent: this import is a batch of its own */ batch_id?: string
  /** Pods this import started or created: stopped when the import has no more tasks for them. A pod that was already running is never in here. */
  started_pods: string[]
  price_per_hour: number | null
  /** `volume`: a round that already sits on a network volume, run in place (ADR-044): no pull task, the graphs are named at the start; `volume_id` is where. */
  source?: 'volume'; volume_id?: string; graphs?: number; seconds_per_graph?: number
  /** What a run that ran out of memory does (ADR-087): `step` 1x -> 2x -> 4x, `max` straight to max_gpus, `ask` nothing until a person retries. Absent (imports from before, and callers that say nothing): the ADR-056 ladder. */
  on_oom?: OnOom; max_gpus?: number
}
interface QueueFile { version: 1; imports: ImportRec[]; tasks: Task[] }

export interface VolPod { id: string; name: string; state: 'running' | 'starting' | 'off'; price: number | null; gpu?: string; gpu_count?: number }
export interface Deps {
  /** GPUs the whole account has in use (every running or starting pod, whoever started it) and the plan's limit (RunPod: concurrent GPUs across Pods and Serverless); absent: not checked. docs/ADR-084 */
  gpuBudget?: () => Promise<{ used: number; limit: number; ids: string[] }>
  shotsOf: (round: string) => Promise<string[]>
  volumePods: () => Promise<VolPod[]>
  podReady: (id: string) => Promise<{ ready: boolean; price: number | null }>
  resumePod: (id: string) => Promise<void>
  createPod: (name: string, round: string, gpu?: string, gpuCount?: number, localSync?: boolean, folders?: mounts.FolderOverride) => Promise<{ id: string; name: string }>
  /** docs/ADR-095: the copy before a run (a push to the volume, no pod), and Generated for what a finished run wrote */
  syncBefore: (req: syncrun.SyncRequest, send: (e: syncrun.SyncEvent) => void, signal: AbortSignal) => Promise<syncrun.SyncResult>
  generated: (r: rungenerated.Ran) => Promise<void>
  /** docs/ADR-098: remove a finished depth cache's working passes after a run that succeeded (a setting, off by default) */
  clearDepth: (r: depthcleanup.Ran) => Promise<void>
  /** Turn Auto sync on for a pod this import created (ADR-046); true when it was switched on */
  autoSync: (podId: string, approvedBy: string, a: { pull: boolean; push: boolean }) => boolean
  cardPrice: (gpu: string) => Promise<number | null>
  /** Put the pod in the round and name the shot it works on, so the pod card says so (ADR-039). */
  assignShot: (podId: string, round: string, shot: string) => void
  /** Make sure the volume the pods and the pull use exists; `id` (when given) becomes the Default Configuration's volume first. */
  ensureVolume: (id?: string) => Promise<void>
  stopPod: (id: string) => Promise<void>
  planPull: (round: string, shots?: string[]) => Promise<{ price_per_hour: number | null; ceiling_minutes: number; bytes: number }>
  pull: (round: string, shots?: string[]) => Promise<{ id: string }>
  pullJob: (id: string) => ReturnType<typeof podpull.job>
  cancelPull: (id: string) => void
  run: (podId: string, paths: string[], o?: runflows.RunOpts) => Promise<{ id: string }>
  runJob: (id: string) => runflows.RunJob | null
  cancelRun: (id: string) => void
  /** ADR-044: what a round on a volume holds (shots, graphs as the Workflows panel names them, the locked shots), read-only over S3. */
  describeVolumeRound: (volumeId: string, round: string) => Promise<volumeround.RoundInfo>
  /** The History's median seconds per graph (null: none recorded) and what the USD 100 rule leaves (null: no cap set). */
  runSeconds: () => { seconds: number | null; samples: number }
  remainingUsd: () => number | null
  /** Generate Outputs: the new complete DPX sequences of a shot on the volume since a time (never partial), and what was left out */
  graphColours: (volumeId: string, round: string) => Promise<Record<string, string>>
  /** what this run would write over or fail on (ADR-091), from the exact graphs it sends */ preflight: (volumeId: string, shot: string, graphs: string[]) => Promise<{ folder: string; message: string; approvable: boolean }[]>
  newSequences: (shot: string, sinceMs: number, round?: string, sbs?: mounts.SbsMode) => Promise<{ sequences: renders.Sequence[]; skipped: { stem: string; reason: string }[] }>
  startRender: (req: renders.StartRequest) => Promise<{ job_id: string }>
  renderJob: (id: string) => renders.JobView | undefined
  /** Publish: why publishing to these targets cannot run now (null: ready), and the Default Configuration's Slack choice */
  publishProblem: (t: publish.Target[]) => Promise<string | null>
  renderSlack: () => boolean
  /** the Auto-publish round template ({date} filled in) and whether the DPX frames go with the review */
  publishRound: () => { round: string; include_dpx: boolean }
  publishRun: (req: publish.RunRequest) => Promise<{ job_id: string }>
  publishJob: (id: string) => { state: string; error?: string; summary?: string } | undefined
  now: () => Date
  /** docs/ADR-094: the storages a run may push to; the folders its graphs name; the files it made; sending them */
  pushTargets: () => storage.PushTarget[]
  outputRoots: (volumeId: string, graphs: string[]) => Promise<string[]>
  runOutputs: typeof runpush.runOutputs
  sendOutputs: typeof runpush.send
}

/** The card the pool is made of when the queue has to create a pod. */
/** The card a pool pod gets when none was chosen for its shot: the system-wide default card (Default Configuration), not a constant. */
export const poolGpu = () => mounts.load().default_gpu
/** A run's duration is unknown: this many hours per shot go into the estimate. */
export const RUN_ESTIMATE_H = 0.5

const realDeps: Deps = {
  shotsOf: async (round) => panama.shotDirsOf((await panama.filesAsync(round)).entries),   // the shot folders (with their own MANIFEST.json), not templates/
  gpuBudget: async () => {
    const all = await rp.listPods()
    const live = all.filter((p) => p.desiredStatus !== 'EXITED')
    return { used: live.reduce((n, p) => n + (p.gpuCount ?? 1), 0), limit: accountGpuLimit, ids: live.map((p) => p.id) }
  },
  volumePods: async () => {
    const vol = (mounts.load().network_volume_id || '').trim()
    return (await rp.listPods()).filter((p) => (p.networkVolumeId || '') === vol && !(p.name || '').startsWith(podpull.POD_PREFIX)).map((p) => ({
      id: p.id, name: p.name || p.id, price: p.costPerHr ?? null, gpu: p.machine?.gpuDisplayName, gpu_count: p.gpuCount ?? 1,
      state: p.desiredStatus === 'EXITED' ? 'off' : (p.runtime?.uptimeInSeconds ?? 0) > 0 ? 'running' : 'starting',
    }) as VolPod)
  },
  podReady: async (id) => { const p = await pods.get(id); const raw = await rp.getPod(id); return { ready: p.status === 'running' && !!p.web_ui_url && p.comfy_ready !== false, price: raw?.costPerHr ?? null } },
  resumePod: async (id) => { await pods.resume(id) },
  autoSync: (podId, by, a) => autosyncstore.applyFromConfig(podId, { enabled: true, pull: a.pull, push: a.push, approved_by: by }, 'import'),
  createPod: async (name, round, gpu, gpuCount, localSync, folders) => { const p = await pods.create({ name, gpu: gpu || poolGpu(), ...(gpuCount && gpuCount > 1 ? { gpu_count: gpuCount } : {}), apply_mounts: true, round, ...(localSync === false ? { local_sync: false } : {}), ...(folders ? { folders } : {}) }); return { id: p.id, name: p.name } },
  syncBefore: (req, send, signal) => syncrun.run(req, send, signal),
  generated: (r) => rungenerated.raise(r),
  clearDepth: (r) => depthcleanup.afterSuccess(r),
  assignShot: (podId, round, shot) => { if (podrounds.get(podId) !== round) podrounds.set(podId, round); podrounds.setShot(podId, shot) },
  ensureVolume: async (id) => {
    const want = (id || mounts.load().network_volume_id || '').trim()
    if (!want) throw new CoreError(400, 'No network volume: pick one for the import (or set the default volume).')
    const vol = (await volumes.list()).find((v) => v.id === want)
    if (!vol) throw new CoreError(400, `The network volume "${want}" is not one of your volumes: pick a volume for the import.`)
    if (!vol.is_default) await volumes.useAsDefault(want)
  },
  cardPrice: async (gpu) => {
    const menu = (await pods.gpuMenu()).gpus
    // auto = the cheapest card in stock among the cards auto may pick: price it at that card
    if (gpu === 'dearest') { const ps = menu.filter((g) => g.value !== 'auto' && g.in_stock && g.price != null).map((g) => g.price as number); return ps.length ? Math.max(...ps) : null }
    if (gpu === 'auto') { const ps = menu.filter((g) => g.value !== 'auto' && (g as { auto?: boolean }).auto && g.in_stock && g.price != null).map((g) => g.price as number); return ps.length ? Math.min(...ps) : null }
    return menu.find((g) => g.value === gpu)?.price ?? null
  },
  stopPod: async (id) => { await pods.stop(id) },
  planPull: async (round, shots) => { const p = await podpull.plan(round, shots?.length ? { shots } : {}); return { price_per_hour: p.price_per_hour, ceiling_minutes: p.ceiling_minutes, bytes: p.bytes } },
  pull: async (round, shots) => podpull.pull(round, shots?.length ? { shots } : {}),
  pullJob: (id) => podpull.job(id),
  cancelPull: (id) => { try { podpull.cancel(id) } catch { /* already over */ } },
  run: async (podId, paths, o) => runflows.run(podId, paths, o),
  runJob: (id) => runflows.job(id),
  cancelRun: (id) => { try { runflows.cancel(id) } catch { /* already over */ } },
  describeVolumeRound: (volumeId, round) => volumeround.describeRound(volumeId, round),
  runSeconds: () => volumeround.medianSecondsPerGraph(),
  remainingUsd: () => volumeround.governanceRemainingUsd(),
  preflight: async (volumeId, shot, graphs) => (await import('./preflight.js')).checkGraphs(volumeId, shot, graphs),
  graphColours: async (volumeId, round) => (await import('./outputsources.js')).graphColours(volumeId, round),
  newSequences: (shot, sinceMs, round, sbs) => autogenerate.newVolumeSequences(shot, sinceMs, round, sbs),
  startRender: (req) => renders.start(req),
  renderJob: (id) => renders.status(id).jobs[0],
  publishProblem: async (t) => { const ps = await publish.settings(); const bad = [...(t.includes('s3') && !ps.s3.ready ? [`S3 is not configured: ${ps.s3.problem}`] : []), ...(t.includes('slack') && !ps.slack.ready ? [`Slack is not configured: ${ps.slack.problem}`] : [])]; return bad.length ? bad.join('; ') : null },
  renderSlack: () => mounts.load().render?.publish?.slack === true,
  publishRound: () => { const a = mounts.normalizeAutoPublish(mounts.load().auto_publish), d = deps.now(), p = (n: number) => String(n).padStart(2, '0'); return { round: a.round.replace(/\{date\}/g, `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`), include_dpx: a.include_dpx } },
  publishRun: (req) => publish.run(req),
  publishJob: (id) => publish.status(id).jobs[0],
  now: () => new Date(),
  pushTargets: () => storage.pushTargets(),
  outputRoots: (volumeId, graphs) => runpush.outputRoots(volumeId, graphs),
  runOutputs: (volumeId, o) => runpush.runOutputs(volumeId, o),
  sendOutputs: (volumeId, storages, files, pullTo) => runpush.send(volumeId, storages, files, pullTo),
}
let deps: Deps = realDeps
/** Tests replace the outside world; `reset()` puts the real one back. */
export const configure = (d: Partial<Deps>) => { deps = { ...realDeps, ...d }; roundReads.clear() }
export const reset = () => { deps = realDeps; roundReads.clear() }

// ----- storage -----
const load = (): QueueFile => {
  const f = queueFile()
  if (!existsSync(f)) return { version: 1, imports: [], tasks: [] }
  try { const q = JSON.parse(readFileSync(f, 'utf8')) as QueueFile; return { version: 1, imports: q.imports || [], tasks: q.tasks || [] } } catch { return { version: 1, imports: [], tasks: [] } }
}
let cache: QueueFile | null = null
// One owner (docs/ADR-088): only the process that owns the queue keeps it in memory, schedules it and writes it. Every other process reads the file and sends its actions to the owner.
let ownKind: queueowner.OwnerKind = 'process'
function ownIt(): boolean {
  const c = queueowner.claim(ownKind)
  if (c.fresh) { cache = null; noCardSeen.clear() }   // just became the owner: whatever was read before may be old
  return c.owned
}
/** What was running when the last owner went away is not running any more. */
const interruptLeft = (q: QueueFile): QueueFile => { for (const t of q.tasks) { if (t.state === 'running') { t.state = 'interrupted'; t.error = 'The app stopped while this was running; Retry runs it again.' } if (t.push?.state === 'uploading' && !pushing.has(t.id)) Object.assign(t.push, { state: 'failed', note: 'The app stopped while this was uploading; Retry Push sends it again.' }) } return q }
/** The pushes this process is running (docs/ADR-094). */
const pushing = new Map<string, Promise<void>>()
/** Wait for the pushes under way (the tests). */
export const settlePushes = async (): Promise<void> => { await Promise.all([...pushing.values()]) }
/** The queue to change: the owner's copy. Refused in a process that does not own it, so it can never overwrite the owner's. */
const state = (): QueueFile => {
  if (!ownIt()) throw new CoreError(409, `Another process runs the queue (pid ${queueowner.owner()?.pid}): this goes through it, and nothing was changed.`)
  return (cache ??= interruptLeft(load()))
}
/** The queue to read, in any process; reading never takes the queue over. */
const peek = (): QueueFile => (cache && queueowner.mine() ? cache : queueowner.other() ? load() : interruptLeft(load()))
const save = () => {
  const q = state(), f = queueFile(), tmp = `${f}.${process.pid}.tmp`
  mkdirSync(dirname(f), { recursive: true }); writeFileSync(tmp, JSON.stringify(q, null, 2)); renameSync(tmp, f)   // never half a file for a reader
  for (const l of listeners) { try { l() } catch { /* never breaks a save */ } }
}
/** Forget the in-memory copy and give up the queue (tests use a fresh file per run). */
export const forget = () => { roundReads.clear(); cache = null; noCardSeen.clear(); pushing.clear(); for (const c of copying.values()) c.ac.abort(); copying.clear(); queueowner.release(); yieldedUntil = 0; askedAt = 0 }
const listeners = new Set<() => void>()
export function onChange(cb: () => void): () => void { listeners.add(cb); return () => { listeners.delete(cb) } }
const overListeners = new Set<(imp: ImportRec, tasks: Task[]) => void>()
/** Told when an import ends (done or cancelled), in the process that owns the queue (run reports, docs/ADR-092). */
export function onImportOver(cb: (imp: ImportRec, tasks: Task[]) => void): () => void { overListeners.add(cb); return () => { overListeners.delete(cb) } }

const TERMINAL: TaskState[] = ['done', 'failed', 'cancelled']
const live = (t: Task) => !TERMINAL.includes(t.state)

export interface QueueView { imports: (ImportRec & { counts: Record<string, number> })[]; tasks: Task[]; active: number }
export function list(): QueueView {
  const q = peek()
  const imports = q.imports.map((i) => ({ ...i, counts: q.tasks.filter((t) => t.import_id === i.id).reduce((c, t) => { c[t.state] = (c[t.state] || 0) + 1; return c }, {} as Record<string, number>) }))
  return { imports, tasks: q.tasks.map((t) => (t.error && (t.state === 'failed' || t.state === 'interrupted' || t.state === 'held') ? { ...t, failure: failures.explain(t.error, { stage: t.kind !== 'run' ? 'transfer' : undefined, log_tail: t.events?.slice(-5).map((e) => e.text) }) } : t)), active: q.tasks.filter((t) => t.state === 'waiting' || t.state === 'running' || t.state === 'held').length }
}

// ----- planning and importing -----
export interface ImportPlan {
  /** volume rounds: shot -> the colour its graphs state ('' = none) */ graph_colours?: Record<string, string>
  round: string; shots: string[]; price_per_hour: number | null; pull_hours: number; est_total_usd: number | null
  max_pods: number | null; cost_cap_usd: number | null; cap_enabled: boolean; over_cap: boolean
  /** pods running at once at their dearest: as asked, and if every run had to step up (ADR-087) */ hourly?: { gpus: number; usd: number | null; worst_gpus: number; worst_usd: number | null; gpu_limit: number }
  /** what the import will do after the runs (shown in the plan and the dry run) */
  generate_outputs?: boolean; publish?: PublishChoice; convert_rec709?: boolean
  /** docs/ADR-094 (with run_workflows) */ sync_to_pc?: boolean; push_to?: string[]; push_targets?: storage.PushTarget[]
  /** ADR-044 volume source only: what was assumed, what was refused, and the cap left. */
  source?: 'volume'; volume_id?: string
  graphs?: number; graphs_by_shot?: Record<string, number>; seconds_per_graph?: number; samples?: number
  /** Locked shots (cgi-042, anything under 04_GRAPH): listed, never run. `refused` are the ones asked for by name. */
  locked?: string[]; refused?: string[]
  /** What is left of the caps: the import's cap, and Binc's USD 100 rule (the History's spend against it). */
  remaining_usd?: number | null; assumption?: string; blocked?: string
}
export interface ImportOpts extends VideoChoice { /** docs/ADR-095: this import's own folder paths and sync ticks (the Default Configuration is not changed) */ folders?: mounts.FolderOverride; /** copy the ticked folders to the volume first; the runs wait for it */ sync_before?: boolean; /** who says yes to the plates leaving this PC (needed when they are ticked and sync_before is on) */ plates_approved_by?: string; /** folders approved to be written over (ADR-091) */ overwrite_ok?: string[]; /** GPUs per pod for every shot (1, 2 or 4; ADR-087) */ gpu_count?: number; /** shot -> GPUs, over gpu_count */ gpu_counts?: Record<string, number>; /** after an out-of-memory failure (ADR-087) */ on_oom?: OnOom; /** the most GPUs a retry may take (2 or 4; default 4) */ max_gpus?: number; /** true: every pod this import creates pulls its volume's changes to this PC (Auto sync, ADR-046); { pull, push } to choose. Needs approved_by (already required). */ auto_sync?: boolean | { pull?: boolean; push?: boolean }; /** the network volume the pods and the pull use; it becomes the default volume */ volume_id?: string; /** shot -> card (a GPU key); a shot without one takes the pool */ cards?: Record<string, string | string[]>; shots?: string[]; run_workflows?: boolean; /** after a pod's workflows finish, render the review videos of the new DPX sequences on that pod (needs run_workflows and approved_by) */ generate_outputs?: boolean; /** convert the generated review and proxy videos to Rec.709 (default off: the frames' signal is kept and stated); needs generate_outputs */ convert_rec709?: boolean; /** then publish them: true = S3 (+ Slack when the Default Configuration's render.publish.slack is on), or { s3, slack }; needs generate_outputs. A person's act: the MCP refuses it */ publish?: boolean | { s3?: boolean; slack?: boolean }; max_pods?: number; cost_cap_usd?: number; approved_by?: string
  /** docs/ADR-094: false (default) = the app copies nothing of this run to this PC; true = the saved sync settings apply. Left out with auto_sync pull asked: true. */ sync_to_pc?: boolean
  /** docs/ADR-094: the storage id(s) the finished outputs are pushed to; [] or 'none' = none. Left out: the default storage, else Wasabi, when ready. Never the BH bucket. */ push_to?: string | string[]
  /** `volume`: the round already sits on `volume_id` and is run in place (ADR-044). Default: a BH round, pulled first. */ source?: string
  /** Refused on a volume source (guard a): Binc's rule, nothing on the volume is overwritten. Accepted by nothing; named so a caller that sends it gets a clear error. */ replace?: boolean; overwrite?: boolean }

/** A shot's card as an ordered list of keys: a string is one card, an array keeps the person's order (duplicates dropped, blanks ignored). */
export const cardList = (v: string | string[] | undefined | null): string[] => [...new Set((Array.isArray(v) ? v : v ? [v] : []).map((c) => String(c || '').trim()).filter(Boolean))]
/** Every key of every shot must be a card we know (or `auto`). */
function checkCards(o: ImportOpts) {
  for (const [shot, v] of Object.entries(o.cards ?? {})) {
    if (Array.isArray(v) && !cardList(v).length) throw new CoreError(400, `Cards for ${shot}: an empty list. Leave the shot out to use the pool, or name a card.`)
    if (Array.isArray(v) && v.some((c) => typeof c !== 'string')) throw new CoreError(400, `Cards for ${shot}: give card keys (a string, or a list of strings).`)
    for (const card of cardList(v)) if (card !== gpus.AUTO && !gpus.GPUS[card]) throw new CoreError(400, `Unknown card "${card}" for ${shot}: use a key from list_gpus.`)
  }
}
/** The price per hour used for each shot that has a card: with several, the MOST EXPENSIVE one (conservative: whichever the pod gets, the cap is not passed). A card we cannot price is left out: the pull's price stands in. */
async function cardPrices(shots: string[], o: ImportOpts): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {}, seen: Record<string, number | null> = {}
  for (const s of shots) {
    const list = cardList(o.cards?.[s]); if (!list.length) continue
    const ps: number[] = []
    for (const g of list) { if (!(g in seen)) seen[g] = await deps.cardPrice(g).catch(() => null); if (seen[g] != null) ps.push(seen[g] as number) }
    out[s] = ps.length ? Math.max(...ps) : null
  }
  return out
}
const severalCards = (o: ImportOpts) => Object.values(o.cards ?? {}).some((v) => cardList(v).length > 1)
const MOST_EXPENSIVE = 'Where a shot has several cards, the most expensive one is priced (a pod may get any of them, so the cap is never passed).'
const taskCards = (o: ImportOpts, shot: string | null) => { const l = shot ? cardList(o.cards?.[shot]) : []; return l.length ? { gpu: l[0], ...(l.length > 1 ? { gpus: l } : {}) } : {} }
const countFor = (o: ImportOpts, shot: string | null): number => (shot && o.gpu_counts?.[shot]) || o.gpu_count || 1
function checkGpus(o: ImportOpts) {
  const ok = (n: unknown) => n === undefined || cards.GPU_COUNTS.includes(n as number)
  for (const n of [o.gpu_count, o.max_gpus, ...Object.values(o.gpu_counts ?? {})]) if (!ok(n)) throw new CoreError(400, `GPUs per pod is ${cards.GPU_COUNTS.join(', ')} (got ${JSON.stringify(n)}).`)
  if (o.on_oom !== undefined && !['step', 'max', 'ask'].includes(o.on_oom)) throw new CoreError(400, 'on_oom is step, max or ask.')
}
const oomRec = (o: ImportOpts) => ({ ...(o.overwrite_ok?.length ? { overwrite_ok: o.overwrite_ok.filter((x) => typeof x === 'string') } : {}), ...(o.on_oom ? { on_oom: o.on_oom, max_gpus: o.max_gpus ?? 4 } : {}) })
/** What the pods of this import cost per hour while they run: the dearest `pods` shots, as asked and stepped up. */
function hourlyOf(shots: string[], o: ImportOpts, prices: Record<string, number | null>, poolPrice: number | null, maxPods: number | null): ImportPlan['hourly'] {
  if (o.run_workflows === false || !shots.length) return undefined
  const pods = Math.min(maxPods ?? shots.length, shots.length)
  const top = (count: (s: string) => number) => {
    const each = shots.map((s) => { const unit = prices[s] ?? poolPrice; return { gpus: count(s), usd: unit == null ? null : unit * count(s) } }).sort((a, b) => b.gpus - a.gpus || (b.usd ?? 0) - (a.usd ?? 0)).slice(0, pods)
    return { gpus: each.reduce((a, x) => a + x.gpus, 0), usd: each.some((x) => x.usd == null) ? null : Math.round(each.reduce((a, x) => a + x.usd!, 0) * 100) / 100 }
  }
  const now = top((s) => countFor(o, s)), worst = top((s) => (o.on_oom === 'ask' ? countFor(o, s) : Math.max(countFor(o, s), o.max_gpus ?? 4)))
  return { gpus: now.gpus, usd: now.usd, worst_gpus: worst.gpus, worst_usd: worst.usd, gpu_limit: accountGpuLimit }
}
/** The task fields for the GPUs asked: the count, and the price of the whole pod. */
async function taskGpus(o: ImportOpts, shot: string, cardPrice: number | null | undefined, fallback: number | null): Promise<{ gpu_count?: number; price?: number | null }> {
  const n = countFor(o, shot)
  if (n <= 1) return {}
  const unit = cardPrice ?? (await deps.cardPrice(poolGpu()).catch(() => null)) ?? fallback
  return { gpu_count: n, price: unit == null ? null : Math.round(unit * n * 100) / 100 }
}
/** docs/ADR-094: where this import's outputs go. Nothing is recorded when no workflow runs (there are no outputs). Refused before anything is queued. */
export function checkDest(o: Pick<ImportOpts, 'run_workflows' | 'sync_to_pc' | 'push_to' | 'auto_sync'>): { sync_to_pc?: boolean; push_to?: string[] } {
  if (o.sync_to_pc !== undefined && typeof o.sync_to_pc !== 'boolean') throw new CoreError(400, 'sync_to_pc is true or false.')
  const raw = o.push_to === 'none' ? [] : typeof o.push_to === 'string' ? [o.push_to] : o.push_to
  if (raw !== undefined && (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string' || !x))) throw new CoreError(400, 'push_to is a storage id, a list of them, or "none".')
  if (o.run_workflows === false) return {}
  const pulls = !!autoOf(o.auto_sync)?.pull
  if (o.sync_to_pc === false && pulls) throw new CoreError(400, 'Auto sync pulls to this PC, but Sync To This PC is off: choose one.')
  const targets = deps.pushTargets()
  const ids = raw === undefined ? storage.defaultPushTarget(targets) : [...new Set(raw)]
  for (const id of ids) {
    if (storage.isBh(id)) throw new CoreError(400, `${id} is the client's BH bucket: a run never pushes there. Choose Wasabi or a storage of your own.`)
    const t = targets.find((x) => x.id === id)
    if (!t) throw new CoreError(400, `No storage "${id}" (has: ${targets.map((x) => x.id).join(', ') || 'none'}).`)
    if (!t.ready) throw new CoreError(400, `Cannot push to ${t.name}: ${t.problem}.`)
  }
  return { sync_to_pc: o.sync_to_pc ?? pulls, push_to: ids }
}
const destWords = (d: { sync_to_pc?: boolean; push_to?: string[] }) => (d.push_to === undefined ? '' : `; sync to this PC ${d.sync_to_pc ? 'on' : 'off'}; push to ${d.push_to.join(', ') || 'no storage'}`)

/** docs/ADR-095: this import's folders and Sync Before The Run, checked before anything is queued. Plates go only with their own named yes. */
export function checkSync(o: Pick<ImportOpts, 'folders' | 'sync_before' | 'plates_approved_by'>): { folders?: mounts.FolderOverride; before?: { plates_approved_by?: string } } {
  if (o.sync_before !== undefined && typeof o.sync_before !== 'boolean') throw new CoreError(400, 'sync_before is true or false.')
  const folders = mounts.normalizeFolderOverride(o.folders)
  const cfg = mounts.withFolders(mounts.load(), folders)   // a bad path or an unknown folder is refused here
  if (!o.sync_before) return { ...(folders ? { folders } : {}) }
  const by = (o.plates_approved_by || '').trim(), plates = cfg.sync_folders?.plates === true
  if (plates && !by) throw new CoreError(400, 'Plates leaving this PC need a named yes: give plates_approved_by, or untick the plates (shared/governance/policy/agent-permissions.md).')
  return { ...(folders ? { folders } : {}), before: { ...(plates ? { plates_approved_by: by } : {}) } }
}
type SyncChoice = ReturnType<typeof checkSync>
const syncRec = (s: SyncChoice, volumeId: string): Pick<ImportRec, 'folders' | 'sync_before'> => (outputseen.remember(s.folders?.output), { ...(s.folders ? { folders: s.folders } : {}), ...(s.before ? { sync_before: { volume_id: volumeId, ...s.before } } : {}) })
const syncWords = (s: SyncChoice): string => `${s.folders ? '; folders of its own for this import' : ''}${s.before ? `; sync before the run${s.before.plates_approved_by ? ` (plates: ${s.before.plates_approved_by})` : ''}` : ''}`
/** The task that copies before the runs, queued with the import; the runs wait for it. */
function addSyncTask(q: QueueFile, imp: ImportRec): string[] {
  if (!imp.sync_before) return []
  const task: Task = { id: newId('t'), import_id: imp.id, round: imp.round, shot: null, kind: 'sync', state: 'waiting', depends_on: [], pod_id: null, pod_name: null }
  q.tasks.push(task)
  return [task.id]
}

/** What importing the round would do and cost, before it does anything. */
export async function planImport(round: string, o: ImportOpts = {}): Promise<ImportPlan> {
  refuseModelsOnly(o)
  const out = checkOutputs(o)
  checkGpus(o)
  const dest = checkDest(o)
  checkSync({ folders: o.folders })
  const p = await planBase(round, o)
  // what each shot's graphs state about colour, so the window can point at the ones that say nothing (volume rounds; best effort)
  const colours = p.source === 'volume' ? await deps.graphColours(volumeIdOf(o), round).catch(() => ({})) : {}
  return { ...p, ...dest, ...(dest.push_to ? { push_targets: deps.pushTargets() } : {}), ...(Object.keys(colours).length ? { graph_colours: colours } : {}), ...(out.generate_outputs ? { generate_outputs: true } : {}), ...(out.publish ? { publish: out.publish } : {}), ...(out.generate_outputs && out.convert_rec709 !== undefined ? { convert_rec709: out.convert_rec709 } : {}), ...(out.generate_outputs ? videoOf(out) : {}) }
}

/** Generate Outputs and Publish: the dependencies, in plain words (Publish needs Generate Outputs, both need Run Workflows). Returns what to store: `publish` resolved to its targets (Slack only with S3). */
/** How this run's videos are made, over the Default Configuration (ADR-089). No colour: the graph's statement, else the configured colour. */
export interface VideoChoice { sbs?: mounts.SbsMode; colour_in?: string; /** shot -> colour, over colour_in */ colour_ins?: Record<string, string>; codecs?: ('h264' | 'prores422hq')[] }
const videoOf = (o: VideoChoice): VideoChoice => ({ ...(o.sbs ? { sbs: o.sbs } : {}), ...(o.colour_in ? { colour_in: o.colour_in } : {}), ...(Object.keys(o.colour_ins ?? {}).length ? { colour_ins: o.colour_ins } : {}), ...(o.codecs?.length ? { codecs: o.codecs } : {}) })
function checkVideo(o: VideoChoice): VideoChoice {
  if (o.sbs && !(mounts.SBS_MODES as readonly string[]).includes(o.sbs)) throw new CoreError(400, `sbs is one of ${mounts.SBS_MODES.join(', ')}.`)
  for (const c of Object.values(o.colour_ins ?? {})) if (!mounts.COLOUR_INS.includes(c)) throw new CoreError(400, `colour_ins values are ${mounts.COLOUR_INS.join(', ')}.`)
  if (o.colour_in && !mounts.COLOUR_INS.includes(o.colour_in)) throw new CoreError(400, `colour_in is one of ${mounts.COLOUR_INS.join(', ')}.`)
  if (o.codecs?.some((c) => c !== 'h264' && c !== 'prores422hq')) throw new CoreError(400, 'codecs is a list of h264, prores422hq.')
  return videoOf(o)
}
export type OutputsChoice = { generate_outputs: boolean; publish?: PublishChoice; convert_rec709?: boolean } & VideoChoice
export function checkOutputs(o: Pick<ImportOpts, 'run_workflows' | 'generate_outputs' | 'publish' | 'convert_rec709' | 'sbs' | 'colour_in' | 'colour_ins' | 'codecs'>): OutputsChoice {
  if (o.generate_outputs !== undefined && typeof o.generate_outputs !== 'boolean') throw new CoreError(400, 'generate_outputs is true or false.')
  if (o.convert_rec709 !== undefined && typeof o.convert_rec709 !== 'boolean') throw new CoreError(400, 'convert_rec709 is true or false.')
  const gen = o.generate_outputs === true
  const pub = o.publish
  let choice: PublishChoice | undefined
  if (pub === true) choice = { s3: true, slack: deps.renderSlack() }
  else if (pub && typeof pub === 'object') {
    if (pub.s3 === false && pub.slack) throw new CoreError(400, 'Slack only follows an S3 upload: publish to S3 as well, or leave Slack out.')
    choice = pub.s3 === false && !pub.slack ? undefined : { s3: true, slack: pub.slack === true }
  } else if (pub !== undefined && pub !== false) throw new CoreError(400, 'publish is true, false or { s3, slack }.')
  if (gen && o.run_workflows === false) throw new CoreError(400, 'Generate Outputs needs Run Workflows: the outputs are made from what the workflows produce.')
  if (choice && !gen) throw new CoreError(400, 'Publish needs Generate Outputs (and both need Run Workflows): only the videos this import generates are published.')
  if (o.convert_rec709 === true && !gen) throw new CoreError(400, 'Convert To Rec.709 needs Generate Outputs: it is how the generated videos treat colour.')
  return { generate_outputs: gen, ...(choice ? { publish: choice } : {}), ...(gen ? { convert_rec709: o.convert_rec709 ?? mounts.load().render?.rec709 !== false, ...checkVideo(o) } : {}) }
}
/** Before anything is queued: the named yes, and the destination ready. */
async function readyOutputs(o: ImportOpts, by: string): Promise<OutputsChoice> {
  const out = checkOutputs(o)
  if (out.generate_outputs && !by) throw new CoreError(400, 'Generate Outputs and Publish act under a name: say who approves it (approved_by).')
  if (out.publish) { const bad = await deps.publishProblem([...(out.publish.s3 ? ['s3' as const] : []), ...(out.publish.slack ? ['slack' as const] : [])]); if (bad) throw new CoreError(400, `Cannot publish: ${bad}`) }
  return out
}
const outputsRec = (out: OutputsChoice) => ({ ...(out.generate_outputs ? { generate_outputs: true } : {}), ...(out.publish ? { publish: out.publish } : {}), ...(out.generate_outputs && out.convert_rec709 !== undefined ? { convert_rec709: out.convert_rec709 } : {}) })
const outputsWords = (out: OutputsChoice) => (out.generate_outputs ? `; then generate the outputs${out.convert_rec709 === false ? ' (tag only: the frames\' signal kept)' : ' (converted to Rec.709)'}${out.publish ? ` and publish them to ${out.publish.slack ? 'S3 and Slack' : 'S3'}` : ''}` : '')

function checkRoundName(round: string): void {
  const bad = pods.roundNameProblem(round)
  if (bad) throw new CoreError(400, `${bad} (got ${JSON.stringify(String(round).slice(0, 80))}): give the round's name as the list shows it.`)
}
async function planBase(round: string, o: ImportOpts = {}): Promise<ImportPlan> {
  checkRoundName(round)
  if (o.source === 'volume') return planVolumeImport(round, o)
  if (o.source && o.source !== 'panama-s3') throw new CoreError(400, `Unknown source "${o.source}": use panama-s3 (BH) or volume.`)
  checkCards(o)
  const cfg = mounts.load()
  const [all, p] = await Promise.all([deps.shotsOf(round), deps.planPull(round, o.shots)])   // both read the round's listing (shared), the pull plan also asks RunPod
  const shots = o.shots?.length ? all.filter((s) => o.shots!.includes(s)) : all
  const pullH = p.ceiling_minutes / 60
  const prices = await cardPrices(shots, o)
  const runCost = o.run_workflows === false ? 0 : shots.reduce((a, s) => a + (prices[s] ?? p.price_per_hour ?? 0) * countFor(o, s) * RUN_ESTIMATE_H, 0)
  const est = p.price_per_hour == null ? null : Math.round((p.price_per_hour * pullH + runCost) * 100) / 100
  const capOn = cfg.import_cap_enabled
  const max = capOn ? (o.max_pods ?? cfg.import_max_pods) : (o.max_pods ?? null)
  const cap = capOn ? (o.cost_cap_usd ?? cfg.import_cost_cap_usd) : null
  return { round, shots, price_per_hour: p.price_per_hour, pull_hours: Math.round(pullH * 100) / 100, est_total_usd: est, max_pods: max, cost_cap_usd: cap, cap_enabled: capOn, over_cap: cap != null && est != null && est > cap, ...(o.run_workflows === false ? {} : { hourly: hourlyOf(shots, o, prices, p.price_per_hour, max) }), ...(severalCards(o) ? { assumption: MOST_EXPENSIVE } : {}) }
}

// ----- a round that already sits on a volume (ADR-044): run in place, never pulled, never written -----

/** Guard (a): a volume source never offers or accepts Replace / overwrite. Binc: nothing is renamed, moved, overwritten or deleted. */
function refuseOverwrite(o: ImportOpts) {
  if (o.replace || o.overwrite) throw new CoreError(400, 'A volume round is run in place and never overwritten: there is no Replace for a volume source (Binc: nothing is overwritten, moved or deleted).')
}
const volumeIdOf = (o: ImportOpts) => (o.volume_id || volumeround.defaultVolumeId()).trim()
/** An import pulls onto, and runs its shots on, one volume: never a Models Only one (docs/ADR-097). */
const refuseModelsOnly = (o: ImportOpts) => modelsonly.assertNotTarget(o.source === 'volume' ? volumeIdOf(o) : o.volume_id || mounts.load().network_volume_id, 'an import (its round, its runs and their outputs are written there)')

/** Queueing a volume round reads its listing from the volume three times in a row (the plan of importRounds, the plan of importVolumeRound, and the description it queues from), each a run of S3 calls: minutes over a far-away connection, and the window gave up (Lucas, 2026-12-13: "queueing is taking a long time"). One read is kept for two minutes after it finished (a read still going is shared), and `forget` drops it. */
const ROUND_READ_MS = 120_000
const roundReads = new Map<string, { p: Promise<volumeround.RoundInfo>; done?: number }>()
function describeRound(volumeId: string, round: string): Promise<volumeround.RoundInfo> {
  const key = `${volumeId}\n${round}`, hit = roundReads.get(key)
  if (hit && (hit.done === undefined || deps.now().getTime() - hit.done < ROUND_READ_MS)) return hit.p
  const entry: { p: Promise<volumeround.RoundInfo>; done?: number } = { p: deps.describeVolumeRound(volumeId, round) }
  roundReads.set(key, entry)
  entry.p.then(() => { entry.done = deps.now().getTime() }, () => { if (roundReads.get(key) === entry) roundReads.delete(key) })   // a failed read is not kept
  return entry.p
}

/** What running a volume round's shots would do and cost, before it does anything: the shots (locked ones listed and refused when asked for), the graphs as the Workflows panel names them, and the estimate against the caps. Reads the volume's listing only. */
export async function planVolumeImport(round: string, o: ImportOpts = {}): Promise<ImportPlan> {
  refuseModelsOnly({ ...o, source: 'volume' })
  checkRoundName(round)
  refuseOverwrite(o)
  checkCards(o)
  const volumeId = volumeIdOf(o)
  if (!volumeId) throw new CoreError(400, 'No network volume: pick the volume the round sits on (volume_id).')
  const cfg = mounts.load()
  const info = await describeRound(volumeId, round)
  const locked = new Set(info.locked)
  const asked = o.shots?.length ? o.shots : null
  if (asked) for (const s of asked) if (!info.shots.includes(s)) throw new CoreError(404, `${round} on ${volumeId} has no shot ${s} (has: ${info.shots.join(', ')}).`)
  const refused = asked ? asked.filter((s) => locked.has(s)) : []
  const shots = (asked ?? info.shots).filter((s) => !locked.has(s))
  const graphsBy: Record<string, number> = {}
  for (const s of shots) graphsBy[s] = (info.by_shot[s] ?? []).filter((g) => !volumeround.isLockedPath(g)).length
  const graphs = Object.values(graphsBy).reduce((a, b) => a + b, 0)
  const med = deps.runSeconds()
  const secs = med.seconds ?? volumeround.DEFAULT_SECONDS_PER_GRAPH
  let poolPrice = await deps.cardPrice(poolGpu()).catch(() => null)
  // A card with none in stock has no price, which used to refuse the import. The run waits for a free card anyway (begin: asks again every minute), so the estimate (and the cap) use the dearest card that does have a price: never under what the pod will cost.
  let priceGuess = false
  if (poolPrice == null) { const d = await deps.cardPrice('dearest').catch(() => null); if (d != null) { poolPrice = d; priceGuess = true } }
  const prices = await cardPrices(shots, o)
  const est = poolPrice == null && shots.some((s) => prices[s] == null) ? null : Math.round(shots.reduce((a, s) => a + graphsBy[s] * (secs / 3600) * ((prices[s] ?? poolPrice) as number) * countFor(o, s), 0) * 100) / 100
  const capOn = cfg.import_cap_enabled
  const max = capOn ? (o.max_pods ?? cfg.import_max_pods) : (o.max_pods ?? null)
  const cap = capOn ? (o.cost_cap_usd ?? cfg.import_cost_cap_usd) : (o.cost_cap_usd ?? null)
  const remaining = deps.remainingUsd()
  const limit = [cap, remaining].filter((x): x is number => x != null).reduce<number | null>((a, x) => (a == null ? x : Math.min(a, x)), null)
  const over = limit != null && est != null && est > limit
  const assumption = `${graphs} graph(s) x ${secs} s each (${med.seconds != null ? `the median of ${med.samples} run(s) in the History` : `no run in the History: the default ${volumeround.DEFAULT_SECONDS_PER_GRAPH} s`}) x the pod's hourly price (${poolPrice != null ? (priceGuess ? `$${poolPrice}/h, the dearest card with a price, because the pool card ${poolGpu()} has none in stock right now: the run waits for one to be free` : `$${poolPrice}/h for the pool card ${poolGpu()}`) : 'the pool card has no price'}; a card chosen for a shot is priced at its own)${shots.some((s) => countFor(o, s) > 1) ? ', times the GPUs on its pod (extra GPUs may shorten a run: not counted)' : ''}.${severalCards(o) ? ` ${MOST_EXPENSIVE}` : ''}`
  const blocked = refused.length ? `${refused.join(', ')} ${refused.length === 1 ? 'is' : 'are'} locked (client-approved, or under 04_GRAPH): listed for reference, never run (Binc's rules).` : over ? `The estimate $${est} passes the ${cap != null && est! > cap ? `cap $${cap}` : `USD ${remaining} left of the agent spend cap`}: raise the cap on purpose, or choose fewer shots.` : est == null ? `The pool card (${poolGpu()}) has no price right now: it is not in stock at the volume's datacenter, or RunPod could not be reached. Choose a card for each shot, or change the default card in Default Configuration.` : undefined
  return { round, shots, price_per_hour: poolPrice, pull_hours: 0, est_total_usd: est, max_pods: max, cost_cap_usd: cap, cap_enabled: capOn, over_cap: over,
    hourly: hourlyOf(shots, o, prices, poolPrice, max), source: 'volume', volume_id: volumeId, graphs, graphs_by_shot: graphsBy, seconds_per_graph: secs, samples: med.samples, locked: info.locked, refused, remaining_usd: remaining, assumption, ...(blocked ? { blocked } : {}) }
}

/** Queue a volume round: NO pull (nothing is copied, nothing on the volume is touched); one run task per shot, with the shot's graph paths as the Workflows panel names them. Guards (b) locked shots and (c) the cap are enforced here, before anything starts. */
async function importVolumeRound(round: string, o: ImportOpts): Promise<ImportRec> {
  refuseOverwrite(o)
  const by = (o.approved_by || '').trim()
  if (!by) throw new CoreError(400, 'An import spends money on pods: say who approves it (approved_by).')
  if (o.run_workflows === false) throw new CoreError(400, 'A volume round is already where the pods mount it: importing it means running its shots, so there is nothing to do without run_workflows.')
  const out = await readyOutputs(o, by)
  const dest = checkDest(o)
  const sync = checkSync(o)
  const volumeId = volumeIdOf(o)
  const plan = await planVolumeImport(round, o)
  if (plan.refused?.length) throw new CoreError(403, `Refused: ${plan.blocked}`)   // guard (b)
  if (!plan.shots.length) throw new CoreError(404, `No shots to run in ${round}${plan.locked?.length ? ` (${plan.locked.join(', ')} ${plan.locked.length === 1 ? 'is' : 'are'} locked)` : ''}.`)
  if (plan.est_total_usd == null) throw new CoreError(400, plan.blocked || 'The cost cannot be estimated: choose a card with a price.')
  if (plan.over_cap) throw new CoreError(402, `Refused: ${plan.blocked}`)   // guard (c)
  await deps.ensureVolume(volumeId)
  const q = state()
  if (q.imports.some((i) => i.round === round && i.state === 'active')) throw new CoreError(409, `${round} is already being imported: see the queue.`)
  const info = await describeRound(volumeId, round)
  const imp: ImportRec = { id: newId('imp'), round, approved_by: by, created_at: deps.now().toISOString(), state: 'active', ...(autoOf(o.auto_sync) ? { auto_sync: autoOf(o.auto_sync) } : {}), ...outputsRec(out), ...dest, ...syncRec(sync, volumeId), max_pods: plan.max_pods, cost_cap_usd: plan.cost_cap_usd, cap_enabled: plan.cap_enabled, est_total_usd: plan.est_total_usd, spent_usd: 0, started_pods: [], shots: [...plan.shots], price_per_hour: plan.price_per_hour,
    source: 'volume', volume_id: volumeId, graphs: plan.graphs, seconds_per_graph: plan.seconds_per_graph, ...oomRec(o) }
  q.imports.push(imp)
  const first = addSyncTask(q, imp)
  const prices = await cardPrices(plan.shots, o)
  for (const shot of plan.shots) {
    const graphs = (info.by_shot[shot] ?? []).filter((g) => !volumeround.isLockedPath(g) && !info.locked.includes(shot))   // paths relative to workflows/, as the pod's panel names them
    q.tasks.push({ id: newId('t'), import_id: imp.id, round, shot, kind: 'run', state: 'waiting', depends_on: [...first], pod_id: null, pod_name: null, graphs, ...(cardList(o.cards?.[shot]).length ? { ...taskCards(o, shot), price: prices[shot] ?? null } : {}), ...(await taskGpus(o, shot, prices[shot], plan.price_per_hour)) })
  }
  history.record({ kind: 'change', area: 'import', action: 'queued a volume round', what: `${round} on ${volumeId}`, detail: `${plan.shots.length} shot(s), ${plan.graphs} graph(s), est $${plan.est_total_usd}; run in place, ${sync.before ? 'its files untouched' : 'nothing copied or written'}${outputsWords(out)}${destWords(dest)}${syncWords(sync)}`, approved_by: by } as never)
  save(); start()
  return imp
}

/** The Auto sync choice of an import: true is pull only; an object chooses; false or nothing is none. */
export const autoOf = (a: ImportOpts['auto_sync']): { pull: boolean; push: boolean } | undefined => (a === true ? { pull: true, push: false } : a && typeof a === 'object' && (a.pull !== false || a.push === true) ? { pull: a.pull !== false, push: a.push === true } : undefined)

let seq = 0
const newId = (p: string) => `${p}-${deps.now().getTime().toString(36)}-${(seq++).toString(36)}`

/** Queue the import: one pull, one run per shot. `approved_by` is the one approval for everything it starts. */
export async function importRound(round: string, o: ImportOpts = {}): Promise<ImportRec> {
  refuseModelsOnly(o)
  checkRoundName(round)
  if (o.source === 'volume') return importVolumeRound(round, o)
  const by = (o.approved_by || '').trim()
  if (!by) throw new CoreError(400, 'An import spends money on pods: say who approves it (approved_by).')
  const out = await readyOutputs(o, by)
  const dest = checkDest(o)
  const sync = checkSync(o)
  await deps.ensureVolume(o.volume_id)   // before any pod is created: a missing volume fails here, loudly, not in each pull
  const plan = await planImport(round, o)
  if (!plan.shots.length) throw new CoreError(404, `No shots found in ${round}.`)
  const q = state()
  if (q.imports.some((i) => i.round === round && i.state === 'active')) throw new CoreError(409, `${round} is already being imported: see the queue.`)
  const imp: ImportRec = { id: newId('imp'), round, approved_by: by, created_at: deps.now().toISOString(), state: 'active', ...(autoOf(o.auto_sync) ? { auto_sync: autoOf(o.auto_sync) } : {}), ...outputsRec(out), ...dest, ...syncRec(sync, (o.volume_id || mounts.load().network_volume_id || '').trim()), max_pods: plan.max_pods, cost_cap_usd: plan.cost_cap_usd, cap_enabled: plan.cap_enabled, est_total_usd: plan.est_total_usd, spent_usd: 0, started_pods: [], shots: [...plan.shots], price_per_hour: plan.price_per_hour, ...oomRec(o) }
  const pull: Task = { id: newId('t'), import_id: imp.id, round, shot: null, kind: 'pull', state: 'waiting', depends_on: [], pod_id: null, pod_name: null }
  q.imports.push(imp); q.tasks.push(pull)
  const first = addSyncTask(q, imp)
  const prices = await cardPrices(plan.shots, o)
  if (o.run_workflows !== false) for (const shot of plan.shots) q.tasks.push({ id: newId('t'), import_id: imp.id, round, shot, kind: 'run', state: 'waiting', depends_on: [pull.id, ...first], pod_id: null, pod_name: null, ...(cardList(o.cards?.[shot]).length ? { ...taskCards(o, shot), price: prices[shot] ?? null } : {}), ...(await taskGpus(o, shot, prices[shot], plan.price_per_hour)) })
  if (dest.push_to !== undefined || sync.folders || sync.before) history.record({ kind: 'change', area: 'import', action: 'queued an import', what: round, detail: `${destWords(dest)}${syncWords(sync)}`.slice(2), approved_by: by } as never)
  if (out.generate_outputs) history.record({ kind: 'change', area: 'import', action: 'queued an import with outputs', what: round, detail: `generate the outputs${out.convert_rec709 === false ? ' (tag only: the frames\' signal kept and stated)' : ' (converted to Rec.709)'}${out.publish ? ` and publish them to ${out.publish.slack ? 'S3 and Slack' : 'S3'}` : ''} after each pod's workflows`, approved_by: by } as never)
  save(); start()
  return imp
}

export interface RoundItem extends VideoChoice { sync_to_pc?: boolean; push_to?: string | string[]; generate_outputs?: boolean; convert_rec709?: boolean; publish?: ImportOpts['publish']; auto_sync?: boolean | { pull?: boolean; push?: boolean }; round: string; shots?: string[]; cards?: Record<string, string | string[]>; max_pods?: number; gpu_counts?: Record<string, number> }
/** Several rounds on one approval (the window's and MCP's one path): each round is its own import; `cost_cap_usd` is the TOTAL and is split evenly, so the caps never add up to more.
 *  Every round is planned first, so a bad round or card queues nothing; `max_pods` (per round) may be set per item. */
export async function importRounds(items: RoundItem[], o: Omit<ImportOpts, 'shots' | 'cards'> = {}): Promise<ImportRec[]> {
  refuseModelsOnly(o)
  if (!Array.isArray(items) || !items.length) throw new CoreError(400, 'Which rounds? Give at least one.')
  if (!(o.approved_by || '').trim()) throw new CoreError(400, 'An import spends money on pods: say who approves it (approved_by).')
  const names = items.map((i) => i.round)
  if (new Set(names).size !== names.length) throw new CoreError(400, 'A round is listed twice.')
  if (o.source === 'volume') refuseOverwrite(o)
  checkSync(o)
  for (const i of items) await readyOutputs({ ...o, ...(i.generate_outputs !== undefined ? { generate_outputs: i.generate_outputs } : {}), ...(i.convert_rec709 !== undefined ? { convert_rec709: i.convert_rec709 } : {}), ...videoOf(i), ...(i.publish !== undefined ? { publish: i.publish } : {}) }, (o.approved_by || '').trim())   // fail fast: nothing is queued when one round's options are broken
  await deps.ensureVolume(o.source === 'volume' ? volumeIdOf(o) : o.volume_id)
  o = { ...o, ...(o.source === 'volume' ? { volume_id: volumeIdOf(o) } : { volume_id: undefined }) }   // done once for all the rounds (a volume round keeps its volume: it is where the round sits)
  const each = o.cost_cap_usd != null ? Math.round((o.cost_cap_usd / items.length) * 100) / 100 : undefined
  const opts = (i: RoundItem): ImportOpts => ({ ...o, ...(i.sync_to_pc !== undefined ? { sync_to_pc: i.sync_to_pc } : {}), ...(i.push_to !== undefined ? { push_to: i.push_to } : {}), ...(i.auto_sync !== undefined ? { auto_sync: i.auto_sync } : {}), ...(i.generate_outputs !== undefined ? { generate_outputs: i.generate_outputs } : {}), ...(i.convert_rec709 !== undefined ? { convert_rec709: i.convert_rec709 } : {}), ...videoOf(i), ...(i.publish !== undefined ? { publish: i.publish } : {}), shots: i.shots, cards: i.cards, ...(i.gpu_counts ? { gpu_counts: i.gpu_counts } : {}), ...(each != null ? { cost_cap_usd: each } : {}), ...(i.max_pods != null ? { max_pods: i.max_pods } : {}) })
  for (const i of items) { const p = await planImport(i.round, opts(i)); if (p.refused?.length) throw new CoreError(403, `Refused: ${p.blocked}`); if (p.source === 'volume' && p.over_cap) throw new CoreError(402, `Refused: ${p.blocked}`); if (!p.shots.length) throw new CoreError(404, `No shots found in ${i.round}.`); if (state().imports.some((x) => x.round === i.round && x.state === 'active')) throw new CoreError(409, `${i.round} is already being imported: see the queue.`) }
  const out: ImportRec[] = [], batch = items.length > 1 ? newId('batch') : undefined
  for (const i of items) { const rec = await importRound(i.round, opts(i)); if (batch) { rec.batch_id = batch; save() } out.push(rec) }
  return out
}

// ----- the scheduler -----
/** Waiting for a card to be free again: ask again every minute, for half an hour. */
export const CARD_RETRY_MS = 60_000
/** RunPod's default plan allows 16 concurrent GPUs across Pods and Serverless; the real figure is learned from its own error message ("allows N concurrent GPUs"). docs/ADR-084 */
export const DEFAULT_ACCOUNT_GPU_LIMIT = 16
let accountGpuLimit = DEFAULT_ACCOUNT_GPU_LIMIT
export const learnGpuLimit = (msg: string) => { const m = /allows (\d+) concurrent GPUs/i.exec(msg); if (m) accountGpuLimit = Number(m[1]); return accountGpuLimit }
export const resetGpuLimit = () => { accountGpuLimit = DEFAULT_ACCOUNT_GPU_LIMIT; justStarted.clear(); noCardSeen.clear() }
/** Pods this process started a moment ago that RunPod's list may not show yet: their GPUs count against the budget until the list has them. */
const justStarted = new Map<string, { at: number; gpus: number }>()
/** RunPod said it has none of this card (per round and GPU count): the other runs asking the same are not each made to ask again, which made one pass of 49 runs take minutes. */
const noCardSeen = new Map<string, { at: number; error: unknown }>()
const NO_CARD_MEMORY_MS = 45_000
const GPU_LIST_LAG_MS = 90_000
/** Free GPUs on the account right now (null: not checked). */
async function gpuRoom(): Promise<{ free: number; used: number; limit: number } | null> {
  if (!deps.gpuBudget) return null
  const b = await deps.gpuBudget().catch(() => null); if (!b) return null
  const now = deps.now().getTime(); let used = b.used
  for (const [id, j] of justStarted) { if (now - j.at > GPU_LIST_LAG_MS || b.ids.includes(id)) justStarted.delete(id); else used += j.gpus }
  return { free: b.limit - used, used, limit: b.limit }
}
export const MAX_CARD_WAITS = 720   // one try a minute: 12 hours (the same give-up as Retry Later)
/** A run that never started because its pull did not finish says so, and why. */
const NOT_STARTED = 'Not started: its pull did not finish'
const ev = (t: Task, text: string) => { (t.events ||= []).push({ at: deps.now().toISOString(), text }); if (t.events.length > 60) t.events.splice(0, t.events.length - 60) }
const logTask = (t: Task, imp: ImportRec) => history.record({ kind: 'job', job: 'queue', state: t.state === 'done' ? 'done' : t.state === 'cancelled' ? 'cancelled' : 'failed', started_at: t.started_at, what: `${t.round} ${t.kind}${t.shot ? ` ${t.shot}` : ''}`, pod_id: t.pod_id ?? undefined, pod_name: t.pod_name ?? undefined, ...(t.error ? { error: t.error } : {}), detail: `import ${imp.id}; approved by ${imp.approved_by}${t.detail ? `; ${t.detail}` : ''}` })
const finish = (t: Task, imp: ImportRec, s: 'done' | 'failed' | 'cancelled', error?: string) => { if (t.pod_id && t.kind === 'run' && process.env.POD_LOGS_OFF !== '1') void import('./podlogs.js').then((m) => m.save(t.pod_id as string, { reason: `end of run task ${t.id} (${t.shot ?? ''}): ${s}` })).catch(() => undefined); ev(t, error ? `${s}: ${error}` : s); t.stage = undefined; t.state = s; t.finished_at = deps.now().toISOString(); if (error) t.error = error; if (s === 'failed' && error) { const ex = failures.explain(error, { stage: t.kind !== 'run' ? 'transfer' : undefined }); failures.record({ stage: ex.stage, message: error, job_id: t.id, round: imp.round ?? '', shot: t.shot ?? '', graph: t.kind === 'run' ? `${t.shot ?? ''} (import task)` : `${t.kind === 'sync' ? 'copy before the run' : 'pull'} ${imp.round ?? ''}`, pod_id: t.pod_id ?? '', pod_name: t.pod_name ?? '', node_id: ex.node_id, node_type: ex.node_type, quiet: true }) }; logTask(t, imp) }   // every failed import task is in the failures log too

let ticking = false
const checkedOk = new Map<string, number>()
/** One scheduler pass: read the running tasks' jobs, start what can start, stop pods the imports no longer need. Never throws. */
/** A run that stopped because its INPUT is not on the volume (the plates: "No files match *.dpx in /workspace/…", "No such file or directory: '/workspace/…'"). The same graphs fail the same way on the next pod. */
export const MISSING_INPUT = /No files match|No such file or directory[^]*\/workspace\//i
const missingInput = (t: Task) => t.kind === 'run' && t.state === 'failed' && MISSING_INPUT.test(`${t.error ?? ''} ${t.detail ?? ''}`)
/** Two runs of one import have already failed for a missing input: the waiting runs are held (no pod is started for them) until someone looks, and Retry starts one anyway. Returns the reason, or '' to go on. */
export function inputGuard(tasks: Task[], t: Task): string {
  if (t.kind !== 'run' || t.skip_input_guard) return ''
  const bad = tasks.filter(missingInput)
  if (bad.length < 2) return ''
  const why = (bad[0].error || bad[0].detail || '').replace(/\s+/g, ' ').slice(0, 140)
  return `held: ${bad.length} runs already failed because their input is not on the volume (${why}). No pod is started for this one; put the files on the volume, then Retry.`
}

/** Two runs of one import could not write to the volume: no more pods are started for it (a pod that cannot write only bills) until someone looks; Retry starts one anyway. */
const storageFailed = (t: Task) => t.kind === 'run' && t.state === 'failed' && failures.STORAGE_FAILURE.test(`${t.error ?? ''} ${t.detail ?? ''}`)
export function storageGuard(tasks: Task[], t: Task): string {
  if (t.kind !== 'run' || t.skip_input_guard) return ''
  const bad = tasks.filter(storageFailed)
  if (bad.length < 2) return ''
  const why = (bad[0].error || bad[0].detail || '').replace(/\s+/g, ' ').slice(0, 140)
  return `held: ${bad.length} runs could not write to the volume (${why}). No pod is started for this one; check how full the volume is, then Retry.`
}

/** A task whose check keeps failing for this long is failed, so it does not stay `running` and hold its pod and its place for ever. */
export const TASK_TROUBLE_MS = 30 * 60_000
/** One task's step went wrong: say so on that task, and let every other task go on. Returns whether anything changed. */
function troubled(t: Task, imp: ImportRec, e: unknown): boolean {
  const msg = String((e as Error)?.message ?? e).slice(0, 160), now = deps.now().getTime()
  console.error(`queue: ${t.round} ${t.shot ?? t.kind}: ${msg}`)
  if (/limiting requests|Too Many Requests/i.test(msg)) { t.trouble_since = undefined; return false }   // RunPod asks us to wait: not this task's fault
  if (!t.trouble_since) { t.trouble_since = new Date(now).toISOString(); ev(t, `could not check this task: ${msg}. The other runs go on; this is tried again.`); return true }
  if (t.state === 'running' && now - Date.parse(t.trouble_since) > TASK_TROUBLE_MS) { t.trouble_since = undefined; finish(t, imp, 'failed', `Could not be checked for ${Math.round(TASK_TROUBLE_MS / 60_000)} minutes: ${msg}`); return true }
  return false
}

export async function tick(): Promise<void> {
  if (ticking) return
  if (!ownIt()) { await askHandover(); return }
  ticking = true
  try {
    const q = state(); let dirty = false
    const ended: ImportRec[] = []
    const step = async (t: Task, imp: ImportRec, fn: () => Promise<boolean>) => {
      try { if (await fn()) dirty = true; if (t.trouble_since) { t.trouble_since = undefined; dirty = true } } catch (e) { if (troubled(t, imp, e)) dirty = true }
    }
    for (const imp of q.imports.filter((i) => i.state === 'active')) {
      const tasks = q.tasks.filter((t) => t.import_id === imp.id)
      // 1. running tasks: follow their jobs
      for (const t of tasks.filter((x) => x.state === 'running')) await step(t, imp, () => follow(t, imp, tasks))
      for (const t of tasks.filter(postLive)) await step(t, imp, () => followPost(t, imp))   // Generate Outputs / Publish of finished runs
      // 2. waiting tasks whose dependencies are done
      for (const t of tasks.filter((x) => x.state === 'waiting')) {
        const deps_ = t.depends_on.map((id) => q.tasks.find((x) => x.id === id))
        // docs/ADR-095: a copy before the run that did not finish HOLDS the run (the others' failures fail it): the copy is retried, then the run goes on
        const stopped = (d: Task | undefined): d is Task => !!d && (d.state === 'failed' || d.state === 'cancelled' || d.state === 'interrupted')
        const copy = deps_.find((d) => stopped(d) && d.kind === 'sync'), other = deps_.find((d) => stopped(d) && d.kind !== 'sync')
        if (copy && !other) {
          const why = `held: the copy before the run ${copy.state === 'cancelled' ? 'was cancelled' : 'did not finish'}${copy.error ? `: ${copy.error}` : ''}. No pod is started; Retry the copy and this run goes on.`
          t.state = 'held'; t.held_reason = why; t.held_by_sync = true; ev(t, why); dirty = true; continue
        }
        if (deps_.some((d) => d && (d.state === 'failed' || d.state === 'cancelled' || d.state === 'interrupted'))) { const why = deps_.find((d) => d && (d.state === 'failed' || d.state === 'cancelled' || d.state === 'interrupted')); finish(t, imp, 'failed', `${NOT_STARTED}${why?.error ? `: ${why.error}` : ''}`); dirty = true; continue }
        if (!deps_.every((d) => !d || d.state === 'done')) continue
        const guard = inputGuard(tasks, t) || storageGuard(tasks, t)
        if (guard) { t.state = 'held'; t.held_reason = guard; ev(t, guard); dirty = true; continue }
        await step(t, imp, () => begin(t, imp, tasks))
      }
      // 3. nothing left: the import is over. The pods it started are LEFT RUNNING (Lucas, 2026-11-15: stopping a pod the moment its run failed threw away a booted card that RunPod would not give back); the idle stop (30 quiet minutes) ends them.
      if (!tasks.some(live) && !tasks.some(postLive)) {
        imp.state = tasks.every((t) => t.state === 'cancelled') ? 'cancelled' : 'done'
        imp.started_pods = []; dirty = true; ended.push(imp)
      }
    }
    // 4. docs/ADR-094: push what finished runs made (once their videos are over), and close the keep-off entries of runs that are over
    for (const t of q.tasks) {
      const imp = q.imports.find((i) => i.id === t.import_id)
      if (!imp) continue
      if (t.state === 'done' && imp.push_to?.length && t.output_since && !t.push && t.post?.state !== 'rendering') { startPush(t, imp); dirty = true }
      if (t.kept_off && !live(t) && !postLive(t) && t.push?.state !== 'uploading') { autosyncstore.endKeptOff(t.id, deps.now().getTime()); delete t.kept_off; dirty = true }
    }
    if (dirty) save()
    for (const imp of ended) for (const l of overListeners) { try { l(imp, q.tasks.filter((t) => t.import_id === imp.id)) } catch { /* a listener never breaks the queue */ } }
  } catch (e) { console.error(`queue tick failed: ${(e as Error).message}`) } finally { ticking = false }
}

async function follow(t: Task, imp: ImportRec, tasks: Task[]): Promise<boolean> {
  if (t.kind === 'sync') return followSync(t, imp)
  if (t.kind === 'run' && t.phase === 'pod') {
    const r = await deps.podReady(t.pod_id!)
    if (!r.ready) { if (t.stage !== 'waiting for the pod to come up') { t.stage = 'waiting for the pod to come up'; return true } return false }
    if (!t.graphs?.length) { t.detail = 'no graphs for this shot in the round'; ev(t, 'no graphs for this shot in the round'); finish(t, imp, 'done'); return true }
    ev(t, `pod ${t.pod_name} is ready: running ${t.graphs.length} graph(s)`)
    await noteOutputs(t, imp)
    t.job_id = (await deps.run(t.pod_id!, t.graphs, { preflighted: true, meta: { task_id: t.id, import_id: t.import_id } })).id; t.phase = 'job'; t.stage = `running 0/${t.graphs.length} graphs`; return true
  }
  if (t.kind === 'pull') {
    const j = t.job_id ? deps.pullJob(t.job_id) : null
    if (!j) { finish(t, imp, 'failed', 'The pull job is gone (the app restarted?).'); return true }
    if (j.state === 'failed' || j.state === 'cancelled') { finish(t, imp, j.state === 'cancelled' ? 'cancelled' : 'failed', j.error || `The pull ${j.state}.`); return true }
    if (j.state === 'done') {
      ev(t, `pull done: ${j.files} file(s)${j.place ? `, placed ${j.place.linked}, ${j.place.graphs?.length ?? 0} graph(s)` : ''}`)
      for (const run of tasks.filter((x) => x.kind === 'run')) run.graphs = (j.place?.graphs ?? []).filter((g) => g.shot === run.shot).map((g) => g.path.replace(/^.*?workflows\//, ''))
      t.pod_id = j.pod_id; t.pod_name = j.pod_name; t.detail = `${j.files} file(s)${j.place ? `, placed ${j.place.linked}` : ''}`
      finish(t, imp, 'done'); return true
    }
    const stage = `${j.state}${j.files ? `: ${j.files} file(s)` : ''}${j.bytes_total ? `, ${Math.round((j.bytes_done / j.bytes_total) * 100)}%` : ''}`
    let changed = false
    if (t.stage !== stage) { if (!t.stage?.startsWith(j.state)) ev(t, `${j.state}${j.pod_name ? ` on ${j.pod_name}` : ''}`); t.stage = stage; changed = true }
    if (j.gpu && t.card !== j.gpu) { t.card = j.gpu; if (j.price_per_hour != null) t.price = j.price_per_hour; changed = true }   // the card the pull's pod really has
    if (j.pod_name && t.pod_name !== j.pod_name) { ev(t, `pod ${j.pod_name} (${j.pod_id}${j.gpu ? `, ${j.gpu}` : ''}${j.price_per_hour != null ? `, $${j.price_per_hour}/h` : ''})`); changed = true }
    t.pod_id = j.pod_id; t.pod_name = j.pod_name; return changed
  }
  const j = t.job_id ? deps.runJob(t.job_id) : null
  if (!j) { finish(t, imp, 'failed', 'The run job is gone (the app restarted?).'); return true }
  if (j.state === 'running') { const stage = `running ${j.ok + j.failed}/${j.results.length} graphs${j.failed ? `, ${j.failed} failed` : ''}`; if (t.stage !== stage) { t.stage = stage; return true } return false }
  // a file that is not a graph (handoff.json, api.json listed beside the real graph by an older version) is not a failed graph: when nothing else failed the task is done
  const notGraph = j.results.filter((r) => r.state === 'failed' && /is not a (UI )?graph/i.test(r.error ?? '')).length
  const failedN = j.failed - notGraph
  ev(t, `finished: ${j.ok} ok, ${failedN} failed of ${j.results.length}${notGraph ? ` (${notGraph} file${notGraph === 1 ? '' : 's'} that ${notGraph === 1 ? 'is' : 'are'} not a graph left out)` : ''}`)
  const hours = (deps.now().getTime() - new Date(t.started_at!).getTime()) / 3_600_000
  imp.spent_usd = Math.round((imp.spent_usd + (t.price ?? imp.price_per_hour ?? 0) * hours) * 100) / 100
  t.detail = `${j.ok} ok, ${failedN} failed of ${j.results.length}`
  t.oom = j.results.some((r) => r.state === 'failed' && r.oom) || undefined
  if (j.state !== 'cancelled' && t.oom && await escalateTask(t, imp, j)) return true   // out of memory: on to a bigger card, no person needed
  const firstErr = j.results.find((r) => r.error && !/is not a (UI )?graph/i.test(r.error))
  finish(t, imp, j.state === 'cancelled' ? 'cancelled' : failedN > 0 ? 'failed' : 'done', failedN > 0 ? `${firstErr?.path}: ${firstErr?.error}` : undefined)
  if (t.state !== 'cancelled') raiseGenerated(t, imp, j)
  if (t.state === 'done' && j.state === 'done' && j.results.every((r) => r.state === 'done' || (r.state === 'failed' && /is not a (UI )?graph/i.test(r.error ?? '')))) clearDepth(t, imp, j)
  if (t.state === 'done' && imp.generate_outputs) await startOutputs(t, imp)   // the completion hook: Generate Outputs (then Publish) on this pod
  return true
}

// ----- the copy before a run, and Generated after it (docs/ADR-095) -----
interface Copying { ac: AbortController; stage: string; end?: { state: 'done' | 'failed' | 'cancelled'; error?: string; detail?: string } }
/** The copies this process is running, by task. */
const copying = new Map<string, Copying>()
function startSync(t: Task, imp: ImportRec): void {
  const before = imp.sync_before!, c: Copying = { ac: new AbortController(), stage: 'comparing with the volume' }
  copying.set(t.id, c)
  let sent = 0, total = 0, problem = ''
  const left: string[] = []
  const req: syncrun.SyncRequest = {
    pod_id: `${syncrun.VOLUME_ONLY}${before.volume_id}`, direction: 'push', existing: 'keep', delete_excluded: false, strict: true, ...(imp.folders ? { folders: imp.folders } : {}),
    ...(before.plates_approved_by ? { plates: true, approved_by: before.plates_approved_by } : {}),
  }
  const seen = (e: syncrun.SyncEvent) => {
    if (e.kind === 'totals') total = e.total_files ?? total
    else if (e.kind === 'file') sent++
    else if (e.kind === 'step') c.stage = `copying ${e.key}`
    else if (e.kind === 'problem' || e.kind === 'error') problem = e.text ?? problem
    else if (e.kind === 'warning' && e.text) left.push(e.text)
    else if (e.kind === 'line' && e.text && /left as they are/.test(e.text)) left.push(e.text)
    if (e.kind === 'file') c.stage = `copying${e.key ? ` ${e.key}` : ''}: ${sent}${total ? ` of ${total}` : ''} file(s)`
  }
  void Promise.resolve().then(() => deps.syncBefore(req, seen, c.ac.signal)).then((r) => {
    if (r.cancelled) c.end = { state: 'cancelled' }
    else if (r.failed || r.code) c.end = { state: 'failed', error: publish.redact(r.message ?? (problem || `${r.failed} of ${r.steps} folders failed`)) }
    else c.end = { state: 'done', detail: [`${sent} file(s) copied to the volume`, ...left.slice(0, 3)].join('; ') }
  }, (e) => { c.end = c.ac.signal.aborted ? { state: 'cancelled' } : { state: 'failed', error: publish.redact(String((e as Error)?.message ?? e)) } })
}
function followSync(t: Task, imp: ImportRec): boolean {
  const c = copying.get(t.id)
  if (!c) { finish(t, imp, 'failed', 'The copy is gone (the app restarted?).'); return true }
  if (!c.end) { if (t.stage === c.stage) return false; t.stage = c.stage; return true }
  copying.delete(t.id)
  if (c.end.detail) { t.detail = publish.redact(c.end.detail); ev(t, t.detail) }
  finish(t, imp, c.end.state, c.end.error)
  return true
}
/** Once per run: what the graphs that finished wrote goes to whatever listens to Generated. It never holds or fails the run. */
function raiseGenerated(t: Task, imp: ImportRec, j: runflows.RunJob): void {
  const graphs = j.results.filter((r) => r.state === 'done').map((r) => r.path), volume = volumeOfImport(imp)
  if (t.generated || !t.shot || !t.output_since || !graphs.length || !volume) return
  t.generated = deps.now().toISOString()
  const to = pullToOf(imp)
  // a storage the push sends this run to is the push's: the push runs only for a run that ended well
  const pushed = t.state === 'done' ? imp.push_to ?? [] : []
  const r: rungenerated.Ran = { volume_id: volume, shot: t.shot, round: imp.round, graphs, since: Date.parse(t.output_since), what: `${imp.round} ${t.shot}`, task_id: t.id, ...(imp.sync_to_pc === false ? { to_pc: false } : {}), ...(pushed.length ? { pushed_to: pushed } : {}), ...(to ?? {}) }
  const key = `generated:${t.id}`
  pushing.set(key, Promise.resolve().then(() => deps.generated(r)).catch(() => undefined).finally(() => pushing.delete(key)))
}

/** docs/ADR-098: after a run that succeeded. In the background: it never holds or fails the run. */
function clearDepth(t: Task, imp: ImportRec, j: runflows.RunJob): void {
  const graphs = j.results.filter((r) => r.state === 'done').map((r) => r.path), volume = volumeOfImport(imp)
  if (!t.shot || !graphs.length || !volume) return
  const r: depthcleanup.Ran = { volume_id: volume, shot: t.shot, graphs, what: `${imp.round} ${t.shot}`, task_id: t.id, job_id: j.id, ...(t.pod_id ? { pod_id: t.pod_id } : {}) }
  const key = `depth:${t.id}`
  pushing.set(key, Promise.resolve().then(() => deps.clearDepth(r)).catch(() => undefined).finally(() => pushing.delete(key)))
}

// ----- where a run's outputs go (docs/ADR-094) -----
/** The folders on this PC this import chose for itself (docs/ADR-095): its ComfyUI-Shared and its Output Folder; undefined when it chose neither. */
function pullToOf(imp: ImportRec): { shared?: string; output?: string } | undefined {
  const shared = imp.folders?.local?.['comfy-shared'], output = imp.folders?.output
  return shared || output ? { ...(shared ? { shared } : {}), ...(output ? { output } : {}) } : undefined
}
const volumeOfImport = (imp: ImportRec): string => (imp.volume_id || mounts.load().network_volume_id || '').trim()
/** Before the graphs are sent: when this run began and what it was asked to make; with Sync To This PC off, its outputs go on the list the automatic copies leave out. Never fails a run. */
async function noteOutputs(t: Task, imp: ImportRec): Promise<void> {
  if (!t.shot || !t.graphs?.length) return
  t.output_since ??= deps.now().toISOString()
  t.output_graphs = [...new Set([...(t.output_graphs ?? []), ...t.graphs])]
  delete t.push; delete t.videos; delete t.generated
  const volume = volumeOfImport(imp)
  if (!volume || imp.sync_to_pc === undefined) return
  try {
    if (imp.sync_to_pc) return autosyncstore.allowPc(volume, t.shot, deps.now().getTime())
    const entry = { task_id: t.id, volume_id: volume, shot: t.shot, since: Date.parse(t.output_since) }
    autosyncstore.keepOffPc(entry, deps.now().getTime()); t.kept_off = true
    const roots = await deps.outputRoots(volume, t.output_graphs).catch(() => [] as string[])
    if (roots.length) autosyncstore.keepOffPc({ ...entry, roots }, deps.now().getTime())
    ev(t, 'Sync To This PC is off: the app copies none of this run to this PC')
  } catch (e) { ev(t, `could not note that this run stays off this PC: ${(e as Error).message}`) }
}
const storageNames = (ids: string[]): string => ids.map((id) => deps.pushTargets().find((x) => x.id === id)?.name ?? id).join(', ')
/** Upload what this run made to the import's storages: its own Upload job (Queue, progress, Cancel, History); the task stays as it ended. */
function startPush(t: Task, imp: ImportRec): void {
  const before = t.push?.missing
  t.push = { state: 'uploading', storages: [...(imp.push_to ?? [])], started_at: deps.now().toISOString() }
  pushing.set(t.id, runPush(t, imp, t.push, before).finally(() => pushing.delete(t.id)))
}
async function runPush(t: Task, imp: ImportRec, push: PushStep, before?: storage.PodFile[]): Promise<void> {
  const where = storageNames(push.storages)
  const end = (state: PushStep['state'], note: string) => {
    Object.assign(push, { state, note, finished_at: deps.now().toISOString() }); ev(t, `Push To Storage: ${note}`)
    try { history.record({ kind: 'job', job: 'queue', state: state === 'failed' ? 'failed' : 'done', started_at: push.started_at, what: `${imp.round} push${t.shot ? ` ${t.shot}` : ''} to ${where}`, ...(state === 'failed' ? { error: note } : {}), detail: `import ${imp.id}; approved by ${imp.approved_by}; ${note}` }) } catch { /* the History never fails a push */ }
  }
  try {
    await Promise.resolve()   // the tick saves "uploading" first
    const volume = volumeOfImport(imp)
    if (!volume) return end('failed', 'No network volume: the outputs cannot be found.')
    let files = before, problems: string[] = []
    if (!files?.length) ({ files, problems } = await deps.runOutputs(volume, { shot: t.shot!, round: imp.round, graphs: t.output_graphs ?? [], since: Date.parse(t.output_since!), videos: t.videos }))
    if (!files.length) return problems.length ? end('failed', `The outputs could not be listed: ${problems[0]}`) : end('skipped', 'No new output files were found for this run: nothing was pushed.')
    if (t.kept_off) autosyncstore.keepOffPc({ task_id: t.id, volume_id: volume, shot: t.shot!, since: Date.parse(t.output_since!), folders: [...new Set(files.map((f) => `output/${f.key.slice(0, Math.max(0, f.key.lastIndexOf('/')))}`.replace(/\/$/, '')).filter((d) => d.split('/').length > 2))] }, deps.now().getTime())
    push.files = files.length; push.bytes = files.reduce((a, f) => a + f.bytes, 0)
    let r = await deps.sendOutputs(volume, push.storages, files, pullToOf(imp))
    if (r.missing.length) r = await deps.sendOutputs(volume, push.storages, r.missing, pullToOf(imp))   // once more: a pod that stopped mid-way is replaced by another, or by a read from the volume
    if (r.missing.length || problems.length) {
      push.missing = r.missing.length && r.missing.length <= 5000 && !problems.length ? r.missing : undefined
      const why = r.warnings[0] ?? problems[0] ?? 'the upload was cancelled, or the storage is switched off or not complete'
      return end('failed', `${r.missing.length ? `${r.missing.length} of ${files.length} file(s) did not reach ${where}` : `Some folders could not be listed, ${files.length} file(s) found were pushed to ${where}`}: ${publish.redact(why)}. The run and its files on the volume are untouched; Retry Push tries again.`)
    }
    end('done', `${files.length} file(s) pushed to ${where}`)
  } catch (e) { end('failed', `${publish.redact(String((e as Error)?.message ?? e))}. The run and its files on the volume are untouched; Retry Push tries again.`) }
  finally { try { save() } catch { /* the queue changed hands: the new owner marks it for retry */ } }
}
/** Send a failed push again (what did not arrive, else everything the run made). The run itself is not touched. */
export function retryPush(id: string): Task {
  const t = state().tasks.find((x) => x.id === id); if (!t) throw new CoreError(404, `No such task: ${id}`)
  const imp = state().imports.find((i) => i.id === t.import_id)!
  if (t.state !== 'done' || t.push?.state !== 'failed' || pushing.has(id)) throw new CoreError(409, `Task ${id} has no failed push to retry.`)
  if (!t.push.storages.length) throw new CoreError(409, 'This import pushes nowhere.')
  if (t.kept_off === undefined && imp.sync_to_pc === false && t.shot && volumeOfImport(imp)) { autosyncstore.keepOffPc({ task_id: t.id, volume_id: volumeOfImport(imp), shot: t.shot, since: Date.parse(t.output_since!) }, deps.now().getTime()); t.kept_off = true }
  startPush(t, imp); save(); start(); return t
}

// ----- out of memory: the next card up, on its own (Lucas, 2026-11-21) -----
/**
 * A run ended with a graph the pod could not hold (runflows marked it `oom`: the container was killed for memory, or the error says so). The same card would fail again, so the task goes back to waiting with the
 * next bigger cards (cards.escalate: 32 -> 48 -> 80 -> 96 GB, never B200, B300 or the H200s), for the graphs that did not finish. The small pod is STOPPED, never deleted (its logs and its disk stay).
 * At most MAX_ESCALATIONS times; then the task fails with the error as before. Returns true when the task was put back. Never throws.
 */
async function escalateTask(t: Task, imp: ImportRec, j: runflows.RunJob): Promise<boolean> {
  try {
    const n = t.escalations ?? 0
    const cur = t.card ?? t.gpu ?? null
    if (n >= cards.MAX_ESCALATIONS) { ev(t, `out of memory on ${cards.nameOf(cur)} after ${n} bigger card${n === 1 ? '' : 's'}: giving up (the limit is ${cards.MAX_ESCALATIONS})`); return false }
    const tried = [...(t.tried_cards ?? []), ...(cur ? [cur] : [])]
    if (imp.on_oom === 'ask') { ev(t, 'out of memory: not retried by itself, as this import asks. Use Retry With More GPUs on this task.'); return false }
    const have = t.gpu_count ?? 1, curKey = cur ? cards.keyOf(cur) : null
    let chosen: cards.RamStep | null = null
    if (imp.on_oom && curKey) {   // ADR-087: the import said how far to go: more GPUs of the same card, never another card by surprise
      const most = imp.max_gpus ?? 4, more = imp.on_oom === 'max' ? most : cards.GPU_COUNTS.find((c) => c > have && c <= most)
      if (!more || more <= have) { ev(t, `out of memory on ${have}x ${cards.nameOf(cur)}: that is the most GPUs this import allows (${most}x)`); return false }
      chosen = { kind: 'gpus', card: curKey, gpuCount: more, why: `${more} GPUs of the same card (RAM comes with the GPU count)` }
    }
    // ADR-056 2.4: out of memory is a RAM problem, and RAM comes with the GPU count: first more GPUs of the same card (1 -> 2 -> 4; the runs already chunk smaller by themselves),
    // then a card with more RAM per GPU. The VRAM ladder below is only for a card whose RAM is not known.
    const ramStep = chosen ?? (cur && cards.RAM_GIB_PER_GPU[curKey ?? ''] ? cards.escalateRam({ card: cur, gpuCount: have, chunk: 1 }) : null)
    if (ramStep) {
      const left = j.results.filter((r) => r.state !== 'done').map((r) => r.path)
      if (t.pod_id) { try { await deps.stopPod(t.pod_id); ev(t, `stopped ${t.pod_name ?? t.pod_id} (kept, not deleted: its logs and disk stay)`) } catch (e) { ev(t, `could not stop ${t.pod_name ?? t.pod_id}: ${(e as Error).message}`) } }
      let price: number | null | undefined
      try { price = await deps.cardPrice(ramStep.card!) } catch { price = undefined }
      const text = `out of memory on ${t.gpu_count && t.gpu_count > 1 ? `${t.gpu_count}x ` : ''}${cards.nameOf(cur)}: ${ramStep.why}; ${left.length} graph${left.length === 1 ? '' : 's'} to run again [escalation ${n + 1} of ${cards.MAX_ESCALATIONS}]`
      ev(t, text)
      try { history.record({ kind: 'change', area: 'queue', action: 'out of memory: retried with more RAM', what: `${imp.round}${t.shot ? ` ${t.shot}` : ''}`, detail: text } as never) } catch { /* the History never blocks the queue */ }
      Object.assign(t, { state: 'waiting', gpus: [ramStep.card!], gpu: ramStep.card, gpu_count: ramStep.gpuCount, card: undefined, price: price == null ? t.price : Math.round(price * (ramStep.gpuCount ?? 1) * 100) / 100, escalations: n + 1, tried_cards: tried, graphs: left, pod_id: null, pod_name: null, job_id: undefined, phase: undefined, error: undefined, detail: undefined, finished_at: undefined, stage: undefined, retry_at: undefined, attempts: undefined })
      imp.state = 'active'
      return true
    }
    const next = cards.escalate(cur, tried)
    if (!next.length) { ev(t, `out of memory on ${cards.nameOf(cur)}: no bigger card is allowed (B200, B300 and the H200s are excluded)`); return false }
    const oomRes = j.results.find((r) => r.state === 'failed' && r.oom)
    const left = j.results.filter((r) => r.state !== 'done').map((r) => r.path)
    const from = `${cards.nameOf(cur)}${t.pod_name ? ` on ${t.pod_name}` : ''}`
    if (t.pod_id) { try { await deps.stopPod(t.pod_id); ev(t, `stopped ${t.pod_name ?? t.pod_id} (kept, not deleted: its logs and disk stay)`) } catch (e) { ev(t, `could not stop ${t.pod_name ?? t.pod_id}: ${(e as Error).message}`) } }
    let price: number | null | undefined
    try { price = await deps.cardPrice(next[0]) } catch { price = undefined }
    const text = `out of memory on ${cards.nameOf(cur)}: retried on ${cards.nameOf(next[0])}${next.length > 1 ? ` (or ${next.slice(1, 4).map(cards.nameOf).join(', ')}${next.length > 4 ? ', ...' : ''} if it is not free)` : ''}; ${left.length} graph${left.length === 1 ? '' : 's'} to run again [escalation ${n + 1} of ${cards.MAX_ESCALATIONS}]`
    ev(t, text)
    try { history.record({ kind: 'change', area: 'queue', action: 'out of memory: retried on a bigger card', what: `${imp.round}${t.shot ? ` ${t.shot}` : ''}`, detail: `${from}: ${oomRes?.recovery ?? oomRes?.error ?? 'out of memory'} -> ${cards.nameOf(next[0])}` } as never) } catch { /* the History never blocks the queue */ }
    Object.assign(t, { state: 'waiting', gpus: next, gpu: next[0], card: undefined, price: price == null ? t.price : Math.round(price * (t.gpu_count ?? 1) * 100) / 100, escalations: n + 1, tried_cards: tried, graphs: left, pod_id: null, pod_name: null, job_id: undefined, phase: undefined, error: undefined, detail: undefined, finished_at: undefined, stage: undefined, retry_at: undefined, attempts: undefined })
    imp.state = 'active'
    return true
  } catch (e) { ev(t, `out of memory, but the retry on a bigger card could not be set up: ${(e as Error).message}`); return false }
}

// ----- Generate Outputs and Publish (Import Round options): after a pod's workflows finish -----
/** Slack of the clock for frames written just before the task's own start time stamp (S3 and this PC disagree by seconds). */
const SINCE_SLACK_MS = 120_000
const stripOutput = (rel: string) => rel.replace(/^output\//, '')
/** Say it on the import's card and in the History (area queue), with the pod and the reason. Never throws. */
function outputNote(t: Task, imp: ImportRec, text: string, failed = false) {
  const line = `${t.pod_name ?? t.pod_id ?? 'pod'}${t.shot ? ` (${t.shot})` : ''}: ${text}`
  imp.output_notes = [...(imp.output_notes ?? []), line].slice(-20)
  if (t.post) t.post.note = text
  ev(t, text)
  try { history.record({ kind: 'job', job: 'queue', state: failed ? 'failed' : 'done', what: `${imp.round} outputs${t.shot ? ` ${t.shot}` : ''}`, pod_id: t.pod_id ?? undefined, pod_name: t.pod_name ?? undefined, ...(failed ? { error: text } : {}), detail: `import ${imp.id}; approved by ${imp.approved_by}; ${text}` }) } catch { /* the History never fails an import */ }
}
const lockedShot = (shot: string) => volumeround.LOCKED_SHOTS.has(shot) || volumeround.isLockedPath(shot)
/** The hook: one render job on the pod this run finished on, for the new complete DPX sequences of its shot. A step that cannot run says so on the card; nothing here fails the import. */
async function startOutputs(t: Task, imp: ImportRec): Promise<void> {
  if (!t.pod_id || !t.shot) return
  const post: PostStep = t.post = { state: 'rendering', started_at: deps.now().toISOString() }
  try {
    if (lockedShot(t.shot)) { post.state = 'skipped'; return outputNote(t, imp, `${t.shot} is locked: nothing is generated or published for it (Binc's rules)`) }
    const since = new Date(t.started_at ?? deps.now().toISOString()).getTime() - SINCE_SLACK_MS
    post.note = 'looking for the new frames on the volume'; ev(t, `Generate Outputs: ${post.note}`); save()   // visible in the Queue while it searches
    history.record({ kind: 'change', area: 'queue', action: 'import looks for frames to generate', what: `${imp.round} ${t.shot}`, detail: `import ${imp.id}; pod ${t.pod_name ?? t.pod_id}`, approved_by: imp.approved_by } as never)
    const found = await deps.newSequences(t.shot, since, imp.round, imp.sbs)
    post.note = undefined
    const seqs = found.sequences
    if (!seqs.length) { post.state = 'skipped'; return outputNote(t, imp, `no new finished DPX or PNG sequences to generate${found.skipped.length ? ` (${found.skipped.map((x) => `${x.stem}: ${x.reason}`).slice(0, 3).join('; ')})` : ''}`) }
    // kind, codecs and colour come from the Default Configuration (renders.effectiveSettings), Convert To Rec.709 from this import (its `convert_rec709`, else the configuration's); the render stays on this pod, nothing is pulled
    const r = await deps.startRender({ ...(imp.push_to?.length ? { skip_storages: imp.push_to } : {}), ...(pullToOf(imp) ? { pull_to: pullToOf(imp)! } : {}), sequences: seqs, where: 'pod', pod_id: t.pod_id, pull: false, approved_by: imp.approved_by, skip_existing: true, ...(imp.convert_rec709 !== undefined ? { rec709: imp.convert_rec709 } : {}), ...((imp.colour_ins?.[t.shot] ?? imp.colour_in) ? { colour_in: (imp.colour_ins?.[t.shot] ?? imp.colour_in) as renders.StartRequest['colour_in'] } : {}), ...(imp.codecs ? { codecs: imp.codecs } : {}) })
    post.render_job_id = r.job_id
    ev(t, `Generate Outputs started on ${t.pod_name ?? t.pod_id}: ${seqs.length} sequence(s), render ${r.job_id}, named yes: ${imp.approved_by}`)
    history.record({ kind: 'change', area: 'queue', action: 'import generates outputs', what: `${imp.round} ${t.shot}`, detail: `${seqs.length} sequence(s) on ${t.pod_name ?? t.pod_id}; render ${r.job_id}`, approved_by: imp.approved_by } as never)
    t.stage = undefined
  } catch (e) {
    post.state = post.state === 'skipped' ? 'skipped' : 'failed'
    if (post.state !== 'skipped') { const m = String((e as Error)?.message ?? e); outputNote(t, imp, /ffmpeg/i.test(m) ? `cannot generate: ${m}` : /^Everything in this scope is already rendered/.test(m) ? 'nothing to generate: the review videos are already there' : `generate failed: ${m}`, !/already rendered/.test(m)); if (/already rendered/.test(m)) post.state = 'skipped' }
  }
}
/** Follow a pod's render (then its publish) until both are over. */
async function followPost(t: Task, imp: ImportRec): Promise<boolean> {
  const post = t.post; if (!post) return false
  let phase: 'generate' | 'publish' = post.state === 'publishing' ? 'publish' : 'generate'
  try {
    if (post.state === 'rendering') {
      const job = post.render_job_id ? deps.renderJob(post.render_job_id) : undefined
      if (!job) { post.state = 'failed'; outputNote(t, imp, 'generate failed: the render job is gone (the app restarted?)', true); return true }
      if (['queued', 'rendering', 'pulling'].includes(job.state)) return false
      if (job.state === 'cancelled') { post.state = 'failed'; outputNote(t, imp, 'generate failed: the render was cancelled', true); return true }
      if (job.state === 'failed') { post.state = 'failed'; outputNote(t, imp, `generate failed: ${job.error || job.summary || 'the render failed'}`, true); return true }
      const made = job.sequences.filter((x) => ['rendered', 'pulled', 'done'].includes(x.state))
      const bad = job.sequences.filter((x) => x.state === 'failed' || x.state === 'incomplete')
      t.videos = made.filter((x) => x.out).map((x) => (job.kind === 'review' ? x.out.replace(/\/[^/]*$/, '') : x.out))   // docs/ADR-094: pushed with the frames
      if (t.kept_off && t.shot && t.videos.length) autosyncstore.keepOffPc({ task_id: t.id, volume_id: volumeOfImport(imp), shot: t.shot, folders: t.videos }, deps.now().getTime())
      if (bad.length) outputNote(t, imp, `generate: ${bad.length} sequence(s) not rendered: ${bad.map((x) => `${x.name}: ${x.error || x.state}`).slice(0, 3).join('; ')}`, true)
      if (!made.length) { post.state = 'skipped'; if (!bad.length) outputNote(t, imp, `nothing new was generated${job.sequences.some((x) => x.reason) ? ` (${job.sequences.map((x) => x.reason).filter(Boolean).slice(0, 2).join('; ')})` : ''}`); return true }
      if (!imp.publish) { post.state = 'done'; outputNote(t, imp, `generated ${made.length} output(s) on the pod`); return true }
      // Publish: the finished review files (their version folder, or the proxy file), and the DPX frames when Auto-publish sends them too, from the volume, under the same name
      if (lockedShot(t.shot ?? '') || made.some((x) => x.shot && lockedShot(x.shot))) { post.state = 'skipped'; outputNote(t, imp, 'publish refused: a locked shot is never published (Binc\'s rules)'); return true }
      const ap = deps.publishRound(), items: unknown[] = [], clipNames: Record<string, string> = {}
      for (const x of made) {
        items.push({ where: 'volume', path: job.kind === 'review' ? stripOutput(x.out.replace(/\/[^/]*$/, '')) : stripOutput(x.out) })
        if (ap.include_dpx) { items.push({ where: 'volume', path: x.dir, stem: x.name }); if (x.clip_name && x.clip_name !== x.name) clipNames[x.name] = x.clip_name }
      }
      phase = 'publish'
      const targets: publish.Target[] = [...(imp.publish.s3 ? ['s3' as const] : []), ...(imp.publish.slack && imp.publish.s3 ? ['slack' as const] : [])]
      const r = await deps.publishRun({ items: items as never, round: ap.round, clip_names: clipNames, targets, approved_by: imp.approved_by, trigger: 'import', note: `import ${imp.id}: ${imp.round} ${t.shot ?? ''}; generated and published under the name of ${imp.approved_by}; targets ${targets.join(' + ')}` } as publish.RunRequest)
      post.state = 'publishing'; post.publish_job_ids = [r.job_id]
      ev(t, `Publish started: ${made.length} output(s) to ${targets.join(' + ')} in ${ap.round}, named yes: ${imp.approved_by}`)
      history.record({ kind: 'change', area: 'queue', action: 'import publishes outputs', what: `${imp.round} ${t.shot ?? ''}`, detail: `${made.length} output(s) to ${targets.join(' + ')}, round ${ap.round}; publish ${r.job_id}`, approved_by: imp.approved_by } as never)
      return true
    }
    if (post.state === 'publishing') {
      const js = (post.publish_job_ids ?? []).map((id) => deps.publishJob(id))
      if (js.some((j) => j && (j.state === 'queued' || j.state === 'uploading'))) return false
      const badJ = js.find((j) => !j || j.state === 'failed' || j.state === 'cancelled')
      if (badJ !== undefined || js.some((j) => !j)) { post.state = 'failed'; outputNote(t, imp, `publish failed: ${badJ?.error || badJ?.summary || 'the publish job is gone'}`, true); return true }
      post.state = 'done'; outputNote(t, imp, 'generated and published'); return true
    }
  } catch (e) {
    post.state = 'failed'; outputNote(t, imp, `${phase} failed: ${String((e as Error)?.message ?? e)}`, true); return true
  }
  return false
}
const postLive = (t: Task) => t.post?.state === 'rendering' || t.post?.state === 'publishing'

/** `queue-<round>-`, short enough that the number always fits in RunPod's 60 characters. */
const podPrefix = (round: string) => `${`queue-${round}`.slice(0, 55)}-`
/** One more than the highest number any pod or task of this round has: counting tasks that hold a pod gave two running pods one name. */
export const nextPodName = (round: string, taken: string[]) => {
  const prefix = podPrefix(round)
  return `${prefix}${1 + taken.reduce((n, name) => (name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)) ? Math.max(n, Number(name.slice(prefix.length))) : n), 0)}`
}

async function begin(t: Task, imp: ImportRec, tasks: Task[]): Promise<boolean> {
  if (t.kind === 'sync') {
    if (!imp.sync_before?.volume_id) { finish(t, imp, 'failed', 'No network volume to copy to: set the default volume, then Retry.'); return true }
    t.state = 'running'; t.started_at = deps.now().toISOString(); t.phase = 'job'; ev(t, `copying the ticked folders from this PC to the volume ${imp.sync_before.volume_id} (nothing there is overwritten or deleted)`)
    startSync(t, imp)
    return true
  }
  if (t.kind === 'pull') {
    try { t.job_id = (await deps.pull(t.round, imp.shots)).id; t.state = 'running'; t.started_at = deps.now().toISOString(); t.phase = 'job'; ev(t, `pull of ${t.round} started (a short-lived pod of the cheapest free card, or a pod of yours)`) } catch (e) { finish(t, imp, 'failed', (e as Error).message) }
    return true
  }
  if (t.retry_at && new Date(t.retry_at).getTime() > deps.now().getTime()) return false   // waiting for a card to be free again
  // a run task needs a pod: within the import's pod limit and dollar cap
  const running = tasks.filter((x) => x.kind === 'run' && x.state === 'running').length
  if (imp.max_pods != null && running >= imp.max_pods) {   // wait for a pod to free up: not an error. A run that had been trying for a card says why it stopped asking
    if (!t.retry_at && !t.stage) return false
    const stage = `waiting: this import's pod limit (${running} of ${imp.max_pods} running)`
    if (t.stage === stage && !t.retry_at) return false
    t.stage = stage; t.retry_at = undefined; t.attempts = undefined; return true
  }
  const rate = Math.max(imp.price_per_hour ?? 0, t.price ?? 0) || null   // a dearer card counts at its own price
  if (imp.cap_enabled && imp.cost_cap_usd != null && rate != null && imp.spent_usd + rate * RUN_ESTIMATE_H > imp.cost_cap_usd) {
    if (t.state !== 'held') { t.state = 'held'; t.held_reason = `cap: spent about $${imp.spent_usd} of $${imp.cost_cap_usd}`; return true }
    return false
  }
  const need = t.gpu_count ?? 1
  const room = await gpuRoom()
  if (room && room.free < need) {   // the account's GPU limit: wait for a pod to stop (not an error), as for a card that is not free
    t.attempts = (t.attempts ?? 0) + 1; t.retry_at = new Date(deps.now().getTime() + CARD_RETRY_MS).toISOString()
    t.stage = `waiting for GPU capacity: ${room.used} of ${room.limit} GPUs in use on the account, this run needs ${need} (try ${t.attempts}, next at ${t.retry_at.slice(11, 19)} UTC)`
    if (t.attempts === 1) ev(t, `${room.used} of ${room.limit} GPUs are in use on the account (the plan's limit): waiting for a pod to stop, asking again every minute.`)
    return t.attempts <= MAX_CARD_WAITS ? true : (finish(t, imp, 'failed', t.stage), true)
  }
  // ADR-091: before a pod is rented, what the run would write over or fail on. Writing over existing files needs a person's yes.
  const volume = imp.volume_id || mounts.load().network_volume_id
  if (volume && t.shot && t.graphs?.length && deps.now().getTime() - (checkedOk.get(t.id) ?? 0) > 5 * 60_000) {
    const found = await deps.preflight(volume, t.shot, t.graphs).catch((e) => [{ folder: `unchecked:${t.shot}`, approvable: true, message: `The app could not check what this run would write over: ${(e as Error).message.slice(0, 200)}` }])
    const stop = found.filter((f) => !f.approvable)
    if (stop.length) return (finish(t, imp, 'failed', `Not started, no pod rented: ${stop.map((b) => b.message).join(' ')}`), true)
    const yes = new Set([...(t.ask_again ? [] : imp.overwrite_ok ?? []), ...(t.overwrite_ok ?? [])]), ask = t.preflight_ok ? [] : found.filter((f) => !yes.has(f.folder))
    if (ask.length) {
      t.state = 'held'; t.needs_approval = ask.map((f) => f.folder); t.held_reason = `Needs your approval before it runs. ${ask.map((f) => f.message).join(' ')}`
      ev(t, t.held_reason); return true
    }
    checkedOk.set(t.id, deps.now().getTime())
  }
  try {
    const busy = new Set(q().tasks.filter((x) => x.state === 'running' && x.pod_id).map((x) => x.pod_id))
    const onVolume = await deps.volumePods()
    // folders at other places on the pod (docs/ADR-095): only a pod this import made has them
    const mine_ = new Set(tasks.map((x) => x.own_pod).filter(Boolean)), moved = Object.keys(imp.folders?.container ?? {}).length > 0
    const pool = onVolume.filter((p) => !busy.has(p.id) && (p.gpu_count ?? 1) >= need && (!moved || mine_.has(p.id)))   // a run that asks several GPUs never takes a smaller pod
    let pick = (t.gpus?.length || t.gpu) ? undefined : pool.find((p) => p.state === 'running') ?? pool.find((p) => p.state === 'starting') ?? pool.find((p) => p.state === 'off')
    if (!pick && (t.gpus?.length || t.gpu) && !t.reuse_pod) {   // an idle RUNNING pod this round made, with one of the chosen cards and enough GPUs, is billing already: use it before asking for another
      const mine = pool.filter((p) => p.state === 'running' && p.gpu && p.name.startsWith(podPrefix(imp.round)))
      for (const want of t.gpus?.length ? t.gpus : [t.gpu!]) { pick = mine.find((p) => cards.nameOf(p.gpu) === cards.nameOf(want)); if (pick) break }
    }
    if (!pick && t.reuse_pod) {   // a retry: the pod this task had, when nobody else holds it and it is the card the task wants
      const old = pool.find((p) => p.id === t.reuse_pod), want = t.gpus?.[0] ?? t.gpu, same = !!old && (!want || !old.gpu || cards.gbOf(old.gpu) === cards.gbOf(want) && cards.nameOf(old.gpu).startsWith(cards.nameOf(want).split(' (')[0]))
      t.reuse_pod = undefined
      if (old && same) {
        if (old.state === 'off') { try { await deps.resumePod(old.id); imp.started_pods.push(old.id); t.own_pod = old.id; ev(t, `restarted ${old.name} for the retry (the same pod, not a second one)`); pick = { ...old, state: 'running' } } catch (e) { ev(t, `could not restart ${old.name} (${(e as Error).message.slice(0, 120)}): a new pod instead`) } }
        else pick = old
      }
    }
    let podId: string, podName: string
    if (pick) {
      podId = pick.id; podName = pick.name; if (pick.gpu) t.card = pick.gpu   // the card the reused pod really has
      if (pick.state === 'off') { await deps.resumePod(pick.id); imp.started_pods.push(pick.id); t.own_pod = pick.id; ev(t, `restarted your stopped pod ${pick.name}${pick.gpu ? ` (${pick.gpu})` : ''}`) } else ev(t, `reusing the pod ${pick.name} (${pick.gpu ? `${pick.gpu}, ` : ''}${pick.state})`)
    } else {
      // Cards in the person's order, always from the FIRST (so every pod gets the first choice while RunPod has one free; later pods start again from the first). Only a definite no-card goes on to the next card: any other error stops here, so at most ONE pod is made per attempt.
      const order = t.gpus?.length ? t.gpus : [t.gpu]   // [undefined]: the pool's default card
      let c: { id: string; name: string } | undefined, got: string | undefined, noCard: unknown
      const asked = `${imp.round}|${order.join(',')}|${need}`, none = noCardSeen.get(asked)
      if (none && deps.now().getTime() - none.at < NO_CARD_MEMORY_MS) throw none.error   // the whole list had nothing a moment ago: this run waits without asking again
      for (const g of order) {
        try { c = await deps.createPod(nextPodName(imp.round, [...onVolume.map((p) => p.name), ...q().tasks.map((x) => x.pod_name ?? '')]), imp.round, g, t.gpu_count, imp.sync_to_pc, imp.folders); got = g || poolGpu(); break } catch (e) {
          if ((e as { code?: string })?.code === 'no_card' && order.length === 1) noCardSeen.set(asked, { at: deps.now().getTime(), error: e })
          if ((e as { code?: string })?.code !== 'no_card' || order.length === 1) throw e
          noCard = e; ev(t, `no ${g} free: trying the next card`)
        }
      }
      if (!c) { noCardSeen.set(asked, { at: deps.now().getTime(), error: noCard }); throw noCard }
      justStarted.set(c.id, { at: deps.now().getTime(), gpus: need }); podId = c.id; podName = c.name; t.card = got; imp.started_pods.push(c.id); t.own_pod = c.id; ev(t, `created pod ${c.name} (${t.gpu_count && t.gpu_count > 1 ? `${t.gpu_count}x ` : ''}${got}) in round ${imp.round}`)
      if (imp.auto_sync) { try { if (deps.autoSync(c.id, imp.approved_by, imp.auto_sync)) ev(t, 'Auto sync on for this pod (pull' + (imp.auto_sync.push ? ' and push' : '') + `), named yes: ${imp.approved_by}`) } catch { /* never fails a run */ } }
    }
    if (t.shot) { try { deps.assignShot(podId, imp.round, t.shot); ev(t, `pod card: round ${imp.round}, shot ${t.shot}`) } catch { /* the card label is ours only: never fail a run over it */ } }
    t.pod_id = podId; t.pod_name = podName; t.phase = 'pod'; t.state = 'running'; t.preflight_ok = true; t.needs_approval = undefined; t.retry_at = undefined; t.attempts = undefined; t.stage = undefined; t.started_at = deps.now().toISOString(); delete t.held_reason
  } catch (e) {
    const msg = (e as Error).message
    if (/concurrent GPUs/i.test(msg)) learnGpuLimit(msg)
    if (/No card available|concurrent GPUs|limiting requests|Too Many Requests/i.test(msg) && (t.attempts ?? 0) < MAX_CARD_WAITS) {   // RunPod has none free right now: wait and ask again, as the datacenter table says "if we have to wait we have to wait"
      t.attempts = (t.attempts ?? 0) + 1; t.retry_at = new Date(deps.now().getTime() + CARD_RETRY_MS).toISOString()
      t.stage = /concurrent GPUs/i.test(msg) ? `waiting: the account's GPU limit is reached (${msg.slice(0, 90)}); next at ${t.retry_at.slice(11, 19)} UTC` : /limiting requests|Too Many Requests/i.test(msg) ? `waiting: RunPod is limiting requests; next at ${t.retry_at.slice(11, 19)} UTC` : `waiting for a free ${need > 1 ? `${need}x ` : ''}${t.gpus && t.gpus.length > 1 ? t.gpus.join(' or ') : t.gpu || poolGpu()}${t.gpu ? '' : ' (the pool default: no card was chosen for this shot)'} (try ${t.attempts} of ${MAX_CARD_WAITS}, next at ${t.retry_at.slice(11, 19)} UTC)`
      if (t.attempts === 1) ev(t, `no card free right now: ${msg.slice(0, 160)}. Waiting and asking again every minute.`)
      return true
    }
    finish(t, imp, 'failed', msg)
  }
  return true
}
const q = () => state()

// ----- actions -----
export function cancelTask(id: string): Task {
  const t = state().tasks.find((x) => x.id === id); if (!t) throw new CoreError(404, `No such task: ${id}`)
  const imp = state().imports.find((i) => i.id === t.import_id)!
  if (!live(t)) return t
  if (t.kind === 'sync') { copying.get(t.id)?.ac.abort(); copying.delete(t.id) }
  else if (t.state === 'running' && t.job_id) { if (t.kind === 'pull') deps.cancelPull(t.job_id); else deps.cancelRun(t.job_id) }
  finish(t, imp, 'cancelled'); save(); return t
}
export function cancelImport(id: string): ImportRec {
  const imp = state().imports.find((i) => i.id === id); if (!imp) throw new CoreError(404, `No such import: ${id}`)
  for (const t of state().tasks.filter((x) => x.import_id === id && live(x))) cancelTask(t.id)
  return imp
}
/** Purge finished imports and their tasks from the queue (the history keeps what they did). Only on a yes: `confirmed` must be true, so a caller has asked the user first.
 *  `import_id` purges that one import; `older_than_days` only those finished that long ago; `only` 'failed' the imports with a failed task, 'done' the ones with none (left out: both). An import with a task still waiting, running or held is never purged (with `only: 'failed'` its failed tasks go, the import stays). */
export function purge(o: { confirmed?: boolean; import_id?: string; older_than_days?: number; only?: 'done' | 'failed' } = {}): { removed_imports: number; removed_tasks: number } {
  if (o.confirmed !== true) throw new CoreError(400, 'Purging the queue needs the user\'s yes: ask them, then call again with confirmed: true.')
  const q = state(), cutoff = o.older_than_days != null ? Date.now() - o.older_than_days * 86_400_000 : null
  if (o.import_id && !q.imports.some((i) => i.id === o.import_id)) throw new CoreError(404, `No such import: ${o.import_id}`)
  if (o.only !== undefined && o.only !== 'done' && o.only !== 'failed') throw new CoreError(400, "only is 'done' or 'failed'")
  const done = (i: ImportRec) => {
    const ts = q.tasks.filter((t) => t.import_id === i.id)
    if (ts.some(live) || ts.some((t) => pushing.has(t.id))) return false
    const failed = ts.some((t) => t.state === 'failed')
    if ((o.only === 'failed' && !failed) || (o.only === 'done' && failed)) return false
    if (o.import_id && i.id !== o.import_id) return false
    if (cutoff != null) { const last = Math.max(0, ...ts.map((t) => Date.parse(t.finished_at || '') || 0), Date.parse(i.created_at || '') || 0); if (last > cutoff) return false }
    return true
  }
  const gone = new Set(q.imports.filter(done).map((i) => i.id))
  const before = q.tasks.length
  q.imports = q.imports.filter((i) => !gone.has(i.id)); q.tasks = q.tasks.filter((t) => !gone.has(t.import_id))
  // Purge Failed also clears the failed tasks of an import that is still going (it has a task waiting, running or held): the import stays, those tasks go, so a round can be queued again
  let failedTasks = 0
  if (o.only === 'failed' && cutoff == null) {
    const keep = q.tasks.filter((t) => !(t.state === 'failed' && (!o.import_id || t.import_id === o.import_id)))
    failedTasks = q.tasks.length - keep.length; q.tasks = keep
  }
  if (gone.size || failedTasks) save()
  return { removed_imports: gone.size, removed_tasks: before - q.tasks.length, ...(failedTasks ? { removed_failed_tasks: failedTasks } : {}) } as { removed_imports: number; removed_tasks: number }
}
/** Change an import's limits (raise the cap so held tasks can go on: Retry them after). null removes a limit. */
export function setImportLimits(id: string, o: { max_pods?: number | null; cost_cap_usd?: number | null }): ImportRec {
  const imp = state().imports.find((i) => i.id === id); if (!imp) throw new CoreError(404, `No such import: ${id}`)
  if (o.max_pods !== undefined) imp.max_pods = o.max_pods
  if (o.cost_cap_usd !== undefined) imp.cost_cap_usd = o.cost_cap_usd
  save(); return imp
}
/** Run a failed, held, interrupted or cancelled task again (and its import, if it had ended). */
/** ADR-091: a person's yes to writing over what a held run named. */
export function approveOverwrite(id: string, approvedBy: string): Task {
  const t = state().tasks.find((x) => x.id === id); if (!t) throw new CoreError(404, `No such task: ${id}`)
  const who = String(approvedBy ?? '').trim()
  if (!who) throw new CoreError(400, 'Writing over files needs a name: who approves it?')
  if (t.state !== 'held' || !t.needs_approval?.length) throw new CoreError(409, `Task ${id} is not waiting for an approval.`)
  t.overwrite_ok = [...new Set([...(t.overwrite_ok ?? []), ...t.needs_approval])]
  history.record({ kind: 'change', area: 'pod', action: 'approved writing over existing files', what: `${t.round} ${t.shot ?? ''}`.trim(), detail: `${who}: ${t.needs_approval.join(', ')}` })
  Object.assign(t, { state: 'waiting', needs_approval: undefined, held_reason: undefined })
  state().imports.find((i) => i.id === t.import_id)!.state = 'active'
  save(); start(); return t
}

/** A person's retry is checked again, and no earlier yes covers it (ADR-091). */
const askAgain = (t: Task) => { delete t.preflight_ok; delete t.needs_approval; delete t.overwrite_ok; t.ask_again = true; checkedOk.delete(t.id) }

export function retryTask(id: string): Task {
  const t = state().tasks.find((x) => x.id === id); if (!t) throw new CoreError(404, `No such task: ${id}`)
  if (live(t) && t.state !== 'held' && t.state !== 'interrupted') throw new CoreError(409, `Task ${id} is ${t.state}: nothing to retry.`)
  const before = t.kind === 'run' && t.pod_id ? t.pod_id : undefined   // the retry asks for this pod first (begin), so a retry does not leave a second pod billing next to the first
  askAgain(t)
  Object.assign(t, { skip_input_guard: t.state === 'held' && /input is not on the volume|could not write to the volume/.test(t.held_reason ?? '') ? true : undefined, state: 'waiting', error: undefined, detail: undefined, held_reason: undefined, job_id: undefined, phase: undefined, pod_id: null, pod_name: null, finished_at: undefined, reuse_pod: before, oom: undefined })
  delete t.held_by_sync
  // retrying the copy before the run releases the runs it held
  if (t.kind === 'sync') for (const r of state().tasks) if (r.import_id === t.import_id && r.state === 'held' && r.held_by_sync) { Object.assign(r, { state: 'waiting', held_reason: undefined, held_by_sync: undefined }); ev(r, 'the copy before the run was retried: waiting for it again') }
  // retrying a pull also puts back the runs that failed only because it did not finish
  if (t.kind === 'pull') for (const r of state().tasks) if (r.import_id === t.import_id && r.kind === 'run' && r.state === 'failed' && (!!r.error?.startsWith(NOT_STARTED) || r.error === 'Its pull did not finish.')) Object.assign(r, { state: 'waiting', error: undefined, finished_at: undefined, events: [...(r.events ?? []), { at: deps.now().toISOString(), text: 'its pull was retried: waiting for it again' }] })
  const imp = state().imports.find((i) => i.id === t.import_id)!; imp.state = 'active'
  save(); start(); return t
}

const GPU_CHANGE_STATES: TaskState[] = ['failed', 'held', 'interrupted', 'cancelled', 'waiting']
/** The card a task ran on or asks for, as a key; null when it takes whatever the pool gives. */
const taskCardKey = (t: Task) => cards.keyOf(t.card ?? t.gpu ?? '') ?? cards.keyOf(poolGpu())
const runTaskOf = (id: string, from: () => QueueFile = state): Task => {
  const t = from().tasks.find((x) => x.id === id); if (!t) throw new CoreError(404, `No such task: ${id}`)
  if (t.kind !== 'run') throw new CoreError(400, 'Only a run takes more GPUs: a pull needs none.')
  if (!GPU_CHANGE_STATES.includes(t.state)) throw new CoreError(409, `Task ${id} is ${t.state}: its GPUs cannot change now.`)
  return t
}
/** What a task can be run again with, and what each costs per hour (ADR-087). `oom`: it failed on memory, so more GPUs can help. */
export async function gpuOptions(id: string): Promise<{ current: number; oom: boolean; card: string | null; options: { gpus: number; usd_per_hour: number | null }[] }> {
  const t = runTaskOf(id, peek), key = taskCardKey(t)   // reading only: any process may ask
  const unit = await deps.cardPrice(key ?? poolGpu()).catch(() => null)
  return { current: t.gpu_count ?? 1, oom: !!t.oom, card: !t.card && (t.gpus?.length ?? 0) > 1 ? t.gpus!.map(cards.nameOf).join(' or ') : key ? cards.nameOf(key) : null, options: cards.GPU_COUNTS.map((n) => ({ gpus: n, usd_per_hour: unit == null ? null : Math.round(unit * n * 100) / 100 })) }
}
/**
 * Run a task with another GPU count, a person's choice (ADR-087): retries a failed, held, interrupted or cancelled run with the graphs that did not finish, or changes a waiting one (Use 2x Instead).
 * The pod it failed on is stopped when this import started it and nothing else runs there; it is never deleted.
 */
export async function retryWithGpus(id: string, gpuCount: number): Promise<Task> {
  if (!cards.GPU_COUNTS.includes(gpuCount)) throw new CoreError(400, `GPUs per pod is ${cards.GPU_COUNTS.join(', ')} (got ${JSON.stringify(gpuCount)}).`)
  const first = runTaskOf(id), key = taskCardKey(first)
  const unit = await deps.cardPrice(key ?? poolGpu()).catch(() => null)
  const t = runTaskOf(id)   // asked again: the scheduler may have started it while the price was read
  const imp = state().imports.find((i) => i.id === t.import_id)!
  if (t.state !== 'waiting') askAgain(t)
  const failedPod = t.state === 'waiting' ? null : t.pod_id, failedName = t.pod_name ?? t.pod_id
  const results = t.job_id ? deps.runJob(t.job_id)?.results : undefined
  const left = results?.filter((r) => r.state !== 'done').map((r) => r.path)
  const was = `${t.gpu_count ?? 1}x`
  const keepList = (t.state === 'waiting' || !t.card) && !!(t.gpus?.length || t.gpu)   // no pod has run it: the person's cards stay, in their order
  Object.assign(t, {
    state: 'waiting', gpu_count: gpuCount, price: unit == null ? t.price : Math.round(unit * gpuCount * 100) / 100, ...(key && !keepList ? { gpu: key, gpus: [key] } : {}), ...(left?.length ? { graphs: left } : {}),
    skip_input_guard: t.state === 'held' && /input is not on the volume|could not write to the volume/.test(t.held_reason ?? '') ? true : t.skip_input_guard,
    card: undefined, error: undefined, detail: undefined, held_reason: undefined, job_id: undefined, phase: undefined, pod_id: null, pod_name: null, finished_at: undefined, stage: undefined, retry_at: undefined, attempts: undefined, reuse_pod: undefined, oom: undefined, failure: undefined,
  })
  const text = `asked for ${gpuCount}x${keepList ? ` ${(t.gpus?.length ? t.gpus : [t.gpu!]).map(cards.nameOf).join(' or ')}` : key ? ` ${cards.nameOf(key)}` : ''} (was ${was})${left?.length ? `; ${left.length} graph${left.length === 1 ? '' : 's'} that did not finish` : ''}`
  ev(t, text)
  imp.state = 'active'
  try { history.record({ kind: 'change', area: 'queue', action: 'run asked with more or fewer GPUs', what: `${imp.round}${t.shot ? ` ${t.shot}` : ''}`, detail: text } as never) } catch { /* the History never blocks the queue */ }
  save()
  if (failedPod && (t.own_pod === failedPod || imp.started_pods.includes(failedPod)) && !state().tasks.some((x) => x.id !== t.id && x.state === 'running' && x.pod_id === failedPod)) {
    try { await deps.stopPod(failedPod); ev(t, `stopped ${failedName} (kept, not deleted: its logs and disk stay)`) } catch (e) { ev(t, `could not stop ${failedName}: ${(e as Error).message}`) }
    save()
  }
  start(); return t
}

/**
 * A chunked run that another process left on the pod was adopted (reattach.ts): its task, which the load turned into `interrupted`, is running again on the new run job.
 * Only a run task that is `interrupted` (or still `running` on that old job) is taken back; anything else (a person already retried it) is left alone. Returns whether it was linked.
 */
export function reattachTask(taskId: string, oldJobId: string, newJobId: string, text: string): boolean {
  if (queueowner.other()) return false
  const t = state().tasks.find((x) => x.id === taskId)
  if (!t || t.kind !== 'run' || (t.state !== 'interrupted' && !(t.state === 'running' && t.job_id === oldJobId))) return false
  if (t.job_id && t.job_id !== oldJobId) return false
  Object.assign(t, { state: 'running', error: undefined, detail: undefined, job_id: newJobId, phase: 'job', finished_at: undefined, stage: 'running 0 graphs (re-attached)' })
  ev(t, text)
  const imp = state().imports.find((i) => i.id === t.import_id); if (imp && imp.state !== 'cancelled') imp.state = 'active'
  save(); start(); return true
}

// ----- one owner: actions from other processes (docs/ADR-088) -----
const ACTIONS = { importRound, importRounds, cancelTask, cancelImport, retryTask, retryPush, approveOverwrite, retryWithGpus, purge, setImportLimits }
export type Action = keyof typeof ACTIONS
/** Do something to the queue from any process: here when this process owns it (or nobody does), otherwise by asking the owner. The app window and the MCP server use only this. */
export async function send<K extends Action>(fn: K, ...args: Parameters<(typeof ACTIONS)[K]>): Promise<Awaited<ReturnType<(typeof ACTIONS)[K]>>> {
  type R = Awaited<ReturnType<(typeof ACTIONS)[K]>>
  if (queueowner.other()) {
    try { return (await queueowner.ask(fn, args)) as R } catch (e) { if (!(e instanceof queueowner.OwnerGone)) throw e }   // the owner stopped beating and the queue is nobody's now: this process takes it and does the action
  }
  state(); start()
  return (await (ACTIONS[fn] as (...a: unknown[]) => unknown)(...args)) as R
}
let yieldedUntil = 0, askedAt = 0
/** The app window takes the queue from a background process as soon as that one has nothing running. */
async function askHandover(): Promise<void> {
  if (ownKind !== 'window' || queueowner.other()?.kind !== 'process' || Date.now() - askedAt < 15_000) return
  askedAt = Date.now()
  try { await queueowner.ask('handover', [], 5000) } catch { /* it stays the owner; asked again later */ }
}
async function handle(fn: string, args: unknown[]): Promise<unknown> {
  if (fn === 'handover') {
    if (ticking || pushing.size || state().tasks.some((t) => t.state === 'running' || postLive(t))) return false
    yieldedUntil = Date.now() + 30_000; cache = null; queueowner.release(); return true
  }
  if (!Object.hasOwn(ACTIONS, fn)) throw new CoreError(400, `Not a queue action: ${fn}`)
  return await (ACTIONS[fn as Action] as (...a: unknown[]) => unknown)(...args)
}
let serving = false
/** The owner carries out what other processes asked for. */
export async function serveRequests(): Promise<void> {
  if (serving) return
  serving = true
  try { await queueowner.serve(handle) } catch (e) { console.error(`queue requests failed: ${(e as Error).message}`) } finally { serving = false }
}

let timer: ReturnType<typeof setInterval> | null = null
let requests: ReturnType<typeof setInterval> | null = null
/** Run the scheduler every few seconds while this process is up (idempotent). It schedules only while this process owns the queue. */
export function start(everyMs = 3000, kind?: queueowner.OwnerKind) {
  if (kind) ownKind = kind
  if (timer) return
  if (Date.now() >= yieldedUntil) ownIt()
  timer = setInterval(() => { if (Date.now() >= yieldedUntil) void timedTick('queue.tick', () => tick()) }, everyMs)
  requests = setInterval(() => { void serveRequests() }, 300)
  for (const i of [timer, requests]) if (typeof i === 'object' && 'unref' in i) i.unref()
}
export function stop() { if (timer) clearInterval(timer); if (requests) clearInterval(requests); timer = requests = null; ownKind = 'process' }
process.on('exit', () => queueowner.release())
