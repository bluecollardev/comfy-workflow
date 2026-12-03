/**
 * The canal rounds (everything that is not nf): a staged round folder of per-shot pod graphs, laid out the way the canalv2
 * volumes keep them: workflows/canalv2/<round>/<shot>/<run folder>/<shot>_pod.json, <shot>_pod_api.json and handoff.json
 * (e.g. canal-non-nf-pod_2026-12-03_v001: 31 shots, 93 files).
 *
 * What it does: reads a staged round (a folder with workflows/ inside, or a folder of several) and plans copying every
 *   shot's three files onto the volume's ComfyUI-Shared workflows/ with the hierarchy UNCHANGED: same folders, same file
 *   names, same bytes. No file is opened, so a graph's paths, extra.slug and the checksums its handoff.json carries stay exactly
 *   as staged.
 *
 * Detects: a workflows/ folder (any depth) under which shot folders (not nf-NN) hold a run folder with <shot>_pod.json.
 *
 * Maps:
 *   <...>/workflows/<project>/<round>/<shot>/<run>/<shot>_pod.json, _pod_api.json, handoff.json -> workflows/<project>/<round>/<shot>/<run>/<same name>
 *
 * Leaves in place: MANIFEST.md at the round's root; plates/ (media, <category>/<shot>/Input/...) and contracts/ (the OCIO config)
 *   are noted, not copied: they land outside ComfyUI-Shared (the graphs read /workspace/canalv2/plates and /workspace/canalv2/contracts)
 *   and an adapter may only write into ComfyUI-Shared. They go up through the plates sync, with a named yes. nf-NN shots belong
 *   to the nf-rounds adapter and are skipped here. Anything that is not .json is noted, never copied.
 *
 * Needs / assumes: one run folder per shot holding <shot>_pod.json; the api twin and handoff.json beside it. A shot missing one of
 *   the three is a warning. Nothing is renamed, flattened or overwritten.
 *
 * Limits: scope is the non-nf shots. No lock list is kept here (Binc's record is the tracker); the core applies its own rules.
 *   Read-only, plans only; the upload is the manager's sync.
 */

const NF_SHOT = /^nf-\d{2,4}[a-z]?$/i
const GRAPH = /^(.+)_pod(_api)?\.json$/i
const HANDOFF = /^handoff\.json$/i

export default {
  id: 'canal-rounds',
  name: "Canal pod rounds: import a folder",
  layout: "workflows/<project>/<round>/<shot>/<run>/<shot>_pod.json",   // shown under the name in Default Configuration
  version: 1,
  kind: 'round',

  async detect(root, ctx) {
    const files = (await ctx.list('.', { recursive: true })).filter((f) => !f.isDir)
    let graphs = 0, other = 0
    const shots = new Set()
    for (const f of files) {
      const p = f.path.split('/').filter(Boolean), w = p.indexOf('workflows')
      if (w < 0 || p.length - w < 4) continue
      const shot = p[p.length - 3], m = GRAPH.exec(p[p.length - 1])
      if (NF_SHOT.test(shot)) continue
      if (m && !m[2] && m[1].toLowerCase() === shot.toLowerCase()) { graphs++; shots.add(shot.toLowerCase()) } else if (/\.json$/i.test(p[p.length - 1]) && !HANDOFF.test(p[p.length - 1]) && !m) other++
    }
    if (!graphs) return { match: 0, evidence: [] }
    return { match: Math.round((0.6 + 0.4 * (graphs / (graphs + other))) * 100) / 100, evidence: [`${shots.size} shot folders, ${graphs} graphs named <shot>_pod.json under workflows/`] }
  },

  async plan(root, ctx) {
    const ops = [], findings = [], seen = new Set(), perShot = new Map(), skipped = new Set()
    let copied = 0, plates = 0, contracts = 0
    for (const f of (await ctx.list('.', { recursive: true })).filter((x) => !x.isDir)) {
      const p = f.path.split('/').filter(Boolean), name = p[p.length - 1], w = p.indexOf('workflows')
      if (w < 0) {
        if (p[0] === 'plates') { plates++; continue }
        if (p[0] === 'contracts') { contracts++; continue }
        ops.push({ op: 'note', kind: 'reference', from: f.path, note: /^MANIFEST\.md$/i.test(name) ? 'round documentation; stays on the staging machine' : 'not under workflows/; left in place' })
        continue
      }
      if (p.length - w < 4) { ops.push({ op: 'note', kind: 'reference', from: f.path, note: 'sits above the shot folders; left in place' }); continue }
      const shot = p[p.length - 3]
      if (NF_SHOT.test(shot)) { skipped.add(shot); continue }
      if (!/\.json$/i.test(name)) { ops.push({ op: 'note', kind: 'reference', from: f.path, note: 'not a graph; left in place' }); continue }
      const to = p.slice(w).join('/')
      if (seen.has(to)) { findings.push({ level: 'problem', text: `Two files map to ${to}; the second is skipped`, path: f.path }); continue }
      seen.add(to)
      const row = perShot.get(shot) || { graph: 0, api: 0, handoff: 0 }
      const m = GRAPH.exec(name)
      if (HANDOFF.test(name)) row.handoff++
      else if (m && m[1].toLowerCase() === shot.toLowerCase()) { if (m[2]) row.api++; else row.graph++ }
      else findings.push({ level: 'warn', text: `${name} is not named <shot>_pod.json, _pod_api.json or handoff.json; copied under ${shot}/ as it is`, path: f.path })
      perShot.set(shot, row)
      ops.push({ op: 'copy', kind: 'workflow', from: f.path, to, bytes: f.bytes })
      copied++
    }
    if (!copied) return { ops, findings: [{ level: 'problem', text: 'No canal round found: expected workflows/<project>/<round>/<shot>/<run>/<shot>_pod.json.' }] }
    for (const [shot, r] of [...perShot].sort()) if (r.graph !== 1 || r.api !== 1 || r.handoff !== 1) findings.push({ level: 'warn', text: `${shot}: ${r.graph} graph, ${r.api} _api twin, ${r.handoff} handoff.json; expected one of each`, path: shot })
    if (plates) findings.push({ level: 'info', text: `${plates} plate file(s) under plates/ were left out: they land outside ComfyUI-Shared (/workspace/canalv2/plates), so they go up through the plates sync` })
    if (contracts) findings.push({ level: 'info', text: `${contracts} file(s) under contracts/ (the OCIO config) were left out for the same reason (/workspace/canalv2/contracts)` })
    for (const s of [...skipped].sort()) findings.push({ level: 'info', text: `${s}/ is an nf shot (the nf-rounds adapter's); skipped`, path: s })
    findings.push({ level: 'info', text: `${perShot.size} shot(s), ${copied} file(s) planned under workflows/, hierarchy and names unchanged` })
    return { ops, findings }
  },
}
