/**
 * Network volumes: the account's volumes with what each costs a month, which datacenter and
 * whether it takes uploads over RunPod's S3 API, which pods are attached to it (RunPod's
 * networkVolumeId per pod) and which pods' own configurations name it, and which one the
 * Default Configuration uses. Create, resize, delete, and "use as default". A volume with a
 * pod attached cannot be deleted here on purpose: delete or recreate the pod first.
 *
 * No-spend mode keeps simulated volumes in dry-volumes.json beside the simulated pods.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { bad } from './errors.js'
import * as history from './history.js'
import * as mounts from './mounts.js'
import * as podconfigs from './podconfigs.js'
import { S3_DATACENTERS, volumeCostPerMonth } from './pods.js'
import * as dry from './dry.js'
import * as rp from './runpod.js'
import * as rl from './ratelimit.js'
import { configDir } from './paths.js'
import * as modelsonly from './modelsonly.js'

export interface VolumePod { id: string; name: string; status: string; via: 'runpod' | 'config' }
export interface Volume {
  id: string; name: string; size_gb: number; datacenter: string; cost_per_month: number; s3: boolean
  is_default: boolean       // the Default Configuration's volume
  is_shared: boolean        // the volume that holds the shared models (Shared badge; it cannot be deleted from here)
  models_only: boolean      // marked Models Only (docs/ADR-097): model files and nothing else; never a destination, nothing deleted from it
  pods: VolumePod[]         // attached on RunPod ('runpod'), or named by a pod's own configuration ('config')
  /** Set when RunPod is limiting requests and this record is the last one seen (or only the stored id): name, size and pods may be old. */
  stale?: true
}

const isDry = () => mounts.dryRun(mounts.load())
const dryFile = () => process.env.DRY_VOLUMES_FILE || join(configDir(), 'dry-volumes.json')
function dryLoad(): rp.NetworkVolume[] { try { return existsSync(dryFile()) ? JSON.parse(readFileSync(dryFile(), 'utf8')) : [] } catch { return [] } }
function drySave(v: rp.NetworkVolume[]) { mkdirSync(dirname(dryFile()), { recursive: true }); writeFileSync(dryFile(), JSON.stringify(v, null, 2)) }

const validate = (name: string, size: number, dc: string) => {
  if (!name?.trim()) throw bad('A volume needs a name')
  if (!Number.isInteger(size) || size < 10 || size > 4000) throw bad('Size is a whole number of GB, 10 to 4000')
  if (!dc?.trim()) throw bad('A volume lives in one datacenter: choose it')
}

