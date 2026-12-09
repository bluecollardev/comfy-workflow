/**
 * Models Only volumes (docs/ADR-097): a network volume a person marked as holding model files and nothing else. Owner, 2026-12-09: "we don't transfer models
 * to a volume, this volume is for MODELS only".
 *
 * - The mark is kept in its own small file, models-only.json (0600) in the config folder, outside the Default Configuration, so a configuration save, import or
 *   reset cannot change it. Only the window writes it (`set`): no MCP tool may call that.
 * - Such a volume is never a DESTINATION: outputs, event copies, auto sync, publishing, pushes, imports and pods never target it (`assertNotTarget`, and the
 *   lists in the window leave it out).
 * - Nothing is ever PULLED from it by a standing Auto Sync (v1.11.14): enabling a pull on it is refused (`assertNotPulledFrom`) and a pull saved earlier is skipped, never deleted
 *   (autosync.ts). A one-off read of it (a Sync window run, a clone, Browse, Fetch) is not a standing pull and stays.
 * - Nothing is ever DELETED from it from here: not the volume, not an erase, not empty files, not a round, not a model (`assertNotDeletable`).
 * - Reading is unchanged, and so is putting models onto it (Fetch), and growing it.
 * - `awsRefusal` is the last line: the one place every `aws` call from this app passes, which refuses a write or a removal on such a bucket.
 *
 * A file that is missing means nothing is marked. A file that cannot be read falls back to its last good copy (models-only.json.bak), then to what this process
 * last read, then to nothing marked, and says so (`damaged`): the window shows a warning.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { CoreError, bad } from './errors.js'
import { modelsOnlyFile } from './paths.js'

export interface State { file: string; ids: string[]; damaged: boolean; error: string | null }
const VOLUME_ID = /^[A-Za-z0-9_-]{3,64}$/
const bak = () => `${modelsOnlyFile()}.bak`
let lastGood: string[] | null = null

/** The ids of a file's text, or null when it is not a version 1 list of volume ids. */
function parse(raw: string): string[] | null {
  try {
    const d = JSON.parse(raw) as { version?: unknown; volumes?: unknown }
    if (!d || typeof d !== 'object' || d.version !== 1 || !Array.isArray(d.volumes) || !d.volumes.every((x) => typeof x === 'string' && VOLUME_ID.test(x))) return null
    return [...new Set(d.volumes as string[])]
  } catch { return null }
}
const slurp = (f: string): string | null => { try { return readFileSync(f, 'utf8') } catch { return null } }

/** The mark as it is now. Never cached: a change applies to the next call, in any process. */
export function read(): State {
  const file = modelsOnlyFile(), raw = slurp(file)
  if (raw === null) {
    if (!existsSync(file)) { const fromBak = existsSync(bak()) ? parse(slurp(bak()) ?? '') : null; return fromBak ? { file, ids: fromBak, damaged: false, error: null } : { file, ids: [], damaged: false, error: null } }   // never written, or removed: the last good copy still counts
    return fallback(file, 'it cannot be read')
  }
  const ids = parse(raw)
  if (ids) { lastGood = ids; return { file, ids, damaged: false, error: null } }
  return fallback(file, 'it is not a version 1 list of volume ids')
}
function fallback(file: string, why: string): State {
  const b = parse(slurp(bak()) ?? '')
  if (b) return { file, ids: b, damaged: true, error: `${why}; the last good copy is used` }
  if (lastGood) return { file, ids: [...lastGood], damaged: true, error: `${why}; what this app last read is used` }
  return { file, ids: [], damaged: true, error: `${why}; no volume is marked Models Only until it is marked again in Volumes` }
}

/** Would writing `path` write the mark (or its copy)? For the MCP tools that write a file where the caller says: none may. Links are followed and case is ignored. */
export function isMarkFile(path: string): boolean {
  const real = (p: string) => { try { return realpathSync(p) } catch { try { return join(realpathSync(dirname(p)), basename(p)) } catch { return resolve(p) } } }
  const r = real(path).toLowerCase()
  return [modelsOnlyFile(), bak()].some((f) => real(f).toLowerCase() === r)
}

export const ids = (): string[] => read().ids
export const is = (id: unknown): boolean => typeof id === 'string' && !!id && read().ids.includes(id.trim())

/** The window's switch (never an MCP tool): mark or unmark one volume. Written whole, atomically, 0600, with a second copy of the last good one kept beside it. */
export function set(id: unknown, on: unknown): State {
  if (typeof id !== 'string' || !VOLUME_ID.test(id.trim())) throw bad('Which volume? Give its id.')
  if (typeof on !== 'boolean') throw bad('Models Only is on or off')
  const v = id.trim(), now = read(), next = on ? [...new Set([...now.ids, v])] : now.ids.filter((x) => x !== v)
  const f = modelsOnlyFile(), tmp = `${f}.${process.pid}.tmp`
  mkdirSync(dirname(f), { recursive: true })
  writeFileSync(tmp, JSON.stringify({ version: 1, volumes: next }) + '\n', { mode: 0o600 })
  renameSync(tmp, f)
  try { copyFileSync(f, bak()); chmodSync(bak(), 0o600) } catch { /* the second copy is a courtesy */ }
  lastGood = next
  return read()
}

