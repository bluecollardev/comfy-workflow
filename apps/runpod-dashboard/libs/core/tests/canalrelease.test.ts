import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import * as im from '../src/imports.js'
import { scratch } from './helpers.js'

let dir: string
beforeEach(() => { dir = scratch() })
const put = (root: string, rel: string, text = '{}') => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text) }

const NF22 = 'nf-dec11-correction-22-v051', NF27 = 'nf-dec11-correction-27-v051'

/** A v051 release as Bryn stages it (2026-12-11): NF rounds under workflows/, NonNF graphs under NonNF/<shot>/ named <shot>__v051, and the pack's release files at the root. */
function release(base: string) {
  const root = join(base, 'v051')
  put(root, 'ComfyUI-CanalV2-v051.zip', 'PK'); put(root, 'Pack_manifest.json'); put(root, 'README.md', '# v051'); put(root, 'Node_binding_index.csv', 'a,b')
  put(root, 'nf_map.json'); put(root, 'nonnf_map.json'); put(root, 'Manager/manager-v051-aliases.patch', 'diff'); put(root, 'Manager/README.md', '# m')
  for (const [round, shots] of [[NF22, ['41', '43']], [NF27, ['42']]] as const) for (const n of shots) {
    put(root, `workflows/${round}/nf-${n}/nf-${n}__main__${round}.json`); put(root, `workflows/${round}/nf-${n}/nf-${n}__main__${round}_api.json`)
  }
  for (const s of ['archival-071', 'cgi-042']) { put(root, `NonNF/${s}/${s}__v051.json`); put(root, `NonNF/${s}/${s}__v051_api.json`) }
  put(root, 'NonNF/archival-077/notes.json')   // not a graph name
  return root
}

