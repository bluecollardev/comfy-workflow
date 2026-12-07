/**
 * Pod logs, kept (Lucas, 2026-11-20: "don't delete the logs when done for the pods", "a way to export pod logs at the end of each run").
 * A pod's logs go with the pod when it is deleted, so they are written to a file in the app's config folder at the end of each run task and just before a pod is deleted,
 * and on demand (the `pod_logs` MCP tool). Nothing deletes a log by itself: only `purge`, which a person asks for (one pod's logs, or all) and confirms. The file holds the RunPod container and system log, and ComfyUI's own server log while the pod runs.
 */
import { mkdir, readFile, readdir, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { CoreError, bad } from './errors.js'
import * as history from './history.js'
import * as comfyruns from './comfyruns.js'
import * as pods from './pods.js'
import * as podnames from './podnames.js'
import * as rp from './runpod.js'
import { configDir } from './paths.js'

export const logsDir = () => process.env.POD_LOGS_DIR || join(configDir(), 'pod-logs')
export interface SavedLog { name: string; path: string; bytes: number; modified: string }
export interface Deps { now(): Date; container(podId: string, signal: AbortSignal, o?: { quiet_ms?: number; total_ms?: number }): Promise<{ ts: string; source: string; line: string }[]>; comfy(podId: string): Promise<string[]>; name(podId: string): string }
const defaults = (): Deps => ({
  now: () => new Date(),
  name: (id) => podnames.get(id) || id,
  container: async (podId, signal, o) => {
    const out: { ts: string; source: string; line: string }[] = []
    let quiet: NodeJS.Timeout | null = null
    const ac = new AbortController(), stop = () => ac.abort(), kick = () => { if (quiet) clearTimeout(quiet); quiet = setTimeout(stop, o?.quiet_ms ?? 6000) }
    const total = setTimeout(stop, o?.total_ms ?? 25_000); signal.addEventListener('abort', stop, { once: true }); kick()
    try { await pods.logs(podId, { tail: 3000 }, (e) => { out.push({ ts: e.ts, source: e.source, line: e.line }); kick() }, ac.signal) } catch { /* what arrived is kept */ } finally { clearTimeout(total); if (quiet) clearTimeout(quiet) }
    return out
  },
  comfy: async (podId) => { try { return (await comfyruns.logs(podId, { level: 'all', lines: 2000 })).entries.map((e) => `${e.ts ?? ''} [${e.level}] ${e.text}`.trim()) } catch (e) { return [`(ComfyUI's own log could not be read: ${(e as Error).message})`] } },
})
let deps: Deps = defaults()
export const setDeps = (d: Partial<Deps> | null) => { deps = d ? { ...deps, ...d } : defaults() }
const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80)

