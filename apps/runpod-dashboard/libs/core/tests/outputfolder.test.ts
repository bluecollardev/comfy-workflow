import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import * as autopublish from '../src/autopublish.js'
import * as autosync from '../src/autosync.js'
import * as autosyncstore from '../src/autosyncstore.js'
import * as configio from '../src/configio.js'
import * as history from '../src/history.js'
import * as localcopy from '../src/localcopy.js'
import * as localoutputs from '../src/localoutputs.js'
import * as mounts from '../src/mounts.js'
import * as outputroots from '../src/outputroots.js'
import * as outputseen from '../src/outputseen.js'
import * as podconfigs from '../src/podconfigs.js'
import * as publish from '../src/publish.js'
import * as renders from '../src/renders.js'
import * as sourcesync from '../src/sourcesync.js'
import * as storage from '../src/storage.js'
import * as sync from '../src/sync.js'
import * as syncrules from '../src/syncrules.js'
import * as syncrun from '../src/syncrun.js'
import { mirrorDir } from '../src/paths.js'
import { scratch } from './helpers.js'
import { VOL, noS3Env, s3Env } from './s3fake.js'

// The Output Folder on this PC (docs/ADR-095). Fakes only: no pod, no volume, no storage, no aws.
let dir = ''
const FILES = ['AUTOSYNC_FILE', 'AUTOSYNC_STATE_FILE', 'AUTOSYNC_MANIFEST_FILE', 'HISTORY_FILE', 'SYNC_RULES_FILE', 'STORAGE_ADAPTERS_FILE', 'QUEUE_FILE', 'SYNC_LOGS_DIR', 'SYNC_RUNS_FILE', 'SOURCE_SYNC_JOBS_FILE', 'POD_CONFIGS_FILE', 'PUBLISH_FILE']
type Obj = { key: string; bytes: number }
let vol: Obj[] = [], bucket: Obj[] = []

const local = (name: string) => join(dir, 'pc', name)
const SHARED = () => local('comfy-shared')
const OLD = () => join(SHARED(), 'output')
const OUT = () => join(dir, 'drive', 'Renders é 4K')
const saved = () => readFileSync(join(dir, 'mounts.json'), 'utf8')
const write = (path: string, text = 'x') => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text) }
const read = (path: string) => readFileSync(path, 'utf8')
/** Save the Output Folder (made, unless `there` is false). */
const choose = (folder: string, there = true) => { if (there) mkdirSync(folder, { recursive: true }); mounts.put({ ...mounts.load(), output_folder: folder }) }

beforeEach(() => {
  dir = scratch()
  for (const k of FILES) process.env[k] = join(dir, k.toLowerCase())
  s3Env()
  const cfg = mounts.load()
  for (const n of ['project', 'plates', 'comfy-shared']) { cfg.folders[n] = local(n); mkdirSync(local(n), { recursive: true }) }
  mounts.save(cfg)
  vol = []; bucket = []
  publish.setDeps({
    volumeKeys: (async (_v: string, prefix: string) => vol.filter((o) => o.key.startsWith(prefix))) as never,
    volumeAccess: (async () => ({ ok: true, id: 'RPKEYID1234567890', secret: 'rpsecretrpsecretrpsecret99', endpoint: 'https://s3api-eu-ro-1.runpod.io', bucket: 'volbucket', region: 'eu-ro-1' })) as never,
  })
  storage.setAws((async (args: string[]) => {
    const key = /^s3:\/\/[^/]+\/(.*)$/.exec(args[2])?.[1] ?? ''
    if (args[1] === 'ls') { const out = bucket.filter((x) => x.key.startsWith(key)).map((x) => `2026-01-01 10:00:00 ${String(x.bytes).padStart(10)} ${x.key}`).join('\n'); return { code: out ? 0 : 1, stdout: out, stderr: '' } }
    const o = [...vol, ...bucket].find((x) => x.key === key)
    mkdirSync(dirname(args[3]), { recursive: true }); writeFileSync(args[3], 'x'.repeat(o?.bytes ?? 0)); return { code: 0, stdout: '', stderr: '' }
  }) as never)
  sourcesync.setDeps({ free: async () => 1e12 })
})
afterEach(async () => {
  autosync.reset(); sourcesync.reset(); publish.setDeps(null); storage.setAws(null); renders.setDeps(null); autopublish.setDeps(null); noS3Env()
  for (const k of FILES) delete process.env[k]
})

