import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as autosyncpush from '../src/autosyncpush.js'
import * as mounts from '../src/mounts.js'
import * as platestree from '../src/platestree.js'
import * as podconfigs from '../src/podconfigs.js'
import * as sync from '../src/sync.js'
import * as syncfolders from '../src/syncfolders.js'
import * as syncrun from '../src/syncrun.js'
import { mirrorDir } from '../src/paths.js'
import { fakeTree, scratch } from './helpers.js'

// The plates on this PC (docs/ADR-095 amendment 2026-12-13, docs/ADR-101 amendment 2026-12-13): TWO sources that never hide each other, the custom Plates folder and `plates` inside ComfyUI-Shared,
// and the `plates` folders of rounds and shots below ComfyUI-Shared/workflows. All of them go to /workspace/plates on the volume, the rounds' and shots' at their own path below it:
//   <ComfyUI-Shared>/workflows/<project>/<round>/plates/            ->  /workspace/plates/<project>/<round>/
//   <ComfyUI-Shared>/workflows/<project>/<round>/<shot>/plates/     ->  /workspace/plates/<project>/<round>/<shot>/
// Fakes only: no pod, no volume, no RunPod.
let dir = ''
beforeEach(() => { dir = scratch(); process.env.COMFY_APP_WORKFLOWS_DIR = join(dir, 'no-repo-workflows') })
afterEach(() => { delete process.env.COMFY_APP_WORKFLOWS_DIR })

const touch = (p: string) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, 'x') }
/** ComfyUI-Shared with its usual folders; `withDir`: its own plates folder; `rounds`: plates folders in a round, a shot and an older flat round. */
const sharedWithPlates = (withDir = true, rounds = false) => {
  const root = join(dir, 'ComfyUI-Shared')
  for (const d of ['input', 'models', 'output', 'workflows']) { mkdirSync(join(root, d), { recursive: true }); writeFileSync(join(root, d, 'a.txt'), d) }
  if (withDir) touch(join(root, 'plates', 'nf-41', '0001.dpx'))
  if (rounds) {
    touch(join(root, 'workflows', 'canalv2', 'v050a', 'plates', 'round-0001.dpx'))               // under a round
    touch(join(root, 'workflows', 'canalv2', 'v050a', 'nf-41', 'plates', '0001.dpx'))            // under a shot
    touch(join(root, 'workflows', 'canalv2', 'v050a', 'nf-41', '04_GRAPH', 'graph.json'))        // a graph beside it: carried by the ComfyUI-Shared copy as before
    touch(join(root, 'workflows', 'v001', 'nf-02', 'plates', '0001.dpx'))                        // an older round that sits flat: its own keys
  }
  return root
}
const save = (shared: string, plates = '') => { const cfg = mounts.defaults(); cfg.folders['comfy-shared'] = shared; cfg.folders.plates = plates; mounts.save(cfg); return cfg }
const ROUNDS = ['canalv2/v050a', 'canalv2/v050a/nf-41', 'v001/nf-02']
const RIDE = mounts.SHARED_PLATES_KEY

