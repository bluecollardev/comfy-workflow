/**
 * Run reports (docs/ADR-092): for one import run of the Queue, what was asked and what happened. Built from the Queue and the History, never from a second store: when the
 * import ends, the report is kept on a History entry (`run_report`), so it can still be read after the Queue is purged. Slack goes through publish.ts's one webhook:
 * by hand (preview, then confirm the same text), or by itself when the setting is on (off by default). Only the process that owns the queue sees an import end, so
 * nothing is posted twice.
 */
import { createHash } from 'node:crypto'
import { CoreError } from './errors.js'
import * as history from './history.js'
import * as publish from './publish.js'
import * as queue from './queue.js'
import { duration, plainReason, safe } from './runanalysis.js'

export type Outcome = 'done' | 'failed' | 'not_started' | 'stopped' | 'running'
export interface ShotLine { shot: string; outcome: Outcome; reason?: string; /** graphs ok / failed, as the Queue says it */ graphs?: string; /** files recorded, by type */ made?: string; minutes?: number; pod?: string; gpus?: number; /** Generate Outputs / Publish, when asked */ outputs?: string }
export interface RunReport {
  v: 1; import_id: string; /** the Import Rounds action it was queued by, with other rounds */ batch_id?: string; round: string; source: 'bh' | 'volume'; state: 'finished' | 'cancelled' | 'unfinished'
  approved_by: string; created_at: string; finished_at: string
  shots: ShotLine[]; counts: Record<Outcome, number>
  pull?: { state: string; detail?: string; reason?: string }
  pods: { name: string; gpu?: string }[]
  /** wall: from the import being queued to the last thing recorded; busy: the tasks' own time added up */
  minutes: { wall: number; busy: number }
  cost: { /** estimated before the run */ estimate_usd: number | null; /** the Queue's figure: price x time of the runs that finished */ runs_usd: number; /** pod time between those two moments from the History's pod events */ pods_usd: number | null; cap_usd: number | null }
}

const OUTCOMES: Outcome[] = ['done', 'failed', 'not_started', 'stopped', 'running']
type JobEvent = history.JobEvent & history.Origin
type ReportEvent = history.ChangeEvent & history.Origin & { run_report?: RunReport }
const jobEvents = () => history.list({ kind: 'job', limit: 5000 }) as JobEvent[]
export const snapshots = (): RunReport[] => (history.list({ kind: 'change', limit: 5000 }) as ReportEvent[]).filter((e) => e.run_report?.v === 1).map((e) => e.run_report!)
const minutes = (from?: string, to?: string) => { const ms = Date.parse(to ?? '') - Date.parse(from ?? ''); return ms > 0 ? Math.round(ms / 60_000) : 0 }
const over = (s: string) => s === 'done' || s === 'failed' || s === 'cancelled'