const planOf = async (req: sourcesync.Req) => {
  const { plan_id } = await sourcesync.plan(req)
  for (let i = 0; i < 400; i++) { const s = await sourcesync.planStatus(plan_id); if (s.state !== 'listing') { expect(s.state, s.error).toBe('done'); return s.plan! } await new Promise((r) => setTimeout(r, 5)) }
  throw new Error('plan did not finish')
}
const run = async (plan_id: string) => { const { job_id } = await sourcesync.start({ plan_id }); for (let i = 0; i < 600; i++) { const j = (await sourcesync.status(job_id)).jobs[0]; if (j.state !== 'downloading') return j; await new Promise((r) => setTimeout(r, 5)) } throw new Error('job did not finish') }
const until = async (test: () => boolean) => { for (let i = 0; i < 600; i++) { if (test()) return; await new Promise((r) => setTimeout(r, 5)) } throw new Error('never') }
const notes = () => history.list({ kind: 'change' }).map((e) => (e as { detail?: string }).detail ?? '').join('\n')
const wasabi = () => storage.save({ id: 'wasabi', enabled: true, region: 'eu-central-1', bucket: 'bkt', prefix: 'lt', access_key_id: 'AKIDEXAMPLE12345', secret_access_key: 'secretsecretsecretsecret99' } as never)

describe('with no Output Folder everything is as before', () => {
  it('a saved configuration has no such field and outputs come down into ComfyUI-Shared/output', () => {
    const cfg = mounts.load()
    expect(cfg.output_folder).toBeUndefined()
    expect(saved()).not.toContain('output_folder')
    expect(mounts.outputDest()).toEqual({ dir: OLD(), custom: false, problem: '' })
    expect(sync.pullPlan(cfg, []).find((s) => s.key === 'output')!.local).toBe(`${OLD()}/`)
    expect(outputroots.roots()).toEqual([OLD()])
    expect(outputseen.list()).toEqual([])
    expect(publish.localOutputRoot()).toBe(OLD())
    expect(renders.localProxyRoot()).toBe(join(OLD(), '.proxies'))
    expect(renders.localDeliverRoot()).toBe(join(OLD(), 'deliver'))
  })
  it('an empty one is the same as none, and a trailing slash is dropped', () => {
    mounts.put({ ...mounts.load(), output_folder: '' })
    expect(mounts.outputDest().dir).toBe(OLD())
    mkdirSync(OUT(), { recursive: true }); mounts.put({ ...mounts.load(), output_folder: `${OUT()}///` })
    expect(mounts.load().output_folder).toBe(OUT())
  })
})