describe('platesSources, two sources and never one hiding the other', () => {
  it('the custom Plates folder and ComfyUI-Shared/plates are both there when both can be', () => {
    expect(mounts.platesSources({ folders: { plates: '/drive2/plates', 'comfy-shared': '/Users/me/ComfyUI-Shared', project: '' } })).toEqual({ custom: '/drive2/plates', shared: '/Users/me/ComfyUI-Shared/plates' })
    expect(mounts.platesSources({ folders: { plates: '', 'comfy-shared': '/Users/me/ComfyUI-Shared', project: '' } })).toEqual({ custom: '', shared: '/Users/me/ComfyUI-Shared/plates' })
    expect(mounts.platesSources({ folders: { plates: '/only/plates', 'comfy-shared': '', project: '' } })).toEqual({ custom: '/only/plates', shared: '' })   // no ComfyUI-Shared needed for a custom one
    expect(mounts.platesSources({ folders: { plates: '', 'comfy-shared': '', project: '/p' } })).toEqual({ custom: '', shared: '' })
    expect(mounts.platesSources({ folders: { plates: '/Users/me/ComfyUI-Shared/plates', 'comfy-shared': '/Users/me/ComfyUI-Shared/', project: '' } })).toEqual({ custom: '/Users/me/ComfyUI-Shared/plates', shared: '' })   // one folder is one source
  })
  it('a trailing slash or spaces on ComfyUI-Shared do not leak into the path, and the disk is never read', () => {
    expect(mounts.platesSources({ folders: { plates: '  ', 'comfy-shared': ' /nowhere/at/all/ ' } })).toEqual({ custom: '', shared: '/nowhere/at/all/plates' })
  })
  it('the plates row is the custom Plates folder only: unmapped it has no folder, however ComfyUI-Shared is mapped; the pod side is unchanged', () => {
    const shared = sharedWithPlates(true), cfg = save(shared)
    let row = mounts.folderRows(cfg).find((r) => r.key === 'plates')!
    expect(row).toMatchObject({ local: '', mapped: '', local_from: '', exists: false, container: '/workspace/plates', container_editable: true })
    cfg.folders.plates = join(dir, 'drive2', 'plates')
    row = mounts.folderRows(cfg).find((r) => r.key === 'plates')!
    expect(row).toMatchObject({ local: join(dir, 'drive2', 'plates'), mapped: join(dir, 'drive2', 'plates'), local_from: 'mapped', exists: false, container: '/workspace/plates' })
    mkdirSync(join(dir, 'drive2', 'plates'), { recursive: true }); expect(mounts.folderRows(cfg).find((r) => r.key === 'plates')!.exists).toBe(true)
    expect(mounts.folderRows(cfg).find((r) => r.key === 'comfy-shared')).toMatchObject({ local_from: 'mapped', mapped: shared })
    expect(mounts.payload(cfg).folders.find((r) => r.key === 'plates')!.local).toBe(join(dir, 'drive2', 'plates'))   // what the renderer reads
  })
  it('a mapped Plates folder in Binc\'s mirror is flagged; ComfyUI-Shared/plates is its own place and is not the row', () => {
    const cfg = save(join(mirrorDir(), 'ComfyUI-Shared'), join(mirrorDir(), 'plates'))
    expect(mounts.folderRows(cfg).find((r) => r.key === 'plates')).toMatchObject({ mirror: true })
    expect(mounts.folderRows(cfg).find((r) => r.key === 'comfy-shared')!.mirror).toBe(true)
  })
  it('PLATES_ROOT on this PC: the mapped folder always, else ComfyUI-Shared/plates only when it is there; a required plates folder is not missing when ComfyUI-Shared is mapped', () => {
    const shared = sharedWithPlates(false), cfg = save(shared)
    expect(mounts.localEnv(cfg).PLATES_ROOT).toBeUndefined()
    mkdirSync(join(shared, 'plates')); expect(mounts.localEnv(cfg).PLATES_ROOT).toBe(join(shared, 'plates'))
    cfg.folders.plates = join(dir, 'not-there-yet'); expect(mounts.localEnv(cfg).PLATES_ROOT).toBe(join(dir, 'not-there-yet'))
    cfg.folders.plates = ''; cfg.required.plates = true; expect(mounts.missingRequired(cfg)).toEqual([])
    cfg.folders['comfy-shared'] = ''; expect(mounts.missingRequired(cfg)).toEqual(['plates'])
  })
  it('an Output Folder cannot be inside either plates folder', () => {
    const shared = sharedWithPlates(), cfg = save(shared, join(dir, 'drive2', 'plates'))
    expect(mounts.outputFolderProblem(join(shared, 'plates', 'renders'), cfg)).toMatch(/plates folder/)
    expect(mounts.outputFolderProblem(join(dir, 'drive2', 'plates', 'renders'), cfg)).toMatch(/plates folder/)
    expect(mounts.outputFolderProblem(join(dir, 'elsewhere'), cfg)).toBe('')
  })
  it('the Local PC card\'s switch for a folder is one answer: the entry, else the default (the project and ComfyUI-Shared on, plates and custom folders off)', () => {
    expect(['project', 'comfy-shared', 'plates', 'custom-nodes'].map((k) => mounts.folderSwitch({ sync_folders: {} }, k))).toEqual([true, true, false, false])
    expect(mounts.folderSwitch({ sync_folders: { plates: true, project: false } }, 'plates')).toBe(true)
    expect(mounts.folderSwitch({ sync_folders: { plates: true, project: false } }, 'project')).toBe(false)
  })
})

