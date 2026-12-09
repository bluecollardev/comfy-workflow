import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as storage from '../src/storage.js'
import * as publish from '../src/publish.js'
import * as vs from '../src/volumesync.js'
import * as jobsregistry from '../src/jobsregistry.js'

// Sync To Storage (docs/ADR-066): fakes only. No S3, no ssh, no RunPod.
let dir = ''
const KEY = { access_key_id: 'WASABIKEY12345678', secret_access_key: 'wasabisecretwasabisecret1234' }
const POD = { id: 'podabc123', name: 'pod-1', host: 'root@1.2.3.4', port: 22 }
const P = 'comfy-shared/output/'
const k = (rel: string, bytes: number) => ({ key: `${P}${rel}`, bytes })
let active = 0, peak = 0, slow = 0, dropFirst = new Set<string>()
let keys: { key: string; bytes: number }[] = [], pods: unknown[] = [POD], scripts: string[] = [], failOn: RegExp | null = null, gate: Promise<void> | null = null, there = ''

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vsync-')); process.env.STORAGE_ADAPTERS_FILE = join(dir, 'storage-adapters.json'); process.env.POD_MANAGER_CONFIG_DIR = dir; process.env.VOLUME_SYNC_JOBS_FILE = join(dir, 'vs.json')
  await storage.save({ id: 'wasabi', bucket: 'b-bucket', region: 'ap-southeast-1', prefix: 'lt', ...KEY })
  keys = []; pods = [POD]; scripts = []; failOn = null; gate = null; there = ''
  publish.setDeps({
    volumeKeys: (async () => keys) as never, podsOnVolume: (async () => pods) as never,
    ssh: (async (o: { script: string; signal?: AbortSignal; onLine: (l: string) => void }) => {
      scripts.push(o.script)
      if (slow) { active++; peak = Math.max(peak, active); try { await new Promise((r) => setTimeout(r, slow)) } finally { active-- } }
      const name = /\/(f\d+\.exr)/.exec(o.script)?.[1]
      if (name && dropFirst.has(name)) { dropFirst.delete(name); return { code: 255 } }
      if (gate) await Promise.race([gate, new Promise((r) => o.signal?.addEventListener('abort', r))])
      if (o.signal?.aborted) throw new Error('aborted')
      if (failOn?.test(o.script)) { o.onLine('PUBLISH-FAIL curl exit 22'); return { code: 22 } }
      o.onLine(`PUBLISH-SHA ${'a'.repeat(64)}`); o.onLine('PUBLISH-OK'); return { code: 0 }
    }) as never,
  })
  storage.setAws((async () => ({ code: there ? 0 : 1, stdout: there, stderr: '' })) as never)
  vs.setDeps({ podPrice: async () => 0.5, staggerMs: 0, redialMs: 0 })
  active = 0; peak = 0; slow = 0; dropFirst = new Set()
})
afterEach(() => { jobsregistry.reset(); vs.reset(); publish.setDeps(null); storage.setAws(null); delete process.env.STORAGE_ADAPTERS_FILE; delete process.env.VOLUME_SYNC_JOBS_FILE; rmSync(dir, { recursive: true, force: true }) })

const planOf = async (req: Partial<vs.Req> = {}) => {
  const { plan_id } = await vs.plan({ volume_id: 'vol1', storage_id: 'wasabi', ...req })
  for (let i = 0; i < 200; i++) { const s = await vs.planStatus(plan_id); if (s.state !== 'listing') { expect(s.state, s.error).toBe('done'); return s.plan! } await new Promise((r) => setTimeout(r, 5)) }
  throw new Error('plan did not finish')
}
const waitJob = async (id: string) => { for (let i = 0; i < 400; i++) { const j = (await vs.status(id)).jobs[0]; if (j.state !== 'uploading') return j; await new Promise((r) => setTimeout(r, 5)) } throw new Error('job did not finish') }