describe('what can be an Output Folder', () => {
  const put = (output_folder: string) => () => mounts.put({ ...mounts.load(), output_folder })
  it('refuses places that would harm', () => {
    expect(put('renders')).toThrow(/full folder path/)
    expect(put(`${dir}/a/../b`)).toThrow(/full folder path/)
    expect(put('/')).toThrow(/whole disk/)
    expect(put(homedir())).toThrow(/home folder/)
    expect(put(join(mirrorDir(), 'CANALV2', 'out'))).toThrow(/mirror/)
    expect(put(dirname(mirrorDir()))).toThrow(/mirror/)
    const link = join(dir, 'looks-harmless'); symlinkSync(join(mirrorDir(), 'x'), link)
    expect(put(link)).toThrow(/mirror/)
    expect(put(local('plates'))).toThrow(/plates/)
    expect(put(join(local('plates'), 'out'))).toThrow(/plates/)
    expect(put(join(dir, 'pc'))).toThrow(/plates|project|ComfyUI-Shared/)
    expect(put(SHARED())).toThrow(/ComfyUI-Shared or hold it/)
    for (const d of ['input', 'models', 'node-packs', 'custom_nodes', 'workflows', 'temp']) expect(put(join(SHARED(), d, 'x'))).toThrow(new RegExp(`ComfyUI-Shared/${d}`))
    write(join(dir, 'a-file')); expect(put(join(dir, 'a-file'))).toThrow(/is a file/)
    expect(mounts.load().output_folder).toBeUndefined()
  })
  it('allows spaces, non-ASCII, a place inside ComfyUI-Shared or the project, and a drive that is not plugged in', () => {
    for (const ok of [OUT(), OLD(), join(SHARED(), 'renders'), join(local('project'), '07_DELIVER'), '/Volumes/Not Plugged In/out']) { expect(put(ok)).not.toThrow(); expect(mounts.load().output_folder).toBe(ok) }
  })
  it('a later change of the plates into it is refused too', () => {
    choose(OUT())
    const cfg = mounts.load(); cfg.folders.plates = join(OUT(), 'plates')
    expect(() => mounts.put(cfg)).toThrow(/plates folder cannot be inside one another/)
  })
  it('a folder that is not there is a problem, never a fall back to another place', () => {
    choose(join(dir, 'gone'), false)
    expect(mounts.outputDest()).toMatchObject({ dir: join(dir, 'gone'), custom: true })
    expect(mounts.outputDest().problem).toMatch(/is not there/)
    expect(existsSync(join(dir, 'gone'))).toBe(false)
  })
})

describe('what the screens are told', () => {
  it('the folder, and the free space of its drive', async () => {
    const dflt = await mounts.outputInfo()
    expect(dflt).toMatchObject({ dir: OLD(), custom: false, problem: '', default_dir: OLD() })
    expect(dflt.free_bytes).toBeGreaterThan(0)   // ComfyUI-Shared answers although output/ is not made yet
    mkdirSync(OUT(), { recursive: true })
    const typed = await mounts.outputInfo(`${OUT()}/`)
    expect(typed).toMatchObject({ dir: OUT(), custom: true, problem: '' }); expect(typed.free_bytes).toBeGreaterThan(0)
    expect(mounts.load().output_folder).toBeUndefined()   // asking saves nothing
  })
  it('no figure for a folder that is not there; an empty text is ComfyUI-Shared/output even with one saved', async () => {
    choose(join(dir, 'gone'), false)
    expect(await mounts.outputInfo()).toMatchObject({ free_bytes: null, custom: true })
    expect(await mounts.outputInfo('')).toMatchObject({ dir: OLD(), custom: false })
    expect((await mounts.outputInfo(local('plates'))).problem).toMatch(/plates/)
  })
})