function shotOf(t: queue.Task, events: JobEvent[]): ShotLine {
  const error = t.error ?? ''
  let outcome: Outcome, reason = ''
  if (t.state === 'done') {
    outcome = 'done'
    if (/^no graphs for this shot/.test(t.detail ?? '')) { outcome = 'not_started'; reason = 'No graphs for this shot in the round' }
  } else if (t.state === 'failed') {
    outcome = /^(Not started|Its pull did not finish)/.test(error) ? 'not_started' : 'failed'
    reason = plainReason(error)
  } else if (t.state === 'cancelled') { outcome = t.started_at ? 'stopped' : 'not_started'; reason = t.started_at ? 'Cancelled while running' : 'Cancelled before it started' }
  else if (t.state === 'interrupted') { outcome = 'stopped'; reason = 'The app stopped while it ran' }
  else if (t.state === 'running') outcome = 'running'
  else { outcome = 'not_started'; reason = t.state === 'held' ? `Held: ${safe((t.held_reason ?? '').replace(/^held: /, ''), 160)}` : t.stage ? safe(t.stage, 160) : 'Waiting for a pod' }
  const made = new Map<string, number>()
  if (t.pod_id && t.started_at && outcome !== 'not_started') {
    const until = new Date(Date.parse(t.finished_at ?? '9999-01-01T00:00:00Z') + 60_000 || 8.64e15).toISOString()
    for (const e of events) {
      if (e.job !== 'run' || e.pod_id !== t.pod_id || !e.made || e.ts < t.started_at || e.ts > until) continue
      for (const m of e.made.matchAll(/(\d+)\+? ([A-Z0-9]+)/g)) made.set(m[2], (made.get(m[2]) ?? 0) + Number(m[1]))
    }
  }
  const graphs = /^\d+ ok, \d+ failed of \d+/.exec(t.detail ?? '')?.[0]
  return {
    shot: t.shot ?? t.kind, outcome, ...(reason ? { reason } : {}), ...(graphs ? { graphs } : {}), ...(made.size ? { made: [...made].map(([k, n]) => `${n} ${k}`).join(', ') } : {}),
    ...(t.started_at && t.finished_at && outcome !== 'not_started' ? { minutes: minutes(t.started_at, t.finished_at) } : {}), ...(t.pod_name && outcome !== 'not_started' ? { pod: t.pod_name } : {}), ...(t.gpu_count && t.gpu_count > 1 ? { gpus: t.gpu_count } : {}),
    ...(t.post ? { outputs: safe(`${t.post.state}${t.post.note ? `: ${t.post.note}` : ''}`, 200) } : {}),
  }
}

/** A shot whose task is no longer in the Queue (Dismiss Failed removes failed tasks): the History's line for it, if there is one. */
function shotFromHistory(imp: queue.ImportRec, shot: string, events: JobEvent[]): ShotLine {
  const e = events.find((x) => x.job === 'queue' && x.what === `${imp.round} run ${shot}` && x.detail?.startsWith(`import ${imp.id};`))
  if (!e) return { shot, outcome: 'not_started', reason: 'Its task was removed from the Queue and the History has no line for it' }
  const outcome: Outcome = e.state === 'done' ? 'done' : /^(Not started|Its pull did not finish)/.test(e.error ?? '') ? 'not_started' : e.state === 'failed' ? 'failed' : e.started_at ? 'stopped' : 'not_started'
  return { shot, outcome, ...(outcome !== 'done' ? { reason: e.error ? plainReason(e.error) : 'Cancelled' } : {}), ...(e.pod_name ? { pod: e.pod_name } : {}), ...(e.started_at ? { minutes: minutes(e.started_at, e.ts) } : {}) }
}

/** The pods an import's tasks used, with the ones an earlier try left (the task's own event lines name them). */
function podsOf(tasks: queue.Task[]): { name: string; gpu?: string; id?: string }[] {
  const pods = new Map<string, { name: string; gpu?: string; id?: string }>()
  const add = (name: string, gpu?: string, id?: string) => { const p = pods.get(name) ?? { name }; if (gpu) p.gpu = gpu; if (id) p.id = id; pods.set(name, p) }
  for (const t of tasks) {
    for (const e of t.events ?? []) {
      const m = /^(?:created pod|reusing the pod|restarted your stopped pod|restarted) (\S+)/.exec(e.text)
      if (m) add(m[1])
    }
    if (t.pod_name && t.pod_id) add(t.pod_name, t.card, t.pod_id)
  }
  return [...pods.values()]
}

/** What a report needs from the History, read once however many reports are built. */
export interface Context { events: JobEvent[]; sessions: ReturnType<typeof history.spend>['sessions'] }
export const context = (): Context => ({ events: jobEvents(), sessions: history.spend().sessions })

function podCost(sessions: Context['sessions'], pods: { name: string; id?: string }[], from: string, to: string): number | null {
  const names = new Set(pods.map((p) => p.name)), ids = new Set(pods.map((p) => p.id).filter(Boolean))
  let usd = 0, seen = false
  for (const s of sessions) {
    if (!(ids.has(s.pod_id) || names.has(s.name)) || !s.cost_per_hr) continue
    const ms = Math.min(Date.parse(s.to ?? to), Date.parse(to)) - Math.max(Date.parse(s.from), Date.parse(from))
    if (ms > 0) { usd += (ms / 3_600_000) * s.cost_per_hr; seen = true }
  }
  return seen ? Math.round(usd * 100) / 100 : null
}

