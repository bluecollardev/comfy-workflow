import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as autosync from '../src/autosync.js'
import * as localcopy from '../src/localcopy.js'
import * as mounts from '../src/mounts.js'
import * as podconfigs from '../src/podconfigs.js'
import * as podpull from '../src/podpull.js'
import * as pods from '../src/pods.js'
import * as podvolume from '../src/podvolume.js'
import * as publish from '../src/publish.js'
import * as queue from '../src/queue.js'
import * as runflows from '../src/runflows.js'
import * as rungenerated from '../src/rungenerated.js'
import * as s3skip from '../src/s3skip.js'
import * as sourcesync from '../src/sourcesync.js'
import * as storage from '../src/storage.js'
import * as storageuploads from '../src/storageuploads.js'
import * as sync from '../src/sync.js'
import * as syncrules from '../src/syncrules.js'
import * as syncrun from '../src/syncrun.js'
import { mirrorDir } from '../src/paths.js'
import { scratch } from './helpers.js'
import { VOL, noS3Env, s3Env } from './s3fake.js'

// Which folders sync and where (docs/ADR-095). Fakes only: no pod, no volume, no storage, no aws.
let dir = ''
const FILES = ['AUTOSYNC_FILE', 'AUTOSYNC_STATE_FILE', 'AUTOSYNC_MANIFEST_FILE', 'HISTORY_FILE', 'SYNC_RULES_FILE', 'STORAGE_ADAPTERS_FILE', 'QUEUE_FILE', 'SYNC_LOGS_DIR', 'SYNC_RUNS_FILE', 'SOURCE_SYNC_JOBS_FILE', 'POD_CONFIGS_FILE']
const saved = () => readFileSync(join(dir, 'mounts.json'), 'utf8')
const local = (name: string) => join(dir, 'pc', name)
beforeEach(() => {
  dir = scratch()
  for (const k of FILES) process.env[k] = join(dir, k.toLowerCase())
  s3Env()
  const cfg = mounts.load()
  for (const n of ['project', 'plates', 'comfy-shared']) { cfg.folders[n] = local(n); mkdirSync(local(n), { recursive: true }) }
  mounts.save(cfg)
  queue.forget()
})
afterEach(() => { queue.stop(); queue.reset(); queue.forget(); autosync.reset(); sourcesync.reset(); storageuploads.reset(); rungenerated.setDeps(null); publish.setDeps(null); storage.setAws(null); podpull.setAwsOverride(async () => ({ code: 127, stdout: '', stderr: 'no aws in tests' })); noS3Env(); for (const k of FILES) delete process.env[k] })

const row = (cfg: mounts.MountsConfig, key: string) => mounts.folderRows(cfg).find((r) => r.key === key)!
const wasabi = () => storage.save({ id: 'wasabi', enabled: true, region: 'eu-central-1', bucket: 'bkt', access_key_id: 'AKIDEXAMPLE12345', secret_access_key: 'secretsecretsecretsecret99' } as never)

describe('pod paths of the folders', () => {
  it('a saved configuration without them behaves as before', () => {
    const cfg = mounts.load()
    expect(cfg.containers).toBeUndefined()
    expect(mounts.normalize(JSON.parse(saved())).containers).toBeUndefined()
    expect(mounts.folderRows(cfg).filter((r) => !r.custom).map((r) => r.container)).toEqual(['/workspace/project', '/workspace/plates', '/workspace/comfy-shared'])
    expect(mounts.podEnv(cfg)).toMatchObject({ PROJECT_ROOT: '/workspace/project', PLATES_ROOT: '/workspace/plates', COMFY_SHARED: '/workspace/comfy-shared' })
    expect(mounts.volumeKeyOf(cfg, 'project')).toBe('project/')
    expect(publish.volumePrefix('volume-deliveries')).toBe('project/90_DELIVERIES/')
    expect(sync.plan(cfg, new Set(), false).find((s) => s.key === 'project')!.remote).toBe('/workspace/project/')
    expect(mounts.withFolders(cfg, undefined)).toBe(cfg)
    expect(mounts.withFolders(cfg, {})).toBe(cfg)
  })
  it('a changed one is followed by the env, the links, the sync and the volume keys', () => {
    const cfg = mounts.load(); cfg.containers = { project: '/workspace/trees/canal/', plates: '/workspace/scans' }
    mounts.put(cfg)
    const now = mounts.load()
    expect(now.containers).toEqual({ project: '/workspace/trees/canal', plates: '/workspace/scans' })
    expect(mounts.podEnv(now)).toMatchObject({ PROJECT_ROOT: '/workspace/trees/canal', PLATES_ROOT: '/workspace/scans', COMFY_SHARED: '/workspace/comfy-shared' })
    expect(row(now, 'project')).toMatchObject({ container: '/workspace/trees/canal', default_container: '/workspace/project', container_editable: true })
    expect(row(now, 'comfy-shared').container_editable).toBe(false)
    expect(row(now, 'custom-nodes').container_editable).toBe(false)
    const plan = sync.plan(now, new Set(), true)
    expect(plan.find((s) => s.key === 'project')!.remote).toBe('/workspace/trees/canal/')
    expect(plan.find((s) => s.key === 'plates')!.remote).toBe('/workspace/scans/')
    expect(mounts.volumeKeyOf(now, 'project')).toBe('trees/canal/')
    expect(publish.volumePrefix('volume-deliveries')).toBe('trees/canal/90_DELIVERIES/')
  })
  it('the links point at the new place', () => {
    mkdirSync(join(local('project'), '00_POLICY'), { recursive: true }); writeFileSync(join(local('project'), '00_POLICY', 'structure_v001.md'), 'Root: `/home/someone/TREE/`.')
    const cfg = mounts.withFolders(mounts.load(), { container: { project: '/workspace/trees/canal' } })
    expect(mounts.allLinks(cfg).find((l) => l.folder === 'project')).toMatchObject({ path: '/home/someone/TREE', target: '/workspace/trees/canal' })
    expect(mounts.podOverrides(cfg).env.COMFY_LINKS).toContain('/home/someone/TREE=/workspace/trees/canal')
  })
  it('refuses a pod path that cannot work', () => {
    const put = (containers: Record<string, string>) => () => mounts.put({ ...mounts.load(), containers })
    expect(put({ 'comfy-shared': '/workspace/other' })).toThrow(/cannot be changed/)
    expect(put({ project: '/data/project' })).toThrow(/under \/workspace/)
    expect(put({ project: '/workspace/../etc' })).toThrow(/under \/workspace/)
    expect(put({ project: '/workspace/a;b' })).toThrow(/under \/workspace/)
    expect(put({ project: '/workspace/comfy-shared/project' })).toThrow(/overlaps comfy-shared/)
    expect(put({ project: '/workspace/plates' })).toThrow(/overlaps plates/)
    expect(mounts.load().containers).toBeUndefined()
  })
})

