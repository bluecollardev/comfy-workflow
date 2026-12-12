import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as im from '../src/imports.js'
import * as mounts from '../src/mounts.js'
import * as outputsources from '../src/outputsources.js'
import * as podpull from '../src/podpull.js'
import * as syncrun from '../src/syncrun.js'
import * as volumeround from '../src/volumeround.js'
import { scratch } from './helpers.js'

// The CANALV2 volume contract (docs/CANALV2-VOLUME-CONTRACT.md): project-first folders under comfy-shared. These tests run the adapters and the
// parts of the app that read the volume against that layout: plan a release, place it on a fake volume, list and describe the rounds, find
// a round's outputs, and check that every path the contract names is one a sync carries.

const VOL = 'a3upg9ey48', CS = 'comfy-shared', W = `${CS}/workflows`, O = `${CS}/output`
const ROW = (key: string, bytes = 1000, at = '2026-12-12 10:00:00') => `${at} ${String(bytes).padStart(10)} ${key}`
let TREE: Record<string, number>
// a fake volume over the S3 API: key -> bytes; one level, or everything under a prefix
const aws: podpull.AwsRunner = async (args) => {
  if (args[0] === 's3api') { const pre = args[args.indexOf('--prefix') + 1], keys = Object.keys(TREE).filter((k) => k.startsWith(pre)).slice(0, 2); return { code: 0, stdout: JSON.stringify(keys.length ? { Contents: keys.map((Key) => ({ Key })) } : {}), stderr: '' } }   // the probe that says the volume can be listed
  const m = /^s3:\/\/([^/]+)\/(.*)$/.exec(args[2] || ''); if (!m || m[1] !== VOL) return { code: 1, stdout: '', stderr: 'NoSuchBucket' }
  const dir = m[2], under = Object.entries(TREE).filter(([k]) => k.startsWith(dir))
  if (args.includes('--recursive')) return { code: 0, stdout: under.map(([k, b]) => ROW(k, b)).join('\n'), stderr: '' }
  const pre = new Set<string>(), out: string[] = []
  for (const [k, b] of under) { const r = k.slice(dir.length); if (r.includes('/')) pre.add(r.split('/')[0] + '/'); else out.push(ROW(r, b)) }
  return { code: 0, stdout: [...[...pre].sort().map((p) => `                           PRE ${p}`), ...out].join('\n'), stderr: '' }
}
const opts = () => ({ aws, fresh: true })   // outputsources
const vopts = () => ({ aws })               // volumeround: `fresh` would ask RunPod about the volume; the cache is cleared before each test
const put = (root: string, rel: string, text = '{}') => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text) }

const NF = 'nf-dec11-correction-27-v051', NONNF = 'nonnf-v051'

/** A staged v051 release, as Bryn stages it. */
function release(base: string) {
  const root = join(base, 'v051')
  put(root, 'ComfyUI-CanalV2-v051.zip', 'PK'); put(root, 'Pack_manifest.json'); put(root, 'README.md', '# v051'); put(root, 'Manager/manager-v051-aliases.patch', 'diff')
  for (const n of ['42', '44']) { put(root, `workflows/${NF}/nf-${n}/nf-${n}__main__${NF}.json`); put(root, `workflows/${NF}/nf-${n}/nf-${n}__main__${NF}_api.json`) }
  for (const s of ['archival-071', 'carter-reframe', 'stevens-river']) { put(root, `NonNF/${s}/${s}__v051.json`); put(root, `NonNF/${s}/${s}__v051_api.json`) }
  return root
}

let dir: string
beforeEach(() => {
  dir = scratch(); process.env.HISTORY_FILE = join(dir, 'history.jsonl'); delete process.env.OUTPUT_RUNS_FILE
  process.env.RUNPOD_S3_ACCESS_KEY = 'user_x'; process.env.RUNPOD_S3_SECRET_KEY = 'rps_y'
  const cfg = mounts.defaults(); cfg.dry_run = false; cfg.data_center_id = 'EU-RO-1'; cfg.shared_volume_id = VOL; cfg.network_volume_id = VOL; mounts.save(cfg)
  TREE = {
    // what is on the volume already: a flat Brynley round and an older pod round, which must keep working beside the new ones
    [`${W}/proxy_v005/archival-080/archival-080__a__proxy_v005.json`]: 5000,
    [`${W}/canalv2/nf-4k-v18_pod_2026-12-03_v001/nf-01/nf-01_conv/nf-01_graph_v013_pod.json`]: 5000,
  }
  volumeround.forgetCache()
})
afterEach(() => { delete process.env.RUNPOD_S3_ACCESS_KEY; delete process.env.RUNPOD_S3_SECRET_KEY })

/** Place a plan on the fake volume: every copy op's target becomes a key. */
async function place(root: string) {
  const p = await im.plan(root, 'canal-release-rounds')
  for (const o of p.ops) if (o.op === 'copy' && o.to) TREE[`${CS}/${o.to}`] = o.bytes || 2
  return p
}

