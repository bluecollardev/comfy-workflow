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