/** The first of these ids that is not Models Only ('' for none): where "the Shared or the default volume" would otherwise point an output at one. */
export const usable = (...candidates: (string | null | undefined)[]): string => { const m = new Set(ids()); return candidates.map((c) => String(c ?? '').trim()).find((c) => c && !m.has(c)) ?? '' }

const label = (id: string, name?: string) => (name && name !== id ? `${name} (${id})` : id)
/** The words for a refused target, or null when the volume may be one. `what` is what was asked, e.g. "pushing files". */
export function targetRefusal(id: unknown, what: string, name?: string): string | null {
  const v = typeof id === 'string' ? id.trim() : ''
  return v && is(v) ? `${label(v, name)} is a Models Only volume: it is for model files and nothing else, so ${what} cannot target it. Nothing was changed.` : null
}
export function assertNotTarget(id: unknown, what: string, name?: string): void { const r = targetRefusal(id, what, name); if (r) throw new CoreError(409, r, 'models_only') }
/** The words for a refused standing Auto Sync pull, or null when the volume may be one. */
export function pullRefusal(id: unknown, name?: string): string | null {
  const v = typeof id === 'string' ? id.trim() : ''
  return v && is(v) ? `Models Only: nothing is pulled from it. ${label(v, name)} is a Models Only volume, so Auto Sync cannot pull from it. Nothing was changed.` : null
}
export function assertNotPulledFrom(id: unknown, name?: string): void { const r = pullRefusal(id, name); if (r) throw new CoreError(409, r, 'models_only') }
/** The words for a refused removal, or null. */
export function deleteRefusal(id: unknown, what: string, name?: string): string | null {
  const v = typeof id === 'string' ? id.trim() : ''
  return v && is(v) ? `${label(v, name)} is a Models Only volume: ${what} is refused, so nothing is ever deleted from it here. It can still be read and made larger.` : null
}
export function assertNotDeletable(id: unknown, what: string, name?: string): void { const r = deleteRefusal(id, what, name); if (r) throw new CoreError(409, r, 'models_only') }

// ----- the last line: every `aws` this app runs passes podpull.defaultAws, which asks here first -----
const VALUE_FLAGS = new Set(['--endpoint-url', '--region', '--profile', '--exclude', '--include', '--expected-size', '--bucket', '--key', '--prefix', '--max-items', '--max-keys', '--output', '--range', '--start-after', '--query', '--cli-read-timeout', '--cli-connect-timeout', '--page-size', '--delimiter', '--storage-class', '--content-type', '--metadata', '--acl', '--version-id', '--upload-id', '--part-number', '--body', '--copy-source', '--cache-control', '--content-disposition', '--content-encoding', '--content-language', '--expires', '--metadata-directive', '--source-region', '--checksum-algorithm', '--sse', '--request-payer'])
const bucketOf = (url: string | undefined): string => { const m = /^s3:\/\/([^/]+)/i.exec(url ?? ''); return m ? m[1] : '' }
function positionals(args: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) { const a = args[i]; if (a.startsWith('--')) { if (VALUE_FLAGS.has(a) && !a.includes('=')) i++; continue } out.push(a) }
  return out
}
/** Why this `aws` call must not run (it writes to, or removes from, a Models Only bucket), or null. Reads never are refused. */
export function awsRefusal(args: string[]): string | null {
  if (!Array.isArray(args) || (args[0] !== 's3' && args[0] !== 's3api')) return null
  const marked = new Set(ids())
  if (!marked.size) return null
  const verb = String(args[1] ?? ''), say = (b: string, what: string) => `aws ${args[0]} ${verb} on ${b} is refused: it is a Models Only volume, so nothing is ${what} it from here.`
  if (args[0] === 's3api') {
    const i = args.indexOf('--bucket'), b = i >= 0 ? String(args[i + 1] ?? '') : ''
    return b && marked.has(b) && !/^(list|head|get)-/.test(verb) ? say(b, /^delete-/.test(verb) ? 'deleted from' : 'written to') : null
  }
  const pos = positionals(args.slice(2))
  if (verb === 'cp' || verb === 'sync') { const b = bucketOf(pos[1]); return b && marked.has(b) ? say(b, 'written to') : null }
  if (verb === 'mv') { const d = bucketOf(pos[1]), s = bucketOf(pos[0]); return d && marked.has(d) ? say(d, 'written to') : s && marked.has(s) ? say(s, 'moved out of') : null }
  if (verb === 'rm' || verb === 'rb' || verb === 'mb') { const b = bucketOf(pos[0]); return b && marked.has(b) ? say(b, verb === 'mb' ? 'made in' : 'deleted from') : null }
  return null
}