describe('one run\'s or one pod\'s own folders', () => {
  const override: mounts.FolderOverride = { local: { project: '/tmp/other-project' }, container: { project: '/workspace/p2' }, sync: { project: false, plates: true }, sync_shared: ['input'], pull_shared: ['output', 'workflows'] }
  it('changes a copy, never the saved default', () => {
    const before = saved(), cfg = mounts.load(), copy = JSON.stringify(cfg)
    const next = mounts.withFolders(cfg, override)
    expect(next).toMatchObject({ sync_folders: { project: false, plates: true }, sync_shared: ['input'], pull_shared: ['output', 'workflows'], containers: { project: '/workspace/p2' } })
    expect(next.folders.project).toBe('/tmp/other-project')
    expect(JSON.stringify(cfg)).toBe(copy)
    expect(saved()).toBe(before)
  })
  it('a folder of your own and Custom Nodes take a local path; unknown folders and fields are refused', () => {
    const cfg = mounts.load(); cfg.custom = [{ name: 'luts', local: '', container: '', link: '', mode: 'rw' }]
    const next = mounts.withFolders(cfg, { local: { luts: '/tmp/luts', 'custom-nodes': '/tmp/nodes' }, container: { luts: '/workspace/colour/luts' } })
    expect(row(next, 'luts')).toMatchObject({ local: '/tmp/luts', container: '/workspace/colour/luts' })
    expect(row(next, 'custom-nodes')).toMatchObject({ local: '/tmp/nodes', container: '/workspace/custom_nodes' })
    expect(() => mounts.withFolders(cfg, { local: { nope: '/tmp/x' } })).toThrow(/no folder named nope/)
    expect(() => mounts.withFolders(cfg, { containers: {} } as never)).toThrow(/unknown field/)
    expect(() => mounts.withFolders(cfg, { local: { project: 'relative' } })).toThrow(/absolute path/)
    expect(() => mounts.withFolders(cfg, { container: { 'comfy-shared': '/workspace/x' } })).toThrow(/cannot be changed/)
  })
  it('a new pod keeps them as its own configuration, and the default stays', async () => {
    const cfg = mounts.load(); cfg.dry_run = true; mounts.save(cfg)
    const before = saved()
    const pod = await pods.create({ name: 'x', apply_mounts: true, folders: override })
    expect(pod.custom_config).toBe(true)
    expect(podconfigs.get(pod.id)).toMatchObject({ containers: { project: '/workspace/p2' }, sync_folders: { project: false, plates: true } })
    expect(pods.effectiveConfig({ name: 'y' }).own).toBe(false)
    expect(saved()).toBe(before)
  })
  it('a sync with them plans from them; plates still need their yes', () => {
    mkdirSync('/tmp', { recursive: true })
    const plain = syncrun.planFor({ pod_id: `volume:${VOL}`, direction: 'push' }).map((s) => s.key)
    expect(plain).toContain('project'); expect(plain).not.toContain('plates')
    const own = syncrun.planFor({ pod_id: `volume:${VOL}`, direction: 'push', folders: { sync: { project: false } } }).map((s) => s.key)
    expect(own).not.toContain('project'); expect(own).toContain('comfy-shared')
    expect(syncrun.planFor({ pod_id: `volume:${VOL}`, direction: 'push', folders: { sync: { plates: true } } }).map((s) => s.key)).not.toContain('plates')
    expect(() => syncrun.planFor({ pod_id: `volume:${VOL}`, direction: 'push', plates: true })).toThrow(/named yes/)
    expect(syncrun.planFor({ pod_id: `volume:${VOL}`, direction: 'push', folders: { container: { project: '/workspace/p2' } } }).find((s) => s.key === 'project')!.remote).toBe('/workspace/p2/')
  })
})

describe('a copy that never overwrites (existing: keep)', () => {
  const files = [{ rel: 'a', size: 100 }, { rel: 'b', size: 100 }, { rel: 'c', size: 100 }]
  it('skips every name that is there, whatever its size, and then always goes file by file', () => {
    const p = s3skip.plan(files, new Map([['a', 100], ['b', 7]]), 20_000, true)
    expect(p).toMatchObject({ skipped: 2, differ: 1, per_file: true })
    expect(p.send.map((f) => f.rel)).toEqual(['c'])
    expect(s3skip.plan(files, new Map(), 20_000, true)).toMatchObject({ per_file: false, skipped: 0 })
    expect(s3skip.plan(files, new Map([['a', 1]]), 1, true).per_file).toBe(true)   // however many are left: never the recursive copy
  })
  it('rsync leaves what is there', () => {
    expect(sync.rsyncCmd('/a/', 'root@h', 22, '/workspace/x/', { existing: 'keep' })).toContain('--ignore-existing')
  })
  it('is a push of folders only', () => {
    expect(() => syncrun.planFor({ pod_id: 'p', direction: 'pull', existing: 'keep' })).toThrow(/push of folders/)
  })
  it('never deletes, even where the configuration removes excluded folders', () => {
    const cfg = mounts.load(); cfg.sync_exclude = ['old/']; cfg.sync_exclude_delete = true; mounts.save(cfg)
    const req = { pod_id: `volume:${VOL}`, direction: 'push' as const }
    expect(syncrun.wantsDelete(req)).toBe(true)
    expect(syncrun.wantsDelete({ ...req, existing: 'keep' })).toBe(false)
    expect(() => syncrun.planFor({ ...req, existing: 'keep', delete_excluded: true })).toThrow(/never deletes/)
  })
  it('for a pod not made yet it copies by that pod\'s own configuration, which is not saved', () => {
    const own = mounts.load(); own.folders.project = local('other'); mkdirSync(local('other'), { recursive: true })
    const before = saved()
    const steps = syncrun.planFor({ pod_id: `volume:${VOL}`, direction: 'push', config: own })
    expect(steps.find((s) => s.key === 'project')!.local).toBe(`${local('other')}/`)
    expect(saved()).toBe(before)
    // only for a volume: a pod's own configuration is the one it has
    expect(syncrun.planFor({ pod_id: 'a-pod', direction: 'push', config: own }).find((s) => s.key === 'project')!.local).toBe(`${local('project')}/`)
  })
  const only = { sync: { 'comfy-shared': false } }
  const go = async (ls: { lines: string[]; code: number }) => {
    wasabi()
    for (const [n, c] of [['new.txt', '123'], ['there.txt', '123456']]) writeFileSync(join(local('project'), n), c)
    const calls: string[][] = [], events: syncrun.SyncEvent[] = []
    const exec: syncrun.Exec = async (cmd, onLine) => { calls.push(cmd); if (cmd[2] === 'ls') { ls.lines.forEach(onLine); return ls.code } return 0 }
    const result = await syncrun.run({ pod_id: 'storage:wasabi', direction: 'push', existing: 'keep', delete_excluded: false, strict: true, folders: only }, (e) => events.push(e), new AbortController().signal, undefined, exec)
    return { result, events, copies: calls.filter((c) => c[2] === 'cp'), calls }
  }
  it('sends only what is not on the target, and says what differs was left', async () => {
    const r = await go({ lines: ['2026-12-05 08:53:04          9 project/there.txt'], code: 0 })
    expect(r.result.failed).toBe(0)
    expect(r.copies.map((c) => c[c.length - 1]).some((x) => String(x).includes('there.txt'))).toBe(false)
    expect(r.copies).toHaveLength(1); expect(r.copies[0].join(' ')).toContain('project/new.txt'); expect(r.copies[0]).not.toContain('--recursive')
    expect(r.events.map((e) => e.text).join('\n')).toMatch(/1 of them have another size and were left as they are/)
  })
  it('sends nothing when the target cannot be listed, and the run fails', async () => {
    const r = await go({ lines: ['An error occurred'], code: 255 })
    expect(r.copies).toEqual([])
    expect(r.result.failed).toBe(1)
    expect(r.result.message).toMatch(/nothing of it is sent/)
  })
  it('strict: a ticked folder that is mapped but not there fails the run before anything is sent', async () => {
    wasabi()
    const calls: string[][] = []
    await expect(syncrun.run({ pod_id: 'storage:wasabi', direction: 'push', existing: 'keep', strict: true, folders: { local: { project: join(dir, 'gone') }, sync: { 'comfy-shared': false } } }, () => undefined, new AbortController().signal, undefined, async (c) => { calls.push(c); return 0 })).rejects.toThrow(/gone.*does not exist on this PC/)
    expect(calls).toEqual([])
  })
})

