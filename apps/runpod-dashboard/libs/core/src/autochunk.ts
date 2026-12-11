/**
 * The default path of a graph run (ADR-056, "make sure it's automatic"): probe, plan, chunk or run whole, guard, merge-check.
 * runflows.runOne calls `runGraph` for every graph of every entry point (run_pod_workflows, the queue's run tasks, Import Round); nobody asks for it.
 *
 *  1. A graph the app has not seen is PROBED: its first ~10 frames run as a real chunk (their files are real, nothing is wasted) with the container RAM sampled.
 *  2. RAM per frame is kept per graph in graph-memory.json (next to graph-durations.json): a repeat run needs no probe.
 *  3. PLAN: whole when the estimated peak stays under 60% of the container RAM, else chunks of the size that does (never more than 50 frames).
 *  4. GUARD: at 85% the run is interrupted and the chunk resubmitted as two halves (graphchunks.runChunks); at the smallest chunk it fails with the RAM-guard error and the queue escalates by GPU count (cards.escalateRam).
 *  5. MERGE CHECK: the chunks that finished make the graph's whole frame range, no gap, no repeat, or the graph fails.
 * It refuses to guess: a graph whose frame window it cannot find runs whole with the RAM guard only, and says so.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { CoreError } from './errors.js'
import { isOcio, type OcioKind } from './ocionodes.js'
import { configDir } from './paths.js'
import * as gc from './graphchunks.js'

export const PROBE_FRAMES = 10
/** Below this many frames a graph is small enough to run whole (guarded) without a probe. */
export const NO_PROBE_UNDER = 2 * PROBE_FRAMES
const GIB = 2 ** 30

export interface MemRecord { per_frame_gib: number; ram_gib: number; chunk: number; frames: number; measured_at: string }
const memFile = () => join(configDir(), 'graph-memory.json')
let memory: Map<string, MemRecord> | null = null
async function loadMemory(): Promise<Map<string, MemRecord>> {
  if (memory) return memory
  memory = new Map()
  try { for (const [k, v] of Object.entries(JSON.parse(await readFile(memFile(), 'utf8')) as Record<string, MemRecord>)) if (v && v.per_frame_gib > 0) memory.set(k, v) } catch { /* none yet */ }
  return memory
}
export const memoryOf = async (path: string): Promise<MemRecord | null> => (await loadMemory()).get(path) ?? null
export async function remember(path: string, rec: MemRecord): Promise<void> {
  try { const m = await loadMemory(); m.set(path, rec); const f = memFile(), t = `${f}.${process.pid}.tmp`; await mkdir(dirname(f), { recursive: true }); await writeFile(t, JSON.stringify(Object.fromEntries(m), null, 1)); await rename(t, f) } catch { /* a missing record only means a probe next time */ }
}
export const resetMemory = (): void => { memory = null }

export interface RamNow { used: number; limit: number; pct: number }
/** One more ComfyUI instance on the same pod (one per GPU, ports 8188, 8189, ...). The main instance is the RunCtx's own submit/outcome/interrupt/free. */
export interface Lane { submit: (api: Record<string, unknown>) => Promise<string>; outcome: (promptId: string) => Promise<'done' | { error: string } | null>; interrupt: () => Promise<void>; free: () => Promise<void> }
/** RAM an extra ComfyUI instance holds before it has run a frame (the model weights staged through RAM, ADR-056: SeedVR2 about 15.7 GB). */
export const LANE_BASE_GIB = 16
/**
 * How many instances may run a window at the same time: as many as the container's RAM allows at the planned window size, never more than the instances there are or the windows to run.
 * The windows themselves are planned for the whole container exactly as before, so their size, and with it every seam, does not depend on the number of GPUs: this only decides how many of them run at once.
 */