/** Every volume of the account with its cost and its pods. */
export async function list(client?: rp.RunPodClient): Promise<Volume[]> {
  const cfg = mounts.load()
  const byVolume = new Map<string, VolumePod[]>()
  const add = (vid: string, p: VolumePod) => { if (!byVolume.has(vid)) byVolume.set(vid, []); const l = byVolume.get(vid)!; if (!l.some((x) => x.id === p.id)) l.push(p) }
  let volumes: rp.NetworkVolume[]
  let stale = false
  if (isDry()) {
    volumes = dryLoad()
    for (const p of dry.list()) { const own = podconfigs.get(p.id); const vid = own?.network_volume_id || cfg.network_volume_id; if (vid) add(vid, { id: p.id, name: p.name, status: p.status, via: own ? 'config' : 'runpod' }) }
  } else {
    let pods: rp.RawPod[] = []
    try {
      // apart: a refused pod query must not hide the volumes RunPod does answer for; the pods on them are then unknown (stale)
      const [vols, ps] = await Promise.all([rp.listNetworkVolumes(client), rp.listPods(client).catch((e) => { if (!(e instanceof rl.RateLimited)) throw e; stale = true; return [] as rp.RawPod[] })])
      volumes = vols; pods = ps
      if (rl.isLimited()) stale = true
    } catch (e) {
      if (!(e instanceof rl.RateLimited)) throw e
      // RunPod is limiting requests: what was last seen, then the stored ids, never "no volumes"
      stale = true
      volumes = rl.lastVolumes().volumes.map((v) => ({ id: v.id, name: v.name, size: v.size, dataCenterId: v.dataCenterId }))
      for (const id of [cfg.shared_volume_id, cfg.network_volume_id]) if (id && !volumes.some((v) => v.id === id)) volumes.push({ id, name: id, size: 0, dataCenterId: id === cfg.network_volume_id ? cfg.data_center_id || '' : '' })
    }
    for (const p of pods) {
      const status = (p.runtime?.uptimeInSeconds ?? 0) > 0 ? 'running' : (p.desiredStatus || '').toUpperCase() === 'RUNNING' ? 'starting' : 'stopped'
      if (p.networkVolumeId) add(p.networkVolumeId, { id: p.id, name: p.name, status, via: 'runpod' })
      const own = podconfigs.get(p.id)
      if (own?.network_volume_id && own.network_volume_id !== p.networkVolumeId) add(own.network_volume_id, { id: p.id, name: p.name, status, via: 'config' })
    }
  }
  const marked = new Set(modelsonly.ids())
  return volumes.map((v) => ({
    id: v.id, name: v.name, size_gb: v.size, datacenter: v.dataCenterId, cost_per_month: volumeCostPerMonth(v.size), s3: S3_DATACENTERS.has(v.dataCenterId),
    is_default: v.id === cfg.network_volume_id, is_shared: !!cfg.shared_volume_id && v.id === cfg.shared_volume_id, models_only: marked.has(v.id), pods: byVolume.get(v.id) || [], ...(stale ? { stale: true as const } : {}),
  })).sort((a, b) => Number(b.is_default) - Number(a.is_default) || a.name.localeCompare(b.name))
}

