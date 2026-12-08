/**
 * The batch summary (docs/ADR-092): the pod runs of one batch import rolled up into one document, in the shape of the pod run analysis. A batch is one import, or the
 * rounds one Import Rounds action queued together (they carry the same `batch_id`). One file per batch, <config>/analysis/batch-<id>.md, rewritten each time one of its
 * pod runs ends and when a round of it ends; "in progress" until none of its tasks is left. Made only from the run reports and the pod run facts: nothing new is read.
 * Slack follows the run report's rules: by hand with a preview and a yes, by itself only when the setting is on (off by default).
 */
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CoreError } from './errors.js'
import * as history from './history.js'
import * as publish from './publish.js'
import * as queue from './queue.js'
import * as analysis from './runanalysis.js'
import * as reports from './runreports.js'

export type BatchState = 'in progress' | 'finished' | 'cancelled'
export interface BatchShot { round: string; import_id: string; shot: string; outcome: reports.Outcome; reason?: string; made?: string; graphs?: string; minutes?: number; pod?: string; /** the pod run behind it, when one ended */ job_id?: string; runs: number }
export interface Batch {
  batch_id: string; rounds: string[]; state: BatchState; approved_by: string; created_at: string; last_at: string
  reports: reports.RunReport[]; shots: BatchShot[]; counts: Record<reports.Outcome, number>; facts: analysis.PodRunFacts[]
}
const OUTCOMES: reports.Outcome[] = ['done', 'failed', 'not_started', 'stopped', 'running']
const keyOf = (r: { batch_id?: string; import_id: string }) => r.batch_id ?? r.import_id

/** The run reports of every batch: from the Queue while an import is there, else the one the History kept. */
function grouped(q: queue.QueueView, only?: string): Map<string, reports.RunReport[]> {
  const ctx = reports.context(), seen = new Set<string>(), out = new Map<string, reports.RunReport[]>()
  const add = (r: reports.RunReport) => { if (seen.has(r.import_id) || (only && keyOf(r) !== only)) return; seen.add(r.import_id); out.set(keyOf(r), [...(out.get(keyOf(r)) ?? []), r]) }
  for (const imp of q.imports) if (!only || (imp.batch_id ?? imp.id) === only) add(reports.build(imp, q.tasks.filter((t) => t.import_id === imp.id), ctx))
  for (const r of reports.snapshots()) add(r)
  return out
}

function make(batchId: string, list: reports.RunReport[], all: analysis.PodRunFacts[], q: queue.QueueView): Batch {
  const rs = [...list].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.round.localeCompare(b.round))
  const ids = new Set(rs.map((r) => r.import_id))
  const facts = all.filter((f) => f.import_id && ids.has(f.import_id)).sort((a, b) => a.finished_at.localeCompare(b.finished_at))
  const shots: BatchShot[] = rs.flatMap((r) => r.shots.map((s): BatchShot => {
    const mine = facts.filter((f) => f.import_id === r.import_id && f.shot === s.shot), last = mine[mine.length - 1]
    let outcome = s.outcome, reason = s.reason
    // a pod run ends a few seconds before the Queue reads its job: take the run's own word for it meanwhile
    if (outcome === 'running' && last && q.tasks.some((t) => t.import_id === r.import_id && t.shot === s.shot && t.job_id === last.job_id)) {
      outcome = last.state === 'cancelled' ? 'stopped' : last.graphs.some((g) => g.state === 'failed') || last.state === 'failed' ? 'failed' : 'done'
      reason = outcome === 'failed' ? last.graphs.find((g) => g.state === 'failed')?.reason : undefined
    }
    return { round: r.round, import_id: r.import_id, shot: s.shot, outcome, ...(reason ? { reason } : {}), ...(s.made ? { made: s.made } : {}), ...(s.graphs ? { graphs: s.graphs } : {}), ...(s.minutes !== undefined ? { minutes: s.minutes } : {}), ...(s.pod ? { pod: s.pod } : {}), ...(last ? { job_id: last.job_id } : {}), runs: mine.length }
  }))
  const unfinished = rs.some((r) => r.state === 'unfinished')
  return {
    batch_id: batchId, rounds: rs.map((r) => r.round), state: unfinished ? 'in progress' : rs.every((r) => r.state === 'cancelled') ? 'cancelled' : 'finished',
    approved_by: [...new Set(rs.map((r) => r.approved_by).filter(Boolean))].join(', '),
    created_at: rs[0].created_at, last_at: [...rs.map((r) => r.finished_at), ...facts.map((f) => f.finished_at)].sort().pop()!,
    reports: rs, shots, counts: Object.fromEntries(OUTCOMES.map((o) => [o, shots.filter((s) => s.outcome === o).length])) as Record<reports.Outcome, number>, facts,
  }
}