describe('volume sync plan', () => {
  it('counts files, already there, weights, too big, folders and the estimate', async () => {
    keys = [k('a/1.exr', 11_000_000), k('a/2.exr', 11_000_000), k('b/x.mov', 22_000_000), k('top.txt', 5), k('w/model.safetensors', 99), k('b/huge.mov', 6 * 1024 ** 3), k('.previews/p.jpg', 7), k('a/', 0)]
    there = `2026-01-01 10:00:00   11000000 lt/a/1.exr\n2026-01-01 10:00:00   3 lt/a/2.exr\n`   // 1.exr same size, 2.exr other size
    const p = await planOf({ skip_folders: ['.previews'] })
    expect(p).toMatchObject({ volume_id: 'vol1', storage_id: 'wasabi', prefix: P, excluded_weights: 1, storage: { name: 'Wasabi', bucket: 'b-bucket', prefix: 'lt/', region: 'ap-southeast-1' } })
    expect(p.files).toBe(5)   // all but the weight, the folder marker and the skipped folder
    expect(p.already_there).toEqual({ files: 1, bytes: 11_000_000 })
    expect(p.too_big).toEqual({ files: 1, names: ['b/huge.mov'] })
    expect(p.to_copy).toEqual({ files: 3, bytes: 11_000_000 + 22_000_000 + 5 })
    expect(p.folders.find((f) => f.name === '.previews')).toMatchObject({ files: 1, skipped: true })
    expect(p.folders.map((f) => f.name)).toEqual(['(this folder)', '.previews', 'a', 'b'].sort((x, y) => x.localeCompare(y)))
    expect(p.pod).toEqual({ id: 'podabc123', name: 'pod-1', cost_per_hr: 0.5 })
    expect(p.can_start).toBe(true)
    expect(p.estimate.rate_mb_s).toBe(11); expect(p.estimate.hours).toBeCloseTo(33_000_005 / 11e6 / 3600, 2); expect(p.estimate.usd).toBeCloseTo(p.estimate.hours * 0.5, 2)
    expect(JSON.stringify(p)).not.toContain(KEY.secret_access_key)
  })
  it('no running pod: can_start is false with a plain reason, and a pod resumed later is found', async () => {
    keys = [k('a.exr', 10)]; pods = []
    const p = await planOf()
    expect(p).toMatchObject({ pod: null, can_start: false }); expect(p.reason).toMatch(/No pod is running/)
    const { plan_id } = await vs.plan({ volume_id: 'vol1', storage_id: 'wasabi' })
    await new Promise((r) => setTimeout(r, 20)); pods = [POD]
    expect(await vs.start({ plan_id }).then(() => 'started', (e) => e.message)).toBe('started')
  })
  it('refuses the publish destination, a missing storage and bad prefixes', async () => {
    await expect(vs.plan({ volume_id: 'v', storage_id: 'publish-s3' })).rejects.toThrow(/cannot be the target/)
    await expect(vs.plan({ volume_id: 'v', storage_id: 'nope-x' })).rejects.toThrow(/no storage/)
    await expect(vs.plan({ volume_id: 'v', storage_id: 'wasabi', prefix: '../x' })).rejects.toThrow(/Not a folder/)
  })
  it('a failed storage listing fails the plan without a key in the error', async () => {
    keys = [k('a', 1)]; storage.setAws((async () => ({ code: 255, stdout: '', stderr: `denied for ${KEY.access_key_id}` })) as never)
    const { plan_id } = await vs.plan({ volume_id: 'vol1', storage_id: 'wasabi' })
    await new Promise((r) => setTimeout(r, 30))
    const s = await vs.planStatus(plan_id); expect(s.state).toBe('failed'); expect(s.error).not.toContain(KEY.access_key_id)
  })
  it('Cancel stops a plan that is still listing', async () => {
    publish.setDeps({ volumeKeys: (() => new Promise(() => undefined)) as never })
    const { plan_id } = await vs.plan({ volume_id: 'vol1', storage_id: 'wasabi' })
    expect((await vs.cancelPlan(plan_id)).state).toBe('cancelled')
  })
})

