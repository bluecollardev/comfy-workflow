/**
 * Which network volume a pod follows, when RunPod will not say: the API returns no networkVolumeId for a STOPPED pod. The volume last seen while the
 * pod ran is remembered (pod id -> volume id, persisted in the config folder) and used after the pod's own saved configuration. A tiny file: read
 * once, written atomically and async.
 */
import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { configDir } from './paths.js'

const file = () => join(configDir(), 'pod-volumes.json')
let map: Map<string, string> | null = null, loadedFrom = ''
const ensure = (): Map<string, string> => {
  if (map && loadedFrom === file()) return map
  map = new Map(); loadedFrom = file()
  try { const j = JSON.parse(readFileSync(file(), 'utf8')) as Record<string, unknown>; for (const [k, v] of Object.entries(j)) if (typeof v === 'string' && v) map.set(k, v) } catch { /* none yet */ }
  return map
}
let writing: Promise<void> = Promise.resolve()
/** Remember the volume of a pod that is (or was just seen) running. Nothing is written when it did not change. */
export function remember(podId: string, volumeId: string): void {
  const m = ensure(); if (!podId || !volumeId || m.get(podId) === volumeId) return
  m.set(podId, volumeId)
  const snap = JSON.stringify(Object.fromEntries(m))
  writing = writing.then(async () => { const f = file(), t = `${f}.${process.pid}.tmp`; await mkdir(dirname(f), { recursive: true }); await writeFile(t, snap, { mode: 0o600 }); await rename(t, f) }).catch(() => undefined)
}
export const recall = (podId: string): string => ensure().get(podId) ?? ''
export const settled = (): Promise<void> => writing
/** Forget the in-memory copy (tests simulate a restart: the file is read again). */
export const reset = (): void => { map = null; loadedFrom = ''; pairs = null; pairsFrom = '' }

// ----- the second (models) volume of a pod (docs/ADR-097) -----
// RunPod's GraphQL record of a pod names ONE networkVolumeId, and which of two it would name is not documented. So a pod made with a models volume is
// written down here, at creation: pod id -> { working, models }. `workingOf` then gives the volume every guard and every output path means (never the Models Only one),
// and the pod card can say it has a models volume. A pod made before the setting existed has no entry. A tiny file, atomic, like pod-volumes.json.
export interface Pair { working: string; models: string }
const pairFile = () => join(configDir(), 'pod-models-volumes.json')
let pairs: Map<string, Pair> | null = null, pairsFrom = ''
const ensurePairs = (): Map<string, Pair> => {
  if (pairs && pairsFrom === pairFile()) return pairs
  pairs = new Map(); pairsFrom = pairFile()
  try { const j = JSON.parse(readFileSync(pairFile(), 'utf8')) as Record<string, Partial<Pair>>; for (const [k, v] of Object.entries(j)) if (v && typeof v.working === 'string' && typeof v.models === 'string' && v.working && v.models) pairs.set(k, { working: v.working, models: v.models }) } catch { /* none yet */ }
  return pairs
}
let pairWriting: Promise<void> = Promise.resolve()
const writePairs = () => {
  const snap = JSON.stringify(Object.fromEntries(ensurePairs()))
  pairWriting = pairWriting.then(async () => { const f = pairFile(), t = `${f}.${process.pid}.tmp`; await mkdir(dirname(f), { recursive: true }); await writeFile(t, snap, { mode: 0o600 }); await rename(t, f) }).catch(() => undefined)
}
/** Write down that a pod was made with both volumes (also remembers the working one as the pod's volume). */
export function rememberPair(podId: string, working: string, models: string): void {
  if (!podId || !working || !models) return
  ensurePairs().set(podId, { working, models }); writePairs(); remember(podId, working)
}
export const pairOf = (podId: string): Pair | null => ensurePairs().get(podId) ?? null
/** The volume a pod's work belongs on: RunPod's own answer unless it is the pod's models volume, then the working volume written down at creation. */
export const workingOf = (podId: string, reported: string): string => { const p = pairOf(podId); return p && reported === p.models ? p.working : reported }
export function forgetPair(podId: string): void { if (ensurePairs().delete(podId)) writePairs() }
export const pairsSettled = (): Promise<void> => pairWriting
