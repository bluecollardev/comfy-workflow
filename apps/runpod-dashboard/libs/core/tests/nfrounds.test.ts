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
