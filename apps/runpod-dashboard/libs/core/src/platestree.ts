/**
 * The plates that live INSIDE the folder structure a sync carries (docs/ADR-101 amendment 2026-12-13, docs/ADR-095 amendment 2026-12-13).
 *
 * A round's or a shot's plates are a `plates` folder next to its graphs, under ComfyUI-Shared/workflows:
 *
 *   <ComfyUI-Shared>/workflows/<project>/<round>/plates/              ->  /workspace/plates/<project>/<round>/
 *   <ComfyUI-Shared>/workflows/<project>/<round>/<shot>/plates/       ->  /workspace/plates/<project>/<round>/<shot>/
 *
 * The pod's path is the folder's own path below `workflows/`, so the project, round and shot keys are exactly the ones the graphs and the outputs use (older rounds that sit
 * flat, `workflows/<round>/<shot>/`, keep their flat keys: `/workspace/plates/<round>/<shot>/`). Plates are a mount of their own on the pod, outside comfy-shared: the sync of ComfyUI-Shared
 * therefore leaves these folders out of its own copy and sends each one to /workspace/plates as a step of its own.
 *
 * Nothing here changes a folder: the disk is only read.
 */
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** How many folders below `workflows/` can hold a `plates` folder: `<project>/<round>/<shot>`. */
export const MAX_PARENTS = 3
/** What one scan will look at before it stops (a folder tree this large is not a rounds tree). */
export const MAX_VISITS = 20_000
/** A path relative to ComfyUI-Shared that is a round's or a shot's plates folder, or inside one: such a file is never carried by its own path (a files sync, Auto Sync's watcher). */
export const INSIDE = /^workflows\/(?:[^/]+\/){1,3}plates(?:\/|$)/

export interface RoundPlates {
  /** the folder's parent below `workflows/`, no slash at either end: `canalv2/v050a/nf-41`. The pod's path is `<plates mount>/<rel>/` */ rel: string
  /** the folder on this PC */ local: string
}

const isDir = (p: string): boolean => { try { return statSync(p).isDirectory() } catch { return false } }
const skip = (name: string): boolean => name.startsWith('.') || name === 'plates' || name === '__pycache__' || name === 'node_modules'

/** Every `plates` folder in a round or a shot below `<sharedRoot>/workflows`, sorted by `rel`. [] when ComfyUI-Shared or its workflows folder is not there. */
export function inRounds(sharedRoot: string): RoundPlates[] {
  const base = join(sharedRoot, 'workflows'), out: RoundPlates[] = []
  if (!sharedRoot || !isDir(base)) return out
  let visits = 0
  const walk = (parts: string[]): void => {
    if (visits++ > MAX_VISITS) return
    const dir = join(base, ...parts)
    if (parts.length) { const at = join(dir, 'plates'); if (isDir(at)) out.push({ rel: parts.join('/'), local: at }) }
    if (parts.length >= MAX_PARENTS) return
    let names: string[]
    try { names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !skip(d.name)).map((d) => d.name).sort() } catch { return }
    for (const n of names) walk([...parts, n])
  }
  walk([])
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
}