describe('one pod\'s or one run\'s own', () => {
  it('changes a copy: the saved default stays', () => {
    mkdirSync(OUT(), { recursive: true })
    const before = saved(), next = mounts.withFolders(mounts.load(), { output: `${OUT()}/` })
    expect(next.output_folder).toBe(OUT())
    expect(mounts.outputDest(next)).toMatchObject({ dir: OUT(), custom: true, problem: '' })
    expect(saved()).toBe(before)
    expect(mounts.outputDest().dir).toBe(OLD())
  })
  it('empty text changes nothing; a bad one and a wrong type are refused', () => {
    expect(mounts.normalizeFolderOverride({ output: '  ' })).toBeUndefined()
    expect(() => mounts.withFolders(mounts.load(), { output: join(mirrorDir(), 'o') })).toThrow(/mirror/)
    expect(() => mounts.withFolders(mounts.load(), { output: 'relative' })).toThrow(/full folder path/)
    expect(() => mounts.normalizeFolderOverride({ output: 3 })).toThrow(/folder path/)
  })
  it('a pod without one of its own uses the Default Configuration\'s; one pod\'s does not reach the next', () => {
    const other = join(dir, 'drive', 'pod-a'); mkdirSync(other, { recursive: true })
    podconfigs.set('pod-a', mounts.withFolders(mounts.load(), { output: other }))
    podconfigs.set('pod-b', mounts.load())
    choose(OUT())
    expect(mounts.outputDest(podconfigs.get('pod-a')!).dir).toBe(other)
    expect(mounts.outputDest(podconfigs.get('pod-b')!).dir).toBe(OUT())
    expect(mounts.outputDest().dir).toBe(OUT())
    expect(syncrun.planFor({ pod_id: 'pod-a', direction: 'pull' }).find((s) => s.key === 'output')!.local).toBe(`${other}/`)
    expect(syncrun.planFor({ pod_id: 'pod-b', direction: 'pull' }).find((s) => s.key === 'output')!.local).toBe(`${OUT()}/`)
    expect(outputseen.list()).toContain(other)
  })
  it('travels with the Folders in an export, and comes back', () => {
    choose(OUT())
    const text = JSON.stringify(configio.exportConfig())
    expect(text).toContain('Renders é 4K')
    expect(configio.SECTIONS.folders.fields).toContain('output_folder')
  })
})

describe('a pull of the volume (hand sync, Auto sync, render pulls)', () => {
  it('output goes to the folder, the other pulled folders stay in ComfyUI-Shared, nothing on the pod changes', () => {
    choose(OUT())
    mounts.put({ ...mounts.load(), pull_shared: ['output', 'workflows'] })
    const steps = sync.pullPlan(mounts.load(), [])
    expect(steps.map((s) => [s.key, s.local, s.remote])).toEqual([
      ['output', `${OUT()}/`, '/workspace/comfy-shared/output/'],
      ['shared/workflows', `${join(SHARED(), 'workflows')}/`, '/workspace/comfy-shared/workflows/'],
    ])
    expect(mounts.podEnv(mounts.load())).toMatchObject({ COMFY_SHARED: '/workspace/comfy-shared' })
    expect(JSON.stringify(mounts.podOverrides(mounts.load()))).not.toContain('Renders')
  })
  it('comes down with no ComfyUI-Shared mapped at all', () => {
    choose(OUT())
    const cfg = mounts.load(); cfg.folders['comfy-shared'] = ''
    expect(sync.pullPlan(cfg, []).map((s) => s.local)).toEqual([`${OUT()}/`])
  })
  it('a folder that is not there stops the pull with the reason, and a files pull with it', () => {
    choose(join(dir, 'gone'), false)
    const said: string[] = []
    expect(sync.pullPlan(mounts.load(), [], new Set(), (m) => said.push(m)).filter((s) => s.key === 'output')).toEqual([])
    expect(said.join()).toMatch(/is not there/)
    expect(() => syncrun.planFor({ pod_id: 'p', direction: 'pull' })).toThrow(/Not pulled: the Output Folder .* is not there/)
    expect(() => syncrun.planFor({ pod_id: 'p', direction: 'pull', paths: ['output/a/b.dpx'] })).toThrow(/is not there/)
    expect(() => syncrun.planFor({ pod_id: 'p', direction: 'push' })).not.toThrow()
    expect(existsSync(join(dir, 'gone'))).toBe(false)
  })
  it('the files of a render pull land in the run\'s own folder', () => {
    const own = join(dir, 'drive', 'run'); mkdirSync(own, { recursive: true })
    const steps = syncrun.planFor({ pod_id: 'p', direction: 'pull', paths: ['output/deliver/a/v001/a.mp4'], folders: { output: own } })
    expect(steps.map((s) => s.local)).toEqual([`${own}/`])
    expect(syncrun.stepPaths({ pod_id: 'p', direction: 'pull', paths: ['output/deliver/a/v001/a.mp4'] }, steps[0])).toEqual(['deliver/a/v001/a.mp4'])
  })
})