export function lanesFor(o: { available: number; ramBytes: number; perFrameBytes: number; size: number; pad: number; targetPct: number; windows: number }): number {
  if (!(o.ramBytes > 0) || !(o.perFrameBytes > 0)) return 1
  const per = o.perFrameBytes * (o.size + 2 * o.pad) + LANE_BASE_GIB * GIB
  return Math.max(1, Math.min(o.available, o.windows, Math.floor(o.ramBytes * o.targetPct / 100 / per)))
}
export interface RunCtx {
  path: string
  /** run only these frames of the graph's window (source frame numbers, inclusive; ADR-056, "Ranges and splitting one element across pods"): numbering stays absolute, the pad reads past the range edges */ range?: gc.FrameRange
  ui: unknown
  api: Record<string, unknown>
  submit: (api: Record<string, unknown>) => Promise<string>
  /** one look at a prompt: null while running; 'done'; or the error. Accumulating the outputs is the caller's. */
  outcome: (promptId: string) => Promise<'done' | { error: string } | null>
  ram: () => Promise<RamNow | null>
  interrupt: () => Promise<void>; free: () => Promise<void>; sleep: (ms: number) => Promise<void>
  /** a line for the task's events and the History */ say: (text: string) => void
  guardPct?: number; targetPct?: number; pad?: number; maxChunk?: number; pollMs?: number
  /** called after every change of the plan or of a chunk, with a copy the caller may keep (the re-attach record) */ checkpoint?: (cp: Checkpoint) => void | Promise<void>
  /** the other ComfyUI instances of this pod (absent or empty: one instance). Windows run on them at the same time when the RAM allows (lanesFor). */ lanes?: Lane[]
  /** an adopted run (another process started it and is gone): continue this plan instead of probing and planning */ resume?: Checkpoint
  /** a prompt submitted before the restart is about to be waited for: register it for `outcome` */ adopt?: (promptId: string) => void
}

/** One chunk of a persisted run. `running` has the prompt id the pod was given; `split` has the halves that replaced it. */
export interface CpState { state: 'running' | 'done' | 'split' | 'failed'; prompt_id?: string; halves?: gc.GraphChunk[]; error?: string }
/**
 * What a chunked run needs to be continued by another process after a restart (ADR-056, "Re-attach after a restart"): the plan and what each chunk has done. Small, no secrets;
 * the API graph is not kept (it is converted again from the graph on the pod) and neither are the files (the next outcome call finds them in ComfyUI's history).
 * `phase` is `probe` while the first ten frames run (the RAM per frame is not known yet), `main` after.
 */
export interface Checkpoint {
  version: 1; phase: 'probe' | 'main'
  win: { first: number; last: number; startNumber: number; sourceStart: number }
  /** the frames this run owns when it was limited to a range of the window (absent: the whole window) */ range?: gc.FrameRange
  pad: number; guardPct: number; targetPct: number; maxChunk: number; size: number
  plan: gc.GraphChunk[]; states: Record<string, CpState>
}
export const resumeStateOf = (cp: Checkpoint): gc.ResumeState => {
  const rs: gc.ResumeState = { done: new Set(), running: new Map(), split: new Map() }
  for (const [k, v] of Object.entries(cp.states)) { if (v.state === 'done') rs.done.add(k); else if (v.state === 'running' && v.prompt_id) rs.running.set(k, v.prompt_id); else if (v.state === 'split' && v.halves?.length) rs.split.set(k, v.halves) }
  return rs
}
export interface RunSummary { mode: 'whole' | 'chunked' | 'guard-only'; chunks: number; attempts: number; text: string }

const apiNodes = (api: Record<string, unknown>, type: OcioKind) => Object.values(api).filter((n): n is { class_type: string; inputs: Record<string, unknown> } => !!n && typeof n === 'object' && isOcio((n as { class_type?: string }).class_type, type))

