/**
 * Where this PC's outputs are READ from (docs/ADR-095). The Output Folder moves where things come DOWN; what is already on this PC stays where it is,
 * and a local ComfyUI still writes ComfyUI-Shared/output. So a reader looks in each of them, the current one first: the same relative path, the first
 * folder that has it wins. With no Output Folder ever set there is one root, ComfyUI-Shared/output, as before.
 */
import { lstatSync, statSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join, resolve } from 'node:path'
import * as mounts from './mounts.js'
import * as outputseen from './outputseen.js'

const isDir = (p: string) => { try { return statSync(p).isDirectory() } catch { return false } }

/** `primary` (default: the current destination) first, even when it is not there, then ComfyUI-Shared/output and the folders used before that exist. */
export function roots(primary: string | null = mounts.outputDest().dir, shared: string = mounts.load().folders['comfy-shared'] || ''): string[] {
  const dflt = mounts.load().folders['comfy-shared'] || ''
  const others = [mounts.load().output_folder || '', ...[shared, dflt].map((s) => (s ? join(s, 'output') : '')), ...outputseen.list()]
  const out: string[] = [], seen = new Set<string>()
  for (const [i, r] of [primary ?? '', ...others].entries()) {
    if (!r || seen.has(resolve(r))) continue
    if (i > 0 && (!isDir(r) || mounts.inMirror(r))) continue   // never wander into Binc's mirror for more files
    seen.add(resolve(r)); out.push(r)
  }
  return out
}
const has = (p: string) => { try { lstatSync(p); return true } catch { return false } }
/** The root that holds `rel`, else the first one (so a miss is reported against the current folder). */
export const rootOf = (rel: string, list: string[]): string | null => list.find((r) => has(join(r, rel))) ?? list[0] ?? null
export const find = (rel: string, list: string[]): string => join(rootOf(rel, list) ?? '', rel)
/** One folder level across the roots, a name once (the earlier root wins); null when no root has the folder. */
export async function readdirAll(rel: string, list: string[]): Promise<{ entry: Dirent; root: string }[] | null> {
  const out = new Map<string, { entry: Dirent; root: string }>()
  let found = false
  for (const root of list) {
    let ents: Dirent[]
    try { ents = await readdir(join(root, rel), { withFileTypes: true }) } catch { continue }
    found = true
    for (const entry of ents) if (!out.has(entry.name)) out.set(entry.name, { entry, root })
  }
  return found ? [...out.values()] : null
}