describe('an empty folder', () => {
  const nothing = async () => ({ code: 1, stdout: '', stderr: '' })
  const offline = { listVolumes: async () => { throw new Error('offline') }, getVolume: async () => { throw new Error('offline') } } as never
  it('lists as empty, not as "aws exited 1"', async () => {
    const opts = { client: offline, aws: nothing as never }
    expect(await podpull.listVolumeKeys(VOL, 'comfy-shared/output/nothing', {}, opts)).toEqual([])
    expect((await podpull.listVolumeKeysChunked(VOL, 'comfy-shared/output/nothing', {}, opts))!.keys).toEqual([])
  })
  it('a listing that says why it failed still fails', async () => {
    await expect(podpull.listVolumeKeys(VOL, 'comfy-shared/output/x', {}, { client: offline, aws: (async () => ({ code: 1, stdout: '', stderr: 'AccessDenied' })) as never })).rejects.toThrow(/AccessDenied/)
  })
  const planned = async (req: sourcesync.Req) => {
    const { plan_id } = await sourcesync.plan(req)
    let s = await sourcesync.planStatus(plan_id)
    while (s.state === 'listing') { await new Promise((r) => setTimeout(r, 5)); s = await sourcesync.planStatus(plan_id) }
    return s
  }
  it('its plan says it is empty', async () => {
    publish.setDeps({ volumeKeys: (async () => []) as never })
    const s = await planned({ source: { type: 'volume', volume_id: VOL }, prefix: 'comfy-shared/output/nothing' })
    expect(s.state).toBe('done'); expect(s.plan!.reason).toBe(sourcesync.EMPTY); expect(s.plan!.can_start).toBe(false)
  })
  it('a storage folder with nothing in it too', async () => {
    wasabi(); storage.setAws((async () => ({ code: 1, stdout: '', stderr: '' })) as never)
    const s = await planned({ source: { type: 'storage', storage_id: 'wasabi' }, prefix: 'nothing' })
    expect(s.plan!.reason).toBe(sourcesync.EMPTY)
  })
  it('a pull maps the volume by the folders\' pod paths', async () => {
    const asked: string[] = []
    publish.setDeps({ volumeKeys: (async (_v: string, prefix: string) => { asked.push(prefix); return prefix === 'trees/canal/shots/' ? [{ key: 'trees/canal/shots/a.txt', bytes: 3 }] : [] }) as never })
    const cfg = mounts.load(); cfg.containers = { project: '/workspace/trees/canal' }; mounts.put(cfg)
    const s = await planned({ source: { type: 'volume', volume_id: VOL }, prefix: 'trees/canal/shots' })
    expect(s.plan!.to_copy.files).toBe(1); expect(s.plan!.dest.dir).toBe(local('project'))
    await planned({ source: { type: 'volume', volume_id: VOL } })
    expect(asked).toContain('trees/canal/')
  })
})

describe('Binc\'s mirror is never a place a pull writes', () => {
  const inside = () => join(mirrorDir(), 'ComfyUI-Shared')
  it('a plan to a folder in it is refused, and a mapping into it takes nothing', async () => {
    await expect(sourcesync.plan({ source: { type: 'volume', volume_id: VOL }, prefix: 'comfy-shared/output', dest_dir: inside() })).rejects.toThrow(/mirror/)
    publish.setDeps({ volumeKeys: (async () => [{ key: 'comfy-shared/output/a.dpx', bytes: 3 }]) as never })
    const cfg = mounts.load(); cfg.folders['comfy-shared'] = inside(); mounts.save(cfg)
    const { plan_id } = await sourcesync.plan({ source: { type: 'volume', volume_id: VOL }, prefix: 'comfy-shared/output' })
    let s = await sourcesync.planStatus(plan_id)
    while (s.state === 'listing') { await new Promise((r) => setTimeout(r, 5)); s = await sourcesync.planStatus(plan_id) }
    expect(s.plan!.can_start).toBe(false); expect(s.plan!.reason).toMatch(/mirror/)
  })
  it('a pull sync leaves such a folder out', () => {
    const warnings: string[] = []
    const steps = syncrun.planFor({ pod_id: `volume:${VOL}`, direction: 'pull', folders: { local: { 'comfy-shared': inside() }, pull_shared: ['output'] } }, (m) => warnings.push(m))
    expect(steps.filter((s) => s.local.startsWith(mirrorDir()))).toEqual([])
    expect(warnings.join(' ')).toMatch(/mirror/)
  })
  it('the sync rules do not copy into it', async () => {
    const listed: string[] = []
    publish.setDeps({ volumeKeys: (async (_v: string, p: string) => { listed.push(p); return [] }) as never })
    syncrules.set(VOL, 'generated', [{ type: 'local' }])
    await localcopy.onEvent('generated', VOL, ['comfy-shared/output/a'], { shared: inside() })
    expect(listed).toEqual([])
    expect(readFileSync(process.env.HISTORY_FILE!, 'utf8')).toMatch(/mirror/)
  })
})

