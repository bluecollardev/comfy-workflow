/**
 * History: what happened, kept on this PC in ~/.config/runpod-pod-manager/history.jsonl, one JSON line per event, newest last.
 *  - `pod` events: a pod was created, started (resumed), stopped, recreated, renamed or deleted, with its card, datacenter and hourly price.
 *  - `job` events: a round pull, a delete of a round, or a sync ended (done, failed, cancelled), with its round or folders, pod, files and bytes.
 * Spend is not stored twice: `spend()` is worked out from the pod events (a pod costs its hourly price for the time between a start and the next stop).
 * ComfyUI's own run history is not kept here: it lives on the pod and is read from it (`runs`).
 * Recording never throws: a history that cannot be written must not stop a pod from starting.
 */
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { dirname } from 'node:path'
import { historyFile } from './paths.js'

export type PodAction = 'created' | 'started' | 'stopped' | 'recreated' | 'renamed' | 'moved' | 'deleted'
export interface PodEvent { ts: string; kind: 'pod'; action: PodAction; pod_id: string; name: string; gpu?: string; datacenter?: string; cost_per_hr?: number | null; detail?: string }
export interface JobEvent { ts: string; kind: 'job'; job: 'pull' | 'remove' | 'browse' | 'erase' | 'clone' | 'fetch' | 'delete-models' | 'sync' | 'run' | 'queue' | 'render' | 'publish'; state: 'done' | 'failed' | 'cancelled' | 'interrupted'; started_at?: string; what: string; pod_id?: string; pod_name?: string; files?: number; bytes?: number; detail?: string; error?: string; /** what was made, in a few words (Slack job messages) */ made?: string
  /** What started a sync run (ADR-046): 'auto-sync:output' (a run's files, pulled at once), 'auto-sync:feed' (the change feed), 'auto-sync:reconcile' (found by the reconciler), 'auto-sync:push' (this PC's watcher), 'auto-sync:enable' (the catch-up pull when Auto sync was turned on). Absent: a person pressed Sync. Old entries have none. */
  trigger?: string }
/** A change to something that is not a pod or a job: a volume made, resized, deleted or made the default; the configuration saved or imported; a shot pack imported; an adapter saved. */
export interface ChangeEvent { ts: string; kind: 'change'; area: 'volume' | 'configuration' | 'import' | 'adapter' | 'pod' | 'outputs' | 'queue' | 'mcp'; action: string; what: string; detail?: string; /** the report of an import that ended (runreports.ts) */ run_report?: unknown; /** what the records said about a pod run that ended (runanalysis.ts) */ pod_run?: unknown; /** a batch whose rounds have all ended (runbatch.ts) */ batch_summary?: { batch_id: string } }
export type HistoryEvent = (PodEvent | JobEvent | ChangeEvent) & Origin
/** Who did it: `source` is the app's window (default) or an MCP tool call (`tool`, and the `approved_by` of a spend). Taken from the context the caller runs in (`runAs`). */
export interface Origin { source?: 'app' | 'mcp'; tool?: string; approved_by?: string; /** the MCP client's name when the session gave one */ client?: string }
type Without<T> = T extends unknown ? Omit<T, 'ts'> & { ts?: string } & Origin : never

const origin = new AsyncLocalStorage<Origin>()
/** Run `fn` as `who`: every event recorded under it (even after an await) carries the source, the tool and the approver. The MCP servers wrap each tool call in this. */
/** Who the code running now acts for (the MCP wrapper's context), or undefined for the window. */
export const currentOrigin = (): Origin | undefined => origin.getStore()
export const runAs = <T>(who: Origin, fn: () => T): T => origin.run(who, fn)

const listeners = new Set<() => void>()
/** Call `cb` after every event that is recorded (the app pushes this to its windows so History refreshes by itself). Returns the unsubscribe. */
export function onChange(cb: () => void): () => void { listeners.add(cb); return () => { listeners.delete(cb) } }
const changed = () => { for (const l of listeners) { try { l() } catch { /* a listener never breaks a record */ } } }

const MAX_LINES = 5000   // the file is trimmed to the newest this many when it grows past 1.5 times it

