import { mountsAPI } from '../api/mounts'

/** The mapped ComfyUI-Shared folder on this PC, without a trailing slash ('' when not mapped). */
export async function sharedDir() {
  try { return String((await mountsAPI.get())?.config?.folders?.['comfy-shared'] || '').trim().replace(/\/+$/, '') } catch { return '' }
}
/** Output files ({ subfolder, filename, type }) as one download per folder, each to the same place under ComfyUI-Shared/output. `base` is where output/ is in the source. */
export function outputItems(files, { source, base = '', shared }) {
  const by = new Map()
  for (const f of files) {
    if (f.type && f.type !== 'output') continue
    const sub = String(f.subfolder || '').replace(/^\/+|\/+$/g, '')
    if (!by.has(sub)) by.set(sub, new Set())
    by.get(sub).add(f.filename)
  }
  return [...by].map(([sub, names]) => ({ source, prefix: [base, sub].filter(Boolean).join('/') + (base || sub ? '/' : ''), files: [...names], dest: shared ? [shared, 'output', sub].filter(Boolean).join('/') : '' }))
}
