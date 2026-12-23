import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import * as mounts from '../src/mounts.js'
import * as outputruns from '../src/outputruns.js'
import * as outputsources from '../src/outputsources.js'
import * as podpull from '../src/podpull.js'
import * as volumeround from '../src/volumeround.js'
import { scratch } from './helpers.js'

vi.setConfig({ testTimeout: 30_000 })
const VOL = 'a3upg9ey48'
const O = 'comfy-shared/output'
const ROW = (key: string, bytes = 1000, at = '2026-11-17 10:00:00') => `${at} ${String(bytes).padStart(10)} ${key}`
// a fake volume: key -> [bytes, modified]
let TREE: Record<string, [number, string]>
let calls: string[][]
const aws: podpull.AwsRunner = async (args) => {
  calls.push(args)
  if (args[0] === 's3api') { const pre = args[args.indexOf('--prefix') + 1], keys = Object.keys(TREE).filter((k) => k.startsWith(pre)).slice(0, 2); return { code: 0, stdout: JSON.stringify(keys.length ? { Contents: keys.map((Key) => ({ Key })) } : {}), stderr: '' } }
  const m = /^s3:\/\/([^/]+)\/(.*)$/.exec(args[2]); if (!m || m[1] !== VOL) return { code: 1, stdout: '', stderr: 'NoSuchBucket' }
  const dir = m[2], recursive = args.includes('--recursive')
  const under = Object.entries(TREE).filter(([k]) => k.startsWith(dir))
  if (recursive) return { code: 0, stdout: under.map(([k, [b, t]]) => ROW(k, b, t)).join('\n'), stderr: '' }
  const pre = new Set<string>(), out: string[] = []
  for (const [k, [b, t]] of under) { const r = k.slice(dir.length); if (r.includes('/')) pre.add(r.split('/')[0] + '/'); else out.push(ROW(r, b, t)) }
  return { code: 0, stdout: [...[...pre].sort().map((p) => `                           PRE ${p}`), ...out].join('\n'), stderr: '' }
}
const opts = () => ({ aws, fresh: true })
const frames = (dir: string, n: number, at: string) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${dir}/${dir.split('/').pop()}_proxy.${String(i).padStart(4, '0')}.dpx`, [49768064, at] as [number, string]]))

beforeEach(() => {
  const dir = scratch(); process.env.HISTORY_FILE = join(dir, 'history.jsonl'); delete process.env.OUTPUT_RUNS_FILE
  process.env.RUNPOD_S3_ACCESS_KEY = 'user_x'; process.env.RUNPOD_S3_SECRET_KEY = 'rps_y'
  const cfg = mounts.defaults(); cfg.dry_run = false; cfg.data_center_id = 'EU-RO-1'; cfg.shared_volume_id = VOL; cfg.network_volume_id = VOL; mounts.save(cfg)
  TREE = {
    ...frames(`${O}/proxy_v004/archival-080/archival-080_a_v004_dpx16`, 5, '2026-11-17 09:00:00'),
    [`${O}/proxy_v004/archival-080/archival-080_a_v004_dpx16/archival-080_a_v004_proxy.json`]: [300, '2026-11-17 09:30:00'],
    [`${O}/proxy_v004/archival-080/clip/clip.mp4`]: [9000, '2026-11-16 08:00:00'],
    [`${O}/proxy_v004/archival-084/x/x.png`]: [10, '2026-11-15 08:00:00'],
    [`${O}/proxy_v005/archival-080/y/y.png`]: [10, '2026-11-17 12:00:00'],
    [`${O}/delivery_v003_tests/t.png`]: [10, '2026-11-01 08:00:00'],
  }
  calls = []; volumeround.forgetCache()
})
afterEach(() => { delete process.env.RUNPOD_S3_ACCESS_KEY; delete process.env.RUNPOD_S3_SECRET_KEY })

describe('volume-s3 source', () => {
  it('folder_info: an `empty` flag per folder from a cheap probe (a shell with only its marker object is empty; unknown stays absent); `folders` stays the names', async () => {
    TREE[`${O}/shell_v001/`] = [0, '2026-11-18 08:00:00']   // a folder with only its own marker object
    const l = await outputsources.volumeS3.list({ volume_id: VOL }, { ...opts(), prefix: '' })
    expect(l.folders).toEqual(['delivery_v003_tests', 'proxy_v004', 'proxy_v005', 'shell_v001']); expect(l.folder_info).toEqual({ delivery_v003_tests: { empty: false }, proxy_v004: { empty: false }, proxy_v005: { empty: false }, shell_v001: { empty: true } })
    const probes = calls.filter((c) => c[0] === 's3api'); expect(probes).toHaveLength(4); expect(probes[0]).toEqual(expect.arrayContaining(['--max-keys', '2', '--bucket', VOL]))
    const failing: podpull.AwsRunner = async (args) => (args[0] === 's3api' ? { code: 1, stdout: '', stderr: 'boom' } : aws(args, {}))
    const u = await outputsources.volumeS3.list({ volume_id: VOL }, { aws: failing, fresh: true, prefix: '' }); expect(u.folder_info).toEqual({ delivery_v003_tests: {}, proxy_v004: {}, proxy_v005: {}, shell_v001: {} })
    const all = await outputsources.listOutputs({ volume_id: VOL }, { ...opts(), prefix: '', source: 'volume-s3' }); expect(all.folder_info.shell_v001).toEqual({ empty: true }); expect(Array.isArray(all.folders)).toBe(true)
  })
  it('level 1 lists the top-level folders only, one level (no recursive listing)', async () => {
    const l = await outputsources.volumeS3.list({ volume_id: VOL }, { ...opts(), prefix: '' })
    expect(l.folders).toEqual(['delivery_v003_tests', 'proxy_v004', 'proxy_v005'])
    expect(l.prefix).toBe('')
    const ls = calls.filter((c) => c[0] === 's3'); expect(ls).toHaveLength(1); expect(ls[0]).not.toContain('--recursive')
  })
  it('a shot prefix lists leaf folders as runs: newest LastModified, sizes, DPX frames, sequence tile logic', async () => {
    const l = await outputsources.volumeS3.list({ volume_id: VOL }, { ...opts(), prefix: 'proxy_v004/archival-080' })
    expect(l.folders).toEqual(['archival-080_a_v004_dpx16', 'clip'])
    const D = 'proxy_v004/archival-080/archival-080_a_v004_dpx16'
    expect(l.runs.map((r) => r.folder)).toEqual([D, 'proxy_v004/archival-080/clip'])   // newest first
    const seq = l.runs[0]
    expect(seq).toMatchObject({ source: 'volume-s3', started_at: '2026-11-17T09:30:00', workflow: null })
    expect(seq.files).toHaveLength(6)
    expect(seq.files.filter((f) => f.filename.endsWith('.dpx'))).toHaveLength(5)
    expect(seq.files[0]).toMatchObject({ subfolder: D, type: 'output', bytes: 49768064 })
    expect(`${O}/${seq.files[0].subfolder}/${seq.files[0].filename}`).toBe(`${O}/${D}/${D.split('/')[2]}_proxy.0000.dpx`)   // key = output/<subfolder>/<filename>
  })
  it('a picked folder lists every file in its subfolders, even a top folder, and says so when it is cut', async () => {
    const l = await outputsources.volumeS3.list({ volume_id: VOL }, { ...opts(), prefix: 'proxy_v004' })
    expect(l.folders).toEqual(['archival-080', 'archival-084']); expect(l.runs.reduce((n, r) => n + r.files.length, 0)).toBe(8); expect(l.capped).toBe(false)
    for (let i = 0; i < outputsources.MAX_OBJECTS_ALL + 10; i++) TREE[`${O}/proxy_v004/archival-090/big/f${String(i).padStart(5, '0')}.png`] = [1, '2026-11-17 10:00:00']
    const big = await outputsources.volumeS3.list({ volume_id: VOL }, { ...opts(), prefix: 'proxy_v004/archival-090' })
    expect(big.capped).toBe(true); expect(big.total).toBe(outputsources.MAX_OBJECTS_ALL + 10)
    expect(big.runs[0].files).toHaveLength(outputsources.MAX_OBJECTS_ALL)
  })
  it('a round whose graphs write to a folder with another name starts there (ADR-089)', async () => {
    const graph = '{"w":"/workspace/comfy-shared/output/nf-v030-production/nf-41/LEFT"}'
    TREE['comfy-shared/workflows/nf-v030-production_20261207/nf-41/nf-41__v030.json'] = [10, '2026-12-07 10:00:00']
    TREE[`${O}/nf-v030-production/nf-41/LEFT/135308.dpx`] = [53, '2026-12-07 11:00:00']
    const cp: podpull.AwsRunner = async (args, ...rest) => (args[1] === 'cp' ? { code: 0, stdout: graph, stderr: '' } : aws(args, ...rest))
    const l = await outputsources.volumeS3.list({ volume_id: VOL, round: 'nf-v030-production_20261207', shot: 'All Shots' }, { aws: cp, fresh: true })
    expect(l.prefix).toBe('nf-v030-production'); expect(l.start_note).toMatch(/pod's round writes/); expect(l.runs[0].files[0].filename).toBe('135308.dpx')
  })
  it('a round named <project>/<round> whose folder is gone has no folder here: the project folder its graphs write under is not the round (the window then looks in a storage)', async () => {
    const graph = '{"w":"/workspace/comfy-shared/output/canalv2/BincGone_v052a/archival-093/B/LEFT"}'
    TREE['comfy-shared/workflows/canalv2/BincGone_v052a/archival-093__b_c7/archival-093__b_c7__BincGone_v052a.json'] = [10, '2026-12-17 10:00:00']
    TREE[`${O}/canalv2/BincTemporal_v005_Delta_1222/cgi-042/x/f.dpx`] = [10, '2026-12-22 10:00:00']   // another round's outputs under the same project
    const cp: podpull.AwsRunner = async (args, ...rest) => (args[1] === 'cp' ? { code: 0, stdout: graph, stderr: '' } : aws(args, ...rest))
    const gone = await outputsources.volumeS3.list({ volume_id: VOL, round: 'canalv2/BincGone_v052a', shot: 'All Shots' }, { aws: cp, fresh: true })
    expect(gone.prefix).toBe(''); expect(gone.start_note).toMatch(/No output folder for the round canalv2\/BincGone_v052a/); expect(gone.start_note).not.toMatch(/pod's round/)
    expect(gone.runs.some((r) => /Delta_1222/.test(r.folder ?? ''))).toBe(false)   // nothing of the other round is listed
    TREE[`${O}/canalv2/BincGone_v052a/archival-093/B/LEFT/a.0001.dpx`] = [10, '2026-12-17 11:00:00']
    const back = await outputsources.volumeS3.list({ volume_id: VOL, round: 'canalv2/BincGone_v052a', shot: 'All Shots' }, { aws: cp, fresh: true })
    expect(back.prefix).toBe('canalv2/BincGone_v052a'); expect(back.start_note).toMatch(/pod's round/)   // its own folder is found as before
  })
  it('starts in output/*/<shot>/ when the pod has a shot, else the root', async () => {
    const l = await outputsources.volumeS3.list({ volume_id: VOL, shot: 'archival-084' }, opts())
    expect(l.prefix).toBe('proxy_v004/archival-084'); expect(l.runs[0].folder).toBe('proxy_v004/archival-084/x')
    const none = await outputsources.volumeS3.list({ volume_id: VOL, shot: 'nope-999' }, opts())
    expect(none.prefix).toBe(''); expect(none.start_note).toMatch(/nope-999/)
    const rnd = await outputsources.volumeS3.list({ volume_id: VOL, shot: 'archival-080', round: 'proxy_v005' }, opts())
    expect(rnd.prefix).toBe('proxy_v005/archival-080')
  })
  it('starts in output/<top>/<round>/ for a pod with a round and no shot, or <round>/<shot>/ with one (ADR-082), never a round that only shares a prefix', async () => {
    const P = `${O}/canalv2-production`
    Object.assign(TREE, {
      [`${P}/canalv2-non-nf-qc72-v001/archival-071/a.mp4`]: [10, '2026-12-05 18:00:00'],
      [`${P}/canalv2-non-nf-qc72-v001/archival-087/b.mp4`]: [10, '2026-12-05 18:01:00'],
      [`${P}/canalv2-non-nf-qc72-v0010/archival-071/c.mp4`]: [10, '2026-12-05 18:02:00'],
      [`${P}/canalv2-non-nf-qc72-v002/archival-102/d.png`]: [10, '2026-12-05 18:03:00'],
    })
    for (let i = 0; i < 40; i++) TREE[`${O}/zz-other-${String(i).padStart(2, '0')}/x/f.png`] = [1, '2026-12-01 10:00:00']   // dozens of other top folders sort after it: the round's folder must still be found
    const r = await outputsources.volumeS3.list({ volume_id: VOL, shot: 'All Shots', round: 'canalv2-non-nf-qc72-v001' }, opts())
    expect(r.prefix).toBe('canalv2-production/canalv2-non-nf-qc72-v001'); expect(r.start_note).toMatch(/pod's round/)
    expect(r.runs.map((x) => x.folder).sort()).toEqual(['canalv2-production/canalv2-non-nf-qc72-v001/archival-071', 'canalv2-production/canalv2-non-nf-qc72-v001/archival-087'])
    const s = await outputsources.volumeS3.list({ volume_id: VOL, shot: 'archival-087', round: 'canalv2-non-nf-qc72-v001' }, opts())
    expect(s.prefix).toBe('canalv2-production/canalv2-non-nf-qc72-v001/archival-087')
    const none = await outputsources.volumeS3.list({ volume_id: VOL, round: 'canalv2-nothing-v009' }, opts())
    expect(none.prefix).toBe(''); expect(none.start_note).toMatch(/canalv2-nothing-v009/)
  })
  it('is unavailable with the reason when the S3 keys are missing, and starts nothing', async () => {
    delete process.env.RUNPOD_S3_ACCESS_KEY
    const a = await outputsources.volumeS3.available({ volume_id: VOL }, opts())
    expect(a.ok).toBe(false); expect(a.reason).toMatch(/RUNPOD_S3_ACCESS_KEY/)
    await expect(outputsources.volumeS3.list({ volume_id: VOL }, opts())).rejects.toThrow(/S3_ACCESS_KEY/)
    expect(calls).toHaveLength(0)
  })
  it('is unavailable with no volume at all', async () => {
    const cfg = mounts.load(); cfg.shared_volume_id = ''; cfg.network_volume_id = ''; mounts.save(cfg)
    expect((await outputsources.volumeS3.available({}, opts())).reason).toMatch(/No network volume/)
  })
  it('only ever reads: every aws call is `s3 ls` or the one-folder `list-objects-v2` probe of the `empty` flag', async () => {
    await outputsources.volumeS3.list({ volume_id: VOL }, { ...opts(), prefix: '' })
    await outputsources.volumeS3.list({ volume_id: VOL }, { ...opts(), prefix: 'proxy_v004/archival-080' })
    await outputsources.volumeS3.list({ volume_id: VOL, shot: 'archival-080' }, opts())
    expect(calls.length).toBeGreaterThan(2)
    for (const c of calls) { expect(['s3 ls', 's3api list-objects-v2']).toContain(c.slice(0, 2).join(' ')); expect(c.join(' ')).not.toMatch(/\b(rm|mv|sync|put|mb|rb|delete)\b/) }
  })
  it('rejects a prefix that climbs out', async () => {
    await expect(outputsources.volumeS3.list({ volume_id: VOL }, { ...opts(), prefix: '../workflows' })).rejects.toThrow(/Not a folder/)
    await expect(outputsources.volumeS3.list({ volume_id: VOL }, { ...opts(), prefix: 'a//b' })).rejects.toThrow()
  })
  it('caches a prefix for 90 s', async () => {
    const o = { aws }
    await outputsources.volumeS3.list({ volume_id: VOL }, { ...o, prefix: '' }); await outputsources.volumeS3.list({ volume_id: VOL }, { ...o, prefix: '' })
    expect(calls.filter((c) => c[0] === 's3')).toHaveLength(1)   // the listing is cached; the empty probes are not
  })
  it('address is the s3file base of the volume', async () => {
    expect(await outputsources.volumeS3.address(null, { volume_id: VOL })).toBe(`s3file://${VOL}`)
  })
})