const recorded = new Set<(e: HistoryEvent) => void>()
/** Call `cb` with every event this process records (Slack job messages). Returns the unsubscribe. */
export function onRecord(cb: (e: HistoryEvent) => void): () => void { recorded.add(cb); return () => { recorded.delete(cb) } }

/** A job that is starting. Nothing is written to History (it holds what ended); only listeners hear it (Slack job messages). */
export interface StartNote { kind: string; what: string; pod_name?: string; trigger?: string }
const starts = new Set<(s: StartNote) => void>()
export function onStart(cb: (s: StartNote) => void): () => void { starts.add(cb); return () => { starts.delete(cb) } }
export function announce(s: StartNote): void { for (const l of starts) { try { l(s) } catch { /* a listener never breaks a job */ } } }

export function record(e: Without<HistoryEvent>, now: () => Date = () => new Date()): void {
  try {
    if (e.kind === 'pod' && e.pod_id !== '-' && sameAsLast(e.pod_id, e.action, e.ts ? new Date(e.ts) : now())) return   // observed and recorded for the same change: once
    const f = historyFile()
    mkdirSync(dirname(f), { recursive: true })
    const who = origin.getStore()
    const full = { ...e, ts: e.ts ?? now().toISOString(), ...(who?.source && e.source === undefined ? { source: who.source } : {}), ...(who?.tool && !e.tool ? { tool: who.tool } : {}), ...(who?.approved_by && !e.approved_by ? { approved_by: who.approved_by } : {}) } as HistoryEvent
    appendFileSync(f, JSON.stringify(full) + '\n')
    for (const l of recorded) { try { l(full) } catch { /* a listener never breaks a record */ } }
    trim(f)
    changed()
  } catch { /* never in the way */ }
}
/** The last ~64 KB of the file as lines (the whole file when it is smaller): enough to find a pod's newest event without reading and parsing all of history on every record. */
const TAIL_BYTES = 64 * 1024
function tailLines(f: string): string[] {
  let fd = -1
  try {
    fd = openSync(f, 'r')
    const size = fstatSync(fd).size, start = Math.max(0, size - TAIL_BYTES), buf = Buffer.alloc(size - start)
    readSync(fd, buf, 0, buf.length, start)
    const lines = buf.toString('utf8').split('\n')
    if (start > 0) lines.shift()   // the first line is cut
    return lines.filter(Boolean)
  } catch { return [] } finally { if (fd >= 0) try { closeSync(fd) } catch { /* ignore */ } }
}
/** Is the newest event of this pod the same action, within five minutes? (A change seen by `observe` and recorded by the action itself is one event.) */
function sameAsLast(podId: string, action: string, at: Date): boolean {
  const lines = tailLines(historyFile())
  for (let i = lines.length - 1; i >= 0; i--) {
    let x: HistoryEvent
    try { x = JSON.parse(lines[i]) as HistoryEvent } catch { continue }
    if (x.kind === 'pod' && x.pod_id === podId) { const last = x as PodEvent; return last.action === action && Math.abs(at.getTime() - new Date(last.ts).getTime()) < 5 * 60_000 }
  }
  return false
}
/** Lines in the file per path, counted once from the file and then in memory: a record no longer re-reads and splits the whole file to know whether to trim. Another process appending only makes the count low, so the trim comes a little later. */
const lineCounts = new Map<string, number>()
function trim(f: string) {
  try {
    let n = lineCounts.get(f)
    if (n === undefined) n = readFileSync(f, 'utf8').split('\n').filter(Boolean).length   // once per file per process
    else n++
    lineCounts.set(f, n)
    if (n > MAX_LINES * 1.5) {
      const lines = readFileSync(f, 'utf8').split('\n').filter(Boolean)
      if (lines.length > MAX_LINES * 1.5) writeFileSync(f, lines.slice(-MAX_LINES).join('\n') + '\n')
      lineCounts.set(f, Math.min(lines.length, MAX_LINES))
    }
  } catch { lineCounts.delete(f) /* the next write tries again */ }
}

/** The events, newest first. `kind` narrows to pod or job events; `limit` defaults to 200. */
export function list(opts: { kind?: 'pod' | 'job' | 'change'; limit?: number } = {}): HistoryEvent[] {
  const f = historyFile()
  if (!existsSync(f)) return []
  const out: HistoryEvent[] = []
  for (const line of readFileSync(f, 'utf8').split('\n')) { if (!line) continue; try { const e = JSON.parse(line) as HistoryEvent; if (!opts.kind || e.kind === opts.kind) out.push(e) } catch { /* a torn line */ } }
  return out.reverse().slice(0, Math.max(1, Math.min(opts.limit ?? 200, MAX_LINES)))
}

