/**
 * The nf rounds: a round folder of per-shot graphs for the nf (stereo conversion) shots, laid out the way the
 * canalv2 volumes keep them: workflows/canalv2/<round>/nf-NN/<run folder>/nf-NN_graph_<ver>_<tag>.json (+ the _api twin).
 *
 * What it does: reads a round folder as it was staged (for example nf-4k-v18_pod_2026-12-03_v001/, with a workflows/
 *   folder inside, or a folder holding several such rounds) and plans copying every nf graph onto the volume's
 *   ComfyUI-Shared workflows folder with the hierarchy UNCHANGED: same folders, same file names, same bytes. Nothing is
 *   opened, so extra.slug and the model paths inside a graph are exactly what was staged.
 *
 * Detects: a folder with a workflows/ folder (at any depth) under which nf-NN shot folders hold a run folder with
 *   nf-NN_graph_<ver>_<tag>.json; e.g. nf-01/nf-01_conversion-warp_4k-pod_20261203-1314/nf-01_graph_v013_pod.json.
 *
 * Maps:
 *   <...>/workflows/<project>/<round>/nf-NN/<run>/nf-NN_graph_<ver>_<tag>.json       -> workflows/<project>/<round>/nf-NN/<run>/<same name>
 *   <...>/workflows/<project>/<round>/nf-NN/<run>/nf-NN_graph_<ver>_<tag>_api.json   -> the same folder
 *   (the path from the workflows/ folder on is kept as it is; the staging folder around it is dropped)
 *
 * Leaves in place: MANIFEST.md and any .diff at the round's root (documentation, they stay on the staging machine);
 *   shot folders that are not nf-NN (another round's work, another agent's scope) are noted and skipped; anything that
 *   is not a .json graph (plates, models, node packs, runners) is noted, never copied.
 *
 * Needs / assumes: names follow nf-NN_graph_<ver>_<tag>[_api].json inside one run folder per shot. A .json under an
 *   nf shot that does not is still copied, as it is, with a warning. A shot with a graph but no _api twin (or the
 *   reverse) is a warning. Nothing is renamed, flattened or overwritten.
 *
 * Limits: scope is strictly nf. No lock list is kept here (Binc's record is the tracker); the core applies its own rules.
 *   Read-only, plans only. The upload to the volume is the manager's sync, not this adapter.
 */

const NF_SHOT = /^nf-\d{2,4}[a-z]?$/i
const GRAPH = /^(nf-\d{2,4}[a-z]?)_graph_(v\d+)_(.+?)(_api)?\.json$/i   // nf-01_graph_v013_pod.json, nf-01_graph_v013_pod_api.json

export default {
  id: 'nf-rounds',
  name: "Stereo (nf) rounds: import a folder",
  layout: "workflows/<project>/<round>/nf-NN/<run>/nf-NN_graph_<ver>_<tag>.json",   // shown under the name in Default Configuration
  version: 1,
  kind: 'round',   // a round of per-shot graphs

  async detect(root, ctx) {
    const files = (await ctx.list('.', { recursive: true })).filter((f) => !f.isDir)
    let graphs = 0, shots = new Set(), other = 0
    for (const f of files) {
      const p = f.path.split('/').filter(Boolean)
      const w = p.indexOf('workflows')
      if (w < 0 || p.length - w < 4) continue
      const shot = p[p.length - 3], m = GRAPH.exec(p[p.length - 1])
      if (NF_SHOT.test(shot) && m && m[1].toLowerCase() === shot.toLowerCase()) { graphs++; shots.add(shot.toLowerCase()) }
      else if (/\.json$/i.test(p[p.length - 1])) other++
    }
    if (!graphs) return { match: 0, evidence: [] }
    return { match: Math.round((0.6 + 0.4 * (graphs / (graphs + other))) * 100) / 100, evidence: [`${shots.size} nf shot folders, ${graphs} graphs named nf-NN_graph_<ver>_<tag>[_api].json under workflows/`] }
  },

  async plan(root, ctx) {
    const ops = [], findings = []
    const files = (await ctx.list('.', { recursive: true })).filter((f) => !f.isDir)
    const seen = new Set()
    const perShot = new Map()   // shot -> { graph, api }
    let skippedShots = new Set(), copied = 0
    for (const f of files) {
      const p = f.path.split('/').filter(Boolean)
      const name = p[p.length - 1]
      const w = p.indexOf('workflows')
      if (w < 0) {
        if (p.length <= 2 && (/^MANIFEST\.md$/i.test(name) || /\.diff$/i.test(name))) ops.push({ op: 'note', kind: 'reference', from: f.path, note: 'round documentation; stays on the staging machine' })
        else ops.push({ op: 'note', kind: 'reference', from: f.path, note: 'not under workflows/; left in place' })
        continue
      }
      if (p.length - w < 4) { ops.push({ op: 'note', kind: 'reference', from: f.path, note: 'sits above the shot folders; left in place' }); continue }
      const shot = p[p.length - 3]
      if (!NF_SHOT.test(shot)) { skippedShots.add(shot); continue }
      if (!/\.json$/i.test(name)) { ops.push({ op: 'note', kind: 'reference', from: f.path, note: 'not a graph; left in place' }); continue }
      const to = p.slice(w).join('/')
      if (seen.has(to)) { findings.push({ level: 'problem', text: `Two files map to ${to}; the second is skipped`, path: f.path }); continue }
      seen.add(to)
      const m = GRAPH.exec(name)
      const row = perShot.get(shot.toLowerCase()) || { graph: 0, api: 0 }
      if (!m) findings.push({ level: 'warn', text: `${name} is not named nf-NN_graph_<ver>_<tag>[_api].json; copied under ${shot}/ as it is`, path: f.path })
      else if (m[1].toLowerCase() !== shot.toLowerCase()) findings.push({ level: 'warn', text: `${name} sits in ${shot}/ but names shot ${m[1]}`, path: f.path })
      else if (m[4]) row.api++
      else row.graph++
      perShot.set(shot.toLowerCase(), row)
      ops.push({ op: 'copy', kind: 'workflow', from: f.path, to, bytes: f.bytes })
      copied++
    }
    if (!copied) return { ops, findings: [{ level: 'problem', text: 'No nf round found: expected workflows/<project>/<round>/nf-NN/<run>/nf-NN_graph_<ver>_<tag>.json.' }] }
    for (const [shot, r] of [...perShot.entries()].sort()) {
      if (r.graph !== r.api) findings.push({ level: 'warn', text: `${shot}: ${r.graph} graph(s) and ${r.api} _api twin(s); expected one of each`, path: shot })
    }
    for (const s of [...skippedShots].sort()) findings.push({ level: 'info', text: `${s}/ is not an nf shot (out of scope for this adapter); skipped`, path: s })
    findings.push({ level: 'info', text: `${perShot.size} nf shot(s), ${copied} file(s) planned under workflows/, hierarchy and names unchanged` })
    return { ops, findings }
  },
}
