/**
 * Canal release rounds, where they already sit: a round of per-shot graphs under the project folder of a network volume,
 * comfy-shared/workflows/canalv2/<round>/<shot>/<shot>__<variant>__<round>.json (docs/CANALV2-VOLUME-CONTRACT.md). This is the ROUND adapter of
 * ADR-044 for rounds that canal-release-rounds placed (the v051 NF rounds, and the NonNF graphs renamed on copy to nonnf-v051): it copies nothing,
 * it reads a LISTING of the round and says what the round is, so Import Round can offer its shots and run them in place.
 *
 * What it does: describe(listing, ctx) takes the files of ONE round as [{path, bytes}] (paths relative to the round folder, e.g.
 *   archival-080/archival-080__main__nonnf-v051.json) and returns { kind, round, shots[], variants[], graphs[], locked[], findings[] }.
 *   It reads no file and no folder: the listing is all it gets (no network, no writes, same fence as plan).
 *
 * Detects: nothing on a folder (use canal-release-rounds to copy a release onto the volume).
 *
 * Maps: <shot>/<shot>__<variant>__<round>.json -> canalv2/<round>/<shot>/<same name> (relative to workflows/; the project is options.parent,
 *   default canalv2). Graph .json files only; *_api.json twins and *-inputs-manifest.json are not graphs and are left out.
 *
 * Leaves in place: everything. Nothing is renamed, moved, overwritten or deleted, and nothing is written.
 *
 * Needs / assumes: names follow <shot>__<variant>__<round>.json, or <shot>__<round>.json with no variant when the part after __ is the round's own
 *   name (Bryn's canalv2/v050a: carter-reframe__v050a.json, NF and non-NF shots in one round). A graph that follows neither is NOT counted (it is
 *   not this adapter's layout), so it never outbids nf-rounds-layout or canal-rounds-layout on the shared root. Any shot name counts, so a round
 *   that holds nf-NN and archival-NNN shots is described whole, where nf-rounds-layout lists only the nf shots.
 *
 * Limits: the locked list is a constant (cgi-042) plus the 04_GRAPH rule; Binc's record is the tracker's locked column and the BH console, which
 *   are not on the volume. Its `root` (canalv2) is where the volume source lists rounds when this adapter is chosen; it shares that root with
 *   nf-rounds-layout and canal-rounds-layout, and the core keeps whichever finds the most graphs in a round.
 */

const LOCKED_SHOTS = new Set(['cgi-042'])
const NAMED = /^(.+?)__(.+?)__(.+)\.json$/                            // <shot>__<variant>__<round>.json
const SHORT = /^(.+?)__(.+)\.json$/                                  // <shot>__<round>.json: no variant, as Bryn staged v050a (counted only when the last part IS the round)
const isGraph = (name) => /\.json$/i.test(name) && !/-inputs-manifest\.json$/i.test(name) && !/[-_]api\.json$/i.test(name)

export default {
  id: 'canal-release-rounds-layout',
  name: 'Canal release rounds: on the volume',
  layout: 'workflows/canalv2/<round>/<shot>/<shot>__<variant>__<round>.json',   // shown under the name in Default Configuration
  version: 1,
  kind: 'round',   // a round of per-shot graphs, read from a listing
  root: 'canalv2', // the folder under workflows/ these rounds sit in; the ROUNDS_ROOT setting or a call's `root` overrides it, '' means workflows/ itself

  // The folder contract: this adapter describes listings, it never matches a folder (canal-release-rounds copies those).
  async detect() { return { match: 0, evidence: [] } },
  async plan() { return { ops: [], findings: [{ level: 'info', text: 'canal-release-rounds-layout describes a round already on a volume; to copy a release folder onto the volume use the canal-release-rounds adapter' }] } },

  async describe(listing, ctx) {
    const findings = []
    const round = ctx.roundName || ''
    const parent = String(ctx.options && typeof ctx.options.parent === 'string' ? ctx.options.parent : 'canalv2').replace(/^\/+|\/+$/g, '')
    const byShot = new Map()
    const variants = new Set()
    const graphs = []
    let ignored = 0
    for (const f of listing) {
      const parts = f.path.split('/').filter(Boolean)
      if (parts.length < 2) { if (isGraph(parts[0] || '')) findings.push({ level: 'info', text: `${f.path} sits beside the shot folders, not in one; ignored`, path: f.path }); else ignored++; continue }
      const shot = parts[0]
      const name = parts[parts.length - 1]
      if (!byShot.has(shot)) byShot.set(shot, { locked: LOCKED_SHOTS.has(shot.toLowerCase()), graphs: 0 })
      if (!isGraph(name)) { ignored++; continue }
      const entry = byShot.get(shot)
      if (parts.slice(1, -1).some((p) => p.toUpperCase() === '04_GRAPH')) entry.locked = true
      const m = NAMED.exec(name) || (round ? (() => { const q = SHORT.exec(name); return q && q[2] === round ? [q[0], q[1], '', q[2]] : null })() : null)
      let variant = ''
      if (m) {
        variant = m[2]
        if (m[1].toLowerCase() !== shot.toLowerCase()) findings.push({ level: 'warn', text: `${name} sits in ${shot}/ but names shot ${m[1]}`, path: f.path })
        if (round && m[3] !== round) findings.push({ level: 'warn', text: `${name} names round ${m[3]}, not ${round}`, path: f.path })
        if (variant) variants.add(variant)
      } else { ignored++; findings.push({ level: 'info', text: `${name} is not named <shot>__<variant>__<round>.json or <shot>__<round>.json: left to the adapter that owns its layout`, path: f.path }); continue }
      entry.graphs++
      graphs.push({ path: `${parent ? parent + '/' : ''}${round ? round + '/' : ''}${f.path}`, shot, variant, bytes: f.bytes || 0, locked: false })
    }
    const locked = [...byShot.entries()].filter(([, v]) => v.locked).map(([k]) => k).sort()
    for (const g of graphs) g.locked = locked.includes(g.shot) || g.path.toUpperCase().split('/').includes('04_GRAPH')
    for (const s of locked) findings.push({ level: 'warn', text: `${s} is locked (client-approved, or its graphs sit under 04_GRAPH): listed for reference, never run`, path: s })
    for (const [s, v] of byShot) if (!v.graphs) findings.push({ level: 'info', text: `${s}/ holds no graph`, path: s })
    if (ignored) findings.push({ level: 'info', text: `${ignored} file(s) that are not graphs were ignored` })
    const shots = [...byShot.entries()].filter(([, v]) => v.graphs).map(([k]) => k).sort()
    findings.push({ level: 'info', text: `${round || 'round'}: ${shots.length} shot(s), ${graphs.length} graph(s), variants ${[...variants].sort().join(', ') || 'none'}` })
    graphs.sort((a, b) => (a.path < b.path ? -1 : 1))
    return { kind: 'round', round, shots, variants: [...variants].sort(), graphs, locked, findings }
  },
}