export function build(batchId: string): Batch {
  const q = queue.list(), list = grouped(q, batchId).get(batchId)
  if (!list) throw new CoreError(404, `No batch ${batchId}: it is not in the Queue and the History kept no report of it.`)
  return make(batchId, list, analysis.allFacts(), q)
}

// ----- the document -----
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const day = (iso: string) => { const d = new Date(iso); return Number.isNaN(+d) ? iso : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` }
const stamp = (iso: string) => iso.replace('T', ' ').slice(0, 19)
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()
const usd = (n: number | null) => (n == null ? 'not recorded' : `$${n.toFixed(2)}`)
const sum = (ns: (number | null)[]) => (ns.every((n) => n == null) ? null : Math.round(ns.reduce<number>((a, n) => a + (n ?? 0), 0) * 100) / 100)
const STATE: Record<reports.Outcome, string> = { done: 'Done', failed: 'Run, failed', stopped: 'Run, stopped', not_started: '**Not tried**', running: 'Running' }

export function markdown(b: Batch): string {
  const many = b.rounds.length > 1, name = (s: BatchShot) => (many ? `${s.round} ${s.shot}` : s.shot)
  const L = [`# ${b.rounds.join(', ')}: batch summary, ${day(b.last_at)}${b.state === 'in progress' ? ' (in progress)' : ''}`, '']
  L.push('Sources: the Queue, the History and the record of each pod run of this batch. Nothing else was read for this summary.', 'Times are UTC. This document is rewritten as the pod runs finish.', '')
  if (b.state === 'in progress') L.push('**In progress.** Not every run has ended: the numbers below are so far.', '')
  L.push('## What was asked', '', '| Round | Source | Shots | Approved by | Queued | State |', '|---|---|---|---|---|---|')
  for (const r of b.reports) L.push(`| ${cell(r.round)} | ${r.source === 'volume' ? 'Volume' : 'BH bucket'} | ${r.shots.length} | ${cell(r.approved_by || 'not recorded')} | ${stamp(r.created_at)} | ${r.state === 'unfinished' ? 'in progress' : r.state} |`)
  L.push('')

  L.push('## What we got', '')
  const files: Record<string, number> = {}
  for (const f of b.facts) for (const g of f.graphs) for (const [k, n] of Object.entries(g.files)) files[k] = (files[k] ?? 0) + n
  const made = Object.entries(files).map(([k, n]) => `${n} ${k}`).join(', ')
  L.push(made ? `Files recorded by the pod runs: **${made}**. Files were not opened, so content is not checked.` : 'No output files are recorded by the pod runs of this batch.', '')
  L.push(`${b.shots.length} shot${b.shots.length === 1 ? '' : 's'}: ${reports.countsText(b.counts)}.`, '')

  L.push(`## Inputs against outputs, all ${b.shots.length} shots`, '', 'Input files were not checked. A pod report is the analysis of that run (Activity, Run Reports).', '', '| Shot | Files recorded | State | Pod | Pod report |', '|---|---|---|---|---|')
  for (const s of b.shots) L.push(`| ${cell(name(s))} | ${s.made ?? s.graphs ?? '0'} | ${cell(`${STATE[s.outcome]}${s.reason ? `: ${s.reason}` : ''}`)} | ${cell(s.pod ?? '')} | ${s.job_id ?? 'none'} |`)
  if (!b.shots.length) for (const r of b.reports) L.push(`| (no shot workflows asked for in ${cell(r.round)}) | | ${r.pull ? `pull ${r.pull.state}` : ''} | | none |`)
  L.push('')

  const findings: [string, string][] = [], steps: string[] = []
  const failed = b.shots.filter((s) => s.outcome === 'failed'), notTried = b.shots.filter((s) => s.outcome === 'not_started'), stopped = b.shots.filter((s) => s.outcome === 'stopped')
  const byCause = (list: BatchShot[]) => { const m = new Map<string, BatchShot[]>(); for (const s of list) m.set(s.reason ?? 'No reason was recorded', [...(m.get(s.reason ?? 'No reason was recorded') ?? []), s]); return [...m].sort((x, y) => y[1].length - x[1].length) }
  for (const [cause, ss] of byCause(failed)) {
    findings.push([cause, `${ss.length} shot${ss.length === 1 ? '' : 's'} failed this way: ${ss.map(name).join(', ')}.`])
    const rec = b.facts.flatMap((f) => f.graphs).find((g) => g.reason === cause && g.recovery)?.recovery
    if (rec && !steps.includes(rec)) steps.push(rec)
  }
  const again = b.shots.filter((s) => s.outcome !== 'done' && b.facts.some((f) => f.import_id === s.import_id && f.shot === s.shot && f.state === 'done' && f.graphs.every((g) => g.state === 'done')))
  if (again.length) findings.push(['Shots that had finished were run again', `An earlier pod run of ${again.map(name).join(', ')} ended with every graph done; the latest state is not done. Look at the outputs before rendering again.`])
  if (stopped.length) findings.push(['Stopped while running', `${stopped.map(name).join(', ')}.`])
  if (notTried.length) {
    findings.push([`${notTried.length} shot${notTried.length === 1 ? ' was' : 's were'} not tried`, byCause(notTried).map(([cause, ss]) => `${ss.map(name).join(', ')}: ${cause}.`).join(' ')])
    if (b.state !== 'in progress') steps.push(`Queue the shots that were not tried: ${notTried.map(name).join(', ')}.`)
  }
  const folders = new Map<string, analysis.PodRunFacts>()
  for (const f of b.facts) for (const root of f.roots) if (f.folders_read_at || !folders.has(root)) folders.set(root, f)   // the latest listing of each folder
  const roots = [...folders.keys()].sort((x, y) => x.localeCompare(y, undefined, { numeric: true }))
  const hasErrors = failed.length > 0 || b.facts.some((f) => f.graphs.some((g) => g.state === 'failed'))
  const empty = roots.reduce((a, root) => a + folders.get(root)!.folders.filter((x) => x.root === root).reduce((n, x) => n + x.empty, 0), 0)
  if (hasErrors && empty) { findings.push(['Empty files in the output folders', `${empty} file${empty === 1 ? ' is' : 's are'} 0 bytes. They are marked below; which run left them is not recorded.`]); steps.push('Look at the 0-byte files before running again (Queue, Find Empty Files). Nothing has been removed.') }
  L.push('## Findings', '')
  if (!findings.length) L.push(b.state === 'in progress' ? 'Nothing in the records points to a problem so far.' : 'Nothing in the records points to a problem.', '')
  findings.forEach(([h, body], i) => L.push(`### ${i + 1}. ${h}`, '', body, ''))
  if (steps.length) { L.push('## Suggested next steps', ''); steps.forEach((s, i) => L.push(`${i + 1}. ${s}`)); L.push('') }

  L.push('## Time and cost', '', '| Round | Minutes, queued to last record | Task minutes | Pods | Finished runs | Pod time | Estimated before |', '|---|---|---|---|---|---|---|')
  for (const r of b.reports) L.push(`| ${cell(r.round)} | ${r.minutes.wall} | ${r.minutes.busy} | ${r.pods.length} | ${usd(r.cost.runs_usd)} | ${usd(r.cost.pods_usd)} | ${usd(r.cost.estimate_usd)} |`)
  if (many) L.push(`| All | | ${b.reports.reduce((a, r) => a + r.minutes.busy, 0)} | ${new Set(b.reports.flatMap((r) => r.pods.map((p) => p.name))).size} | ${usd(sum(b.reports.map((r) => r.cost.runs_usd)))} | ${usd(sum(b.reports.map((r) => r.cost.pods_usd)))} | ${usd(sum(b.reports.map((r) => r.cost.estimate_usd)))} |`)
  L.push('', 'Costs are estimates from the prices listed when the pods started, not RunPod\'s bill.', '')

  const ids = b.reports.map((r) => r.import_id)
  const errors = (history.list({ kind: 'job', limit: 5000 }) as (history.JobEvent & history.Origin)[]).filter((e) => e.job === 'queue' && e.error && ids.some((id) => e.detail?.startsWith(`import ${id};`))).reverse()
  L.push('## Error log', '')
  if (!errors.length) L.push('No errors are recorded in the History for this batch.', '')
  else {
    L.push('Every failure the Queue recorded, oldest first. This is the error text, not a full traceback.', '', '| Time (UTC) | Task | Pod | Error |', '|---|---|---|---|')
    for (const e of errors) L.push(`| ${stamp(e.ts).slice(5)} | ${cell(e.what)} | ${cell(e.pod_name ?? 'none')} | ${cell(analysis.safe(e.error))} |`)
    L.push('')
  }

  L.push('## Folder structure', '')
  if (!roots.length) L.push('The records name no output folder for this batch.', '')
  else {
    L.push(`Per folder, as listed when each pod run ended.${hasErrors ? ' Errors are marked on the folder.' : ''}`, '', '```')
    for (const root of roots) { const f = folders.get(root)!; L.push(...analysis.folderLines({ roots: [root], folders: f.folders, folders_read_at: f.folders_read_at }, hasErrors)) }
    L.push('```', '')
  }
  return L.join('\n')
}