export interface Session { pod_id: string; name: string; gpu?: string; datacenter?: string; cost_per_hr: number; from: string; to: string | null; hours: number; cost: number }
export interface Spend { total: number; running_now: number; sessions: Session[]; by_day: { day: string; cost: number }[]; note: string }

/** What the pods cost, from their start and stop events: a session is a start (or a create) to the next stop, recreate or delete; a pod still running counts up to `now`.
 *  A price of 0 or none is a session with no cost (a stopped pod's price is only an estimate and is never counted). Estimates: RunPod bills by the second at the price listed then. */
export function spend(now: Date = new Date()): Spend {
  const events = list({ kind: 'pod', limit: MAX_LINES }).reverse() as PodEvent[]
  const open = new Map<string, { ev: PodEvent; from: Date }>()
  const sessions: Session[] = []
  const close = (id: string, to: Date | null) => {
    const o = open.get(id); if (!o) return
    open.delete(id)
    const end = to ?? now
    const hours = Math.max(0, (end.getTime() - o.from.getTime()) / 3_600_000)
    const rate = o.ev.cost_per_hr ?? 0
    sessions.push({ pod_id: id, name: o.ev.name, gpu: o.ev.gpu, datacenter: o.ev.datacenter, cost_per_hr: rate, from: o.from.toISOString(), to: to ? to.toISOString() : null, hours: Math.round(hours * 100) / 100, cost: Math.round(hours * rate * 100) / 100 })
  }
  for (const e of events) {
    const t = new Date(e.ts)
    if (e.action === 'created' || e.action === 'started') { close(e.pod_id, t); open.set(e.pod_id, { ev: e, from: t }) }
    else if (e.action === 'stopped' || e.action === 'deleted' || e.action === 'recreated') close(e.pod_id, t)
  }
  const running = [...open.keys()]
  for (const id of running) close(id, null)
  sessions.sort((a, b) => b.from.localeCompare(a.from))
  const byDay = new Map<string, number>()
  for (const s of sessions) byDay.set(s.from.slice(0, 10), (byDay.get(s.from.slice(0, 10)) ?? 0) + s.cost)
  return {
    total: Math.round(sessions.reduce((n, s) => n + s.cost, 0) * 100) / 100,
    running_now: sessions.filter((s) => s.to === null).length,
    sessions, by_day: [...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([day, cost]) => ({ day, cost: Math.round(cost * 100) / 100 })),
    note: 'Worked out from this app\'s own pod events at the price listed when each pod started; pods started or stopped outside this app are not seen. RunPod\'s console has the bill.',
  }
}

// ----- export -----

