// docs/ADR-097: Models Only volumes. A volume a person marks holds model files and nothing else: it is never a destination, nothing is deleted from it, and it can still be read,
// fetched onto and grown. Every refusal here is an entry point that could otherwise write to, or delete from, such a volume. No real RunPod, no real S3: fakes only.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as autosyncstore from '../src/autosyncstore.js'
import * as autosync from '../src/autosync.js'
import * as configio from '../src/configio.js'
import * as depthcleanup from '../src/depthcleanup.js'
import * as emptyfiles from '../src/emptyfiles.js'
import { CoreError } from '../src/errors.js'
import * as history from '../src/history.js'
import * as modelsonly from '../src/modelsonly.js'
import * as mounts from '../src/mounts.js'
import { modelsOnlyFile } from '../src/paths.js'
import * as podconfigs from '../src/podconfigs.js'
import * as podpull from '../src/podpull.js'
import * as podvolume from '../src/podvolume.js'
import * as pods from '../src/pods.js'
import * as preflight from '../src/preflight.js'
import * as queue from '../src/queue.js'
import * as renders from '../src/renders.js'
import * as runflows from '../src/runflows.js'
import { resetVolumeApi } from '../src/runpod.js'
import * as storage from '../src/storage.js'
import * as syncrules from '../src/syncrules.js'
import * as syncrun from '../src/syncrun.js'
import * as volumeround from '../src/volumeround.js'
import * as volumes from '../src/volumes.js'
import { scratch } from './helpers.js'

const ROUND = 'brynley-comfy-2026-10-20'
const M = 'modelsvol1'      // the Models Only volume
const W = 'workvol1'        // an ordinary one
let dir = ''
beforeEach(() => {
  dir = scratch(); resetVolumeApi()
  process.env.HISTORY_FILE = join(dir, 'history.jsonl'); process.env.QUEUE_FILE = join(dir, 'queue.json')
  process.env.AUTOSYNC_FILE = join(dir, 'autosync.json'); process.env.AUTOSYNC_STATE_FILE = join(dir, 'autosync-state.json'); process.env.AUTOSYNC_MANIFEST_FILE = join(dir, 'autosync-manifest.json')
  process.env.POD_CONFIGS_FILE = join(dir, 'pod-configs.json'); process.env.POD_NAMES_FILE = join(dir, 'pod-names.json'); process.env.POD_ROUNDS_FILE = join(dir, 'pod-rounds.json')
  process.env.SYNC_RULES_FILE = join(dir, 'sync-rules.json'); process.env.STORAGE_ADAPTERS_FILE = join(dir, 'storage-adapters.json')
  process.env.DRY_VOLUMES_FILE = join(dir, 'dry-volumes.json'); process.env.DRY_PODS_FILE = join(dir, 'dry-pods.json')
  const cfg = mounts.defaults(); cfg.network_volume_id = W; cfg.data_center_id = 'EU-RO-1'; mounts.save(cfg)
  podvolume.reset()
})
afterEach(() => { for (const k of ['AUTOSYNC_FILE', 'AUTOSYNC_STATE_FILE', 'AUTOSYNC_MANIFEST_FILE', 'POD_CONFIGS_FILE', 'POD_NAMES_FILE', 'POD_ROUNDS_FILE', 'SYNC_RULES_FILE', 'STORAGE_ADAPTERS_FILE', 'DRY_VOLUMES_FILE', 'DRY_PODS_FILE']) delete process.env[k]; autosync.reset(); queue.reset(); queue.forget() })

/** The refusal every entry point gives: the 409 with the code a caller can act on, naming Models Only. */
const refused = async (p: Promise<unknown> | (() => unknown), re: RegExp = /Models Only/) => {
  let err: unknown
  try { await (typeof p === 'function' ? p() : p) } catch (e) { err = e }
  expect(err, 'it was refused').toBeInstanceOf(CoreError)
  expect((err as CoreError).code).toBe('models_only'); expect((err as CoreError).status).toBe(409)
  expect((err as Error).message).toMatch(re)
  return err as CoreError
}
/** Whatever it did instead, it was not this refusal. */
const notRefused = async (p: Promise<unknown>) => { try { await p } catch (e) { expect((e as Error).message).not.toMatch(/Models Only/) } }
const events = () => history.list({ limit: 500 })

