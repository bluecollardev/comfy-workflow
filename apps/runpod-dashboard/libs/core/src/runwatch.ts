/**
 * The run watch (docs/ADR-080). Pods are made and run by more than this app (Binc's machine, an MCP client), and a stopped pod's ComfyUI history is gone, so the
 * outcome of a run was lost unless this app had run it. The watch reads every running pod's ComfyUI history each tick and writes each FINISHED run, once, into the
 * History as a job event: succeeded (`done`) or failed (with the node, the message and what to do), the workflow, the pod, how long, what it wrote. History is then
 * where they are seen, filtered (Kind: run, State: failed) and exported. A report of the session (`report()`, Markdown) is the same data for a file.
 * Read-only on RunPod and the pods: it lists pods and reads /history, /queue and the log; it starts, stops and deletes nothing, and costs nothing.
 * Rules: a run is recorded once (its pod and prompt id are remembered in run-watch.json, so a restart does not repeat it); a run still going is shown in the status, not
 * recorded; a pod that cannot be read yet is a note, not a failure; recording never throws (history.record), and a tick that fails is noted and tried again.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import * as comfyruns from './comfyruns.js'
import * as history from './history.js'
import * as pods from './pods.js'
import * as ratelimit from './ratelimit.js'
import * as podlogs from './podlogs.js'
import { runWatchFile } from './paths.js'
import { timedTick } from './ticks.js'

export interface RunRow { pod_id: string; pod_name: string; prompt_id: string; status: 'success' | 'error' | 'running' | 'pending'; workflow?: string; started_at: string | null; duration_s: number | null; outputs: { filename: string; subfolder: string; type: string }[]; message?: string; node?: string; exception?: string; missing_models?: string[]; recovery?: string; retryable?: boolean; problems?: string[]; traceback?: string[]; first_seen: string }
export interface PodRow { id: string; name: string; gpu?: string; status: string; first_seen: string; last_seen: string; gone_at?: string }
export interface Status {
  enabled: boolean; every_s: number; log_every_s: number; match: string; started_at: string | null; last_read: string | null
  totals: { succeeded: number; failed: number; running: number }; pods: PodRow[]; runs: RunRow[]; notes: string[]
}
interface Saved { enabled: boolean; every_s: number; log_every_s: number; match: string; seen: Record<string, string> }
export interface Deps { limited?(): boolean; saveLog?(podId: string): Promise<unknown>; listPods(): Promise<{ id: string; name: string; gpu?: string; status: string; web_ui_url?: string | null; comfy_ready?: boolean | null; status_text?: string }[]>; runs(podId: string): Promise<comfyruns.ComfyRun[]>; problems(podId: string): Promise<string[]>; now(): Date }
export const problemText = (x: unknown): string => typeof x === 'string' ? x : (x as { line?: string })?.line ? `${(x as { kind?: string }).kind ? `${(x as { kind?: string }).kind}: ` : ''}${(x as { line: string }).line}${(x as { missing_models?: string[] }).missing_models?.length ? ` (missing: ${(x as { missing_models: string[] }).missing_models.join(', ')})` : ''}`.slice(0, 300) : JSON.stringify(x)
const defaults = (): Deps => ({
  listPods: async () => { const l = (await pods.list()) as unknown; return (Array.isArray(l) ? l : (l as { pods?: unknown[] })?.pods || []) as Awaited<ReturnType<Deps['listPods']>> },
  runs: (id) => comfyruns.runs(id),
  problems: async (id) => { try { const lg = await comfyruns.logs(id, { level: 'errors', lines: 400 }); return [...new Set(((lg.problems || []) as unknown[]).map(problemText))].slice(0, 8) } catch { return [] } },
  limited: () => ratelimit.status().limited,
  saveLog: (id) => podlogs.save(id, { reason: 'saved by the run watch' }),
  now: () => new Date(),
})
let deps = defaults()
export const setDeps = (d: Partial<Deps> | null) => { deps = d ? { ...deps, ...d } : defaults(); reset() }

export const MIN_EVERY_S = 15, DEFAULT_EVERY_S = 60, MIN_LOG_EVERY_S = 30, DEFAULT_LOG_EVERY_S = 180   // log_every_s 0 = do not keep the pods' logs
let saved: Saved | null = null
const podMap = new Map<string, PodRow>(), runMap = new Map<string, RunRow>()
let startedAt: string | null = null, lastRead: string | null = null
const notes: string[] = []
const unreadable = new Set<string>()
/** A session that only looks (the standalone script, scripts/run-watch.mjs): its own match text, an event hook for events.jsonl, and NOTHING written to the History, the saved logs or run-watch.json, so it can run beside the app's watch without recording a run twice. */
let observer: { match: string; onEvent?: (type: string, data: Record<string, unknown>) => void } | null = null
const emit = (type: string, data: Record<string, unknown>) => { try { observer?.onEvent?.(type, data) } catch { /* a hook never stops the watch */ } }
/** Start an observing session (see `observer`); `tick()` and `report()` then work for it. Ended by `setDeps` or `unobserve`. */
export function observe(o: { match?: string; onEvent?: (type: string, data: Record<string, unknown>) => void } = {}): void { reset(); observer = { match: String(o.match ?? '').trim(), onEvent: o.onEvent }; startedAt = deps.now().toISOString() }
export function unobserve(): void { reset() }