export const file = (batchId: string) => join(analysis.dir(), `batch-${batchId.replace(/[^\w.-]+/g, '-')}.md`)
export interface BatchDoc { batch_id: string; rounds: string[]; state: BatchState; shots: BatchShot[]; name: string; path: string; text: string }
/** The batch's summary as the records stand now, with each shot's pod run so the window can open it. */
export function get(batchId: string): BatchDoc {
  const b = build(batchId)
  return { batch_id: b.batch_id, rounds: b.rounds, state: b.state, shots: b.shots, name: `batch-summary-${b.rounds[0].replace(/[^\w.-]+/g, '-')}-${b.created_at.slice(0, 10)}.md`, path: existsSync(file(batchId)) ? file(batchId) : '', text: markdown(b) }
}
export interface BatchRow { batch_id: string; rounds: string[]; state: BatchState; created_at: string; counts: Record<reports.Outcome, number> }
export function list(limit = 50): BatchRow[] {
  const facts = analysis.allFacts(), q = queue.list()
  return [...grouped(q)].map(([id, rs]) => make(id, rs, facts, q)).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, Math.max(1, Math.min(500, Math.floor(Number(limit) || 50))))
    .map((b) => ({ batch_id: b.batch_id, rounds: b.rounds, state: b.state, created_at: b.created_at, counts: b.counts }))
}

