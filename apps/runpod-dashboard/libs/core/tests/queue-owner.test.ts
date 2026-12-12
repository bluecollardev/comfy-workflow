import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import * as mounts from '../src/mounts.js'
import * as queue from '../src/queue.js'
import * as owner from '../src/queueowner.js'
import { scratch } from './helpers.js'

// One owner for the queue, and one bad task no longer stalls it (docs/ADR-088). No pod, no RunPod: fakes for every outside effect.
let dir: string
const file = () => process.env.QUEUE_FILE!
beforeEach(() => {
  dir = scratch(); process.env.HISTORY_FILE = join(dir, 'history.jsonl'); process.env.QUEUE_FILE = join(dir, 'queue.json'); process.env.POD_LOGS_OFF = '1'
  const cfg = mounts.defaults(); cfg.dry_run = false; mounts.save(cfg); queue.forget()
})
afterEach(() => { queue.stop(); queue.reset(); owner.setDeps(null); queue.forget() })

const imp = (id: string, extra: object = {}) => ({ id, round: `r-${id}`, approved_by: 'test', created_at: new Date().toISOString(), state: 'active', max_pods: null, cost_cap_usd: null, cap_enabled: false, est_total_usd: null, spent_usd: 0, started_pods: [], shots: ['s'], price_per_hour: 1, ...extra })
const task = (id: string, importId: string, extra: object = {}) => ({ id, import_id: importId, round: `r-${importId}`, shot: id, kind: 'run', state: 'waiting', depends_on: [], pod_id: null, pod_name: null, ...extra })
const write = (imports: object[], tasks: object[]) => writeFileSync(file(), JSON.stringify({ version: 1, imports, tasks }))
const onDisk = () => JSON.parse(readFileSync(file(), 'utf8')) as { tasks: { id: string; state: string; stage?: string; retry_at?: string }[] }
const stateOf = (id: string) => queue.list().tasks.find((t) => t.id === id)!
/** Another live process owns the queue. */
const otherOwns = (kind = 'process') => { owner.setDeps({ alive: () => true, pollMs: 5, timeoutMs: 100 }); writeFileSync(`${file()}.owner`, JSON.stringify({ pid: 999_999, kind, at: new Date().toISOString(), beat: new Date().toISOString() })) }

describe('one owner', () => {
  it('a process that does not own the queue reads it as it is and never writes it', async () => {
    write([imp('a')], [task('t1', 'a', { state: 'running', pod_id: 'p1', pod_name: 'x', phase: 'job', job_id: 'j' })])
    otherOwns()
    const before = readFileSync(file(), 'utf8')
    expect(stateOf('t1').state).toBe('running')   // not `interrupted`: its owner is alive
    expect(() => queue.cancelTask('t1')).toThrow(/Another process runs the queue/)
    await queue.tick()
    expect(readFileSync(file(), 'utf8')).toBe(before)
  })
  it('an action from a follower goes to the owner as a request, and says so when nothing answers', async () => {
    write([imp('a')], [task('t1', 'a')])
    otherOwns()
    await expect(queue.send('cancelTask', 't1')).rejects.toThrow(/did not answer: nothing was changed/)
    expect(onDisk().tasks[0].state).toBe('waiting')
  })
  it('says which process did not answer and when it was last heard from', async () => {
    write([imp('a')], [task('t1', 'a')])
    otherOwns()
    await expect(queue.send('cancelTask', 't1')).rejects.toThrow(/\(a background process, such as the MCP server, pid 999999, last sign of life \d+ s ago\) did not answer: nothing was changed/)
  })
  it('a request the owner has taken is waited for past the pick-up time: queueing a round takes longer than that, and the work is not lost', async () => {
    write([imp('a')], [task('t1', 'a')])
    otherOwns()   // timeoutMs 100: the time to pick a request up
    const done = owner.ask('cancelTask', ['t1'])
    done.catch(() => undefined)
    const dir = `${file()}.requests`
    await new Promise((r) => setTimeout(r, 30))
    const req = readdirSync(dir).find((n) => n.endsWith('.req.json'))!
    renameSync(join(dir, req), join(dir, req.replace(/\.req\.json$/, '.taken.json')))   // the owner took it...
    await new Promise((r) => setTimeout(r, 350))   // ...and is still working well after the pick-up time
    writeFileSync(join(dir, req.replace(/\.req\.json$/, '.res.json')), JSON.stringify({ ok: true, value: { id: 't1', state: 'cancelled' } }))
    await expect(done).resolves.toMatchObject({ id: 't1', state: 'cancelled' })
  })
  it('the owner carries out a request and answers it, including a refusal', async () => {
    write([imp('a')], [task('t1', 'a')])
    queue.start(60_000)
    const ask = (fn: string, args: unknown[]) => { owner.setDeps({ pid: () => 999_999, alive: () => true, pollMs: 5, timeoutMs: 2000 }); const p = owner.ask(fn, args); owner.setDeps(null); return p }
    owner.setDeps({ alive: () => true, pollMs: 5 })
    const done = ask('cancelTask', ['t1']); done.catch(() => undefined)
    await queue.serveRequests()
    await expect(done).resolves.toMatchObject({ id: 't1', state: 'cancelled' })
    expect(onDisk().tasks[0].state).toBe('cancelled')
  })
  it('takes over from an owner that is gone, and only then calls its running tasks interrupted', async () => {
    write([imp('a')], [task('t1', 'a', { state: 'running', pod_id: 'p1', pod_name: 'x', phase: 'job', job_id: 'j' })])
    otherOwns()
    expect(stateOf('t1').state).toBe('running')
    owner.setDeps({ alive: () => false })
    expect(stateOf('t1').state).toBe('interrupted')
    await queue.send('cancelTask', 't1')
    expect(onDisk().tasks[0].state).toBe('cancelled')
    expect(owner.mine()).toBe(true)
  })
})

