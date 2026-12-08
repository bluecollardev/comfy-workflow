// ADR-091: before a pod is rented, what on the volume would make a run fail; only an unfinished depth cache may be cleared, on a yes. A fake volume: nothing real is touched.
import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { scratch } from './helpers.js'
import * as preflight from '../src/preflight.js'
import * as runflows from '../src/runflows.js'
import * as mounts from '../src/mounts.js'
import * as volumeround from '../src/volumeround.js'
import type * as podpull from '../src/podpull.js'

const VOL = 'a3upg9ey48', OUT = 'comfy-shared/output/nf-v030'
let TREE: Record<string, number> = {}, removed: string[] = [], dir = '', broken = ''
const graph = (shot: string) => JSON.stringify({ nodes: [
  { type: 'BincWritePlateDPXChunk', widgets_values: ['', `/workspace/${OUT}/${shot}/LEFT`] },
  { type: 'BincDepthCacheBuild', widgets_values: ['', 1, 3, `/workspace/${OUT}/${shot}/depth_cache`] },
  { type: 'BincWritePlateDPXChunk', mode: 4, widgets_values: ['', `/workspace/${OUT}/${shot}/BYPASSED`] },
] })
const aws: podpull.AwsRunner = async (args) => {
  const key = args.find((a) => a.startsWith('s3://'))!.slice(`s3://${VOL}/`.length)
  if (broken && args[1] === 'ls' && key.startsWith(broken)) return { code: 255, stdout: '', stderr: 'AccessDenied' }
  if (args[1] === 'cp') return { code: 0, stdout: graph(key.split('/')[3]), stderr: '' }
  if (args[1] === 'rm') { removed.push(key); delete TREE[key]; return { code: 0, stdout: '', stderr: '' } }
  const pre = key.endsWith('/') ? key : `${key}/`, under = Object.entries(TREE).filter(([k]) => k.startsWith(pre))
  if (!under.length) return { code: 1, stdout: '', stderr: '' }
  return { code: 0, stdout: under.map(([k, b]) => `2026-12-08 10:00:00 ${String(b).padStart(10)} ${k}`).join('\n'), stderr: '' }
}
const opts = () => ({ aws, fresh: true })

beforeEach(() => {
  dir = scratch(); process.env.POD_MANAGER_CONFIG_DIR = dir; process.env.HISTORY_FILE = join(dir, 'history.jsonl')
  process.env.RUNPOD_S3_ACCESS_KEY = 'user_x'; process.env.RUNPOD_S3_SECRET_KEY = 'rps_y'
  const c = mounts.defaults(); c.dry_run = false; c.data_center_id = 'EU-RO-1'; c.network_volume_id = VOL; mounts.save(c)
  removed = []; broken = ''; volumeround.forgetCache()
  TREE = {
    'comfy-shared/workflows/r1/nf-41/nf-41__v030.json': 5, 'comfy-shared/workflows/r1/nf-42/nf-42__v030.json': 5, 'comfy-shared/workflows/r1/nf-43/nf-43__v030.json': 5,
    [`${OUT}/nf-41/LEFT/000001.dpx`]: 9, [`${OUT}/nf-41/depth_cache/DEPTH_CACHE_REPORT.json`]: 9, [`${OUT}/nf-41/depth_cache/depth/1.exr`]: 9,
    [`${OUT}/nf-42/depth_cache/raw/1.exr`]: 9, [`${OUT}/nf-42/depth_cache/raw/2.exr`]: 0,
  }
})
afterEach(() => { delete process.env.POD_MANAGER_CONFIG_DIR; delete process.env.RUNPOD_S3_ACCESS_KEY; delete process.env.RUNPOD_S3_SECRET_KEY })