/** Rewrite the batch's one file. Never throws. */
export function rewrite(batchId: string): void {
  try {
    const doc = get(batchId)
    mkdirSync(analysis.dir(), { recursive: true })
    const path = file(batchId), tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, doc.text, { mode: 0o600 }); renameSync(tmp, path)
  } catch (e) { console.warn(`batch summary not written: ${(e as Error).message}`) }
}

// ----- Slack -----
/** The batch as one report, so it is said in Slack the way a run is. */
function combined(b: Batch): reports.RunReport {
  const many = b.rounds.length > 1, first = b.reports[0]
  return {
    ...first, import_id: b.batch_id, round: b.rounds.join(', '), state: b.state === 'in progress' ? 'unfinished' : b.state, approved_by: b.approved_by, created_at: b.created_at, finished_at: b.last_at,
    shots: b.shots.map((s) => ({ shot: many ? `${s.round} ${s.shot}` : s.shot, outcome: s.outcome, ...(s.reason ? { reason: s.reason } : {}), ...(s.made ? { made: s.made } : {}) })), counts: b.counts,
    pull: b.reports.map((r) => r.pull).find((p) => p && p.state !== 'done') ?? first.pull,
    pods: [...new Map(b.reports.flatMap((r) => r.pods).map((p) => [p.name, p])).values()],
    minutes: { wall: Math.max(0, Math.round((Date.parse(b.last_at) - Date.parse(b.created_at)) / 60_000)), busy: b.reports.reduce((a, r) => a + r.minutes.busy, 0) },
    cost: { estimate_usd: sum(b.reports.map((r) => r.cost.estimate_usd)), runs_usd: sum(b.reports.map((r) => r.cost.runs_usd)) ?? 0, pods_usd: sum(b.reports.map((r) => r.cost.pods_usd)), cap_usd: sum(b.reports.map((r) => r.cost.cap_usd)) },
  }
}
export const slackText = (b: Batch): string => reports.slackText(combined(b), 'Batch summary')
export async function preview(batchId: string): Promise<reports.Preview> {
  const b = build(batchId)
  return reports.previewOf(b.batch_id, b.rounds.join(', '), slackText(b))
}
export const send = (batchId: string, o: reports.SendOpts = {}) => reports.sendPreviewed(() => preview(batchId), `batch ${batchId}`, 'batch summary', o)