describe('Auto sync', () => {
  const POD = 'podx'
  let remote: { path: string; bytes: number; modified: string }[] = [], runs: syncrun.SyncRequest[] = []
  const cycle = async () => {
    remote = [{ path: 'output/round/a.exr', bytes: 3, modified: '2026-01-01T00:00:00Z' }, { path: 'output/round/b.exr', bytes: 5, modified: '2026-01-01T00:00:00Z' }]
    runs = []
    autosync.setDeps({
      volumeOf: async () => VOL, tail: async () => '', reconcile: async () => undefined, parallel: () => 2, podName: () => 'Pod',
      feed: async () => ({ volume_id: VOL, cursor: 'k1', events: [{ writer: 'test', op: 'batch', prefix: 'output/round/' } as never], more: false }),
      files: async () => remote,
      run: (async (req: syncrun.SyncRequest) => { runs.push(req); const to = syncrun.planFor(req)[0].local; for (const p of req.paths!) write(join(to, p.slice('output/'.length)), 'x'.repeat(req.path_sizes![p])); return { steps: 1, failed: 0 } }) as never,
    })
    autosyncstore.set(POD, { enabled: true, pull: true, approved_by: 'Lucas' }); await autosync.syncNow(POD); await autosync.settle()
  }
  const item = () => autosync.status().items.find((i) => i.pod_id === POD)!
  it('pulls into the folder, keeps what is already there, and leaves the old place alone', async () => {
    choose(OUT())
    write(join(OUT(), 'round', 'a.exr'), 'mine!!!')   // another size, never synced: a conflict, not overwritten
    write(join(OLD(), 'round', 'b.exr'), 'old')
    await cycle()
    expect(runs.flatMap((r) => r.paths)).toEqual(['output/round/b.exr'])
    expect(read(join(OUT(), 'round', 'b.exr'))).toBe('xxxxx')
    expect(read(join(OUT(), 'round', 'a.exr'))).toBe('mine!!!')
    expect(read(join(OLD(), 'round', 'b.exr'))).toBe('old')
    expect(item().conflicts.map((c) => c.path)).toEqual(['output/round/a.exr'])
    expect(item().state).toBe('done')
  })
  it('says why and pulls nothing when the folder is not there', async () => {
    choose(join(dir, 'gone'), false)
    await cycle()
    expect(runs).toEqual([])
    expect(item().state).toBe('error')
    expect(item().error).toMatch(/Auto sync cannot pull: the Output Folder .* is not there/)
    expect(existsSync(join(dir, 'gone'))).toBe(false)
  })
})

