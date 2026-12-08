// docs/ADR-098: after a run that succeeded, a finished depth cache's working passes go. This deletes files, so every refusal is tested. A fake volume: nothing real is touched.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { scratch } from './helpers.js'
import * as chunking from '../src/chunking.js'
import * as chunkrecord from '../src/chunkrecord.js'
import * as depthcleanup from '../src/depthcleanup.js'
import * as mounts from '../src/mounts.js'
import * as podpull from '../src/podpull.js'
import * as podvolume from '../src/podvolume.js'
import * as queue from '../src/queue.js'
import * as rungenerated from '../src/rungenerated.js'
import * as runflows from '../src/runflows.js'
import * as runsplit from '../src/runsplit.js'

const VOL = 'a3upg9ey48', OUT = 'comfy-shared/output/nf-v030', CACHE = `${OUT}/nf-41/depth_cache`, GRAPH = 'r1/nf-41/nf-41__v030.json'
const build = (folder: unknown = `/workspace/${CACHE}`, first: unknown = 1, last: unknown = 3, inputs: unknown[] = []) => ({ type: 'BincDepthCacheBuild', widgets_values: ['/workspace/plates', first, last, folder], inputs })
const ui = (...nodes: unknown[]) => JSON.stringify({ nodes })
const REPORT = JSON.stringify({ version: 'BincDepthCache v003', params: { first: 1, last: 3 }, first: 1, last: 3, frames: 3 })

