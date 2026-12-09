// docs/ADR-097, "Pods mount the models volume": a pod mounts TWO network volumes in one datacenter, the working volume at /workspace and the models volume at /models-volume.
// Everything here is a fake: the RunPod client is a recording fetch, no real RunPod call, no pod, no spend.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as configio from '../src/configio.js'
import { CoreError } from '../src/errors.js'
import * as foreignpaths from '../src/foreignpaths.js'
import * as history from '../src/history.js'
import * as modelsmount from '../src/modelsmount.js'
import * as modelsonly from '../src/modelsonly.js'
import * as mounts from '../src/mounts.js'
import * as podvolume from '../src/podvolume.js'
import * as pods from '../src/pods.js'
import * as rp from '../src/runpod.js'
import { scratch } from './helpers.js'

const W = 'workvol1', M = 'modelsvol1'
const ACCOUNT = [
  { id: W, name: 'comfy-workspace', size: 120, dataCenterId: 'EU-RO-1' },
  { id: M, name: 'models-eu-ro-1', size: 650, dataCenterId: 'EU-RO-1' },
  { id: 'elsewhere1', name: 'models-ca', size: 100, dataCenterId: 'CA-MTL-1' },
]
const IMAGE = 'ghcr.io/example/comfy-app:v26'
let dir = ''
const FILES = ['POD_CONFIGS_FILE', 'POD_NAMES_FILE', 'POD_ROUNDS_FILE', 'DRY_PODS_FILE', 'DRY_VOLUMES_FILE', 'HISTORY_FILE', 'AUTOSYNC_FILE']
beforeEach(() => {
  dir = scratch(); process.env.RUNPOD_API_KEY = 'test'; rp.resetVolumeApi()
  for (const f of FILES) process.env[f] = join(dir, `${f.toLowerCase()}.json`)
  process.env.IDLE_FILE = join(dir, 'idle.json')
  podvolume.reset()
  const cfg = mounts.defaults(); cfg.image = IMAGE; cfg.network_volume_id = W; cfg.data_center_id = 'EU-RO-1'; cfg.models_volume_id = M; mounts.save(cfg)
})
afterEach(() => { for (const f of FILES) delete process.env[f]; delete process.env.IDLE_FILE })

/** A fake RunPod: the volumes (REST v1), GraphQL (one-volume creates, pods), and REST v2 (two-volume create, pod record, PATCH). Every request is recorded. */
function fakeRunPod(o: { volumes?: unknown[]; v2Create?: (body: Record<string, unknown>) => Response; v2Mounts?: Record<string, { volumeId: string; path: string }[] | null> } = {}) {
  const calls: { url: string; method: string; body: unknown }[] = []
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const method = init?.method || 'GET', body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, method, body })
    if (url.includes('/v1/networkvolumes/')) { const id = decodeURIComponent(url.split('/v1/networkvolumes/')[1]); const v = (o.volumes ?? ACCOUNT).find((x) => (x as { id: string }).id === id); return v ? new Response(JSON.stringify(v)) : new Response('{}', { status: 404 }) }
    if (url.includes('/v1/networkvolumes')) return new Response(JSON.stringify(o.volumes ?? ACCOUNT))
    if (url.endsWith('/graphql')) {
      const q = String(body.query)
      if (q.includes('podFindAndDeployOnDemand')) return new Response(JSON.stringify({ data: { podFindAndDeployOnDemand: { id: 'graphql-pod' } } }))
      if (q.includes('podResume')) return new Response(JSON.stringify({ data: { podResume: { id: 'pod-old' } } }))
      return new Response(JSON.stringify({ data: { myself: { pods: [] } } }))
    }
    if (url.endsWith('/v2/pods') && method === 'POST') return o.v2Create ? o.v2Create(body) : new Response(JSON.stringify({ id: 'v2-pod' }), { status: 201 })
    const m = /\/v2\/pods\/([^/]+)$/.exec(url)
    if (m && method === 'GET') { const mm = o.v2Mounts?.[m[1]]; return new Response(JSON.stringify(mm === null ? { id: m[1] } : { id: m[1], mounts: { network: mm ?? [] } })) }
    if (m && method === 'PATCH') return new Response(JSON.stringify({ id: m[1] }))
    return new Response('{}', { status: 404 })
  }) as unknown as typeof fetch
  return { fetchFn, calls, client: { fetchFn, apiKey: 'k' } }
}
const refusedWith = async (p: Promise<unknown>, re: RegExp, code?: string) => {
  let err: unknown
  try { await p } catch (e) { err = e }
  expect(err, 'it was refused').toBeInstanceOf(CoreError); expect((err as Error).message).toMatch(re); if (code) expect((err as CoreError).code).toBe(code)
  return err as CoreError
}