export interface HistoryExport { name: string; mime: string; text: string }
const csvCell = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
const csv = (header: string[], rows: unknown[][]) => [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n'

/** The history as a file. `format` json (one document: events and spend) or csv; `what` for csv: 'events' (pod and job events, one table) or 'spend' (one row per pod session).
 *  Newest first, up to the whole file. Read-only: nothing is changed. */
export function exportHistory(opts: { format?: 'json' | 'csv'; what?: 'events' | 'spend'; now?: Date } = {}): HistoryExport {
  const now = opts.now ?? new Date()
  const day = now.toISOString().slice(0, 10)
  const format = opts.format === 'csv' ? 'csv' : 'json'
  if (format === 'json') return { name: `pod-manager-history-${day}.json`, mime: 'application/json', text: JSON.stringify({ format: 'pod-manager-history', exported_at: now.toISOString(), events: list({ limit: MAX_LINES }), spend: spend(now) }, null, 2) + '\n' }
  if (opts.what === 'spend') {
    return { name: `pod-manager-spend-${day}.csv`, mime: 'text/csv', text: csv(['pod_id', 'name', 'gpu', 'datacenter', 'cost_per_hr', 'from', 'to', 'hours', 'cost'], spend(now).sessions.map((s) => [s.pod_id, s.name, s.gpu, s.datacenter, s.cost_per_hr, s.from, s.to ?? '', s.hours, s.cost])) }
  }
  const rows = list({ limit: MAX_LINES }).map((e) => [...(e.kind === 'pod'
    ? [e.ts, 'pod', e.action, e.name, e.pod_id, e.gpu, e.datacenter, e.cost_per_hr, '', '', '', e.detail]
    : e.kind === 'job' ? [e.ts, 'job', e.job, e.what, e.pod_id, '', '', '', e.state, e.files, e.bytes, e.error]
    : [e.ts, 'change', `${e.area} ${e.action}`, e.what, '', '', '', '', '', '', '', e.detail]), e.source ?? 'app', e.tool ?? '', e.approved_by ?? ''])
  return { name: `pod-manager-history-${day}.csv`, mime: 'text/csv', text: csv(['time', 'kind', 'action', 'name', 'pod_id', 'gpu', 'datacenter', 'cost_per_hr', 'state', 'files', 'bytes', 'detail', 'source', 'tool', 'approved_by'], rows) }
}

// ----- observing pods started or stopped outside this app -----

export interface LivePod { id: string; name: string; status: 'running' | 'starting' | 'stopped'; gpu?: string; datacenter?: string; cost_per_hr?: number | null }
type Known = 'running' | 'stopped' | 'gone'

/** Bring the history in line with the pods RunPod reports now. A pod started, stopped or deleted by anything else (the MCP server in another session, the idle watch, the RunPod
 *  console) leaves no event of its own, so the difference is recorded here when the pod list is read: a pod running that the history has not seen start is `started` (or `created`
 *  when it was never seen); one stopped that was running is `stopped`; one that was known and is gone is `deleted`. Stopped pods never seen before are only a baseline: no event.
 *  The time is when it was noticed, so a session can start a little after the real start. Returns the events it recorded. */
export function observe(live: LivePod[], now: () => Date = () => new Date()): number {
  const state = new Map<string, { known: Known; name: string }>()
  for (const e of (list({ kind: 'pod', limit: MAX_LINES }).reverse() as PodEvent[])) {
    state.set(e.pod_id, { known: e.action === 'created' || e.action === 'started' ? 'running' : e.action === 'stopped' ? 'stopped' : (e.action === 'renamed' || e.action === 'moved') ? (state.get(e.pod_id)?.known ?? 'stopped') : 'gone', name: e.name })
  }
  const seen = new Set(live.map((p) => p.id))
  let n = 0
  const rec = (e: Without<PodEvent>) => { record(e, now); n++ }
  for (const p of live) {
    const known = state.get(p.id)?.known
    const on = p.status === 'running' || p.status === 'starting'
    const base = { kind: 'pod' as const, pod_id: p.id, name: p.name, gpu: p.gpu, datacenter: p.datacenter, detail: 'seen by the app' }
    if (on && known !== 'running') rec({ ...base, cost_per_hr: p.cost_per_hr ?? null, action: known === undefined ? 'created' : 'started' })
    else if (!on && known === 'running') rec({ ...base, action: 'stopped' })
  }
  for (const [id, s] of state) if (id !== '-' && s.known !== 'gone' && !seen.has(id)) rec({ kind: 'pod', action: 'deleted', pod_id: id, name: s.name, detail: 'no longer on the account' })
  return n
}

// ----- note: a window's own line in the History (the renderer's one narrow way in) -----
const scrub = (v: unknown, max: number): string => String(v ?? '').replace(/https?:\/\/\S+/gi, '<url>').replace(/\b(?:AKIA|ASIA)[A-Z0-9]{12,}\b/g, '<key>').replace(/\b[A-Za-z0-9+/_=-]{32,}\b/g, '<token>').slice(0, max)
/** Record a change event from the app's windows: only kind `change` and area `outputs`, strings only, truncated and redacted; anything else is ignored. Returns whether it was recorded. */
export function note(input: unknown): boolean {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  if (o.kind !== 'change' || o.area !== 'outputs') return false
  if (typeof o.action !== 'string' || typeof o.what !== 'string' || !o.action || !o.what) return false
  record({ kind: 'change', area: 'outputs', action: scrub(o.action, 60), what: scrub(o.what, 200), ...(typeof o.detail === 'string' && o.detail ? { detail: scrub(o.detail, 500) } : {}) })
  return true
}
