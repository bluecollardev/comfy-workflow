import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as autochunk from '../src/autochunk.js'
import * as gc from '../src/graphchunks.js'
import * as pods from '../src/pods.js'
import * as runflows from '../src/runflows.js'
import { scratch } from './helpers.js'

// One ComfyUI per GPU: fixed windows run on several instances at once, numbering and coverage checked, RAM decides how many run together.
const GIB = 2 ** 30
const win = { first: 1, last: 241 }
const mk = (n: number, first: number, last: number, pad = 8): gc.GraphChunk => ({ n, first, last, startNumber: first - 1, readFirst: Math.max(win.first, first - pad), readLast: Math.min(win.last, last + pad) })
const plan = () => gc.planGraphChunks({ first: 1, last: 241, startNumber: 0 }, 20, 8).map((c) => ({ ...c, readFirst: Math.max(1, c.first - 8), readLast: Math.min(241, c.last + 8) }))

/** A fake pod instance: every submitted window runs for `polls` looks, then is done; `live` is how many run at once across all instances. */
const world = (o: { polls?: number; ramPct?: () => number; failOn?: (c: gc.GraphChunk) => string | undefined } = {}) => {
  const live = { now: 0, max: 0 }; const ran: { lane: number; first: number; last: number }[] = []; const interrupted: number[] = []
  const lane = (k: number): gc.RunDeps => {
    const jobs = new Map<string, number>(); let seq = 0; let current: gc.GraphChunk | null = null
    return {
      build: async (c) => { current = c; return { first: c.first, last: c.last } as unknown as Record<string, unknown> },
      submit: async () => { const id = `l${k}-${++seq}`; jobs.set(id, o.polls ?? 3); live.now++; live.max = Math.max(live.max, live.now); ran.push({ lane: k, first: current!.first, last: current!.last }); return id },
      outcome: async (id) => { const left = jobs.get(id)!; if (o.failOn && current) { const e = o.failOn(current); if (e) { jobs.delete(id); live.now--; return { error: e } } } if (left > 0) { jobs.set(id, left - 1); return null } jobs.delete(id); live.now--; return 'done' },
      ram: async () => (o.ramPct ? o.ramPct() : 20), interrupt: async () => { interrupted.push(k) }, free: async () => {}, sleep: async () => { await Promise.resolve() },
    }
  }
  return { lane, live, ran, interrupted }
}

describe('runChunks over several instances', () => {
  it('runs the same fixed windows on two instances at once and covers every frame once', async () => {
    const w = world(), chunks = plan()
    const out = await gc.runChunks([w.lane(0), w.lane(1)], chunks, { win, pollMs: 1 })
    expect(out.ok).toBe(true)
    expect(w.live.max).toBe(2)   // two windows were on the pod at the same time
    expect(new Set(w.ran.map((r) => r.lane))).toEqual(new Set([0, 1]))
    expect(w.ran.map((r) => `${r.first}-${r.last}`).sort()).toEqual(chunks.map((c) => `${c.first}-${c.last}`).sort())   // exactly the planned windows: no window is cut for the second instance
    expect(() => gc.checkCoverage(out.final, 1, 241)).not.toThrow()
    expect(out.final.map((c) => c.startNumber).sort((a, b) => a - b)).toEqual(chunks.map((c) => c.startNumber))   // the file numbers are the planner's, whichever instance wrote them
  })
  it('one instance behaves as before: one window at a time, in order', async () => {
    const w = world(), chunks = plan()
    const out = await gc.runChunks(w.lane(0), chunks, { win, pollMs: 1 })
    expect(out.ok).toBe(true); expect(w.live.max).toBe(1)
    expect(w.ran.map((r) => r.first)).toEqual(chunks.map((c) => c.first)); expect(out.final.map((c) => c.first)).toEqual(chunks.map((c) => c.first))
  })
  it('the RAM guard halves a window and the halves go back on the shared queue: still no gap, no repeat', async () => {
    let hit = false
    const w = world({ ramPct: () => { if (!hit && w.live.now >= 1) { hit = true; return 90 } return 20 } })
    const out = await gc.runChunks([w.lane(0), w.lane(1)], plan(), { win, pollMs: 1 })
    expect(out.ok).toBe(true); expect(out.attempts.some((a) => a.state === 'split')).toBe(true)
    expect(() => gc.checkCoverage(out.final, 1, 241)).not.toThrow()
  })
  it('a failure stops the other instances and reports the first error, not the echo', async () => {
    const w = world({ polls: 5, failOn: (c) => (c.first === 21 ? 'node exploded' : undefined) })
    const out = await gc.runChunks([w.lane(0), w.lane(1)], plan(), { win, pollMs: 1 })
    expect(out.ok).toBe(false); expect(out.error).toBe('node exploded')
    expect(w.interrupted.length).toBeGreaterThan(0)   // the instance that did not fail was told to stop
  })
})

describe('lanesFor', () => {
  const base = { ramBytes: 175 * GIB, perFrameBytes: 0.3 * GIB, pad: 8, targetPct: 60, windows: 12 }
  it('two windows of 20 frames fit a 175 GiB pod; the model weights of each extra instance are counted', () => {
    expect(autochunk.lanesFor({ ...base, available: 2, size: 20 })).toBe(2)
    expect(autochunk.lanesFor({ ...base, available: 4, size: 20 })).toBe(3)   // 105 GiB / (0.3 x 36 frames + 16 GiB) = 3.9: three, not four
  })
  it('never more than the instances, the windows, or the RAM allows; at least one', () => {
    expect(autochunk.lanesFor({ ...base, available: 4, size: 20, windows: 2 })).toBe(2)
    expect(autochunk.lanesFor({ ...base, available: 4, size: 200 })).toBe(1)   // a window that already fills the RAM runs alone
    expect(autochunk.lanesFor({ ...base, available: 1, size: 20 })).toBe(1)
    expect(autochunk.lanesFor({ ...base, available: 3, size: 20, ramBytes: 0 })).toBe(1)
  })
})