// ----- Generated for a workflow run -----
const FOUND = [
  { source_key: 'comfy-shared/output/canal/r1/sh1/a.0001.dpx', key: 'canal/r1/sh1/a.0001.dpx', bytes: 5 },
  { source_key: 'comfy-shared/output/canal/r1/sh1/a.0002.dpx', key: 'canal/r1/sh1/a.0002.dpx', bytes: 5 },
]
function listening() {
  const w = { listed: 0, pc: [] as { folders: string[]; files?: Record<string, string[]>; shared?: string }[], sent: [] as { from: string; storages?: string[]; noPullBack?: boolean; ev: string; n: number }[] }
  rungenerated.setDeps({
    runOutputs: async () => { w.listed++; return { files: FOUND, problems: [] } },
    runningPods: async () => [],
    fromVolume: (async (ev: string, _v: string, files: unknown[], _s: unknown, o: storage.SendOpts) => { w.sent.push({ from: 'volume', ev, n: files.length, storages: o.storages, noPullBack: o.noPullBack }); return [] }) as never,
    toPc: (async (_ev: string, _v: string, folders: string[], o: { files?: Record<string, string[]>; shared?: string }) => { w.pc.push({ folders, ...o }) }) as never,
  })
  return w
}
const ran: rungenerated.Ran = { volume_id: VOL, shot: 'sh1', round: 'r1', graphs: ['g.json'], since: 0, what: 'r1 sh1', task_id: 't1' }

describe('Generated for what a run wrote', () => {
  it('with no rule nothing is even listed', async () => {
    const w = listening()
    await rungenerated.raise(ran)
    expect(w).toMatchObject({ listed: 0, pc: [], sent: [] })
  })
  it('this PC gets the files by folder, the storages that listen get them as Generated', async () => {
    wasabi(); syncrules.set(VOL, 'generated', [{ type: 'local' }, { type: 'storage', id: 'wasabi' }])
    const w = listening()
    await rungenerated.raise({ ...ran, shared: '/tmp/shared-of-this-run' })
    expect(w.pc).toEqual([{ folders: ['comfy-shared/output/canal/r1/sh1'], files: { 'comfy-shared/output/canal/r1/sh1': ['a.0001.dpx', 'a.0002.dpx'] }, shared: '/tmp/shared-of-this-run' }])
    expect(w.sent).toEqual([{ from: 'volume', ev: 'generated', n: 2, storages: ['wasabi'], noPullBack: undefined }])
  })
  it('a storage the push sends to is not sent again', async () => {
    wasabi(); syncrules.set(VOL, 'generated', [{ type: 'storage', id: 'wasabi' }])
    const w = listening()
    await rungenerated.raise({ ...ran, pushed_to: ['wasabi'] })
    expect(w).toMatchObject({ listed: 0, sent: [] })
    expect(readFileSync(process.env.HISTORY_FILE!, 'utf8')).toMatch(/not sent twice/)
  })
  it('Sync To This PC off: nothing comes here, not even back from a storage', async () => {
    wasabi(); syncrules.set(VOL, 'generated', [{ type: 'local' }, { type: 'storage', id: 'wasabi' }])
    const w = listening()
    await rungenerated.raise({ ...ran, to_pc: false })
    expect(w.pc).toEqual([])
    expect(w.sent).toMatchObject([{ noPullBack: true }])
    expect(readFileSync(process.env.HISTORY_FILE!, 'utf8')).toMatch(/Sync To This PC is off/)
  })
})

describe('Generated for a run started by hand', () => {
  const job = (state: string, results: { path: string; state: string }[]) => ({ id: 'run-1', pod_id: 'pod-by-hand', pod_name: 'mine', state, started_at: new Date(0).toISOString(), results }) as never
  it('raises it once for the graphs that finished, on the pod\'s volume', async () => {
    wasabi(); syncrules.set(VOL, 'generated', [{ type: 'storage', id: 'wasabi' }])
    podvolume.remember('pod-by-hand', VOL)
    const asked: { shot: string; graphs: string[] }[] = [], w = listening()
    rungenerated.setDeps({ runOutputs: async (_v, o) => { asked.push(o); return { files: FOUND, problems: [] } }, runningPods: async () => [], fromVolume: (async () => { w.sent.push({ from: 'volume', ev: 'generated', n: 2 }); return [] }) as never })
    await runflows.afterRun(job('done', [{ path: 'a.json', state: 'done' }, { path: 'b.json', state: 'failed' }]))
    expect(asked).toEqual([expect.objectContaining({ shot: '', graphs: ['a.json'] })])
    expect(w.sent).toHaveLength(1)
    await runflows.afterRun(job('cancelled', [{ path: 'a.json', state: 'done' }]))
    await runflows.afterRun(job('failed', [{ path: 'b.json', state: 'failed' }]))
    expect(asked).toHaveLength(1)
  })
})

// ----- the queue -----
const TARGETS: storage.PushTarget[] = [{ id: 'wasabi', name: 'Wasabi', ready: true, default: false }]
const PLACE = { graphs: [{ shot: 'cgi-043', name: 'b.json', path: '/workspace/comfy-shared/workflows/rounds/r/b.json' }], linked: 1 }
function world(extra: Partial<queue.Deps> = {}) {
  const w = {
    runs: new Map<string, { state: string; ok: number }>(), pull: 'running', created: [] as (mounts.FolderOverride | undefined)[], raised: [] as rungenerated.Ran[],
    copies: [] as { req: syncrun.SyncRequest; end: (r?: Partial<syncrun.SyncResult>) => void; fail: (m: string) => void; aborted: () => boolean }[],
    renders: [] as { skip_storages?: string[] }[],
  }
  queue.configure({
    shotsOf: async () => ['cgi-043'], planPull: async () => ({ price_per_hour: 4, ceiling_minutes: 60, bytes: 1 }), volumePods: async () => [],
    podReady: async () => ({ ready: true, price: 4 }), resumePod: async () => undefined, ensureVolume: async () => undefined, cardPrice: async () => 1,
    createPod: async (name, _r, _g, _c, _l, folders) => { w.created.push(folders); return { id: `new${w.created.length}`, name } },
    assignShot: () => undefined, stopPod: async () => undefined, autoSync: () => true,
    pull: async () => ({ id: 'pj1' }), pullJob: (() => ({ id: 'pj1', state: w.pull, pod_id: 'pp', pod_name: 'pull', files: 1, place: PLACE })) as never, cancelPull: () => undefined,
    run: async () => { const id = `rj${w.runs.size + 1}`; w.runs.set(id, { state: 'running', ok: 0 }); return { id } },
    runJob: ((id: string) => { const r = w.runs.get(id); return r ? { id, state: r.state, ok: r.ok, failed: r.state === 'failed' ? 1 : 0, results: [{ path: 'b.json', state: r.ok ? 'done' : r.state, ...(r.state === 'failed' ? { error: 'boom' } : {}) }] } : null }) as never,
    cancelRun: () => undefined, preflight: async () => [],
    pushTargets: () => TARGETS, outputRoots: async () => ['output/canal/round1/cgi-043'],
    runOutputs: async () => ({ files: [], problems: [] }), sendOutputs: async () => ({ missing: [], warnings: [] }),
    syncBefore: (req, _send, signal) => new Promise((res, rej) => { w.copies.push({ req, end: (r) => res({ steps: 1, failed: 0, warned: 0, cancelled: false, ...r }), fail: (m) => rej(new Error(m)), aborted: () => signal.aborted }) }),
    generated: async (r) => { w.raised.push(r) },
    ...extra,
  })
  return w
}
type World = ReturnType<typeof world>
const ROUND = 'brynley-comfy-2026-10-22', OPTS = { approved_by: 'Lucas', shots: ['cgi-043'] }
const task = (kind: queue.TaskKind) => queue.list().tasks.find((t) => t.kind === kind)!
const ticks = async (n = 3) => { for (let i = 0; i < n; i++) { await queue.tick(); await new Promise((r) => setTimeout(r, 1)) } await queue.settlePushes() }
const finishRun = async (w: World, state = 'done', ok = 1) => { for (const r of w.runs.values()) { r.state = state; r.ok = ok } await ticks() }

