/**
 * Model paths saved on another machine. A graph made on Binc's Mac keeps the absolute path of a model in a widget
 * (`/Volumes/M2Hub/.../ComfyUI/models/depth_anything/Depth-Anything-V2-Large-hf`); on a pod the node cannot open it (BincDepthAnythingV2 then
 * treats it as a Hugging Face repo id and fails: "Repo id must be in the form 'repo_name' or 'namespace/repo_name'").
 *
 * Before a graph is queued, every string input that is an absolute path of ANOTHER machine (macOS /Volumes, /Users, a Linux /home, /mnt, /media, a
 * Windows drive) and goes through a `models/<folder>/<rest>` tree becomes the pod's own: `/workspace/comfy-shared/models/<folder>/<rest>` (the
 * shared tree the entrypoint mounts; the model must be on the volume there). Nothing else is touched: not /workspace or /opt paths, not a path
 * without a models folder, not a value that only mentions "models".
 */
export const POD_MODELS = '/workspace/comfy-shared/models'

export interface Rewrite { node: string; class_type: string; input: string; from: string; to: string }

const ROOT = /^(?:\/(?:Volumes|Users|home|mnt|media|private)\/|[A-Za-z]:[\\/])/
const AFTER_COMFY = /ComfyUI[^\\/]*[\\/]models[\\/]([^\\/]+)[\\/](.+)$/
const ANY_MODELS = /[\\/]models[\\/]([^\\/]+)[\\/](.+)$/

/** The pod's path for one value, or null when it is not a foreign model path. */
export function podPathOf(value: string): string | null {
  const v = value.trim()
  if (!ROOT.test(v)) return null
  const m = AFTER_COMFY.exec(v) || ANY_MODELS.exec(v)
  if (!m) return null
  const rest = m[2].replace(/\\/g, '/').replace(/\/+$/, '')
  return rest ? `${POD_MODELS}/${m[1]}/${rest}` : null
}

/** Rewrite the API graph in place; returns what was changed. */
export function rewriteForeignModelPaths(api: Record<string, unknown>): Rewrite[] {
  const out: Rewrite[] = []
  for (const [node, n] of Object.entries(api || {})) {
    const inputs = (n as { inputs?: Record<string, unknown> })?.inputs
    if (!inputs || typeof inputs !== 'object') continue
    for (const [input, value] of Object.entries(inputs)) {
      if (typeof value !== 'string') continue
      const to = podPathOf(value)
      if (to) { inputs[input] = to; out.push({ node, class_type: String((n as { class_type?: string }).class_type ?? ''), input, from: value, to }) }
    }
  }
  return out
}

/** One plain line per rewrite for the run's log. */
export const describe = (r: Rewrite): string => `${r.class_type || 'node'} #${r.node} ${r.input}: ${r.from} -> ${r.to} (the model must be on the volume under models/${r.to.slice(POD_MODELS.length + 1).split('/')[0]}/)`

export interface LevelFn { (volumeId: string, path: string): Promise<{ folders: { name: string }[]; files: { name: string }[]; truncated?: boolean }> }
/** Which rewritten models are NOT on the volume(s). Each target is looked for under comfy-shared/models/<folder>/ (one level: the first name of the rest, a file or a folder). With the pod's models volume as well (docs/ADR-097: ComfyUI reads it first and the working volume second) a model is missing only when it is on NONE of them. A volume that cannot be read, or a folder too big to list, says nothing about it: only a definite absence is reported. */
export async function missingOnVolume(volumeId: string | string[], rewrites: Rewrite[], level?: LevelFn): Promise<Rewrite[]> {
  const volumes = (Array.isArray(volumeId) ? volumeId : [volumeId]).filter(Boolean)
  if (!volumes.length || !rewrites.length) return []
  const lv = level ?? (await import('./volumeround.js')).level
  const missing: Rewrite[] = []
  for (const r of rewrites) {
    const rel = r.to.slice(POD_MODELS.length + 1).split('/'), folder = rel[0], first = rel[1]
    if (!folder || !first) continue
    let absentEverywhere = true
    for (const v of volumes) {
      try {
        const l = await lv(v, `comfy-shared/models/${folder}`)
        if (l.truncated || [...l.folders, ...l.files].some((x) => x.name === first)) { absentEverywhere = false; break }
      } catch { absentEverywhere = false; break }   // cannot tell: not reported
    }
    if (absentEverywhere) missing.push(r)
  }
  return missing
}
export const missingText = (m: Rewrite[]): string => `The model${m.length === 1 ? '' : 's'} this graph names ${m.length === 1 ? 'is' : 'are'} not on the pod's volume: ${m.map((r) => `${r.to.slice(POD_MODELS.length + 1)} (${r.class_type || 'node'} #${r.node}, saved as ${r.from})`).join('; ')}. Put ${m.length === 1 ? 'it' : 'them'} under comfy-shared/models/ on the volume (Models, or a sync), then run again.`