/** The report of an import as the Queue has it now. */
export function build(imp: queue.ImportRec, tasks: queue.Task[], ctx: Context = context()): RunReport {
  const { events } = ctx
  const runs = tasks.filter((t) => t.kind === 'run'), pull = tasks.find((t) => t.kind === 'pull')
  const shots = runs.map((t) => shotOf(t, events))
  const askedRuns = runs.length > 0 || imp.source === 'volume' || events.some((e) => e.job === 'queue' && e.detail?.startsWith(`import ${imp.id};`) && e.what.startsWith(`${imp.round} run `))
  if (askedRuns) for (const s of imp.shots ?? []) if (!runs.some((t) => t.shot === s)) shots.push(shotFromHistory(imp, s, events))
  shots.sort((a, b) => a.shot.localeCompare(b.shot, undefined, { numeric: true }))
  // The end is the last thing recorded, not "now": the same records always give the same report, so what was previewed is what is sent
  const times = [imp.created_at, ...tasks.flatMap((t) => [t.started_at, t.finished_at, ...(t.events ?? []).map((e) => e.at)])].filter((x): x is string => !!x).sort()
  const finished_at = times[times.length - 1]
  const counts = Object.fromEntries(OUTCOMES.map((o) => [o, shots.filter((s) => s.outcome === o).length])) as Record<Outcome, number>
  const pods = podsOf(tasks)
  return {
    v: 1, import_id: imp.id, ...(imp.batch_id ? { batch_id: imp.batch_id } : {}), round: imp.round, source: imp.source === 'volume' ? 'volume' : 'bh',
    state: tasks.some((t) => !over(t.state)) ? 'unfinished' : tasks.length && tasks.every((t) => t.state === 'cancelled') ? 'cancelled' : 'finished',
    approved_by: safe(imp.approved_by, 80), created_at: imp.created_at, finished_at, shots, counts,
    ...(pull ? { pull: { state: pull.state, ...(pull.detail ? { detail: safe(pull.detail, 120) } : {}), ...(pull.error ? { reason: plainReason(pull.error) } : {}) } } : {}),
    pods: pods.map((p) => ({ name: p.name, ...(p.gpu ? { gpu: p.gpu } : {}) })),
    minutes: { wall: minutes(imp.created_at, finished_at), busy: tasks.reduce((a, t) => a + (t.started_at && t.finished_at ? minutes(t.started_at, t.finished_at) : 0), 0) },
    cost: { estimate_usd: imp.est_total_usd, runs_usd: imp.spent_usd, pods_usd: podCost(ctx.sessions, pods, imp.created_at, finished_at), cap_usd: imp.cap_enabled ? imp.cost_cap_usd : null },
  }
}

/** One import's report: from the Queue while it is there, else the one the History kept. */
export function get(importId: string): RunReport {
  const q = queue.list(), imp = q.imports.find((i) => i.id === importId)
  if (imp) return build(imp, q.tasks.filter((t) => t.import_id === importId))
  const kept = snapshots().find((r) => r.import_id === importId)
  if (!kept) throw new CoreError(404, `No run report for ${importId}: it is not in the Queue and the History kept none.`)
  return kept
}