/** A graph with no window it can narrow: submit it whole and watch the RAM; at the guard interrupt (nothing smaller to try) and fail with the RAM-guard error. */
async function wholeGuarded(c: RunCtx, why: string): Promise<RunSummary> {
  const guard = c.guardPct ?? gc.GUARD_PCT
  c.say(`chunking: not applied (${why}); running the graph whole with the RAM guard only (interrupt at ${guard}%)`)
  const id = await c.submit(c.api)
  for (;;) {
    const out = await c.outcome(id)
    if (out === 'done') return { mode: 'guard-only', chunks: 1, attempts: 1, text: `whole, guard only: ${why}` }
    if (out) throw new CoreError(500, out.error)
    const r = await c.ram()
    if (r && r.pct >= guard) { await c.interrupt(); await c.free(); throw new CoreError(507, `RAM guard: the container is at ${r.pct}% (${(r.used / GIB).toFixed(1)} of ${(r.limit / GIB).toFixed(1)} GiB), over the ${guard}% limit, and this graph has no frame window to split (${why}). Stopped before the kernel kills ComfyUI: it needs a pod with more RAM.`) }
    await c.sleep(c.pollMs ?? 10_000)
  }
}

/** What a windowed run needs from the graph: the read window (pad clamp), the frames it owns, the API for a chunk. One Read and one Write (describeGraph) or a group of Reads and Writes (apiGroups). */
interface Plan { win: gc.GraphWindow; own: gc.FrameRange; sourceStart: number; narrow: (ch: gc.GraphChunk) => Record<string, unknown>; key: string; note?: string }

export async function runGraph(c: RunCtx): Promise<RunSummary> {
  let plan: Plan
  try {
    const win = gc.describeGraph(c.ui)
    if (apiNodes(c.api, 'OCIORead').length !== 1 || apiNodes(c.api, 'OCIOWrite').length !== 1) throw new CoreError(422, 'the converted graph does not have one OCIORead and one OCIOWrite')
    const sourceStart = Number(apiNodes(c.api, 'OCIOWrite')[0].inputs.source_start) || win.sourceStart
    plan = { win, own: { first: win.first, last: win.last }, sourceStart, narrow: (ch) => gc.narrowApi(c.api, ch, sourceStart), key: c.path }
  } catch (e) {
    // several Reads or Writes: windowed in lockstep, one group of Reads and the Writes they feed at a time
    let groups: gc.ApiGroup[] | null = null
    if (/exactly one OCIORead|does not have one OCIORead/.test((e as Error).message)) { try { groups = gc.apiGroups(c.api) } catch (e2) { e = e2 } }
    if (!groups) {
      if (c.range || c.resume?.range) throw new CoreError(422, `a frame range needs a graph with one OCIORead window and one OCIOWrite sequence (or several of each that can be windowed together): ${(e as Error).message}`)   // a range cannot be honoured by a run that is not chunked: refuse, never run the whole graph instead
      return wholeGuarded(c, (e as Error).message)
    }
    if (groups.length > 1) {
      if (c.range || c.resume) throw new CoreError(422, `this graph has ${groups.length} separate Read-to-Write branches: a frame range or a re-attach is not supported for it`)
      c.say(`chunking: ${groups.length} separate Read-to-Write branches (${groups.map((g) => g.writes.length + ' Write' + (g.writes.length === 1 ? '' : 's')).join(', ')}): run one after the other, each in its own windows`)
      const parts: RunSummary[] = []
      for (const [i, g] of groups.entries()) { c.say(`chunking: branch ${i + 1} of ${groups.length}: Writes ${g.writes.map((w) => w.id).join(', ')}, frames ${g.own.first}-${g.own.last}`); parts.push(await windowed({ ...c, checkpoint: undefined, resume: undefined, api: gc.reduceApi(c.api, g) }, groupPlan(c, g, `${c.path}#branch${i + 1}`))) }
      return { mode: parts.some((p) => p.mode === 'chunked') ? 'chunked' : 'whole', chunks: parts.reduce((a, p) => a + p.chunks, 0), attempts: parts.reduce((a, p) => a + p.attempts, 0), text: parts.map((p, i) => `branch ${i + 1}: ${p.text}`).join('; ') }
    }
    c.say(`chunking: ${groups[0].reads.length} Read${groups[0].reads.length === 1 ? '' : 's'} and ${groups[0].writes.length} Writes windowed together, frame by frame, in lockstep`)
    plan = groupPlan(c, groups[0], c.path)
  }
  return windowed(c, plan)
}

