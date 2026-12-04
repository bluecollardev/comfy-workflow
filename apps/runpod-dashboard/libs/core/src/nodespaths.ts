/**
 * Custom node packs from the volume (ADR-076). ComfyUI loads packs from /opt/ComfyUI/custom_nodes (the image's) and from every folder an
 * extra_model_paths yaml lists under `custom_nodes:`. The app keeps one yaml of its own on the volume, outside every mapped folder, and a pod made
 * with the Custom Nodes folder filled gets one more ComfyUI argument that reads it.
 *
 * Why the order matters: ComfyUI stops at start when the yaml file is missing, and lists a missing folder without a guard (os.listdir). So the argument
 * is added only after BOTH are confirmed on the volume: the yaml (written here when it is missing or different, then read back) and a file in
 * custom_nodes/. Anything else (no volume, no S3 access, a failed call) gives no argument and a note; a pod is never held back by it.
 *
 * Repeatable: every pod create runs `prepare`. The yaml is a constant; it is written only when the volume's copy differs. Nothing is deleted.
 */
import * as mounts from './mounts.js'
import * as podpull from './podpull.js'

/** The volume path of the app's own files (not under comfy-shared/, which syncs to this PC) and the pod path it appears at. */
export const YAML_KEY = '.runpod-manager/extra_model_paths.nodes.yaml'
export const YAML_POD_PATH = '/workspace/.runpod-manager/extra_model_paths.nodes.yaml'
/** The folder of packs on the volume (key prefix) and on the pod. */
export const NODES_PREFIX = 'custom_nodes'
export const NODES_POD_PATH = mounts.NODES_FOLDER.container
export const YAML = `# Written by RunPod Manager (ADR-076); rewritten when it differs. Tells ComfyUI to load custom node packs from the Custom Nodes folder too.
custom-nodes:
  base_path: /workspace
  custom_nodes: custom_nodes
`
export const ARG = `--extra-model-paths-config ${YAML_POD_PATH}`

export interface Prepared { args: string; note: string }

/** The ComfyUI argument for a pod on `volumeId`, or '' with the reason. Never throws. */
export async function prepare(volumeId: string | undefined, opts: podpull.Opts = {}): Promise<Prepared> {
  if (!volumeId) return { args: '', note: 'no network volume' }
  try {
    const has = await podpull.volumeHasFiles(volumeId, NODES_PREFIX, opts)
    if (has === null) return { args: '', note: 'the volume cannot be read over S3 here' }
    if (!has) return { args: '', note: 'custom_nodes/ on the volume is empty: nothing to load' }
    const now = await podpull.readVolumeText(volumeId, YAML_KEY, opts).catch(() => null)
    if (now !== YAML) {
      if (!(await podpull.writeVolumeText(volumeId, YAML_KEY, YAML, opts))) return { args: '', note: 'the yaml could not be written to the volume' }
      const back = await podpull.readVolumeText(volumeId, YAML_KEY, opts).catch(() => null)
      if (back !== YAML) return { args: '', note: 'the yaml was written but could not be read back from the volume' }
    }
    return { args: ARG, note: `custom_nodes/ on the volume is loaded (${YAML_KEY} confirmed)` }
  } catch (e) {
    return { args: '', note: `not set up: ${(e as Error).message}` }
  }
}

/** Add the argument to a pod's COMFY_ARGS once (a second create or a recreate must not repeat it). */
export function withArgs(comfyArgs: string | undefined, args: string): string {
  if (!args || (comfyArgs ?? '').includes(YAML_POD_PATH)) return comfyArgs ?? ''
  return `${comfyArgs ?? ''} ${args}`.trim()
}
