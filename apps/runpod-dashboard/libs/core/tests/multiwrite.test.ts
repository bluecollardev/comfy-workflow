import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import * as autochunk from '../src/autochunk.js'
import * as gc from '../src/graphchunks.js'
import { scratch } from './helpers.js'

// graphs with several Reads and Writes (archival-083 repair: 1 Read, L + R + a video proxy; cgi-042b: two branches of 1 Read and 3 Writes): windowed in lockstep
const seq = (id: string, o: Record<string, unknown> = {}) => [id, { class_type: 'OCIOWrite', inputs: { container: 'sequence', auto_range: false, first_frame: 1, last_frame: 241, start_number: 0, source_start: 1, filename: id, images: ['5', 0], ...o } }] as const
const read = (id: string, a = 1, b = 241) => [id, { class_type: 'OCIORead', inputs: { frame_mode: 'video', start_frame: a, end_frame: b } }] as const
const mid = (id: string, from: string) => [id, { class_type: 'SeedVR2', inputs: { image: [from, 0] } }] as const
const a083 = () => Object.fromEntries([read('2'), ['5', { class_type: 'SeedVR2', inputs: { image: ['2', 0] } }], seq('39'), seq('40'), seq('43', { container: 'video', start_number: 1, images: ['5', 0] })])
const c042b = () => Object.fromEntries([read('2', 1, 601), mid('5', '2'), seq('100', { last_frame: 160, images: ['5', 0] }), seq('101', { last_frame: 160, images: ['5', 0] }), seq('104', { container: 'video', last_frame: 160, start_number: 1, images: ['5', 0] }),
  read('106', 1, 601), mid('105', '106'), seq('143', { last_frame: 601, images: ['105', 0] }), seq('144', { last_frame: 601, images: ['105', 0] })])
const chunk = (first: number, last: number, pad = 8, win = { first: 1, last: 241 }): gc.GraphChunk => ({ n: 1, first, last, readFirst: Math.max(win.first, first - pad), readLast: Math.min(win.last, last + pad), startNumber: 0 })
let dir: string
beforeEach(() => { dir = scratch(); process.env.POD_MANAGER_CONFIG_DIR = dir; autochunk.resetMemory() })
afterEach(() => { delete process.env.POD_MANAGER_CONFIG_DIR })

describe('apiGroups', () => {
  it('one Read with three Writes is one group; its window is the Writes\' frames', () => {
    const g = gc.apiGroups(a083()); expect(g).toHaveLength(1)
    expect(g[0].reads).toEqual(['2']); expect(g[0].writes.map((w) => w.id).sort()).toEqual(['39', '40', '43']); expect(g[0].own).toEqual({ first: 1, last: 241 }); expect(g[0].read).toEqual({ first: 1, last: 241 })
  })
  it('two Reads that feed separate Writes are two groups, with their own windows (the A branch writes 160 of the 601 frames it reads)', () => {
    const g = gc.apiGroups(c042b()); expect(g).toHaveLength(2)
    const a = g.find((x) => x.reads[0] === '2')!, b = g.find((x) => x.reads[0] === '106')!
    expect(a.own).toEqual({ first: 1, last: 160 }); expect(a.read).toEqual({ first: 1, last: 601 }); expect(b.own).toEqual({ first: 1, last: 601 })
    expect(a.writes).toHaveLength(3); expect(b.writes).toHaveLength(2)
  })
  it('refuses what it cannot window: auto_range, a still-image container, a Write with no Read, Reads with different windows on one Write', () => {
    expect(() => gc.apiGroups(Object.fromEntries([read('2'), ['5', { class_type: 'X', inputs: { image: ['2', 0] } }], seq('39', { auto_range: true })]))).toThrow(/auto_range/)
    expect(() => gc.apiGroups(Object.fromEntries([read('2'), ['5', { class_type: 'X', inputs: { image: ['2', 0] } }], seq('39', { container: 'still image' })]))).toThrow(/container/)
    expect(() => gc.apiGroups(Object.fromEntries([read('2'), seq('39', { images: ['9', 0] })]))).toThrow(/no OCIORead upstream/)
    expect(() => gc.apiGroups(Object.fromEntries([read('2', 1, 100), read('3', 1, 120), ['5', { class_type: 'X', inputs: { a: ['2', 0], b: ['3', 0] } }], seq('39')]))).toThrow(/different windows/)
  })
})