describe('plates in rounds and shots (platestree)', () => {
  it('finds a round\'s and a shot\'s plates folder, by the folder\'s own path below workflows/, sorted; nothing deeper, nothing hidden, no file called plates', () => {
    const shared = sharedWithPlates(true, true)
    touch(join(shared, 'workflows', 'canalv2', 'v050a', 'nf-41', '04_GRAPH', 'deep', 'plates', 'x.dpx'))   // four folders down: not a round's or a shot's
    touch(join(shared, 'workflows', '.hidden', 'v1', 'plates', 'x.dpx'))
    touch(join(shared, 'workflows', 'v002', 'plates'))   // a FILE called plates
    expect(platestree.inRounds(shared).map((r) => r.rel)).toEqual(ROUNDS)
    expect(platestree.inRounds(shared)[1].local).toBe(join(shared, 'workflows', 'canalv2', 'v050a', 'nf-41', 'plates'))
    expect(platestree.inRounds(join(dir, 'no', 'shared'))).toEqual([])
    expect(platestree.inRounds('')).toEqual([])
  })
  it('INSIDE says whether a path relative to ComfyUI-Shared is in one: the same rule as the scan', () => {
    for (const p of ['workflows/v050a/plates/a.dpx', 'workflows/canalv2/v050a/plates', 'workflows/canalv2/v050a/nf-41/plates/0001.dpx']) expect(platestree.INSIDE.test(p), p).toBe(true)
    for (const p of ['workflows/plates/a.dpx', 'plates/nf-41/0001.dpx', 'workflows/canalv2/v050a/nf-41/04_GRAPH/deep/plates/x', 'workflows/canalv2/v050a/nf-41/platesx/a', 'input/canalv2/plates/nf-41/a.dpx']) expect(platestree.INSIDE.test(p), p).toBe(false)
  })
})