export interface ReportRow { import_id: string; round: string; state: RunReport['state']; approved_by: string; created_at: string; finished_at: string; counts: Record<Outcome, number>; in_queue: boolean }
/** Every run there is a report for, newest first: the Queue's imports, and the ones purged from it that the History kept. */
export function list(limit = 50): ReportRow[] {
  const q = queue.list(), seen = new Set<string>(), out: ReportRow[] = []
  const row = (r: RunReport, in_queue: boolean) => { seen.add(r.import_id); out.push({ import_id: r.import_id, round: r.round, state: r.state, approved_by: r.approved_by, created_at: r.created_at, finished_at: r.finished_at, counts: r.counts, in_queue }) }
  const ctx = context()
  for (const imp of q.imports) row(build(imp, q.tasks.filter((t) => t.import_id === imp.id), ctx), true)
  for (const r of snapshots()) if (!seen.has(r.import_id)) row(r, false)
  return out.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, Math.max(1, Math.min(500, Math.floor(Number(limit) || 50))))
}

// ----- Slack -----
const MAX_LINES = 20, MAX_NAMES = 40
/** Slack reads <, > and & as markup. */
const plain = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const names = (list: string[]) => (list.length > MAX_NAMES ? `${list.slice(0, MAX_NAMES).join(', ')} and ${list.length - MAX_NAMES} more` : list.join(', '))
const when = (iso: string) => iso.replace('T', ' ').slice(0, 16)
export const countsText = (c: Record<Outcome, number>) => [`${c.done} done`, `${c.failed} failed`, `${c.not_started} not started`, ...(c.stopped ? [`${c.stopped} stopped`] : []), ...(c.running ? [`${c.running} running`] : [])].join(', ')

/** The message, as Slack gets it. */
export function slackText(r: RunReport, heading = 'Run report'): string {
  const L = [`:clipboard: *${heading}* · ${plain(r.round)} · ${r.state === 'unfinished' ? 'not finished (so far)' : r.state}`,
    `Approved by ${plain(r.approved_by || 'not recorded')} · ${when(r.created_at)} to ${when(r.finished_at)} UTC (${duration(r.minutes.wall * 60)})`]
  if (r.shots.length) L.push(`*Shots (${r.shots.length}):* ${countsText(r.counts)}`)
  else L.push('*No shot workflows were asked for in this run.*')
  if (r.pull && (r.pull.state !== 'done' || !r.shots.length)) L.push(`Pull: ${r.pull.state}${r.pull.detail ? `, ${plain(r.pull.detail)}` : ''}${r.pull.reason ? `: ${plain(r.pull.reason)}` : ''}`)
  const done = r.shots.filter((s) => s.outcome === 'done')
  if (done.length) L.push(`:white_check_mark: *Done:* ${plain(names(done.map((s) => (s.made ? `${s.shot} (${s.made})` : s.shot))))}`)
  for (const [outcome, head] of [['failed', ':x: *Failed:*'], ['stopped', ':no_entry_sign: *Stopped:*'], ['not_started', ':hourglass: *Not started:*'], ['running', ':arrow_forward: *Running:*']] as const) {
    const by = new Map<string, string[]>()
    for (const s of r.shots.filter((x) => x.outcome === outcome)) by.set(s.reason ?? '', [...(by.get(s.reason ?? '') ?? []), s.shot])
    if (!by.size) continue
    L.push(head)
    const groups = [...by]
    for (const [reason, shots] of groups.slice(0, MAX_LINES)) L.push(`• ${plain(names(shots))}${reason ? `: ${plain(reason)}` : ''}`)
    if (groups.length > MAX_LINES) L.push(`• and ${groups.length - MAX_LINES} more reasons (see the app)`)
  }
  const notes = r.shots.filter((s) => s.outputs && !s.outputs.startsWith('done'))
  if (notes.length) L.push(`Outputs: ${plain(names(notes.slice(0, 10).map((s) => `${s.shot} ${s.outputs}`)))}`)
  if (r.pods.length) L.push(`*Pods (${r.pods.length}):* ${plain(names(r.pods.map((p) => (p.gpu ? `${p.name} (${p.gpu})` : p.name))))}`)
  const usd = (n: number | null) => (n == null ? 'not recorded' : `$${n.toFixed(2)}`)
  L.push(`*Cost (estimates, not RunPod's bill):* finished runs ${usd(r.cost.runs_usd)} · pod time ${usd(r.cost.pods_usd)} · estimated before the run ${usd(r.cost.estimate_usd)}${r.cost.cap_usd != null ? ` · cap ${usd(r.cost.cap_usd)}` : ''}`)
  return L.join('\n')
}

