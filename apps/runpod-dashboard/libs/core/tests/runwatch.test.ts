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