describe('registry and merge', () => {
  const run = (id: string, source: outputsources.SourceId, at: string | null, files: [string, string][] = [['', `${id}.png`]]): outputsources.OutputRun => ({ prompt_id: id, workflow: null, started_at: at, files: files.map(([subfolder, filename]) => ({ filename, subfolder, type: 'output' as const })), source })
  it('registers the three sources in precedence order', () => {
    expect(outputsources.sources().map((s) => s.id)).toEqual(['pod-history', 'saved', 'volume-s3'])
    for (const s of outputsources.sources()) expect(typeof s.available + typeof s.list + typeof s.address).toBe('functionfunctionfunction')
  })
  it('live wins over saved on the same prompt, and saved over a volume folder it wrote into; newest first', () => {
    const merged = outputsources.mergeRuns({
      'pod-history': [run('p1', 'pod-history', '2026-11-17T10:00:00', [['f', 'a.png']])],
      saved: [run('p1', 'saved', '2026-11-17T10:00:00', [['f', 'a.png']]), run('p2', 'saved', '2026-11-16T10:00:00', [['g', 'b.png']])],
      'volume-s3': [run('volume:v:f', 'volume-s3', '2026-11-17T10:01:00', [['f', 'a.png'], ['f', 'z.png']]), run('volume:v:g', 'volume-s3', '2026-11-16T10:00:00', [['g', 'b.png']]), run('volume:v:h', 'volume-s3', '2026-11-18T10:00:00', [['h', 'c.png']])],
    })
    expect(merged.map((r) => [r.prompt_id, r.source])).toEqual([['volume:v:h', 'volume-s3'], ['p1', 'pod-history'], ['p2', 'saved']])
  })
  it('listOutputs reports a failing source with its reason and still answers with the others', async () => {
    delete process.env.RUNPOD_S3_SECRET_KEY
    outputruns.record({ pod_id: 'p', volume_id: VOL }, [{ prompt_id: 's1', status: 'success', started_at: '2026-11-17T08:00:00Z', outputs: [{ filename: 'a.png', subfolder: 's', type: 'output' }] }])
    const a = await outputsources.listOutputs({ volume_id: VOL }, { ...opts(), source: undefined })
    expect(a.runs.map((r) => r.source)).toEqual(['saved'])
    expect(a.sources.find((s) => s.id === 'volume-s3')).toMatchObject({ ok: false }); expect(a.sources.find((s) => s.id === 'volume-s3')?.reason).toMatch(/S3_/)
    expect(a.sources.find((s) => s.id === 'pod-history')?.ok).toBe(false)
    await expect(outputsources.listOutputs({}, { source: 'nope' })).rejects.toThrow(/Unknown output source/)
  })
})

