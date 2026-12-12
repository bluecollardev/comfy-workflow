import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import * as mounts from '../src/mounts.js'
import * as settings from '../src/settings.js'
import * as sync from '../src/sync.js'
import { fakeTree, scratch } from './helpers.js'

let dir: string
beforeEach(() => { dir = scratch(); delete process.env.RUNPOD_S3_ACCESS_KEY; delete process.env.RUNPOD_S3_SECRET_KEY })

/** The three folders all mapped to one scratch folder, like the pytest fixture. */
function mapped() {
  const cfg = mounts.defaults()
  cfg.folders.project = dir; cfg.folders.plates = dir; cfg.folders['comfy-shared'] = dir
  return cfg
}

describe('the push plan', () => {
  it('copies plates only when asked and the repo workflows beside comfy-shared', () => {
    const cfg = mapped()
    expect(sync.plan(cfg, new Set(), false).map((s) => s.key)).toEqual(['project', 'comfy-shared', 'workflows'])
    expect(sync.plan(cfg, new Set(), false).filter((s) => s.key === 'workflows').map((s) => s.remote)).toEqual(['/workspace/comfy-shared/workflows/'])
    expect(sync.plan(cfg, new Set(), true).map((s) => s.key)).toEqual(['project', 'plates', 'comfy-shared', 'workflows'])
    expect(sync.plan(cfg, new Set(['project']), false).map((s) => s.remote)).toEqual(['/workspace/project/'])
    expect(sync.plan(cfg, new Set(['project']), false)[0].local).toBe(dir + '/')   // both ends carry the trailing slash rsync needs
    expect(sync.plan(cfg, new Set(['workflows']), false).map((s) => s.key)).toEqual(['workflows'])
    expect(sync.plan(cfg, new Set(['workflows']), false)[0].local).toBe(sync.WORKFLOWS_DIR + '/')
  })

  it('skips an unmapped folder with a word and never a custom one', () => {
    const cfg = mapped(); cfg.folders.plates = ''; cfg.folders['comfy-shared'] = ''   // neither the Plates folder nor ComfyUI-Shared (where they default to) is mapped
    cfg.custom.push({ name: 'legacy', local: dir, container: '/workspace/legacy', link: '', mode: 'ro' })
    const warned: string[] = []
    expect(sync.plan(cfg, new Set(), true, (m) => warned.push(m)).map((s) => s.key)).toEqual(['project', 'workflows'])
    expect(warned).toEqual([`skip plates: ${sync.PLATES_UNMAPPED}`, 'skip comfy-shared: not mapped on this PC'])
    expect(sync.PLATES_UNMAPPED).toMatch(/Plates folder is not mapped.*Default Configuration > Folders/)
    expect(sync.PLATES_PULL_UNMAPPED).toMatch(/Plates folder is not mapped.*neither is ComfyUI-Shared.*ComfyUI-Shared\/plates/)
  })

  it('with no Plates folder mapped there is no plates step; ComfyUI-Shared/plates is a step of its own, to /workspace/plates, only when the plates ride; ComfyUI-Shared leaves that folder out either way', () => {
    const cfg = mounts.defaults(); cfg.folders['comfy-shared'] = join(dir, 'shared'); cfg.folders.project = join(dir, 'tree'); mkdirSync(join(dir, 'shared', 'plates'), { recursive: true })
    const warned: string[] = [], steps = sync.plan(cfg, new Set(), true, (m) => warned.push(m))
    expect(steps.find((s) => s.key === 'plates')).toBeUndefined(); expect(warned).toContain(`skip plates: ${sync.PLATES_UNMAPPED}`)   // the tick is for the custom Plates folder
    expect(steps.find((s) => s.key === 'comfy-shared')!.exclude).toEqual(['/plates/'])   // so the ComfyUI-Shared copy never sends them to /workspace/comfy-shared/plates
    expect(steps.map((s) => s.key)).not.toContain(mounts.SHARED_PLATES_KEY)
    const ride = sync.plan(cfg, new Set(), false, undefined, true)
    expect(ride.find((s) => s.key === mounts.SHARED_PLATES_KEY)).toEqual({ key: mounts.SHARED_PLATES_KEY, local: join(dir, 'shared', 'plates') + '/', remote: '/workspace/plates/' })   // the volume's plates are NOT under comfy-shared
    expect(ride.find((s) => s.key === 'comfy-shared')!.exclude).toEqual(['/plates/'])
    expect(sync.plan({ ...cfg, folders: { ...cfg.folders, 'comfy-shared': join(dir, 'no', 'shared') } }, new Set(), false, undefined, true).map((s) => s.key)).not.toContain(mounts.SHARED_PLATES_KEY)   // not there: no step
  })

  it('a mapped Plates folder does not hide ComfyUI-Shared/plates, and one inside ComfyUI-Shared is left out of that copy too', () => {
    const cfg = mounts.defaults(); cfg.folders['comfy-shared'] = join(dir, 'shared'); cfg.folders.plates = join(dir, 'other-drive', 'plates'); mkdirSync(join(dir, 'shared', 'plates'), { recursive: true })
    const steps = sync.plan(cfg, new Set(), true, undefined, true)
    expect(steps.find((s) => s.key === 'plates')!.local).toBe(join(dir, 'other-drive', 'plates') + '/')
    expect(steps.find((s) => s.key === mounts.SHARED_PLATES_KEY)!.local).toBe(join(dir, 'shared', 'plates') + '/')   // both, each its own step
    expect(steps.find((s) => s.key === 'comfy-shared')!.exclude).toEqual(['/plates/'])   // the Plates folder is elsewhere: only ComfyUI-Shared's own is left out
    cfg.folders.plates = join(dir, 'shared', 'Panama')   // mapped, but inside ComfyUI-Shared: it used to ride along into comfy-shared/Panama
    expect(sync.plan(cfg, new Set(), true).find((s) => s.key === 'comfy-shared')!.exclude).toEqual(['/Panama/', '/plates/'])
    cfg.folders.plates = join(dir, 'shared'); expect(sync.plan(cfg, new Set(), true).find((s) => s.key === 'comfy-shared')!.exclude).toEqual(['/plates/'])   // the same folder: nothing is "inside" it
    cfg.folders.plates = join(dir, 'shared', 'plates', 'Client')   // inside ComfyUI-Shared/plates: that step leaves it for its own
    const nested = sync.plan(cfg, new Set(), true, undefined, true)
    expect(nested.find((s) => s.key === mounts.SHARED_PLATES_KEY)!.exclude).toEqual(['/Client/'])
  })
})

