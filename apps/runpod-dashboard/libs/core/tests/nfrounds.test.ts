import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import * as im from '../src/imports.js'
import { scratch } from './helpers.js'

let dir: string
beforeEach(() => { dir = scratch() })
const put = (root: string, rel: string, text: string) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text) }

const ROUND = 'nf-4k-v18_pod_2026-12-03_v001'
const RUN = (n: string) => `nf-${n}_conversion-warp_4k-pod_20261203-1314`
const G = (n: string) => `workflows/canalv2/${ROUND}/nf-${n}/${RUN(n)}/nf-${n}_graph_v013_pod`

/** A staged nf round as the Mac-side agent leaves it: documentation at the root, workflows/canalv2/<round>/nf-NN/<run>/ graph + _api. */
function staged(base: string) {
  const root = join(base, ROUND)
  put(root, 'MANIFEST.md', '# nf round'); put(root, 'TEMPLATE_nf94_v004_vs_original.diff', '--- a')
  for (const n of ['01', '02']) { put(root, `${G(n)}.json`, `{"extra":{"slug":"nf-${n}"},"nodes":[]}`); put(root, `${G(n)}_api.json`, '{}') }
  put(root, `workflows/canalv2/${ROUND}/cgi-042/cgi-042_run/cgi-042_graph_v001_pod.json`, '{}')   // another agent's scope
  put(root, `workflows/canalv2/${ROUND}/nf-01/${RUN('01')}/plate.png`, 'PNG')
  return root
}

describe('nf-rounds (a staged nf round folder)', () => {
  it('is a built-in round adapter and the only one that recognises the folder', async () => {
    const d = await im.detect(staged(dir))
    expect(d[0]).toMatchObject({ id: 'nf-rounds' }); expect(d[0].match).toBeGreaterThan(0.9)
    expect(d.find((x) => x.id === 'brynley-rounds')?.match).toBe(0)
    expect((await im.list()).find((r) => r.id === 'nf-rounds')).toMatchObject({ builtin: true, kind: 'round' })
  }, 30000)

  it('keeps the hierarchy and every name, skips what is not nf, and leaves the documentation and non-graphs in place', async () => {
    const p = await im.plan(staged(dir), 'nf-rounds')
    expect(p.ops.filter((o) => o.op === 'copy').map((o) => o.to).sort()).toEqual([`${G('01')}.json`, `${G('01')}_api.json`, `${G('02')}.json`, `${G('02')}_api.json`])
    expect(p.ops.filter((o) => o.op === 'copy').every((o) => o.kind === 'workflow')).toBe(true)
    expect(p.ops.filter((o) => o.op === 'note').map((o) => o.from).sort()).toEqual(['TEMPLATE_nf94_v004_vs_original.diff', 'MANIFEST.md', `workflows/canalv2/${ROUND}/nf-01/${RUN('01')}/plate.png`].sort())
    expect(p.findings.some((f) => /cgi-042/.test(f.text) && /not an nf shot/.test(f.text))).toBe(true)
    expect(p.findings.some((f) => f.level === 'problem')).toBe(false)
  }, 30000)

  it('warns about a shot with a graph and no _api twin', async () => {
    const root = join(dir, 'r'); put(root, `${G('05')}.json`, '{}')
    const p = await im.plan(root, 'nf-rounds')
    expect(p.findings.some((f) => f.level === 'warn' && /nf-05: 1 graph\(s\) and 0 _api/.test(f.text))).toBe(true)
  }, 30000)
})

describe('nf-rounds-layout (a round already on a volume)', () => {
  const listing = [
    { path: `nf-01/${RUN('01')}/nf-01_graph_v013_pod.json`, bytes: 25000 },
    { path: `nf-01/${RUN('01')}/nf-01_graph_v013_pod_api.json`, bytes: 25000 },
    { path: `nf-38/nf-38_conversion-warp_4k-pod-test3_20261203-1314/nf-38_graph_v013_pod.json`, bytes: 26000 },
    { path: `cgi-042/x/cgi-042_graph_v001_pod.json`, bytes: 1 },
  ]
  it('describes the shots and graphs (api twins left out), names them as the Workflows panel does, and ignores non-nf folders', async () => {
    const d = await im.describeRound(listing, { round: ROUND, adapter: 'nf-rounds-layout' })
    expect(d.shots).toEqual(['nf-01', 'nf-38']); expect(d.variants).toEqual(['v013_pod'])
    expect(d.graphs.map((g) => g.path)).toEqual([`canalv2/${ROUND}/nf-01/${RUN('01')}/nf-01_graph_v013_pod.json`, `canalv2/${ROUND}/nf-38/nf-38_conversion-warp_4k-pod-test3_20261203-1314/nf-38_graph_v013_pod.json`])
    expect(d.locked).toEqual([])
    expect(d.findings.some((f) => /cgi-042/.test(f.text))).toBe(true)
  }, 30000)
})