describe('the s3file guard', () => {
  const U = (key: string, vol = VOL) => `s3file://${vol}/${encodeURIComponent(key)}`
  it('accepts a file of a known volume (case-insensitive host): outputs, plates, inputs, graphs (ADR-045 amendment 2026-12-03)', () => {
    expect(outputsources.guardS3FileUrl(U(`${O}/proxy_v004/a b/f.dpx`))).toEqual({ volume_id: VOL, key: `${O}/proxy_v004/a b/f.dpx` })
    expect(outputsources.guardS3FileUrl(U(`${O}/x.dpx`, VOL.toUpperCase())).volume_id).toBe(VOL)
    expect(outputsources.guardS3FileUrl(U('canalv2/plates/for_3D_conversion/008/133756.dpx'))).toEqual({ volume_id: VOL, key: 'canalv2/plates/for_3D_conversion/008/133756.dpx' })
    expect(outputsources.guardS3FileUrl(U('comfy-shared/workflows/r/a.json')).key).toBe('comfy-shared/workflows/r/a.json')
  })
  it.each([
    ['dot dot', `${O}/../models/x`], ['dot dot at the start', '../x'], ['empty segment', `${O}//x`], ['a folder', `${O}/a/`], ['no key', ''], ['a backslash', `${O}/a\\..\\x`], ['a dot segment', 'plates/./x'],
  ])('rejects %s', (_n, key) => { expect(() => outputsources.guardS3FileUrl(U(key))).toThrow(/Only files of a known volume/) })
  it('rejects another volume, another scheme and a query', () => {
    expect(() => outputsources.guardS3FileUrl(U(`${O}/x.dpx`, 'zzzzzzzzzz'))).toThrow(/unknown volume/)
    expect(() => outputsources.guardS3FileUrl(`https://${VOL}/${encodeURIComponent(`${O}/x`)}`)).toThrow()
    expect(() => outputsources.guardS3FileUrl(`${U(`${O}/x`)}?versionId=1`)).toThrow()
    expect(() => outputsources.guardS3FileUrl('not a url')).toThrow()
  })
  it('a signed read of a guarded key points at the volume\'s endpoint in path style, with the signature in headers only', async () => {
    const r = await outputsources.signGet(U(`${O}/p/f.dpx`), { now: new Date('2026-11-17T00:00:00Z'), range: 'bytes=0-0' })
    expect(r.url).toBe('https://s3api-eu-ro-1.runpod.io/a3upg9ey48/comfy-shared/output/p/f.dpx')
    expect(r.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=user_x\/20261117\/EU-RO-1\/s3\/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/)
    expect(JSON.stringify(r)).not.toContain('rps_y')
    expect((await outputsources.signGet(U(`${O}/p/f.dpx`), { range: 'bytes=0-1,5-9' })).headers.range).toBeUndefined()   // only a single range is forwarded
    await expect(outputsources.signGet(U('comfy-shared/../x'))).rejects.toThrow(/Only files of a known volume/)
  })
  it('signing without keys is a clear 409, not a crash', async () => {
    delete process.env.RUNPOD_S3_SECRET_KEY
    await expect(outputsources.signGet(U(`${O}/p/f.dpx`))).rejects.toMatchObject({ status: 409 })
  })
})