describe('an owner that stopped beating', () => {
  // Brynley's screenshot, 2026-12-13: "the app window, pid 604, last sign of life 17046 s ago did not answer: nothing was changed". The pid was alive (a hung window, or the number was given to another program after a reboot); the heartbeat was 4.7 hours old, under the 6 hours it took to call an owner dead. Purge Failed and queueing a round both waited on it and gave up.
  const stuckOwner = (ageMs: number, kind = 'window') => { owner.setDeps({ alive: () => true, pollMs: 5, timeoutMs: 100, graceMs: 60 }); writeFileSync(`${file()}.owner`, JSON.stringify({ pid: 999_999, kind, at: new Date(Date.now() - ageMs).toISOString(), beat: new Date(Date.now() - ageMs).toISOString() })) }
  it('Purge Failed is carried out here when the owner has not beaten for hours, instead of waiting on it', async () => {
    write([imp('a', { state: 'finished' })], [task('t1', 'a', { state: 'failed' }), task('t2', 'a', { state: 'failed' })])
    stuckOwner(17_046_000)
    const r = await queue.send('purge', { confirmed: true, only: 'failed' })
    expect(r).toMatchObject({ removed_imports: 1 })
    expect(onDisk().tasks).toEqual([])
    expect(owner.mine()).toBe(true)
  })
  it('a real running process that never beats (no stubbed pid check) loses the queue after the watch, and Purge Failed lands', async () => {
    const { spawn } = await import('node:child_process')
    const sleeper = spawn('sleep', ['60'], { stdio: 'ignore' })   // a live pid that is not an owner: the reused number, or a hung window
    try {
      write([imp('a', { state: 'finished' })], [task('t1', 'a', { state: 'failed' })])
      owner.setDeps({ pollMs: 5, timeoutMs: 100, graceMs: 60 })   // the real "is this pid alive" check stays
      const old = new Date(Date.now() - 17_046_000).toISOString()
      writeFileSync(`${file()}.owner`, JSON.stringify({ pid: sleeper.pid, kind: 'window', at: old, beat: old }))
      expect(owner.other()?.pid).toBe(sleeper.pid)   // alive, and just seen: it is waited for for the watch
      const r = await queue.send('purge', { confirmed: true, only: 'failed' })
      expect(r).toMatchObject({ removed_imports: 1 })
      expect(owner.mine()).toBe(true)
      expect(owner.owner()?.pid).toBe(process.pid)
    } finally { sleeper.kill(); await new Promise((r) => sleeper.once('exit', r)) }
  })
  it('an owner that beats again while this process is watching is kept: a computer that slept wakes with its owner alive', async () => {
    write([imp('a')], [task('t1', 'a')])
    stuckOwner(3 * 3_600_000)
    expect(owner.other()).not.toBeNull()   // the first look: the watch starts
    writeFileSync(`${file()}.owner`, JSON.stringify({ pid: 999_999, kind: 'window', at: new Date().toISOString(), beat: new Date().toISOString() }))
    await new Promise((r) => setTimeout(r, 120))   // longer than the watch
    expect(owner.other()).not.toBeNull()
  })
  it('an owner whose heartbeat stays the same for the whole watch is not one', async () => {
    write([imp('a')], [task('t1', 'a')])
    stuckOwner(3 * 3_600_000)
    expect(owner.other()).not.toBeNull()
    await new Promise((r) => setTimeout(r, 120))
    expect(owner.other()).toBeNull()
  })
  it('an owner that is only quiet for a short while (a long pass) is not touched', async () => {
    write([imp('a')], [task('t1', 'a')])
    stuckOwner(5 * 60_000)
    await new Promise((r) => setTimeout(r, 120))
    expect(owner.other()).not.toBeNull()
  })
})