describe('Sync Before The Run', () => {
  it('without it an import is as before: no copy task, no folders', async () => {
    world()
    const imp = await queue.importRound(ROUND, OPTS)
    expect(imp.folders).toBeUndefined(); expect(imp.sync_before).toBeUndefined()
    expect(queue.list().tasks.map((t) => t.kind)).toEqual(['pull', 'run'])
  })
  it('the run waits for the copy, which goes to the volume, never overwrites or deletes, and carries the run\'s folders', async () => {
    const w = world(), before = saved()
    const folders = { sync: { project: false }, container: { project: '/workspace/p2' } }
    await queue.importRound(ROUND, { ...OPTS, sync_before: true, folders })
    expect(saved()).toBe(before)
    expect(queue.list().tasks.map((t) => t.kind)).toEqual(['pull', 'sync', 'run'])
    w.pull = 'done'; await ticks()
    expect(w.copies).toHaveLength(1)
    expect(w.copies[0].req).toEqual({ pod_id: `volume:${VOL}`, direction: 'push', existing: 'keep', delete_excluded: false, strict: true, folders })
    expect(task('run').state).toBe('waiting'); expect(w.created).toEqual([])
    w.copies[0].end(); await ticks()
    expect(task('sync').state).toBe('done')
    expect(w.created).toEqual([folders]); expect(task('run').state).toBe('running')
  })
  it('a failed copy holds the run and says why; no pod is started; Retry on the copy releases it', async () => {
    const w = world()
    await queue.importRound(ROUND, { ...OPTS, sync_before: true })
    w.pull = 'done'; await ticks()
    w.copies[0].fail('project: /pc/project does not exist on this PC'); await ticks()
    expect(task('sync')).toMatchObject({ state: 'failed', error: expect.stringMatching(/does not exist/) })
    expect(task('run')).toMatchObject({ state: 'held', held_reason: expect.stringMatching(/copy before the run did not finish.*does not exist.*Retry the copy/) })
    expect(w.created).toEqual([]); expect(queue.list().imports[0].state).toBe('active'); expect(w.raised).toEqual([])
    queue.retryTask(task('run').id); await ticks()
    expect(task('run').state).toBe('held')   // still: the copy has not been made
    queue.retryTask(task('sync').id); await ticks()
    expect(w.copies).toHaveLength(2); expect(task('run').state).toBe('waiting')
    w.copies[1].end(); await ticks()
    expect(task('run').state).toBe('running')
  })
  it('a copy that reports failed folders holds too', async () => {
    const w = world()
    await queue.importRound(ROUND, { ...OPTS, sync_before: true })
    w.pull = 'done'; await ticks()
    w.copies[0].end({ failed: 1, message: 'The volume is full' }); await ticks()
    expect(task('run')).toMatchObject({ state: 'held', held_reason: expect.stringMatching(/volume is full/) })
  })
  it('cancelling the copy stops it and holds the run', async () => {
    const w = world()
    await queue.importRound(ROUND, { ...OPTS, sync_before: true })
    await ticks()
    queue.cancelTask(task('sync').id); await ticks()
    expect(w.copies[0].aborted()).toBe(true)
    expect(task('run')).toMatchObject({ state: 'held', held_reason: expect.stringMatching(/was cancelled/) })
  })
  it('a copy the app left running reads as interrupted, and the run is held, not failed', async () => {
    const w = world()
    await queue.importRound(ROUND, { ...OPTS, sync_before: true })
    w.pull = 'done'; await ticks()
    const file = JSON.parse(readFileSync(process.env.QUEUE_FILE!, 'utf8'))
    process.env.QUEUE_FILE = join(dir, 'queue-after-restart'); writeFileSync(process.env.QUEUE_FILE, JSON.stringify(file))
    queue.forget(); await ticks()
    expect(task('sync').state).toBe('interrupted'); expect(task('run').state).toBe('held')
  })
  it('plates go only with their own named yes', async () => {
    const w = world()
    await expect(queue.importRound(ROUND, { ...OPTS, sync_before: true, folders: { sync: { plates: true } } })).rejects.toThrow(/named yes/)
    await expect(queue.importRounds([{ round: ROUND, shots: ['cgi-043'] }], { approved_by: 'Lucas', sync_before: true, folders: { sync: { plates: true } } })).rejects.toThrow(/named yes/)
    expect(queue.list().imports).toHaveLength(0)
    await queue.importRound(ROUND, { ...OPTS, sync_before: true, folders: { sync: { plates: true } }, plates_approved_by: 'Brynley' })
    await ticks()
    expect(w.copies[0].req).toMatchObject({ plates: true, approved_by: 'Brynley' })
  })
  it('a saved plates tick needs the yes as well, and a yes with no tick sends no plates', async () => {
    const w = world()
    const cfg = mounts.load(); cfg.sync_folders = { plates: true }; mounts.put(cfg)
    await expect(queue.importRound(ROUND, { ...OPTS, sync_before: true })).rejects.toThrow(/named yes/)
    await queue.importRound(ROUND, { ...OPTS, sync_before: true, folders: { sync: { plates: false } }, plates_approved_by: 'Brynley' })
    await ticks()
    expect(w.copies[0].req.plates).toBeUndefined(); expect(w.copies[0].req.approved_by).toBeUndefined()
  })
  it('folders at other pod paths use no pod that was made without them', async () => {
    const w = world({ volumePods: async () => [{ id: 'old', name: 'mine', state: 'running', price: 1 }] })
    await queue.importRound(ROUND, { ...OPTS, folders: { container: { project: '/workspace/p2' } } })
    w.pull = 'done'; await ticks()
    expect(w.created).toHaveLength(1); expect(task('run').pod_id).toBe('new1')
  })
  it('an unknown folder or a bad path queues nothing', async () => {
    world()
    await expect(queue.importRound(ROUND, { ...OPTS, folders: { local: { nope: '/x' } } })).rejects.toThrow(/no folder named/)
    await expect(queue.planImport(ROUND, { folders: { container: { project: '/etc' } } })).rejects.toThrow(/under the mount path/)
    expect(queue.list().imports).toHaveLength(0)
  })
})