describe('push planning', () => {
  it('the custom Plates folder keeps its rule: a step only with the tick, and only with the named yes (agents)', () => {
    const shared = sharedWithPlates(false), other = join(dir, 'drive2', 'plates'); mkdirSync(other, { recursive: true }); save(shared, other)
    expect(syncrun.planFor({ pod_id: 'p1', direction: 'push' }).map((s) => s.key)).not.toContain('plates')   // off unless asked
    expect(() => syncrun.planFor({ pod_id: 'p1', direction: 'push', plates: true })).toThrow(/named yes/)
    expect(() => syncrun.planFor({ pod_id: 'p1', direction: 'push', plates: true, approved_by: '   ' })).toThrow(/named yes/)
    expect(() => syncrun.planFor({ pod_id: 'p1', direction: 'push', shared: ['input', 'plates'] })).toThrow(/named yes/)   // the Up list is the same choice
    const steps = syncrun.planFor({ pod_id: 'p1', direction: 'push', plates: true, approved_by: 'Lucas' })
    expect(steps.find((s) => s.key === 'plates')).toEqual({ key: 'plates', local: other + '/', remote: '/workspace/plates/' })
    const own = mounts.load(); own.sync_shared = ['input', 'plates']; podconfigs.set('p1', own)   // saved on the pod: the same rule
    expect(() => syncrun.planFor({ pod_id: 'p1', direction: 'push' })).toThrow(/named yes/)
    expect(syncrun.planFor({ pod_id: 'p1', direction: 'push', approved_by: 'Lucas' }).map((s) => s.key)).toContain('plates')
  })
  it('a mapped Plates folder does not hide ComfyUI-Shared/plates: both go to /workspace/plates, each as a step of its own', () => {
    const shared = sharedWithPlates(); const other = join(dir, 'drive2', 'plates'); mkdirSync(other, { recursive: true }); save(shared, other)
    const steps = syncrun.planFor({ pod_id: 'p1', direction: 'push', plates: true, approved_by: 'Lucas' })
    expect(steps.find((s) => s.key === 'plates')).toEqual({ key: 'plates', local: other + '/', remote: '/workspace/plates/' })
    expect(steps.find((s) => s.key === RIDE)).toEqual({ key: RIDE, local: join(shared, 'plates') + '/', remote: '/workspace/plates/' })
    expect(steps.find((s) => s.key === 'comfy-shared')!.exclude).toEqual(['/plates/'])   // ComfyUI-Shared's own copy never carries it as comfy-shared/plates
  })
  it('the plates inside ComfyUI-Shared go with its sync when the push has a name, without the plates tick: its plates folder, and each round\'s and shot\'s at its own path below /workspace/plates', () => {
    const shared = sharedWithPlates(true, true); save(shared)
    const steps = syncrun.planFor({ pod_id: 'p1', direction: 'push', approved_by: 'Lucas' })
    expect(steps.map((s) => s.key)).toEqual(['comfy-shared', 'workflows', RIDE, ...ROUNDS.map((r) => `${RIDE}/${r}`)])   // no project mapped
    expect(steps.find((s) => s.key === RIDE)).toEqual({ key: RIDE, local: join(shared, 'plates') + '/', remote: '/workspace/plates/' })
    expect(steps.find((s) => s.key === `${RIDE}/canalv2/v050a`)).toEqual({ key: `${RIDE}/canalv2/v050a`, local: join(shared, 'workflows', 'canalv2', 'v050a', 'plates') + '/', remote: '/workspace/plates/canalv2/v050a/' })
    expect(steps.find((s) => s.key === `${RIDE}/canalv2/v050a/nf-41`)).toEqual({ key: `${RIDE}/canalv2/v050a/nf-41`, local: join(shared, 'workflows', 'canalv2', 'v050a', 'nf-41', 'plates') + '/', remote: '/workspace/plates/canalv2/v050a/nf-41/' })
    expect(steps.find((s) => s.key === `${RIDE}/v001/nf-02`)!.remote).toBe('/workspace/plates/v001/nf-02/')   // flat keys stay flat
    expect(steps.some((s) => s.key === 'plates')).toBe(false)   // no custom folder, no tick: no step of that name
    // and the ComfyUI-Shared copy leaves every one of them out of its own: nothing lands under comfy-shared/
    expect(steps.find((s) => s.key === 'comfy-shared')!.exclude).toEqual(['/plates/', '/workflows/canalv2/v050a/plates/', '/workflows/canalv2/v050a/nf-41/plates/', '/workflows/v001/nf-02/plates/'])
  })
  it('without a name the plates inside ComfyUI-Shared stay out, with a word that says why; the ComfyUI-Shared copy still leaves them out of its own', () => {
    const shared = sharedWithPlates(true, true); save(shared)
    const warned: string[] = [], steps = syncrun.planFor({ pod_id: 'p1', direction: 'push' }, (m) => warned.push(m))
    expect(steps.map((s) => s.key)).toEqual(['comfy-shared', 'workflows'])
    expect(warned.find((w) => w.startsWith(`skip ${RIDE}:`))).toMatch(/plates, 3 in rounds and shots\).*named yes: give approved_by/)
    expect(steps.find((s) => s.key === 'comfy-shared')!.exclude).toHaveLength(4)
    const quiet: string[] = []; mkdirSync(join(dir, 'empty', 'workflows'), { recursive: true }); save(join(dir, 'empty')); syncrun.planFor({ pod_id: 'p1', direction: 'push' }, (m) => quiet.push(m)); expect(quiet.filter((w) => w.includes(RIDE))).toEqual([])   // nothing there, nothing said
  })
  it('the Local PC card\'s switch for them (sync_folders[comfy-shared/plates]) turns them all off; the explicit key narrows to them', () => {
    const shared = sharedWithPlates(true, true), cfg = save(shared)
    cfg.sync_folders = { [RIDE]: false }; mounts.save(cfg)
    const warned: string[] = [], off = syncrun.planFor({ pod_id: 'p1', direction: 'push', approved_by: 'Lucas' }, (m) => warned.push(m))
    expect(off.map((s) => s.key)).toEqual(['comfy-shared', 'workflows']); expect(warned.filter((w) => w.includes(RIDE))).toEqual([])
    cfg.sync_folders = {}; mounts.save(cfg)
    expect(syncrun.planFor({ pod_id: 'p1', direction: 'push', only: ['project'], approved_by: 'Lucas' }).map((s) => s.key)).toEqual([])   // only the project: no plates
    expect(syncrun.planFor({ pod_id: 'p1', direction: 'push', only: [RIDE], approved_by: 'Lucas' }).map((s) => s.key)).toEqual([RIDE, ...ROUNDS.map((r) => `${RIDE}/${r}`)])
    expect(syncrun.planFor({ pod_id: 'p1', direction: 'push', only: ['comfy-shared'], approved_by: 'Lucas' }).map((s) => s.key)).toContain(RIDE)   // the sync of ComfyUI-Shared carries them
  })
  it('the graphs step (the mapped ComfyUI-Shared/workflows) leaves the rounds\' plates out of its copy too; ComfyUI-Shared itself then leaves workflows/ to it', () => {
    const shared = sharedWithPlates(false, true); save(shared)
    const steps = syncrun.planFor({ pod_id: 'p1', direction: 'push', approved_by: 'Lucas' })
    const graphs = steps.find((s) => s.key === 'workflows')!
    expect(graphs).toMatchObject({ source: 'shared', local: join(shared, 'workflows') + '/', exclude: ['/canalv2/v050a/plates/', '/canalv2/v050a/nf-41/plates/', '/v001/nf-02/plates/'] })
    expect(syncrun.excludesFor({ pod_id: 'p1', direction: 'push' }, steps.find((s) => s.key === 'comfy-shared')!, true)).toContain('/workflows/')
  })
  it('a sub-stream of the copy takes the anchored patterns below its folder, rooted at it; a top-level pattern drops the stream', () => {
    const ex = ['/plates/', '/workflows/canalv2/v050a/plates/', '/workflows/', '/workflows/v1/nf-1/plates', 'build/', '/other/x/']
    expect(syncrun.streamExcludes(ex, 'workflows')).toEqual(['/canalv2/v050a/plates/', '/v1/nf-1/plates', 'build/'])
    expect(syncrun.streamExcludes(ex, 'input')).toEqual(['build/'])
    const shared = sharedWithPlates(true, true); save(shared)
    const step = syncrun.planFor({ pod_id: 'p1', direction: 'push', approved_by: 'Lucas' }).find((s) => s.key === 'comfy-shared')!
    expect(syncrun.streamsOf(step.local, step.remote, syncrun.excludesFor({ pod_id: 'p1', direction: 'push' }, step)).map((x) => x.name)).toEqual(['.', 'input', 'models', 'output', 'workflows'])   // no stream for plates/
    expect(shared).toBeTruthy()
  })
  it('the S3 globs for them reach the keys below the folder', () => {
    expect(sync.s3Glob('/workflows/canalv2/v050a/plates/')).toEqual(['workflows/canalv2/v050a/plates/*'])
    expect(sync.s3ExcludesFor(['/plates/'])).toEqual(['--exclude', 'plates/*'])
  })
  it('no file of a round\'s or a shot\'s plates is carried by its own path: a files sync refuses it, Auto Sync\'s watcher does not name it', () => {
    expect(() => syncrun.validatePaths(['workflows/canalv2/v050a/nf-41/plates/0001.dpx'])).toThrow(/plates folder of a round or shot/)
    expect(syncrun.validatePaths(['workflows/canalv2/v050a/nf-41/04_GRAPH/graph.json'])).toEqual(['workflows/canalv2/v050a/nf-41/04_GRAPH/graph.json'])
    expect(autosyncpush.relevant('workflows/canalv2/v050a/nf-41/plates/0001.dpx', ['workflows'])).toBe(false)
    expect(autosyncpush.relevant('workflows/canalv2/v050a/nf-41/04_GRAPH/graph.json', ['workflows'])).toBe(true)
    expect(() => syncrun.validatePaths(['plates/nf-41/0001.dpx'])).toThrow(/not in a ComfyUI-Shared folder a sync carries/)   // and the plates folder itself, as before
  })
  it('the Sync window\'s list of folders to leave out does not offer plates under ComfyUI-Shared (they are steps of their own)', async () => {
    const shared = sharedWithPlates(true, true); save(shared)
    const { steps } = await syncfolders.folders({ pod_id: 'p1' })
    expect(steps.find((s) => s.key === 'comfy-shared')!.folders.map((f) => f.name)).toEqual(['input', 'models', 'output', 'workflows'])
    const graphs = steps.find((s) => s.key === 'workflows')
    if (graphs) expect(graphs.folders.map((f) => f.name)).not.toContain('plates')
  })
  it('a copy before a run (strict) or with folders of its own does not refuse ComfyUI-Shared/plates inside ComfyUI-Shared; a Plates folder mapped inside another folder still is refused', () => {
    const shared = sharedWithPlates(true, true); save(shared)
    expect(() => syncrun.planFor({ pod_id: 'p1', direction: 'push', strict: true })).not.toThrow()
    expect(() => syncrun.planFor({ pod_id: 'p1', direction: 'push', folders: { sync: { project: true } } })).not.toThrow()
    const tree = fakeTree(dir), cfg = mounts.defaults(); cfg.folders.project = tree; cfg.folders.plates = join(tree, '10_CORROSION', 'plates'); cfg.folders['comfy-shared'] = shared; mounts.save(cfg)
    expect(() => syncrun.planFor({ pod_id: 'p1', direction: 'push', strict: true })).toThrow(/inside one another/)
  })
  it('with the Plates folder unmapped there is a plain warning for the tick, and no plates step', () => {
    mounts.save(mounts.defaults())
    const warned: string[] = []
    expect(syncrun.planFor({ pod_id: 'p1', direction: 'push', plates: true, approved_by: 'Lucas' }, (m) => warned.push(m)).map((s) => s.key)).not.toContain('plates')
    expect(warned.find((w) => w.startsWith('skip plates:'))).toBe(`skip plates: ${sync.PLATES_UNMAPPED}`)
  })
})