describe('one bad task does not stall the queue', () => {
  const world = (over: Partial<queue.Deps> = {}) => {
    const created: string[] = []; let clock = Date.parse('2026-12-08T00:00:00Z')
    queue.configure({
      now: () => new Date(clock), gpuBudget: undefined, volumePods: async () => [],
      podReady: async (id) => { if (id === 'id-1') throw new Error('RunPod 404: pod not found'); return { ready: false, price: 1 } },
      createPod: async (name) => { created.push(name); return { id: `id-${created.length}`, name } }, assignShot: () => {}, ...over,
    })
    return { created, later: (ms: number) => { clock += ms } }
  }

  it('the tasks after it, in its import and in others, are still scheduled', async () => {
    const w = world()
    write([imp('a'), imp('b')], [task('x', 'a'), task('y', 'b', { depends_on: ['gate'] }), task('gate', 'b', { kind: 'pull', state: 'held' })])
    await queue.tick()   // x gets a pod; y waits for its pull
    Object.assign(queue.list().tasks.find((t) => t.id === 'gate')!, { state: 'done' })
    await queue.tick()   // checking x now throws, before y is reached
    expect(stateOf('y').state).toBe('running')
    expect(w.created).toHaveLength(2)
    expect(stateOf('x').state).toBe('running')
    expect(stateOf('x').events!.at(-1)!.text).toMatch(/could not check this task: RunPod 404/)
    w.later(queue.TASK_TROUBLE_MS + 1000)
    await queue.tick()
    expect(stateOf('x').state).toBe('failed')
    expect(stateOf('x').error).toMatch(/Could not be checked for 30 minutes/)
  })

  it('a run held back by the pod limit says so instead of keeping an old "next try"', async () => {
    world()
    write([imp('a', { max_pods: 1 })], [task('one', 'a'), task('two', 'a', { retry_at: '2026-12-07T17:21:00Z', stage: 'waiting for a free b200 (try 5 of 720, next at 17:21:00 UTC)' })])
    await queue.tick()
    await queue.tick()
    expect(stateOf('two').stage).toBe("waiting: this import's pod limit (1 of 1 running)")
    expect(stateOf('two').retry_at).toBeUndefined()
  })
})

describe('pod names', () => {
  it('takes one more than the highest number in use, and keeps the number on a long round', () => {
    expect(queue.nextPodName('nf', ['queue-nf-2', 'queue-nf-2', 'queue-other-9', 'queue-nf-x'])).toBe('queue-nf-3')
    expect(queue.nextPodName('nf', [])).toBe('queue-nf-1')
    const long = 'r'.repeat(80), first = queue.nextPodName(long, [])
    expect(first.length).toBeLessThanOrEqual(60)
    expect(queue.nextPodName(long, [first])).toMatch(/-2$/)
  })
  it('two runs started in one pass never get one name', async () => {
    const created: string[] = []
    queue.configure({ gpuBudget: undefined, volumePods: async () => [{ id: 'old', name: 'queue-r-a-2', state: 'running', price: 1, gpu: 'B200', gpu_count: 1 }] as never, createPod: async (name) => { created.push(name); return { id: `id-${created.length}`, name } }, assignShot: () => {} })
    write([imp('a')], [task('one', 'a', { gpu: 'rtx5090', gpus: ['rtx5090'] }), task('two', 'a', { gpu: 'rtx5090', gpus: ['rtx5090'] })])
    await queue.tick()
    expect(created).toEqual(['queue-r-a-3', 'queue-r-a-4'])
  })
})

describe('two real processes', () => {
  it('a second process cannot overwrite the first, and its cancel lands in the first one\'s queue', async () => {
    const { spawn } = await import('node:child_process')
    const dist = new URL('../dist/index.js', import.meta.url)
    if (!existsSync(dist)) return   // built by the gate before the tests
    write([imp('a')], [task('t1', 'a', { state: 'held', held_reason: 'x' }), task('t2', 'a', { state: 'held', held_reason: 'x' })])
    const child = spawn(process.execPath, ['--input-type=module', '-e', `const { queue: q } = await import(${JSON.stringify(dist.href)}); q.start(100, 'window'); console.log('owns'); setInterval(() => {}, 1000)`], { env: process.env, stdio: ['ignore', 'pipe', 'inherit'] })
    try {
      await new Promise((r) => child.stdout.once('data', r))
      expect(() => queue.cancelTask('t1')).toThrow(/Another process/)
      await queue.send('cancelTask', 't1')
      await queue.send('cancelTask', 't2')
      expect(onDisk().tasks.map((t) => t.state)).toEqual(['cancelled', 'cancelled'])
    } finally { child.kill(); await new Promise((r) => child.once('exit', r)) }
  }, 20_000)
})
