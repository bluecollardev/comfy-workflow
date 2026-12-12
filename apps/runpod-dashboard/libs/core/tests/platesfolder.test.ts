import { beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as mounts from '../src/mounts.js'
import * as podconfigs from '../src/podconfigs.js'
import * as sync from '../src/sync.js'
import * as syncfolders from '../src/syncfolders.js'
import * as syncrun from '../src/syncrun.js'
import { mirrorDir } from '../src/paths.js'
import { fakeTree, scratch } from './helpers.js'

// The plates folder on this PC (docs/ADR-095 amendment 2026-12-12): the mapped Plates folder when one is set, else ComfyUI-Shared/plates, else nowhere.
// The volume's side never changes: /workspace/plates. Fakes only: no pod, no volume, no RunPod.
let dir = ''
beforeEach(() => { dir = scratch() })

const sharedWithPlates = (withDir = true) => {
  const root = join(dir, 'ComfyUI-Shared')
  for (const d of ['input', 'models', 'output', 'workflows']) { mkdirSync(join(root, d), { recursive: true }); writeFileSync(join(root, d, 'a.txt'), d) }
  if (withDir) { mkdirSync(join(root, 'plates', 'nf-41'), { recursive: true }); writeFileSync(join(root, 'plates', 'nf-41', '0001.dpx'), 'x') }
  return root
}
const save = (shared: string, plates = '') => { const cfg = mounts.defaults(); cfg.folders['comfy-shared'] = shared; cfg.folders.plates = plates; mounts.save(cfg); return cfg }

describe('platesFolder, the one resolver', () => {
  it('the mapped Plates folder wins; else ComfyUI-Shared/plates; else nowhere', () => {
    expect(mounts.platesFolder({ folders: { plates: '/drive2/plates', 'comfy-shared': '/Users/me/ComfyUI-Shared', project: '' } })).toEqual({ dir: '/drive2/plates', from: 'mapped' })
    expect(mounts.platesFolder({ folders: { plates: '', 'comfy-shared': '/Users/me/ComfyUI-Shared', project: '' } })).toEqual({ dir: '/Users/me/ComfyUI-Shared/plates', from: 'comfy-shared' })
    expect(mounts.platesFolder({ folders: { plates: '', 'comfy-shared': '', project: '/p' } })).toEqual({ dir: '', from: '' })
    expect(mounts.platesFolder({ folders: { plates: '/only/plates', 'comfy-shared': '', project: '' } })).toEqual({ dir: '/only/plates', from: 'mapped' })   // no ComfyUI-Shared needed for a custom one
  })
  it('a trailing slash or spaces on ComfyUI-Shared do not leak into the path, and the disk is never read', () => {
    expect(mounts.platesFolder({ folders: { plates: '  ', 'comfy-shared': ' /nowhere/at/all/ ' } })).toEqual({ dir: '/nowhere/at/all/plates', from: 'comfy-shared' })
  })
  it('the folder rows carry it: local is the resolved folder, mapped what was set, local_from where it came from; the pod side is unchanged', () => {
    const shared = sharedWithPlates(false), cfg = save(shared)
    let row = mounts.folderRows(cfg).find((r) => r.key === 'plates')!
    expect(row).toMatchObject({ local: join(shared, 'plates'), mapped: '', local_from: 'comfy-shared', exists: false, container: '/workspace/plates', container_editable: true })
    mkdirSync(join(shared, 'plates'))
    row = mounts.folderRows(cfg).find((r) => r.key === 'plates')!; expect(row.exists).toBe(true)
    cfg.folders.plates = join(dir, 'drive2', 'plates')
    row = mounts.folderRows(cfg).find((r) => r.key === 'plates')!
    expect(row).toMatchObject({ local: join(dir, 'drive2', 'plates'), mapped: join(dir, 'drive2', 'plates'), local_from: 'mapped', exists: false, container: '/workspace/plates' })
    expect(mounts.folderRows(cfg).find((r) => r.key === 'comfy-shared')).toMatchObject({ local_from: 'mapped', mapped: shared })   // the other rows say where theirs comes from too
    expect(mounts.folderRows(cfg).find((r) => r.key === 'project')).toMatchObject({ local: '', mapped: '', local_from: '' })
    expect(mounts.payload(cfg).folders.find((r) => r.key === 'plates')!.local).toBe(join(dir, 'drive2', 'plates'))   // what the renderer reads
  })
  it('a plates folder that is not there yet is where ComfyUI-Shared is: not there when ComfyUI-Shared is not, inside Binc\'s mirror when ComfyUI-Shared is; a plates folder that is there answers for itself', () => {
    const gone = join(dir, 'unplugged', 'ComfyUI-Shared'), cfg = save(gone)
    expect(mounts.folderRows(cfg).find((r) => r.key === 'plates')).toMatchObject({ local: join(gone, 'plates'), exists: false, mirror: false })
    const inMirror = join(mirrorDir(), 'ComfyUI-Shared'); cfg.folders['comfy-shared'] = inMirror
    expect(mounts.folderRows(cfg).find((r) => r.key === 'plates')).toMatchObject({ local: join(inMirror, 'plates'), exists: false, mirror: true })   // a mapped folder in the mirror is flagged whether or not it is made yet
    expect(mounts.folderRows(cfg).find((r) => r.key === 'comfy-shared')!.mirror).toBe(true)
    cfg.folders['comfy-shared'] = sharedWithPlates(true)
    expect(mounts.folderRows(cfg).find((r) => r.key === 'plates')).toMatchObject({ exists: true, mirror: false })
  })
  it('PLATES_ROOT on this PC names the default folder only when it is there; a mapped one always; a required plates folder is not missing when ComfyUI-Shared is mapped', () => {
    const shared = sharedWithPlates(false), cfg = save(shared)
    expect(mounts.localEnv(cfg).PLATES_ROOT).toBeUndefined()
    mkdirSync(join(shared, 'plates')); expect(mounts.localEnv(cfg).PLATES_ROOT).toBe(join(shared, 'plates'))
    cfg.folders.plates = join(dir, 'not-there-yet'); expect(mounts.localEnv(cfg).PLATES_ROOT).toBe(join(dir, 'not-there-yet'))
    cfg.folders.plates = ''; cfg.required.plates = true; expect(mounts.missingRequired(cfg)).toEqual([])
    cfg.folders['comfy-shared'] = ''; expect(mounts.missingRequired(cfg)).toEqual(['plates'])
  })
  it('an Output Folder cannot be inside ComfyUI-Shared/plates either', () => {
    const shared = sharedWithPlates(), cfg = save(shared)
    expect(mounts.outputFolderProblem(join(shared, 'plates', 'renders'), cfg)).toMatch(/plates folder/)
    expect(mounts.outputFolderProblem(join(dir, 'elsewhere'), cfg)).toBe('')
  })
})

describe('push planning', () => {
  it('plates are sent from ComfyUI-Shared/plates to /workspace/plates when no Plates folder is mapped, only with the named yes (agents)', () => {
    const shared = sharedWithPlates(); save(shared)
    expect(syncrun.planFor({ pod_id: 'p1', direction: 'push' }).map((s) => s.key)).not.toContain('plates')   // off unless asked
    expect(() => syncrun.planFor({ pod_id: 'p1', direction: 'push', plates: true })).toThrow(/named yes/)   // an agent without a name: refused, as before
    expect(() => syncrun.planFor({ pod_id: 'p1', direction: 'push', plates: true, approved_by: '   ' })).toThrow(/named yes/)
    expect(() => syncrun.planFor({ pod_id: 'p1', direction: 'push', shared: ['input', 'plates'] })).toThrow(/named yes/)   // the Up list is the same choice
    const steps = syncrun.planFor({ pod_id: 'p1', direction: 'push', plates: true, approved_by: 'Lucas' })
    expect(steps.find((s) => s.key === 'plates')).toEqual({ key: 'plates', local: join(shared, 'plates') + '/', remote: '/workspace/plates/' })
    const own = mounts.load(); own.sync_shared = ['input', 'plates']; podconfigs.set('p1', own)   // saved on the pod: the same rule
    expect(() => syncrun.planFor({ pod_id: 'p1', direction: 'push' })).toThrow(/named yes/)
    expect(syncrun.planFor({ pod_id: 'p1', direction: 'push', approved_by: 'Lucas' }).map((s) => s.key)).toContain('plates')
  })
  it('a mapped Plates folder wins over ComfyUI-Shared/plates', () => {
    const shared = sharedWithPlates(); const other = join(dir, 'drive2', 'plates'); mkdirSync(other, { recursive: true }); save(shared, other)
    const steps = syncrun.planFor({ pod_id: 'p1', direction: 'push', plates: true, approved_by: 'Lucas' })
    expect(steps.find((s) => s.key === 'plates')).toEqual({ key: 'plates', local: other + '/', remote: '/workspace/plates/' })
    expect(steps.find((s) => s.key === 'comfy-shared')!.exclude).toBeUndefined()   // elsewhere, so nothing to leave out of ComfyUI-Shared
  })
  it('the ComfyUI-Shared copy never carries the plates inside it: not as a step, not as a stream, not when they were not asked for', () => {
    const shared = sharedWithPlates(); save(shared)
    for (const req of [{ pod_id: 'p1', direction: 'push' as const }, { pod_id: 'p1', direction: 'push' as const, plates: true, approved_by: 'Lucas' }]) {
      const step = syncrun.planFor(req).find((s) => s.key === 'comfy-shared')!
      expect(step.exclude).toEqual(['/plates/'])
      expect(syncrun.excludesFor(req, step)).toContain('/plates/')   // both rsync (--exclude) and the S3 globs take it from here
      expect(sync.s3ExcludesFor(syncrun.excludesFor(req, step))).toEqual(expect.arrayContaining(['plates/*']))
      expect(syncrun.streamsOf(step.local, step.remote, syncrun.excludesFor(req, step)).map((x) => x.name)).toEqual(['.', 'input', 'models', 'output', 'workflows'])   // no stream for plates/
    }
    expect(sync.rsyncCmd(shared + '/', 'root@h', 22, '/workspace/comfy-shared/', { exclude: ['/plates/'] }).join(' ')).toContain('--exclude /plates/')
  })
  it('the Sync window\'s list of folders to leave out does not offer plates under ComfyUI-Shared (it is its own step)', async () => {
    const shared = sharedWithPlates(); save(shared)
    const { steps } = await syncfolders.folders({ pod_id: 'p1' })
    expect(steps.find((s) => s.key === 'comfy-shared')!.folders.map((f) => f.name)).toEqual(['input', 'models', 'output', 'workflows'])
    expect(steps.find((s) => s.key === 'plates')).toMatchObject({ local: join(shared, 'plates') + '/' })
  })
  it('a copy before a run (strict) or with folders of its own does not refuse the default plates folder inside ComfyUI-Shared; plates mapped inside another folder still are refused', () => {
    const shared = sharedWithPlates(); save(shared)
    expect(() => syncrun.planFor({ pod_id: 'p1', direction: 'push', strict: true })).not.toThrow()
    expect(() => syncrun.planFor({ pod_id: 'p1', direction: 'push', folders: { sync: { project: true } } })).not.toThrow()
    const tree = fakeTree(dir), cfg = mounts.defaults(); cfg.folders.project = tree; cfg.folders.plates = join(tree, '10_CORROSION', 'plates'); cfg.folders['comfy-shared'] = shared; mounts.save(cfg)
    expect(() => syncrun.planFor({ pod_id: 'p1', direction: 'push', strict: true })).toThrow(/inside one another/)
  })
  it('with neither mapped there is a plain warning, and no plates step', () => {
    mounts.save(mounts.defaults())
    const warned: string[] = []
    expect(syncrun.planFor({ pod_id: 'p1', direction: 'push', plates: true, approved_by: 'Lucas' }, (m) => warned.push(m)).map((s) => s.key)).not.toContain('plates')
    expect(warned.find((w) => w.startsWith('skip plates:'))).toBe(`skip plates: ${sync.PLATES_UNMAPPED}`)
  })
})

describe('pull planning', () => {
  it('plates in the Down list come into ComfyUI-Shared/plates; a mapped Plates folder wins; Binc\'s mirror is never written', () => {
    const shared = sharedWithPlates(false), cfg = save(shared); cfg.pull_shared = ['output', 'plates']; mounts.save(cfg)
    const steps = syncrun.planFor({ pod_id: 'p1', direction: 'pull' })
    expect(steps.find((s) => s.key === 'plates')).toEqual({ key: 'plates', local: join(shared, 'plates') + '/', remote: '/workspace/plates/' })   // no yes asked for a pull
    cfg.folders.plates = join(dir, 'drive2', 'plates'); mounts.save(cfg)
    expect(syncrun.planFor({ pod_id: 'p1', direction: 'pull' }).find((s) => s.key === 'plates')!.local).toBe(join(dir, 'drive2', 'plates') + '/')
    cfg.folders.plates = ''; cfg.folders['comfy-shared'] = join(mirrorDir(), 'CANALV2', 'ComfyUI-Shared'); mounts.save(cfg)
    const warned: string[] = []
    expect(syncrun.planFor({ pod_id: 'p1', direction: 'pull' }, (m) => warned.push(m)).map((s) => s.key)).toEqual([])   // ComfyUI-Shared (so its plates folder) is inside the mirror: nothing is written there
    expect(warned.some((w) => /mirror/.test(w))).toBe(true)
  })
  it('with neither mapped the Down list says so in plain words and plans nothing', () => {
    const cfg = mounts.defaults(); cfg.pull_shared = ['plates']; mounts.save(cfg)
    const warned: string[] = []
    expect(syncrun.planFor({ pod_id: 'p1', direction: 'pull' }, (m) => warned.push(m))).toEqual([])
    expect(warned).toContain(`skip plates: ${sync.PLATES_UNMAPPED}`)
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
  it('a push of plates that are not there is skipped with a plain warning, never a failed run, not even a strict one; a Plates folder that was mapped keeps its old strictness', async () => {
    const shared = sharedWithPlates(false); save(shared)
    const copies: string[][] = []
    const exec: syncrun.Exec = async (cmd, onLine) => { if (cmd[0] === 'rsync' && !cmd.includes('-n')) copies.push(cmd); return quiet(cmd, onLine) }
    const req = { pod_id: 'p1', direction: 'push' as const, only: ['comfy-shared', 'plates'], plates: true, approved_by: 'Lucas', strict: true }
    const { result, events } = await go(req, exec)
    expect(result.failed).toBe(0)
    const skipped = events.find((e) => e.kind === 'warning' && e.key === 'plates')!
    expect(skipped).toMatchObject({ code: 'skipped' }); expect(skipped.text).toBe(`Skipped plates: ${join(shared, 'plates')}/ does not exist on this PC (no Plates folder is mapped, so ComfyUI-Shared/plates is looked for)`)
    expect(events.filter((e) => e.kind === 'step').map((e) => e.key)).toEqual(['comfy-shared'])
    expect(copies.length).toBeGreaterThan(0)
    expect(copies.find((c) => c.includes('-d'))!.includes('/plates/')).toBe(true)   // the root stream (the folder's own files and entries) leaves the plates folder out, and no stream is made for it
    expect(copies.every((c) => !c[c.length - 1].includes('/plates'))).toBe(true)   // nothing went to /workspace/plates or comfy-shared/plates: they are not there to send
    save(shared, join(dir, 'unplugged', 'plates'))   // a mapped one that is not there: as before, a strict run fails
    await expect(go(req, exec)).rejects.toThrow(/plates: .*does not exist on this PC/)
    const lax = await go({ ...req, strict: false }, exec)   // and a plain run only says so
    expect(lax.events.some((e) => e.kind === 'warning' && e.key === 'plates' && !/ComfyUI-Shared\/plates is looked for/.test(e.text ?? ''))).toBe(true)
  })
  it('a push of the plates that are there goes to /workspace/plates/ and the ComfyUI-Shared copy does not take them to comfy-shared/plates', async () => {
    const shared = sharedWithPlates(); save(shared)
    const copies: string[][] = []
    const { result } = await go({ pod_id: 'p1', direction: 'push', only: ['comfy-shared', 'plates'], plates: true, approved_by: 'Lucas' }, async (cmd, onLine) => { if (cmd[0] === 'rsync' && !cmd.includes('-n')) copies.push(cmd); return quiet(cmd, onLine) })
    expect(result).toMatchObject({ failed: 0, steps: 2 })
    const to = (c: string[]) => c[c.length - 1]
    expect(copies.some((c) => to(c) === 'root@5.6.7.8:/workspace/plates/' && c.includes(join(shared, 'plates') + '/'))).toBe(true)
    const sharedCopies = copies.filter((c) => to(c).startsWith('root@5.6.7.8:/workspace/comfy-shared/'))
    expect(sharedCopies.length).toBeGreaterThan(0)
    expect(sharedCopies.find((c) => c.includes('-d'))!.includes('/plates/')).toBe(true)   // the root stream of ComfyUI-Shared leaves plates/ out (rsync --exclude /plates/)
    expect(sharedCopies.some((c) => to(c).startsWith('root@5.6.7.8:/workspace/comfy-shared/plates'))).toBe(false)   // and no stream of its own is made for it
  })
  it('an agent still cannot push plates without a name, however they were found (the run refuses before anything moves)', async () => {
    const shared = sharedWithPlates(); save(shared)
    const copies: string[][] = []
    await expect(go({ pod_id: 'p1', direction: 'push', plates: true }, async (cmd, onLine) => { copies.push(cmd); return quiet(cmd, onLine) })).rejects.toThrow(/named yes/)
    expect(copies).toEqual([])
  })
})