describe('Download To This PC and the sync rules', () => {
  it('from a storage: into the folder, same layout', async () => {
    await wasabi(); choose(OUT())
    bucket = [{ key: 'lt/round é/shot 1/a.exr', bytes: 4 }]
    const p = await planOf({ source: { type: 'storage', storage_id: 'wasabi' } })
    expect(p.dest).toMatchObject({ dir: OUT(), note: 'The Output Folder' })
    await run(p.plan_id)
    expect(read(join(OUT(), 'round é', 'shot 1', 'a.exr'))).toBe('xxxx')
    expect(existsSync(OLD())).toBe(false)
  })
  it('from a volume: what is under output/ goes to the folder, the rest to its mapped folder', async () => {
    choose(OUT())
    vol = [{ key: 'comfy-shared/output/r/a.exr', bytes: 2 }, { key: 'comfy-shared/workflows/g.json', bytes: 3 }, { key: 'project/10_CORROSION/note.txt', bytes: 4 }]
    const p = await planOf({ source: { type: 'volume', volume_id: VOL } })
    expect(p.dest.dirs).toContainEqual({ name: 'comfy-shared/output', dir: OUT() })
    await run(p.plan_id)
    expect(read(join(OUT(), 'r', 'a.exr'))).toBe('xx')
    expect(read(join(SHARED(), 'workflows', 'g.json'))).toBe('xxx')
    expect(read(join(local('project'), '10_CORROSION', 'note.txt'))).toBe('xxxx')
    expect(existsSync(join(OLD(), 'r'))).toBe(false)
  })
  it('one folder inside output/ goes whole into the folder; a dest_dir still wins', async () => {
    choose(OUT())
    vol = [{ key: 'comfy-shared/output/deliver/s/v001/a.mov', bytes: 2 }]
    const p = await planOf({ source: { type: 'volume', volume_id: VOL }, prefix: 'comfy-shared/output/deliver/s/' })
    expect(p.dest.dir).toBe(OUT())
    await run(p.plan_id)
    expect(existsSync(join(OUT(), 'deliver', 's', 'v001', 'a.mov'))).toBe(true)
    const named = await planOf({ source: { type: 'volume', volume_id: VOL }, prefix: 'comfy-shared/output/deliver/s/', dest_dir: join(dir, 'named') })
    expect(named.dest.dir).toBe(join(dir, 'named'))
  })
  it('a folder that is not there is the reason, and nothing is made', async () => {
    choose(join(dir, 'gone'), false)
    vol = [{ key: 'comfy-shared/output/r/a.exr', bytes: 2 }]
    const p = await planOf({ source: { type: 'volume', volume_id: VOL }, prefix: 'comfy-shared/output/r/' })
    expect(p.can_start).toBe(false)
    expect(p.reason).toMatch(/is not there/)
    expect(existsSync(join(dir, 'gone'))).toBe(false)
  })
  it('a rule from the volume: output to the folder, the run\'s own over the saved one', async () => {
    choose(OUT()); syncrules.set(VOL, 'generated', [{ type: 'local' }])
    vol = [{ key: 'comfy-shared/output/r/a.exr', bytes: 2 }, { key: 'comfy-shared/output/s/b.exr', bytes: 3 }]
    await localcopy.onEvent('generated', VOL, ['comfy-shared/output/r'])
    await until(() => existsSync(join(OUT(), 'r', 'a.exr')))
    const own = join(dir, 'drive', 'run'); mkdirSync(own, { recursive: true })
    await localcopy.onEvent('generated', VOL, ['comfy-shared/output/s'], { output: own })
    await until(() => existsSync(join(own, 's', 'b.exr')))
    expect(existsSync(join(OUT(), 's'))).toBe(false)
    expect(existsSync(OLD())).toBe(false)
  })
  it('a rule with the folder missing is noted, not copied elsewhere', async () => {
    choose(join(dir, 'gone'), false); syncrules.set(VOL, 'generated', [{ type: 'local' }])
    vol = [{ key: 'comfy-shared/output/r/a.exr', bytes: 2 }]
    await localcopy.onEvent('generated', VOL, ['comfy-shared/output/r'])
    expect(notes()).toMatch(/not copied: the Output Folder .* is not there/)
    expect(existsSync(OLD())).toBe(false)
    expect(existsSync(join(dir, 'gone'))).toBe(false)
  })
  it('a rule from a storage: into the folder, or the run\'s own', async () => {
    await wasabi(); choose(OUT()); syncrules.set('wasabi', 'generated', [{ type: 'local' }])
    bucket = [{ key: 'lt/r/a.exr', bytes: 2 }, { key: 'lt/s/b.exr', bytes: 3 }]
    await localcopy.fromStorage('generated', 'wasabi', ['r/a.exr'])
    await until(() => existsSync(join(OUT(), 'r', 'a.exr')))
    const own = join(dir, 'drive', 'run'); mkdirSync(own, { recursive: true })
    await localcopy.fromStorage('generated', 'wasabi', ['s/b.exr'], null, { output: own })
    await until(() => existsSync(join(own, 's', 'b.exr')))
  })
  it('Sync To This PC off still holds', async () => {
    choose(OUT()); syncrules.set(VOL, 'generated', [{ type: 'local' }])
    autosyncstore.keepOffPc({ task_id: 't', volume_id: VOL, shot: 'a-001', since: Date.now(), folders: ['output/r/x'] }, Date.now())
    vol = [{ key: 'comfy-shared/output/r/x/a.exr', bytes: 2 }]
    await localcopy.onEvent('generated', VOL, ['comfy-shared/output/r/x'])
    expect(existsSync(join(OUT(), 'r'))).toBe(false)
  })
})

