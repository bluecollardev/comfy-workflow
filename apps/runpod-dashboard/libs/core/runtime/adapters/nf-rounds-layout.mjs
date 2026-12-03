/**
 * The nf rounds, where they already sit: a round of nf (stereo conversion) graphs on a network volume under
 * comfy-shared/workflows/canalv2/<round>/nf-NN/<run folder>/nf-NN_graph_<ver>_<tag>.json. This is the ROUND adapter of
 * ADR-044 for that layout (ADR-073) (nf-rounds copies a staged folder; this one only describes what is already on the volume).
 *
 * What it does: describe(listing, ctx) takes the files of ONE round as [{path, bytes}] (paths relative to the round
 *   folder, e.g. nf-01/nf-01_conversion-warp_4k-pod_20261203-1314/nf-01_graph_v013_pod.json) and returns
 *   { kind, round, shots[], variants[], graphs[], locked[], findings[] }. It reads no file and no folder: the listing is
 *   all it gets (no network, no writes, same fence as plan).
 *
 * Detects: a listing whose first level folders are nf-NN shots, each holding a run folder with graphs named
 *   nf-NN_graph_<ver>_<tag>.json. The folder detect/plan of the adapter contract are present but never match a folder on
 *   this PC: use nf-rounds to import a staged round folder.
 *
 * Maps: <shot>/<run>/<file>.json -> the graph path the pod's Workflows panel shows, <project>/<round>/<shot>/<run>/<file>
 *   (relative to workflows/; the project is options.parent, default canalv2). Graph .json files only; *_api.json twins
 *   and *-inputs-manifest.json are not graphs and are left out; anything that is not .json is ignored. The variant of a
 *   graph is <ver>_<tag> (v013_pod).
 *
 * Leaves in place: everything. Nothing is renamed, moved, overwritten or deleted, and nothing is written.
 *
 * Needs / assumes: shot folders are nf-NN and the graph file names the same shot. A graph that does not follow the name
 *   is listed under its shot with a warning; a folder that is not an nf shot is ignored with a note (scope is strictly nf).
 *   LOCKED: any shot with a graph under a 04_GRAPH folder is returned in locked[] and never run; the core adds its own rule.
 *
 * Limits: no shot is locked by name here (Binc's record is the tracker's locked column, not on the volume). Its `root`
 *   (canalv2) is where the volume source lists rounds when this adapter is chosen; edit it here, or override it with ROUNDS_ROOT.
 */

const NF_SHOT = /^nf-\d{2,4}[a-z]?$/i
const NAMED = /^(nf-\d{2,4}[a-z]?)_graph_(v\d+)_(.+)\.json$/i            // nf-01_graph_v013_pod.json
const isGraph = (name) => /\.json$/i.test(name) && !/-inputs-manifest\.json$/i.test(name) && !/[-_]api\.json$/i.test(name)

export default {
  id: 'nf-rounds-layout',
  name: "Stereo (nf) rounds: on the volume",
  layout: "workflows/canalv2/<round>/nf-NN/<run>/nf-NN_graph_<ver>_<tag>.json",   // shown under the name in Default Configuration
  version: 1,
  kind: 'round',   // a round of per-shot graphs, read from a listing
  root: 'canalv2', // the folder under workflows/ these rounds sit in; the ROUNDS_ROOT setting or a call's `root` overrides it, '' means workflows/ itself

  // The folder contract: this adapter describes listings, it never matches a folder (nf-rounds copies those).
  async detect() { return { match: 0, evidence: [] } },
  async plan() { return { ops: [], findings: [{ level: 'info', text: 'nf-rounds-layout describes a round already on a volume; to copy a staged round folder onto the volume use the nf-rounds adapter.' }] } },

  async describe(listing, ctx) {
    const findings = []
    const round = ctx.roundName || ''
    const parent = String(ctx.options && typeof ctx.options.parent === 'string' ? ctx.options.parent : 'canalv2').replace(/^\/+|\/+$/g, '')
    const byShot = new Map()
    const variants = new Set()
    const graphs = []
    let ignored = 0
    const outOfScope = new Set()
    for (const f of listing) {
      const parts = f.path.split('/').filter(Boolean)
      if (parts.length < 2) { if (isGraph(parts[0] || '')) findings.push({ level: 'info', text: `${f.path} sits beside the shot folders, not in one; ignored`, path: f.path }); else ignored++; continue }
      const shot = parts[0]
      const name = parts[parts.length - 1]
      if (!NF_SHOT.test(shot)) { outOfScope.add(shot); continue }
      if (!byShot.has(shot)) byShot.set(shot, { locked: false, graphs: 0 })
      if (!isGraph(name)) { ignored++; continue }
      const entry = byShot.get(shot)
      if (parts.slice(1, -1).some((p) => p.toUpperCase() === '04_GRAPH')) entry.locked = true
      const m = NAMED.exec(name)
      let variant = ''
      if (m) {
        variant = `${m[2]}_${m[3]}`
        if (m[1].toLowerCase() !== shot.toLowerCase()) findings.push({ level: 'warn', text: `${name} sits in ${shot}/ but names shot ${m[1]}`, path: f.path })
        variants.add(variant)
      } else findings.push({ level: 'warn', text: `${name} is not named nf-NN_graph_<ver>_<tag>.json; listed under ${shot}/ as it is`, path: f.path })
      entry.graphs++
      graphs.push({ path: `${parent ? parent + '/' : ''}${round ? round + '/' : ''}${f.path}`, shot, variant, bytes: f.bytes || 0, locked: false })
    }
    const locked = [...byShot.entries()].filter(([, v]) => v.locked).map(([k]) => k).sort()
    for (const g of graphs) g.locked = locked.includes(g.shot) || g.path.toUpperCase().split('/').includes('04_GRAPH')
    for (const s of locked) findings.push({ level: 'warn', text: `${s} has graphs under 04_GRAPH: listed for reference, never run`, path: s })
    for (const [s, v] of byShot) if (!v.graphs) findings.push({ level: 'info', text: `${s}/ holds no graph`, path: s })
    for (const s of [...outOfScope].sort()) findings.push({ level: 'info', text: `${s}/ is not an nf shot (out of scope for this adapter); ignored`, path: s })
    if (ignored) findings.push({ level: 'info', text: `${ignored} file(s) that are not graphs were ignored` })
    const shots = [...byShot.entries()].filter(([, v]) => v.graphs).map(([k]) => k).sort()
    findings.push({ level: 'info', text: `${round || 'round'}: ${shots.length} nf shot(s), ${graphs.length} graph(s), variants ${[...variants].sort().join(', ') || 'none'}` })
    graphs.sort((a, b) => (a.path < b.path ? -1 : 1))
    return { kind: 'round', round, shots, variants: [...variants].sort(), graphs, locked, findings }
  },
}