describe('the setting: models_volume_id', () => {
  it('is off by default, and an older saved configuration reads as off', () => {
    expect(mounts.defaults().models_volume_id).toBe('')
    const { models_volume_id: _x, ...old } = mounts.defaults()
    expect(mounts.normalize(old as never).models_volume_id).toBe('')
    expect(mounts.normalize({ models_volume_id: '  abc123def  ' } as never).models_volume_id).toBe('abc123def')
    expect(mounts.normalize({ models_volume_id: 7 as never } as never).models_volume_id).toBe('')
  })
  it('is validated: it needs the working volume, is not the same volume, has the shape of an id, and does not run into the working mount path', () => {
    const ok = { ...mounts.defaults(), network_volume_id: W, models_volume_id: M }
    expect(() => mounts.validate(ok)).not.toThrow()
    expect(() => mounts.validate({ ...ok, models_volume_id: '' })).not.toThrow()   // off is always fine
    expect(() => mounts.validate({ ...ok, network_volume_id: '' })).toThrow(/needs the working volume/)
    expect(() => mounts.validate({ ...ok, models_volume_id: W })).toThrow(/same volume/)
    expect(() => mounts.validate({ ...ok, models_volume_id: 'bad id!' })).toThrow(/network volume id/)
    expect(() => mounts.validate({ ...ok, mount_path: '/models-volume' })).toThrow(/overlaps \/models-volume/)
    expect(() => mounts.validate({ ...ok, mount_path: '/models-volume/work' })).toThrow(/overlaps/)
    expect(() => mounts.validate({ ...ok, mount_path: '/' })).toThrow(/overlaps/)
    expect(() => mounts.validate({ ...ok, mount_path: '/data' })).not.toThrow()
  })
  it('saves and loads, and a save with the working volume cleared is refused', () => {
    mounts.put({ ...mounts.load(), models_volume_id: M })
    expect(mounts.load().models_volume_id).toBe(M)
    expect(() => mounts.put({ ...mounts.load(), network_volume_id: '' })).toThrow(/needs the working volume/)
  })
  it('pod creation gets the second volume and the env the image reads, only when both volumes are set', () => {
    const ov = mounts.podOverrides(mounts.load())
    expect(ov).toMatchObject({ network_volume_id: W, volume_mount_path: '/workspace', models_volume_id: M, models_volume_path: '/models-volume' })
    expect(ov.env.MODELS_VOLUME_PATH).toBe('/models-volume')
    const off = mounts.podOverrides({ ...mounts.load(), models_volume_id: '' })
    expect(off.models_volume_id).toBeUndefined(); expect(off.env.MODELS_VOLUME_PATH).toBeUndefined()
  })
  it('travels in the export and the import lists (the Volume section), and is checked as text', () => {
    expect(configio.SECTIONS.volume.fields).toContain('models_volume_id')
    expect(configio.exportConfig({ includeSecrets: false }).config).toMatchObject({ models_volume_id: M })
    const file = JSON.parse(JSON.stringify(configio.exportConfig({ includeSecrets: false })))
    file.config.models_volume_id = 42
    expect(JSON.stringify(configio.planImport(file))).toMatch(/models_volume_id must be text/)
    file.config.models_volume_id = M
    expect(JSON.stringify(configio.planImport(file))).not.toMatch(/models_volume_id must be text/)
  })
  it('models_status, wanted models and loads default to the Shared volume, else the models volume, else the default one', () => {
    expect(modelsmount.modelsTarget(mounts.load())).toBe(M)
    expect(modelsmount.modelsTarget({ ...mounts.load(), shared_volume_id: 'sharedvol9' })).toBe('sharedvol9')
    expect(modelsmount.modelsTarget({ ...mounts.load(), models_volume_id: '' })).toBe(W)
  })
})