export async function create(input: { name: string; size_gb: number; datacenter: string }, client?: rp.RunPodClient): Promise<Volume> {
  validate(input.name, input.size_gb, input.datacenter)
  let v: rp.NetworkVolume
  if (isDry()) { v = { id: `dry-vol-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: input.name.trim(), size: input.size_gb, dataCenterId: input.datacenter }; drySave([...dryLoad(), v]) }
  else v = await rp.createNetworkVolume({ name: input.name.trim(), size: input.size_gb, dataCenterId: input.datacenter }, client)
  history.record({ kind: 'change', area: 'volume', action: 'created', what: input.name.trim(), detail: `${input.size_gb} GB in ${input.datacenter}` })
  return (await list(client)).find((x) => x.id === v.id) || { id: v.id, name: v.name, size_gb: v.size, datacenter: v.dataCenterId, cost_per_month: volumeCostPerMonth(v.size), s3: S3_DATACENTERS.has(v.dataCenterId), is_default: false, is_shared: false, models_only: false, pods: [] }
}

/** A volume only grows (RunPod never shrinks one). */
export async function resize(id: string, size_gb: number, client?: rp.RunPodClient): Promise<Volume> {
  const current = (await list(client)).find((v) => v.id === id)
  if (!current) throw bad(`No network volume ${id}`)
  if (!Number.isInteger(size_gb) || size_gb <= current.size_gb) throw bad(`A volume only grows: ${current.size_gb} GB now, so more than that`)
  if (size_gb > 4000) throw bad('4000 GB is the most RunPod allows')
  if (isDry()) drySave(dryLoad().map((v) => (v.id === id ? { ...v, size: size_gb } : v)))
  else await rp.updateNetworkVolume(id, { size: size_gb }, client)
  history.record({ kind: 'change', area: 'volume', action: 'resized', what: current.name, detail: `${current.size_gb} → ${size_gb} GB` })
  return (await list(client)).find((v) => v.id === id)!
}

/** Refused while a pod is attached: the data would go with it. */
export async function remove(id: string, client?: rp.RunPodClient): Promise<{ removed: string; was_default: boolean }> {
  const current = (await list(client)).find((v) => v.id === id)
  if (!current) throw bad(`No network volume ${id}`)
  modelsonly.assertNotDeletable(id, 'Delete Volume', current.name)
  if (current.is_shared) throw bad(`${current.name} is the Shared volume (it holds the models): choose another Shared volume, or none, before deleting it.`)
  const attached = current.pods.filter((p) => p.via === 'runpod')
  if (attached.length) throw bad(`${current.name} is attached to ${attached.map((p) => p.name).join(', ')}: delete or recreate those pods first`)
  if (isDry()) drySave(dryLoad().filter((v) => v.id !== id))
  else await rp.deleteNetworkVolume(id, client)
  if (current.is_default) { const cfg = mounts.load(); mounts.put({ ...cfg, network_volume_id: '', models_volume_id: '', data_center_id: '' }, { quiet: true }) }   // a models volume needs a working volume beside it (ADR-097)
  history.record({ kind: 'change', area: 'volume', action: 'deleted', what: current.name, detail: `${current.size_gb} GB in ${current.datacenter}` })
  return { removed: id, was_default: current.is_default }
}

/** Make this the Default Configuration's volume: its id and its datacenter, together, since a volume pins both. */
/** Say which volume holds the shared models (marked Shared, never deleted from the Volumes window); an empty id clears it. */
export async function setShared(id: string, client?: rp.RunPodClient): Promise<Volume | { shared: null }> {
  const cfg = mounts.load()
  if (!id) { mounts.put({ ...cfg, shared_volume_id: '' }, { quiet: true }); history.record({ kind: 'change', area: 'volume', action: 'no longer Shared', what: cfg.shared_volume_id || '' }); return { shared: null } }
  const current = (await list(client)).find((v) => v.id === id)
  if (!current) throw bad(`No network volume ${id}`)
  mounts.put({ ...cfg, shared_volume_id: id }, { quiet: true })
  history.record({ kind: 'change', area: 'volume', action: 'made Shared', what: current.name, detail: current.datacenter })
  return { ...current, is_shared: true }
}
export async function useAsDefault(id: string, client?: rp.RunPodClient): Promise<Volume> {
  const current = (await list(client)).find((v) => v.id === id)
  if (!current) throw bad(`No network volume ${id}`)
  modelsonly.assertNotTarget(id, 'making it the default volume (every output, push and pod would go to it)', current.name)
  const cfg = mounts.load()
  mounts.put({ ...cfg, network_volume_id: id, data_center_id: current.datacenter }, { quiet: true })
  history.record({ kind: 'change', area: 'volume', action: 'made the default', what: current.name, detail: current.datacenter })
  return { ...current, is_default: true }
}

/**
 * Mark a volume Models Only, or unmark it (docs/ADR-097). The window's switch: no MCP tool calls this. The mark is its own file (modelsonly.ts), so no configuration
 * save, import or reset touches it. The Default Configuration's volume cannot be marked (every output goes there): make another one the default first.
 */
export async function setModelsOnly(id: string, on: boolean, client?: rp.RunPodClient): Promise<Volume> {
  if (typeof on !== 'boolean') throw bad('Models Only is on or off')
  const current = (await list(client)).find((v) => v.id === id)
  if (!current) throw bad(`No network volume ${id}`)
  if (on && current.is_default) throw bad(`${current.name} is the Default Configuration's volume: outputs, pushes and pods go to it. Choose another default volume first, then mark this one Models Only.`)
  const was = current.models_only
  modelsonly.set(id, on)
  if (was !== on) history.record({ kind: 'change', area: 'volume', action: on ? 'marked Models Only' : 'no longer Models Only', what: current.name, detail: on ? 'model files only: never a destination, nothing deleted from it' : current.datacenter })
  return { ...current, models_only: on }
}