describe('narrowGroup', () => {
  it('every Write of the group gets its own numbers for the same chunk: L, R and the proxy cover the same frames', () => {
    const [g] = gc.apiGroups(a083()), n = gc.narrowGroup(a083(), g, chunk(51, 100)).api as Record<string, { inputs: Record<string, number> }>
    expect(n['2'].inputs).toMatchObject({ start_frame: 43, end_frame: 108 })
    for (const id of ['39', '40']) expect(n[id].inputs).toMatchObject({ first_frame: 9, last_frame: 58, start_number: 50 })   // frames 51-100 are batch frames 9-58; file numbers 50-99 (numbering from 0)
    expect(n['43']).toBeUndefined()                                                                                             // the video proxy is left out of a partial chunk
  })
  it('the video Write stays when the chunk is all of it, and says nothing was dropped', () => {
    const [g] = gc.apiGroups(a083()), r = gc.narrowGroup(a083(), g, chunk(1, 241, 0))
    expect(r.droppedVideo).toEqual([]); expect((r.api as Record<string, unknown>)['43']).toBeDefined()
  })
  it('chunks tile each Write exactly once, with the same numbering as one run, for a Write that covers less than the Read reads', () => {
    const g = gc.apiGroups(c042b()).find((x) => x.reads[0] === '2')!, a = reduce(c042b(), g), seen: number[] = []
    for (const ch of gc.planGraphChunks({ first: 1, last: 160, startNumber: 0 }, 50, 8).map((x) => ({ ...x, readFirst: Math.max(1, x.first - 8), readLast: Math.min(601, x.last + 8) }))) {
      const n = gc.narrowGroup(a, g, ch).api as Record<string, { inputs: Record<string, number> }>
      const w = n['100'].inputs; for (let f = w.first_frame; f <= w.last_frame; f++) { const src = n['2'].inputs.start_frame + (f - 1); expect(w.start_number + (f - w.first_frame)).toBe(src - 1); seen.push(src) }
    }
    expect(seen).toEqual(Array.from({ length: 160 }, (_, i) => i + 1))
  })
  it('a Write with no frames in the chunk is left out; a chunk with no Write at all is refused', () => {
    const g = gc.apiGroups(c042b()).find((x) => x.reads[0] === '2')!
    expect(() => gc.narrowGroup(reduce(c042b(), g), g, chunk(300, 340, 8, { first: 1, last: 601 }))).toThrow(/no Write has frames/)
  })
  it('refuses to remove a Write another node reads from', () => {
    const api = a083() as Record<string, { inputs: Record<string, unknown> }>; api['9'] = { inputs: { image: ['43', 0] } } as never
    const [g] = gc.apiGroups(api); expect(() => gc.narrowGroup(api, g, chunk(1, 50))).toThrow(/another node uses it/)
  })
})
const reduce = (api: Record<string, unknown>, g: gc.ApiGroup) => gc.reduceApi(api, g)

describe('runGraph over a graph with several Writes', () => {
  const ctx = (api: Record<string, unknown>, o: { perFrame: number; limit: number }) => {
    const prompts: Record<string, Record<string, number>>[] = [], said: string[] = []; let running = 0, idx = 0
    const c: autochunk.RunCtx = {
      path: 'g/multi.json', ui: { nodes: [{ id: 2, type: 'OCIORead' }, { id: 39, type: 'OCIOWrite' }, { id: 40, type: 'OCIOWrite' }] }, api, say: (t) => said.push(t), sleep: async () => {}, pollMs: 1,
      submit: async (a) => { const p = a as Record<string, { inputs: Record<string, number> }>; prompts.push(Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v.inputs]))); const r = Object.values(p).find((n) => (n as { class_type?: string }).class_type === 'OCIORead')!.inputs; running = r.end_frame - r.start_frame + 1; return `p${++idx}` },
      outcome: async () => { const was = running; running = 0; return was ? null : 'done' },
      ram: async () => { const used = (2 + running * o.perFrame) * 2 ** 30, limit = o.limit * 2 ** 30; return { used, limit, pct: Math.round(used / limit * 1000) / 10 } },
      interrupt: async () => {}, free: async () => {},
    }
    return { c, prompts, said }
  }
  it('archival-083 repair: windows L and R together and covers the 241 frames with no gap and no repeat; the proxy is left out and said so', async () => {
    const w = ctx(a083(), { perFrame: 1, limit: 100 })
    const sum = await autochunk.runGraph(w.c)
    expect(sum.mode).toBe('chunked'); expect(w.said.join(' | ')).toMatch(/1 Read and 3 Writes windowed together/); expect(w.said.join(' | ')).toMatch(/video Write .*43/); expect(w.said.join(' | ')).toMatch(/no gap, no repeat/)
    const seen: number[] = []
    for (const p of w.prompts) {
      const rd = p['2'], l = p['39'], r = p['40']
      expect(l).toMatchObject({ first_frame: r.first_frame, last_frame: r.last_frame, start_number: r.start_number })   // L and R are always the same frames
      for (let f = l.first_frame; f <= l.last_frame; f++) { const src = rd.start_frame + (f - 1); expect(l.start_number + (f - l.first_frame)).toBe(src - 1); seen.push(src) }
    }
    expect(seen).toEqual(Array.from({ length: 241 }, (_, i) => i + 1))
    expect(Math.max(...w.prompts.map((p) => p['2'].end_frame - p['2'].start_frame + 1))).toBeLessThan(241)   // no prompt reads the whole clip
  })
  it('cgi-042b: the two branches run one after the other, each over its own frames, and only its own Writes', async () => {
    const w = ctx(c042b(), { perFrame: 1, limit: 100 })
    const sum = await autochunk.runGraph(w.c)
    expect(w.said.join(' | ')).toMatch(/2 separate Read-to-Write branches/); expect(sum.text).toMatch(/branch 1.*branch 2/)
    const a = w.prompts.filter((p) => p['100']), b = w.prompts.filter((p) => p['143'])
    expect(a.length + b.length).toBe(w.prompts.length); expect(a.every((p) => !p['143'] && !p['144'])).toBe(true); expect(b.every((p) => !p['100'] && !p['101'] && !p['104'])).toBe(true)
    expect(Math.max(...a.map((p) => p['100'].last_frame + p['2'].start_frame - 1))).toBeLessThanOrEqual(160 + 8)
    expect(w.prompts.indexOf(a.at(-1)!)).toBeLessThan(w.prompts.indexOf(b[0]))   // A finishes before B starts: their RAM is never added
  })
  it('a graph it cannot window (a Write in the still-image container) still runs whole with the RAM guard only', async () => {
    const api = Object.fromEntries([read('2', 1, 50), ['5', { class_type: 'X', inputs: { image: ['2', 0] } }], seq('39', { container: 'still image' })])
    const w = ctx(api, { perFrame: 0.1, limit: 100 }); const sum = await autochunk.runGraph(w.c)
    expect(sum.mode).toBe('guard-only'); expect(w.prompts).toHaveLength(1)
  })
})