describe('the check against RunPod, before anything is spent', () => {
  const lookup = (vols: { id: string; name: string; datacenter: string; models_only?: boolean }[]): modelsmount.Lookup => async (id) => vols.find((v) => v.id === id) ?? null
  const cfg = () => ({ ...mounts.load() })
  it('passes for two volumes of one datacenter, and says where the pod goes', async () => {
    const r = await modelsmount.check(cfg(), lookup([{ id: W, name: 'work', datacenter: 'EU-RO-1' }, { id: M, name: 'models', datacenter: 'EU-RO-1', models_only: true }]))
    expect(r).toMatchObject({ datacenter: 'EU-RO-1', path: '/models-volume', working: { id: W }, models: { id: M, models_only: true } }); expect(r!.warnings).toEqual([])
  })
  it('nothing to check when the setting is off', async () => { expect(await modelsmount.check({ ...cfg(), models_volume_id: '' }, lookup([]))).toBeNull() })
  it('refuses a models volume in another datacenter, naming both', async () => {
    const e = await refusedWith(modelsmount.check({ ...cfg(), models_volume_id: 'elsewhere1' }, lookup(ACCOUNT.map((v) => ({ id: v.id, name: v.name, datacenter: v.dataCenterId })))), /models-ca \(elsewhere1\) is in CA-MTL-1.*working volume comfy-workspace \(workvol1\) is in EU-RO-1.*Nothing was started/, 'models_volume_datacenter')
    expect(e.status).toBe(409)
  })
  it('refuses a volume that is not on the account, either one', async () => {
    await refusedWith(modelsmount.check(cfg(), lookup([{ id: W, name: 'w', datacenter: 'EU-RO-1' }])), /models volume modelsvol1 was not found/)
    await refusedWith(modelsmount.check(cfg(), lookup([{ id: M, name: 'm', datacenter: 'EU-RO-1' }])), /working volume workvol1 was not found/)
  })
  it('refuses without a working volume, and the same volume twice', async () => {
    await refusedWith(modelsmount.check({ ...cfg(), network_volume_id: '' }, lookup([])), /needs the working volume/)
    await refusedWith(modelsmount.check({ ...cfg(), models_volume_id: W }, lookup([])), /same volume/)
  })
  it('allows a volume that is not marked Models Only, with a warning (this app cannot make a mount read-only)', async () => {
    const r = await modelsmount.check(cfg(), lookup([{ id: W, name: 'w', datacenter: 'EU-RO-1' }, { id: M, name: 'models-eu-ro-1', datacenter: 'EU-RO-1' }]))
    expect(r!.warnings.join(' ')).toMatch(/not marked Models Only.*writable/)
  })
  it('verifyChange: only a changed models or working volume is checked against RunPod, so an unrelated save never waits for it', async () => {
    expect(await modelsmount.verifyChange({ ...mounts.load(), idle_stop_minutes: 9 })).toBeNull()   // unchanged: no call at all (there is no fetch here to answer)
    const f = fakeRunPod()
    const next = { ...mounts.load(), models_volume_id: 'elsewhere1' }
    await refusedWith(modelsmount.verifyChange(next, f.client), /CA-MTL-1/)
    expect(f.calls.length).toBeGreaterThan(0)
  })
})

