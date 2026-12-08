/**
 * Output layout adapters: how a render's folders map onto what the Outputs window shows. A graph that writes `<element>/L`, `<element>/R` and `<element>/proxy`
 * is ONE element with two eyes and its videos, not three unrelated folders. A layout is data: the folder names directly under an element's folder, and the eye each is
 * (null: the file's own name says it, as for the videos in `proxy`). The tables come from the OUTPUT ADAPTERS (ADR-089; the built-in
 * stereo-eye-outputs is the preset), so another tree shape is another adapter; the entry below only stands in until they are loaded. Display only: nothing on the volume is read or changed.
 */
import { shallowRef } from 'vue'
import { eyeRoleOf, eyeStemOf } from './eyeroles.js'

export const OUTPUT_LAYOUTS = [
  { id: 'eye-folders', parts: { l: 'left', r: 'right', left: 'left', right: 'right', sbs: 'sbs', proxy: null } },
]

const loaded = shallowRef(OUTPUT_LAYOUTS)
/** Take the folder tables from the output adapters; yours come before the built-ins, so they win. */
export function useLayouts(adapters) {
  const found = (adapters || []).filter((a) => a.kind === 'output' && a.parts && !a.error).sort((a, b) => Number(!!a.builtin) - Number(!!b.builtin)).map((a) => ({ id: a.id, parts: a.parts }))
  loaded.value = found.length ? found : OUTPUT_LAYOUTS
}

/** A ComfyUI history gives a graph's absolute output folder (`workspace/comfy-shared/output/x`); the volume listing gives `x`. The same folder, one spelling. */
export const relativeFolder = (subfolder) => String(subfolder || '').replace(/^\/?(workspace\/)?comfy-shared\/output(\/|$)/, '').replace(/^\/+|\/+$/g, '')

/** Where a folder sits in a layout: { element, role, layout }, or null for a folder no layout describes. */
export function placeOf(subfolder, layouts = loaded.value) {
  const parts = relativeFolder(subfolder).split('/')
  if (parts.length < 2) return null
  const part = parts[parts.length - 1].toLowerCase()
  const layout = layouts.find((l) => Object.hasOwn(l.parts, part))
  return layout ? { element: parts.slice(0, -1).join('/'), role: layout.parts[part], layout: layout.id } : null
}

/** The runs with every file's folder in the one spelling, so the same file from two sources is the same file. */
export const normalizeRuns = (runs) => (runs || []).map((r) => ({ ...r, files: (r.files || []).map((f) => (f.type === 'temp' || !f.subfolder ? f : { ...f, subfolder: relativeFolder(f.subfolder) })) }))

/** The element all of a run's saved files belong to, or '' (a run that also writes elsewhere stays as it is). */
const elementOf = (r) => {
  const found = new Set((r.files || []).filter((f) => f.type !== 'temp').map((f) => placeOf(f.subfolder)?.element || ''))
  return found.size === 1 ? [...found][0] : ''
}

/** The runs of one element's folders (`L`, `R`, `proxy`: a volume listing gives one run each) as ONE run at the place of the first, each file once. */
export function mergeElementRuns(runs) {
  const groups = new Map()
  for (const r of runs || []) { const k = elementOf(r); if (k) { if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r) } }
  const done = new Set(), out = []
  for (const r of runs || []) {
    const k = elementOf(r), g = k ? groups.get(k) : null
    if (!g || g.length < 2) { out.push(r); continue }
    if (done.has(k)) continue
    done.add(k)
    const files = new Map()
    for (const f of g.flatMap((m) => m.files || [])) { const id = `${f.type || 'output'}/${f.subfolder || ''}/${f.filename}`; files.set(id, { ...f, ...files.get(id), ...(f.bytes != null ? { bytes: f.bytes } : {}) }) }
    const named = g.find((m) => m.workflow) || g[0]
    const newest = g.reduce((a, b) => (String(b.started_at || '') > String(a.started_at || '') ? b : a))
    out.push({ ...named, started_at: newest.started_at, files: [...files.values()], ...(named.folder ? { folder: k } : {}) })
  }
  return out
}

const layoutFiles = (files, element, eye) => (files || []).filter((f) => f.kind === 'video' && placeOf(f.subfolder)?.element === element && eyeRoleOf(f.filename) === eye)
/** The slot's only .mp4 was written empty: the slot says so (the ProRes .mov beside it cannot be drawn here). */
export const layoutEmpty = (files, element, eye) => { const m = layoutFiles(files, element, eye).filter((f) => /\.mp4$/i.test(f.filename)); return m.length && m.every((f) => f.bytes === 0) ? m[0] : null }
/** The video of an element's eye slot: one in the element's folders whose name carries that eye; an empty file never, an .mp4 (it plays here) before a .mov. */
export function layoutVideo(files, element, eye) {
  const all = layoutFiles(files, element, eye), vids = all.filter((f) => f.bytes !== 0)
  const mp4 = vids.find((f) => /\.mp4$/i.test(f.filename))
  return mp4 || (layoutEmpty(files, element, eye) ? null : vids[0] || null)
}

/** The newest H.264 of a sequence's own review videos (the core matches them by the frames' clip name under output/deliver/<shot>/v###/); a ProRes-only version cannot play here and is passed over. */
export function reviewSlotVideo(deliverables) {
  const list = (deliverables || []).filter((d) => d.exists_remote && d.shot && d.version).sort((a, b) => String(b.version).localeCompare(String(a.version), undefined, { numeric: true }))
  for (const d of list) {
    const name = (d.files || []).map((f) => (typeof f === 'string' ? f : f?.name || '')).find((n) => /\.mp4$/i.test(n))
    if (name) return { filename: name, subfolder: `deliver/${d.shot}/${d.version}`, type: 'output', kind: 'video', version: d.version }
  }
  return null
}
/** A name that says it is one eye or side by side, so it is never also shown as the Overall video. */
export const namesAnotherSlot = (name) => { const n = String(name || ''); return eyeStemOf(n) !== n && eyeRoleOf(n) !== 'overall' }
