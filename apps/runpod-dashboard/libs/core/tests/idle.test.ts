import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as history from '../src/history.js'
import * as idle from '../src/idle.js'
import * as jobsregistry from '../src/jobsregistry.js'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { configDir } from '../src/paths.js'
import { scratch } from './helpers.js'

beforeEach(() => { scratch(); jobsregistry.reset(); idle.resetInUse() })
afterEach(() => { jobsregistry.reset() })
const minutesAgo = (now: Date, n: number) => new Date(now.getTime() - n * 60_000).toISOString()

describe('idle', () => {
  it('decides from the probe', () => {
    const now = new Date()
    const e = { minutes: 30, last_activity: minutesAgo(now, 45), last_prompt: 'a' }
    expect(idle.decide(e, { busy: true, last_prompt: 'a', reachable: true }, now)[1]).toBe(false)          // rendering: never stop
    const [e2, stop] = idle.decide(e, { busy: false, last_prompt: 'b', reachable: true }, now)             // a new prompt finished: activity
    expect(stop).toBe(false); expect(e2.last_prompt).toBe('b'); expect(e2.last_activity).toBe(now.toISOString())
    expect(idle.decide(e, { busy: false, last_prompt: 'a', reachable: true }, now)[1]).toBe(true)          // quiet 45 > 30 min
    expect(idle.decide(e, { busy: false, last_prompt: null, reachable: false }, now)[1]).toBe(true)        // unreachable still bills
    expect(idle.decide({ minutes: 30, last_activity: minutesAgo(now, 10), last_prompt: null }, { busy: false, last_prompt: null, reachable: true }, now)[1]).toBe(false)
    // a young pod that answers nothing is still pulling its image, not idle: its clock restarts
    const young = idle.decide(e, { busy: false, last_prompt: null, reachable: false }, now, 120)
    expect(young[1]).toBe(false); expect(young[0].last_activity).toBe(now.toISOString())
    expect(idle.decide(e, { busy: false, last_prompt: null, reachable: false }, now, 20 * 60)[1]).toBe(true)   // old enough and silent: stop
    expect(idle.decide(e, { busy: false, last_prompt: 'a', reachable: true }, now, 120)[1]).toBe(true)        // young but answering and quiet 45 min: the rule holds
  })

  it('registers, forgets and sweeps', async () => {
    const now = new Date()
    idle.register('p1', 30, new Date(now.getTime() - 2 * 3600_000)); idle.register('p2', 30, new Date(now.getTime() - 2 * 3600_000)); idle.register('p3', 0)
    expect(Object.keys(idle.load()).sort()).toEqual(['p1', 'p2'])
    const stopped: string[] = []
    const out = await idle.sweep(() => new Map([['p1', 3600], ['p2', 3600]]), (id) => { stopped.push(id) }, async (id) => ({ busy: id === 'p2', last_prompt: null, reachable: true }), now)
    expect(out).toEqual(['p1']); expect(stopped).toEqual(['p1']); expect(Object.keys(idle.load())).toEqual(['p2'])   // p2 is rendering, kept
    idle.register('p3', 30, new Date(now.getTime() - 2 * 3600_000))
    const out2 = await idle.sweep(() => new Map([['p3', 60]]), (id) => { stopped.push(id) }, async () => ({ busy: false, last_prompt: null, reachable: false }), now)
    expect(out2).toEqual([])   // p3 is a minute old and silent: still starting, not stopped
    idle.forget('p2'); expect(idle.entry('p2')).toBeUndefined()
    expect(idle.proxyUrl('abc')).toBe('https://abc-8188.proxy.runpod.net')
  })
  it('a pod that something else knows is busy (a run of graphs) is not stopped even when the probe cannot reach ComfyUI', async () => {
    idle.register('pb', 1, new Date(Date.now() - 3_600_000))
    const stopped: string[] = []; let busy = true; idle.addBusyCheck((id) => id === 'pb' && busy)
    const unreachable = async () => ({ busy: false, last_prompt: null, reachable: false })
    expect(await idle.sweep(() => new Map([['pb', 7200]]), (id) => { stopped.push(id) }, unreachable)).toEqual([]); expect(stopped).toEqual([])
    busy = false   // the run is over: the quiet time counts from now, not from the old registration
    expect(await idle.sweep(() => new Map([['pb', 7200]]), (id) => { stopped.push(id) }, unreachable)).toEqual([])
    expect(idle.entry('pb')?.last_activity).toBeTruthy()
  })
})

