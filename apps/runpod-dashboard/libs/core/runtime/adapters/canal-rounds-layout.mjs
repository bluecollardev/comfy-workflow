/**
 * The canal rounds (everything that is not nf), where they already sit: a round of pod graphs on a network volume under
 * comfy-shared/workflows/canalv2/<round>/<shot>/<run folder>/<shot>_pod.json (+ _pod_api.json and handoff.json). This is the ROUND
 * adapter of ADR-044 for that layout (canal-rounds copies a staged folder; this one only describes what is on the volume).
 *
 * What it does: describe(listing, ctx) takes the files of ONE round as [{path, bytes}] (paths relative to the round folder, e.g.
 *   archival-080/archival-080_pod_20261203-1314/archival-080_pod.json) and returns { kind, round, shots[], variants[], graphs[],
 *   locked[], findings[] }. It reads no file and no folder: the listing is all it gets (no network, no writes, same fence as plan).
 *
 * Detects: a listing whose first-level folders are shots (not nf-NN) holding a run folder with <shot>_pod.json. The folder detect/plan
 *   of the contract never match a folder on this PC: use canal-rounds to import a staged round.
 *
 * Maps: <shot>/<run>/<shot>_pod.json -> the graph path the pod's Workflows panel shows, <project>/<round>/<shot>/<run>/<file>
 *   (relative to workflows/; the project is options.parent, default canalv2). Graph .json files only: _pod_api.json twins and
 *   handoff.json are not graphs and are left out. The variant of a graph is `pod`.
 *
 * Leaves in place: everything. Nothing is renamed, moved, overwritten or deleted, and nothing is written.
 *
 * Needs / assumes: shot folders hold one run folder; nf-NN shots belong to nf-rounds-layout and are ignored with a note. Any shot with
 *   a graph under a 04_GRAPH folder is returned in locked[] and never run; the core adds its own rule.
 *
 * Limits: no shot is locked by name here (Binc's record is the tracker's locked column, not on the volume). `root` (canalv2) is the
 *   folder this adapter owns; the volume source picks this adapter or nf-rounds-layout per round by which one finds graphs.
 */

const NF_SHOT = /^nf-\d{2,4}[a-z]?$/i
const GRAPH = /^(.+)_pod\.json$/i
const isGraph = (name) => GRAPH.test(name)

export default {
  id: 'canal-rounds-layout',
  name: "Canal pod rounds: on the volume",
  layout: "workflows/canalv2/<round>/<shot>/<run>/<shot>_pod.json",   // shown under the name in Default Configuration
  version: 1,
  kind: 'round',
  root: 'canalv2', // the folder under workflows/ these rounds sit in; ROUNDS_ROOT or a call's `root` overrides it, '' means workflows/ itself

  async detect() { return { match: 0, evidence: [] } },
  async plan() { return { ops: [], findings: [{ level: 'info', text: 'canal-rounds-layout describes a round already on a volume; to copy a staged round folder onto the volume use the canal-rounds adapter.' }] } },

  async describe(listing, ctx) {
    const findings = [], round = ctx.roundName || ''
    const parent = String(ctx.options && typeof ctx.options.parent === 'string' ? ctx.options.parent : 'canalv2').replace(/^\/+|\/+$/g, '')
    const byShot = new Map(), graphs = [], nf = new Set()
    let ignored = 0
    for (const f of listing) {
      const parts = f.path.split('/').filter(Boolean)
      if (parts.length < 2) { ignored++; continue }
      const shot = parts[0], name = parts[parts.length - 1]
      if (NF_SHOT.test(shot)) { nf.add(shot); continue }
      if (!byShot.has(shot)) byShot.set(shot, { locked: false, graphs: 0 })
      if (!isGraph(name)) { ignored++; continue }
      const entry = byShot.get(shot)
      if (parts.slice(1, -1).some((p) => p.toUpperCase() === '04_GRAPH')) entry.locked = true
      const m = GRAPH.exec(name)
      if (m[1].toLowerCase() !== shot.toLowerCase()) findings.push({ level: 'warn', text: `${name} sits in ${shot}/ but names ${m[1]}`, path: f.path })
      entry.graphs++
      graphs.push({ path: `${parent ? parent + '/' : ''}${round ? round + '/' : ''}${f.path}`, shot, variant: 'pod', bytes: f.bytes || 0, locked: false })
    }
    const locked = [...byShot.entries()].filter(([, v]) => v.locked).map(([k]) => k).sort()
    for (const g of graphs) g.locked = locked.includes(g.shot) || g.path.toUpperCase().split('/').includes('04_GRAPH')
    for (const s of locked) findings.push({ level: 'warn', text: `${s} has graphs under 04_GRAPH: listed for reference, never run`, path: s })
    for (const [s, v] of byShot) if (!v.graphs) findings.push({ level: 'info', text: `${s}/ holds no graph`, path: s })
    if (nf.size) findings.push({ level: 'info', text: `${nf.size} nf shot folder(s) are the nf-rounds-layout adapter's; ignored here` })
    if (ignored) findings.push({ level: 'info', text: `${ignored} file(s) that are not graphs (_api twins, handoff.json, notes) were ignored` })
    const shots = [...byShot.entries()].filter(([, v]) => v.graphs).map(([k]) => k).sort()
    findings.push({ level: 'info', text: `${round || 'round'}: ${shots.length} shot(s), ${graphs.length} graph(s)` })
    graphs.sort((a, b) => (a.path < b.path ? -1 : 1))
    return { kind: 'round', round, shots, variants: graphs.length ? ['pod'] : [], graphs, locked, findings }
  },
}
