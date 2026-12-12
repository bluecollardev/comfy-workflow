/**
 * The Outputs window's Local source: what is on THIS PC under ComfyUI-Shared/output/ and the Output Folder (docs/ADR-095), one folder at a time, read-only.
 * `browse` lists a level (folders, files with bytes and modified); `resolveFile` is the guard behind `localfile://o/<path>` (main process): a plain file
 * inside that folder, never `..`, never a symlink out of it. Nothing here writes, renames or deletes.
 */
import type { Dirent } from 'node:fs'
import { readdir, realpath, stat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { bad } from './errors.js'
import * as publish from './publish.js'
import * as mounts from './mounts.js'

export interface LocalListing { prefix: string; folders: string[]; files: { name: string; bytes: number; modified: string }[]; truncated: boolean }
const CAP = 2000, DEEP_CAP = 5000
/** `shared`: this PC's whole mapped ComfyUI-Shared folder (input, models, node-packs, output, workflows), what the Local PC row's Explore shows; `output`: only its output folders (the Outputs window). */
export type LocalRoot = 'output' | 'shared'
const sharedNow = (): string[] => { const f = String(mounts.load().folders['comfy-shared'] || '').trim(); if (!f) throw bad('The ComfyUI-Shared folder is not mapped on this PC (Default Configuration): there is nothing to explore'); return [f] }
const rootsNow = (): string[] => { const r = publish.localOutputRoots(); if (!r.length) throw bad('The ComfyUI-Shared folder is not mapped on this PC (Default Configuration): there is no local output/ folder'); return r }
const clean = (prefix: unknown): string => {
  const p = String(prefix ?? '')
  if (p.length > 300 || /[\\\u0000-\u001f]/.test(p) || p.startsWith('/') || p.split('/').includes('..') || p.includes('//')) throw bad(`Not a folder of the local output: ${p.slice(0, 80)}`)
  return p === '' ? '' : p.replace(/\/+$/, '') + '/'
}
/** One level of the local output folder, or with `recursive` every file under it (named by its path below `prefix`). Dot folders (.previews, .proxies) are the app's own caches: left out; links are not followed.
 *  With an Output Folder set (docs/ADR-095) the places outputs have been are listed as one tree: a name once, the current folder first. */
export async function browse(prefix: string = '', recursive: boolean = false, root: LocalRoot = 'output'): Promise<LocalListing> {
  const dir = clean(prefix)
  const bases: string[] = []
  let there = false, outside = false
  for (const r of root === 'shared' ? sharedNow() : rootsNow()) {
    const base = await realpath(r).catch(() => null); if (!base) continue
    there = true
    const abs = await realpath(join(base, dir)).catch(() => null); if (!abs) continue
    if (abs !== base && !abs.startsWith(base + sep)) { outside = true; continue }
    if (!bases.includes(abs)) bases.push(abs)
  }
  if (!there) throw bad(root === 'shared' ? 'The ComfyUI-Shared folder does not exist on this PC' : 'The local output folder does not exist yet')
  if (!bases.length) throw bad(outside ? 'That folder is outside the local output' : `Not a folder of the local output: ${dir}`)
  const level = async (at: string) => { const seen = new Map<string, { d: Dirent; abs: string }>(); for (const abs of bases) for (const d of await readdir(join(abs, at), { withFileTypes: true }).catch(() => [] as Dirent[])) if (!seen.has(d.name)) seen.set(d.name, { d, abs }); return [...seen.values()].sort((a, b) => a.d.name.localeCompare(b.d.name)) }
  const folders: string[] = [], files: LocalListing['files'] = []
  let truncated = false
  if (recursive) {
    const queue = ['']
    while (queue.length && !truncated) {
      const at = queue.shift()!
      for (const { d, abs } of await level(at)) {
        if (d.name.startsWith('.')) continue
        if (d.isDirectory()) { queue.push(`${at}${d.name}/`); continue }
        if (files.length >= DEEP_CAP) { truncated = true; break }
        if (d.isFile()) { const st = await stat(join(abs, at, d.name)).catch(() => null); if (st) files.push({ name: at + d.name, bytes: st.size, modified: st.mtime.toISOString().slice(0, 19) }) }
      }
    }
    return { prefix: dir, folders, files, truncated }
  }
  for (const { d, abs } of await level('')) {
    if (d.name.startsWith('.')) continue
    if (folders.length + files.length >= CAP) { truncated = true; break }
    if (d.isDirectory()) folders.push(d.name)
    else if (d.isFile()) { const st = await stat(join(abs, d.name)).catch(() => null); if (st) files.push({ name: d.name, bytes: st.size, modified: st.mtime.toISOString().slice(0, 19) }) }
  }
  return { prefix: dir, folders, files, truncated }
}
/** `urlPath` is the part of `localfile://o/...` after the host. A plain file inside the local output folder, or a status and a message. */
export async function resolveFile(urlPath: string): Promise<{ ok: true; path: string; size: number } | { ok: false; status: number; message: string }> {
  const no = (status: number, message: string) => ({ ok: false as const, status, message })
  let rel: string
  try { rel = decodeURIComponent(String(urlPath).replace(/^\/+/, '')) } catch { return no(400, 'Bad address.') }
  if (!rel || rel.length > 1024 || /[\\\u0000-\u001f]/.test(rel) || rel.split('/').some((s, i) => !s || s === '.' || s === '..' || (s.startsWith('.') && !(i === 0 && s === '.previews' && /\.jpg$/i.test(rel))))) return no(403, 'Only plain files of the local output folder are served here.')
  const places = publish.localOutputRoots(); if (!places.length) return no(404, 'The local output folder is not mapped.')
  for (const r of places) {
    try {
      const base = await realpath(r), abs = await realpath(join(base, rel))
      if (!abs.startsWith(base + sep)) return no(403, 'That file is outside the local output folder.')
      const st = await stat(abs); if (!st.isFile()) return no(404, 'Not a file.')
      return { ok: true, path: abs, size: st.size }
    } catch { /* not in this one */ }
  }
  return no(404, 'No such file.')
}