describe('Generated from the queue', () => {
  it('fires once for a finished run, with its graphs, and leaves the push\'s storage to the push', async () => {
    const w = world()
    await queue.importRound(ROUND, { ...OPTS, push_to: ['wasabi'], sync_to_pc: true })
    w.pull = 'done'; await ticks()
    expect(w.raised).toEqual([])
    await finishRun(w); await ticks()
    expect(w.raised).toEqual([expect.objectContaining({ volume_id: VOL, shot: 'cgi-043', graphs: ['b.json'], pushed_to: ['wasabi'] })])
    expect(w.raised[0].to_pc).toBeUndefined()
    expect(task('run').generated).toBeTruthy()
  })
  it('a run with Sync To This PC off says so', async () => {
    const w = world()
    await queue.importRound(ROUND, { ...OPTS, push_to: [] })
    w.pull = 'done'; await ticks(); await finishRun(w)
    expect(w.raised).toEqual([expect.objectContaining({ to_pc: false })])
    expect(w.raised[0].pushed_to).toBeUndefined()
  })
  it('does not fire for a held run or a cancelled one', async () => {
    const w = world({ preflight: async () => [{ folder: 'f', message: 'would write over files', approvable: true }], volumePods: async () => [] })
    await queue.importRound(ROUND, OPTS)
    w.pull = 'done'; await ticks()
    expect(task('run').state).toBe('held'); expect(w.raised).toEqual([])
    queue.reset(); queue.forget(); process.env.QUEUE_FILE = join(dir, 'q2')
    const x = world()
    await queue.importRound(ROUND, OPTS)
    x.pull = 'done'; await ticks(); await finishRun(x, 'cancelled', 1)
    expect(task('run').state).toBe('cancelled'); expect(x.raised).toEqual([])
  })
  it('a run that failed after a graph finished raises it for that graph; one with none finished does not', async () => {
    const w = world()
    await queue.importRound(ROUND, OPTS)
    w.pull = 'done'; await ticks(); await finishRun(w, 'failed', 0)
    expect(task('run').state).toBe('failed'); expect(w.raised).toEqual([])
  })
  it('the videos an import generates are left to its push for the storages it pushes to', async () => {
    const asked: { skip_storages?: string[] }[] = []
    const w = world({ newSequences: async () => ({ sequences: [{ dir: 'd', stem: 'a', first: 1, last: 2 } as never], skipped: [] }), startRender: (async (req: { skip_storages?: string[] }) => { asked.push(req); return { job_id: 'rn1' } }) as never, renderJob: () => undefined })
    await queue.importRound(ROUND, { ...OPTS, push_to: ['wasabi'], generate_outputs: true })
    w.pull = 'done'; await ticks(); await finishRun(w)
    expect(asked).toEqual([expect.objectContaining({ skip_storages: ['wasabi'] })])
  })
})

describe('an import\'s own Output Folder (docs/ADR-095)', () => {
  const own = () => { const d = join(dir, 'its renders'); mkdirSync(d, { recursive: true }); return d }
  it('goes with its pod, its Generated, its videos and its push, and is not saved', async () => {
    const output = own(), before = saved(), videos: { pull_to?: unknown }[] = [], pushes: unknown[] = []
    const w = world({ runOutputs: async () => ({ files: FOUND, problems: [] }), sendOutputs: (async (...a: unknown[]) => { pushes.push(a[3]); return { missing: [], warnings: [] } }) as never,
      newSequences: async () => ({ sequences: [{ dir: 'd', stem: 'a', first: 1, last: 2 } as never], skipped: [] }), startRender: (async (req: { pull_to?: unknown }) => { videos.push(req); return { job_id: 'rn1' } }) as never, renderJob: () => undefined })
    await queue.importRound(ROUND, { ...OPTS, push_to: ['wasabi'], generate_outputs: true, sync_to_pc: true, folders: { output } })
    w.pull = 'done'; await ticks(); await finishRun(w); await ticks()
    expect(w.created).toEqual([{ output }])
    expect(w.raised).toEqual([expect.objectContaining({ output })])
    expect(videos).toEqual([expect.objectContaining({ pull_to: { output } })])
    expect(saved()).toBe(before)
  })
  it('the next import has none of it', async () => {
    const w = world()
    await queue.importRound(ROUND, { ...OPTS, push_to: [], folders: { output: own() } })
    w.pull = 'done'; await ticks(); await finishRun(w)
    queue.reset(); queue.forget(); process.env.QUEUE_FILE = join(dir, 'q3')
    const x = world()
    await queue.importRound(ROUND, { ...OPTS, push_to: [] })
    x.pull = 'done'; await ticks(); await finishRun(x)
    expect(x.created).toEqual([undefined])
    expect(x.raised[0].output).toBeUndefined()
  })
  it('one that cannot be used refuses the import before anything is queued', async () => {
    world()
    await expect(queue.importRound(ROUND, { ...OPTS, folders: { output: join(mirrorDir(), 'out') } })).rejects.toThrow(/mirror/)
    expect(queue.list().tasks).toEqual([])
  })
  it('Generated hands it to this PC and to what a storage sends back', async () => {
    wasabi(); syncrules.set(VOL, 'generated', [{ type: 'local' }, { type: 'storage', id: 'wasabi' }])
    const got: unknown[] = []
    listening()
    rungenerated.setDeps({ runOutputs: async () => ({ files: FOUND, problems: [] }), runningPods: async () => [], toPc: (async (...a: unknown[]) => { got.push(a[3]) }) as never, fromVolume: (async (...a: unknown[]) => { got.push((a[4] as { pullTo?: unknown }).pullTo); return [] }) as never })
    await rungenerated.raise({ ...ran, output: '/Volumes/R/out' })
    expect(got).toEqual([expect.objectContaining({ output: '/Volumes/R/out' }), { output: '/Volumes/R/out' }])
  })
  it('a run by hand takes its pod\'s', async () => {
    wasabi(); syncrules.set(VOL, 'generated', [{ type: 'local' }])
    const output = own(), got: unknown[] = []
    podconfigs.set('pod-by-hand', mounts.withFolders(mounts.load(), { output })); podvolume.remember('pod-by-hand', VOL)
    rungenerated.setDeps({ runOutputs: async () => ({ files: FOUND, problems: [] }), toPc: (async (...a: unknown[]) => { got.push(a[3]) }) as never })
    await runflows.afterRun({ id: 'run-1', pod_id: 'pod-by-hand', pod_name: 'mine', state: 'done', started_at: new Date(0).toISOString(), results: [{ path: 'a.json', state: 'done' }] } as never)
    expect(got).toEqual([expect.objectContaining({ output })])
  })
})

// ----- edge cases -----
const odd = 'Mes Plans é ü 日本 (v2) & co'
const push = (folders?: mounts.FolderOverride, more: Partial<syncrun.SyncRequest> = {}) => syncrun.planFor({ pod_id: `volume:${VOL}`, direction: 'push', ...(folders ? { folders } : {}), ...more })
const execFake = (lines: string[] = []) => {
  const calls: string[][] = []
  const exec: syncrun.Exec = async (cmd, onLine) => { calls.push(cmd); if (cmd[2] === 'ls') lines.forEach(onLine); return 0 }
  return { calls, exec }
}
const copyProject = (exec: syncrun.Exec) => syncrun.run({ pod_id: 'storage:wasabi', direction: 'push', existing: 'keep', strict: true, folders: { sync: { 'comfy-shared': false } } }, () => undefined, new AbortController().signal, undefined, exec)

