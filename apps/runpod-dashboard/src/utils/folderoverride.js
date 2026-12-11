/**
 * One pod's or one run's own folders (docs/ADR-095): only what differs from the Default Configuration is kept, in the core's shape
 * { local, container, sync, sync_shared, pull_shared, output }. Nothing here saves anything.
 */
export const SHARED = ['input', 'models', 'node-packs', 'output', 'workflows']
/** What the Up and Down lists show: the ComfyUI-Shared subfolders and `plates` (its own mount; a push of it still needs the named yes). */
export const SHARED_CHOICES = [...SHARED, 'plates']
const DEFAULT_ON = new Set(['project', 'comfy-shared'])
const SHARED_DEFAULT = { sync_shared: ['input', 'models', 'node-packs', 'workflows'], pull_shared: ['output'] }

/** The saved tick of a folder: a folder with no entry keeps its default (project and ComfyUI-Shared on, the rest off). */
export const savedTick = (config, key) => config?.sync_folders?.[key] ?? DEFAULT_ON.has(key)
export const tickOf = (config, override, key) => override?.sync?.[key] ?? savedTick(config, key)
export const savedShared = (config, field) => config?.[field] ?? SHARED_DEFAULT[field]
export const sharedOf = (config, override, field) => override?.[field] ?? savedShared(config, field)

const drop = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && (Array.isArray(v) || typeof v !== 'object' || Object.keys(v).length)))
/** `map` (local, container or sync) with one folder set, or dropped when it is the saved value again. */
export function withValue(override, map, key, value, saved) {
  const next = { ...(override?.[map] || {}) }
  if (value === saved) delete next[key]; else next[key] = value
  return drop({ ...override, [map]: next })
}
export function withShared(config, override, field, dir, on) {
  const have = new Set(sharedOf(config, override, field))
  if (on) have.add(dir); else have.delete(dir)
  const list = SHARED_CHOICES.filter((d) => have.has(d)), same = list.join() === SHARED_CHOICES.filter((d) => savedShared(config, field).includes(d)).join()
  return drop({ ...override, [field]: same ? undefined : list })
}
/** The Output Folder of this one only; empty drops it (the saved one is used). */
export const withOutput = (override, folder) => drop({ ...override, output: folder || undefined })
/** The rows of a pod's own configuration (the Default Configuration's rows when it has none). */
export function rowsFor(rows, config, own) {
  if (!own || !config) return rows
  const built = rows.filter((r) => !r.custom).map((r) => ({ ...r, local: config.folders?.[r.key] || '', container: config.containers?.[r.key] || r.default_container || r.container }))
  const custom = (config.custom || []).map((c) => ({ key: c.name, custom: true, local: c.local, container: c.container || `${config.mount_path}/${c.name}`, container_editable: c.name !== 'custom-nodes' }))
  return [...built, ...custom]
}
export const isOverridden = (override) => !!override && Object.keys(override).length > 0
