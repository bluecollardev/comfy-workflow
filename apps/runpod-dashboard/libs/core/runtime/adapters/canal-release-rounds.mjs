/**
 * A canalv2 release as Bryn stages it (v051): one folder holding the NF rounds, the NonNF graphs and the pack's release files.
 *
 *   <release>/workflows/<round>/<shot>/<shot>__main__<round>.json (+ _api.json)     the NF rounds, Brynley naming
 *   <release>/NonNF/<shot>/<shot>__v051.json (+ _api.json)                          the NonNF graphs, no variant and no round in the name
 *   <release>/ComfyUI-CanalV2-v051.zip, Pack_manifest.json, Manager/, README.md ... release records
 *
 * What it does: plans copying every graph onto the volume under the PROJECT folder (docs/CANALV2-VOLUME-CONTRACT.md):
 *   workflows/canalv2/<round>/<shot>/<shot>__<variant>__<round>.json. The NF graphs keep their names. The NonNF graphs are renamed ON COPY
 *   to the NF convention, so one naming rule holds for every round (Lucas, 2026-12-12): the round is `nonnf-<version>` and the variant `main`.
 *   The staged files are never touched; the copy is a new file under a new name, with the same bytes.
 *
 * Detects: a release folder, that is a folder holding NonNF/<shot>/<shot>__vNNN.json graphs, or workflows/<round>/<shot>/<shot>__main__<round>.json
 *   graphs next to a Pack_manifest.json. A plain workflows/ round folder with no manifest is left to brynley-rounds.
 *
 * Maps:
 *   workflows/<round>/<shot>/<name>                 -> workflows/canalv2/<round>/<shot>/<same name>
 *   NonNF/<shot>/<shot>__<ver>[_api].json           -> workflows/canalv2/nonnf-<ver>/<shot>/<shot>__main__nonnf-<ver>[_api].json
 *
 *   <release>/<pack>.zip                            -> node-packs/canalv2/<round>/<pack>/_incoming/<pack>.zip      (per round, ADR-101; arrives inside the pack's folder; the loader never reads a ZIP)
 *   <release>/Pack_manifest.json                    -> node-packs/canalv2/<round>/<pack>/_incoming/Pack_manifest.json   (only when the release has exactly one ZIP)
 *   <round> is the release's NF round when it has exactly one, or the `round` option; with none or several the pack goes without a round folder, with a warning.
 *   <pack> is the ZIP's name without .zip (ComfyUI-CanalV2-v051.zip -> ComfyUI-CanalV2-v051). The pack itself is unpacked into node-packs/canalv2/<pack>/
 *   by its own step: a ZIP is not unpacked here, and nothing in <pack>/_incoming/ is loaded.
 *
 * Leaves in place (noted, never copied): Manager/ (the patch is for the app, not the volume), README.md, *.csv and the nf/nonnf maps
 *   (release records), and any .json under NonNF/ that is not named <shot>__vNNN[_api].json.
 *
 * Needs / assumes: one graph and one _api twin per shot (a shot missing one is a warning). Nothing is flattened or overwritten.
 *
 * Limits: LOCKED_SHOTS (Binc's rules: client-approved shots are never edited or run by us) are copied for reference and flagged; the record of what
 *   is locked is the BH console, not this file. Read-only, plans only; the upload is the manager's sync.
 */

const PROJECT = 'canalv2'
const LOCKED_SHOTS = new Set(['cgi-042'])
const NF_NAMED = /^(.+?)__(.+?)__(.+?)(_api)?\.json$/i          // <shot>__<variant>__<round>[_api].json
const NONNF_NAMED = /^(.+?)__(v\d+[a-z]?)(_api)?\.json$/i       // <shot>__<ver>[_api].json; <ver> is vNNN or vNNNa (a re-cut: v051a)
const segs = (path) => path.split('/').filter(Boolean)

/** Where a staged file sits: an NF graph, a NonNF graph, or something else. */
function classify(path) {
  const p = segs(path), name = p[p.length - 1]
  const w = p.findIndex((s) => s.toLowerCase() === 'workflows')
  if (w >= 0 && p.length - w === 4 && /\.json$/i.test(name)) return { kind: 'nf', round: p[w + 1], shot: p[w + 2], name }
  const n = p.findIndex((s) => s.toLowerCase() === 'nonnf')
  if (n >= 0 && p.length - n === 3 && /\.json$/i.test(name)) return { kind: 'nonnf', shot: p[n + 1], name }
  return { kind: 'other', name, depth: p.length }
}

