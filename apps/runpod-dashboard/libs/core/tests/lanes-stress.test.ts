import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as autochunk from '../src/autochunk.js'
import { scratch } from './helpers.js'

// The whole chunked path (probe or remembered RAM, plan, lanes, guard splits, failures, merge check) against a simulated pod, over many seeded random runs.
// What is written is simulated from the graph each window really receives (the Read's start_frame, the Write's first_frame / start_number), so the check is on the files:
// file number n must hold source frame n + 1, every number exactly once, whatever the frame count, the number of instances, the window size, the guard splits or the order of completion.
const GIB = 2 ** 30
const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
type N = { class_type: string; inputs: Record<string, number | string | unknown[]> }
const graph = (frames: number, writes: number) => {
  const g: Record<string, N> = { '2': { class_type: 'OCIORead', inputs: { frame_mode: 'video', start_frame: 1, end_frame: frames } }, '5': { class_type: 'SeedVR2', inputs: { image: ['2', 0] } } }
  for (let k = 0; k < writes; k++) g[String(39 + k)] = { class_type: 'OCIOWrite', inputs: { container: 'sequence', auto_range: false, first_frame: 1, last_frame: frames, start_number: k * 100000, source_start: 1, images: ['5', 0] } }
  return g
}

interface Sim { files: Map<string, number[]>; maxLive: number; prompts: number; said: string[] }
const simulate = async (o: { seed: number; frames: number; writes: number; lanes: number; maxChunk: number; perFrame: number; ramLimit: number; guardAbove?: number; failAt?: number }) => {
  const r = rng(o.seed), sim: Sim = { files: new Map(), maxLive: 0, prompts: 0, said: [] }
  let live = 0
  const inst = (k: number) => {
    const jobs = new Map<string, { left: number; writes: [string, number[]][]; frames: number }>(); let seq = 0
    return {
      submit: async (a: Record<string, unknown>) => {
        const api = a as Record<string, N>, read = Object.values(api).find((n) => n.class_type === 'OCIORead')!.inputs as Record<string, number>
        const writes: [string, number[]][] = []
        for (const [id, n] of Object.entries(api)) if (n.class_type === 'OCIOWrite') {
          const w = n.inputs as Record<string, number>, nums: number[] = []
          for (let f = w.first_frame; f <= w.last_frame; f++) { const src = read.start_frame + (f - w.source_start), num = w.start_number + (f - w.first_frame); nums.push(num * 1e6 + src) }   // file number and the source frame it holds, packed
          writes.push([id, nums])
        }
        const id = `i${k}-${++seq}`; sim.prompts++; live++; sim.maxLive = Math.max(sim.maxLive, live)
        jobs.set(id, { left: 1 + Math.floor(r() * 4), writes, frames: read.end_frame - read.start_frame + 1 }); return id
      },
      outcome: async (id: string) => {
        const j = jobs.get(id); if (!j) return { error: 'interrupted' }
        if (o.failAt !== undefined && sim.prompts >= o.failAt) { jobs.delete(id); live--; return { error: 'simulated node failure' } }
        if (j.left-- > 0) return null
        for (const [wid, nums] of j.writes) sim.files.set(wid, [...(sim.files.get(wid) ?? []), ...nums])
        jobs.delete(id); live--; return 'done' as const
      },
      interrupt: async () => { for (const id of [...jobs.keys()]) { jobs.delete(id); live-- } },   // an interrupted prompt writes nothing more
      free: async () => {},
      frames: () => [...jobs.values()].reduce((s, j) => Math.max(s, j.frames), 0),
    }
  }
  const all = Array.from({ length: o.lanes }, (_, k) => inst(k))
  const ctx: autochunk.RunCtx = {
    path: `g/stress-${o.seed}.json`, ui: { nodes: [] }, api: graph(o.frames, o.writes), say: (t) => sim.said.push(t), sleep: async () => { await Promise.resolve() }, pollMs: 1, maxChunk: o.maxChunk,
    ...all[0], lanes: all.slice(1),
    ram: async () => { const frames = Math.max(...all.map((i) => i.frames())), used = (2 + frames * o.perFrame) * GIB, limit = o.ramLimit * GIB; return { used, limit, pct: o.guardAbove && frames > o.guardAbove ? 90 : Math.round(used / limit * 1000) / 10 } },
  }
  await autochunk.remember(ctx.path, { per_frame_gib: o.perFrame, ram_gib: o.ramLimit, chunk: 0, frames: 10, measured_at: new Date().toISOString() })
  let err: Error | null = null, sum: autochunk.RunSummary | null = null
  try { sum = await autochunk.runGraph(ctx) } catch (e) { err = e as Error }
  return { sim, sum, err }
}