describe('what reads local outputs finds both places', () => {
  beforeEach(() => {
    write(join(OLD(), 'r', 'old.exr'), 'old'); write(join(OLD(), 'r', 'both.exr'), 'older'); write(join(OLD(), 'only-old', 'o.txt'))
    choose(OUT())
    write(join(OUT(), 'r', 'new.exr'), 'new'); write(join(OUT(), 'r', 'both.exr'), 'newer!'); write(join(OUT(), 'only-new', 'n.txt'))
  })
  it('the Outputs window, This PC: one tree, the current folder first', async () => {
    const top = await localoutputs.browse('')
    expect(top.folders).toEqual(['only-new', 'only-old', 'r'])
    const r = await localoutputs.browse('r')
    expect(r.files.map((f) => [f.name, f.bytes])).toEqual([['both.exr', 6], ['new.exr', 3], ['old.exr', 3]])
    expect((await localoutputs.browse('', true)).files.map((f) => f.name).sort()).toEqual(['only-new/n.txt', 'only-old/o.txt', 'r/both.exr', 'r/new.exr', 'r/old.exr'])
    const url = async (p: string) => { const f = await localoutputs.resolveFile(`/${p}`); return f.ok ? read(f.path) : f.status }
    expect(await url('r/both.exr')).toBe('newer!')
    expect(await url('r/old.exr')).toBe('old')
    expect(await url('r/none.exr')).toBe(404)
    await expect(localoutputs.browse('nope')).rejects.toThrow(/Not a folder/)
  })
  it('publishing from this PC: the listing and the plan take a folder that is split across the two', async () => {
    expect((await publish.local({ dir: 'r' })).entries.map((e) => [e.name, e.bytes])).toEqual([['both.exr', 6], ['new.exr', 3], ['old.exr', 3]])
    const p = await publish.plan({ items: ['r', 'only-old/o.txt'], targets: ['s3'] })
    expect(p.items.map((i) => [i.path, i.bytes, i.skip])).toEqual([['r/both.exr', 6, null], ['r/new.exr', 3, null], ['r/old.exr', 3, null], ['only-old/o.txt', 1, null]])
  })
  it('after the folder changes again the one used before is still read; cleared, both are', async () => {
    const second = join(dir, 'drive', 'second'); choose(second)
    expect(outputroots.roots()).toEqual([second, OLD(), OUT()])
    expect((await localoutputs.browse('r')).files.map((f) => f.name)).toContain('new.exr')
    mounts.put({ ...mounts.load(), output_folder: '' })
    expect(outputroots.roots()).toEqual([OLD(), OUT(), second])
    expect((await localoutputs.browse('r')).files.map((f) => f.name)).toContain('new.exr')
    expect(read(join(OUT(), 'r', 'new.exr'))).toBe('new')
  })
  it('a drive that is unplugged leaves the rest readable', async () => {
    rmSync(OUT(), { recursive: true })
    expect((await localoutputs.browse('r')).files.map((f) => f.name)).toEqual(['both.exr', 'old.exr'])
  })
  it('the mirror is never one of the places', () => {
    outputseen.remember(mirrorDir())
    expect(outputroots.roots()).not.toContain(mirrorDir())
  })
  it('review versions are found for approval in either place', async () => {
    const review = (root: string, shot: string) => { const d = join(root, 'deliver', shot, 'v001'); write(join(d, 'a.mp4')); write(join(d, 'a.mp4.meta.json'), '{"kind":"review"}'); write(join(d, 'DELIVERY.md')) }
    review(OLD(), 'archival-001'); review(OUT(), 'archival-002')
    const rows = (await autopublish.reviews()).reviews
    expect(rows.map((r) => [r.shot, r.complete, r.on_pc])).toEqual([['archival-001', true, true], ['archival-002', true, true]])
  })
  it('rendered proxies and reviews play from either place, and Clear removes the app\'s cache in both', async () => {
    write(join(OLD(), '.proxies', 'r', 'clip.mp4'), 'oldproxy'); write(join(OUT(), 'deliver', 's', 'v001', 'c.mp4'), 'review')
    expect(renders.localProxyRoot()).toBe(join(OUT(), '.proxies'))
    const a = await renders.resolveLocalVideo('p', '/r/clip.mp4'), b = await renders.resolveLocalVideo('d', '/s/v001/c.mp4'), c = await renders.resolveLocalVideo('p', '/r/none.mp4'), d = await renders.resolveLocalVideo('p', '/../x.mp4')
    expect(a.ok && read(a.path)).toBe('oldproxy'); expect(b.ok && read(b.path)).toBe('review')
    expect(c.ok ? 200 : c.status).toBe(404); expect(d.ok).toBe(false)
    expect((await renders.clearLocal()).removed).toBe(1)
    expect(existsSync(join(OLD(), '.proxies', 'r', 'clip.mp4'))).toBe(false)
    expect(existsSync(join(OUT(), 'deliver', 's', 'v001', 'c.mp4'))).toBe(true)
    expect(existsSync(join(OLD(), 'r', 'old.exr'))).toBe(true)
  })
})