describe('the mark: its own small file', () => {
  it('nothing is marked when there is no file, and nothing is damaged', () => {
    expect(modelsonly.read()).toMatchObject({ ids: [], damaged: false, error: null })
    expect(modelsonly.is(M)).toBe(false); expect(modelsonly.ids()).toEqual([])
    expect(existsSync(modelsOnlyFile())).toBe(false)
  })
  it('lives in the config folder as models-only.json, mode 0600, with a second copy beside it', () => {
    expect(modelsOnlyFile()).toBe(join(dir, 'models-only.json'))
    modelsonly.set(M, true)
    expect(JSON.parse(readFileSync(modelsOnlyFile(), 'utf8'))).toEqual({ version: 1, volumes: [M] })
    expect(statSync(modelsOnlyFile()).mode & 0o777).toBe(0o600)
    expect(statSync(`${modelsOnlyFile()}.bak`).mode & 0o777).toBe(0o600)
    expect(modelsonly.is(M)).toBe(true); expect(modelsonly.is(W)).toBe(false); expect(modelsonly.is('')).toBe(false); expect(modelsonly.is(undefined)).toBe(false)
  })
  it('marks several volumes, each once, and unmarks one without touching the others; unmarking what is not marked is harmless', () => {
    modelsonly.set(M, true); modelsonly.set('modelsvol2', true); modelsonly.set(M, true)
    expect(modelsonly.ids()).toEqual([M, 'modelsvol2'])
    modelsonly.set(M, false)
    expect(modelsonly.ids()).toEqual(['modelsvol2'])
    modelsonly.set(W, false)
    expect(modelsonly.ids()).toEqual(['modelsvol2'])
  })
  it('refuses what is not a volume id or not on/off, and writes nothing then', () => {
    for (const id of ['', 'a', 'x y', '../x', 'a/b', 42, null, undefined]) expect(() => modelsonly.set(id, true)).toThrow(/Which volume/)
    for (const on of ['yes', 1, null, undefined]) expect(() => modelsonly.set(M, on)).toThrow(/on or off/)
    expect(existsSync(modelsOnlyFile())).toBe(false)
  })
  it('is read fresh every time, so another process (the MCP server) sees a change at once', () => {
    expect(modelsonly.is(M)).toBe(false)
    writeFileSync(modelsOnlyFile(), JSON.stringify({ version: 1, volumes: [M] }))   // as another process would
    expect(modelsonly.is(M)).toBe(true)
  })
  it('a damaged file does not throw: the second copy is used and the damage is said', () => {
    modelsonly.set(M, true)
    writeFileSync(modelsOnlyFile(), '{ not json')
    const s = modelsonly.read()
    expect(s).toMatchObject({ ids: [M], damaged: true }); expect(s.error).toMatch(/not a version 1 list.*last good copy/)
    expect(modelsonly.is(M)).toBe(true)
  })
  it('wrong shapes count as damaged: another version, not a list, a bad id inside it, an empty file, binary, a folder in its place', () => {
    modelsonly.set(M, true)
    for (const text of [JSON.stringify({ version: 2, volumes: [M] }), JSON.stringify({ version: 1, volumes: M }), JSON.stringify({ version: 1, volumes: [M, '../x'] }), JSON.stringify({ version: 1, volumes: [M, 5] }), JSON.stringify([M]), 'null', '', '\u0000\u0001\u0002', '"x"']) {
      writeFileSync(modelsOnlyFile(), text)
      expect(modelsonly.read(), text).toMatchObject({ ids: [M], damaged: true })
    }
  })
  it('a file that cannot be read at all falls back the same way', () => {
    modelsonly.set(M, true)
    rmFile(modelsOnlyFile()); mkdirSync(modelsOnlyFile())   // a folder where the file was: reading it fails
    expect(modelsonly.read()).toMatchObject({ ids: [M], damaged: true })
  })
  it('a deleted main file does not unmark anything while its copy is there', () => {
    modelsonly.set(M, true)
    rmFile(modelsOnlyFile())
    expect(modelsonly.read()).toMatchObject({ ids: [M], damaged: false })
    modelsonly.set('modelsvol2', true)   // the next change writes the main file again
    expect(modelsonly.ids().sort()).toEqual([M, 'modelsvol2'])
  })
  it('with the copy damaged too it falls back to what this process last read, then to nothing, and never throws', async () => {
    modelsonly.set(M, true)
    writeFileSync(modelsOnlyFile(), 'junk'); writeFileSync(`${modelsOnlyFile()}.bak`, 'junk')
    expect(modelsonly.read()).toMatchObject({ ids: [M], damaged: true })   // this process knew it
    vi.resetModules()
    const fresh = await import('../src/modelsonly.js')                     // a process that never read a good file
    expect(fresh.read()).toMatchObject({ ids: [], damaged: true }); expect(fresh.read().error).toMatch(/no volume is marked Models Only until/)
    expect(fresh.is(M)).toBe(false)
    expect(() => fresh.awsRefusal(['s3', 'rm', `s3://${M}/x`])).not.toThrow()
  })
  it('a later set repairs a damaged file', () => {
    modelsonly.set(M, true); writeFileSync(modelsOnlyFile(), 'junk')
    modelsonly.set(W, true)
    expect(modelsonly.read()).toMatchObject({ ids: [M, W], damaged: false })
  })
  it('the configuration cannot change it: a save, an import and a reset leave the file as it was', () => {
    modelsonly.set(M, true)
    const before = readFileSync(modelsOnlyFile(), 'utf8')
    const cfg = mounts.load(); cfg.idle_stop_minutes = 77; mounts.put(cfg)
    mounts.save({ ...mounts.defaults(), network_volume_id: W })
    const file = configio.exportConfig({ appVersion: '9.9.9' })
    expect(JSON.stringify(file)).not.toContain('models-only'); expect(JSON.stringify(file)).not.toContain(M)
    configio.applyImport(file, { sections: configio.SECTION_KEYS as string[] })
    mounts.reset()
    expect(readFileSync(modelsOnlyFile(), 'utf8')).toBe(before)
    expect(modelsonly.ids()).toEqual([M])
  })
  it('knows its own files, links and capitals included, so no tool writes them', () => {
    modelsonly.set(M, true)
    expect(modelsonly.isMarkFile(modelsOnlyFile())).toBe(true)
    expect(modelsonly.isMarkFile(`${modelsOnlyFile()}.bak`)).toBe(true)
    expect(modelsonly.isMarkFile(join(dir, 'x', '..', 'models-only.json'))).toBe(true)
    expect(modelsonly.isMarkFile(join(dir, 'Models-Only.JSON'))).toBe(true)
    symlinkSync(modelsOnlyFile(), join(dir, 'link.json')); expect(modelsonly.isMarkFile(join(dir, 'link.json'))).toBe(true)
    expect(modelsonly.isMarkFile(join(dir, 'export.json'))).toBe(false); expect(modelsonly.isMarkFile(join(dir, 'sub', 'models-only.json'))).toBe(false)
  })
  it('usable() skips a Models Only volume: the first of the candidates that is not one', () => {
    modelsonly.set(M, true)
    expect(modelsonly.usable(M, W)).toBe(W); expect(modelsonly.usable(M)).toBe(''); expect(modelsonly.usable('', undefined, null, W)).toBe(W); expect(modelsonly.usable(W, M)).toBe(W)
  })
})
const rmFile = (f: string) => rmSync(f, { force: true, recursive: true })

