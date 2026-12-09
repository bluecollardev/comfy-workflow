/**
 * Idle stop: a pod that has had nothing queued in its ComfyUI for N minutes is stopped.
 *
 * RunPod bills a running pod by the hour whether or not it renders, and the one bill nobody plans
 * for is the pod someone forgot. Each pod created with idle_stop_minutes > 0 is registered here
 * (~/.config/runpod-pod-manager/idle.json); a sweep probes each registered running pod's ComfyUI
 * through RunPod's proxy: /queue (anything running or pending) and /history (a new prompt finished).
 * Either counts as activity. After N quiet minutes the pod is stopped and the entry dropped. A pod
 * the probe cannot reach is treated as quiet: a pod that is up but unreachable still costs money.
 *
 * ComfyUI's queue is not the only way a pod works. The app's own jobs (a volume sync to storage, a models
 * fetch, a clone, a bucket sync, a publish, a Sync, a run of graphs ...) use a pod over ssh and leave its
 * queue empty. `jobsregistry.podsInUse()` is the one list of pods any app job is using; a pod on it is never
 * stopped, and its quiet clock restarts when the last job on it ends, so it is stopped after the full quiet
 * period and not a tick after its job (2026-12-09: a volume sync and a fetch pod were stopped mid-job).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { idleFile } from './paths.js'
import * as history from './history.js'
import * as jobsregistry from './jobsregistry.js'

export interface IdleEntry { minutes: number; last_activity: string; last_prompt: string | null }
export interface ProbeResult { busy: boolean; last_prompt: string | null; reachable: boolean }
export const PROBE_EVERY_MS = 60_000
export const STARTUP_GRACE_S = 15 * 60   // a pod pulling its image answers nothing; it is not idle until it has been up this long

/** RunPod's HTTP proxy for a pod port. */
export const proxyUrl = (podId: string, port = 8188) => `https://${podId}-${port}.proxy.runpod.net`

export function load(): Record<string, IdleEntry> {
  const f = idleFile()
  if (!existsSync(f)) return {}
  try { return JSON.parse(readFileSync(f, 'utf8')) } catch { return {} }
}

export function save(reg: Record<string, IdleEntry>): void {
  const f = idleFile()
  mkdirSync(dirname(f), { recursive: true })
  writeFileSync(f, JSON.stringify(reg, null, 2) + '\n')
}

/** Watch a pod; minutes <= 0 removes it from the watch. */
export function register(podId: string, minutes: number, now = new Date()): void {
  const reg = load()
  if (minutes <= 0) delete reg[podId]
  else reg[podId] = { minutes: Math.floor(minutes), last_activity: now.toISOString(), last_prompt: null }
  save(reg)
}

export function forget(podId: string): void {
  const reg = load()
  if (podId in reg) { delete reg[podId]; save(reg) }
}

export const entry = (podId: string): IdleEntry | undefined => load()[podId]

/** What ComfyUI on the pod is doing, through RunPod's proxy. */
export async function probe(podId: string, fetchFn: typeof fetch = fetch): Promise<ProbeResult> {
  const base = proxyUrl(podId)
  try {
    const q = (await (await fetchFn(`${base}/queue`, { signal: AbortSignal.timeout(8000) })).json()) as { queue_running?: unknown[]; queue_pending?: unknown[] }
    const busy = !!(q.queue_running?.length || q.queue_pending?.length)
    const h = (await (await fetchFn(`${base}/history?max_items=1`, { signal: AbortSignal.timeout(8000) })).json()) as Record<string, unknown>
    const last = h && typeof h === 'object' ? Object.keys(h)[0] ?? null : null
    return { busy, last_prompt: last, reachable: true }
  } catch {
    return { busy: false, last_prompt: null, reachable: false }
  }
}

/** Update one registry entry from a probe; returns the entry and whether to stop now. `uptimeS` is RunPod's
 *  uptime for the pod: while it is younger than the start-up grace it is never stopped, since a pod that is
 *  still pulling its image answers nothing and would otherwise count as idle. */