// The window's own downloads (Save, Explore) name their destination: one inside a folder that is not there is refused, not made again.
describe('a named destination inside an Output Folder that is not there', () => {
  const src = { type: 'storage' as const, storage_id: 'wasabi' }
  const wasabiUp = () => { wasabi(); bucket = [{ key: 'lt/a/f.png', bytes: 3 }] }
  it('is refused at the plan, also deeper inside it, and nothing is made', async () => {
    wasabiUp(); choose(join(dir, 'gone'), false)
    for (const dest_dir of [join(dir, 'gone'), join(dir, 'gone', 'proxy', 'a')]) await expect(sourcesync.plan({ source: src, prefix: 'a/', dest_dir })).rejects.toThrow(/is not there/)
    expect(existsSync(join(dir, 'gone'))).toBe(false)
  })
  it('is refused too when it was an earlier pod\'s or the saved one has changed since', async () => {
    wasabiUp(); choose(OUT()); choose(join(dir, 'second'))
    rmSync(OUT(), { recursive: true })
    await expect(sourcesync.plan({ source: src, prefix: 'a/', dest_dir: join(OUT(), 'a') })).rejects.toThrow(/is not there/)
  })
  it('a drive that goes between the plan and the copy: every file fails and the folder is not made again', async () => {
    wasabiUp(); choose(OUT())
    const p = await planOf({ source: src, prefix: 'a/', dest_dir: join(OUT(), 'a') })
    rmSync(OUT(), { recursive: true })
    const j = await run(p.plan_id)
    expect(j.files_failed).toBe(1)
    expect(j.warnings.join(' ')).toMatch(/is not there/)
    expect(existsSync(OUT())).toBe(false)
  })
  it('one that is there takes the files, and any other destination is as before', async () => {
    wasabiUp(); choose(OUT())
    expect((await run((await planOf({ source: src, prefix: 'a/', dest_dir: join(OUT(), 'a') })).plan_id)).files_done).toBe(1)
    expect((await run((await planOf({ source: src, prefix: 'a/', dest_dir: join(dir, 'elsewhere', 'new') })).plan_id)).files_done).toBe(1)
    expect(existsSync(join(dir, 'elsewhere', 'new', 'f.png'))).toBe(true)
  })
})