// ----- the volumes list, the switch, the default -----
const vf = (vols: unknown[], pods: unknown[] = []) => (async (url: string, init?: RequestInit) => {
  if (url.includes('/v1/networkvolumes') && (!init?.method || init.method === 'GET')) return new Response(JSON.stringify(vols))
  if (url.includes('/v1/networkvolumes') && init?.method === 'PATCH') return new Response(JSON.stringify({}), { status: 200 })
  if (url.includes('/v1/networkvolumes') && init?.method === 'DELETE') return new Response('', { status: 200 })
  if (url.includes('/graphql')) return new Response(JSON.stringify({ data: { myself: { pods } } }))
  return new Response('', { status: 404 })
}) as unknown as typeof fetch
const ACCOUNT = [{ id: W, name: 'work', size: 120, dataCenterId: 'EU-RO-1' }, { id: M, name: 'models-eu-ro-1', size: 650, dataCenterId: 'EU-RO-1' }, { id: 'other123', name: 'scratch', size: 50, dataCenterId: 'CA-MTL-1' }]
const live = { fetchFn: vf(ACCOUNT), apiKey: 'k' }

describe('the volume list and the switch', () => {
  it('lists models_only on every volume', async () => {
    modelsonly.set(M, true)
    const list = await volumes.list(live)
    expect(Object.fromEntries(list.map((v) => [v.id, v.models_only]))).toEqual({ [W]: false, [M]: true, other123: false })
  })
  it('the window marks and unmarks, and the History says so', async () => {
    const v = await volumes.setModelsOnly(M, true, live)
    expect(v).toMatchObject({ id: M, models_only: true }); expect(modelsonly.is(M)).toBe(true)
    expect(events().some((e) => e.action === 'marked Models Only' && e.what === 'models-eu-ro-1')).toBe(true)
    await volumes.setModelsOnly(M, true, live)   // again: nothing new is said
    expect(events().filter((e) => e.action === 'marked Models Only')).toHaveLength(1)
    expect((await volumes.setModelsOnly(M, false, live)).models_only).toBe(false); expect(modelsonly.is(M)).toBe(false)
    expect(events().some((e) => e.action === 'no longer Models Only')).toBe(true)
  })
  it('refuses the default volume (every output goes there), an unknown volume, and a non-boolean', async () => {
    await expect(volumes.setModelsOnly(W, true, live)).rejects.toThrow(/Default Configuration's volume.*another default volume first/)
    await expect(volumes.setModelsOnly('nonesuch1', true, live)).rejects.toThrow(/No network volume nonesuch1/)
    await expect(volumes.setModelsOnly(M, 'yes' as never, live)).rejects.toThrow(/on or off/)
    expect(modelsonly.ids()).toEqual([])
    await volumes.setModelsOnly(W, false, live)   // clearing is always allowed
  })
  it('writes only its own file: the configuration, with its other blocks, is as it was', async () => {
    const cfg = mounts.load(); cfg.idle_stop_minutes = 61; cfg.shared_volume_id = 'other123'; mounts.save(cfg)
    const before = readFileSync(join(dir, 'mounts.json'), 'utf8')
    await volumes.setModelsOnly(M, true, live)
    expect(readFileSync(join(dir, 'mounts.json'), 'utf8')).toBe(before)
  })
  it('Delete Volume is refused, with the volume still on the account; another volume can still be deleted; growing is allowed', async () => {
    modelsonly.set(M, true)
    const err = await refused(volumes.remove(M, live), /models-eu-ro-1 \(modelsvol1\) is a Models Only volume: Delete Volume is refused.*made larger/)
    expect(err.message).not.toMatch(/attached|Shared/)
    expect((await volumes.list(live)).map((v) => v.id)).toContain(M)
    expect(await volumes.remove('other123', live)).toMatchObject({ removed: 'other123' })
    const grown = vi.fn(async () => undefined)
    const f = vf(ACCOUNT); const g = (async (url: string, init?: RequestInit) => { if (init?.method === 'PATCH') await grown(); return (f as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init) }) as unknown as typeof fetch
    expect((await volumes.resize(M, 700, { fetchFn: g, apiKey: 'k' })).id).toBe(M)
    expect(grown).toHaveBeenCalledTimes(1)
  })
  it('it is refused as the default volume, by the switch, by the configuration and by Use As Default', async () => {
    modelsonly.set(M, true)
    await refused(volumes.useAsDefault(M, live), /making it the default volume/)
    await refused(() => mounts.put({ ...mounts.load(), network_volume_id: M }), /making it the default volume/)
    await refused(() => mounts.put({ ...mounts.load(), network_volume_id: M }, { quiet: true }))
    expect(mounts.load().network_volume_id).toBe(W)
    mounts.put({ ...mounts.load(), idle_stop_minutes: 44 })   // a save that leaves the volume alone is fine
    expect(mounts.load().idle_stop_minutes).toBe(44)
  })
  it('a configuration that already names it (marked afterwards, or by an older file) can still be saved: only a CHANGE to it is refused', () => {
    const cfg = mounts.load(); cfg.network_volume_id = M; mounts.save(cfg)
    modelsonly.set(M, true)
    mounts.put({ ...mounts.load(), idle_stop_minutes: 33 })
    expect(mounts.load()).toMatchObject({ network_volume_id: M, idle_stop_minutes: 33 })
  })
  it('the volume info an MCP client reads carries the flag only when it is set', async () => {
    modelsonly.set(M, true)
    const one = (async (url: string) => new Response(JSON.stringify(ACCOUNT.find((v) => url.includes(v.id)) ?? ACCOUNT[0]))) as unknown as typeof fetch
    const client = { fetchFn: one, apiKey: 'k' }
    expect(await pods.volumeInfo(M, client)).toMatchObject({ id: M, models_only: true })
    expect((await pods.volumeInfo(W, client))!.models_only).toBeUndefined()
  })
  it('no-spend mode marks and refuses the same way', async () => {
    const cfg = mounts.load(); cfg.dry_run = true; mounts.save(cfg)
    const a = await volumes.create({ name: 'models-sim', size_gb: 100, datacenter: 'EU-RO-1' })
    const b = await volumes.create({ name: 'work-sim', size_gb: 100, datacenter: 'EU-RO-1' })
    await volumes.setModelsOnly(a.id, true)
    expect((await volumes.list()).find((v) => v.id === a.id)!.models_only).toBe(true)
    await refused(volumes.remove(a.id)); expect(await volumes.remove(b.id)).toMatchObject({ removed: b.id })
    expect((await volumes.resize(a.id, 200)).size_gb).toBe(200)
  })
})

// ----- never a destination -----
describe('never a destination', () => {
  beforeEach(() => { modelsonly.set(M, true) })

  it('a Copy To Volume rule is refused with the reason (nothing else is built for a volume either)', async () => {
    await storage.save({ id: 'wasabi', bucket: 'b-bucket', region: 'us-east-1', access_key_id: 'WASABIKEY12345678', secret_access_key: 'wasabisecretwasabisecret1234', enabled: true })
    expect(() => syncrules.set(W, 'generated', [{ type: 'volume', id: M }])).toThrow(/modelsvol1 is a Models Only volume: it is for model files and nothing else, so a Copy To Volume rule cannot target it/)
    expect(() => syncrules.set('*', 'published', [{ type: 'volume', id: M }])).toThrow(/Models Only/)
    expect(() => syncrules.set(W, 'approved', [{ type: 'volume', id: W }])).toThrow(/Not built yet/)
    expect(syncrules.get(W).rules.generated).toEqual([])
  })
  it('a push to it is refused: the sync window, MCP sync, an auto sync, the sync before a run', async () => {
    const push = { direction: 'push' as const }
    expect(() => syncrun.planFor({ ...push, pod_id: `volume:${M}` })).toThrow(/Models Only/)
    await refused(syncrun.countFor({ ...push, pod_id: `volume:${M}` }))
    await refused(syncrun.run({ ...push, pod_id: `volume:${M}` }, () => {}, new AbortController().signal))
    await refused(syncrun.run({ ...push, pod_id: `volume:${M}`, paths: ['models/a.safetensors'], trigger: 'auto-sync:push' }, () => {}, new AbortController().signal))
    await refused(syncrun.run({ ...push, pod_id: `volume:${M}`, delete_excluded: true, exclude: ['x/'] }, () => {}, new AbortController().signal))
    podvolume.remember('pod-on-models', M)   // a pod whose volume was last seen as the Models Only one
    expect(() => syncrun.planFor({ ...push, pod_id: 'pod-on-models' })).toThrow(/Models Only/)
    expect(syncrun.volumeIdFor('pod-on-models')).toBe(M)
  })
  it('a push to any other volume is not touched by this', () => {
    expect(() => syncrun.planFor({ direction: 'push', pod_id: `volume:${W}` })).not.toThrow(/Models Only/)
    expect(() => syncrun.planFor({ direction: 'push', pod_id: 'pod-elsewhere' })).not.toThrow(/Models Only/)
  })
  it('pulling FROM it is not a push: the guard leaves a pull alone', () => {
    expect(() => syncrun.planFor({ direction: 'pull', pod_id: `volume:${M}` })).not.toThrow(/Models Only/)
  })
  it('Auto Sync push cannot be set on it', () => {
    expect(() => autosyncstore.setVolume(M, { enabled: true, push: true, approved_by: 'Lucas' })).toThrow(/Models Only.*Auto Sync push/)
    expect(() => autosync.setVolumeSettings(M, { push: true })).toThrow(/Models Only/)
    expect(autosyncstore.getVolume(M).push).toBe(false)
    expect(autosyncstore.setVolume(W, { enabled: true, push: true, approved_by: 'Lucas' })).toMatchObject({ enabled: true, push: true })
  })
  it('a push left on in an imported file cannot be switched on afterwards', () => {
    writeFileSync(process.env.AUTOSYNC_FILE!, JSON.stringify({ [`volume:${M}`]: { enabled: false, pull: true, push: true, folders: true, approved_by: '' } }))
    expect(() => autosyncstore.setVolume(M, { enabled: true, approved_by: 'Lucas' })).toThrow(/Models Only/)
  })
  it('an import to it is refused, planned or queued, with a round or from a volume, one or several', async () => {
    const by = { approved_by: 'Lucas' }
    await refused(queue.importRound(ROUND, { ...by, volume_id: M }), /an import/)
    await refused(queue.importRound(ROUND, { ...by, source: 'volume', volume_id: M }))
    await refused(queue.importRounds([{ round: ROUND }], { ...by, volume_id: M }))
    await refused(queue.importRounds([{ round: ROUND }], { ...by, source: 'volume', volume_id: M }))
    await refused(queue.planImport(ROUND, { volume_id: M }))
    await refused(queue.planVolumeImport(ROUND, { volume_id: M }))
    expect(queue.list().imports).toEqual([])
  })
  it('an import with no volume named goes to the default, never to a Models Only Shared volume', () => {
    const cfg = mounts.load(); cfg.shared_volume_id = M; mounts.save(cfg)
    expect(volumeround.defaultVolumeId()).toBe(W)
    cfg.network_volume_id = ''; mounts.save(cfg)
    expect(volumeround.defaultVolumeId()).toBe('')
  })
  it('a pod cannot be made on it: by its own configuration, by setting one, or by a configuration that names it', async () => {
    const cfg = mounts.load(); cfg.dry_run = true; mounts.save(cfg)
    const own = { ...mounts.defaults(), network_volume_id: M, data_center_id: 'EU-RO-1', apply_by_default: true }
    await refused(pods.create({ name: 'p1', config: own, apply_mounts: true }), /creating a pod on it/)
    await refused(pods.create({ name: 'p1b', config: own, apply_mounts: true, service: true, internal: { service: true } } as never), /creating a pod on it/)   // no request field opens the way the app's own service pods use
    await refused(() => pods.setConfig('pod-x', own), /a pod configuration naming it/)
    await refused(() => podconfigs.set('pod-x', own as mounts.MountsConfig))
    expect(podconfigs.get('pod-x')).toBeNull()
    await notRefused(pods.create({ name: 'p2', config: { ...own, network_volume_id: W }, apply_mounts: true }))   // another volume is fine
    await refused(pods.create({ name: 'p3', config: own, apply_mounts: false }), /a pod configuration naming it/)   // its own configuration would keep naming it
  })
  it('workflows and renders do not run on a pod that is on it', async () => {
    podvolume.remember('pod-m', M)
    await refused(runflows.run('pod-m', ['r/a/a.json']), /running workflows/)
    await refused(renders.start({ pod_id: 'pod-m', items: [] } as never), /rendering on this pod/)
    const own = { ...mounts.defaults(), network_volume_id: M }
    writeFileSync(process.env.POD_CONFIGS_FILE!, JSON.stringify({ 'pod-n': own }))   // an older record that names it
    await refused(runflows.run('pod-n', ['r/a/a.json']), /running workflows/)
  })
  it('a round is not pulled, removed or placed on it', async () => {
    await refused(podpull.pull(ROUND, { volumeId: M }), /pulling a round/)
    const pod = { id: 'pm1', name: 'on-models', networkVolumeId: M, runtime: { uptimeInSeconds: 5 } }
    const fetchFn = (async () => new Response(JSON.stringify({ data: { pod, myself: { pods: [pod] } } }))) as unknown as typeof fetch
    await refused(podpull.placeRound(ROUND, { pod_id: 'pm1', dry_run: false }, { client: { fetchFn, apiKey: 'k' } }), /placing a round/)
    await refused(podpull.remove(ROUND, { volumeId: M }), /deleting a round/)
  })
  it('cloning onto it is refused before anything is made or spent; cloning FROM it is not', async () => {
    await refused(podpull.cloneVolume(W, { approved_by: 'Lucas', to_volume_id: M }), /cloning another volume onto it/)
    await refused(podpull.cloneVolume('another12', { approved_by: 'Lucas', to_volume_id: M }))
    await expect(podpull.cloneVolume(M, { approved_by: '' , to_volume_id: W })).rejects.toThrow(/needs a name/)   // the source passes the guard; this is the next rule
    await notRefused(podpull.cloneVolume(M, { to_volume_id: W }))
  })
  it('the app\'s own small files are not written to it', async () => {
    await refused(podpull.writeVolumeText(M, 'comfy-shared/x.yaml', 'a: 1'), /writing a file/)
  })
})

// ----- never deleted -----
// v1.11.14: no standing Auto Sync pull from it (the window's "Pull from {volume}"); a one-off read of it stays.
describe('never pulled from by Auto Sync', () => {
  beforeEach(() => { modelsonly.set(M, true) })
  it('enabling a pull on it is refused with the words, from the store, the controller and the MCP path (setVolumeSettings); nothing is written', () => {
    const re = /Models Only: nothing is pulled from it/
    const was = existsSync(process.env.AUTOSYNC_FILE!) ? readFileSync(process.env.AUTOSYNC_FILE!, 'utf8') : ''
    expect(() => autosyncstore.setVolume(M, { enabled: true, pull: true, approved_by: 'Lucas' })).toThrow(re)
    expect(() => autosyncstore.setVolume(M, { enabled: true, approved_by: 'Lucas' })).toThrow(re)   // the default is Pull on
    expect(() => autosync.setVolumeSettings(M, { enabled: true, pull: true, approved_by: 'Lucas' })).toThrow(re)
    const e = (() => { try { autosyncstore.setVolume(M, { enabled: true, pull: true, approved_by: 'Lucas' }) } catch (x) { return x as CoreError } })()!
    expect(e).toBeInstanceOf(CoreError); expect(e.status).toBe(409); expect(e.code).toBe('models_only')
    expect(autosyncstore.getVolume(M).enabled).toBe(false)
    expect(existsSync(process.env.AUTOSYNC_FILE!) ? readFileSync(process.env.AUTOSYNC_FILE!, 'utf8') : '').toBe(was)
  })
  it('a pod known to be on it cannot turn a pull on either; with Pull off, or Auto Sync off, it is allowed', () => {
    autosyncstore.setPodVolume('pod-m', M)
    expect(() => autosyncstore.set('pod-m', { enabled: true, pull: true, approved_by: 'Lucas' })).toThrow(/Models Only: nothing is pulled from it/)
    expect(autosyncstore.set('pod-m', { enabled: false })).toMatchObject({ enabled: false })
    expect(autosyncstore.setVolume(M, { enabled: false, pull: true, approved_by: 'Lucas' })).toMatchObject({ enabled: false })   // off is always allowed
    expect(autosyncstore.setVolume(M, { enabled: true, pull: false, push: false, approved_by: 'Lucas' })).toMatchObject({ enabled: true, pull: false })   // nothing to pull: allowed
  })
  it('another volume is not touched by this, and it works again after unmarking', () => {
    expect(autosyncstore.setVolume(W, { enabled: true, pull: true, approved_by: 'Lucas' })).toMatchObject({ enabled: true, pull: true })
    modelsonly.set(M, false)
    expect(autosyncstore.setVolume(M, { enabled: true, pull: true, approved_by: 'Lucas' })).toMatchObject({ enabled: true, pull: true })
  })
  it('a pull saved before the volume was marked is skipped, kept as saved, with ONE History line per volume; the owner can still ask Sync Now', async () => {
    modelsonly.set(M, false)
    const read: string[] = []
    autosync.setDeps({ now: () => Date.now(), podName: (id) => id, tail: async (v) => { read.push(`tail:${v}`); return 'k0' }, reconcile: async (v) => { read.push(`reconcile:${v}`) }, parallel: () => 4, localRoot: () => join(dir, 'shared'),
      listPods: async () => [{ id: 'pod-m', name: 'pod-m', status: 'RUNNING' }], volumeOf: async () => M, feed: async (v, since) => { read.push(`feed:${v}`); return { volume_id: v, cursor: since, events: [] } }, sendsTo: () => ({ local: true, storages: [] }) })
    autosyncstore.setVolume(M, { enabled: true, pull: true, approved_by: 'Lucas' })   // saved while unmarked
    autosyncstore.setPodVolume('pod-m', M)
    modelsonly.set(M, true)
    const saved = readFileSync(process.env.AUTOSYNC_FILE!, 'utf8')
    for (let i = 0; i < 3; i++) { await autosync.tick(); await autosync.settle() }
    expect(read).toEqual([])   // the volume's journal and listing are never read for a pull
    expect(autosync.notifyOutputs('pod-m', M, ['output/a.exr'])).toBe(false)
    await autosync.catchUp('pod-m')
    const lines = events().filter((x) => x.action === 'auto sync pull skipped')
    expect(lines).toHaveLength(1); expect(lines[0]).toMatchObject({ what: M, area: 'volume' }); expect(lines[0].detail).toMatch(/Models Only: nothing is pulled from it/)
    expect(autosync.status().items.find((i) => i.pod_id === 'pod-m')?.summary).toMatch(/Models Only: nothing is pulled/)
    expect(readFileSync(process.env.AUTOSYNC_FILE!, 'utf8')).toBe(saved)   // the setting is not deleted or changed
    expect(autosyncstore.getVolume(M)).toMatchObject({ enabled: true, pull: true })
    modelsonly.set(M, false); await autosync.tick(); await autosync.settle()   // unmarked: it pulls again
    expect(read.length).toBeGreaterThan(0)
  })
  it('the volume-to-storage change feed skips it too', async () => {
    modelsonly.set(M, false)
    autosyncstore.setVolume(M, { enabled: true, pull: true, approved_by: 'Lucas' })
    syncrules.set(M, 'generated', [{ type: 'local' }])
    modelsonly.set(M, true)
    const tails: string[] = []
    autosync.setDeps({ now: () => Date.now(), podName: (id) => id, tail: async (v) => { tails.push(v); return 'k0' }, reconcile: async () => undefined, listPods: async () => [], volumeOf: async () => '', feed: async (v, s) => ({ volume_id: v, cursor: s, events: [] }), sendsTo: () => ({ local: false, storages: ['wasabi'] }) } as never)
    await autosync.tick(); await autosync.settle()
    expect(tails).not.toContain(M)
    expect(events().filter((x) => x.action === 'auto sync pull skipped')).toHaveLength(1)
  })
  it('reading it stays: a pull sync of it (the Sync window, a one-off job) is not an Auto Sync pull', () => {
    expect(() => syncrun.planFor({ direction: 'pull', pod_id: `volume:${M}` })).not.toThrow(/Models Only/)
  })
})

describe('never deleted from', () => {
  beforeEach(() => { modelsonly.set(M, true) })
  const calls: string[][] = []
  const aws: podpull.AwsRunner = async (args) => { calls.push(args); return { code: 0, stdout: '', stderr: '' } }
  beforeEach(() => { calls.length = 0 })

  it('Erase is refused, whatever else was asked', async () => {
    await refused(podpull.eraseVolume(M, ['rounds'], { approved_by: 'Lucas', confirm_name: 'models-eu-ro-1' }), /Erase is refused/)
    await refused(podpull.eraseVolume(M, [], {}))
    await refused(podpull.eraseVolume(M, ['nonesuch'], { approved_by: 'x' }))
  })
  it('deleting model files is refused, confirmed or not, listed or not', async () => {
    await refused(podpull.deleteModels(M, [{ folder: 'vae', name: 'a.safetensors' }], { confirmed: true }), /deleting model files is refused/)
    await refused(podpull.deleteModels(M, [{ folder: 'vae', name: 'a.safetensors' }], {}))
    await refused(podpull.deleteModels(M, [], { confirmed: true }))
  })
  it('Remove Round is refused, by the round or by the default volume setting', async () => {
    await refused(podpull.remove(ROUND, { volumeId: M }), /deleting a round is refused/)
  })
  it('removing empty files is refused, with nothing listed and nothing run', async () => {
    const find = vi.spyOn(volumeround, 'listPrefix')
    await refused(emptyfiles.remove(M, ['comfy-shared/output/a.dpx'], { confirmed: true }, { aws }), /removing empty files is refused/)
    await refused(emptyfiles.remove(M, [], {}))
    await refused(() => emptyfiles.assertRemovable(M)); expect(() => emptyfiles.assertRemovable(W)).not.toThrow()
    expect(find).not.toHaveBeenCalled(); expect(calls).toEqual([])
    find.mockRestore()
  })
  it('clearing an unfinished depth cache is refused', async () => {
    await refused(preflight.clearCache(M, 'comfy-shared/output/r/s/depth_cache', { confirmed: true }, { aws }), /clearing a depth cache is refused/)
    expect(calls).toEqual([])
  })
  it('the depth working passes cleanup removes nothing from it and the History says why', async () => {
    await depthcleanup.set(true)
    await depthcleanup.afterSuccess({ volume_id: M, shot: 'nf-41', graphs: ['r1/nf-41/g.json'], what: 'r1 nf-41' }, { aws })
    expect(calls).toEqual([])
    const e = events().find((x) => x.action === 'kept depth working passes')
    expect(e?.detail).toMatch(/nothing removed.*Models Only volume.*removing depth working passes is refused/)
  })
  it('the volume itself: Delete Volume, in the core and no matter the account state', async () => {
    await refused(volumes.remove(M, { fetchFn: vf(ACCOUNT), apiKey: 'k' }))
  })
  it('the message names Models Only and says reading and growing still work', async () => {
    const e = await refused(podpull.eraseVolume(M, ['rounds'], {}))
    expect(e.message).toMatch(/can still be read and made larger/)
  })
  it('an ordinary volume is not touched by these rules', async () => {
    await notRefused(podpull.eraseVolume(W, ['rounds'], { approved_by: 'Lucas', confirm_name: 'wrong' }))
    await notRefused(podpull.deleteModels(W, [{ folder: 'vae', name: 'a.safetensors' }], {}))
    await notRefused(podpull.remove(ROUND, { volumeId: W, client: { fetchFn: (async () => new Response('', { status: 500 })) as unknown as typeof fetch, apiKey: 'k' } }))
  })
})

// ----- the last line: every aws call of the app passes podpull.defaultAws -----
describe('the last line: aws', () => {
  const ran: string[][] = []
  beforeEach(() => { modelsonly.set(M, true); ran.length = 0; podpull.setAwsOverride(async (args) => { ran.push(args); return { code: 0, stdout: 'ok', stderr: '' } }) })
  afterEach(() => podpull.setAwsOverride(async () => ({ code: 127, stdout: '', stderr: 'aws is not run in tests: inject an AwsRunner' })))
  const EP = ['--endpoint-url', 'https://s3api-eu-ro-1.runpod.io/', '--region', 'EU-RO-1']
  const writes: [string, string[]][] = [
    ['rm of a key', ['s3', 'rm', `s3://${M}/comfy-shared/models/a.safetensors`, '--only-show-errors', ...EP]],
    ['rm recursive', ['s3', 'rm', `s3://${M}/comfy-shared/`, '--recursive', ...EP]],
    ['rm with the endpoint first', ['s3', 'rm', ...EP, `s3://${M}/x`]],
    ['rm of the bucket', ['s3', 'rb', `s3://${M}`, '--force']],
    ['cp up', ['s3', 'cp', '/tmp/x', `s3://${M}/comfy-shared/x`, ...EP]],
    ['cp up with the endpoint first', ['s3', 'cp', ...EP, '/tmp/x', `s3://${M}/x`]],
    ['cp recursive up', ['s3', 'cp', '--recursive', '/tmp/dir', `s3://${M}/dir/`, ...EP]],
    ['cp from stdin', ['s3', 'cp', '-', `s3://${M}/x`, '--expected-size', '100', ...EP]],
    ['cp from another bucket', ['s3', 'cp', 's3://elsewhere/x', `s3://${M}/x`, ...EP]],
    ['sync up', ['s3', 'sync', '/tmp/dir', `s3://${M}/dir`, ...EP]],
    ['sync up with delete', ['s3', 'sync', '/tmp/dir', `s3://${M}/dir`, '--delete', ...EP]],
    ['mv out', ['s3', 'mv', `s3://${M}/a`, '/tmp/a']],
    ['mv in', ['s3', 'mv', '/tmp/a', `s3://${M}/a`]],
    ['mv within', ['s3', 'mv', `s3://${M}/a`, `s3://${M}/b`]],
    ['api delete', ['s3api', 'delete-object', '--bucket', M, '--key', 'a', ...EP]],
    ['api delete several', ['s3api', 'delete-objects', '--bucket', M, '--delete', '{}', ...EP]],
    ['api put', ['s3api', 'put-object', '--bucket', M, '--key', 'a', '--body', '/tmp/a', ...EP]],
    ['api copy', ['s3api', 'copy-object', '--bucket', M, '--key', 'a', '--copy-source', 'x/a']],
    ['api multipart', ['s3api', 'create-multipart-upload', '--bucket', M, '--key', 'a']],
  ]
  for (const [what, args] of writes) it(`refuses ${what}`, async () => {
    await expect(podpull.defaultAws(args)).rejects.toMatchObject({ code: 'models_only', status: 409, message: expect.stringMatching(/Models Only/) })
    expect(ran).toEqual([])
  })
  const reads: [string, string[]][] = [
    ['ls', ['s3', 'ls', `s3://${M}/comfy-shared/models/`, '--recursive', ...EP]],
    ['download to a file', ['s3', 'cp', `s3://${M}/comfy-shared/models/a`, '/tmp/a', ...EP]],
    ['download to stdout', ['s3', 'cp', `s3://${M}/x`, '-', ...EP]],
    ['copy to another bucket (the models are the source)', ['s3', 'cp', `s3://${M}/x`, 's3://elsewhere/x', ...EP]],
    ['sync down', ['s3', 'sync', `s3://${M}/models`, '/tmp/models', ...EP]],
    ['api list', ['s3api', 'list-objects-v2', '--bucket', M, '--prefix', 'comfy-shared/', ...EP]],
    ['api get', ['s3api', 'get-object', '--bucket', M, '--key', 'a', '--range', 'bytes=0-9', '/tmp/o', ...EP]],
    ['api head', ['s3api', 'head-object', '--bucket', M, '--key', 'a', ...EP]],
    ['a write to another bucket', ['s3', 'cp', '/tmp/x', 's3://work-bucket/x', ...EP]],
    ['a removal in another bucket', ['s3', 'rm', 's3://work-bucket/x', ...EP]],
    ['a delete in another bucket', ['s3api', 'delete-object', '--bucket', 'work-bucket', '--key', 'a']],
    ['something that is not S3', ['--version']],
  ]
  for (const [what, args] of reads) it(`lets ${what} through`, async () => {
    await expect(podpull.defaultAws(args)).resolves.toMatchObject({ code: 0 })
    expect(ran).toEqual([args])
  })
  it('refuses nothing while no volume is marked', async () => {
    modelsonly.set(M, false)
    await podpull.defaultAws(['s3', 'rm', `s3://${M}/x`]); expect(ran).toHaveLength(1)
  })
  it('the storages and the publish code pass the same gate: an aws call through storage.aws is refused too', async () => {
    await expect(storage.aws(['s3', 'rm', `s3://${M}/x`], {})).rejects.toThrow(/Models Only/)
  })
  it('awsRefusal names the bucket and whether it was a write or a removal', () => {
    expect(modelsonly.awsRefusal(['s3', 'rm', `s3://${M}/x`])).toMatch(/aws s3 rm on modelsvol1 is refused.*nothing is deleted from it from here/)
    expect(modelsonly.awsRefusal(['s3', 'cp', '/a', `s3://${M}/x`])).toMatch(/nothing is written to it/)
    expect(modelsonly.awsRefusal(['s3', 'mv', `s3://${M}/a`, '/tmp/a'])).toMatch(/moved out of/)
    expect(modelsonly.awsRefusal(['s3', 'ls', `s3://${M}/`])).toBeNull()
    expect(modelsonly.awsRefusal([])).toBeNull(); expect(modelsonly.awsRefusal(['configure'])).toBeNull()
  })
})