describe('All outputs mode (ADR-045): the whole output/ tree in one listing', () => {
  const one = (id = VOL, o: Record<string, unknown> = {}) => outputsources.listOutputs({ volume_id: id }, { aws, fresh: true, all: true, source: 'volume-s3', ...o }) as Promise<outputsources.Answer>
  beforeEach(() => {
    TREE = {}
    for (let i = 0; i < 16; i++) TREE[`${O}/top${String(i).padStart(2, '0')}/seq/f${i}.dpx`] = [10, '2026-11-17 09:00:00']
    TREE[`${O}/top00/a/b/c/deep.png`] = [5, '2026-11-18 09:00:00']; TREE[`${O}/root.mov`] = [7, '2026-11-19 09:00:00']
    TREE[`${O}/shell/`] = [0, '2026-11-18 08:00:00']; TREE[`${O}/top01/emptysub/`] = [0, '2026-11-18 08:00:00']
    outputsources.forgetAll()
  })
  it('returns runs for the root files AND the files of every top folder, nested folders included, in ONE recursive listing; folders are the top-level names; folder_info covers every folder found', async () => {
    const a = await one()
    expect(calls.filter((c) => c[0] === 's3')).toHaveLength(1); expect(calls.some((c) => c[0] === 's3api')).toBe(false); expect(calls[0]).toContain('--recursive'); expect(calls[0][2]).toBe(`s3://${VOL}/${O}/`)
    expect(a.runs.map((r) => r.folder).sort()).toEqual(['', 'top00/a/b/c', ...Array.from({ length: 16 }, (_, i) => `top${String(i).padStart(2, '0')}/seq`)].sort()); expect(a.runs.find((r) => r.folder === '')!.files.map((f) => f.filename)).toEqual(['root.mov'])
    expect(a.folders).toEqual(['shell', ...Array.from({ length: 16 }, (_, i) => `top${String(i).padStart(2, '0')}`)]); expect(a.total).toBe(18); expect(a.total_exact).toBe(true); expect(a.capped).toBe(false); expect(a.prefix).toBe('')
    expect(a.folder_info.shell).toEqual({ empty: true }); expect(a.folder_info['top01/emptysub']).toEqual({ empty: true }); expect(a.folder_info.top00).toEqual({ empty: false }); expect(a.folder_info['top00/a/b']).toEqual({ empty: false }); expect(Object.keys(a.folder_info)).toContain('top00/a/b/c')
  })
  it('the cap and the total: at most 25,000 files shown, the rest counted; past 200,000 the total stops and says it is a floor', async () => {
    for (let i = 0; i < 26_000; i++) TREE[`${O}/big/f${String(i).padStart(5, '0')}.png`] = [1, '2026-11-17 09:00:00']
    let a = await one(); expect(a.capped).toBe(true); expect(a.total).toBe(26_018); expect(a.total_exact).toBe(true); expect(a.runs.reduce((n, r) => n + r.files.length, 0)).toBe(outputsources.MAX_OBJECTS_ALL)
    expect(a.folders).toContain('big'); for (let i = 26_000; i < 201_000; i++) TREE[`${O}/big2/f${i}.png`] = [1, '2026-11-17 09:00:00']
    outputsources.forgetAll(); a = await one(); expect(a.total).toBe(outputsources.HARD_LIMIT); expect(a.total_exact).toBe(false); expect(a.runs.reduce((n, r) => n + r.files.length, 0)).toBe(outputsources.MAX_OBJECTS_ALL)
  }, 60_000)
  it.skipIf(!process.env.PERF)('parses a 50,000-key listing in chunks that yield: the event loop is never held for long', async () => {   // a speed assertion: PERF=1
    for (let i = 0; i < 50_000; i++) TREE[`${O}/lag/d${i % 50}/f${i}.png`] = [1, '2026-11-17 09:00:00']
    let worst = 0, last = performance.now(); const t = setInterval(() => { const n = performance.now(); worst = Math.max(worst, n - last); last = n }, 1)
    await one(); clearInterval(t); expect(worst).toBeLessThan(400)
  }, 60_000)
  it('is cached for 60 s per volume; a Refresh (fresh) bypasses; the default listing is untouched (one level at the root)', async () => {
    let t = Date.parse('2026-11-19T10:00:00Z'); const now = () => new Date(t)
    await one(VOL, { fresh: false, now }); await one(VOL, { fresh: false, now }); expect(calls.filter((c) => c[0] === 's3')).toHaveLength(1)
    t += 61_000; await one(VOL, { fresh: false, now }); expect(calls.filter((c) => c[0] === 's3')).toHaveLength(2); await one(VOL, { fresh: true, now }); expect(calls.filter((c) => c[0] === 's3')).toHaveLength(3)
    calls.length = 0; outputsources.forgetAll(); const plain = await outputsources.volumeS3.list({ volume_id: VOL }, { aws, fresh: true, prefix: '' }); expect(plain.folders).toContain('top00'); expect(calls.filter((c) => c[0] === 's3')[0]).not.toContain('--recursive'); expect(plain.runs.map((r) => r.folder)).toEqual(['']); expect((plain as { total_exact?: boolean }).total_exact).toBeUndefined()
  })
  it('is abortable: a signal stops it, and a second request for the same volume cancels the first', async () => {
    const hang: podpull.AwsRunner = async (args, _e, o) => (args[0] === 's3' ? new Promise((res) => o!.signal!.addEventListener('abort', () => res({ code: 130, stdout: '', stderr: '' }))) : aws(args, {}))
    const ac = new AbortController(); const p = outputsources.volumeS3.list({ volume_id: VOL }, { aws: hang, fresh: true, all: true, signal: ac.signal }); await new Promise((r) => setTimeout(r, 20)); ac.abort(); await expect(p).rejects.toMatchObject({ status: 499 })
    const first = outputsources.volumeS3.list({ volume_id: VOL }, { aws: hang, fresh: true, all: true }); await new Promise((r) => setTimeout(r, 20)); const second = outputsources.volumeS3.list({ volume_id: VOL }, { aws, fresh: true, all: true })
    await expect(first).rejects.toMatchObject({ status: 499 }); expect((await second).total).toBe(18)
  })
  it('as a job: { job_id }, then a status with a live count and the result; Stop cancels it', async () => {
    const r = await outputsources.listOutputs({ volume_id: VOL }, { aws, fresh: true, all: true, job: true, source: 'volume-s3' }) as { job_id: string }; expect(r.job_id).toMatch(/^outputs-/)
    for (let i = 0; i < 100 && outputsources.jobStatus(r.job_id).state === 'listing'; i++) await new Promise((x) => setTimeout(x, 10))
    const st = outputsources.jobStatus(r.job_id); expect(st).toMatchObject({ state: 'done', files_seen: 18 }); expect(st.folders_seen).toBeGreaterThan(16); expect(st.result!.total).toBe(18); expect(st.result!.folders).toContain('top00'); expect(typeof st.elapsed_s).toBe('number')
    const hang: podpull.AwsRunner = async (args, _e, o) => (args[0] === 's3' ? new Promise((res) => o!.signal!.addEventListener('abort', () => res({ code: 130, stdout: '', stderr: '' }))) : aws(args, {}))
    outputsources.forgetAll(); const j = await outputsources.listOutputs({ volume_id: VOL }, { aws: hang, fresh: true, all: true, job: true, source: 'volume-s3' }) as { job_id: string }; await new Promise((x) => setTimeout(x, 20)); expect(outputsources.jobStatus(j.job_id).state).toBe('listing')
    expect(outputsources.jobCancel(j.job_id).state).toBe('cancelled'); await expect(Promise.resolve().then(() => outputsources.jobStatus('nope'))).rejects.toMatchObject({ status: 404 })
  })
})