describe('canal-release-rounds (a staged release folder)', () => {
  it('is a built-in round adapter and the first to recognise a release; a bare workflows/ folder stays with brynley-rounds', async () => {
    const d = await im.detect(release(dir))
    expect(d[0]).toMatchObject({ id: 'canal-release-rounds' }); expect(d[0].match).toBeGreaterThan(0.8)
    expect((await im.list()).find((r) => r.id === 'canal-release-rounds')).toMatchObject({ builtin: true, kind: 'round' })
    const bare = join(dir, 'bare'); put(bare, `workflows/${NF22}/nf-41/nf-41__main__${NF22}.json`); put(bare, `workflows/${NF22}/nf-41/nf-41__main__${NF22}_api.json`)
    const b = await im.detect(bare)
    expect(b.find((x) => x.id === 'canal-release-rounds')?.match).toBe(0)
  }, 30000)

  it('puts every graph under workflows/canalv2/<round>/<shot>/, keeps the NF names and renames the NonNF graphs on copy', async () => {
    const p = await im.plan(release(dir), 'canal-release-rounds')
    const copies = p.ops.filter((o) => o.op === 'copy' && o.kind === 'workflow')
    expect(copies.map((o) => `${o.from} -> ${o.to}`).sort()).toEqual([
      `NonNF/archival-071/archival-071__v051.json -> workflows/canalv2/nonnf-v051/archival-071/archival-071__main__nonnf-v051.json`,
      `NonNF/archival-071/archival-071__v051_api.json -> workflows/canalv2/nonnf-v051/archival-071/archival-071__main__nonnf-v051_api.json`,
      `NonNF/cgi-042/cgi-042__v051.json -> workflows/canalv2/nonnf-v051/cgi-042/cgi-042__main__nonnf-v051.json`,
      `NonNF/cgi-042/cgi-042__v051_api.json -> workflows/canalv2/nonnf-v051/cgi-042/cgi-042__main__nonnf-v051_api.json`,
      ...[[NF22, '41'], [NF22, '43'], [NF27, '42']].flatMap(([r, n]) => [`workflows/${r}/nf-${n}/nf-${n}__main__${r}.json`, `workflows/${r}/nf-${n}/nf-${n}__main__${r}_api.json`].map((f) => `${f} -> workflows/canalv2/${r}/nf-${n}/nf-${n}__main__${r}${f.endsWith('_api.json') ? '_api' : ''}.json`)),
    ].sort())
    expect(p.findings.some((f) => f.level === 'problem')).toBe(false)
  }, 30000)

  it('plans the pack ZIP and manifest into the pack\'s own _incoming/, where the loader reads nothing; the ZIP is copied as it is, never unpacked', async () => {
    const p = await im.plan(release(dir), 'canal-release-rounds')
    const arrived = p.ops.filter((o) => o.op === 'copy' && o.kind !== 'workflow')
    expect(arrived.map((o) => `${o.kind}: ${o.from} -> ${o.to}`).sort()).toEqual([
      'manifest: Pack_manifest.json -> node-packs/canalv2/ComfyUI-CanalV2-v051/_incoming/Pack_manifest.json',
      'node-pack: ComfyUI-CanalV2-v051.zip -> node-packs/canalv2/ComfyUI-CanalV2-v051/_incoming/ComfyUI-CanalV2-v051.zip',
    ])
    expect(p.findings.some((f) => f.level === 'info' && /2 pack release file\(s\) planned into node-packs\/canalv2\/<pack>\/_incoming\//.test(f.text))).toBe(true)
    // nothing is planned into a pack's own folder outside _incoming/
    expect(p.ops.filter((o) => o.op === 'copy').every((o) => /^(workflows\/canalv2\/|node-packs\/canalv2\/[^/]+\/_incoming\/)/.test(o.to!))).toBe(true)
  }, 30000)

  it('takes a re-cut version with a letter (v051a): NonNF round nonnf-v051a, and the pack named like its ZIP', async () => {
    const root = join(dir, 'recut'); put(root, 'ComfyUI-CanalV2-v051a.zip', 'PK'); put(root, 'Pack_manifest.json')
    put(root, 'NonNF/archival-071/archival-071__v051a.json'); put(root, 'NonNF/archival-071/archival-071__v051a_api.json')
    const p = await im.plan(root, 'canal-release-rounds')
    expect(p.ops.filter((o) => o.op === 'copy').map((o) => o.to).sort()).toEqual([
      'node-packs/canalv2/ComfyUI-CanalV2-v051a/_incoming/ComfyUI-CanalV2-v051a.zip', 'node-packs/canalv2/ComfyUI-CanalV2-v051a/_incoming/Pack_manifest.json',
      'workflows/canalv2/nonnf-v051a/archival-071/archival-071__main__nonnf-v051a.json', 'workflows/canalv2/nonnf-v051a/archival-071/archival-071__main__nonnf-v051a_api.json'])
    // a re-cut has only the NonNF round, no NF one to put the pack under: the plan says so (one warning, since v1.11.28) and names the way out
    expect(p.findings.filter((f) => f.level === 'warn').map((f) => f.text)).toEqual([expect.stringMatching(/^The release has no NF round, so its pack was planned into node-packs\/canalv2\/<pack>\/ without a round folder.*round=<round>/)])
    // with the round named (the pod round) the pack goes under it and nothing is warned
    const named = await im.plan(root, 'canal-release-rounds', { round: 'v051a' })
    expect(named.ops.filter((o) => o.kind === 'node-pack').map((o) => o.to)).toEqual(['node-packs/canalv2/v051a/ComfyUI-CanalV2-v051a/_incoming/ComfyUI-CanalV2-v051a.zip'])
    expect(named.findings.some((f) => f.level === 'warn')).toBe(false)
  }, 30000)

  it('keeps the manifest in place when there is no single pack ZIP to keep it with, and files each of two ZIPs in its own pack', async () => {
    const none = join(dir, 'nozip'); put(none, 'NonNF/archival-071/archival-071__v052.json'); put(none, 'NonNF/archival-071/archival-071__v052_api.json'); put(none, 'Pack_manifest.json')
    const p = await im.plan(none, 'canal-release-rounds')
    expect(p.ops.some((o) => /^node-packs\//.test(o.to || ''))).toBe(false)
    expect(p.ops.find((o) => o.from === 'Pack_manifest.json')).toMatchObject({ op: 'note' })
    expect(p.findings.some((f) => /No pack ZIP at the top of the release/.test(f.text))).toBe(true)
    const two = join(dir, 'twozip'); put(two, 'A-v1.zip', 'PK'); put(two, 'B-v2.zip', 'PK'); put(two, 'Pack_manifest.json'); put(two, 'NonNF/archival-071/archival-071__v052.json'); put(two, 'NonNF/archival-071/archival-071__v052_api.json')
    const q = await im.plan(two, 'canal-release-rounds')
    expect(q.ops.filter((o) => /^node-packs\//.test(o.to || '')).map((o) => o.to).sort()).toEqual(['node-packs/canalv2/A-v1/_incoming/A-v1.zip', 'node-packs/canalv2/B-v2/_incoming/B-v2.zip'])
    expect(q.findings.some((f) => f.level === 'warn' && /2 pack ZIPs/.test(f.text))).toBe(true)
  }, 30000)

  it('notes the Manager patch, the records and a stray NonNF json, and copies none of them', async () => {
    const p = await im.plan(release(dir), 'canal-release-rounds')
    const notes = Object.fromEntries(p.ops.filter((o) => o.op === 'note').map((o) => [o.from, o]))
    expect(Object.keys(notes).sort()).toEqual(['Manager/README.md', 'Manager/manager-v051-aliases.patch', 'Node_binding_index.csv', 'NonNF/archival-077/notes.json', 'README.md', 'nf_map.json', 'nonnf_map.json'])
    expect(notes['Manager/manager-v051-aliases.patch'].note).toMatch(/for the app, not the volume/)
    expect(p.findings.some((f) => f.level === 'warn' && /notes\.json is not named/.test(f.text))).toBe(true)
  }, 30000)

  it('flags the locked shot and a shot with a graph and no _api twin', async () => {
    const p = await im.plan(release(dir), 'canal-release-rounds')
    expect(p.findings.some((f) => f.level === 'warn' && /cgi-042 is a locked/.test(f.text))).toBe(true)
    const root = join(dir, 'r'); put(root, 'NonNF/map-066/map-066__v051.json')
    const q = await im.plan(root, 'canal-release-rounds')
    expect(q.findings.some((f) => f.level === 'warn' && /nonnf-v051\/map-066: 1 graph\(s\) and 0 _api/.test(f.text))).toBe(true)
  }, 30000)

  it('says so when it finds no release', async () => {
    const root = join(dir, 'empty'); put(root, 'README.md', 'x')
    const p = await im.plan(root, 'canal-release-rounds')
    expect(p.findings.some((f) => f.level === 'problem' && /No canal release found/.test(f.text))).toBe(true)
  }, 30000)
})

describe('canal-release-rounds-layout (a release round already on a volume)', () => {
  const listing = [
    { path: `archival-071/archival-071__main__nonnf-v051.json`, bytes: 90000 },
    { path: `archival-071/archival-071__main__nonnf-v051_api.json`, bytes: 20000 },
    { path: `cgi-042/cgi-042__main__nonnf-v051.json`, bytes: 80000 },
    { path: `carter-reframe/carter-reframe__main__nonnf-v051.json`, bytes: 70000 },
  ]
  it('names the graphs as the Workflows panel does, under the project folder, leaves the _api twins out and marks the locked shot', async () => {
    const d = await im.describeRound(listing, { round: 'nonnf-v051', adapter: 'canal-release-rounds-layout' })
    expect(d.shots).toEqual(['archival-071', 'carter-reframe', 'cgi-042']); expect(d.variants).toEqual(['main'])
    expect(d.graphs.map((g) => g.path)).toEqual(['canalv2/nonnf-v051/archival-071/archival-071__main__nonnf-v051.json', 'canalv2/nonnf-v051/carter-reframe/carter-reframe__main__nonnf-v051.json', 'canalv2/nonnf-v051/cgi-042/cgi-042__main__nonnf-v051.json'])
    expect(d.locked).toEqual(['cgi-042'])
  }, 30000)
})