// 2026-12-09: a volume sync and a models-fetch pod were stopped while the app's own jobs were using them: the watch looked only at ComfyUI's queue.
describe('idle stop never takes a pod an app job is using (jobsregistry.podsInUse)', () => {
  const quiet = async () => ({ busy: false, last_prompt: null, reachable: true })
  const registerOld = (id: string, minutes = 30, now = new Date()) => idle.register(id, minutes, new Date(now.getTime() - 3 * 3600_000))
  const job = (id: string, kind: jobsregistry.RunningJob['kind'], pods: () => string[], state = { terminal: false }) =>
    jobsregistry.track({ id, kind, trigger: 'manual', origin: 'window', label: `${kind} ${id}`, pods, view: () => ({ state: state.terminal ? 'done' : 'uploading', terminal: state.terminal }), cancel: () => undefined })
  const sweepAt = (stopped: string[], at: Date, pod = 'p1') => idle.sweep(() => new Map([[pod, 7200]]), (id) => { stopped.push(id) }, quiet, at)
  const skips = () => history.list({ kind: 'change' }).filter((e) => e.kind === 'change' && e.action === 'idle stop skipped')

  it('a pod with a volume-sync job (or a bucket sync, a sync, a source upload) is not stopped past the limit, and a truly idle pod beside it is', async () => {
    const now = new Date(); registerOld('p1'); registerOld('p2')
    job('vs1', 'volume-sync', () => ['p1'])
    const stopped: string[] = []
    const out = await idle.sweep(() => new Map([['p1', 7200], ['p2', 7200]]), (id) => { stopped.push(id) }, quiet, now)
    expect(out).toEqual(['p2']); expect(stopped).toEqual(['p2'])
    expect(idle.entry('p1')).toBeTruthy(); expect(idle.entry('p2')).toBeUndefined()
    for (const kind of ['bucket-sync', 'sync', 'storage-upload', 'volume'] as const) {   // every kind the same way, through the one helper
      registerOld('p1', 30, now); const stop = job(`k-${kind}`, kind, () => ['p1'])
      expect(await sweepAt(stopped, new Date(now.getTime() + 60_000))).toEqual([]); stop(); jobsregistry.reset()
    }
    expect(stopped).toEqual(['p2'])
  })

  it('a models fetch whose temporary pod appears after the job started holds it as soon as the pod exists, not before', async () => {
    const now = new Date(); registerOld('tmp1'); let podId: string | null = null; const stopped: string[] = []
    job('fetch1', 'volume', () => (podId ? [podId] : []))
    expect(await sweepAt(stopped, now, 'tmp1')).toEqual(['tmp1'])   // no pod yet: nothing to hold (and this pod is not the job's)
    registerOld('tmp1', 30, now); podId = 'tmp1'
    expect(await sweepAt(stopped, now, 'tmp1')).toEqual([]); expect(idle.entry('tmp1')).toBeTruthy()
  })

  it("a job's quiet clock restarts when the job ends: the pod is stopped after the full quiet period, not a tick after the job", async () => {
    const t0 = new Date(); registerOld('p1', 30, t0); const stopped: string[] = []; const st = { terminal: false }
    job('vs1', 'volume-sync', () => ['p1'], st)
    expect(await sweepAt(stopped, t0)).toEqual([])
    st.terminal = true   // the job ends between two sweeps
    const t1 = new Date(t0.getTime() + 10 * 60_000)
    expect(await sweepAt(stopped, t1)).toEqual([])                                            // the very next sweep after the end: not stopped
    expect(await sweepAt(stopped, new Date(t1.getTime() + 29 * 60_000))).toEqual([])           // 29 quiet minutes since the end
    expect(await sweepAt(stopped, new Date(t1.getTime() + 31 * 60_000))).toEqual(['p1'])       // the full 30: stopped
  })

  it('a truly idle pod is still stopped', async () => {
    const now = new Date(); registerOld('p1', 30, now); const stopped: string[] = []
    expect(await sweepAt(stopped, now)).toEqual(['p1'])
  })

  it('no job leaks a pod: finished, failed, cancelled or stopped jobs release it at once', async () => {
    const now = new Date()
    const st = { terminal: false }; const stop = job('a', 'volume-sync', () => ['p1'], st)
    expect([...(await jobsregistry.podsInUse()).keys()]).toEqual(['p1'])
    st.terminal = true; expect((await jobsregistry.podsInUse()).size).toBe(0)                   // terminal flag (done, failed, cancelled): no wait for the heartbeat
    jobsregistry.reset()
    const stop2 = job('b', 'bucket-sync', () => ['p2']); expect((await jobsregistry.podsInUse()).has('p2')).toBe(true)
    stop2(); expect((await jobsregistry.podsInUse()).size).toBe(0); void stop
    const throwing = job('c', 'sync', () => { throw new Error('boom') }); expect((await jobsregistry.podsInUse()).size).toBe(0); throwing()   // a job that cannot say is not counted, and breaks nothing
    const release = jobsregistry.holdPods(['p3'], 'DPX fix'); expect((await jobsregistry.podsInUse()).has('p3')).toBe(true)
    release(); release(); expect((await jobsregistry.podsInUse()).size).toBe(0)
    registerOld('p1', 30, now); const stopped: string[] = []
    expect(await sweepAt(stopped, now)).toEqual(['p1'])                                        // nothing left holding it
  })

  it("a render, a run and a frame-previews job name their pod in their own facts and need no list of pods", async () => {
    jobsregistry.track({ id: 'r', kind: 'render', trigger: 'manual', origin: 'window', label: 'render', view: () => ({ state: 'rendering', render: { kind: 'proxy', pod_id: 'pr', pod_name: 'n', sequences: [] } }), cancel: () => undefined })
    jobsregistry.track({ id: 'u', kind: 'render', trigger: 'manual', origin: 'window', label: 'run', view: () => ({ state: 'running', run: { pod_id: 'pu', pod_name: 'n', element: 'e', path: 'p' } }), cancel: () => undefined })
    jobsregistry.track({ id: 'f', kind: 'volume', trigger: 'manual', origin: 'window', label: 'previews', view: () => ({ state: 'running', previews: { pod_id: 'pf', frames_done: 0, frames_total: 1, thumbs_done: 0, posters_done: 0, posters_total: 0, failed: 0 } }), cancel: () => undefined })
    expect([...(await jobsregistry.podsInUse()).keys()].sort()).toEqual(['pf', 'pr', 'pu'])
  })

  it('a skipped stop is one History line per job, not one per tick; a later job on the pod is logged again', async () => {
    const now = new Date(); registerOld('p1', 1, now); const stopped: string[] = []; const st = { terminal: false }
    job('vs1', 'volume-sync', () => ['p1'], st)
    for (let i = 0; i < 4; i++) { registerOld('p1', 1, now); await sweepAt(stopped, new Date(now.getTime() + i * 60_000)) }   // quiet past the limit on every tick
    expect(stopped).toEqual([]); expect(skips()).toHaveLength(1)
    expect(skips()[0]).toMatchObject({ what: 'p1' }); expect((skips()[0] as { detail: string }).detail).toContain('vs1')
    st.terminal = true; await sweepAt(stopped, new Date(now.getTime() + 5 * 60_000))   // over: released
    job('vs2', 'volume-sync', () => ['p1']); registerOld('p1', 1, now); await sweepAt(stopped, new Date(now.getTime() + 6 * 60_000))
    expect(skips()).toHaveLength(2)
  })

  it("another process's live job counts too (the tool server's volume sync keeps the app's watch off the pod), and a dead owner's does not", async () => {
    const file = join(configDir(), 'jobs-running.json'), beat = new Date().toISOString()
    const mk = (id: string, pid: number, pods: string[]) => ({ id, kind: 'volume-sync', pid, host: 'h', trigger: 'manual', origin: 'mcp', started_at: beat, heartbeat_at: beat, state: 'uploading', label: id, pod_ids: pods })
    writeFileSync(file, JSON.stringify({ jobs: { live: mk('live', 111, ['pz']), dead: mk('dead', 222, ['pd']) } }))
    jobsregistry.setDeps({ pid: () => 333, alive: (pid) => pid === 111 })
    const use = await jobsregistry.podsInUse()
    expect(use.get('pz')?.[0]).toMatchObject({ job_id: 'live', external: true }); expect(use.has('pd')).toBe(false)
  })
})