describe('volume sync estimate', () => {
  it('is labelled an estimate and grows with the file count at the same bytes', async () => {
    keys = Array.from({ length: 4 }, (_, i) => k(`big${i}.mov`, 2_500_000_000))
    const few = await planOf()
    keys = Array.from({ length: 4000 }, (_, i) => k(`p/${i}.jpg`, 2_500_000))   // the same 10 GB in small files
    const many = await planOf()
    expect(few.to_copy.bytes).toBe(many.to_copy.bytes)
    expect(few.estimate).toMatchObject({ estimated: true, rate_mb_s: 11, seconds_per_file: vs.SECS_PER_FILE, workers: 4 }); expect(few.estimate.basis).toMatch(/^An estimate, not a measurement/)
    expect(many.estimate.seconds).toBeGreaterThan(few.estimate.seconds + 1000)
    expect(many.estimate.hours).toBeGreaterThan(few.estimate.hours); expect(many.estimate.usd).toBeGreaterThan(few.estimate.usd)
    expect(many.estimate.workers).toBe(12)
    expect(many.estimate.seconds).toBe(Math.round(10_000_000_000 / 11e6 + (4000 * vs.SECS_PER_FILE) / 12))
  })
  it('more workers shorten the estimate of many small files, never of one', async () => {
    keys = Array.from({ length: 600 }, (_, i) => k(`s${i}.jpg`, 10_000))
    vs.setDeps({ workers: 3 }); const three = await planOf()
    vs.setDeps({ workers: 12 }); const twelve = await planOf()
    expect(twelve.estimate.seconds).toBeLessThan(three.estimate.seconds)
    keys = [k('one.jpg', 10_000)]; vs.setDeps({ workers: 12 })
    expect((await planOf()).estimate.workers).toBe(1)
  })
})

describe('volume sync job', () => {
  it('uses the Default Configuration setting for the number of files at once (12 unless set)', async () => {
    const mounts = await import('../src/mounts.js')
    vs.setDeps({ workers: undefined }); slow = 30
    keys = Array.from({ length: 40 }, (_, i) => k(`f${i}.exr`, 1))
    expect(vs.workersNow()).toBe(12)
    expect((await waitJob((await vs.start({ plan_id: (await planOf()).plan_id })).job_id)).files_done).toBe(40); expect(peak).toBe(12)
    peak = 0; mounts.put({ ...mounts.load(), volume_sync_workers: 5 }); expect(vs.workersNow()).toBe(5)
    keys = Array.from({ length: 40 }, (_, i) => k(`g${i}.exr`, 1))
    await waitJob((await vs.start({ plan_id: (await planOf()).plan_id })).job_id); expect(peak).toBe(5)
    mounts.reset()
  })
  it('never runs more workers than files, and 1 runs them one at a time', async () => {
    slow = 20; keys = Array.from({ length: 3 }, (_, i) => k(`f${i}.exr`, 1)); vs.setDeps({ workers: 12 })
    await waitJob((await vs.start({ plan_id: (await planOf()).plan_id })).job_id); expect(peak).toBe(3)
    peak = 0; keys = Array.from({ length: 6 }, (_, i) => k(`h${i}.exr`, 1)); vs.setDeps({ workers: 1 })
    await waitJob((await vs.start({ plan_id: (await planOf()).plan_id })).job_id); expect(peak).toBe(1)
  })
  it('a connection the pod dropped is tried once more, and does not count as a failure', async () => {
    keys = Array.from({ length: 6 }, (_, i) => k(`f${i}.exr`, 1)); dropFirst = new Set(['f1.exr', 'f2.exr'])
    const j = await waitJob((await vs.start({ plan_id: (await planOf()).plan_id })).job_id)
    expect(j).toMatchObject({ state: 'done', files_done: 6, files_failed: 0 }); expect(scripts).toHaveLength(8)
  })
  it('uploads through signed links (the pod path in the script, no secret), skips same-size files, ends done', async () => {
    keys = [k('a/1.exr', 10), k('a/2.exr', 20)]; there = '2026-01-01 10:00:00   10 lt/a/1.exr\n'
    const p = await planOf()
    const { job_id } = await vs.start({ plan_id: p.plan_id, approved_by: 'Lucas' })
    const j = await waitJob(job_id)
    expect(j).toMatchObject({ kind: 'volume-sync', state: 'done', files_total: 2, files_done: 1, files_skipped: 1, files_failed: 0, bytes_total: 20, bytes_done: 20, storage_name: 'Wasabi' })
    expect(scripts).toHaveLength(1)
    expect(scripts[0]).toContain('/workspace/comfy-shared/output/a/2.exr'); expect(scripts[0]).toContain('s3.ap-southeast-1.wasabisys.com/b-bucket/lt/a/2.exr')
    expect(scripts[0]).not.toContain(KEY.secret_access_key); expect(JSON.stringify(j)).not.toMatch(/X-Amz|wasabisecret/)
  })
  it('one failed file is a warning and the rest continue; Retry sends only the failed one', async () => {
    keys = [k('a.exr', 1), k('bad.exr', 2), k('c.exr', 3)]
    const p = await planOf(); failOn = /bad\.exr/
    const j = await waitJob((await vs.start({ plan_id: p.plan_id })).job_id)
    expect(j).toMatchObject({ state: 'done_with_warning', files_done: 2, files_failed: 1 }); expect(j.warnings[0]).toMatch(/^bad\.exr: /)
    scripts = []; failOn = null
    const r = await waitJob((await vs.retry(j.job_id)).job_id)
    expect(scripts).toHaveLength(1); expect(scripts[0]).toContain('bad.exr')
    expect(r).toMatchObject({ state: 'done', files_total: 1, files_done: 1 })
    await expect(vs.retry(r.job_id)).rejects.toThrow(/no failed files/)
  })
  it('a file over 5 GB is a named warning, not an upload', async () => {
    keys = [k('big.mov', 6 * 1024 ** 3), k('s.mov', 4)]
    const j = await waitJob((await vs.start({ plan_id: (await planOf()).plan_id })).job_id)
    expect(j.state).toBe('done_with_warning'); expect(j.warnings.join()).toMatch(/big\.mov.*over 5 GB/); expect(scripts).toHaveLength(1)
  })
  it('Cancel stops the job promptly and nothing more is sent', async () => {
    keys = Array.from({ length: 30 }, (_, i) => k(`f${i}.exr`, 1)); let release!: () => void; gate = new Promise<void>((r) => { release = r })
    const { job_id } = await vs.start({ plan_id: (await planOf()).plan_id })
    await new Promise((r) => setTimeout(r, 20))
    const c = await vs.cancel(job_id)
    expect(c.state).toBe('cancelled'); expect(scripts.length).toBeLessThanOrEqual(vs.workersNow()); expect(c.finished_at).toBeTruthy(); release()
  })
  it('the same plan run again does not resend what went', async () => {
    keys = [k('a', 1), k('b', 2)]; const p = await planOf()
    await waitJob((await vs.start({ plan_id: p.plan_id })).job_id)
    await expect(vs.start({ plan_id: p.plan_id })).rejects.toThrow(/already in the storage/)
  })
  it('five failures in a row stop the job as failed and Retry has the rest', async () => {
    keys = Array.from({ length: 12 }, (_, i) => k(`f${i}.exr`, 1)); failOn = /./
    vs.setDeps({ workers: 1 })
    const j = await waitJob((await vs.start({ plan_id: (await planOf()).plan_id })).job_id)
    expect(j.state).toBe('failed'); expect(j.files_failed).toBe(12); expect(j.error).toMatch(/in a row/)
  })
  it('no pod at Start is refused plainly', async () => {
    keys = [k('a', 1)]; const p = await planOf(); pods = []
    await expect(vs.start({ plan_id: p.plan_id })).rejects.toThrow(/No pod is running/)
    await expect(vs.start({ plan_id: 'zzz' })).rejects.toThrow(/No such plan/)
  })
})

