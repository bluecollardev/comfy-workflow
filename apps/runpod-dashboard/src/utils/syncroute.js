/**
 * The Sync window's route: two places (From, To) and, when a pod runs on the volume, how the copy goes (through that pod over SSH, or without one over S3).
 * A place is Local PC, a network volume or a storage. This file holds the rules, with no Vue in it:
 *   - which pairs the core carries today (pairReason: '' when it can, else the short reason the dropdown shows);
 *   - what a pick does (the other side stays; the same place on both sides is never offered: Swap exchanges the two);
 *   - how a route becomes the request the window already sends (project: the pod or `volume:<id>` / `storage:<id>`, the target lists, push or pull).
 * Pairs the core carries: Local PC to a volume (push), a volume to Local PC (pull through a pod, else a download over S3), Local PC to a storage (over S3, no pod),
 * a storage to Local PC (download), a volume or a storage to another storage (a running pod carries it). Not built: a volume or a storage to a volume.
 */
import { t } from '../i18n'

export const BH = 'panama-s3'   // the BH exchange bucket: a source only (docs/ADR-067 amendment)
export const PC = Object.freeze({ kind: 'pc', id: '' })
export const placeKey = (p) => (p.kind === 'pc' ? 'pc' : `${p.kind}:${p.id}`)
export const parsePlace = (k) => { if (k === 'pc') return { kind: 'pc', id: '' }; const i = k.indexOf(':'); return { kind: k.slice(0, i), id: k.slice(i + 1) } }
export const samePlace = (a, b) => a.kind === b.kind && a.id === b.id

/**
 * Why `src` cannot be copied to `dst` by the core today; '' when it can.
 * ctx: { volumeOf(id) -> the volume record or undefined, podsOn(volumeId) -> the running pods with SSH on it, carry -> whether any running pod can carry a bucket copy }
 */
export function pairReason(src, dst, ctx) {
  if (samePlace(src, dst)) return t('syncTargets.reasonSource')
  if (dst.kind === 'volume' && ctx.volumeOf(dst.id)?.models_only) return t('syncTargets.modelsOnlyTarget')   // docs/ADR-097: nothing is pushed to a Models Only volume
  if (dst.kind === 'storage' && dst.id === BH) return t('syncTargets.bhPublishOnly')
  if (src.kind === 'pc' || dst.kind === 'pc') return ''
  if (dst.kind === 'volume') return t('syncTargets.notBuilt')   // volume to volume, storage to volume
  const own = src.kind === 'volume' ? ctx.podsOn(src.id) : []
  return own.length || ctx.carry ? '' : t('syncTargets.needsPod')   // to a storage: a running pod carries it
}

/** The volume whose running pods can carry or take this pair, else ''. */
export const podVolume = (from, to) => (from.kind === 'volume' && to.kind !== 'volume' ? from.id : from.kind === 'pc' && to.kind === 'volume' ? to.id : '')
/** Whether the pod picker offers "No Pod (S3)": the push and pull routes can go without a pod; a volume to a storage is carried by one. */
export const canGoWithoutPod = (from, to) => to.kind !== 'storage' || from.kind === 'pc'
/** What a pair starts as: the volume's first running pod when there is one, else no pod (S3). */
export const defaultVia = (from, to, ctx) => { const v = podVolume(from, to); return v ? ctx.podsOn(v)[0]?.id || '' : '' }
/** The pod this route goes through: the chosen one while it still runs on the volume; a volume to a storage always takes one when one runs. */
export function effectiveVia(route, ctx) {
  const v = podVolume(route.from, route.to)
  if (!v) return ''
  const pods = ctx.podsOn(v)
  return pods.find((p) => p.id === route.via)?.id || (canGoWithoutPod(route.from, route.to) ? '' : pods[0]?.id || '')
}

/** The route after picking `key` in one dropdown. The other side stays as it is (the same place on both sides is disabled in the list; Swap is what exchanges them). */
export function applyPick(route, side, key, ctx) {
  const picked = parsePlace(key), from = side === 'from' ? picked : route.from, to = side === 'to' ? picked : route.to
  return { from, to, via: defaultVia(from, to, ctx) }
}
export const swapRoute = (route, ctx) => ({ from: route.to, to: route.from, via: defaultVia(route.to, route.from, ctx) })

/**
 * The request-shaped view of a route, what the window's panels already work with:
 *   from: { type: 'pod', id } (a running pod, `volume:<id>` for no pod, `storage:<id>` for Local PC straight to a storage) | { type: 'volume' | 'storage', id }
 *   to: { pc, storages, volumes }; direction: 'push' | 'pull' (a pull is only a volume to Local PC through a pod).
 */
export function project(route, ctx) {
  const { from: f, to: d } = route, via = effectiveVia(route, ctx)
  const pc = { pc: true, storages: [], volumes: [] }
  if (f.kind === 'pc' && d.kind === 'volume') return { from: { type: 'pod', id: via || `volume:${d.id}` }, to: pc, direction: 'push' }
  if (f.kind === 'pc' && d.kind === 'storage') return { from: { type: 'pod', id: `storage:${d.id}` }, to: pc, direction: 'push' }
  if (d.kind === 'pc') return { from: f.kind === 'volume' && via ? { type: 'pod', id: via } : { type: f.kind, id: f.id }, to: pc, direction: f.kind === 'volume' && via ? 'pull' : 'push' }
  return { from: f.kind === 'volume' && via ? { type: 'pod', id: via } : { type: f.kind, id: f.id }, to: { pc: false, storages: d.kind === 'storage' ? [d.id] : [], volumes: [] }, direction: 'push' }
}

/**
 * The route a window opens with, from the row that opened it (docs/ADR-067):
 *   a storage row (no volume): that storage to Local PC; the Local PC row: Local PC to the volume with no pod (S3);
 *   a volume row, a pod, Rounds, the Queue: Local PC to the volume (through its running pod when one runs; a Models Only volume is read from, never pushed to).
 */
export function initialRoute({ volumeId, source }, ctx) {
  if (!volumeId && source?.type === 'storage') return { from: { kind: 'storage', id: source.id }, to: PC, via: '' }
  const vol = { kind: 'volume', id: volumeId }
  if (source?.type === 'pod' && String(source.id || '').startsWith('volume:')) return { from: PC, to: vol, via: '' }
  if (ctx.volumeOf(volumeId)?.models_only) return { from: vol, to: PC, via: '' }
  return { from: PC, to: vol, via: defaultVia(PC, vol, ctx) }
}