/** Write the pod's logs to a new file (never over an old one) and say where. */
export async function save(podId: string, o: { reason?: string } = {}): Promise<SavedLog & { lines: number }> {
  const id = String(podId ?? '').trim(); if (!id || !/^[A-Za-z0-9]+$/.test(id)) throw bad('Give the pod id (pod_id)')
  const now = deps.now(), day = now.toISOString().slice(0, 10), stamp = now.toISOString().slice(11, 19).replace(/:/g, '')
  const [container, comfy] = await Promise.all([deps.container(id, new AbortController().signal), deps.comfy(id)])
  const name = deps.name(id), head = [`pod ${id}${name !== id ? ` (${name})` : ''}`, `saved ${now.toISOString()}`, `why ${o.reason || 'asked for'}`, '']
  const body = [...head, `--- RunPod container and system log (${container.length} lines) ---`, ...container.map((e) => `${e.ts} ${e.source} ${e.line}`), '', `--- ComfyUI server log (${comfy.length} lines) ---`, ...comfy, ''].join('\n')
  const dir = join(logsDir(), day); await mkdir(dir, { recursive: true })
  let file = join(dir, `${safe(name)}_${id}_${stamp}.log`)
  for (let n = 1; ; n++) {   // never over an old file: a second save in the same second gets its own name
    try { await writeFile(file, body, { flag: 'wx' }); break } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; file = join(dir, `${safe(name)}_${id}_${stamp}-${n}.log`) }
  }
  const st = await stat(file).catch(() => null)
  return { name: basename(file), path: file, bytes: st?.size ?? body.length, modified: now.toISOString(), lines: container.length + comfy.length }
}
/** The saved logs, newest first. */
export async function list(o: { pod_id?: string } = {}): Promise<{ logs: SavedLog[]; dir: string }> {
  const out: SavedLog[] = []
  for (const day of await readdir(logsDir()).catch(() => [] as string[])) {
    for (const f of await readdir(join(logsDir(), day)).catch(() => [] as string[])) {
      if (!f.endsWith('.log') || (o.pod_id && !f.includes(`_${o.pod_id}_`))) continue
      const p = join(logsDir(), day, f), st = await stat(p).catch(() => null); if (st) out.push({ name: `${day}/${f}`, path: p, bytes: st.size, modified: st.mtime.toISOString() })
    }
  }
  return { logs: out.sort((a, b) => b.modified.localeCompare(a.modified)), dir: logsDir() }
}
/** One saved log's text (the last `tail` lines when given). */
export async function read(name: string, o: { tail?: number } = {}): Promise<{ name: string; text: string }> {
  const n = String(name ?? ''); if (!/^\d{4}-\d\d-\d\d\/[A-Za-z0-9._-]+\.log$/.test(n)) throw bad('Give a log name from the list (day/file.log)')
  const text = await readFile(join(logsDir(), n), 'utf8').catch(() => { throw new CoreError(404, `No such saved log: ${n}`) })
  const lines = text.split('\n'), t = Number(o.tail); return { name: n, text: t > 0 ? lines.slice(-t).join('\n') : text }
}
/** Delete saved logs, only when a person asked and confirmed: one pod's (pod_id), or all of them. Only files this module wrote, inside its own folder. */
export async function purge(o: { pod_id?: string; confirmed?: boolean } = {}): Promise<{ deleted: number; bytes: number }> {
  if (o.confirmed !== true) throw bad('Deleting saved pod logs needs the person to say yes first (confirmed: true)')
  if (o.pod_id !== undefined && !/^[A-Za-z0-9]+$/.test(String(o.pod_id))) throw bad('pod_id is not a pod id')
  const { logs } = await list(o.pod_id ? { pod_id: o.pod_id } : {})
  let bytes = 0
  for (const l of logs) { if (!l.path.startsWith(logsDir())) continue; await unlink(l.path); bytes += l.bytes }
  for (const day of await readdir(logsDir()).catch(() => [] as string[])) await rmdir(join(logsDir(), day)).catch(() => undefined)   // an empty day folder goes; a full one stays
  history.record({ kind: 'change', area: 'outputs', action: 'pod logs deleted', what: o.pod_id ? `pod ${o.pod_id}` : 'all pods', detail: `${logs.length} saved log(s), ${bytes} bytes, by the person's request` })
  return { deleted: logs.length, bytes }
}

// ----- one viewer for several pods (docs/ADR-080) -----

export type Level = 'error' | 'warning' | 'info'
/** `event` entries are the History's lines for the pod (created, started, stopped, a run that succeeded or failed, a pull, a sync...): `what` names it, `state` is its outcome. */
export interface MergedEntry { ts: string | null; pod_id: string; pod_name: string; source: 'container' | 'comfy' | 'saved' | 'event'; level: Level; text: string; what?: string; state?: string }
export interface MergedPod { id: string; name: string; live: number; saved: number; note?: string }
export interface Merged { entries: MergedEntry[]; pods: MergedPod[]; truncated: boolean; total: number }
const levelOf = (text: string): Level => (/\b(error|exception|traceback|failed|fatal|cuda out of memory|oom)\b/i.test(text) ? 'error' : /\b(warn|warning)\b/i.test(text) ? 'warning' : 'info')
const TS = /^(\d{4}-\d\d-\d\dT[\d:.]+Z?)\s/
/** A saved log's lines back into entries: the container section (`ts source line`) and the ComfyUI section (`ts [level] text`); the header and the section titles are skipped. */
export function parseSaved(text: string, pod: { id: string; name: string }): MergedEntry[] {
  const out: MergedEntry[] = []
  let section: 'container' | 'comfy' | null = null
  for (const raw of text.split('\n')) {
    if (raw.startsWith('--- RunPod container')) { section = 'container'; continue }
    if (raw.startsWith('--- ComfyUI server log')) { section = 'comfy'; continue }
    if (!section || !raw.trim()) continue
    const base = { pod_id: pod.id, pod_name: pod.name, source: 'saved' as const }
    if (section === 'comfy') { const m = /^(\S*)\s*\[(error|warning|info)\]\s?(.*)$/.exec(raw); out.push(m ? { ...base, ts: m[1] || null, level: m[2] as Level, text: m[3] } : { ...base, ts: null, level: levelOf(raw), text: raw }); continue }
    const m = TS.exec(raw), rest = m ? raw.slice(m[0].length) : raw
    out.push({ ...base, ts: m ? m[1] : null, level: levelOf(rest), text: rest.replace(/^(stdout|stderr|system|container)\s/, (s) => `[${s.trim()}] `) })
  }
  return out
}
/**
 * The logs of several pods in one list, oldest first, each line tagged with its pod. mode live (default, the tail): a running pod's live RunPod container and ComfyUI logs; a pod that
 * is stopped (or whose live read gave nothing) shows the newest log the app saved for it. mode history: only the saved logs, every file of each pod (newest 30; `since` an ISO day or
 * time keeps the files modified after it), the lines repeated between snapshots shown once. level: all | warnings (warnings and
 * errors) | errors; text: only lines containing it; lines: the newest N (default 1000, at most 5000). At most 100 pods, read 8 at a time. Read-only; a pod that cannot be read is a note on that pod.
 */