// The canal rounds (everything that is not nf): workflows/canalv2/<round>/<shot>/<run>/<shot>_pod.json, _pod_api.json, handoff.json (ADR-073).
const CROUND = 'canal-non-nf-pod_2026-12-03_v001'
const CRUN = (s: string) => `${s}_pod_20261203-1500`
const CG = (s: string) => `workflows/canalv2/${CROUND}/${s}/${CRUN(s)}/${s}`
function canalStaged(base: string) {
  const root = join(base, CROUND)
  put(root, 'MANIFEST.md', '# canal round')
  for (const s of ['archival-080', 'cgi-044']) { put(root, `${CG(s)}_pod.json`, '{"extra":{"slug":"x"}}'); put(root, `${CG(s)}_pod_api.json`, '{}'); put(root, `workflows/canalv2/${CROUND}/${s}/${CRUN(s)}/handoff.json`, '{"sha256":{}}') }
  put(root, `${G('01')}.json`, '{}')   // an nf shot that strayed in: the nf adapter's
  put(root, 'plates/for_3D_conversion/archival-080/Input/a.dpx', 'DPX'); put(root, 'plates/for_3D_conversion/archival-080/references/t.csv', 'x')
  put(root, 'contracts/studio-config.ocio', 'ocio')
  return root
}
describe('canal-rounds (a staged non-nf round folder)', () => {
  it('is recognised by canal-rounds and not by the nf adapter or Brynley\'s', async () => {
    const d = await im.detect(canalStaged(dir))
    expect(d[0]).toMatchObject({ id: 'canal-rounds' }); expect(d[0].match).toBeGreaterThan(0.9)
    expect(d.find((x) => x.id === 'nf-rounds')!.match).toBeLessThan(d[0].match); expect(d.find((x) => x.id === 'brynley-rounds')?.match).toBe(0)   // the stray nf shot is the nf adapter's, a partial match at most
  }, 30000)
  it('keeps the three files of each shot where they are, skips nf shots, and leaves plates, contracts and the manifest out with a word', async () => {
    const p = await im.plan(canalStaged(dir), 'canal-rounds')
    const to = p.ops.filter((o) => o.op === 'copy').map((o) => o.to).sort()
    expect(to).toEqual(['archival-080', 'cgi-044'].flatMap((s) => [`${CG(s)}_pod.json`, `${CG(s)}_pod_api.json`, `workflows/canalv2/${CROUND}/${s}/${CRUN(s)}/handoff.json`]).sort())
    expect(p.ops.some((o) => o.op === 'copy' && /plates|contracts|nf-01/.test(o.to ?? ''))).toBe(false)
    expect(p.findings.some((f) => /2 plate file\(s\)/.test(f.text))).toBe(true); expect(p.findings.some((f) => /contracts/.test(f.text))).toBe(true); expect(p.findings.some((f) => /nf-01.*nf shot/.test(f.text))).toBe(true)
    expect(p.findings.some((f) => f.level === 'problem' || f.level === 'warn')).toBe(false)
  }, 30000)
  it('warns about a shot that lacks its handoff.json', async () => {
    const root = join(dir, 'r'); put(root, `${CG('cgi-050')}_pod.json`, '{}'); put(root, `${CG('cgi-050')}_pod_api.json`, '{}')
    expect((await im.plan(root, 'canal-rounds')).findings.some((f) => f.level === 'warn' && /cgi-050: 1 graph, 1 _api twin, 0 handoff/.test(f.text))).toBe(true)
  }, 30000)
})
describe('canal-rounds-layout (already on a volume)', () => {
  it('describes the shots, leaves _api and handoff out, and ignores nf shots', async () => {
    const d = await im.describeRound([
      { path: `archival-080/${CRUN('archival-080')}/archival-080_pod.json`, bytes: 100 }, { path: `archival-080/${CRUN('archival-080')}/archival-080_pod_api.json`, bytes: 50 }, { path: `archival-080/${CRUN('archival-080')}/handoff.json`, bytes: 10 },
      { path: `nf-01/${RUN('01')}/nf-01_graph_v013_pod.json`, bytes: 1 },
    ], { round: CROUND, adapter: 'canal-rounds-layout', parent: 'canalv2' })
    expect(d).toMatchObject({ shots: ['archival-080'], variants: ['pod'] })
    expect(d.graphs.map((g) => g.path)).toEqual([`canalv2/${CROUND}/archival-080/${CRUN('archival-080')}/archival-080_pod.json`])
    expect(d.findings.some((f) => /nf shot folder/.test(f.text))).toBe(true)
  }, 30000)
})