describe('the chunked path over many random runs (simulated pod)', () => {
  let dir: string
  beforeEach(() => { dir = scratch(); process.env.POD_MANAGER_CONFIG_DIR = dir; autochunk.resetMemory() })
  afterEach(() => { delete process.env.POD_MANAGER_CONFIG_DIR })

  it('300 runs: every file number once, holding the right source frame, for 1-4 instances, any window size, guard splits included', async () => {
    const r = rng(7); let multi = 0, splits = 0, ran = 0
    for (let k = 0; k < 300; k++) {
      const frames = r() < 0.15 ? 1 + Math.floor(r() * 60) : 150 + Math.floor(r() * 550), writes = 1 + Math.floor(r() * 3), lanes = 1 + Math.floor(r() * 4), maxChunk = [7, 12, 20, 33, 50][Math.floor(r() * 5)]
      const perFrame = [0.3, 0.5, 0.8][Math.floor(r() * 3)], ramLimit = [116, 175, 260, 400][Math.floor(r() * 4)], guardAbove = r() < 0.3 ? 4 + Math.floor(r() * 30) : undefined
      const { sim, sum, err } = await simulate({ seed: k, frames, writes, lanes, maxChunk, perFrame, ramLimit, guardAbove })
      if (err) { expect(guardAbove, `case ${k} failed without a guard being forced: ${err.message}`).toBeDefined(); expect(err.message, `case ${k} ${JSON.stringify({ frames, writes, lanes, maxChunk, perFrame, ramLimit, guardAbove })}`).toMatch(/RAM guard/); continue }   // only a guard that cannot split further may fail the run, and loudly
      ran++; if (sim.maxLive > 1) multi++; if (sim.said.some((t) => /RAM \d/.test(t))) splits++
      expect(sum!.text, `case ${k}`).toMatch(/no gap, no repeat/)
      for (let w = 0; w < writes; w++) {
        const got = (sim.files.get(String(39 + w)) ?? []).slice().sort((a, b) => a - b)
        const want = Array.from({ length: frames }, (_, n) => (w * 100000 + n) * 1e6 + (n + 1))   // number n holds source frame n + 1
        expect(got.length, `case ${k} write ${w}: ${got.length} files for ${frames} frames`).toBe(want.length)
        expect(got, `case ${k} write ${w}`).toEqual(want)
      }
    }
    expect(ran).toBeGreaterThan(200); expect(multi).toBeGreaterThan(20); expect(splits).toBeGreaterThan(5)   // the runs really did use several instances at once, and really did split
  })

  it('the same graph on 1 and on 4 instances writes the same files', async () => {
    for (const frames of [401, 566, 600]) {   // big enough that the RAM forces windows (a graph that fits whole runs whole)
      const base = { seed: 1, frames, writes: 2, maxChunk: 20, perFrame: 0.3, ramLimit: 175 }
      const one = await simulate({ ...base, lanes: 1 }); autochunk.resetMemory()
      const four = await simulate({ ...base, lanes: 4 })
      expect(four.sim.maxLive).toBeGreaterThan(1); expect(one.sim.maxLive).toBe(1)
      for (const w of ['39', '40']) expect(four.sim.files.get(w)!.slice().sort((a, b) => a - b)).toEqual(one.sim.files.get(w)!.slice().sort((a, b) => a - b))
      autochunk.resetMemory()
    }
  })

  it('a failing window fails the run with its own error; it is never reported as done with a hole in the frames', async () => {
    for (let k = 0; k < 40; k++) {
      const { sim, sum, err } = await simulate({ seed: 100 + k, frames: 600, writes: 1, lanes: 1 + (k % 4), maxChunk: 20, perFrame: 0.3, ramLimit: 175, failAt: 2 + (k % 9) })
      expect(sum, `case ${k}`).toBeNull(); expect(err?.message).toBe('simulated node failure')
      const nums = (sim.files.get('39') ?? []).map((n) => Math.floor(n / 1e6))
      expect(new Set(nums).size).toBe(nums.length)   // whatever was written before the failure was written once
    }
  })
})