describe('spaces and letters outside ASCII', () => {
  it('a folder on this PC is planned, saved and copied under its exact name', async () => {
    const at = join(dir, odd, 'project'), name = 'plán 01 – final.txt'
    mkdirSync(at, { recursive: true }); writeFileSync(join(at, name), 'abc')
    expect(push({ local: { project: at } }).find((s) => s.key === 'project')!.local).toBe(`${at}/`)
    const cfg = mounts.load(); cfg.folders.project = at; mounts.put(cfg)
    expect(mounts.load().folders.project).toBe(at)
    wasabi()
    const f = execFake()
    expect((await copyProject(f.exec)).failed).toBe(0)
    const args = f.calls.filter((c) => c[2] === 'cp').flat()
    expect(args.some((a) => a.startsWith(at))).toBe(true)   // one argument, never split on the spaces
  })
  it('a file of that name already on the target is left', async () => {
    const name = 'plán 01 – final.txt'
    writeFileSync(join(local('project'), name), 'abc')
    wasabi()
    const f = execFake([`2026-12-05 08:53:04          3 project/${name}`])
    await copyProject(f.exec)
    expect(f.calls.filter((c) => c[2] === 'cp')).toEqual([])
  })
  it('a pod path takes letters of any language', () => {
    const cfg = mounts.withFolders(mounts.load(), { container: { project: '/workspace/projét/日本' } })
    expect(row(cfg, 'project').container).toBe('/workspace/projét/日本')
    expect(mounts.volumeKeyOf(cfg, 'project')).toBe('projét/日本/')
  })
  it.each(['/workspace/my project', '/workspace/a;b', '/workspace/a=b', '/workspace/$(id)', '/workspace/a`b`', "/workspace/a'b", '/workspace/(x)', '/workspace/./x', '/workspace/a/../b', '/workspace//x', '/workspace/../etc', '/elsewhere/x', `/workspace/${'a'.repeat(300)}`])('a pod path the pod could misread is refused, saved or for one run: %s', (path) => {
    expect(() => mounts.withFolders(mounts.load(), { container: { project: path } })).toThrow(/under the mount path/)
    const cfg = mounts.load(); cfg.containers = { project: path }
    expect(() => mounts.put(cfg)).toThrow()
  })
  it('the same rule holds for a folder of your own changed for one run', () => {
    const cfg = mounts.load(); cfg.custom = [{ name: 'refs', local: local('refs'), container: '', link: '', mode: 'rw' }]; mounts.put(cfg)
    expect(() => mounts.withFolders(mounts.load(), { container: { refs: '/workspace/../etc' } })).toThrow(/under the mount path/)
    expect(() => mounts.withFolders(mounts.load(), { container: { refs: '/workspace/a;b' } })).toThrow(/under the mount path/)
  })
})

describe('folders inside one another', () => {
  it('two pod paths that overlap are refused, whichever holds the other', () => {
    for (const container of [{ project: '/workspace/a', plates: '/workspace/a' }, { project: '/workspace/a', plates: '/workspace/a/b' }, { project: '/workspace/a/b', plates: '/workspace/a' }, { plates: '/workspace/comfy-shared/plates' }, { project: '/workspace/plates' }] as Record<string, string>[])
      expect(() => mounts.withFolders(mounts.load(), { container }), JSON.stringify(container)).toThrow(/overlaps/)
  })
  it('names that only start alike do not overlap', () => {
    expect(() => mounts.withFolders(mounts.load(), { container: { project: '/workspace/plates2' } })).not.toThrow()
  })
  it('a pod path over a folder of your own is refused', () => {
    const cfg = mounts.load(); cfg.custom = [{ name: 'refs', local: local('refs'), container: '/workspace/refs', link: '', mode: 'rw' }]; mounts.put(cfg)
    expect(() => mounts.withFolders(mounts.load(), { container: { project: '/workspace/refs/in' } })).toThrow(/overlaps refs/)
  })
  it('plates inside the project are never carried along without their yes', () => {
    const inside = join(local('project'), 'plates'); mkdirSync(inside, { recursive: true })
    expect(() => push({ local: { plates: inside } })).toThrow(/named yes/)
    expect(() => push({ local: { project: local('plates') } })).toThrow(/named yes/)
    const link = join(dir, 'a-link'); symlinkSync(local('plates'), link)
    expect(() => push({ local: { project: link } })).toThrow(/named yes/)
    expect(() => push({ local: { plates: inside }, sync: { plates: true } }, { plates: true, approved_by: 'Binc' })).not.toThrow()
    expect(() => push({ local: { plates: inside }, sync: { project: false } })).not.toThrow()   // the folder that holds them does not go
  })
  it('an ordinary Sync of a saved configuration is not changed by that rule', () => {
    const cfg = mounts.load(); cfg.folders.plates = join(local('project'), 'plates'); mounts.save(cfg)
    expect(() => push()).not.toThrow()
    expect(() => push(undefined, { strict: true, existing: 'keep' })).toThrow(/named yes/)
  })
})

describe('Binc\'s mirror through other names', () => {
  it('a link that leads into it counts as inside it', async () => {
    const link = join(dir, 'looks-local'); symlinkSync(join(mirrorDir(), 'ComfyUI-Shared'), link)
    expect(mounts.inMirror(link)).toBe(true)
    expect(mounts.inMirror(join(link, 'output', 'x'))).toBe(true)
    await expect(sourcesync.plan({ source: { type: 'volume', volume_id: VOL }, prefix: 'comfy-shared/output', dest_dir: join(link, 'output') })).rejects.toThrow(/mirror/)
    const warnings: string[] = []
    const steps = syncrun.planFor({ pod_id: `volume:${VOL}`, direction: 'pull', folders: { local: { 'comfy-shared': link }, pull_shared: ['output'] } }, (m) => warnings.push(m))
    expect(steps.filter((s) => s.local.startsWith(link))).toEqual([])
    expect(warnings.join(' ')).toMatch(/mirror/)
  })
  it('dots and a trailing slash do not get round it; a neighbour of the same start is not it', () => {
    expect(mounts.inMirror(`${mirrorDir()}/x/../y/`)).toBe(true)
    expect(mounts.inMirror(`${mirrorDir()}-copy/x`)).toBe(false)
    expect(mounts.inMirror(local('project'))).toBe(false)
  })
})