describe('runGraph with several instances', () => {
  let dir: string
  beforeEach(() => { dir = scratch(); process.env.POD_MANAGER_CONFIG_DIR = dir; autochunk.resetMemory() })
  afterEach(() => { delete process.env.POD_MANAGER_CONFIG_DIR })
  const api = () => Object.fromEntries([
    ['2', { class_type: 'OCIORead', inputs: { frame_mode: 'video', start_frame: 1, end_frame: 241 } }],
    ['5', { class_type: 'SeedVR2', inputs: { image: ['2', 0] } }],
    ['39', { class_type: 'OCIOWrite', inputs: { container: 'sequence', auto_range: false, first_frame: 1, last_frame: 241, start_number: 0, source_start: 1, images: ['5', 0] } }],
  ])
  const run = async (lanes: number, maxChunk = 20) => {
    await autochunk.remember('g/p.json', { per_frame_gib: 0.3, ram_gib: 100, chunk: 0, frames: 10, measured_at: new Date().toISOString() })
    const said: string[] = [], seen: { lane: number; first: number; last: number; start: number }[] = []; const live = { now: 0, max: 0 }
    const inst = (k: number) => { const jobs = new Map<string, number>(); let seq = 0
      return {
        submit: async (a: Record<string, unknown>) => { const r = (a['2'] as { inputs: Record<string, number> }).inputs, wr = (a['39'] as { inputs: Record<string, number> }).inputs; seen.push({ lane: k, first: r.start_frame, last: r.end_frame, start: wr.start_number }); live.now++; live.max = Math.max(live.max, live.now); const id = `i${k}-${++seq}`; jobs.set(id, 2); return id },
        outcome: async (id: string) => { const n = jobs.get(id)!; if (n > 0) { jobs.set(id, n - 1); return null } live.now--; return 'done' as const },
        interrupt: async () => {}, free: async () => {},
      } }
    const main = inst(0)
    const c: autochunk.RunCtx = { path: 'g/p.json', ui: { nodes: [] }, api: api(), say: (t) => said.push(t), sleep: async () => { await Promise.resolve() }, pollMs: 1, maxChunk, ...main, lanes: Array.from({ length: lanes - 1 }, (_, k) => inst(k + 1)),
      ram: async () => ({ used: 30 * GIB, limit: 100 * GIB, pct: 30 }) }
    const sum = await autochunk.runGraph(c)
    return { sum, said, seen, live }
  }
  it('runs fixed windows on two instances at once; the windows and file numbers equal a single instance\'s', async () => {
    const one = await run(1)
    autochunk.resetMemory()
    const two = await run(2)
    expect(one.live.max).toBe(1); expect(two.live.max).toBe(2)
    const norm = (r: typeof one) => r.seen.map((s) => `${s.first}-${s.last}@${s.start}`).sort()
    expect(norm(two)).toEqual(norm(one))   // the same windows (read ranges) and the same start numbers, so the same seams
    expect(two.sum.text).toMatch(/no gap, no repeat/); expect(two.said.join('\n')).toMatch(/2 ComfyUI instances run windows at the same time/)
  })
  it('falls back to one at a time when the RAM allows only one', async () => {
    const r = await run(2, 50)   // 50-frame windows: 0.3 GiB x 66 + 16 GiB per instance does not fit twice under 60% of 100 GiB
    expect(r.live.max).toBe(1); expect(r.said.join('\n')).toMatch(/allows one at a time/)
  })
})

describe('instances on a pod', () => {
  it('a pod with several GPUs exposes one ComfyUI port per GPU, a single GPU keeps the old list', () => {
    expect(pods.portsFor('ghcr.io/x/comfy-app:1', 1)).toBe('8188/http,22/tcp')
    expect(pods.portsFor('ghcr.io/x/comfy-app:1', 2)).toBe('8188/http,8189/http,22/tcp')
    expect(pods.portsFor('ghcr.io/x/comfy-app:1', 8)).toBe('8188/http,8189/http,8190/http,8191/http,22/tcp')
    expect(pods.portsFor(pods.PREBUILT_IMAGE, 4)).toBe(pods.PREBUILT_PORTS)
    expect(pods.webPortOf(pods.portsFor('ghcr.io/x/comfy-app:1', 4))).toBe(8188)
  })
  it('discovery lists the instances that answer, stops at the first that does not, and leaves other URLs alone', async () => {
    const up = new Set(['https://abc-8189.proxy.runpod.net', 'https://abc-8190.proxy.runpod.net'])
    const f = (async (u: string) => { const base = u.replace('/system_stats', ''); return up.has(base) ? new Response('{}') : new Response('no', { status: 404 }) }) as unknown as typeof fetch
    expect(await runflows.lanesOf('https://abc-8188.proxy.runpod.net', {}, f)).toEqual(['https://abc-8189.proxy.runpod.net', 'https://abc-8190.proxy.runpod.net'])
    expect(await runflows.lanesOf('http://127.0.0.1:8188', {}, f)).toEqual([])
    expect(await runflows.lanesOf('https://abc-8188.proxy.runpod.net', { lanes: ['x'] }, f)).toEqual(['x'])
  })
})