let TREE: Record<string, { bytes: number; body?: string }> = {}, calls: string[][] = [], dir = ''
let failLs = '', failCp = '', failRm = (_k: string): boolean => false, onRead = (_k: string): void => {}
const aws: podpull.AwsRunner = async (args) => {
  calls.push(args)
  const key = args.find((a) => a.startsWith('s3://'))!.slice(`s3://${VOL}/`.length)
  if (args[1] === 'cp') {
    onRead(key)
    if (failCp && key.includes(failCp)) return { code: 1, stdout: '', stderr: 'NoSuchKey' }
    return TREE[key] ? { code: 0, stdout: TREE[key].body ?? '', stderr: '' } : { code: 1, stdout: '', stderr: 'NoSuchKey' }
  }
  if (args[1] === 'rm') { if (failRm(key)) return { code: 255, stdout: '', stderr: 'AccessDenied' }; delete TREE[key]; return { code: 0, stdout: '', stderr: '' } }
  if (failLs && key.startsWith(failLs)) return { code: 255, stdout: '', stderr: 'AccessDenied' }
  const under = Object.entries(TREE).filter(([k]) => k.startsWith(key.endsWith('/') ? key : `${key}/`))
  if (!under.length) return { code: 1, stdout: '', stderr: '' }
  return { code: 0, stdout: under.map(([k, v]) => `2026-12-08 10:00:00 ${String(v.bytes).padStart(10)} ${k}`).join('\n'), stderr: '' }
}
const put = (k: string, bytes = 1000, body?: string) => { TREE[k] = { bytes, ...(body === undefined ? {} : { body }) } }
const graphAt = (path: string, text: string) => put(`comfy-shared/workflows/${path}`, text.length, text)
/** A finished cache of frames 1-3 with all its passes. */
function cacheAt(folder = CACHE) {
  put(`${folder}/DEPTH_CACHE_REPORT.json`, 400, REPORT)
  for (const sub of ['raw', 'med', 'fwd', 'depth']) for (const n of [1, 2, 3]) put(`${folder}/${sub}/${n}.exr`, sub === 'depth' ? 3000 : 1000)
}
const removed = () => calls.filter((c) => c[1] === 'rm').map((c) => c[2].slice(`s3://${VOL}/`.length))
const events = () => (existsSync(process.env.HISTORY_FILE!) ? readFileSync(process.env.HISTORY_FILE!, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const history = (action: string) => events().filter((e) => e.action === action)
const RAN: depthcleanup.Ran = { volume_id: VOL, shot: 'nf-41', graphs: [GRAPH], what: 'r1 nf-41', task_id: 't-own', job_id: 'j-own' }
const clear = (over: Partial<depthcleanup.Ran> = {}) => depthcleanup.afterSuccess({ ...RAN, ...over }, { aws })
/** Nothing was removed, and the History says why. */
const refused = (reason: RegExp) => {
  expect(removed()).toEqual([])
  expect(history('cleared depth working passes')).toEqual([])
  expect(history('kept depth working passes').map((e) => e.detail).join('\n')).toMatch(reason)
}
const queueWith = (tasks: Partial<queue.Task>[], imports: Partial<queue.ImportRec>[] = []) => writeFileSync(join(dir, 'queue.json'), JSON.stringify({ version: 1, imports, tasks: tasks.map((t, i) => ({ id: `t${i}`, import_id: 'imp1', round: 'r2', kind: 'run', state: 'waiting', depends_on: [], pod_id: null, pod_name: null, ...t })) }))
const config = (over: Partial<mounts.MountsConfig> = {}) => mounts.save({ ...mounts.defaults(), dry_run: false, data_center_id: 'EU-RO-1', network_volume_id: VOL, ...over })

beforeEach(async () => {
  dir = scratch(); process.env.HISTORY_FILE = join(dir, 'history.jsonl')
  process.env.RUNPOD_S3_ACCESS_KEY = 'user_x'; process.env.RUNPOD_S3_SECRET_KEY = 'rps_y'
  config(); podvolume.reset(); queue.forget()
  TREE = {}; calls = []; failLs = ''; failCp = ''; failRm = () => false; onRead = () => {}
  graphAt(GRAPH, ui(build()))
  cacheAt()
  await depthcleanup.set(true)
})
afterEach(() => {
  vi.restoreAllMocks(); queue.stop(); queue.reset(); queue.forget(); rungenerated.setDeps(null)
  podpull.setAwsOverride(async () => ({ code: 127, stdout: '', stderr: 'no aws in tests' }))
  delete process.env.RUNPOD_S3_ACCESS_KEY; delete process.env.RUNPOD_S3_SECRET_KEY; delete process.env.RUNPOD_DRY_RUN; delete process.env.HISTORY_FILE
})

const WORKING = ['fwd', 'med', 'raw'].flatMap((s) => [1, 2, 3].map((n) => `${CACHE}/${s}/${n}.exr`))

describe('the switch', () => {
  it('is off with no file, a damaged one, or anything that does not clearly say on', async () => {
    scratch()
    expect(depthcleanup.get()).toEqual({ enabled: false })
    for (const text of ['not json', '{}', '{"clear_depth_working":true}', '{"version":1,"clear_depth_working":"true"}', '{"version":2,"clear_depth_working":true}', 'null']) {
      writeFileSync(join(process.env.POD_MANAGER_CONFIG_DIR!, 'depth-cleanup.json'), text)
      expect(depthcleanup.get(), text).toEqual({ enabled: false })
    }
  })
  it('takes only true or false, and is written down when it changes', async () => {
    await expect(depthcleanup.set('yes')).rejects.toThrow(/on or off/)
    await expect(depthcleanup.set(undefined)).rejects.toThrow(/on or off/)
    expect(await depthcleanup.set(false)).toEqual({ enabled: false })
    await depthcleanup.set(false)
    expect(events().map((e) => e.action)).toEqual(['clear depth working passes after a run turned on', 'clear depth working passes after a run turned off'])
  })
  it('is outside the Default Configuration: a save, a reset or an old file neither sets nor clears it', async () => {
    const old = { folders: {}, network_volume_id: VOL }
    writeFileSync(join(dir, 'mounts.json'), JSON.stringify(old))
    expect(depthcleanup.enabled()).toBe(true)
    mounts.put({ ...mounts.load(), idle_stop_minutes: 9 })
    mounts.put({ clear_depth_working: false } as never)
    expect(depthcleanup.enabled()).toBe(true)
    await depthcleanup.set(false)
    mounts.put({ ...mounts.load(), clear_depth_working: true } as never)
    expect(depthcleanup.enabled()).toBe(false)
  })
  it('off: nothing is read, listed, removed or written', async () => {
    await depthcleanup.set(false)
    const before = events().length
    await clear()
    expect(calls).toEqual([]); expect(events()).toHaveLength(before)
  })
})

describe('what is removed', () => {
  it('only the numbered frames of raw, med and fwd, one by one; depth/, the report and everything else stay', async () => {
    const others = [`${CACHE}/DEPTH_CACHE_PARAMS.json`, `${CACHE}/raw/notes.txt`, `${CACHE}/raw/._tmp_1.exr`, `${CACHE}/raw/old/1.exr`, `${CACHE}/raw/a1.exr`, `${CACHE}/med/1.exr.bak`, `${CACHE}/other/1.exr`, `${CACHE}/rawer/1.exr`, `${CACHE}/1.exr`, `${CACHE}_v2/raw/1.exr`, `${OUT}/nf-41/LEFT/000001.dpx`]
    for (const k of others) put(k)
    await clear()
    expect(removed().sort()).toEqual(WORKING)
    expect(Object.keys(TREE).filter((k) => k.startsWith('comfy-shared/output/')).sort()).toEqual([...others, `${CACHE}/DEPTH_CACHE_REPORT.json`, ...[1, 2, 3].map((n) => `${CACHE}/depth/${n}.exr`)].sort())
    expect(calls.some((c) => c.includes('--recursive') && c[1] !== 'ls')).toBe(false)
    expect(calls.every((c) => ['ls', 'cp', 'rm'].includes(c[1]))).toBe(true)
  })
  it('every removed key is written down, and the History says how many and how big', async () => {
    await clear()
    const log = readFileSync(join(dir, readdirSync(dir).find((f) => f.startsWith('deleted-depth-caches'))!), 'utf8')
    expect(log.split('\n').filter(Boolean).sort()).toEqual(WORKING.map((k) => `${VOL}\t${k}`))
    const [e] = history('cleared depth working passes')
    expect(e).toMatchObject({ kind: 'change', area: 'volume', what: CACHE })
    expect(e.detail).toMatch(/^9 file\(s\), 9000 bytes removed/)
    expect(e.detail).toMatch(/r1 nf-41/)
  })
  it('a second run of the same cache finds nothing to remove and says nothing', async () => {
    await clear(); calls = []
    const before = events().length
    await clear()
    expect(removed()).toEqual([]); expect(events()).toHaveLength(before)
  })
  it('reads an API-format graph too, and a graph with no depth cache says nothing', async () => {
    graphAt('r1/nf-41/api-form.json', JSON.stringify({ 1: { class_type: 'BincDepthCacheBuild', inputs: { plate_folder: '/workspace/plates', first_frame: 1, last_frame: 3, cache_folder: `/workspace/${CACHE}/` } } }))
    graphAt('r1/nf-41/plain.json', ui({ type: 'SaveImage', widgets_values: ['x'] }))
    const before = events().length
    await clear({ graphs: ['r1/nf-41/plain.json'] })
    expect(removed()).toEqual([]); expect(events()).toHaveLength(before)
    await clear({ graphs: ['r1/nf-41/api-form.json', 'r1/nf-41/plain.json'] })
    expect(removed()).toHaveLength(9)
  })
  it('a Load node or the same cache in a second graph of this run is no obstacle', async () => {
    graphAt('r1/nf-41/right.json', ui(build(), { type: 'BincDepthCacheLoad', widgets_values: [`/workspace/${CACHE}`, 1, 3] }))
    await clear({ graphs: [GRAPH, 'r1/nf-41/right.json'] })
    expect(removed()).toHaveLength(9)
  })
  it('two removals of one cache at once remove each file once', async () => {
    await Promise.all([clear(), clear({ task_id: 't-other' })])
    expect(removed().sort()).toEqual(WORKING)
    expect(history('cleared depth working passes')).toHaveLength(1)
  })
})

describe('nothing is removed', () => {
  it('in no-spend mode, from the configuration or the environment', async () => {
    config({ dry_run: true })
    await clear()
    config(); process.env.RUNPOD_DRY_RUN = '1'
    await clear()
    expect(calls).toEqual([])
  })
  it('after a run of only a frame range', async () => { await clear({ ranged: true }); refused(/only a frame range/) })
  it('when a graph cannot be read, or is not a graph', async () => {
    failCp = 'workflows/'
    await clear(); refused(/could not be read/)
    failCp = ''; graphAt(GRAPH, 'not json')
    await clear(); refused(/could not be read/)
    graphAt(GRAPH, '{"nodes":[]}')
    await clear(); refused(/could not be read/)
  })
  it('when one of the run\'s graphs cannot be read, even if another names the cache', async () => { await clear({ graphs: [GRAPH, 'r1/nf-41/gone.json'] }); refused(/gone|could not be read/) })
  it('when the cache folder is wired in from another node', async () => {
    graphAt(GRAPH, ui(build(`/workspace/${CACHE}`, 1, 3, [{ name: 'cache_folder', link: 4, widget: {} }])))
    await clear(); refused(/wired in/)
    graphAt(GRAPH, JSON.stringify({ 1: { class_type: 'BincDepthCacheBuild', inputs: { cache_folder: ['2', 0] } } }))
    await clear(); refused(/wired in/)
  })
  it.each([
    ['outside comfy-shared/output', '/workspace/comfy-shared/input/nf-41/depth_cache'],
    ['relative', 'comfy-shared/output/nf-v030/nf-41/depth_cache'],
    ['another mount', '/runpod-volume/comfy-shared/output/nf-41/depth_cache'],
    ['with ..', `/workspace/${OUT}/nf-41/../nf-41/depth_cache`],
    ['with a backslash', `/workspace/${OUT}/nf-41\\depth_cache`],
    ['empty', ''],
    ['not text', 7],
  ])('when the cache folder is %s', async (_n, folder) => { graphAt(GRAPH, ui(build(folder))); await clear(); refused(/not a folder under/) })
  it.each([
    ['not a depth_cache folder', `${OUT}/nf-41/depth`, /only a depth_cache folder/],
    ['a folder inside a depth_cache', `${CACHE}/sub`, /only a depth_cache folder/],
    ['under a models folder', 'comfy-shared/output/models/depth_cache', /models or tensors/],
    ['under a tensors folder', 'comfy-shared/output/Tensors/depth_cache', /models or tensors/],
  ])('when it is %s', async (_n, folder, reason) => { cacheAt(folder); graphAt(GRAPH, ui(build(`/workspace/${folder}`))); await clear(); refused(reason) })
  it.each([
    ['in the cache path', { folder: `${OUT}/cgi-042/depth_cache` }],
    ['inside a longer folder name', { folder: `${OUT}/CGI-042_v2/depth_cache` }],
    ['as the shot', { shot: 'cgi-042' }],
    ['in the graph path', { graph: 'r1/cgi-042/g.json' }],
    ['an approved graph under 04_GRAPH', { graph: 'r1/nf-41/04_GRAPH/g.json' }],
  ] as [string, { folder?: string; shot?: string; graph?: string }][])('for a locked shot: %s', async (_n, o) => {
    const folder = o.folder ?? CACHE, graph = o.graph ?? GRAPH
    cacheAt(folder); graphAt(graph, ui(build(`/workspace/${folder}`)))
    await clear({ graphs: [graph], ...(o.shot ? { shot: o.shot } : {}) })
    refused(/locked shot/)
  })
  it('for a shot the project tracker marks locked', async () => {
    const project = join(dir, 'project'); mkdirSync(join(project, '04_TRACKER'), { recursive: true })
    writeFileSync(join(project, '04_TRACKER', 'shots.csv'), 'shot,locked\nnf-41,yes\n')
    config({ folders: { ...mounts.defaults().folders, project } })
    await clear(); refused(/locked shot \(nf-41/)
  })
  it.each(['raw', 'med', 'fwd'])('when a graph of the run reads %s itself', async (sub) => {
    graphAt(GRAPH, ui(build(), { type: 'LoadImagesFromFolder', widgets_values: [`/workspace/${CACHE}/${sub}`] }))
    await clear(); refused(/reads or writes raw, med or fwd/)
  })
  it('when the cache cannot be listed', async () => { failLs = CACHE; await clear(); refused(/could not be listed/) })
  it('when aws itself blows up, and it never throws', async () => {
    await expect(depthcleanup.afterSuccess(RAN, { aws: async () => { throw new Error('spawn aws ENOENT') } })).resolves.toBeUndefined()
    refused(/ENOENT/)
  })
  it('when there are no S3 keys', async () => { delete process.env.RUNPOD_S3_ACCESS_KEY; delete process.env.RUNPOD_S3_SECRET_KEY; await clear(); refused(/./) })
  it('when there is no report (also: a report somewhere else does not count)', async () => {
    delete TREE[`${CACHE}/DEPTH_CACHE_REPORT.json`]; put(`${CACHE}/depth/DEPTH_CACHE_REPORT.json.old`)
    await clear(); refused(/no DEPTH_CACHE_REPORT/)
  })
  it('when the report cannot be read', async () => { failCp = 'DEPTH_CACHE_REPORT'; await clear(); refused(/report could not be read/) })
  it.each([
    ['not JSON', 'half a rep', /could not be read/],
    ['null', 'null', /does not say/],
    ['without a frame count', JSON.stringify({ params: {}, first: 1, last: 3 }), /does not say/],
    ['with a count as text', JSON.stringify({ params: {}, first: 1, last: 3, frames: '3' }), /does not say/],
    ['with no range', JSON.stringify({ params: {}, frames: 3 }), /does not say/],
    ['whose count is not its range', JSON.stringify({ params: {}, first: 1, last: 4, frames: 3 }), /does not say/],
    ['of no frames', JSON.stringify({ params: {}, first: 1, last: 0, frames: 0 }), /does not say/],
    ['without settings', JSON.stringify({ first: 1, last: 3, frames: 3 }), /does not say/],
  ])('when the report is %s', async (_n, body, reason) => { put(`${CACHE}/DEPTH_CACHE_REPORT.json`, 10, body); await clear(); refused(reason) })
  it.each([[1, 5], [2, 3]])('when the report is for other frames than the graph (%i-%i)', async (a, b) => { graphAt(GRAPH, ui(build(`/workspace/${CACHE}`, a, b))); await clear(); refused(new RegExp(`report is for frames 1-3, the graph for ${a}-${b}`)) })
  it('when two graphs of the run build the cache with different ranges', async () => {
    graphAt('r1/nf-41/two.json', ui(build(`/workspace/${CACHE}`, 1, 2)))
    await clear({ graphs: [GRAPH, 'r1/nf-41/two.json'] }); refused(/different frame ranges/)
  })
  it.each([
    ['a depth frame is missing', () => { delete TREE[`${CACHE}/depth/2.exr`] }],
    ['there is one depth frame too many', () => put(`${CACHE}/depth/4.exr`)],
    ['a depth frame is empty', () => put(`${CACHE}/depth/2.exr`, 0)],
    ['a depth frame is outside the range', () => { delete TREE[`${CACHE}/depth/2.exr`]; put(`${CACHE}/depth/9.exr`) }],
    ['two names are the same frame', () => { delete TREE[`${CACHE}/depth/2.exr`]; put(`${CACHE}/depth/01.exr`) }],
    ['depth holds another file', () => put(`${CACHE}/depth/._tmp_1.exr`)],
    ['a frame sits in a folder under depth', () => { delete TREE[`${CACHE}/depth/2.exr`]; put(`${CACHE}/depth/x/2.exr`) }],
    ['depth is empty', () => { for (const n of [1, 2, 3]) delete TREE[`${CACHE}/depth/${n}.exr`] }],
  ])('when %s', async (_n, spoil) => { spoil(); await clear(); refused(/the report says 3/) })
  it.each(['raw/model.safetensors', 'depth/model.ckpt', 'x.pt', 'med/weights.GGUF', 'fwd/a.tensors', 'sub/deep/b.pth', 'c.onnx'])('when the folder holds a weight file (%s)', async (name) => {
    put(`${CACHE}/${name}`); await clear(); refused(/model weight/)
  })
  it('when the pod is on another volume than the run is recorded on', async () => {
    podvolume.remember('pod1', 'othervolume'); await clear({ pod_id: 'pod1' }); refused(/pod's volume/)
  })
  it('when the list of removed files cannot be written', async () => {
    mkdirSync(join(dir, `deleted-depth-caches-${new Date().toISOString().slice(0, 10)}.tsv`))
    await clear(); refused(/EISDIR/)
  })
})

describe('nothing is removed while someone else uses the cache or the shot', () => {
  const OTHER = 'r2/nf-99/g.json'
  it.each(['waiting', 'running', 'held', 'interrupted'] as const)('a %s queue task of the same shot', async (state) => {
    queueWith([{ shot: 'nf-41', state, graphs: ['r2/nf-41/g.json'] }]); await clear(); refused(/same shot/)
  })
  it('a task of the shot the cache folder belongs to, after a run started by hand', async () => {
    queueWith([{ shot: 'nf-41', graphs: [] }]); await clear({ shot: '' }); refused(/same shot/)
  })
  it.each([
    ['builds it', ui(build())],
    ['loads it', ui({ type: 'BincDepthCacheLoad', widgets_values: [`/workspace/${CACHE}`, 1, 3] })],
    ['reads its depth frames', ui({ type: 'LoadImages', widgets_values: [`/workspace/${CACHE}/depth`] })],
    ['names it from $OUTPUT', ui({ type: 'OCIORead', widgets_values: [`$OUTPUT/${CACHE.slice('comfy-shared/output/'.length)}`] })],
  ])('a waiting task of another shot whose graph %s', async (_n, text) => {
    graphAt(OTHER, text); queueWith([{ shot: 'nf-99', graphs: [OTHER] }]); await clear(); refused(/uses this cache/)
  })
  it('a task whose graph cannot be read, understood, or whose cache folder is wired in', async () => {
    queueWith([{ shot: 'nf-99', graphs: [OTHER] }]); await clear(); refused(/could not be checked/)
    graphAt(OTHER, 'garbage'); await clear(); refused(/could not be checked/)
    graphAt(OTHER, ui(build('x', 1, 3, [{ name: 'cache_folder', link: 1 }]))); await clear(); refused(/could not be checked.*wired in/)
  })
  it('a waiting task whose graphs are not known yet', async () => { queueWith([{ shot: 'nf-99' }]); await clear(); refused(/not known yet/) })
  it('a queue file that cannot be read', async () => { writeFileSync(join(dir, 'queue.json'), '{"tasks": ['); await clear(); refused(/queue file could not be read/) })
  it('but tasks that are over, other shots with other caches, other volumes and this task itself do not count', async () => {
    graphAt(OTHER, ui(build(`/workspace/${OUT}/nf-99/depth_cache`)))
    graphAt('r3/nf-98/g.json', ui(build()))
    queueWith([
      { shot: 'nf-41', state: 'done', graphs: [GRAPH] }, { shot: 'nf-41', state: 'failed', graphs: [GRAPH] }, { shot: 'nf-41', state: 'cancelled', graphs: [GRAPH] },
      { id: 't-own', shot: 'nf-41', state: 'running', graphs: [GRAPH] }, { shot: 'nf-99', graphs: [OTHER] }, { kind: 'pull', shot: null },
      { shot: 'nf-98', import_id: 'far', graphs: ['r3/nf-98/g.json'] },
    ], [{ id: 'far', volume_id: 'othervolume', state: 'active' }, { id: 'imp1', state: 'active' }])
    await clear()
    expect(removed()).toHaveLength(9)
  })
  it('a task that is queued while the cache is being looked at (checked again at the last moment)', async () => {
    onRead = (k) => { if (k.endsWith('DEPTH_CACHE_REPORT.json')) queueWith([{ shot: 'nf-41', graphs: [] }]) }
    // the first look already sees it; and one that appears only after the first look:
    await clear(); refused(/same shot/)
    queueWith([]); onRead = () => {}
    graphAt(OTHER, ui({ type: 'SaveImage', widgets_values: ['x'] }))
    queueWith([{ shot: 'nf-99', graphs: [OTHER] }])
    let seen = 0
    const real = runflows.activeRuns
    vi.spyOn(runflows, 'activeRuns').mockImplementation(() => (++seen > 1 ? [{ id: 'late', pod_id: 'p9', paths: ['r1/nf-41/again.json'] }] : real()))
    await clear(); expect(seen).toBe(2); refused(/run under way on pod p9/)
  })
  it('a run under way in this app: of the shot, or of a graph that uses the cache', async () => {
    const spy = vi.spyOn(runflows, 'activeRuns').mockReturnValue([{ id: 'j2', pod_id: 'p2', paths: ['r1/nf-41/chunk2.json'] }])
    await clear(); refused(/run under way on pod p2 runs a graph of nf-41/)
    graphAt(OTHER, ui(build()))
    spy.mockReturnValue([{ id: 'j3', pod_id: 'p3', paths: [OTHER] }])
    await clear(); refused(/p3 uses this cache/)
    spy.mockReturnValue([{ id: 'j-own', pod_id: 'p1', paths: [GRAPH] }])
    await clear(); expect(removed()).toHaveLength(9)
  })
  it('a chunked job under way, also one whose graph was handed in as JSON', async () => {
    const spy = vi.spyOn(chunking, 'activeRuns').mockReturnValue([{ id: 'c1', pod_id: 'p4', path: 'graph' }])
    await clear(); refused(/cannot be checked/)
    spy.mockReturnValue([{ id: 'c2', pod_id: 'p5', path: GRAPH }])
    await clear(); refused(/chunked job on pod p5/)
  })
  it('a split run under way of the same element', async () => {
    vi.spyOn(runsplit, 'status').mockReturnValue([{ id: 's1', path: GRAPH, state: 'running', started_at: '', ranges: [], log: [] }])
    await clear(); refused(/split run s1/)
  })
  it('another chunk of the same shot recorded as running (this or another process), until its record is over', async () => {
    const w = await chunkrecord.begin({ job_id: 'j-else', index: 0, pod_id: 'p6', pod_name: 'pod six', base_url: 'http://x', path: GRAPH, job_paths: [GRAPH] })
    await clear(); refused(/chunked run on pod pod six/)
    await w.finish()
    await clear(); expect(removed()).toHaveLength(9)
  })
  it('a chunked run record that cannot be read', async () => {
    mkdirSync(chunkrecord.dir(), { recursive: true }); writeFileSync(join(chunkrecord.dir(), 'x__0.json'), '{')
    await clear(); refused(/record cannot be read/)
  })
})

describe('failures while removing', () => {
  it('what could not be removed is counted and written down; the run is not failed', async () => {
    failRm = (k) => k.endsWith('/med/2.exr')
    await expect(clear()).resolves.toBeUndefined()
    const [e] = history('cleared depth working passes')
    expect(e.detail).toMatch(/8 file\(s\).*8000 bytes.*1 could not be removed/)
    expect(readFileSync(join(dir, readdirSync(dir).find((f) => f.startsWith('deleted-depth-caches'))!), 'utf8')).toContain(`${VOL}\t${CACHE}/med/2.exr\tNOT REMOVED`)
  })
  it('a volume that refuses everything is not asked for ever', async () => {
    for (let n = 4; n <= 40; n++) put(`${CACHE}/raw/${n}.exr`)
    failRm = () => true
    await clear()
    expect(removed().length).toBe(8)
    expect(history('cleared depth working passes')).toEqual([])
    expect(history('could not remove depth working passes')[0].detail).toMatch(/^0 file\(s\).*46 could not be removed/)
  })
  it('says a large removal in GB with the exact bytes', async () => {
    for (const n of [1, 2, 3]) put(`${CACHE}/raw/${n}.exr`, 1_000_000_000)
    await clear()
    expect(history('cleared depth working passes')[0].detail).toMatch(/^9 file\(s\), 3\.00 GB \(3000006000 bytes\) removed/)
  })
  it('a History that cannot be written does not make it throw', async () => {
    mkdirSync(join(dir, 'history-dir')); process.env.HISTORY_FILE = join(dir, 'history-dir')
    await expect(clear()).resolves.toBeUndefined()
    chmodSync(join(dir, 'history-dir'), 0o700)
  })
})

describe('where it is called: a queued shot', () => {
  const ROUND = 'brynley-comfy-2026-10-22'
  function world(extra: Partial<queue.Deps> = {}) {
    const w = { state: 'running', results: [{ path: GRAPH, state: 'running' }] as { path: string; state: string; error?: string }[], asked: [] as depthcleanup.Ran[] }
    queue.configure({
      shotsOf: async () => ['nf-41'], planPull: async () => ({ price_per_hour: 4, ceiling_minutes: 60, bytes: 1 }), volumePods: async () => [],
      podReady: async () => ({ ready: true, price: 4 }), resumePod: async () => undefined, ensureVolume: async () => undefined, cardPrice: async () => 1,
      createPod: async (name) => ({ id: 'new1', name }), assignShot: () => undefined, stopPod: async () => undefined, autoSync: () => true,
      pull: async () => ({ id: 'pj1' }), pullJob: (() => ({ id: 'pj1', state: 'done', pod_id: 'pp', pod_name: 'pull', files: 1, place: { linked: 1, graphs: [{ shot: 'nf-41', name: 'g', path: `/workspace/comfy-shared/workflows/${GRAPH}` }] } })) as never, cancelPull: () => undefined,
      run: async () => ({ id: 'rj1' }),
      runJob: (() => ({ id: 'rj1', state: w.state, ok: w.results.filter((r) => r.state === 'done').length, failed: w.results.filter((r) => r.state === 'failed').length, results: w.results })) as never,
      cancelRun: () => undefined, preflight: async () => [], pushTargets: () => [], outputRoots: async () => [], runOutputs: async () => ({ files: [], problems: [] }), sendOutputs: async () => ({ missing: [], warnings: [] }),
      generated: async () => undefined, clearDepth: async (r) => { w.asked.push(r) },
      ...extra,
    })
    return w
  }
  const ticks = async (n = 5) => { for (let i = 0; i < n; i++) { await queue.tick(); await new Promise((r) => setTimeout(r, 1)) } await queue.settlePushes() }
  const start = async () => { await queue.importRound(ROUND, { approved_by: 'Lucas', shots: ['nf-41'], push_to: 'none' }); await ticks() }
  const end = async (w: ReturnType<typeof world>, state: string, results: { path: string; state: string; error?: string }[]) => { w.state = state; w.results = results; await ticks() }
  const run = () => queue.list().tasks.find((t) => t.kind === 'run')!

  it('is asked once, after the run succeeded, with the shot, its graphs and its volume', async () => {
    const w = world(); await start()
    expect(w.asked).toEqual([])
    await end(w, 'done', [{ path: GRAPH, state: 'done' }, { path: 'r1/nf-41/handoff.json', state: 'failed', error: 'handoff.json is not a graph' }])
    await ticks()
    expect(w.asked).toEqual([{ volume_id: VOL, shot: 'nf-41', graphs: [GRAPH], what: `${ROUND} nf-41`, task_id: run().id, job_id: 'rj1', pod_id: 'new1' }])
  })
  it.each([
    ['failed', 'failed', [{ path: GRAPH, state: 'failed', error: 'boom' }]],
    ['was partly failed', 'done', [{ path: GRAPH, state: 'done' }, { path: 'b.json', state: 'failed', error: 'boom' }]],
    ['left a graph out', 'done', [{ path: GRAPH, state: 'done' }, { path: 'b.json', state: 'skipped' }]],
    ['was cancelled', 'cancelled', [{ path: GRAPH, state: 'done' }]],
  ] as [string, string, { path: string; state: string; error?: string }[]][])('is not asked when the run %s', async (_n, state, results) => {
    const w = world(); await start(); await end(w, state, results)
    expect(w.asked).toEqual([])
  })
  it('a removal that blows up leaves the run done', async () => {
    const w = world({ clearDepth: async () => { throw new Error('nope') } }); await start()
    await end(w, 'done', [{ path: GRAPH, state: 'done' }])
    expect(run().state).toBe('done'); expect(run().error).toBeUndefined()
  })
  it('end to end with the real removal: the finished shot\'s passes go, and the run is done', async () => {
    podpull.setAwsOverride(aws)
    const w = world({ clearDepth: (r) => depthcleanup.afterSuccess(r) }); await start()
    await end(w, 'done', [{ path: GRAPH, state: 'done' }])
    expect(run().state).toBe('done')
    expect(removed().sort()).toEqual(WORKING)
  })
})

describe('where it is called: a run started by hand', () => {
  const job = (over: Partial<runflows.RunJob> = {}): runflows.RunJob => ({ id: 'run-1', pod_id: 'pod1', pod_name: 'Dev', state: 'done', started_at: new Date().toISOString(), results: [{ path: GRAPH, state: 'done' }], ok: 1, failed: 0, log: [], ...over })
  beforeEach(() => { podpull.setAwsOverride(aws); podvolume.remember('pod1', VOL) })
  it('removes after every graph finished', async () => { await runflows.afterRun(job()); expect(removed().sort()).toEqual(WORKING) })
  it.each([
    ['failed', { state: 'failed' as const, results: [{ path: GRAPH, state: 'failed' as const }] }],
    ['partly failed', { results: [{ path: GRAPH, state: 'done' as const }, { path: 'b.json', state: 'failed' as const }], failed: 1 }],
    ['cancelled', { state: 'cancelled' as const }],
  ])('does nothing for a run that %s', async (_n, over) => { await runflows.afterRun(job(over)); expect(removed()).toEqual([]) })
  it('keeps them after a frame range', async () => { await runflows.afterRun(job(), true); refused(/frame range/) })
  it('does nothing in no-spend mode', async () => { config({ dry_run: true }); await runflows.afterRun(job()); expect(calls).toEqual([]) })
})
