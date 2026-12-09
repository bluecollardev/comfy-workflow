/**
 * The models volume as a pod's SECOND network volume (docs/ADR-097, "Pods mount the models volume").
 *
 * A pod mounts the working volume at /workspace as always and, when the configuration's `models_volume_id` is set, the models volume at /models-volume, both in
 * the pod's datacenter. The image (apps/comfy-app/docker/models-volume.sh) then puts that volume's comfy-shared/models in front of the working volume's in ComfyUI's
 * model search paths. Everything here that needs RunPod takes the volume lookup as an argument, so a test never reaches RunPod.
 *
 * The Models Only guard (v1.11.12) keeps refusing a Models Only volume as a pod's PRIMARY volume (pods.create) and as every destination of this app. This module is the one
 * place that lets such a volume be a pod's SECONDARY mount: it is for reading models, the pod's outputs and everything else go to the working volume, and nothing in the image
 * writes under /models-volume.
 */
import { CoreError, bad } from './errors.js'
import * as mounts from './mounts.js'
import * as podvolume from './podvolume.js'

export const PATH = mounts.MODELS_VOLUME_PATH
export const MODELS_DIR = mounts.MODELS_VOLUME_MODELS
/** Where the models are on the models volume itself (a key under its root), the same place the Models window loads onto a Shared volume. */
export const KEY = 'comfy-shared/models'

export interface VolumeLookup { id: string; name: string; datacenter: string; models_only?: boolean; stale?: true }
export type Lookup = (id: string) => Promise<VolumeLookup | null>
export interface Resolved {
  working: { id: string; name: string; datacenter: string }
  models: { id: string; name: string; datacenter: string; models_only: boolean }
  /** where the pod is created: the volumes' datacenter */
  datacenter: string
  path: string
  /** said to the person, never an error: e.g. the volume is not marked Models Only */
  warnings: string[]
}

const label = (v: { id: string; name: string }) => (v.name && v.name !== v.id ? `${v.name} (${v.id})` : v.id)

/**
 * Check a configuration's two volumes against RunPod, before anything is spent. null when it has no models volume. Refuses, with the reason in words:
 * no working volume, the same volume twice, either volume not found on the account, the two in different datacenters (a pod mounts volumes of its own datacenter only).
 * A models volume that is not marked Models Only is allowed, with a warning: this app cannot make a mount read-only.
 */
export async function check(cfg: mounts.MountsConfig, lookup: Lookup): Promise<Resolved | null> {
  const mid = (cfg.models_volume_id || '').trim()
  if (!mid) return null
  const wid = (cfg.network_volume_id || '').trim()
  if (!wid) throw bad('A models volume needs the working volume too: choose the Volume ID first (a pod mounts both, in one datacenter).')
  if (mid === wid) throw bad('The models volume is the same volume as the working volume: choose a different one.')
  const [w, m] = await Promise.all([lookup(wid), lookup(mid)])
  if (!w) throw new CoreError(404, `The working volume ${wid} was not found on this RunPod account, so a pod cannot be made with a models volume. Nothing was started.`)
  if (!m) throw new CoreError(404, `The models volume ${mid} was not found on this RunPod account (deleted, or another account's key?). Nothing was started; clear the Models Volume setting or choose another.`)
  if (w.datacenter && m.datacenter && w.datacenter !== m.datacenter) {
    throw new CoreError(409, `The models volume ${label(m)} is in ${m.datacenter}, the working volume ${label(w)} is in ${w.datacenter}. RunPod mounts volumes of the pod's own datacenter only, so a pod cannot have both. Choose a models volume in ${w.datacenter}. Nothing was started.`, 'models_volume_datacenter')
  }
  const warnings: string[] = []
  if (!m.models_only) warnings.push(`${label(m)} is not marked Models Only (Volumes, the Models Only switch): the pod mounts it writable and this app cannot make a mount read-only. ComfyUI only reads models from it, but mark it so the app also refuses writes to it.`)
  if (m.stale || w.stale) warnings.push('RunPod was limiting requests, so the volumes\' datacenters were not confirmed; RunPod itself refuses a mismatch when the pod is created.')
  return {
    working: { id: wid, name: w.name, datacenter: w.datacenter },
    models: { id: mid, name: m.name, datacenter: m.datacenter, models_only: !!m.models_only },
    datacenter: w.datacenter || m.datacenter || cfg.data_center_id || '',
    path: PATH, warnings,
  }
}

/** The volumes to look at for a model on a pod, most preferred first: the pod's models volume (written down when it was made with one: a pod made before the setting has none, whatever the configuration says now), then its working volume. */
export const podVolumes = (podId: string, working = ''): string[] => {
  const pair = podvolume.pairOf(podId), w = (pair?.working || working || podvolume.recall(podId) || '').trim()
  return [...new Set([pair?.models ?? '', w].filter(Boolean))]
}

/** The volume a model list, status or load defaults to when none is named: the Shared volume, else the models volume, else the Default Configuration's volume. */
export const modelsTarget = (cfg: mounts.MountsConfig | null | undefined): string => (cfg?.shared_volume_id || cfg?.models_volume_id || cfg?.network_volume_id || '').trim()

/** The check, against RunPod, for a configuration about to be SAVED (the window's Save and MCP set_configuration): only when the models volume or the working volume changes, so an unrelated save never waits for RunPod or fails because it is down. Throws what `check` throws, and the setting is not saved. */
export async function verifyChange(cfg: Partial<mounts.MountsConfig>, client?: unknown): Promise<Resolved | null> {
  const next = mounts.normalize(cfg), now = mounts.load()
  if (!next.models_volume_id || (next.models_volume_id === now.models_volume_id && next.network_volume_id === now.network_volume_id)) return null
  mounts.validate(next)   // the plain rules first (id shape, needs the working volume, not the same), so those are named before RunPod is asked
  const { volumeLookup } = await import('./pods.js')
  return check(next, volumeLookup(client as never))
}