let working: Promise<void> = Promise.resolve()
export const settled = (): Promise<void> => working
/** A round of a batch ended: rewrite the file; when none of the batch is left, note it in the History and, for rounds queued together with the setting on, post one summary. */
const pending = new Set<string>()
export function importOver(imp: queue.ImportRec): Promise<void> {
  const id = imp.batch_id ?? imp.id
  if (pending.has(id)) return working   // several of its rounds ended in the same queue pass: one summary
  pending.add(id)
  working = working.then(async () => {
    pending.delete(id)
    rewrite(id)
    if (queue.list().imports.some((i) => (i.batch_id ?? i.id) === id && i.state === 'active')) return
    const b = build(id)
    history.record({ kind: 'change', area: 'queue', action: 'batch summary', what: b.rounds.join(', '), detail: `${b.state}: ${reports.countsText(b.counts)}`, batch_summary: { batch_id: id } } as never)
    if (!imp.batch_id || !(await publish.reportsAuto()) || (await publish.reportsBatch()) === 'rounds') return
    await reports.settled()   // with both: the last round's report goes first
    const res = await reports.post(b.rounds.join(', '), `batch ${id}`, publish.redact(slackText(b)), 'posted by itself when the batch ended (Connect, Slack, Run Reports)', 'batch summary')
    if (!res.ok) console.warn(`batch summary not posted: ${res.error}`)
  }).catch((e) => console.warn(`batch summary: ${(e as Error).message}`))
  return working
}

queue.onImportOver((imp) => { void importOver(imp) })
analysis.onWritten((f) => {
  if (!f.import_id) return
  const imp = queue.list().imports.find((i) => i.id === f.import_id)
  rewrite(imp?.batch_id ?? f.import_id)
})
