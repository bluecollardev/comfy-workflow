import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { scratch } from './helpers.js'
import * as runwatch from '../src/runwatch.js'

describe('runwatch: the pods\' logs are kept while it is on (ADR-080)', () => {
  let t = Date.parse('2026-12-04T13:00:00Z'), saved: string[] = []
  beforeEach(() => {
    process.env.RUN_WATCH_FILE = scratch('runwatch') + '/run-watch.json'; process.env.HISTORY_FILE = scratch('runwatch-h') + '/history.jsonl'; saved = []; t = Date.parse('2026-12-04T13:00:00Z')
    runwatch.setDeps({ now: () => new Date(t), listPods: async () => [{ id: 'aaa1', name: 'nf-1', status: 'running' }, { id: 'bbb2', name: 'nf-2', status: 'stopped' }], runs: async () => [], problems: async () => [], saveLog: async (id: string) => { saved.push(id) } })
  })
  afterEach(() => { runwatch.stop(); runwatch.setDeps(null); delete process.env.RUN_WATCH_FILE; delete process.env.HISTORY_FILE })
  it('saves each running pod\'s log on the schedule (default 3 minutes), not a stopped pod\'s, and not when set to 0', async () => {
    expect(runwatch.status().enabled).toBe(true)   // on by default: a first run has no file
    runwatch.start({}); expect(runwatch.status().log_every_s).toBe(180)
    await runwatch.tick(); expect(saved).toEqual(['aaa1'])
    t += 60_000; await runwatch.tick(); expect(saved).toEqual(['aaa1'])      // too soon
    t += 130_000; await runwatch.tick(); expect(saved).toEqual(['aaa1', 'aaa1'])   // 3 minutes on
    runwatch.start({ log_every_s: 0 }); t += 600_000; await runwatch.tick(); expect(saved.length).toBe(2)   // 0 = never
    expect(() => runwatch.start({ log_every_s: 10 })).toThrow(/no more often than every 30/)
  })
})

describe('runwatch.observe: the standalone script\'s session (scripts/run-watch.mjs) only looks', () => {
  const H = () => process.env.HISTORY_FILE as string
  let t = Date.parse('2026-12-04T13:00:00Z'), saved: string[] = [], runs: unknown[] = []
  beforeEach(() => {
    process.env.RUN_WATCH_FILE = scratch('runwatch-o') + '/run-watch.json'; process.env.HISTORY_FILE = scratch('runwatch-oh') + '/history.jsonl'; saved = []; t = Date.parse('2026-12-04T13:00:00Z')
    runs = [
      { prompt_id: 'r1', status: 'success', workflow: 'rounds/x/a.json', started_at: '2026-12-04T13:10:00Z', duration_s: 120, outputs: [{ filename: 'a_0001.png', subfolder: '' }] },
      { prompt_id: 'r2', status: 'error', workflow: 'rounds/x/b.json', started_at: '2026-12-04T13:20:00Z', duration_s: 0, outputs: [], error_detail: { message: 'No files match *.dpx', node_type: 'BH_ReadSequence', node_id: '11', exception_type: 'ValueError' } },
    ]
    runwatch.setDeps({ now: () => new Date(t), listPods: async () => [{ id: 'aaa1', name: 'queue-nf-1', status: 'running', web_ui_url: 'http://x' }, { id: 'bbb2', name: 'other', status: 'running', web_ui_url: 'http://y' }], runs: async (id: string) => (id === 'aaa1' ? runs : []) as never, problems: async () => ['error: [ERROR] Output will be ignored'], saveLog: async (id: string) => { saved.push(id) } })
  })
  afterEach(() => { runwatch.setDeps(null); delete process.env.RUN_WATCH_FILE; delete process.env.HISTORY_FILE })
  it('reports what succeeded and failed, with its own match, and emits the events for events.jsonl', async () => {
    const ev: string[] = []
    runwatch.observe({ match: 'queue-nf', onEvent: (type, d) => ev.push(`${type}:${d.pod_id}${d.prompt_id ? `:${d.prompt_id}` : ''}`) })
    expect(await runwatch.tick()).toBe(0)   // nothing was recorded
    expect(ev).toEqual(['pod_new:aaa1', 'run_new:aaa1:r1', 'run_new:aaa1:r2'])   // the "other" pod is not matched
    const r = runwatch.report()
    expect(r).toMatch(/\*\*1 succeeded\*\*, \*\*1 failed\*\*/); expect(r).toMatch(/pods matching "queue-nf"/)
    expect(r).toMatch(/✅ success/); expect(r).toMatch(/❌ FAILED/); expect(r).toMatch(/No files match \*\.dpx/); expect(r).toMatch(/Node: BH_ReadSequence #11/)
    expect(r).toMatch(/## Pods/); expect(r).toMatch(/\| rounds\/x\/b\.json \| 0 \| 1 \| 0 \|/)   // the pods table and the workflow table
    t += 60_000; runs = [{ ...(runs[0] as object), status: 'success' }, { ...(runs[1] as object), status: 'success' }]; await runwatch.tick()
    expect(ev).toContain('run_status:aaa1:r2')   // a status change is an event
  })
  it('writes nothing to the History, the saved logs or run-watch.json, so the app\'s watch and the script never record a run twice', async () => {
    runwatch.observe({})
    await runwatch.tick(); t += 600_000; await runwatch.tick()
    expect(saved).toEqual([])   // no log saved by the script
    const { existsSync, readFileSync } = await import('node:fs')
    expect(existsSync(H()) ? readFileSync(H(), 'utf8').trim() : '').toBe('')   // no History line
    expect(existsSync(process.env.RUN_WATCH_FILE as string)).toBe(false)   // run-watch.json untouched: the app's `seen` list is not shared
    expect(runwatch.status().enabled).toBe(false)   // an observing session is not "the watch is on"
    runwatch.unobserve(); expect(runwatch.status().runs).toEqual([])
  })
  it('while RunPod is limiting requests it does not ask, and says so once', async () => {
    let asked = 0
    runwatch.setDeps({ now: () => new Date('2026-12-04T13:00:00Z'), limited: () => true, listPods: async () => { asked++; return [] }, runs: async () => [], problems: async () => [], saveLog: async () => undefined })
    runwatch.start({}); await runwatch.tick(); await runwatch.tick(); await runwatch.tick()
    expect(asked).toBe(0)
    expect(runwatch.status().notes.filter((n: string) => /limiting requests/.test(n)).length).toBe(1)
  })
})