describe('the check before a run', () => {
  it('says which shot has frames already, which has an unfinished cache, and nothing for a clean one', async () => {
    const r = await preflight.check(VOL, 'r1', ['nf-41', 'nf-42', 'nf-43'], opts())
    expect(r.checked).toBe(3)
    expect(r.problems.map((p) => [p.shot, p.code, p.clearable])).toEqual([['nf-41', 'frames-exist', false], ['nf-42', 'cache-unfinished', true]])
    expect(r.problems[0].message).toMatch(/never overwrites/)
  })
  it('clears only an unfinished cache, only on a yes, and writes down what went', async () => {
    const folder = `${OUT}/nf-42/depth_cache`
    await expect(preflight.clearCache(VOL, folder, {}, opts())).rejects.toThrow(/needs a yes/)
    await expect(preflight.clearCache(VOL, `${OUT}/nf-41/depth_cache`, { confirmed: true }, opts())).rejects.toThrow(/not unfinished/)
    await expect(preflight.clearCache(VOL, `${OUT}/nf-41/LEFT`, { confirmed: true }, opts())).rejects.toThrow(/Only a depth_cache/)
    expect(removed).toEqual([])
    expect(await preflight.clearCache(VOL, folder, { confirmed: true }, opts())).toMatchObject({ removed: 2, failed: [], left: 0 })
    expect(removed.every((k) => k.startsWith(`${folder}/`))).toBe(true)
    expect(readFileSync(join(dir, readdirSync(dir).find((f) => f.startsWith('deleted-depth-caches'))!), 'utf8')).toContain(`${folder}/raw/1.exr`)
  })
  it('never deletes weights', async () => {
    TREE[`${OUT}/nf-42/depth_cache/model.safetensors`] = 9
    await expect(preflight.clearCache(VOL, `${OUT}/nf-42/depth_cache`, { confirmed: true }, opts())).rejects.toThrow(/weights/)
    expect(removed).toEqual([])
  })
})

// the OCIO writer replaces files without asking: these are the sets a run would wipe
const ocio = (folder: string, name: string, o: { container?: string; still?: string; tagged?: boolean; mode?: number; wired?: boolean } = {}) => ({
  type: 'OCIOWrite', mode: o.mode ?? 0, inputs: o.wired ? [{ name: 'filename', link: 7 }] : [],
  widgets_values: ['none', 'ACEScg', 'Rec.709', o.container ?? 'sequence', o.still ?? 'dpx', 'prores_4444', '16', 'zip', false, 1, 241, 0, 1, false, o.tagged ?? false, folder, name],
})
const ui = (...nodes: unknown[]) => JSON.stringify({ nodes })
const A = 'comfy-shared/output/canal/shot/a'

describe('what a run would write over', () => {
  const check = (text: string) => preflight.checkTexts(VOL, 'shot', [text], opts())
  beforeEach(() => {
    Object.assign(TREE, {
      [`${A}/L/shot_L.0000.dpx`]: 9, [`${A}/L/shot_L.0001.dpx`]: 9, [`${A}/L/other.0000.dpx`]: 9, [`${A}/L/sub/shot_L.0000.dpx`]: 9,
      [`${A}/proxy/shot_SBS_Rec709.mp4`]: 9,
    })
  })
  it('counts exactly the files the writer names, in its own folder', async () => {
    const [p, ...rest] = await check(ui(ocio(`/workspace/${A}/L`, 'shot_L')))
    expect(rest).toEqual([]); expect(p).toMatchObject({ code: 'overwrite', folder: `${A}/L`, files: 2, approvable: true, clearable: false })
    expect(p.message).toBe(`This run WRITES OVER 2 DPX frame(s) already in ${A}/L.`)
  })
  it('a video with the colour space in its name is found; a relative and a $OUTPUT folder resolve to the output folder', async () => {
    for (const f of [`/workspace/${A}/proxy`, 'canal/shot/a/proxy', '$OUTPUT/canal/shot/a/proxy']) {
      expect((await check(ui(ocio(f, 'shot_SBS', { container: 'video', tagged: true })))).map((p) => p.files)).toEqual([1])
    }
  })
  it('nothing to say for another name, another extension, an empty folder, or a muted writer', async () => {
    for (const n of [ocio(`/workspace/${A}/L`, 'shot_R'), ocio(`/workspace/${A}/L`, 'shot_L', { still: 'exr' }), ocio(`/workspace/${A}/R`, 'shot_R'), ocio(`/workspace/${A}/L`, 'shot_L', { mode: 2 })]) expect(await check(ui(n, { type: 'LoadImage' }))).toEqual([])
  })
  it('reads an API-format graph too', async () => {
    const api = JSON.stringify({ '1': { class_type: 'OCIOWrite', inputs: { container: 'sequence', still_format: 'dpx', colorspace_in_name: false, output_folder: `/workspace/${A}/L`, filename: 'shot_L' } } })
    expect((await check(api)).map((p) => [p.code, p.files])).toEqual([['overwrite', 2]])
  })
  it('an unknown writer pointed at a folder with files asks; the same folder only read does not', async () => {
    expect((await check(ui({ type: 'SomeExportThing', widgets_values: [`/workspace/${A}/L`] }))).map((p) => p.code)).toEqual(['may-overwrite'])
    expect(await check(ui({ type: 'SomeSequenceLoader', widgets_values: [`/workspace/${A}/L`] }))).toEqual([])
  })
  it('not knowing is said, never passed: a failed listing, a wired file name, a file that is not a graph, no graph', async () => {
    broken = A
    expect(await check(ui(ocio(`/workspace/${A}/L`, 'shot_L')))).toMatchObject([{ code: 'unchecked', approvable: true, folder: 'unchecked:shot' }])
    broken = ''
    expect((await check(ui(ocio(`/workspace/${A}/R`, 'x', { wired: true })))).map((p) => p.code)).toEqual(['unchecked'])
    for (const t of ['not json', '{}']) expect((await check(t)).map((p) => p.code)).toEqual(['unchecked'])
    expect((await preflight.checkTexts(VOL, 'shot', [], opts())).map((p) => p.code)).toEqual(['unchecked'])
  })
  it('nothing is ever removed by looking', async () => { await check(ui(ocio(`/workspace/${A}/L`, 'shot_L'))); expect(removed).toEqual([]) })
})