describe('one pod\'s folders do not reach the next', () => {
  it('a second pod, made without any, has the default ones and no configuration of its own', async () => {
    const cfg = mounts.load(); cfg.dry_run = true; mounts.save(cfg)
    const before = saved()
    const first = await pods.create({ name: 'one', gpu: 'rtx4090', folders: { container: { project: '/workspace/p2' }, local: { project: join(dir, 'other') } } } as never)
    const second = await pods.create({ name: 'two', gpu: 'rtx4090' } as never)
    expect(podconfigs.get(first.id)!.containers).toEqual({ project: '/workspace/p2' })
    expect(podconfigs.get(second.id) ?? null).toBeNull()
    expect(saved()).toBe(before)
    expect(push().find((s) => s.key === 'project')!.local).toBe(`${local('project')}/`)
  })
  it('applying one override leaves the configuration it came from untouched', () => {
    const base = mounts.load(), was = JSON.stringify(base)
    mounts.withFolders(base, { local: { project: '/x', 'custom-nodes': '/y' }, container: { plates: '/workspace/q' }, sync: { plates: true }, sync_shared: ['models'], pull_shared: [] })
    expect(JSON.stringify(base)).toBe(was)
  })
  it('two imports keep their own', async () => {
    world()
    await queue.importRound(ROUND, { ...OPTS, folders: { sync: { project: false } }, sync_before: true })
    await queue.importRound('brynley-comfy-2026-10-23', { ...OPTS, sync_before: true })
    const all = queue.list().imports.map((i) => i.folders)
    expect(all.filter(Boolean)).toEqual([{ sync: { project: false } }])
    expect(all.filter((f) => !f)).toHaveLength(1)
  })
})

describe('the copy before a run, when things go wrong', () => {
  const restart = () => {
    const file = readFileSync(process.env.QUEUE_FILE!, 'utf8')
    queue.stop(); queue.reset()
    process.env.QUEUE_FILE = join(dir, `queue-after-${++restarts}`); writeFileSync(process.env.QUEUE_FILE, file)
    queue.forget()
  }
  let restarts = 0
  const start = async (w: World) => { await queue.importRound(ROUND, { ...OPTS, sync_before: true }); w.pull = 'done'; await ticks() }

  it('cancelling the whole import stops the copy and starts no pod', async () => {
    const w = world()
    await start(w)
    queue.cancelImport(queue.list().imports[0].id); await ticks()
    expect(w.copies[0].aborted()).toBe(true)
    w.copies[0].end(); await ticks()   // a copy that ends after the cancel changes nothing
    expect(task('sync').state).toBe('cancelled'); expect(task('run').state).toBe('cancelled'); expect(w.created).toEqual([])
  })
  it('the app restarts during the copy: Retry makes it again and the run goes on', async () => {
    const w = world()
    await start(w)
    restart()
    const x = world(); x.pull = 'done'; await ticks()
    expect(task('sync').state).toBe('interrupted'); expect(task('run').state).toBe('held'); expect(x.created).toEqual([])
    queue.retryTask(task('sync').id); await ticks()
    expect(x.copies).toHaveLength(1); x.copies[0].end(); await ticks()
    expect(task('run').state).toBe('running'); expect(w.created).toEqual([])
  })
  it('the app restarts while the run still waits for a copy that has not ended its pull', async () => {
    world({ syncBefore: () => new Promise(() => undefined) })
    await queue.importRound(ROUND, { ...OPTS, sync_before: true, folders: { sync: { project: false } } })
    restart()
    const x = world(); await ticks()
    expect(task('run').state).not.toBe('running'); expect(x.created).toEqual([])
    expect(queue.list().imports[0]).toMatchObject({ sync_before: { volume_id: VOL }, folders: { sync: { project: false } } })
  })
  it('the app restarts after the copy finished: no second copy', async () => {
    const w = world({ createPod: async () => { throw new Error('no card') } })
    await start(w)
    w.copies[0].end(); await ticks()
    expect(task('sync').state).toBe('done')
    restart()
    const x = world(); x.pull = 'done'; await ticks()
    expect(x.copies).toEqual([]); expect(task('sync').state).toBe('done'); expect(task('run').state).not.toBe('held')
  })
  it('a held run can still be cancelled', async () => {
    const w = world()
    await start(w)
    w.copies[0].fail('offline'); await ticks()
    queue.cancelTask(task('run').id); await ticks()
    expect(task('run').state).toBe('cancelled'); expect(w.created).toEqual([])
  })
  it('a secret in the reason is not kept', async () => {
    const w = world()
    await start(w)
    w.copies[0].fail('upload failed: https://x.example/a?X-Amz-Credential=AKIDEXAMPLE12345ABCD&X-Amz-Signature=deadbeefdeadbeef'); await ticks()
    expect(task('sync').error).not.toContain('deadbeefdeadbeef')
  })
  it('a copy that finds the real folder missing holds the run with the folder named', async () => {
    const w = world({ syncBefore: (req, send, signal) => syncrun.run(req, send, signal, undefined, async () => 0) })
    const cfg = mounts.load(); cfg.folders.project = join(dir, 'unplugged'); mounts.save(cfg)
    await queue.importRound(ROUND, { ...OPTS, sync_before: true })
    w.pull = 'done'
    for (let i = 0; i < 40 && task('run').state !== 'held'; i++) await ticks(1)
    expect(task('run').state).toBe('held'); expect(task('sync').error).toBeTruthy(); expect(w.created).toEqual([])
  })
})

describe('Generated with Push To Storage to the same storage', () => {
  const wired = () => {
    const pushed: unknown[] = [], rule = listening()
    const w = world({ runOutputs: async () => ({ files: FOUND, problems: [] }), sendOutputs: (async (...a: unknown[]) => { pushed.push(a); return { missing: [], warnings: [] } }) as never, generated: rungenerated.raise })
    return { w, pushed, rule }
  }
  it('the files go once: by the push, not by the rule as well', async () => {
    wasabi(); syncrules.set(VOL, 'generated', [{ type: 'storage', id: 'wasabi' }])
    const t = wired()
    await queue.importRound(ROUND, { ...OPTS, push_to: ['wasabi'] })
    t.w.pull = 'done'; await ticks(); await finishRun(t.w); await ticks(8)
    expect(t.pushed).toHaveLength(1)
    expect(t.rule.sent).toEqual([])
  })
  it('with no push the rule sends them, once', async () => {
    wasabi(); syncrules.set(VOL, 'generated', [{ type: 'storage', id: 'wasabi' }])
    const t = wired()
    await queue.importRound(ROUND, { ...OPTS, push_to: [] })
    t.w.pull = 'done'; await ticks(); await finishRun(t.w); await ticks(8)
    expect(t.pushed).toEqual([])
    expect(t.rule.sent).toHaveLength(1)
  })
  it('a restart after the run does not raise it a second time', async () => {
    const w = world()
    await queue.importRound(ROUND, { ...OPTS, push_to: [] })
    w.pull = 'done'; await ticks(); await finishRun(w)
    expect(w.raised).toHaveLength(1)
    const file = readFileSync(process.env.QUEUE_FILE!, 'utf8')
    queue.stop(); queue.reset(); process.env.QUEUE_FILE = join(dir, 'queue-again'); writeFileSync(process.env.QUEUE_FILE, file); queue.forget()
    const x = world(); await ticks()
    expect(x.raised).toEqual([])
  })
  it('a rule that fails never fails the run', async () => {
    const w = world({ generated: async () => { throw new Error('storage down') } })
    await queue.importRound(ROUND, OPTS)
    w.pull = 'done'; await ticks(); await finishRun(w)
    expect(task('run').state).toBe('done')
  })
})
