/**
 * Push To Storage (docs/ADR-094): what one run of an import made on its volume, sent to the storages chosen for that import. Only the finding of the files is here: the copying,
 * the Upload job (Queue, progress, Cancel, History) and the choice between a running pod and the volume are Auto sync's `sendToStorages` over storage.ts.
 */
import { posix } from 'node:path'
import * as outputsources from './outputsources.js'
import * as preflight from './preflight.js'
import * as publish from './publish.js'
import type { PodFile } from './storage.js'
import type * as volumeround from './volumeround.js'

const OUTPUT = 'comfy-shared/output'
const CLOCK_SLACK_MS = 120_000
/** Frames, videos, sound and their sidecars: what a run delivers. */
const WANTED = /\.(dpx|exr|png|tiff?|jpe?g|mov|mp4|mkv|mxf|webm|wav|json|md|txt|csv|xml|cube)$/i
const VIDEO = /\.(mov|mp4|mkv|mxf|webm)$/i
/** Working files between steps, not outputs. */
const SKIP = /(^|\/)depth_cache[^/]*(\/|$)/i
export const mentions = (rel: string, shot: string): boolean => rel.split('/').some((s) => s === shot || (s.startsWith(shot) && /^[._-]/.test(s.slice(shot.length))))

/** The folders under comfy-shared/ (`output/...`) that graphs name: their writers (preflight's reading of a graph) and any other output path written in them (an encoder takes its destination as a plain input). */
export function rootsOf(texts: string[]): string[] {
  const out = new Set<string>()
  const add = (key: string) => {
    let k = key.replace(/\/+$/, '')
    if (/\.[A-Za-z0-9]{2,5}$/.test(k)) k = posix.dirname(k)
    if (k.startsWith(`${OUTPUT}/`) && !k.split('/').includes('..') && /^[\w .+@=,()/-]{1,300}$/.test(k) && !SKIP.test(k)) out.add(k.slice('comfy-shared/'.length))
  }
  for (const text of texts) {
    try { for (const w of preflight.targetsOf(text).writers) add(w.folder) } catch { /* not a graph */ }
    for (const m of text.matchAll(/"\/?(?:workspace\/)?(comfy-shared\/output\/[^"\\]+)"/g)) add(m[1])
  }
  return [...out]
}
export async function outputRoots(volumeId: string, graphs: string[], opts: volumeround.VolumeOpts = {}): Promise<string[]> {
  const texts = await Promise.all(graphs.map((g) => preflight.readKey(volumeId, `comfy-shared/workflows/${g}`, opts).catch(() => '')))
  return rootsOf(texts)
}

export interface Found { files: PodFile[]; /** folders that could not be listed: the push says so and can be retried */ problems: string[] }
/**
 * The files this run wrote: below the folders its graphs name and the shot's own folder, written since it started; plus `videos` (the renders made for it, `output/...` files or folders).
 * A file above the shot's level (a graph that writes straight into output/) counts only when its name says the shot.
 */
export async function runOutputs(volumeId: string, o: { shot: string; round: string; graphs: string[]; since: number; videos?: string[] }, opts: volumeround.VolumeOpts = {}): Promise<Found> {
  const roots = new Set((await outputRoots(volumeId, o.graphs, opts)).map((r) => `comfy-shared/${r}`))
  // no shot (a run started by hand, docs/ADR-095): only what the graphs name, and all of it that was written since
  const near = o.shot ? await outputsources.startPrefix(volumeId, { shot: o.shot, round: o.round }, opts).then((r) => r.prefix, () => '') : ''
  if (near) roots.add(`${OUTPUT}/${near.replace(/\/+$/, '')}`)
  const files = new Map<string, PodFile>(), problems: string[] = []
  const add = (key: string, bytes: number) => { const rel = key.slice(OUTPUT.length + 1); if (key.startsWith(`${OUTPUT}/`) && WANTED.test(key) && !SKIP.test(rel) && !publish.isWeight(key)) files.set(key, { source_key: key, key: rel, bytes }) }
  const listed = async (folder: string) => { try { return await preflight.list(volumeId, folder, opts) } catch (e) { problems.push((e as Error).message.slice(0, 200)); return [] } }
  for (const root of roots) {
    const specific = !o.shot || root.split('/').length > 3 || mentions(root.slice(OUTPUT.length + 1), o.shot)
    for (const f of await listed(root)) {
      const at = f.modified ? Date.parse(f.modified) : NaN
      if (!f.key.startsWith(`${root}/`) || !(at >= o.since - CLOCK_SLACK_MS)) continue
      if (specific || mentions(f.key.slice(OUTPUT.length + 1), o.shot)) add(f.key, f.bytes)
    }
  }
  for (const v of o.videos ?? []) {
    const key = `comfy-shared/${v}`, file = VIDEO.test(key), dir = file ? posix.dirname(key) : key
    for (const f of await listed(dir)) if (file ? f.key === key || f.key.startsWith(`${key.replace(VIDEO, '')}.`) : f.key.startsWith(`${dir}/`)) add(f.key, f.bytes)
  }
  return { files: [...files.values()], problems }
}

export interface Sent { /** files not confirmed on every storage */ missing: PodFile[]; warnings: string[] }
/** Send with Auto sync's uploader (a running pod on the volume sends its own files; else they are read from the volume) and say which did not arrive. The run wrote them just now, so a same-size file already there is written again. */
export async function send(volumeId: string, storages: string[], files: PodFile[], pullTo?: { shared?: string; output?: string }): Promise<Sent> {
  const { sendToStorages } = await import('./autosync.js')
  const there = new Set<string>()
  const warnings = await sendToStorages(volumeId, storages, files, new Set(files.map((f) => f.key)), (id, key) => { there.add(`${id}\n${key}`) }, pullTo)
  return { missing: files.filter((f) => storages.some((id) => !there.has(`${id}\n${f.key}`))), warnings }
}