describe('a manual run on a pod', () => {
  const fetchFn = (async () => ({ ok: true, text: async () => ui(ocio(`/workspace/${A}/L`, 'shot_L')) })) as unknown as typeof fetch
  const found = (approvable: boolean) => async () => [{ folder: `${A}/L`, approvable, message: 'This run WRITES OVER 2 DPX frame(s).' }]
  it('is refused until a person says yes; an unfinished cache is refused even then', async () => {
    await expect(runflows.guardOverwrite(VOL, 'http://pod', ['x.json'], { preflight: found(true) }, fetchFn)).rejects.toThrow(runflows.NEEDS_APPROVAL)
    await expect(runflows.guardOverwrite(VOL, 'http://pod', ['x.json'], { preflight: found(true), overwriteOk: true }, fetchFn)).resolves.toBeUndefined()
    await expect(runflows.guardOverwrite(VOL, 'http://pod', ['x.json'], { preflight: found(false), overwriteOk: true }, fetchFn)).rejects.toThrow(/Not started/)
    await expect(runflows.guardOverwrite(VOL, 'http://pod', ['x.json'], { preflight: async () => [] }, fetchFn)).resolves.toBeUndefined()
  })
})

describe('writers that are not called writers, and destinations that cannot be followed', () => {
  const check = (...nodes: unknown[]) => preflight.checkTexts(VOL, 'shot', [JSON.stringify({ nodes })], opts())
  const carry = (dir: string) => ({ type: 'BH25_CarryObjects', inputs: [{ name: 'plate', widget: {} }, { name: 'out_dir', widget: {} }], widgets_values: ['p', dir] })
  beforeEach(() => { TREE[`${A}/carry/dpx/plate/0001.dpx`] = 9 })
  it('a node with an out_dir is a writer, nested files included', async () => {
    expect((await check(carry(`/workspace/${A}/carry`))).map((p) => [p.code, p.files])).toEqual([['may-overwrite', 1]])
  })
  it('a destination outside the output folder, relative, with .. or wired is said, not dropped', async () => {
    for (const d of ['/tmp/elsewhere', 'rel/folder', `/workspace/${A}/../x`]) expect((await check(carry(d))).map((p) => p.code), d).toEqual(['unchecked'])
    expect((await check({ type: 'Thing', inputs: [{ name: 'out_dir', link: 3, widget: {} }], widgets_values: [''] })).map((p) => p.code)).toEqual(['unchecked'])
  })
  it('one graph that cannot be understood does not hide what the others would write over, or an unfinished cache', async () => {
    const got = await preflight.checkTexts(VOL, 'shot', ['not json', JSON.stringify({ nodes: [carry(`/workspace/${A}/carry`), { type: 'BincDepthCacheBuild', widgets_values: ['', 1, 3, `/workspace/${OUT}/nf-42/depth_cache`] }] })], opts())
    expect(got.map((p) => p.code).sort()).toEqual(['cache-unfinished', 'may-overwrite', 'unchecked'])
  })
})