describe('pull planning, the same mapping the other way', () => {
  it('plates in the Down list come into the custom Plates folder when one is mapped, else into ComfyUI-Shared/plates; Binc\'s mirror is never written', () => {
    const shared = sharedWithPlates(false), cfg = save(shared); cfg.pull_shared = ['output', 'plates']; mounts.save(cfg)
    const steps = syncrun.planFor({ pod_id: 'p1', direction: 'pull' })
    expect(steps.find((s) => s.key === RIDE)).toEqual({ key: RIDE, local: join(shared, 'plates') + '/', remote: '/workspace/plates/' })   // no yes asked for a pull
    expect(steps.some((s) => s.key === 'plates')).toBe(false)
    cfg.folders.plates = join(dir, 'drive2', 'plates'); mounts.save(cfg)
    const mapped = syncrun.planFor({ pod_id: 'p1', direction: 'pull' })
    expect(mapped.find((s) => s.key === 'plates')).toEqual({ key: 'plates', local: join(dir, 'drive2', 'plates') + '/', remote: '/workspace/plates/' })
    expect(mapped.some((s) => s.key === RIDE)).toBe(false)   // one pod tree, one landing place
    cfg.folders.plates = ''; cfg.folders['comfy-shared'] = join(mirrorDir(), 'CANALV2', 'ComfyUI-Shared'); mounts.save(cfg)
    const warned: string[] = []
    expect(syncrun.planFor({ pod_id: 'p1', direction: 'pull' }, (m) => warned.push(m)).map((s) => s.key)).toEqual([])   // ComfyUI-Shared (so its plates folder) is inside the mirror: nothing is written there
    expect(warned.some((w) => /mirror/.test(w))).toBe(true)
  })
  it('a round\'s or a shot\'s plates folder that is there gets its own part of /workspace/plates, and the first step leaves that part out so it does not come twice', () => {
    const shared = sharedWithPlates(true, true), cfg = save(shared); cfg.pull_shared = ['plates']; mounts.save(cfg)
    const steps = syncrun.planFor({ pod_id: 'p1', direction: 'pull' })
    expect(steps.map((s) => s.key)).toEqual([RIDE, ...ROUNDS.map((r) => `${RIDE}/${r}`)])
    expect(steps[0]).toEqual({ key: RIDE, local: join(shared, 'plates') + '/', remote: '/workspace/plates/', exclude: ROUNDS.map((r) => `/${r}/`) })
    expect(steps[2]).toEqual({ key: `${RIDE}/canalv2/v050a/nf-41`, local: join(shared, 'workflows', 'canalv2', 'v050a', 'nf-41', 'plates') + '/', remote: '/workspace/plates/canalv2/v050a/nf-41/' })
    expect(syncrun.excludesFor({ pod_id: 'p1', direction: 'pull' }, steps[0])).toEqual(ROUNDS.map((r) => `/${r}/`))   // a pull leaves out only what the plan says
    expect(syncrun.excludesFor({ pod_id: 'p1', direction: 'pull' }, steps[1])).toEqual([])
    expect(sync.rsyncPullCmd('root@h', 22, '/workspace/plates/', join(shared, 'plates') + '/', { exclude: steps[0].exclude }).join(' ')).toContain('--exclude /canalv2/v050a/')
    expect(sync.s3PullCmd({ id: 'vol1', datacenter: 'EU-RO-1' }, '/workspace/plates/', join(shared, 'plates') + '/', { exclude: steps[0].exclude }).join(' ')).toContain('--exclude canalv2/v050a/*')
  })
  it('push and pull map every round and shot alike: the same folder on this PC, the same path on the volume', () => {
    const shared = sharedWithPlates(true, true), cfg = save(shared); cfg.pull_shared = ['plates']; mounts.save(cfg)
    const up = syncrun.planFor({ pod_id: 'p1', direction: 'push', approved_by: 'Lucas' }).filter((s) => s.key.startsWith(`${RIDE}/`))
    const down = syncrun.planFor({ pod_id: 'p1', direction: 'pull' }).filter((s) => s.key.startsWith(`${RIDE}/`))
    expect(up).toHaveLength(3); expect(down).toEqual(up)
  })
  it('with nothing mapped the Down list says so in plain words and plans nothing', () => {
    const cfg = mounts.defaults(); cfg.pull_shared = ['plates']; mounts.save(cfg)
    const warned: string[] = []
    expect(syncrun.planFor({ pod_id: 'p1', direction: 'pull' }, (m) => warned.push(m))).toEqual([])
    expect(warned).toContain(`skip plates: ${sync.PLATES_PULL_UNMAPPED}`)
  })
})