export function decide(e: IdleEntry, p: ProbeResult, now: Date, uptimeS: number | null = null): [IdleEntry, boolean] {
  const out = { ...e }
  const active = p.busy || (!!p.last_prompt && p.last_prompt !== e.last_prompt)
  if (p.last_prompt) out.last_prompt = p.last_prompt
  if (active) { out.last_activity = now.toISOString(); return [out, false] }
  if (uptimeS != null && uptimeS < STARTUP_GRACE_S && !p.reachable) { out.last_activity = now.toISOString(); return [out, false] }
  const quietS = (now.getTime() - new Date(e.last_activity).getTime()) / 1000
  return [out, quietS >= e.minutes * 60]
}

/** Other parts of the core that know a pod is working even when ComfyUI does not answer the probe (a run of graphs is on it, a queue task is attached to it). A pod any of them calls busy is never idle-stopped:
 *  a heavy graph can keep ComfyUI from answering /queue in 8 seconds, and an unreachable pod counts as quiet. */
const busyChecks: ((podId: string) => boolean)[] = []
export const addBusyCheck = (f: (podId: string) => boolean): void => { if (!busyChecks.includes(f)) busyChecks.push(f) }
const knownBusy = (podId: string): boolean => busyChecks.some((f) => { try { return f(podId) } catch { return false } })

export type Running = Set<string> | Map<string, number | null>   // ids, or ids with RunPod's uptime in seconds

const wasInUse = new Set<string>()      // pods an app job was using at the previous sweep: when one is free again, its quiet clock starts then
const skipLogged = new Set<string>()    // `pod|job` pairs whose skipped stop is already in the History: once per job, not once per tick
export const resetInUse = (): void => { wasInUse.clear(); skipLogged.clear() }

/** One pass over the registry. `running` lists the pods RunPod says are running (with uptime when known); `stop` stops one. */
export async function sweep(running: () => Promise<Running> | Running, stop: (id: string) => Promise<void> | void,
  probeFn: (id: string) => Promise<ProbeResult> = probe, now = new Date()): Promise<string[]> {
  const reg = load()
  if (!Object.keys(reg).length) return []
  const live = await running()
  const inUse = await jobsregistry.podsInUse().catch((err) => { console.error(`idle: could not list the pods in use: ${(err as Error).message}`); return new Map<string, jobsregistry.PodUse[]>() })
  for (const k of [...skipLogged]) { const [pod, job] = k.split('|'); if (!inUse.get(pod)?.some((u) => u.job_id === job)) skipLogged.delete(k) }   // the job is over: a later job on the pod may be logged again
  const stopped: string[] = []
  for (const podId of Object.keys(reg)) {
    if (!live.has(podId)) continue   // stopped or gone: keep the entry in case it is resumed
    const uptime = live instanceof Map ? live.get(podId) ?? null : null
    const probed = await probeFn(podId)
    const uses = inUse.get(podId)
    if (uses?.length) {
      wasInUse.add(podId)
      if (decide(reg[podId], probed, now, uptime)[1]) {   // quiet long enough to stop, held by an app job: say so, once per job
        for (const u of uses) {
          const key = `${podId}|${u.job_id}`; if (skipLogged.has(key)) continue; skipLogged.add(key)
          history.record({ kind: 'change', area: 'pod', action: 'idle stop skipped', what: podId, detail: `pod ${podId} had been quiet ${Math.round((now.getTime() - new Date(reg[podId].last_activity).getTime()) / 60_000)} min (idle stop ${reg[podId].minutes} min) but "${u.label}" (${u.kind}${u.external ? ', another process' : ''}, job ${u.job_id}) is using it; the quiet clock restarts when the job ends` })
        }
      }
    } else if (wasInUse.delete(podId)) reg[podId] = { ...reg[podId], last_activity: now.toISOString() }   // its last job just ended: the quiet period counts from now
    const [e, stopNow] = decide(reg[podId], knownBusy(podId) || uses?.length ? { ...probed, busy: true } : probed, now, uptime)
    reg[podId] = e
    if (stopNow) {
      try { await stop(podId); stopped.push(podId); delete reg[podId] } catch (err) { console.error(`idle stop of ${podId} failed: ${(err as Error).message}`) }
    }
  }
  save(reg)
  return stopped
}

/** The loop an adapter starts: sweep every minute, forever, never throwing. Returns a stop function. */
export function loop(running: () => Promise<Running> | Running, stop: (id: string) => Promise<void> | void): () => void {
  const timer = setInterval(() => { sweep(running, stop).catch((e) => console.error(`idle sweep failed: ${(e as Error).message}`)) }, PROBE_EVERY_MS)
  return () => clearInterval(timer)
}