describe('rsync over ssh', () => {
  it('builds the push command the Python did: additive, -rlt, the port in -e', () => {
    const cmd = sync.rsyncCmd(dir + '/', 'root@1.2.3.4', 2222, '/workspace/project/')
    expect(cmd[0]).toBe('rsync'); expect(cmd).not.toContain('--delete'); expect(cmd[cmd.length - 1]).toBe('root@1.2.3.4:/workspace/project/')
    expect(cmd[cmd.indexOf('-e') + 1]).toContain('-p 2222')
    expect(cmd).toContain('-rlt'); expect(cmd).not.toContain('-a')   // the volume refuses chown
    expect(cmd).toContain('--info=progress2'); expect(cmd).toContain('--no-inc-recursive')   // the whole list first: a percentage of the real total
    expect(cmd.filter((c) => c === '--exclude')).toHaveLength(sync.EXCLUDE.length)
  })

  it('takes -n for a dry run and openrsync\'s progress flag', () => {
    const cmd = sync.rsyncCmd(dir + '/', 'root@1.2.3.4', 2222, '/workspace/project/', { dryRun: true, progress: sync.progressFlag('openrsync: protocol version 29') })
    expect(cmd[1]).toBe('-n'); expect(cmd).toContain('--progress'); expect(cmd).not.toContain('--info=progress2')
    expect(cmd).not.toContain('--no-inc-recursive')   // openrsync does not know it
    expect(sync.rsyncCmd(dir + '/', 'root@1.2.3.4', 2222, '/workspace/project/', { existing: 'size' })).toContain('--size-only')   // same name and size: skipped
    expect(sync.rsyncCmd(dir + '/', 'root@1.2.3.4', 2222, '/workspace/project/', { existing: 'checksum' })).toContain('--checksum')   // identical content: skipped
    expect(sync.rsyncCmd(dir + '/', 'root@1.2.3.4', 2222, '/workspace/project/', { existing: 'replace' })).toContain('--ignore-times')   // everything again
    expect(sync.rsyncCmd(dir + '/', 'root@1.2.3.4', 2222, '/workspace/project/', { existing: 'update' }).filter((a) => /size-only|checksum|ignore-times/.test(a))).toEqual([])
    expect(sync.rsyncCmd(dir + '/', 'root@1.2.3.4', 2222, '/workspace/project/')).not.toContain('--size-only')
    expect(sync.rsyncCmd(dir + '/', 'root@1.2.3.4', 2222, '/workspace/project/', { dryRun: true, stats: true })).toContain('--stats')   // the listing pass
    expect(sync.progressFlag('rsync  version 3.2.7  protocol version 31')).toBe('--info=progress2')
  })

  it('pulls with the ends swapped', () => {
    const cmd = sync.rsyncPullCmd('root@1.2.3.4', 2222, '/workspace/comfy-shared/output/', dir + '/output/')
    expect(cmd.slice(-2)).toEqual(['root@1.2.3.4:/workspace/comfy-shared/output/', dir + '/output/'])
    expect(cmd).not.toContain('--delete')
  })

  it('finds the pod\'s public ssh port', () => {
    const pod = { id: 'p1', name: 'p', runtime: { ports: [{ ip: '10.0.0.1', isIpPublic: false, privatePort: 22, publicPort: 22, type: 'tcp' }, { ip: '5.6.7.8', isIpPublic: true, privatePort: 22, publicPort: 10022, type: 'tcp' }] } }
    expect(sync.sshTarget(pod)).toEqual({ host: 'root@5.6.7.8', port: 10022 })
    expect(() => sync.sshTarget({ id: 'p2', name: 'p', runtime: null })).toThrow(/no public 22\/tcp port/)
  })
})