describe('the release plan, placed on the volume, is listed and described by the app', () => {
  it('lists the new rounds as canalv2/<round> beside the older flat and pod rounds', async () => {
    await place(release(dir))
    const folders = await volumeround.roundFolders(VOL, vopts())
    expect(folders).toEqual(expect.arrayContaining([`canalv2/${NF}`, `canalv2/${NONNF}`, `canalv2/nf-4k-v18_pod_2026-12-03_v001`]))
  }, 30000)

  it('describes an NF round and the NonNF round with canal-release-rounds-layout: shots, graphs under the project folder, API twins left out', async () => {
    await place(release(dir))
    const nf = await volumeround.describeRound(VOL, `canalv2/${NF}`, vopts())
    expect(nf).toMatchObject({ adapter: 'canal-release-rounds-layout', shots: ['nf-42', 'nf-44'], variants: ['main'] })
    expect(nf.graphs.map((g) => g.path)).toEqual([`canalv2/${NF}/nf-42/nf-42__main__${NF}.json`, `canalv2/${NF}/nf-44/nf-44__main__${NF}.json`])
    const non = await volumeround.describeRound(VOL, `canalv2/${NONNF}`, vopts())
    expect(non).toMatchObject({ adapter: 'canal-release-rounds-layout', shots: ['archival-071', 'carter-reframe', 'stevens-river'], variants: ['main'] })
    expect(non.graphs.every((g) => g.path.startsWith(`canalv2/${NONNF}/`) && !g.path.endsWith('_api.json'))).toBe(true)
  }, 30000)

  it('leaves an older pod round to nf-rounds-layout: the new adapter finds none of its graphs on the shared canalv2 root', async () => {
    await place(release(dir))
    const old = await volumeround.describeRound(VOL, 'canalv2/nf-4k-v18_pod_2026-12-03_v001', vopts())
    expect(old).toMatchObject({ adapter: 'nf-rounds-layout', shots: ['nf-01'] })
  }, 30000)

  it('puts the pack release under node-packs/canalv2/<round>/<pack>/_incoming/ (ADR-101), which the rounds listing never shows', async () => {
    await place(release(dir))
    expect(Object.keys(TREE)).toEqual(expect.arrayContaining([`${CS}/node-packs/canalv2/${NF}/ComfyUI-CanalV2-v051/_incoming/ComfyUI-CanalV2-v051.zip`, `${CS}/node-packs/canalv2/${NF}/ComfyUI-CanalV2-v051/_incoming/Pack_manifest.json`]))
    expect(Object.keys(TREE).some((k) => k.includes('node-packs/canalv2/ComfyUI-CanalV2-v051/'))).toBe(false)   // not the old pack-level path the pod loader never found packs under for a round
    const folders = await volumeround.roundFolders(VOL, vopts())
    expect(folders.some((f) => /node-packs|_incoming/.test(f))).toBe(false)
  }, 30000)

  it('names the round with the round option (the pod round, v051a), and warns when the release has none or several to choose from', async () => {
    const root = release(dir)
    const named = await im.plan(root, 'canal-release-rounds', { round: 'v051a' })
    expect(named.ops.filter((o) => o.kind === 'node-pack').map((o) => o.to)).toEqual(['node-packs/canalv2/v051a/ComfyUI-CanalV2-v051/_incoming/ComfyUI-CanalV2-v051.zip'])
    put(root, `workflows/nf-other-round-v052/nf-42/nf-42__main__nf-other-round-v052.json`)   // a second NF round: which one is the pack's?
    const two = await im.plan(root, 'canal-release-rounds')
    expect(two.ops.filter((o) => o.kind === 'node-pack').map((o) => o.to)).toEqual(['node-packs/canalv2/ComfyUI-CanalV2-v051/_incoming/ComfyUI-CanalV2-v051.zip'])
    expect(two.findings.some((f) => f.level === 'warn' && /2 rounds/.test(f.text) && /round=<round>/.test(f.text))).toBe(true)
  }, 30000)

  it('describes Bryn\'s v050a as staged: one round with NF and non-NF shots, <shot>__v050a.json and an _api twin, no variant; nf-rounds-layout alone would list the NF shots only', async () => {
    const R = 'v050a', shots = ['nf-41', 'nf-42', 'nf-94', 'archival-071', 'carter-reframe', 'stevens-river']
    for (const sh of shots) { TREE[`${W}/canalv2/${R}/${sh}/${sh}__${R}.json`] = 160000; TREE[`${W}/canalv2/${R}/${sh}/${sh}__${R}_api.json`] = 12000 }
    TREE[`${W}/canalv2/${R}/round_manifest.json`] = 3000
    const d = await volumeround.describeRound(VOL, `canalv2/${R}`, vopts())
    expect(d).toMatchObject({ adapter: 'canal-release-rounds-layout', round: `canalv2/${R}`, shots: [...shots].sort(), variants: [] })
    expect(d.graphs.map((g) => g.path)).toEqual([...shots].sort().map((sh) => `canalv2/${R}/${sh}/${sh}__${R}.json`))   // the _api twins are left out
    // what Bryn's dry plan showed (49 of 79): with nf-rounds-layout named, only the NF shots are listed and the other folders are ignored
    const nfOnly = await volumeround.describeRound(VOL, `canalv2/${R}`, { aws, adapter: 'nf-rounds-layout' })
    expect(nfOnly).toMatchObject({ adapter: 'nf-rounds-layout', shots: ['nf-41', 'nf-42', 'nf-94'] })
  }, 30000)

  it('does not take a graph for this layout when its last part is not the round: carter-reframe__v051.json inside v050a stays unclaimed', async () => {
    TREE[`${W}/canalv2/v050a/carter-reframe/carter-reframe__v051.json`] = 100
    const d = await volumeround.describeRound(VOL, 'canalv2/v050a', vopts())
    expect(d.graphs.some((g) => g.path.endsWith('carter-reframe__v051.json'))).toBe(false)
  }, 30000)

  it('is read-only: it only lists', async () => {
    await place(release(dir))
    const calls: string[][] = []
    const spy: podpull.AwsRunner = async (a, e, o) => { calls.push(a); return aws(a, e, o) }
    await volumeround.describeRound(VOL, `canalv2/${NF}`, { aws: spy })
    expect(calls.length).toBeGreaterThan(0); expect(calls.every((a) => a[0] === 's3' && a[1] === 'ls')).toBe(true)
  }, 30000)
})