function load(): Saved {
  if (saved) return saved
  let raw: Partial<Saved> = {}
  try { if (existsSync(runWatchFile())) raw = JSON.parse(readFileSync(runWatchFile(), 'utf8')) } catch { /* a bad file starts clean */ }
  saved = { enabled: raw.enabled === undefined ? true : !!raw.enabled, every_s: Math.max(MIN_EVERY_S, Number(raw.every_s) || DEFAULT_EVERY_S), log_every_s: raw.log_every_s === 0 ? 0 : Math.max(MIN_LOG_EVERY_S, Number(raw.log_every_s) || DEFAULT_LOG_EVERY_S), match: typeof raw.match === 'string' ? raw.match : '', seen: raw.seen && typeof raw.seen === 'object' ? raw.seen : {} }
  return saved
}
function save(): void {
  const s = load(), keys = Object.keys(s.seen); if (keys.length > 5000) for (const k of keys.slice(0, keys.length - 4000)) delete s.seen[k]
  try { const f = runWatchFile(); mkdirSync(dirname(f), { recursive: true }); const tmp = `${f}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(s, null, 1), { mode: 0o600 }); renameSync(tmp, f) } catch { /* the watch keeps going in memory */ }
}
function reset() { observer = null; saved = null; podMap.clear(); runMap.clear(); notes.length = 0; unreadable.clear(); startedAt = null; lastRead = null; stopTimer() }
const note = (s: string) => { if (notes.length && notes[notes.length - 1].slice(9) === s) return; notes.push(`${deps.now().toISOString().slice(11, 19)} ${s}`); if (notes.length > 50) notes.shift() }

const rowOf = (p: { id: string; name: string }, r: comfyruns.ComfyRun, first: string, problems?: string[]): RunRow => {
  const d = r.error_detail, f = r.failure
  return { pod_id: p.id, pod_name: p.name, prompt_id: r.prompt_id, status: r.status, workflow: r.workflow, started_at: r.started_at, duration_s: r.duration_s, outputs: r.outputs || [], first_seen: first,
    ...(r.status === 'error' ? { message: d?.message || r.error || f?.message || '', node: [d?.node_type, d?.node_id ? `#${d.node_id}` : ''].filter(Boolean).join(' '), exception: d?.exception_type || undefined, missing_models: f?.missing_models?.map((m) => m.name), recovery: f?.recovery, retryable: f?.retryable, problems, traceback: d?.traceback?.slice(-12) } : {}) }
}
const secs = (s: number | null) => (s == null ? '' : s >= 90 ? `${(s / 60).toFixed(1)} min` : `${Math.round(s)} s`)
/** One finished run into the History, once. */
function record(r: RunRow) {
  const out = r.outputs.map((o) => `${o.subfolder ? `${o.subfolder}/` : ''}${o.filename}`)
  history.record({ kind: 'job', job: 'run', state: r.status === 'success' ? 'done' : 'failed', ...(r.started_at ? { started_at: r.started_at } : {}), what: r.workflow || `run ${r.prompt_id}`, pod_id: r.pod_id, pod_name: r.pod_name,
    ...(r.status === 'error' ? { error: [r.message, r.node ? `at ${r.node}` : '', r.exception ? `(${r.exception})` : ''].filter(Boolean).join(' ').slice(0, 400) } : {}),
    detail: [`seen on the pod by the run watch`, secs(r.duration_s), r.status === 'success' ? `${out.length} output(s)${out.length ? `: ${out.slice(0, 4).join(', ')}${out.length > 4 ? `, +${out.length - 4}` : ''}` : ''}` : r.recovery || '', r.missing_models?.length ? `missing: ${r.missing_models.join(', ')}` : ''].filter(Boolean).join(' · ') } as never)
}

const lastLog = new Map<string, number>()
/** One read of every pod (idempotent; a failure is a note). Returns how many runs were written to the History. */
export async function tick(): Promise<number> {
  const s = load(), now = deps.now().toISOString(); let wrote = 0
  if (deps.limited?.()) { note("RunPod is limiting requests: the watch waits and does not ask"); return 0 }   // RunPod said wait: not even a local attempt, and the same note is not repeated every minute
  let list
  const match = observer ? observer.match : s.match
  try { list = (await deps.listPods()).filter((p) => !match || String(p.name).includes(match)) } catch (e) { note(`pod list failed: ${String((e as Error).message).slice(0, 120)}`); return 0 }
  lastRead = now
  const seen = new Set(list.map((p) => p.id))
  for (const p of list) {
    const was = podMap.get(p.id)
    if (!was) { podMap.set(p.id, { id: p.id, name: p.name, gpu: p.gpu, status: p.status, first_seen: now, last_seen: now }); emit('pod_new', { pod_id: p.id, name: p.name, gpu: p.gpu, status: p.status }) }
    else { if (was.status !== p.status) emit('pod_status', { pod_id: p.id, name: p.name, from: was.status, to: p.status, text: (p as { status_text?: string }).status_text }); Object.assign(was, { status: p.status, gpu: p.gpu, last_seen: now, gone_at: undefined }) }
  }
  for (const was of podMap.values()) if (!seen.has(was.id) && !was.gone_at && (!match || String(was.name).includes(match))) { was.gone_at = now; emit('pod_gone', { pod_id: was.id, name: was.name }) }
  // every running pod's log is kept: saved every log_every_s (default 3 minutes, 0 = never) so what a pod printed is still there when it is stopped or gone (the Activity window's History reads these)
  for (const p of list.filter((x) => x.status === 'running')) {
    const at = lastLog.get(p.id) || 0
    if (!observer && deps.saveLog && s.log_every_s > 0 && Date.parse(now) - at >= s.log_every_s * 1000) { lastLog.set(p.id, Date.parse(now)); try { await deps.saveLog(p.id) } catch (e) { note(`${p.name}: log not saved (${String((e as Error).message).slice(0, 100)})`) } }
  }
  for (const p of list.filter((x) => x.status === 'running' && x.web_ui_url && x.comfy_ready !== false)) {
    let rs: comfyruns.ComfyRun[]
    try { rs = await deps.runs(p.id) } catch (e) { if (!unreadable.has(p.id)) { unreadable.add(p.id); note(`${p.name}: ComfyUI history not readable yet (${String((e as Error).message).slice(0, 100)})`) } continue }
    unreadable.delete(p.id)
    for (const r of rs) {
      const key = `${p.id}:${r.prompt_id}`, was = runMap.get(key)
      let problems = was?.problems
      const finished = r.status === 'success' || r.status === 'error'
      if (r.status === 'error' && !problems) problems = await deps.problems(p.id)
      const row = rowOf(p, r, was?.first_seen || now, problems); runMap.set(key, row)
      if (!was) emit('run_new', { pod_id: p.id, prompt_id: r.prompt_id, status: r.status, workflow: r.workflow })
      else if (was.status !== r.status) emit('run_status', { pod_id: p.id, prompt_id: r.prompt_id, from: was.status, to: r.status, workflow: r.workflow, duration_s: r.duration_s, error: row.message })
      if (finished && !observer && !s.seen[key]) { s.seen[key] = r.status; record(row); wrote++ }
    }
  }
  if (wrote && !observer) save()
  return wrote
}

// ----- the switch and the timer -----
let timer: ReturnType<typeof setInterval> | null = null
function stopTimer() { if (timer) { clearInterval(timer); timer = null } }
function runTimer() { stopTimer(); timer = setInterval(() => { void timedTick('runwatch.tick', () => tick()) }, load().every_s * 1000); if (typeof timer === 'object' && 'unref' in timer) timer.unref(); startedAt ||= deps.now().toISOString(); void timedTick('runwatch.tick', () => tick()) }
/** Turn the watch on (every_s at least 15, default 60; match: only pods whose name contains it). Remembered: the app resumes it at start (`resume`). */
export function start(o: { every_s?: number; log_every_s?: number; match?: string } = {}): Status {
  const s = load()
  if (o.log_every_s != null) { const n = Number(o.log_every_s); if (!Number.isFinite(n) || (n !== 0 && n < MIN_LOG_EVERY_S)) throw new Error(`Save the pods' logs no more often than every ${MIN_LOG_EVERY_S} seconds, or 0 for never (log_every_s is ${o.log_every_s})`); s.log_every_s = Math.round(n) }
  if (o.every_s != null) { const n = Number(o.every_s); if (!Number.isFinite(n) || n < MIN_EVERY_S) throw new Error(`Read no more often than every ${MIN_EVERY_S} seconds (every_s is ${o.every_s})`); s.every_s = Math.round(n) }
  if (typeof o.match === 'string') s.match = o.match.trim()
  s.enabled = true; save(); runTimer(); return status()
}
export function stop(): Status { const s = load(); s.enabled = false; save(); stopTimer(); return status() }
/** At app start: the watch is on unless it was switched off (a first run has no file: on), so every run seen while the app runs is recorded. */
export function resume(): void { if (load().enabled && !timer) runTimer() }
export function status(): Status {
  const s = load(), runs = [...runMap.values()].sort((a, b) => String(b.started_at || b.first_seen).localeCompare(String(a.started_at || a.first_seen)))
  return { enabled: observer ? false : s.enabled, every_s: s.every_s, log_every_s: s.log_every_s, match: observer ? observer.match : s.match, started_at: startedAt, last_read: lastRead,
    totals: { succeeded: runs.filter((r) => r.status === 'success').length, failed: runs.filter((r) => r.status === 'error').length, running: runs.filter((r) => r.status === 'running' || r.status === 'pending').length }, pods: [...podMap.values()], runs, notes: [...notes] }
}

/** The session as Markdown: what succeeded, what failed and why. */
export function report(): string {
  const st = status(), ok = st.runs.filter((r) => r.status === 'success'), bad = st.runs.filter((r) => r.status === 'error')
  const L = ['# Run report', '', `Watching ${st.match ? `pods matching "${st.match}"` : 'every pod'}${st.started_at ? ` since ${st.started_at}` : ''}; last read ${st.last_read || 'never'}.`, '', '## Summary', '', `- **${st.totals.succeeded} succeeded**, **${st.totals.failed} failed**, ${st.totals.running} running or waiting, on ${st.pods.length} pod(s).`,
    ]
  const byWf = new Map<string, { ok: number; bad: number; live: number }>()
  for (const r of st.runs) { const k = r.workflow || '(started in ComfyUI)', e = byWf.get(k) || { ok: 0, bad: 0, live: 0 }; if (r.status === 'success') e.ok++; else if (r.status === 'error') e.bad++; else e.live++; byWf.set(k, e) }
  if (byWf.size) { L.push('', '| Workflow | Succeeded | Failed | Running |', '|---|---|---|---|'); for (const [k, e] of [...byWf].sort()) L.push(`| ${k} | ${e.ok} | ${e.bad} | ${e.live} |`) }
  L.push('', '## Pods', '', '| Pod | Name | Card | Now | First seen | Last seen | Runs (ok / failed) |', '|---|---|---|---|---|---|---|')
  for (const p of st.pods) { const rs = st.runs.filter((r) => r.pod_id === p.id); L.push(`| ${p.id} | ${p.name} | ${p.gpu || ''} | ${p.gone_at ? `gone ${p.gone_at}` : p.status} | ${p.first_seen} | ${p.last_seen} | ${rs.filter((r) => r.status === 'success').length} / ${rs.filter((r) => r.status === 'error').length} |`) }
  L.push('', '## Runs', '', '| Outcome | Pod | Workflow | Took | Outputs |', '|---|---|---|---|---|')
  for (const r of st.runs) L.push(`| ${r.status === 'success' ? '✅ success' : r.status === 'error' ? '❌ FAILED' : `⏳ ${r.status}`} | ${r.pod_name} | ${r.workflow || r.prompt_id} | ${secs(r.duration_s)} | ${r.outputs.length} |`)
  if (ok.length) { L.push('', '## What the successful runs wrote', ''); for (const r of ok) L.push(`- **${r.workflow || r.prompt_id}** on ${r.pod_name} (${secs(r.duration_s)}): ${r.outputs.map((o) => `${o.subfolder ? `${o.subfolder}/` : ''}${o.filename}`).slice(0, 8).join(', ') || 'no files listed'}`) }
  if (bad.length) {
    L.push('', '## Failures', '')
    for (const r of bad) L.push(`### ❌ ${r.workflow || r.prompt_id} on ${r.pod_name}`, '', `- Run \`${r.prompt_id}\`, started ${r.started_at || 'unknown'}, ${r.duration_s != null ? `ran ${secs(r.duration_s)}` : 'no duration'}`, `- Message: ${r.message || '(none)'}`,
      ...(r.node ? [`- Node: ${r.node}`] : []), ...(r.exception ? [`- Exception: ${r.exception}`] : []), ...(r.missing_models?.length ? [`- Missing models: ${r.missing_models.join(', ')}`] : []), ...(r.recovery ? [`- What to do: ${r.recovery}`] : []),
      ...(r.problems?.length ? ['- From the pod log:', ...r.problems.map((x) => `  - ${x}`)] : []), ...(r.traceback?.length ? ['', '```', ...r.traceback, '```'] : []), '')
  }
  if (st.notes.length) L.push('', '## Notes', '', ...st.notes.map((n) => `- ${n}`))
  return `${L.join('\n')}\n`
}