export interface Preview { import_id: string; round: string; text: string; digest: string; destination: string; ready: boolean; problem?: string }
/** A message as it would be sent: redacted, with where it goes and a digest of the text. Nothing is posted. */
export async function previewOf(import_id: string, round: string, raw: string): Promise<Preview> {
  const text = publish.redact(raw), s = (await publish.settings()).slack
  return { import_id, round, text, digest: createHash('sha256').update(text).digest('hex').slice(0, 16), destination: `${s.workspace_name || 'Slack'}: ${s.channel || "the webhook's own channel"}`, ready: s.ready, ...(s.problem ? { problem: s.problem } : {}) }
}
/** Exactly what would be sent for a run, and where. */
export async function preview(importId: string): Promise<Preview> {
  const r = get(importId)
  return previewOf(r.import_id, r.round, slackText(r))
}

export async function post(what: string, ref: string, text: string, how: string, kind = 'run report', approved_by?: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await publish.postJobMessage(text)
  history.record({ kind: 'change', area: 'queue', action: res.ok ? `${kind} sent to Slack` : `${kind} not sent to Slack`, what, detail: `${ref}; ${how}${res.ok ? '' : `; ${safe(res.error, 160)}`}`, ...(approved_by ? { approved_by } : {}) } as never)
  return res
}
export interface SendOpts { confirmed?: boolean; digest?: string; approved_by?: string }
/** Send by hand: `confirmed`, and the `digest` of the preview that was shown, so a message that changed meanwhile is looked at again first. */
export async function sendPreviewed(make: () => Promise<Preview>, ref: string, kind: string, o: SendOpts): Promise<{ sent: true; destination: string }> {
  if (o.confirmed !== true) throw new CoreError(400, 'Sending to Slack needs a yes: show the preview, then call again with confirmed: true and its digest.')
  const p = await make()
  if (o.digest !== p.digest) throw new CoreError(409, 'The report is not the one that was shown (it changed, or no digest was given): look at the preview again, then send.')
  if (!p.ready) throw new CoreError(400, p.problem ?? 'Slack is not configured')
  const res = await post(p.round, ref, p.text, 'sent by hand', kind, o.approved_by ? safe(o.approved_by, 80) : undefined)
  if (!res.ok) throw new CoreError(502, `Not sent: ${res.error}`)
  return { sent: true, destination: p.destination }
}
export const send = (importId: string, o: SendOpts = {}) => sendPreviewed(() => preview(importId), `import ${importId}`, 'run report', o)

let working: Promise<void> = Promise.resolve()
export const settled = (): Promise<void> => working
/** An import ended: keep its report in the History and, only when the setting is on, post it. Never throws. */
export function importOver(imp: queue.ImportRec, tasks: queue.Task[]): Promise<void> {
  let r: RunReport
  try {
    r = build(imp, tasks)
    history.record({ kind: 'change', area: 'queue', action: 'run report', what: r.round, detail: `import ${r.import_id}; ${r.state}: ${countsText(r.counts)}`, approved_by: r.approved_by, run_report: r } as never)
  } catch (e) { console.warn(`run report not made: ${(e as Error).message}`); return working }
  working = working.then(async () => {
    // rounds queued together: one batch summary when the last ends (runbatch.ts) unless the setting asks for a report per round
    if (!(await publish.reportsAuto()) || (r.batch_id && (await publish.reportsBatch()) === 'summary')) return
    const res = await post(r.round, `import ${r.import_id}`, publish.redact(slackText(r)), 'posted by itself when the run ended (Connect, Slack, Run Reports)')
    if (!res.ok) console.warn(`run report not posted: ${res.error}`)
  }).catch((e) => console.warn(`run report not posted: ${(e as Error).message}`))
  return working
}

queue.onImportOver((imp, tasks) => { void importOver(imp, tasks) })