describe('a folder lists progressively: its own level whole, then the runs below it as far as RunPod answers', () => {
  const rowsOf = (n: number) => Object.entries(TREE).filter(([k]) => k.startsWith(`${O}/proxy_v004/`)).slice(0, n).map(([k, [b, t]]) => ROW(k, b, t)).join('\n') + '\n'
  const fileCount = (l: { runs: { files: unknown[] }[] }) => l.runs.reduce((n, r) => n + r.files.length, 0)

  it('a deep listing that runs past its budget is stopped and what it had printed is used: the folders are whole, partial says why', async () => {
    const slow: podpull.AwsRunner = async (args, env, o) => {
      if (!args.includes('--recursive')) return aws(args, env, o)
      return new Promise((res) => o!.signal!.addEventListener('abort', () => res({ code: 137, stdout: rowsOf(3), stderr: '' }), { once: true }))
    }
    const l = await outputsources.volumeS3.list({ volume_id: VOL }, { aws: slow, fresh: true, prefix: 'proxy_v004', deepBudgetMs: 40 })
    expect(l.partial).toBe(true); expect(l.partial_reason).toMatch(/slow.*first 3 files/); expect(l.capped).toBe(true); expect(l.total).toBe(3)
    expect(l.folders).toEqual(['archival-080', 'archival-084']); expect(fileCount(l)).toBe(3)
    const all = await outputsources.listOutputs({ volume_id: VOL }, { aws: slow, fresh: true, prefix: 'proxy_v004', source: 'volume-s3', deepBudgetMs: 40 })
    expect(all.partial).toBe(true); expect(all.partial_reason).toMatch(/slow/); expect(all.sources[0].ok).toBe(true)
  })

  it('a listing that goes quiet after printing something keeps what it printed (no throw), the cut last line is dropped', async () => {
    const quiet: podpull.AwsRunner = async (args, env, o) => (args.includes('--recursive') ? { code: podpull.AWS_STALLED, stdout: `${rowsOf(2)}2026-11-17 10:00:00      1000 ${O}/proxy_v004/archival-0`, stderr: 'no answer for 90 s' } : aws(args, env, o))
    const l = await outputsources.volumeS3.list({ volume_id: VOL }, { aws: quiet, fresh: true, prefix: 'proxy_v004' })
    expect(l.partial).toBe(true); expect(fileCount(l)).toBe(2); expect(l.folders).toEqual(['archival-080', 'archival-084'])
  })

  it('a listing that printed nothing before the stall falls back to the folder\'s own level: its folders and the files directly in it', async () => {
    TREE[`${O}/proxy_v004/readme.txt`] = [12, '2026-11-17 11:00:00']
    const dead: podpull.AwsRunner = async (args, env, o) => (args.includes('--recursive') ? { code: podpull.AWS_STALLED, stdout: '', stderr: 'no answer for 90 s' } : aws(args, env, o))
    const l = await outputsources.volumeS3.list({ volume_id: VOL }, { aws: dead, fresh: true, prefix: 'proxy_v004' })
    expect(l.partial).toBe(true); expect(l.partial_reason).toMatch(/did not list everything below this folder/); expect(l.folders).toEqual(['archival-080', 'archival-084']); expect(l.folder_info).toEqual({ 'archival-080': {}, 'archival-084': {} })
    expect(l.runs.map((r) => r.files.map((f) => f.filename))).toEqual([['readme.txt']])
  })

  it('a finished listing is unchanged (not partial); a cancelled one still throws; a volume that cannot answer at all still throws', async () => {
    const l = await outputsources.volumeS3.list({ volume_id: VOL }, { ...opts(), prefix: 'proxy_v004' })
    expect(l.partial).toBeUndefined(); expect(l.capped).toBe(false)
    const ac = new AbortController(); ac.abort()
    await expect(outputsources.volumeS3.list({ volume_id: VOL }, { ...opts(), prefix: 'proxy_v004', signal: ac.signal })).rejects.toThrow(/cancelled/)
    const down: podpull.AwsRunner = async () => ({ code: 1, stdout: '', stderr: 'NoSuchBucket' })
    await expect(outputsources.volumeS3.list({ volume_id: VOL }, { aws: down, fresh: true, prefix: 'proxy_v004' })).rejects.toThrow()
  })
})