describe('output/canalv2/<round>/<shot>/ is found for a pod on that round', () => {
  beforeEach(() => {
    TREE[`${O}/canalv2/${NF}/nf-42/LEFT/nf-42.0001.dpx`] = 49768064
    TREE[`${O}/canalv2/${NF}/nf-42/depth_cache/d.npy`] = 1000
    TREE[`${O}/canalv2/${NONNF}/archival-071/out/archival-071.0001.dpx`] = 49768064
    TREE[`${O}/proxy_v005/archival-080/y/y.png`] = 10
  })
  it('with the round as the plain round name', async () => {
    expect(await outputsources.startPrefix(VOL, { round: NF, shot: 'nf-42' }, opts())).toMatchObject({ prefix: `canalv2/${NF}/nf-42` })
    expect(await outputsources.startPrefix(VOL, { round: NONNF }, opts())).toMatchObject({ prefix: `canalv2/${NONNF}` })
  }, 30000)
  it('with the round as the listing names it, canalv2/<round>', async () => {
    expect(await outputsources.startPrefix(VOL, { round: `canalv2/${NF}`, shot: 'nf-42' }, opts())).toMatchObject({ prefix: `canalv2/${NF}/nf-42` })
    expect(await outputsources.startPrefix(VOL, { round: `canalv2/${NONNF}` }, opts())).toMatchObject({ prefix: `canalv2/${NONNF}` })
  }, 30000)
})

describe('every path the contract names is one a sync carries', () => {
  const paths = [
    `workflows/canalv2/${NF}/nf-42/nf-42__main__${NF}.json`,
    `workflows/canalv2/${NF}/nf-42/references/ref.png`,
    'input/canalv2/contracts/studio-config-v5.0.0_aces-v2.1_ocio-v2.6.ocio',
    'input/canalv2/05_shots/03_Archival/carter-reframe/Input/carter.%06d.dpx',
    `output/canalv2/${NF}/nf-42/LEFT/nf-42.0001.dpx`,
    'node-packs/canalv2/ComfyUI-CanalV2-v051/__init__.py',
    'node-packs/canalv2/ComfyUI-CanalV2-v051/nf/__init__.py',
    'node-packs/canalv2/ComfyUI-CanalV2-v051/_incoming/ComfyUI-CanalV2-v051.zip',
    'node-packs/canalv2/ComfyUI-CanalV2-v051/_incoming/Pack_manifest.json',
    'node-packs/canalv2/ComfyUI-CanalV2-v051/_library/v050/__init__.py',
    'node-packs/canalv2/ComfyUI-OCIO/_superseded-20261211/nodes.py',
    'models/vae/seedvr2_ema_vae_fp32.safetensors',
  ]
  it('accepts them all (the list comes back sorted)', () => { expect(syncrun.validatePaths(paths)).toEqual([...paths].sort()) })
  it('refuses what the contract forbids: a path that climbs out, an absolute one, and a folder outside the carried five', () => {
    for (const bad of ['workflows/canalv2/../../x', '/workspace/comfy-shared/workflows/x.json', 'temp/x.json', 'canal-release-staging/v051/x.json']) expect(() => syncrun.validatePaths([bad])).toThrow()
  })
})