function groupPlan(c: RunCtx, g: gc.ApiGroup, key: string): Plan {
  const win: gc.GraphWindow = { readId: g.reads[0], writeId: g.writes[0].id, source: '', first: g.read.first, last: g.read.last, count: g.read.last - g.read.first + 1, startNumber: 0, sourceStart: g.sourceStart, filename: '', folder: '' }
  let said = false
  const base = gc.reduceApi(c.api, g)
  const narrow = (ch: gc.GraphChunk) => {
    const n = gc.narrowGroup(base, g, ch)
    if (n.droppedVideo.length && !said) { said = true; c.say(`chunking: the video Write${n.droppedVideo.length === 1 ? '' : 's'} (${n.droppedVideo.join(', ')}) cannot be appended to by the next chunk, so ${n.droppedVideo.length === 1 ? 'it is' : 'they are'} left out of the chunks; the sequences are written whole`) }
    return n.api
  }
  return { win, own: g.own, sourceStart: g.sourceStart, narrow, key }
}

async function windowed(c: RunCtx, plan: Plan): Promise<RunSummary> {
  const guard = c.guardPct ?? gc.GUARD_PCT, target = c.targetPct ?? gc.TARGET_RAM_PCT, pad = c.pad ?? gc.DEFAULT_PAD, maxChunk = c.maxChunk ?? gc.DEFAULT_CHUNK_FRAMES
  const { win, own, sourceStart } = plan
  const range = c.resume?.range ?? c.range ? gc.checkRange(own, (c.resume?.range ?? c.range)!) : undefined
  const lo = range?.first ?? own.first, hi = range?.last ?? own.last, count = hi - lo + 1
  const numberOf = (f: number) => win.startNumber + (f - win.first)   // absolute: the file number of frame f is the same whichever run writes it
  const first = await c.ram()
  const ramBytes = first?.limit ?? 0
  let rec = await memoryOf(plan.key)
  const sample = { idle: first?.used ?? 0, peak: 0 }
  const track = async (): Promise<number | null> => { const r = await c.ram(); if (r) sample.peak = Math.max(sample.peak, r.used); return r ? r.pct : null }
  // what a process that adopts this run after a restart needs (ADR-056, "Re-attach after a restart"): the plan and each chunk's state, handed to c.checkpoint after every change
  const cp: Checkpoint = c.resume ? JSON.parse(JSON.stringify(c.resume)) : { version: 1, phase: 'probe', win: { first: win.first, last: win.last, startNumber: win.startNumber, sourceStart }, pad, guardPct: guard, targetPct: target, maxChunk, size: 0, plan: [], states: {}, ...(range ? { range } : {}) }
  const emit = async () => { if (c.checkpoint) { try { await c.checkpoint(JSON.parse(JSON.stringify(cp))) } catch { /* the record is best effort: it never stops a run */ } } }
  const onEvent = (e: gc.ChunkEvent) => {
    const k = gc.chunkKey(e.chunk)
    cp.states[k] = e.type === 'submit' ? { state: 'running', prompt_id: e.promptId } : e.type === 'done' ? { state: 'done', prompt_id: e.promptId } : e.type === 'split' ? { state: 'split', halves: e.halves } : { state: 'failed', prompt_id: e.promptId, error: e.error }
    void emit()
  }
  const depsOf = (l: { submit: RunCtx['submit']; outcome: RunCtx['outcome']; interrupt: RunCtx['interrupt']; free: RunCtx['free'] }): gc.RunDeps => ({
    build: async (ch) => plan.narrow(ch), submit: l.submit, outcome: l.outcome, ram: track,
    interrupt: l.interrupt, free: l.free, sleep: c.sleep, onEvent, adopt: c.adopt,
  })
  const run = (chunks: gc.GraphChunk[], resume?: gc.ResumeState, lanes = 1) => gc.runChunks([depsOf(c), ...(c.lanes ?? []).slice(0, Math.max(0, lanes - 1)).map(depsOf)], chunks, { guardPct: guard, pad, pollMs: c.pollMs ?? 10_000, win, resume })
  const done: gc.GraphChunk[] = []; let attempts = 0
  const step = async (chunks: gc.GraphChunk[], resume?: gc.ResumeState, lanes = 1) => { const out = await run(chunks, resume, lanes); attempts += out.attempts.length; for (const a of out.attempts) if (a.state === 'split') c.say(`chunking: ${a.error}`); if (!out.ok) throw new CoreError(/RAM guard/.test(out.error ?? '') ? 507 : 500, out.error ?? 'a chunk failed'); done.push(...out.final) }
  let from = lo, probePlan: gc.GraphChunk[] = [], resumedProbe = false
  const finish = async (): Promise<RunSummary> => {
    gc.checkCoverage(done, lo, hi)
    const text = `frames ${lo}-${hi}${range ? ` (range of ${win.first}-${win.last})` : ''} in ${done.length} chunk${done.length === 1 ? '' : 's'}, no gap, no repeat`
    c.say(`chunking: ${text}`)
    return { mode: done.length === 1 ? 'whole' : 'chunked', chunks: done.length, attempts, text }
  }

  // 0. an adopted run: another process started it and is gone. Its prompts are still on the pod: finished ones are counted, running ones are waited for, gone ones are submitted again (once).
  if (c.resume) {
    const rs = resumeStateOf(cp)
    c.say(`chunking: re-attached after a restart (${cp.phase} phase): ${rs.done.size} chunk${rs.done.size === 1 ? '' : 's'} done, ${rs.running.size} on the pod, ${cp.plan.length} in the plan`)
    for (const v of Object.values(cp.states)) if (v.state === 'done' && v.prompt_id) { c.adopt?.(v.prompt_id); try { await c.outcome(v.prompt_id) } catch { /* only so its files reach the History */ } }
    for (const [k, id] of [...rs.running]) {
      c.adopt?.(id)
      const out = await c.outcome(id)
      if (out === 'done') { rs.running.delete(k); rs.done.add(k); cp.states[k] = { state: 'done', prompt_id: id }; c.say(`chunking: chunk ${k}: prompt ${id} finished while nobody was watching`) }
      else if (out) { rs.running.delete(k); delete cp.states[k]; c.say(`chunking: chunk ${k}: prompt ${id} is gone or failed (${out.error.slice(0, 120)}): submitted again, once`) }
    }
    await emit()
    if (cp.phase === 'main') { await step(cp.plan, rs); return finish() }
    probePlan = cp.plan; await step(probePlan, rs)   // the probe chunk: its frames are real, so it is finished (or waited for) like any other
    from = probePlan[0].last + 1; resumedProbe = true; rec = null
    c.say('chunking: the probe was cut short by the restart, so its RAM figure is lost; the rest is planned in smaller chunks with the guard on')
  // 1. the probe: only a graph that is big enough to matter and has no record yet
  } else if (!rec && count > NO_PROBE_UNDER) {
    if (!ramBytes) { c.say('chunking: the container RAM cannot be read here, so the graph is not probed; running it in default chunks without a RAM guard') }
    else {
      const probe = gc.planGraphChunks({ first: lo, last: lo + PROBE_FRAMES - 1, startNumber: numberOf(lo) }, PROBE_FRAMES, pad).map((p) => ({ ...p, readFirst: Math.max(win.first, p.first - pad), readLast: Math.min(win.last, p.last + pad) }))
      c.say(`chunking: new graph, probing frames ${lo}-${lo + PROBE_FRAMES - 1} with the container RAM sampled (${(ramBytes / GIB).toFixed(1)} GiB limit)`)
      probePlan = probe; cp.phase = 'probe'; cp.plan = probe; await emit()
      sample.peak = 0; await step(probe)
      const readFrames = probe[0].readLast - probe[0].readFirst + 1
      const perFrame = Math.max(0.01, (sample.peak - sample.idle) / GIB / readFrames)
      rec = { per_frame_gib: Math.round(perFrame * 1000) / 1000, ram_gib: Math.round(ramBytes / GIB * 10) / 10, chunk: 0, frames: readFrames, measured_at: new Date().toISOString() }
      from = probe[0].last + 1
      c.say(`chunking: probe: ${perFrame.toFixed(2)} GiB per frame (peak ${((sample.peak - sample.idle) / GIB).toFixed(1)} GiB over ${readFrames} frames, idle ${(sample.idle / GIB).toFixed(1)} GiB)`)
    }
  } else if (rec) c.say(`chunking: remembered ${rec.per_frame_gib.toFixed(2)} GiB per frame for this graph (measured ${rec.measured_at.slice(0, 10)}): no probe`)

  // 2. the plan
  const rest = { first: from, last: hi, startNumber: numberOf(from) }
  let size = resumedProbe ? Math.min(maxChunk, 20) : maxChunk
  if (rec && ramBytes) {
    const perFrame = rec.per_frame_gib * GIB
    const whole = perFrame * (hi - from + 1)
    if (whole <= ramBytes * target / 100) { size = hi - from + 1; c.say(`chunking: ${hi - from + 1} frames need about ${(whole / GIB).toFixed(1)} GiB, under ${target}% of ${(ramBytes / GIB).toFixed(1)} GiB: running them whole`) }
    else { size = gc.chunkFor(ramBytes, perFrame, 0, pad, target, maxChunk); c.say(`chunking: ${hi - from + 1} frames need about ${(whole / GIB).toFixed(1)} GiB, over ${target}% of ${(ramBytes / GIB).toFixed(1)} GiB: chunks of ${size} frames`) }
    rec.chunk = size; await remember(plan.key, rec)
  }
  if (from <= hi) {
    // the remainder: the first window keeps reading the probe's last frames as context only when there is a probe before it
    const chunks = gc.planGraphChunks(rest, size, pad).map((ch) => ({ ...ch, readFirst: Math.max(win.first, ch.first - pad), readLast: Math.min(win.last, ch.last + pad) }))   // the pad is clamped by the graph's whole window, so a range edge reads its neighbour's frames as a single run would
    c.say(`chunking: ${chunks.length} chunk${chunks.length === 1 ? '' : 's'} for frames ${rest.first}-${rest.last}`)
    cp.phase = 'main'; cp.size = size; cp.plan = [...probePlan, ...chunks]; await emit()
    const n = rec && ramBytes ? lanesFor({ available: 1 + (c.lanes?.length ?? 0), ramBytes, perFrameBytes: rec.per_frame_gib * GIB, size, pad, targetPct: target, windows: chunks.length }) : 1
    if (c.lanes?.length) c.say(n > 1 ? `chunking: ${n} ComfyUI instances run windows at the same time (${1 + c.lanes.length} on the pod; the RAM allows ${n}); the windows are the same ${size}-frame windows a single instance would run` : `chunking: the pod has ${1 + c.lanes.length} ComfyUI instances but the RAM (or the number of windows) allows one at a time`)
    await step(chunks, undefined, n)
  }
  // a guard split means the estimate was too low: remember a bigger one so the next run starts smaller
  if (rec && ramBytes && attempts > Math.ceil(count / size) + (done.length ? 0 : 1) && done.length > 0) { rec.per_frame_gib = Math.round(rec.per_frame_gib * 1.5 * 1000) / 1000; await remember(plan.key, rec) }
  // 3. the merge check
  return finish()
}
