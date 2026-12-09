/**
 * Empty (0-byte) output files, what a write to a full volume leaves behind (docs/ADR-088). They are listed, and removed only when a person says so:
 * only under comfy-shared/output/, only files that are still empty at the moment of removal, one exact key each, never a locked shot.
 */
import { CoreError, bad } from './errors.js'
import * as history from './history.js'
import * as modelsonly from './modelsonly.js'
import * as mounts from './mounts.js'
import * as podpull from './podpull.js'
import * as volumeround from './volumeround.js'

export const ROOT = 'comfy-shared/output'
export const MOST = 2000

export interface EmptyFiles { volume_id: string; files: string[]; /** locked shots' empty files: never removed here */ locked: number; truncated: boolean }

const volume = (id?: string) => {
  const v = (id || mounts.load().network_volume_id || '').trim()
  if (!v) throw new CoreError(400, 'No network volume: pick one first.')
  return v
}
const removable = (key: string) => key.startsWith(`${ROOT}/`) && !key.endsWith('/') && !key.split('/').includes('..')
const isLocked = (key: string) => volumeround.isLockedPath(key) || key.split('/').some((s) => volumeround.LOCKED_SHOTS.has(s))

export async function find(volumeId?: string, opts: volumeround.VolumeOpts = {}): Promise<EmptyFiles> {
  const id = volume(volumeId)
  const empty = (await volumeround.listPrefix(id, ROOT, {}, { ...opts, fresh: true })).filter((k) => k.bytes === 0 && removable(k.key))
  const open = empty.filter((k) => !isLocked(k.key)).map((k) => k.key).sort()
  return { volume_id: id, files: open.slice(0, MOST), locked: empty.length - empty.filter((k) => !isLocked(k.key)).length, truncated: open.length > MOST }
}

/** Refuses a Models Only volume before anything is listed for removal (docs/ADR-097). */
export function assertRemovable(volumeId?: string): void { modelsonly.assertNotDeletable(volume(volumeId), 'removing empty files') }

export async function remove(volumeId: string | undefined, files: string[], o: { confirmed?: boolean } = {}, opts: volumeround.VolumeOpts = {}): Promise<{ removed: number; skipped: number; failed: string[] }> {
  assertRemovable(volumeId)
  if (o.confirmed !== true) throw new CoreError(400, 'Removing files needs a yes: confirmed must be true.')
  if (!Array.isArray(files) || !files.length) throw bad('Which files? Give the ones find() listed.')
  const now = await find(volumeId, opts), still = new Set(now.files)
  const todo = [...new Set(files)].filter((k) => still.has(k))   // a file that has since been written, or one never listed, is left alone
  const a = await podpull.s3ReadAccess(now.volume_id, opts)
  if (!a.ok) throw new CoreError(409, a.reason)
  const failed: string[] = []
  for (const key of todo) {
    const r = await (opts.aws ?? podpull.defaultAws)(['s3', 'rm', `s3://${a.bucket}/${key}`, '--only-show-errors', '--endpoint-url', a.endpoint, '--region', a.region], { AWS_ACCESS_KEY_ID: a.id, AWS_SECRET_ACCESS_KEY: a.secret }, { stallMs: 30_000 })
    if (r.code !== 0) failed.push(key)
  }
  const removed = todo.length - failed.length
  history.record({ kind: 'change', area: 'volume', action: 'removed empty files', what: now.volume_id, detail: `${removed} empty file(s) under ${ROOT}/${failed.length ? `; ${failed.length} could not be removed` : ''}: ${todo.slice(0, 10).join(', ')}${todo.length > 10 ? ', ...' : ''}` })
  return { removed, skipped: files.length - todo.length, failed }
}