describe('what a run does', () => {
  const pod = { id: 'p1', name: 'p', networkVolumeId: null, runtime: { uptimeInSeconds: 100, ports: [{ ip: '5.6.7.8', isIpPublic: true, privatePort: 22, publicPort: 10022, type: 'tcp' }] } }
  const client = { apiKey: 'test', fetchFn: (async () => ({ status: 200, json: async () => ({ data: { pod } }) })) as unknown as typeof fetch }
  const quiet: syncrun.Exec = async (cmd, onLine) => { if (cmd[0] !== 'ssh') for (const l of ['Number of files transferred: 1', 'Total transferred file size: 1 B']) onLine(l); return 0 }
  const go = async (req: syncrun.SyncRequest, exec: syncrun.Exec = quiet) => {
    const events: syncrun.SyncEvent[] = []
    const result = await syncrun.run(req, (e) => events.push(e), new AbortController().signal, client, exec)
    return { result, events }
  }
  const to = (c: string[]) => c[c.length - 1]

  it('a pull makes ComfyUI-Shared/plates when it is not there yet, and brings the volume\'s /workspace/plates into it', async () => {
    const shared = sharedWithPlates(false), cfg = save(shared); cfg.pull_shared = ['plates']; mounts.save(cfg)
    const cmds: string[][] = []
    const { result, events } = await go({ pod_id: 'p1', direction: 'pull', only: ['plates'] }, async (cmd, onLine) => { if (cmd[0] === 'rsync') cmds.push(cmd); return quiet(cmd, onLine) })
    expect(existsSync(join(shared, 'plates'))).toBe(true)
    expect(result).toMatchObject({ steps: 1, failed: 0, cancelled: false })
    expect(events.some((e) => e.kind === 'line' && /Made the folder/.test(e.text ?? ''))).toBe(true)
    expect(cmds.at(-1)!.slice(-2)).toEqual(['root@5.6.7.8:/workspace/plates/', join(shared, 'plates') + '/'])
  })
  it('a pull never remakes ComfyUI-Shared itself: an unplugged drive is a warning, nothing is made on this disk', async () => {
    const gone = join(dir, 'Volumes', 'unplugged', 'ComfyUI-Shared'), cfg = save(gone); cfg.pull_shared = ['output', 'plates']; mounts.save(cfg)
    await expect(go({ pod_id: 'p1', direction: 'pull', only: ['plates'] })).rejects.toThrow(/is not there on this PC: is its drive connected/)
    expect(existsSync(join(dir, 'Volumes'))).toBe(false)
    expect(existsSync(gone)).toBe(false)
  })
  it('a pull brings a round\'s plates into its own plates folder, leaves it out of the first copy, and makes no folder in a round', async () => {
    const shared = sharedWithPlates(true, true), cfg = save(shared); cfg.pull_shared = ['plates']; mounts.save(cfg)
    mkdirSync(join(shared, 'workflows', 'canalv2', 'v060'), { recursive: true })   // a round with no plates folder: none is made
    const cmds: string[][] = []
    const { result } = await go({ pod_id: 'p1', direction: 'pull', only: ['plates'] }, async (cmd, onLine) => { if (cmd[0] === 'rsync') cmds.push(cmd); return quiet(cmd, onLine) })
    expect(result).toMatchObject({ steps: 4, failed: 0 })
    const first = cmds.find((c) => c.includes('root@5.6.7.8:/workspace/plates/'))!
    expect(first.join(' ')).toContain('--exclude /canalv2/v050a/nf-41/')
    expect(cmds.some((c) => c.includes('root@5.6.7.8:/workspace/plates/canalv2/v050a/nf-41/') && to(c) === join(shared, 'workflows', 'canalv2', 'v050a', 'nf-41', 'plates') + '/')).toBe(true)
    expect(existsSync(join(shared, 'workflows', 'canalv2', 'v060', 'plates'))).toBe(false)
  })
  it('a push without the plates inside ComfyUI-Shared (no name) skips them with a word; with a custom Plates folder that is not there a strict run still fails, as before', async () => {
    const shared = sharedWithPlates(false); save(shared)
    const copies: string[][] = []
    const exec: syncrun.Exec = async (cmd, onLine) => { if (cmd[0] === 'rsync' && !cmd.includes('-n')) copies.push(cmd); return quiet(cmd, onLine) }
    const req = { pod_id: 'p1', direction: 'push' as const, only: ['comfy-shared', 'plates'], plates: true, approved_by: 'Lucas', strict: true }
    const { result, events } = await go(req, exec)   // nothing mapped for plates: said, not failed
    expect(result.failed).toBe(0)
    expect(events.find((e) => e.kind === 'warning' && e.key === 'plates')!.text).toMatch(/Plates folder is not mapped/)
    expect(events.filter((e) => e.kind === 'step').map((e) => e.key)).toEqual(['comfy-shared'])
    expect(copies.every((c) => !to(c).includes('/plates'))).toBe(true)
    save(shared, join(dir, 'unplugged', 'plates'))   // a mapped one that is not there: a strict run fails
    await expect(go(req, exec)).rejects.toThrow(/plates: .*does not exist on this PC/)
    const lax = await go({ ...req, strict: false }, exec)   // and a plain run only says so
    expect(lax.events.some((e) => e.kind === 'warning' && e.key === 'plates')).toBe(true)
  })
  it('a push with a name sends ComfyUI-Shared\'s plates and each round\'s and shot\'s to its path below /workspace/plates, and nothing of them lands under comfy-shared/', async () => {
    const shared = sharedWithPlates(true, true); save(shared)
    const copies: string[][] = []
    const { result, events } = await go({ pod_id: 'p1', direction: 'push', approved_by: 'Lucas' }, async (cmd, onLine) => { if (cmd[0] === 'rsync' && !cmd.includes('-n')) copies.push(cmd); return quiet(cmd, onLine) })
    expect(result).toMatchObject({ failed: 0, steps: 6 })
    expect(events.filter((e) => e.kind === 'step').map((e) => e.key).sort()).toEqual(['comfy-shared', 'comfy-shared/plates', 'comfy-shared/plates/canalv2/v050a', 'comfy-shared/plates/canalv2/v050a/nf-41', 'comfy-shared/plates/v001/nf-02', 'workflows'].sort())
    const at = (remote: string, local: string) => copies.some((c) => to(c) === `root@5.6.7.8:${remote}` && c.includes(local))
    expect(at('/workspace/plates/', join(shared, 'plates') + '/')).toBe(true)
    expect(at('/workspace/plates/canalv2/v050a/', join(shared, 'workflows', 'canalv2', 'v050a', 'plates') + '/')).toBe(true)
    expect(at('/workspace/plates/canalv2/v050a/nf-41/', join(shared, 'workflows', 'canalv2', 'v050a', 'nf-41', 'plates') + '/')).toBe(true)
    expect(at('/workspace/plates/v001/nf-02/', join(shared, 'workflows', 'v001', 'nf-02', 'plates') + '/')).toBe(true)
    const sharedCopies = copies.filter((c) => to(c).startsWith('root@5.6.7.8:/workspace/comfy-shared/'))
    expect(sharedCopies.length).toBeGreaterThan(0)
    expect(sharedCopies.find((c) => c.includes('-d') && to(c) === 'root@5.6.7.8:/workspace/comfy-shared/')!.join(' ')).toContain('--exclude /plates/')   // the root stream leaves plates/ out
    const flat = (c?: string[]) => (c ?? []).join(' ')   // the graphs step (the mapped workflows/): its root stream, and the streams below it, each with the anchored patterns rooted at its own folder
    expect(flat(sharedCopies.find((c) => c.includes('-d') && to(c) === 'root@5.6.7.8:/workspace/comfy-shared/workflows/'))).toContain('--exclude /canalv2/v050a/nf-41/plates/')
    expect(flat(sharedCopies.find((c) => to(c) === 'root@5.6.7.8:/workspace/comfy-shared/workflows/canalv2/'))).toContain('--exclude /v050a/nf-41/plates/')
    expect(flat(sharedCopies.find((c) => to(c) === 'root@5.6.7.8:/workspace/comfy-shared/workflows/v001/'))).toContain('--exclude /nf-02/plates/')
    expect(sharedCopies.some((c) => to(c).includes('/plates'))).toBe(false)   // no stream and no key under comfy-shared/ named plates
  })
  it('an agent still cannot push the custom Plates folder without a name (the run refuses before anything moves), and without a name the plates inside ComfyUI-Shared stay home', async () => {
    const shared = sharedWithPlates(true, true); save(shared, join(dir, 'drive2', 'plates'))
    const copies: string[][] = []
    await expect(go({ pod_id: 'p1', direction: 'push', plates: true }, async (cmd, onLine) => { copies.push(cmd); return quiet(cmd, onLine) })).rejects.toThrow(/named yes/)
    expect(copies).toEqual([])
    const { events } = await go({ pod_id: 'p1', direction: 'push', only: ['comfy-shared'] }, async (cmd, onLine) => { if (cmd[0] === 'rsync' && !cmd.includes('-n')) copies.push(cmd); return quiet(cmd, onLine) })
    expect(events.some((e) => e.kind === 'warning' && e.key === RIDE)).toBe(true)
    expect(copies.every((c) => !to(c).includes('/workspace/plates'))).toBe(true)
  })
})