describe('a folder listing as a job shows what has arrived while it runs', () => {
  const ctx = { volume_id: VOL }
  const wait = async (until: () => boolean, ms = 3000) => { const t0 = Date.now(); while (!until()) { if (Date.now() - t0 > ms) throw new Error('timed out waiting'); await new Promise((r) => setTimeout(r, 5)) } }
  const fileCount = (a: { runs: { files: unknown[] }[] }) => a.runs.reduce((n, r) => n + r.files.length, 0)

  it('the folder\'s own level is shown at once, the files below it arrive in snapshots (a chunk may end in the middle of a line), then the job is done with the same answer a plain call gives', async () => {
    let release!: () => void; const gate = new Promise<void>((r) => { release = r })
    const streaming: podpull.AwsRunner = async (args, env, o) => {
      const all = await aws(args, env, o)
      if (!args.includes('--recursive')) return all
      const text = all.stdout, cut = Math.floor(text.length / 2) + 7   // the first chunk ends inside a row
      o?.onData?.(text.slice(0, cut)); await gate; o?.onData?.(text.slice(cut))
      return all
    }
    const { job_id } = (await outputsources.listOutputs(ctx, { aws: streaming, fresh: true, prefix: 'proxy_v004', source: 'volume-s3', job: true, partialEveryMs: 0 })) as { job_id: string }
    await wait(() => !!outputsources.jobStatus(job_id).partial_result && fileCount(outputsources.jobStatus(job_id).partial_result!) > 0)
    const mid = outputsources.jobStatus(job_id)
    expect(mid.state).toBe('listing'); expect(mid.result).toBeUndefined()
    expect(mid.partial_result!.folders).toEqual(['archival-080', 'archival-084'])   // whole from the start
    const seen = fileCount(mid.partial_result!); expect(seen).toBeGreaterThan(0); expect(seen).toBeLessThan(8)
    release()
    await wait(() => outputsources.jobStatus(job_id).state === 'done')
    const done = outputsources.jobStatus(job_id)
    expect(done.partial_result).toBeUndefined(); expect(fileCount(done.result!)).toBe(8)
    const plain = (await outputsources.listOutputs(ctx, { ...opts(), prefix: 'proxy_v004', source: 'volume-s3' })) as outputsources.Answer
    expect(done.result!.runs.map((r) => r.folder)).toEqual(plain.runs.map((r) => r.folder)); expect(done.result!.total).toBe(plain.total)
  })

  it('a folder job cancelled while it streams ends cancelled; a folder job does not cancel the whole-tree job, a second folder job cancels the first', async () => {
    let hold!: () => void; const gate = new Promise<void>((r) => { hold = r })
    const stuck: podpull.AwsRunner = async (args, env, o) => { if (!args.includes('--recursive')) return aws(args, env, o); if (o?.signal?.aborted) return { code: 137, stdout: '', stderr: '' }; o?.onData?.(''); await Promise.race([gate, new Promise<void>((res) => o?.signal?.addEventListener('abort', () => res(), { once: true }))]); return o?.signal?.aborted ? { code: 137, stdout: '', stderr: '' } : aws(args, env, o) }   // like the real runner: an abort ends the call
    const a = (await outputsources.listOutputs(ctx, { aws: stuck, fresh: true, prefix: 'proxy_v004', source: 'volume-s3', job: true })) as { job_id: string }
    const all = (await outputsources.listOutputs(ctx, { aws: stuck, fresh: true, all: true, source: 'volume-s3', job: true })) as { job_id: string }
    expect(outputsources.jobStatus(a.job_id).state).toBe('listing')   // the whole-tree job did not cancel the folder job
    const b = (await outputsources.listOutputs(ctx, { aws: stuck, fresh: true, prefix: 'proxy_v005', source: 'volume-s3', job: true })) as { job_id: string }
    await wait(() => outputsources.jobStatus(a.job_id).state === 'cancelled')   // the second folder job did
    expect(outputsources.jobStatus(all.job_id).state).toBe('listing')
    outputsources.jobCancel(b.job_id); outputsources.jobCancel(all.job_id); hold()
    await wait(() => outputsources.jobStatus(b.job_id).state === 'cancelled')
  })
})