describe('the idle stop leaves the pod alone while a sync runs (2026-12-09)', () => {
  const inUse = async () => [...(await jobsregistry.podsInUse()).entries()].map(([pod, u]) => [pod, u.map((x) => x.kind)])
  it('the pod is in use from start to the end of the job, and released when it fails or is cancelled', async () => {
    keys = [k('a.exr', 1), k('b.exr', 2)]
    let open!: () => void; gate = new Promise<void>((r) => { open = r })
    const { job_id } = await vs.start({ plan_id: (await planOf()).plan_id })
    await new Promise((r) => setTimeout(r, 30))
    expect(await inUse()).toEqual([[POD.id, ['volume-sync']]])   // the ssh upload is running and ComfyUI's queue is empty: only this says the pod is working
    open(); await waitJob(job_id)
    expect(await inUse()).toEqual([])   // done: released
    // failed: one file refused
    gate = null; failOn = /a\.exr/; const j2 = await waitJob((await vs.start({ plan_id: (await planOf()).plan_id })).job_id)
    expect(j2.files_failed).toBeGreaterThan(0); expect(await inUse()).toEqual([])
    // cancelled while uploading
    failOn = null; gate = new Promise<void>(() => undefined)
    const j3 = (await vs.start({ plan_id: (await planOf()).plan_id })).job_id; await new Promise((r) => setTimeout(r, 30))
    expect(await inUse()).toEqual([[POD.id, ['volume-sync']]])
    await vs.cancel(j3); await waitJob(j3); expect(await inUse()).toEqual([])
  })
})