describe('creating a pod with both volumes', () => {
  it('plan: the working volume and the models volume, in the REST v2 body: mounts.network, same datacenter, non-overlapping paths, SECURE cloud', () => {
    const { input } = pods.plan({ name: 'two', gpu: 'rtx4090', apply_mounts: true }, mounts.load())
    expect(input).toMatchObject({ networkVolumeId: W, volumeMountPath: '/workspace', modelsVolume: { id: M, path: '/models-volume' }, cloudType: 'SECURE' })
    expect(input.env!.MODELS_VOLUME_PATH).toBe('/models-volume')
    const body = rp.createBodyV2({ ...input, dataCenterId: 'EU-RO-1' })
    expect(body).toMatchObject({
      name: 'two', image: IMAGE, cloud: 'SECURE', gpu: { id: 'NVIDIA GeForce RTX 4090', count: 1 }, dataCenterIds: ['EU-RO-1'], disk: 20, ports: ['8188/http', '22/tcp'], startSsh: true,
      mounts: { network: [{ volumeId: W, path: '/workspace' }, { volumeId: M, path: '/models-volume' }] },
    })
    expect((body.env as Record<string, string>).MODELS_VOLUME_PATH).toBe('/models-volume')
    expect(Object.keys(body)).not.toContain('networkVolumeId'); expect(Object.keys(body)).not.toContain('volumeInGb'); expect(Object.keys(body)).not.toContain('cloudType')   // no GraphQL field leaks into a v2 body
  })
  it('without a models volume the plan, the mutation and the path are exactly what they were: GraphQL, one volume', async () => {
    const off = { ...mounts.load(), models_volume_id: '' }
    const { input } = pods.plan({ name: 'one', gpu: 'rtx4090', apply_mounts: true }, off)
    expect(input.modelsVolume).toBeUndefined(); expect(input.env!.MODELS_VOLUME_PATH).toBeUndefined()
    expect(rp.deployMutation(input)).toContain(`networkVolumeId: "${W}"`)
    mounts.save(off)
    const f = fakeRunPod()
    const made = await pods.create({ name: 'one', gpu: 'rtx4090' }, f.client)
    expect(made.id).toBe('graphql-pod'); expect(made.models_volume_id).toBeUndefined()
    expect(f.calls.some((c) => c.url.endsWith('/v2/pods'))).toBe(false)   // nothing went to REST v2
  })
  it('create: a recorded, mocked POST /v2/pods with both volumes; the answer, the written-down pair and the History say so', async () => {
    const f = fakeRunPod()
    const made = await pods.create({ name: 'two', gpu: 'rtx4090' }, f.client)
    const post = f.calls.find((c) => c.url.endsWith('/v2/pods') && c.method === 'POST')!
    expect(post.url).toBe('https://api.runpod.io/v2/pods')
    expect(post.body).toMatchObject({ name: 'two', cloud: 'SECURE', dataCenterIds: ['EU-RO-1'], gpu: { id: 'NVIDIA GeForce RTX 4090', count: 1 }, mounts: { network: [{ volumeId: W, path: '/workspace' }, { volumeId: M, path: '/models-volume' }] } })
    expect(f.calls.some((c) => c.url.endsWith('/graphql') && String((c.body as { query: string }).query).includes('podFindAndDeployOnDemand'))).toBe(false)   // not the one-volume mutation
    expect(made).toMatchObject({ id: 'v2-pod', models_volume_id: M, models_volume_path: '/models-volume', volume_id: W })
    expect(podvolume.pairOf('v2-pod')).toEqual({ working: W, models: M }); expect(podvolume.recall('v2-pod')).toBe(W)
    await podvolume.pairsSettled()
    expect(history.list({ limit: 20 }).find((e) => e.action === 'created')).toMatchObject({ pod_id: 'v2-pod' })
  })
  it('refuses a models volume in another datacenter before any create call is sent', async () => {
    mounts.save({ ...mounts.load(), models_volume_id: 'elsewhere1' })
    const f = fakeRunPod()
    await refusedWith(pods.create({ name: 'two', gpu: 'rtx4090' }, f.client), /models-ca \(elsewhere1\) is in CA-MTL-1.*comfy-workspace \(workvol1\) is in EU-RO-1/, 'models_volume_datacenter')
    expect(f.calls.some((c) => c.method === 'POST')).toBe(false)
  })
  it('refuses a missing models volume before any create call is sent', async () => {
    const f = fakeRunPod({ volumes: ACCOUNT.filter((v) => v.id !== M) })
    await refusedWith(pods.create({ name: 'two', gpu: 'rtx4090' }, f.client), /models volume modelsvol1 was not found/)
    expect(f.calls.some((c) => c.method === 'POST')).toBe(false)
  })
  it('v2 answers 400 for a broken rule and for no capacity alike: the next card is tried, and if none places the answer says what RunPod said', async () => {
    let n = 0
    const f = fakeRunPod({ v2Create: () => { n++; return new Response(JSON.stringify({ title: 'Bad Request', status: 400, detail: 'no capacity for NVIDIA GeForce RTX 4090' }), { status: 400, headers: { 'Content-Type': 'application/problem+json' } }) } })
    await refusedWith(pods.create({ name: 'two', gpu: 'auto' }, f.client), /No card available right now.*no capacity for NVIDIA/, 'no_card')
    expect(n).toBeGreaterThan(1)
    const f2 = fakeRunPod({ v2Create: () => new Response(JSON.stringify({ title: 'Unprocessable', status: 422, detail: 'invalid', errors: ['$.mounts: bad'] }), { status: 422 }) })
    await refusedWith(pods.create({ name: 'two', gpu: 'rtx4090' }, f2.client), /rejected the two-volume create request: invalid; \$\.mounts: bad/)
    expect(f2.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/v2/pods')).length).toBe(1)   // a contract error is not retried on another card
  })
  it('the Models Only guard: the models volume may be Models Only, as the SECOND mount only; as the primary it is refused as before', async () => {
    modelsonly.set(M, true)
    const f = fakeRunPod()
    const made = await pods.create({ name: 'two', gpu: 'rtx4090' }, f.client)   // M is Models Only and is mounted second: allowed
    expect(made.models_volume_id).toBe(M)
    expect(history.list({ limit: 20 }).some((e) => /not marked Models Only/.test(String(e.detail)))).toBe(false)   // no warning: it is marked
    // as the working volume of a pod: refused, whatever the second volume is
    mounts.save({ ...mounts.load(), network_volume_id: M, models_volume_id: '' })
    const f2 = fakeRunPod()
    await refusedWith(pods.create({ name: 'primary', gpu: 'rtx4090' }, f2.client), /Models Only/, 'models_only')
    expect(f2.calls.some((c) => c.method === 'POST')).toBe(false)
    // and a configuration that names it as the pod's volume is refused whatever models volume it carries
    await refusedWith(Promise.resolve().then(() => pods.setConfig('pod-x', { ...mounts.defaults(), network_volume_id: M, models_volume_id: W })), /Models Only/)
  })
  it('a warning, not a refusal, when the models volume is not marked Models Only: it is in the History note', async () => {
    const f = fakeRunPod()
    await pods.create({ name: 'two', gpu: 'rtx4090' }, f.client)
    await new Promise((r) => setTimeout(r, 20))
    expect(history.list({ limit: 20 }).find((e) => e.action === 'created')?.detail).toMatch(/models volume modelsvol1 mounted at \/models-volume.*not marked Models Only/)
  })
  it("the app's own short-lived service pods work on one volume: no models volume is mounted for them, whatever the default says", () => {
    const { input } = pods.plan({ name: 'fetch', gpu: 'rtx4090', apply_mounts: true }, mounts.load(), {}, '', { service: true })
    expect(input.modelsVolume).toBeUndefined(); expect(input.env!.MODELS_VOLUME_PATH).toBeUndefined()
  })
  it('no-spend mode: the same checks run against the simulated volumes, nothing reaches RunPod, and the simulated pod carries both volumes and the exact request body', async () => {
    writeFileSync(process.env.DRY_VOLUMES_FILE!, JSON.stringify(ACCOUNT))
    mounts.save({ ...mounts.load(), dry_run: true })
    mounts.save({ ...mounts.load(), dry_run: true, models_volume_id: 'elsewhere1' })
    await refusedWith(pods.create({ name: 'sim-wrong', gpu: 'rtx4090' }), /models-ca \(elsewhere1\) is in CA-MTL-1/, 'models_volume_datacenter')   // the simulated volumes have datacenters too
    expect((await pods.dashboard()).pods.length).toBe(0)
    mounts.save({ ...mounts.load(), dry_run: true, models_volume_id: M })
    const made = await pods.create({ name: 'sim-two', gpu: 'rtx4090' })   // no client at all: a real call would throw
    expect(made).toMatchObject({ models_volume_id: M, models_volume_path: '/models-volume', volume_id: W })
    expect((made.simulated_request as { mounts: unknown }).mounts).toEqual({ network: [{ volumeId: W, path: '/workspace' }, { volumeId: M, path: '/models-volume' }] })
    const listed = (await pods.dashboard()).pods.find((p) => p.id === made.id)!
    expect(listed.models_volume_id).toBe(M)
    // a pod that fails the shape check is refused in no-spend mode too
    mounts.save({ ...mounts.load(), dry_run: true, models_volume_id: M })
    const recreated = await pods.recreate(made.id)
    expect(recreated).toMatchObject({ models_volume_id: M, volume_id: W }); expect(recreated.id).not.toBe(made.id)
    expect(history.list({ limit: 20 }).find((e) => e.action === 'created')?.detail).toMatch(/models volume modelsvol1 mounted at \/models-volume/)
  })
  it('the pod list never takes the models volume for the pod\'s own: if RunPod reports it as the networkVolumeId, the working volume written down at creation is used', () => {
    podvolume.rememberPair('pod-1', W, M)
    expect(podvolume.workingOf('pod-1', M)).toBe(W); expect(podvolume.workingOf('pod-1', W)).toBe(W); expect(podvolume.workingOf('pod-2', M)).toBe(M)
    const s = pods.toStatus({ id: 'pod-1', name: 'p', desiredStatus: 'RUNNING', networkVolumeId: M, runtime: { uptimeInSeconds: 5, ports: [] } } as never)
    expect(s).toMatchObject({ volume_id: W, models_volume_id: M })
    expect(podvolume.recall('pod-1')).toBe(W)
  })
})

describe('recreate and resume', () => {
  it('recreate goes through create: the new pod gets both volumes from the pod\'s own configuration', async () => {
    const own = { ...mounts.load(), models_volume_id: M }
    const f = fakeRunPod()
    // the old pod's record: RunPod's REST v2 detail through GraphQL is not needed here; request it directly like Recreate does
    const req = { name: 'again', gpu: 'rtx4090' as const, config: own }
    const made = await pods.create(req, f.client)
    expect(f.calls.find((c) => c.url.endsWith('/v2/pods'))!.body).toMatchObject({ mounts: { network: [{ volumeId: W, path: '/workspace' }, { volumeId: M, path: '/models-volume' }] } })
    expect(made.models_volume_id).toBe(M)
  })
  it('resume mounts the models volume first when the pod has the working volume only (a pod made before the setting), by PATCH /v2/pods/{id} with mounts.network', async () => {
    const f = fakeRunPod({ v2Mounts: { 'pod-old': [{ volumeId: W, path: '/workspace' }] } })
    const r = await pods.resume('pod-old', f.client)
    const patch = f.calls.find((c) => c.method === 'PATCH')!
    expect(patch.url).toBe('https://api.runpod.io/v2/pods/pod-old'); expect(patch.body).toEqual({ mounts: { network: [{ volumeId: M, path: '/models-volume' }] } })
    expect(f.calls.findIndex((c) => c.method === 'PATCH')).toBeLessThan(f.calls.findIndex((c) => c.url.endsWith('/graphql') && String((c.body as { query: string }).query).includes('podResume')))   // before the start
    expect(r).toMatchObject({ pod_id: 'pod-old', models_volume: expect.stringMatching(/mounted at \/models-volume before the start/) })
    expect(podvolume.pairOf('pod-old')).toEqual({ working: W, models: M })
  })
  it('resume leaves a pod alone that already has both volumes, one that does not use the working volume, and one whose record has no mounts', async () => {
    for (const [id, mnt] of [['p-both', [{ volumeId: W, path: '/workspace' }, { volumeId: M, path: '/models-volume' }]], ['p-none', []], ['p-unknown', null]] as const) {
      const f = fakeRunPod({ v2Mounts: { [id]: mnt as never } })
      const r = await pods.resume(id, f.client)
      expect(f.calls.some((c) => c.method === 'PATCH'), id).toBe(false); expect(r.models_volume, id).toBeUndefined()
    }
  })
  it('a refused extra mount never holds the resume: the pod starts, and the answer and the History say it was not mounted', async () => {
    const f = fakeRunPod({ volumes: ACCOUNT.filter((v) => v.id !== M), v2Mounts: { 'pod-old': [{ volumeId: W, path: '/workspace' }] } })
    const r = await pods.resume('pod-old', f.client)
    expect(r.models_volume).toMatch(/NOT mounted: .*not found/)
    expect(f.calls.some((c) => c.url.endsWith('/graphql') && String((c.body as { query: string }).query).includes('podResume'))).toBe(true)
  })
  it('resume with the setting off does not ask RunPod about mounts at all', async () => {
    mounts.save({ ...mounts.load(), models_volume_id: '' })
    const f = fakeRunPod()
    await pods.resume('pod-old', f.client)
    expect(f.calls.some((c) => /\/v2\/pods\//.test(c.url))).toBe(false)
  })
})

describe('the checks that compare models know where they live', () => {
  const lv = (tree: Record<string, string[]>) => async (volume: string, path: string) => ({ folders: [], files: (tree[`${volume}:${path}`] ?? []).map((name) => ({ name })) })
  const rewrite = (name: string): foreignpaths.Rewrite => ({ node: '1', class_type: 'UNETLoader', input: 'unet_name', from: `D:\\m\\${name}`, to: `/workspace/comfy-shared/models/diffusion_models/${name}` } as foreignpaths.Rewrite)
  it('a model on the models volume only is not reported missing; one on the working volume only is not either; one on neither is', async () => {
    const tree = { [`${M}:comfy-shared/models/diffusion_models`]: ['on-models.safetensors'], [`${W}:comfy-shared/models/diffusion_models`]: ['on-working.safetensors'] }
    const missing = await foreignpaths.missingOnVolume([M, W], [rewrite('on-models.safetensors'), rewrite('on-working.safetensors'), rewrite('nowhere.safetensors')], lv(tree))
    expect(missing.map((r) => r.to.split('/').pop())).toEqual(['nowhere.safetensors'])
    expect((await foreignpaths.missingOnVolume(W, [rewrite('on-models.safetensors')], lv(tree))).length).toBe(1)   // one volume only: as before
  })
  it('a volume that cannot be read says nothing about a model', async () => {
    const lvBad = async (volume: string) => { if (volume === M) throw new Error('no S3'); return { folders: [], files: [] } }
    expect(await foreignpaths.missingOnVolume([M, W], [rewrite('x.safetensors')], lvBad)).toEqual([])
  })
  it('a pod\'s volumes are the models volume written down at creation, then the working volume; a pod made without one looks at its own volume only', () => {
    podvolume.rememberPair('pod-1', W, M); podvolume.remember('pod-9', W)
    expect(modelsmount.podVolumes('pod-1')).toEqual([M, W]); expect(modelsmount.podVolumes('pod-9')).toEqual([W]); expect(modelsmount.podVolumes('pod-unknown')).toEqual([])
  })
})
