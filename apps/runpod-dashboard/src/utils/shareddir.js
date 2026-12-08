import { mountsAPI } from '../api/mounts'
import { podsAPI } from '../api/pods'

/** The mapped ComfyUI-Shared folder on this PC, without a trailing slash ('' when not mapped). */
export async function sharedDir() {
  try { return String((await mountsAPI.get())?.config?.folders?.['comfy-shared'] || '').trim().replace(/\/+$/, '') } catch { return '' }
}
const trimmed = (v) => String(v || '').trim().replace(/(.)\/+$/, '$1')
/** Where outputs come down on this PC (docs/ADR-095): the pod's Output Folder, else the saved one, else ComfyUI-Shared/output. `dir` is '' when nothing says; `custom` when an Output Folder is set. */
export async function outputPlace(podId) {
  let own = ''
  if (podId) try { own = trimmed((await podsAPI.config(podId))?.output_folder) } catch { /* the saved one */ }
  try {
    const config = (await mountsAPI.get())?.config, set = own || trimmed(config?.output_folder), shared = trimmed(config?.folders?.['comfy-shared'])
    return { dir: set || (shared ? `${shared}/output` : ''), custom: !!set }
  } catch { return { dir: own, custom: !!own } }
}
/** Output files ({ subfolder, filename, type }) as one download per folder, each to the same place under the output folder `out`. `base` is where output/ is in the source. */
export function outputItems(files, { source, base = '', out }) {
  const by = new Map()
  for (const f of files) {
    if (f.type && f.type !== 'output') continue
    const sub = String(f.subfolder || '').replace(/^\/+|\/+$/g, '')
    if (!by.has(sub)) by.set(sub, new Set())
    by.get(sub).add(f.filename)
  }
  return [...by].map(([sub, names]) => ({ source, prefix: [base, sub].filter(Boolean).join('/') + (base || sub ? '/' : ''), files: [...names], dest: out ? [out, sub].filter(Boolean).join('/') : '', root: out }))
}
