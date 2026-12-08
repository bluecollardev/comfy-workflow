import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as autosync from '../src/autosync.js'
import * as store from '../src/autosyncstore.js'
import * as localcopy from '../src/localcopy.js'
import * as mounts from '../src/mounts.js'
import * as panama from '../src/panama.js'
import * as publish from '../src/publish.js'
import * as queue from '../src/queue.js'
import * as runpush from '../src/runpush.js'
import * as sourcesync from '../src/sourcesync.js'
import * as storage from '../src/storage.js'
import * as storageuploads from '../src/storageuploads.js'
import * as syncrules from '../src/syncrules.js'
import * as syncrun from '../src/syncrun.js'
import type * as journal from '../src/journal.js'
import { scratch } from './helpers.js'
import { VOL, fakeBucket, noS3Env, s3Env } from './s3fake.js'

// Where a run's outputs go (docs/ADR-094): Sync To This PC (off by default) and Push To Storage. Fakes only: no pod, no volume, no storage.
const T0 = Date.parse('2026-11-18T10:00:00Z')
const localTime = (ms: number) => { const d = new Date(ms), p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` }
let dir = ''
const FILES = ['AUTOSYNC_FILE', 'AUTOSYNC_STATE_FILE', 'AUTOSYNC_MANIFEST_FILE', 'HISTORY_FILE', 'SYNC_RULES_FILE', 'STORAGE_ADAPTERS_FILE', 'QUEUE_FILE', 'SYNC_LOGS_DIR', 'SYNC_RUNS_FILE']
beforeEach(() => {
  dir = scratch()
  for (const k of FILES) process.env[k] = join(dir, k.toLowerCase())
  s3Env()
  const cfg = mounts.load(); cfg.folders['comfy-shared'] = join(dir, 'shared'); mounts.save(cfg); mkdirSync(join(dir, 'shared', 'output'), { recursive: true })
  queue.forget()
})
afterEach(() => { queue.stop(); queue.reset(); queue.forget(); autosync.reset(); sourcesync.reset(); storageuploads.reset(); publish.setDeps(null); storage.setAws(null); noS3Env(); for (const k of FILES) delete process.env[k] })

describe('kept off this PC', () => {
  const entry = { task_id: 't1', volume_id: VOL, shot: 'cgi-043', since: T0, roots: ['output/canal/round1'] }
  it('holds the run\'s folders and shot for files written during the run, and nothing else', () => {
    store.keepOffPc(entry, T0)
    expect(store.keptOffPc(VOL, 'output/canal/round1/x.0001.dpx', T0 + 1000, T0 + 2000)).toBe(true)
    expect(store.keptOffPc(VOL, 'output/deliver/cgi-043/v001/a.mov', T0 + 1000, T0 + 2000)).toBe(true)
    expect(store.keptOffPc(VOL, 'output/.proxies/cgi-043/a.mov', T0 + 1000, T0 + 2000)).toBe(true)
    expect(store.keptOffPc(VOL, 'output/deliver/cgi-044/v001/a.mov', T0 + 1000, T0 + 2000)).toBe(false)   // another shot
    expect(store.keptOffPc(VOL, 'output/deliver/cgi-0431/a.mov', T0 + 1000, T0 + 2000)).toBe(false)
    expect(store.keptOffPc('othervolume', 'output/canal/round1/x.dpx', T0 + 1000, T0 + 2000)).toBe(false)
    expect(store.keptOffPc(VOL, 'output/canal/round1/old.dpx', T0 - 3_600_000, T0 + 2000)).toBe(false)   // there before the run
  })
  it('after the run ends, later files come down again but the run\'s stay off; a later run with Sync To This PC on releases the shot', () => {
    store.keepOffPc(entry, T0); store.keepOffPc({ ...entry, roots: [], folders: ['output/deliver/cgi-043/v001'] }, T0); store.endKeptOff('t1', T0 + 600_000)
    expect(store.keptOffPc(VOL, 'output/canal/round1/x.dpx', T0 + 300_000, T0 + 9_000_000)).toBe(true)
    expect(store.keptOffPc(VOL, 'output/canal/round1/later.dpx', T0 + 3_600_000, T0 + 9_000_000)).toBe(false)
    expect(store.keptOffPc(VOL, 'output/deliver/cgi-043/v001', undefined, T0 + 9_000_000)).toBe(true)   // the folder the run's videos are in
    expect(store.keptOffPc(VOL, 'output/deliver/cgi-043', undefined, T0 + 9_000_000)).toBe(true)        // a folder that holds it
    store.allowPc(VOL, 'cgi-043', T0 + 9_000_000)
    expect(store.keptOffPc(VOL, 'output/deliver/cgi-043/v001', undefined, T0 + 9_000_001)).toBe(false)
  })
  it('an Approved or Published copy after the run still leaves the run\'s own shot folders out, not a shared one', () => {
    store.keepOffPc({ ...entry, roots: ['output/canal/shared', 'output/canal/cgi-043/left'] }, T0); store.endKeptOff('t1', T0 + 600_000)
    expect(store.keptOffPc(VOL, 'output/canal/cgi-043/left', undefined, T0 + 9_000_000)).toBe(true)
    expect(store.keptOffPc(VOL, 'output/canal/shared', undefined, T0 + 9_000_000)).toBe(false)
  })
  it('the existing Auto sync pull leaves them out, whatever the pod\'s settings say; a person\'s Sync Now still brings them', async () => {
    const execs: string[][] = []
    let t = T0 + 3_600_000
    const remote: autosync.Remote[] = [{ path: 'output/canal/round1/a.dpx', bytes: 100, modified: localTime(T0 + 60_000).replace(' ', 'T') }, { path: 'output/other/b.dpx', bytes: 100, modified: localTime(T0 + 60_000).replace(' ', 'T') }]
    const ev: journal.JournalEvent[] = []
    autosync.setDeps({ now: () => t, volumeOf: async () => VOL, tail: async () => 'k000', reconcile: async () => undefined, podName: () => 'p', timer: { set: () => 0, clear: () => undefined },
      feed: async (_v, since) => { const e = ev.filter((x) => x.seq > since); return { volume_id: VOL, cursor: e.length ? e.at(-1)!.seq : since, events: e, more: false } },
      files: async () => remote, run: (async (req: syncrun.SyncRequest) => { execs.push([...(req.paths ?? [])]); return { ok: true } }) as never })
    store.set('pod1', { enabled: true, pull: true, approved_by: 'Lucas' })
    store.keepOffPc(entry, T0); store.endKeptOff('t1', T0 + 120_000)
    ev.push({ seq: 'k001', ts: '', writer: 'reconciler', op: 'created', prefix: 'output/' } as journal.JournalEvent)
    await autosync.tick(); await autosync.settle()
    expect(execs.flat()).toEqual(['output/other/b.dpx'])
  })
  it('the sync rules\' This PC (from the volume and from a storage) leaves them out', async () => {
    const listed: string[] = []
    publish.setDeps({ volumeKeys: (async (_v: string, prefix: string) => { listed.push(prefix); return [] }) as never, volumeAccess: (async () => ({ ok: true, id: 'RPKEYID1234567890', secret: 'rpsecretrpsecretrpsecret99', endpoint: 'https://s3api-eu-ro-1.runpod.io', bucket: 'v', region: 'eu-ro-1' })) as never })
    const aws: string[][] = []
    storage.setAws((async (a: string[]) => { aws.push(a); return { code: 0, stdout: '', stderr: '' } }) as never)
    storage.save({ id: 'wasabi', enabled: true, region: 'eu-central-1', bucket: 'bkt', access_key_id: 'AKIDEXAMPLE12345', secret_access_key: 'secretsecretsecretsecret99' } as never)
    syncrules.set(VOL, 'generated', [{ type: 'local' }]); syncrules.set('wasabi', 'generated', [{ type: 'local' }])
    store.keepOffPc({ ...entry, since: Date.now() })
    await localcopy.onEvent('generated', VOL, ['comfy-shared/output/deliver/cgi-043/v001'])
    await localcopy.fromStorage('generated', 'wasabi', ['canal/round1/a.dpx'], VOL)
    expect(listed).toEqual([]); expect(aws.filter((a) => a.includes('ls'))).toEqual([])
    expect(readFileSync(process.env.HISTORY_FILE!, 'utf8')).toMatch(/Sync To This PC off/)
    await localcopy.onEvent('generated', VOL, ['comfy-shared/output/deliver/cgi-099/v001'])
    expect(listed).toHaveLength(1)
  })
})

const SHARED = 'comfy-shared/'
const graph = JSON.stringify({ '1': { class_type: 'BincWritePlateDPXChunk', inputs: { output_folder: '/workspace/comfy-shared/output/canal/round1/cgi-043/left' } }, '2': { class_type: 'BincEncodeSBSFromDPX', inputs: { out_path: '/workspace/comfy-shared/output/canal/round1/cgi-043/sbs/cgi-043.mov' } } })

describe('which files a run made', () => {
  it('lists what its graphs write and its videos, written since it started; no weights, no depth cache, nothing older', async () => {
    const now = localTime(T0 + 60_000), old = localTime(T0 - 86_400_000)
    const b = fakeBucket({
      [`${SHARED}workflows/rounds/r/a.json`]: graph,
      [`${SHARED}output/canal/round1/cgi-043/left/a.0001.dpx`]: { size: 10, modified: now },
      [`${SHARED}output/canal/round1/cgi-043/left/a.0000.dpx`]: { size: 10, modified: old },
      [`${SHARED}output/canal/round1/cgi-043/left/x.safetensors`]: { size: 10, modified: now },
      [`${SHARED}output/canal/round1/cgi-043/depth_cache_v2/d.0001.exr`]: { size: 10, modified: now },
      [`${SHARED}output/canal/round1/cgi-043/sbs/cgi-043.mov`]: { size: 30, modified: now },
      [`${SHARED}output/deliver/cgi-043/v001/cgi-043.mp4`]: { size: 20, modified: now },
      [`${SHARED}output/canal/round1/cgi-044/left/z.dpx`]: { size: 10, modified: now },
    })
    expect(runpush.rootsOf([graph]).sort()).toEqual(['output/canal/round1/cgi-043/left', 'output/canal/round1/cgi-043/sbs'])
    const found = await runpush.runOutputs(VOL, { shot: 'cgi-043', round: 'round1', graphs: ['rounds/r/a.json'], since: T0, videos: ['output/deliver/cgi-043/v001'] }, { aws: b.aws, fresh: true })
    expect(found.files.map((f) => f.key).sort()).toEqual(['canal/round1/cgi-043/left/a.0001.dpx', 'canal/round1/cgi-043/sbs/cgi-043.mov', 'deliver/cgi-043/v001/cgi-043.mp4'])
    expect(found.files[0].source_key.startsWith('comfy-shared/output/')).toBe(true)
    expect(found.problems).toEqual([])
  })
})

// ----- the queue -----
const TARGETS: storage.PushTarget[] = [{ id: 'wasabi', name: 'Wasabi', ready: true, default: false }, { id: 'mine', name: 'Mine', ready: false, problem: 'It is switched off', default: false }]
const PLACE = { graphs: [{ shot: 'cgi-043', name: 'b.json', path: '/workspace/comfy-shared/workflows/rounds/r/b.json' }], linked: 1 }
function world(extra: Partial<queue.Deps> = {}) {
  const w = { runs: new Map<string, { state: string }>(), pull: 'running', local: [] as (boolean | undefined)[], sends: [] as { storages: string[]; keys: string[] }[], fail: 0, created: 0 }
  queue.configure({
    shotsOf: async () => ['cgi-043'], planPull: async () => ({ price_per_hour: 4, ceiling_minutes: 60, bytes: 1 }), volumePods: async () => [],
    podReady: async () => ({ ready: true, price: 4 }), resumePod: async () => undefined, ensureVolume: async () => undefined, cardPrice: async () => 1,
    createPod: async (name, _r, _g, _c, localSync) => { w.local.push(localSync); return { id: `new${++w.created}`, name } },
    assignShot: () => undefined, stopPod: async () => undefined, autoSync: () => true,
    pull: async () => ({ id: 'pj1' }), pullJob: (() => ({ id: 'pj1', state: w.pull, pod_id: 'pp', pod_name: 'pull', gpu: 'RTX 4090', price_per_hour: 0.3, files: 1, place: PLACE })) as never, cancelPull: () => undefined,
    run: async () => { const id = `rj${w.runs.size + 1}`; w.runs.set(id, { state: 'running' }); return { id } },
    runJob: ((id: string) => { const r = w.runs.get(id); return r ? { id, state: r.state, ok: r.state === 'done' ? 1 : 0, failed: 0, results: [{ path: 'b.json', state: r.state }] } : null }) as never,
    cancelRun: () => undefined,
    preflight: async () => [],
    pushTargets: () => TARGETS, outputRoots: async () => ['output/canal/round1/cgi-043'],
    runOutputs: async () => ({ files: [{ source_key: 'comfy-shared/output/canal/round1/cgi-043/a.dpx', key: 'canal/round1/cgi-043/a.dpx', bytes: 5 }], problems: [] }),
    sendOutputs: async (_v, storages, files) => { w.sends.push({ storages, keys: files.map((f) => f.key) }); return w.fail-- > 0 ? { missing: files, warnings: ['Wasabi answered 403'] } : { missing: [], warnings: [] } },
    ...extra,
  })
  return w
}
const ROUND = 'brynley-comfy-2026-10-22', OPTS = { approved_by: 'Lucas', shots: ['cgi-043'] }
const run = () => queue.list().tasks.find((t) => t.kind === 'run')!
const finish = async (w: ReturnType<typeof world>) => { await queue.tick(); w.pull = 'done'; await queue.tick(); await queue.tick(); await queue.tick(); for (const r of w.runs.values()) r.state = 'done'; await queue.tick(); await queue.settlePushes(); await queue.tick() }

describe('an import\'s Sync To This PC and Push To Storage', () => {
  it('by default: off, and push to Wasabi when it is ready; the plan and the record say so', async () => {
    world()
    expect(await queue.planImport(ROUND, { shots: ['cgi-043'] })).toMatchObject({ sync_to_pc: false, push_to: ['wasabi'] })
    expect(await queue.importRound(ROUND, OPTS)).toMatchObject({ sync_to_pc: false, push_to: ['wasabi'] })
  })
  it('takes none, refuses the BH bucket, an unknown or unready storage, and a pull that contradicts off', async () => {
    world()
    expect((await queue.planImport(ROUND, { push_to: 'none' })).push_to).toEqual([])
    for (const [push_to, message] of [['publish-s3', /BH bucket/], ['panama-s3', /BH bucket/], ['nope', /No storage "nope"/], ['mine', /switched off/]] as const) await expect(queue.importRound(ROUND, { ...OPTS, push_to })).rejects.toThrow(message)
    await expect(queue.importRound(ROUND, { ...OPTS, sync_to_pc: false, auto_sync: true })).rejects.toThrow(/choose one/)
    expect((await queue.planImport(ROUND, { auto_sync: true })).sync_to_pc).toBe(true)
    expect(queue.list().imports).toHaveLength(0)
  })
  it('the default storage wins over Wasabi; nothing ready means no push', () => {
    expect(storage.defaultPushTarget([{ id: 'wasabi', name: 'W', ready: true, default: false }, { id: 'mine', name: 'M', ready: true, default: true }])).toEqual(['mine'])
    expect(storage.defaultPushTarget([{ id: 'wasabi', name: 'W', ready: false, default: false }])).toEqual([])
    expect(storage.pushTargets().map((t) => t.id)).toEqual(['wasabi'])   // never publish-s3 or panama-s3
    storage.save({ id: 'wasabi', enabled: true, region: 'eu-central-1', bucket: panama.bucket(), access_key_id: 'AKIDEXAMPLE12345', secret_access_key: 'secretsecretsecretsecret99' } as never)
    expect(storage.pushTargets()[0]).toMatchObject({ ready: false, problem: expect.stringMatching(/BH bucket/) })   // also not by naming its bucket
  })
  it('off: the new pod is created without the saved pull, the run is kept off this PC, and its outputs are pushed once', async () => {
    const w = world()
    await queue.importRound(ROUND, OPTS); await finish(w)
    expect(w.local).toEqual([false])
    expect(w.sends).toEqual([{ storages: ['wasabi'], keys: ['canal/round1/cgi-043/a.dpx'] }])
    expect(run()).toMatchObject({ state: 'done', push: { state: 'done', files: 1 } })
    expect(store.keptOffPc(VOL, 'output/canal/round1/cgi-043/a.dpx')).toBe(true)
    expect(store.loadState().kept_off?.[0].until).toBeDefined()
    expect(readFileSync(process.env.HISTORY_FILE!, 'utf8')).toMatch(/pushed to Wasabi/)
    await queue.tick(); await queue.settlePushes(); expect(w.sends).toHaveLength(1)
  })
  it('on: the saved behaviour stays and nothing is kept off', async () => {
    const w = world()
    await queue.importRound(ROUND, { ...OPTS, sync_to_pc: true, push_to: [] }); await finish(w)
    expect(w.local).toEqual([true]); expect(w.sends).toEqual([]); expect(run().push).toBeUndefined(); expect(store.loadState().kept_off).toBeUndefined()
  })
  it('a failed push never fails the run; it is said on the task and Retry Push sends what did not arrive', async () => {
    const w = world(); w.fail = 2   // the first try and its automatic second one
    await queue.importRound(ROUND, OPTS); await finish(w)
    expect(run().state).toBe('done'); expect(run().push).toMatchObject({ state: 'failed', note: expect.stringMatching(/1 of 1 file\(s\) did not reach Wasabi: Wasabi answered 403.*Retry Push/) })
    expect(queue.list().imports[0].state).toBe('done')
    queue.retryPush(run().id); await queue.settlePushes()
    expect(run().push?.state).toBe('done'); expect(w.sends).toHaveLength(3)
    expect(() => queue.retryPush(run().id)).toThrow(/no failed push/)
  })
  it('an upload an app left unfinished reads as failed when the queue is opened again, so it can be retried', async () => {
    const w = world({ sendOutputs: () => new Promise(() => undefined) })
    await queue.importRound(ROUND, OPTS)
    await queue.tick(); w.pull = 'done'; await queue.tick(); await queue.tick(); await queue.tick(); for (const r of w.runs.values()) r.state = 'done'; await queue.tick()
    expect(run().push?.state).toBe('uploading'); expect(existsSync(process.env.QUEUE_FILE!)).toBe(true)
    const saved = JSON.parse(readFileSync(process.env.QUEUE_FILE!, 'utf8'))
    expect(saved.tasks.find((t: { kind: string }) => t.kind === 'run').push.state).toBe('uploading')
    process.env.QUEUE_FILE = join(dir, 'queue-after-restart'); writeFileSync(process.env.QUEUE_FILE, JSON.stringify({ ...saved, tasks: saved.tasks.map((t: { id: string }) => ({ ...t, id: `x-${t.id}` })) }))
    queue.forget()
    await queue.tick()
    expect(run().push).toMatchObject({ state: 'failed', note: expect.stringMatching(/Retry Push/) })
  })
})
