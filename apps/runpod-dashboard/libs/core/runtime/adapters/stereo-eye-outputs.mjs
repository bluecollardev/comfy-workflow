/**
 * Stereo shots: where a round writes, and which folder is which eye. A built-in OUTPUT adapter (preset, ADR-089).
 *
 * What it does: outputs(graphs, ctx) takes [{path, shot, text}] and answers the folder(s) under comfy-shared/output/ that
 *   hold the round's shot folders. A round's folder need not be named after the round: nf-v030-production_20261207 writes
 *   to output/nf-v030-production/<shot>/{LEFT,RIGHT,depth_cache}.
 *
 * Detects: nothing on this PC (it is handed graphs). detect/plan are present for the contract and never match.
 *
 * Maps: every "/workspace/comfy-shared/output/..." (or ComfyUI-Shared/output/) path in a graph -> the part before the
 *   shot's own segment; with no shot segment, the part before LEFT, RIGHT or depth_cache; else the path's first folder.
 *
 * Leaves in place: everything. It reads no file and writes none.
 *
 * Needs / assumes: graphs write absolute paths under the shared output folder.
 *
 * Limits: a graph that writes by a relative filename prefix (SaveImage) names no such path and yields no folder.
 */
const WRITTEN = /(?:comfy-shared|ComfyUI-Shared)\/output\/([A-Za-z0-9_.\-]+(?:\/[A-Za-z0-9_.\-]+)*)/g
const INSIDE = new Set(['left', 'right', 'depth_cache'])

export default {
  id: 'stereo-eye-outputs',
  name: 'Stereo shots: LEFT and RIGHT eye folders',
  version: 1,
  kind: 'output',
  layout: 'output/<folder>/<shot>/{LEFT,RIGHT}/<frame>.dpx (folder read from the graphs)',

  // the folders directly under a shot's folder, and the eye each one is (null: the file's own name says it, as for the videos in proxy)
  parts: { l: 'left', r: 'right', left: 'left', right: 'right', sbs: 'sbs', proxy: null },

  async detect() { return { match: 0, evidence: [] } },
  async plan() { return { ops: [], findings: [] } },

  async outputs(graphs) {
    const seen = new Map()
    for (const g of graphs) {
      for (const m of String(g.text || '').matchAll(WRITTEN)) {
        const parts = m[1].split('/')
        if (parts.some((p) => p === '..' || p.startsWith('.'))) continue
        const at = parts.findIndex((p) => p === g.shot || p.endsWith('-' + g.shot))
        let n = at >= 0 ? at : parts.findIndex((p) => INSIDE.has(p.toLowerCase()))
        if (n < 0) n = 1
        const folder = parts.slice(0, n).join('/')
        if (folder) seen.set(folder, (seen.get(folder) || 0) + 1)
      }
    }
    const folders = [...seen].sort((a, b) => b[1] - a[1]).map(([f]) => f)
    return { folders, findings: folders.length ? [] : [{ level: 'warn', text: 'no output path under comfy-shared/output/ in these graphs' }] }
  },
}