export default {
  id: 'canal-release-rounds',
  name: 'Canal release (NF rounds + NonNF graphs): import a folder',
  layout: 'workflows/canalv2/<round>/<shot>/<shot>__<variant>__<round>.json',   // shown under the name in Default Configuration
  version: 1,
  kind: 'round',   // rounds of per-shot graphs

  async detect(root, ctx) {
    const files = (await ctx.list('.', { recursive: true })).filter((f) => !f.isDir)
    let nf = 0, nonnf = 0, other = 0, manifest = false
    const shots = new Set()
    for (const f of files) {
      const c = classify(f.path)
      if (/^Pack_manifest\.json$/i.test(c.name) && segs(f.path).length <= 2) manifest = true
      if (c.kind === 'nf') {
        const m = NF_NAMED.exec(c.name)
        if (m && m[1].toLowerCase() === c.shot.toLowerCase() && m[3] === c.round) { nf++; shots.add(c.shot.toLowerCase()) } else other++
      } else if (c.kind === 'nonnf') {
        const m = NONNF_NAMED.exec(c.name)
        if (m && m[1].toLowerCase() === c.shot.toLowerCase()) { nonnf++; shots.add(c.shot.toLowerCase()) } else other++
      }
    }
    // a release has NonNF graphs, or NF graphs beside the pack's manifest; a bare workflows/ round is brynley-rounds'
    if (!(nonnf > 0 || (nf > 0 && manifest))) return { match: 0, evidence: [] }
    const graphs = nf + nonnf
    return { match: Math.round((0.6 + 0.4 * (graphs / (graphs + other))) * 100) / 100, evidence: [`${shots.size} shot folders: ${nf} NF graph file(s) under workflows/, ${nonnf} NonNF graph file(s) under NonNF/${manifest ? ', Pack_manifest.json at the root' : ''}`] }
  },

  async plan(root, ctx) {
    const ops = [], findings = []
    const files = (await ctx.list('.', { recursive: true })).filter((f) => !f.isDir)
    const parent = String(ctx.options && typeof ctx.options.parent === 'string' ? ctx.options.parent : PROJECT).replace(/^\/+|\/+$/g, '')
    const prefix = `workflows/${parent ? parent + '/' : ''}`
    const seen = new Set(), perShot = new Map(), rounds = new Set(), locked = new Set()
    let copied = 0, arrived = 0
    // the pack's release files arrive INSIDE the pack's folder: node-packs/<project>/<pack>/_incoming/ (the pack is named like its ZIP)
    const zips = files.filter((f) => { const c = classify(f.path); return c.kind === 'other' && /\.zip$/i.test(c.name) && c.depth <= 2 })
    const packOf = (path) => segs(path).pop().replace(/\.zip$/i, '')
    const goodPack = (n) => /^[A-Za-z0-9][\w.-]{0,100}$/.test(n)
    // ADR-101 (2026-12-12 night): node packs go per round, node-packs/<project>/<round>/<pack>/. The round is the release's NF round when it has exactly one
    // (or the `round` option); with none or several there is no round to name, so the pack goes where it went before and the findings say to pick one.
    const nfRounds = new Set(files.map((f) => classify(f.path)).filter((c) => c.kind === 'nf').map((c) => c.round))
    const optRound = ctx.options && typeof ctx.options.round === 'string' ? ctx.options.round.replace(/^\/+|\/+$/g, '') : ''
    const packRound = optRound || (nfRounds.size === 1 ? [...nfRounds][0] : '')
    const incoming = (pack) => `node-packs/${parent ? parent + '/' : ''}${packRound ? packRound + '/' : ''}${pack}/_incoming/`
    const tally = (key, api) => { const r = perShot.get(key) || { graph: 0, api: 0 }; if (api) r.api++; else r.graph++; perShot.set(key, r) }
    for (const f of files) {
      const c = classify(f.path)
      let to = '', key = ''
      if (c.kind === 'nf') {
        const m = NF_NAMED.exec(c.name)
        if (!m) { findings.push({ level: 'warn', text: `${c.name} is not named <shot>__<variant>__<round>.json; copied under ${c.round}/${c.shot}/ as it is`, path: f.path }) }
        else {
          if (m[1].toLowerCase() !== c.shot.toLowerCase()) findings.push({ level: 'warn', text: `${c.name} sits in ${c.shot}/ but names shot ${m[1]}`, path: f.path })
          if (m[3] !== c.round) findings.push({ level: 'warn', text: `${c.name} names round ${m[3]}, but sits in round folder ${c.round}`, path: f.path })
          tally(`${c.round}/${c.shot}`, !!m[4])
        }
        to = `${prefix}${c.round}/${c.shot}/${c.name}`; key = `${c.round}/${c.shot}`; rounds.add(c.round)
      } else if (c.kind === 'nonnf') {
        const m = NONNF_NAMED.exec(c.name)
        if (!m) { ops.push({ op: 'note', kind: 'reference', from: f.path, note: 'under NonNF/ but not named <shot>__vNNN[_api].json; left in place' }); findings.push({ level: 'warn', text: `${c.name} is not named ${c.shot}__vNNN[_api].json; not copied`, path: f.path }); continue }
        if (m[1].toLowerCase() !== c.shot.toLowerCase()) findings.push({ level: 'warn', text: `${c.name} sits in ${c.shot}/ but names shot ${m[1]}`, path: f.path })
        const round = `nonnf-${m[2].toLowerCase()}`
        to = `${prefix}${round}/${c.shot}/${c.shot}__main__${round}${m[3] ? '_api' : ''}.json`; key = `${round}/${c.shot}`; rounds.add(round)
        tally(key, !!m[3])
      } else {
        const top = segs(f.path)[0] || ''
        const isZip = /\.zip$/i.test(c.name) && c.depth <= 2, isManifest = /^Pack_manifest\.json$/i.test(c.name) && c.depth <= 2
        const pack = isZip ? packOf(f.path) : isManifest && zips.length === 1 ? packOf(zips[0].path) : ''
        if (pack && goodPack(pack)) {   // the release arrives inside its pack's _incoming/, where nothing is loaded
          const to = `${incoming(pack)}${c.name}`
          if (seen.has(to)) { findings.push({ level: 'problem', text: `Two files map to ${to}; the second is skipped`, path: f.path }); continue }
          seen.add(to); arrived++
          ops.push({ op: 'copy', kind: isZip ? 'node-pack' : 'manifest', from: f.path, to, bytes: f.bytes })
          continue
        }
        if (isManifest) { findings.push({ level: zips.length > 1 ? 'warn' : 'info', text: zips.length > 1 ? `Pack_manifest.json: ${zips.length} pack ZIPs in the release, so it is not attached to one; left in place` : 'Pack_manifest.json: no pack ZIP in the release to keep it with; left in place', path: f.path }); ops.push({ op: 'note', kind: 'manifest', from: f.path, note: "the pack's file hashes: no single pack ZIP to keep it with; left in place" }); continue }
        if (isZip) findings.push({ level: 'warn', text: `${c.name}: not a usable pack folder name; not planned`, path: f.path })
        const note = /^manager$/i.test(top) ? 'Manager patch: for the app, not the volume'
          : c.depth <= 2 ? 'release record; left in place'
          : 'not a graph under a shot folder; left in place'
        ops.push({ op: 'note', kind: 'reference', from: f.path, note })
        continue
      }
      if (LOCKED_SHOTS.has(c.shot.toLowerCase())) locked.add(c.shot)
      if (seen.has(to)) { findings.push({ level: 'problem', text: `Two files map to ${to}; the second is skipped`, path: f.path }); continue }
      seen.add(to)
      ops.push({ op: 'copy', kind: 'workflow', from: f.path, to, bytes: f.bytes })
      copied++
    }
    if (!copied) return { ops, findings: [{ level: 'problem', text: 'No canal release found: expected workflows/<round>/<shot>/<shot>__<variant>__<round>.json and/or NonNF/<shot>/<shot>__vNNN.json.' }] }
    for (const [k, r] of [...perShot.entries()].sort()) if (r.graph !== r.api) findings.push({ level: 'warn', text: `${k}: ${r.graph} graph(s) and ${r.api} _api twin(s); expected one of each`, path: k })
    for (const s of [...locked].sort()) findings.push({ level: 'warn', text: `${s} is a locked / client-approved shot (Binc's rules): copied for reference, never edit or run it`, path: s })
    findings.push({ level: 'info', text: `${[...rounds].sort().join(', ')}: ${copied} graph file(s) planned into ${prefix}<round>/<shot>/; NonNF names were changed on copy, the staged files stay as they are` })
    if (arrived && !packRound) findings.push({ level: 'warn', text: `The release has ${nfRounds.size ? nfRounds.size + ' rounds (' + [...nfRounds].sort().join(', ') + ')' : 'no NF round'}, so its pack was planned into node-packs/${parent ? parent + '/' : ''}<pack>/ without a round folder, where the pod loader does read it but ADR-101 puts packs per round: pass the round option (round=<round>) to place it under node-packs/${parent ? parent + '/' : ''}<round>/<pack>/` })
    if (arrived) findings.push({ level: 'info', text: `${arrived} pack release file(s) planned into node-packs/${parent ? parent + '/' : ''}${packRound ? packRound + '/' : ''}<pack>/_incoming/: they arrive there and nothing in _incoming/ is loaded; unpack the pack into node-packs/${parent ? parent + '/' : ''}<pack>/ itself, with __init__.py directly inside` })
    else findings.push({ level: 'info', text: 'No pack ZIP at the top of the release: nothing planned into node-packs/' })
    return { ops, findings }
  },
}