export const MAX_PODS = 100
/** The newest `cap` lines, but no pod is left out: each first keeps its own newest share, and what is left goes to the newest of the rest. Order is kept. */
export function shareOut<T extends { pod_id: string }>(entries: T[], cap: number): T[] {
  if (entries.length <= cap) return entries
  const share = Math.max(1, Math.floor(cap / new Set(entries.map((e) => e.pod_id)).size)), had = new Map<string, number>(), keep = new Array<boolean>(entries.length).fill(false)
  let n = 0
  for (let i = entries.length - 1; i >= 0 && n < cap; i--) { const c = had.get(entries[i].pod_id) ?? 0; if (c < share) { keep[i] = true; had.set(entries[i].pod_id, c + 1); n++ } }
  for (let i = entries.length - 1; i >= 0 && n < cap; i--) if (!keep[i]) { keep[i] = true; n++ }
  return entries.filter((_, i) => keep[i])
}
const READ_AT_ONCE = 8   // pods read at the same time: 54 at once would be 108 RunPod/SSH reads in one burst
async function inBatches<T, R>(items: T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length); let next = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]) } }))
  return out
}
export async function merged(o: { pod_ids?: string[]; level?: string; text?: string; lines?: number; mode?: 'live' | 'history'; since?: string; events?: boolean; changes?: boolean } = {}): Promise<Merged> {
  const ids = [...new Set((o.pod_ids || []).map(String))]
  if (!ids.length && o.changes !== true) throw bad('Choose at least one pod (pod_ids)')
  if (ids.some((id) => !/^[A-Za-z0-9]+$/.test(id))) throw bad('pod_ids holds something that is not a pod id')
  if (ids.length > MAX_PODS) throw bad(`At most ${MAX_PODS} pods at once`)
  const level = o.level || 'all'; if (!['all', 'warnings', 'errors'].includes(level)) throw bad('level is all, warnings or errors')
  const cap = Math.min(5000, Math.max(1, Math.floor(Number(o.lines)) || 1000)), needle = String(o.text ?? '').trim().toLowerCase(), history_ = o.mode === 'history'
  if (o.mode && !['live', 'history'].includes(o.mode)) throw bad('mode is live or history')
  const since = o.since ? Date.parse(o.since) : NaN; if (o.since && Number.isNaN(since)) throw bad('since is a date or an ISO time')
  const perPod = await inBatches(ids, READ_AT_ONCE, async (id) => {
    const name = deps.name(id), pod: MergedPod = { id, name, live: 0, saved: 0 }, entries: MergedEntry[] = []
    const seen = new Set<string>()
    {   // live: the pod's own logs now; History mode adds them too (a running pod's lines are history as soon as they are printed), minus what a saved log repeats
      try {
        const [container, comfy] = await Promise.all([deps.container(id, new AbortController().signal, { quiet_ms: 1500, total_ms: 8000 }), deps.comfy(id)])   // the tail is read fast: a log that has stopped for 1.5 s is all there is
        for (const e of container) entries.push({ ts: e.ts || null, pod_id: id, pod_name: name, source: 'container', level: levelOf(e.line), text: e.line })
        for (const raw of comfy) {
          const m = /^(\S*)\s*\[(error|warning|info)\]\s?(.*)$/.exec(raw)
          if (raw.startsWith("(ComfyUI's own log could not be read")) { if (!history_ && !/is not running/.test(raw)) pod.note = raw.slice(1, -1); continue }   // a stopped pod has no live ComfyUI log: that is not news, the saved log is shown below
          entries.push(m ? { ts: m[1] || null, pod_id: id, pod_name: name, source: 'comfy', level: m[2] as Level, text: m[3] } : { ts: null, pod_id: id, pod_name: name, source: 'comfy', level: levelOf(raw), text: raw })
        }
        pod.live = entries.length
        for (const e of entries) seen.add(`${e.ts}|${e.text}`)   // (a saved line is compared without its [stdout] / [stderr] tag)
      } catch (e) { if (!history_) pod.note = String((e as Error).message).slice(0, 160) }
    }
    // a pod that is stopped can still hand back its container's last lines (often only the shutdown): without ComfyUI's own lines the saved logs are read too
    if (history_ || !pod.live || !entries.some((e) => e.source === 'comfy')) {
      const { logs } = await list({ pod_id: id })
      const files = (history_ ? logs.filter((l) => Number.isNaN(since) || Date.parse(l.modified) >= since).slice(0, 60) : logs.slice(0, 5))   // list is newest first; the newest few, as a save made after the stop can hold next to nothing
      for (const f of files.reverse()) {
        try {
          for (const e of parseSaved((await read(f.name)).text, { id, name })) { const k = `${e.ts}|${e.text.replace(/^\[(stdout|stderr|system|container)\] /, '')}`; if (seen.has(k)) continue; seen.add(k); entries.push(e); pod.saved++ }
        } catch { /* an unreadable file is skipped */ }
      }
      if (!files.length) pod.note = pod.note ? `${pod.note}; no saved log either` : history_ ? 'no saved log for this pod' : 'no live log and no saved log'
      else if (!history_) pod.note = `${pod.note ? `${pod.note}; ` : ''}showing the log saved ${files[0].modified.slice(0, 16).replace('T', ' ')}`
    }
    return { pod, entries }
  })
  // the History's own lines for these pods (lifecycle, runs, pulls, syncs), in the same list: pods and runs together
  const evs: MergedEntry[] = []
  const price = (n?: number | null) => (n ? ` · $${n}/h` : '')
  if (o.events !== false) for (const e of history.list({ limit: 5000 })) {
    const id = (e as { pod_id?: string }).pod_id || ''
    if (id ? !ids.includes(id) : (o.changes !== true || e.kind === 'pod')) continue   // a line with no pod (a volume made, the configuration saved) comes only with changes: true
    if (!Number.isNaN(since) && Date.parse(e.ts) < since) continue
    const name = id ? perPod.find((p) => p.pod.id === id)?.pod.name || id : '(app)'
    if (e.kind === 'pod') evs.push({ ts: e.ts, pod_id: id, pod_name: name, source: 'event', level: 'info', what: `pod ${e.action}`, state: e.action, text: `pod ${e.action}${e.gpu ? ` · ${e.gpu}` : ''}${price(e.cost_per_hr)}${e.datacenter ? ` · ${e.datacenter}` : ''}${e.detail ? ` · ${e.detail}` : ''}` })
    else if (e.kind === 'change') evs.push({ ts: e.ts, pod_id: '', pod_name: '(app)', source: 'event', level: 'info', what: e.area, state: 'change', text: `${e.action} ${e.what}${e.detail ? ` · ${e.detail}` : ''}` })
    else evs.push({ ts: e.ts, pod_id: id, pod_name: name, source: 'event', level: e.state === 'failed' ? 'error' : e.state === 'done' ? 'info' : 'warning', what: e.job, state: e.state, text: `${e.job} ${e.state}: ${e.what}${e.error ? ` — ${e.error}` : ''}${e.detail ? ` · ${e.detail}` : ''}` })
  }
  perPod.push({ pod: { id: '', name: '', live: 0, saved: 0 }, entries: evs })
  let all = perPod.flatMap((p, pi) => p.entries.map((e, i) => ({ e, k: [e.ts || '', pi, i] as [string, number, number] })))
  all.sort((a, b) => (a.k[0] && b.k[0] ? a.k[0].localeCompare(b.k[0]) : 0) || a.k[1] - b.k[1] || a.k[2] - b.k[2])   // by time; a line without one stays where its pod put it
  let entries = all.map((x) => x.e)
  if (level !== 'all') entries = entries.filter((e) => (level === 'errors' ? e.level === 'error' : e.level !== 'info'))
  if (needle) entries = entries.filter((e) => e.text.toLowerCase().includes(needle) || e.pod_name.toLowerCase().includes(needle))
  const total = entries.length
  return { entries: shareOut(entries, cap), pods: perPod.slice(0, ids.length).map((p) => p.pod), truncated: total > cap, total }
}