describe('the S3 transport', () => {
  const vol = { id: 'vol123', datacenter: 'EU-RO-1' }

  it('is refused outside the S3 datacenters, with the list', () => {
    expect(() => sync.assertS3(null)).toThrow(/No network volume/)
    expect(() => sync.assertS3({ id: 'v', datacenter: 'CA-MTL-1' })).toThrow(/CA-MTL-1, which has no S3 API.*EU-RO-1.*--pod/)
    expect(sync.assertS3(vol)).toBe(vol)
  })

  it('uses the datacenter endpoint, the volume as the bucket and the path under the mount', () => {
    expect(sync.s3Endpoint('EU-RO-1')).toBe('https://s3api-eu-ro-1.runpod.io/')
    expect(sync.s3Key('/workspace/project/')).toBe('project/')
    expect(sync.s3Key('/data/comfy-shared/workflows/', '/data')).toBe('comfy-shared/workflows/')
    expect(() => sync.s3Key('/elsewhere/project/')).toThrow(/not under the volume's mount path/)
    const cmd = sync.s3Cmd(dir + '/', vol, '/workspace/project/')
    expect(cmd.slice(0, 4)).toEqual(['aws', 's3', 'cp', '--recursive'])
    expect(cmd[cmd.indexOf('--endpoint-url') + 1]).toBe('https://s3api-eu-ro-1.runpod.io/')
    expect(cmd[cmd.indexOf('--region') + 1]).toBe('EU-RO-1')
    expect(cmd.slice(-2)).toEqual([dir + '/', 's3://vol123/project/'])
    expect(cmd).not.toContain('--delete'); expect(cmd).not.toContain('--dryrun')
    expect(cmd).toContain('*/.DS_Store'); expect(cmd).toContain('*/logs/*')   // the excludes, in the AWS CLI's glob form
    expect(sync.s3Cmd(dir + '/', vol, '/workspace/project/', { dryRun: true })).toContain('--dryrun')
    expect(sync.s3PullCmd(vol, '/workspace/comfy-shared/output/', dir + '/output/').slice(-2)).toEqual(['s3://vol123/comfy-shared/output/', dir + '/output/'])
  })

  it('reads its keys from the environment or the settings file, and says so when they are missing', () => {
    expect(() => sync.s3Env()).toThrow(/RUNPOD_S3_ACCESS_KEY and RUNPOD_S3_SECRET_KEY are not set/)
    writeFileSync(settings.file(), 'RUNPOD_API_KEY=abc\nRUNPOD_S3_ACCESS_KEY=user_x\nRUNPOD_S3_SECRET_KEY="rps_y"\n')
    expect(sync.s3Env()).toEqual({ AWS_ACCESS_KEY_ID: 'user_x', AWS_SECRET_ACCESS_KEY: 'rps_y' })
    process.env.RUNPOD_S3_ACCESS_KEY = 'env_x'
    expect(sync.s3Env().AWS_ACCESS_KEY_ID).toBe('env_x')   // the environment wins
  })

  it('runs aws with the app keys and no profile or session token left in the shell', () => {
    const base = { PATH: '/bin', AWS_PROFILE: 'panama', AWS_DEFAULT_PROFILE: 'old', AWS_SESSION_TOKEN: 'tok', AWS_ACCESS_KEY_ID: 'shell', AWS_SECRET_ACCESS_KEY: 'shell' }
    const env = sync.s3ProcessEnv((n) => ({ RUNPOD_S3_ACCESS_KEY: 'k', RUNPOD_S3_SECRET_KEY: 's' } as Record<string, string>)[n] ?? '', base)
    expect(env.AWS_REQUEST_CHECKSUM_CALCULATION).toBe('when_required'); expect(env.AWS_RESPONSE_CHECKSUM_VALIDATION).toBe('when_required')
    expect(env).toMatchObject({ PATH: '/bin', AWS_ACCESS_KEY_ID: 'k', AWS_SECRET_ACCESS_KEY: 's', ...sync.AWS_CHECKSUM_ENV }); expect(env.AWS_PROFILE).toBeUndefined()
    expect(readFileSync(env.AWS_CONFIG_FILE!, 'utf8')).toMatch(/max_concurrent_requests = 16/); expect(readFileSync(env.AWS_CONFIG_FILE!, 'utf8')).not.toMatch(/multipart_threshold/)
    const one = sync.s3ProcessEnv((n) => ({ RUNPOD_S3_ACCESS_KEY: 'k', RUNPOD_S3_SECRET_KEY: 's' } as Record<string, string>)[n] ?? '', base, { singlePart: true })
    expect(readFileSync(one.AWS_CONFIG_FILE!, 'utf8')).toMatch(/multipart_threshold = 5GB/)
    expect([sync.s3Requests(1), sync.s3Requests(8), sync.s3Requests(16), sync.s3Requests(undefined)]).toEqual([10, 16, 32, 16])
  })
})

describe('the pull plan', () => {
  it('brings down ComfyUI\'s output and each shot\'s review and deliver folders', () => {
    const tree = fakeTree(dir)
    mkdirSync(join(tree, '10_CORROSION', '_template'), { recursive: true })      // not a shot
    mkdirSync(join(tree, '10_CORROSION', 'Gen_Paint_assets'), { recursive: true })
    mkdirSync(join(tree, '20_STEREO', 'enhance-141'), { recursive: true })
    writeFileSync(join(tree, '20_STEREO', 'stray-002'), '')                         // a file, not a folder
    expect(sync.listShots(tree)).toEqual(['10_CORROSION/corrosion-001', '20_STEREO/enhance-141'])
    expect(sync.listShots(join(dir, 'nowhere'))).toEqual([])

    const cfg = mounts.defaults(); cfg.folders.project = tree; cfg.folders['comfy-shared'] = join(dir, 'shared')
    const steps = sync.pullPlan(cfg, sync.listShots(tree))
    expect(steps.map((s) => s.key)).toEqual(['output', '10_CORROSION/corrosion-001/06_REVIEW', '10_CORROSION/corrosion-001/07_DELIVER', '20_STEREO/enhance-141/06_REVIEW', '20_STEREO/enhance-141/07_DELIVER'])
    expect(steps[0]).toEqual({ key: 'output', local: join(dir, 'shared') + '/output/', remote: '/workspace/comfy-shared/output/' })
    expect(steps[1]).toEqual({ key: '10_CORROSION/corrosion-001/06_REVIEW', local: tree + '/10_CORROSION/corrosion-001/06_REVIEW/', remote: '/workspace/project/10_CORROSION/corrosion-001/06_REVIEW/' })
    expect(sync.pullPlan(cfg, sync.listShots(tree), new Set(['deliver'])).map((s) => s.key)).toEqual(['10_CORROSION/corrosion-001/07_DELIVER', '20_STEREO/enhance-141/07_DELIVER'])
    expect(sync.pullPlan(cfg, [], new Set(['output'])).map((s) => s.key)).toEqual(['output'])
    // Pull has its own choice of ComfyUI-Shared folders (pull_shared, default output)
    expect(sync.pullPlan({ ...cfg, pull_shared: ['output', 'workflows'] }, [], new Set()).map((s) => s.key)).toEqual(['output', 'shared/workflows'])
    expect(sync.pullPlan({ ...cfg, pull_shared: [] }, [], new Set()).map((s) => s.key)).toEqual([])
  })

  it('plates in the Down list bring the plates mount down into the Plates folder, and say so when it is not mapped', () => {
    const cfg = mounts.defaults(); cfg.folders['comfy-shared'] = join(dir, 'shared'); cfg.folders.plates = join(dir, 'plates')
    const steps = sync.pullPlan({ ...cfg, pull_shared: ['output', 'plates'] }, [], new Set())
    expect(steps.map((s) => s.key)).toEqual(['output', 'plates'])
    expect(steps[1]).toEqual({ key: 'plates', local: join(dir, 'plates') + '/', remote: '/workspace/plates/' })
    expect(sync.pullPlan({ ...cfg, pull_shared: ['plates'] }, [], new Set(['plates'])).map((s) => s.key)).toEqual(['plates'])
    expect(sync.pullPlan({ ...cfg, pull_shared: ['output', 'plates'] }, [], new Set(['output'])).map((s) => s.key)).toEqual(['output'])   // a run that names only output leaves them
    expect(sync.pullPlan(cfg, [], new Set()).map((s) => s.key)).toEqual(['output'])   // off by default
    const warned: string[] = []
    cfg.folders.plates = ''; cfg.folders['comfy-shared'] = ''   // neither mapped
    expect(sync.pullPlan({ ...cfg, pull_shared: ['plates'] }, [], new Set(), (m) => warned.push(m))).toEqual([])
    expect(warned).toContain(`skip plates: ${sync.PLATES_PULL_UNMAPPED}`)
    expect(warned[0]).toMatch(/^skip plates: the Plates folder is not mapped on this PC/)
  })

  it('with no Plates folder mapped the Down list brings the plates into ComfyUI-Shared/plates; a mapped one wins', () => {
    const cfg = mounts.defaults(); cfg.folders['comfy-shared'] = join(dir, 'shared'); cfg.pull_shared = ['plates']
    expect(sync.pullPlan(cfg, [], new Set())).toEqual([{ key: mounts.SHARED_PLATES_KEY, local: join(dir, 'shared', 'plates') + '/', remote: '/workspace/plates/' }])
    cfg.folders.plates = join(dir, 'drive2', 'plates')
    expect(sync.pullPlan(cfg, [], new Set())).toEqual([{ key: 'plates', local: join(dir, 'drive2', 'plates') + '/', remote: '/workspace/plates/' }])
    cfg.folders.plates = ''; cfg.containers = { plates: '/workspace/scans' }   // the pod path can still be changed; the local one stays the default
    expect(sync.pullPlan(cfg, [], new Set())).toEqual([{ key: mounts.SHARED_PLATES_KEY, local: join(dir, 'shared', 'plates') + '/', remote: '/workspace/scans/' }])
  })

  it('skips what is not mapped here with a word', () => {
    const warned: string[] = []
    expect(sync.pullPlan(mounts.defaults(), ['10_CORROSION/corrosion-001'], new Set(), (m) => warned.push(m))).toEqual([])
    expect(warned).toEqual(['skip output: comfy-shared is not mapped on this PC', 'skip shots: project is not mapped on this PC'])
  })
})
