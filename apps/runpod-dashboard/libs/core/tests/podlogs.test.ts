import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import * as podlogs from '../src/podlogs.js'
import * as history from '../src/history.js'
import { scratch } from './helpers.js'

describe('podlogs: kept, never deleted', () => {
  beforeEach(() => { process.env.POD_LOGS_DIR = scratch('podlogs'); podlogs.setDeps({ now: () => new Date('2026-11-20T15:48:12Z'), name: (id) => (id === 'abc123' ? 'queue-brynley comfy/2026' : id), container: async () => [{ ts: '2026-11-20T15:48:00Z', source: 'container', line: 'ComfyUI listening' }, { ts: '2026-11-20T15:48:05Z', source: 'system', line: 'start container' }], comfy: async () => ['2026-11-20T15:48:01Z [info] got prompt', '[error] CUDA out of memory'] }) })
  afterEach(() => { podlogs.setDeps(null); delete process.env.POD_LOGS_DIR })
  it('save writes the container, system and ComfyUI logs with the pod, the time and the reason, under a safe name', async () => {
    const r = await podlogs.save('abc123', { reason: 'end of run task t-1 (archival-168): done' })
    expect(r).toMatchObject({ name: 'queue-brynley_comfy_2026_abc123_154812.log', lines: 4 }); expect(r.path).toContain('2026-11-20')
    const text = readFileSync(r.path, 'utf8')
    expect(text).toContain('pod abc123 (queue-brynley comfy/2026)'); expect(text).toContain('why end of run task t-1 (archival-168): done'); expect(text).toContain('container ComfyUI listening'); expect(text).toContain('[error] CUDA out of memory'); expect(text).toMatch(/RunPod container and system log \(2 lines\)/)
  })
  it('a second save in the same second never goes over the first', async () => {
    const a = await podlogs.save('abc123'), b = await podlogs.save('abc123')
    expect(b.path).not.toBe(a.path); expect(readFileSync(a.path, 'utf8')).toContain('why asked for')
    expect((await podlogs.list({ pod_id: 'abc123' })).logs).toHaveLength(2)
  })
  it('list covers every saved log, newest first by file time, and can be narrowed to a pod; read gives the text or its tail; a bad name is refused', async () => {
    await podlogs.save('abc123'); podlogs.setDeps({ now: () => new Date('2026-11-20T16:00:00Z') }); await podlogs.save('zzz9')
    const all = await podlogs.list(); expect(all.logs).toHaveLength(2); expect(all.logs.map((l) => l.name).sort()[1]).toMatch(/zzz9_zzz9_160000\.log$/)
    expect((await podlogs.list({ pod_id: 'abc123' })).logs).toHaveLength(1)
    const r = await podlogs.read(all.logs[0].name, { tail: 2 }); expect(r.text.split('\n').length).toBeLessThanOrEqual(2)
    await expect(podlogs.read('../../etc/passwd')).rejects.toMatchObject({ status: 400 }); await expect(podlogs.read('2026-11-20/nope.log')).rejects.toMatchObject({ status: 404 })
    await expect(podlogs.save('a;b')).rejects.toMatchObject({ status: 400 })
  })
  it('purge deletes only when a person confirmed: one pod\'s logs or all of them; an empty day folder goes with them', async () => {
    await podlogs.save('abc123'); await podlogs.save('abc123'); podlogs.setDeps({ now: () => new Date('2026-11-21T09:00:00Z') }); await podlogs.save('zzz9')
    await expect(podlogs.purge({ pod_id: 'abc123' })).rejects.toMatchObject({ status: 400 }); expect((await podlogs.list()).logs).toHaveLength(3)
    await expect(podlogs.purge({ pod_id: '../x', confirmed: true })).rejects.toMatchObject({ status: 400 })
    expect(await podlogs.purge({ pod_id: 'abc123', confirmed: true })).toMatchObject({ deleted: 2 }); const left = (await podlogs.list()).logs; expect(left).toHaveLength(1); expect(left[0].name).toContain('zzz9')
    expect(await podlogs.purge({ confirmed: true })).toMatchObject({ deleted: 1 }); expect((await podlogs.list()).logs).toHaveLength(0)
  })
})

describe('podlogs.merged: several pods in one list, live or from history (ADR-080)', () => {
  const live: Record<string, { ts: string; source: string; line: string }[]> = {
    aaa1: [{ ts: '2026-12-04T13:00:01Z', source: 'container', line: 'ComfyUI listening' }, { ts: '2026-12-04T13:00:05Z', source: 'container', line: 'CUDA out of memory' }],
    bbb2: [{ ts: '2026-12-04T13:00:03Z', source: 'container', line: 'warning: slow disk' }],
  }
  beforeEach(() => { process.env.POD_LOGS_DIR = scratch('podlogs-merged'); process.env.HISTORY_FILE = scratch('podlogs-merged-history') + '/history.jsonl'; podlogs.setDeps({ now: () => new Date('2026-12-04T13:10:00Z'), name: (id) => ({ aaa1: 'nf-1', bbb2: 'nf-2', ccc3: 'nf-3' } as Record<string, string>)[id] || id, container: async (id) => { if (!live[id]) throw new Error('not running'); return live[id] }, comfy: async (id) => (id === 'aaa1' ? ['2026-12-04T13:00:04Z [error] Failed to validate prompt'] : []) }) })
  afterEach(() => { podlogs.setDeps(null); delete process.env.POD_LOGS_DIR; delete process.env.HISTORY_FILE })
  it('the History lines of the pods (lifecycle, runs) come in the same list, failures as errors', async () => {
    history.record({ kind: 'pod', action: 'started', pod_id: 'aaa1', name: 'nf-1', gpu: 'RTX 4090' }, () => new Date('2026-12-04T13:00:00Z'))
    history.record({ kind: 'job', job: 'run', state: 'failed', what: 'rounds/x/a.json', pod_id: 'aaa1', pod_name: 'nf-1', error: 'No files match *.dpx' }, () => new Date('2026-12-04T13:00:10Z'))
    history.record({ kind: 'job', job: 'run', state: 'done', what: 'rounds/x/b.json', pod_id: 'zzz9', pod_name: 'other' }, () => new Date('2026-12-04T13:00:11Z'))
    const r = await podlogs.merged({ pod_ids: ['aaa1'] })
    const ev = r.entries.filter((e) => e.source === 'event')
    expect(ev.map((e) => e.what)).toEqual(['pod started', 'run'])   // the other pod's run is not here
    expect(ev[1]).toMatchObject({ level: 'error', state: 'failed' }); expect(ev[1].text).toContain('No files match *.dpx')
    expect((await podlogs.merged({ pod_ids: ['aaa1'], level: 'errors' })).entries.map((e) => e.what || e.text)).toContain('run')
    expect((await podlogs.merged({ pod_ids: ['aaa1'], events: false })).entries.some((e) => e.source === 'event')).toBe(false)
    history.record({ kind: 'change', area: 'volume', action: 'made', what: 'brynley-rounds' }, () => new Date('2026-12-04T13:00:12Z'))
    history.record({ kind: 'pod', action: 'created', pod_id: 'aaa1', name: 'nf-1', gpu: 'RTX 4090', cost_per_hr: 0.89 }, () => new Date('2026-12-04T13:00:13Z'))
    const withChanges = await podlogs.merged({ pod_ids: [], changes: true })   // no pod chosen: the app-wide lines (volumes, configuration, imports), no pod lines
    expect(withChanges.entries.map((e) => e.what)).toEqual(['volume']); expect(withChanges.entries[0].pod_name).toBe('(app)')
    expect((await podlogs.merged({ pod_ids: ['aaa1'] })).entries.some((e) => e.what === 'volume')).toBe(false)   // not unless asked
    expect((await podlogs.merged({ pod_ids: ['aaa1'] })).entries.map((e) => e.text).join('\n')).toContain('$0.89/h')   // the price listed at the start
    await expect(podlogs.merged({ pod_ids: [] })).rejects.toMatchObject({ status: 400 })
  })
  it('History mode shows everything: a running pod\'s live lines too, and a line a saved log repeats comes once', async () => {
    await podlogs.save('aaa1')   // the live lines are now also in a saved log
    const r = await podlogs.merged({ pod_ids: ['aaa1'], mode: 'history', events: false })
    const live = await podlogs.merged({ pod_ids: ['aaa1'], mode: 'live', events: false })
    expect(r.entries.length).toBe(live.entries.length)   // nothing doubled, nothing missing
    expect(r.entries.some((e) => e.text.includes('Failed to validate prompt'))).toBe(true)
    expect(r.pods[0].live).toBeGreaterThan(0); expect(r.pods[0].saved).toBe(0)
    // a pod that is not running still answers from its saved logs, with no error note for the failed live read
    const gone = await podlogs.merged({ pod_ids: ['ccc3'], mode: 'history', events: false })
    expect(gone.pods[0].note).toBe('no saved log for this pod')
  })
  it('live: the lines of the chosen pods, oldest first, each with its pod; level and text narrow it', async () => {
    const r = await podlogs.merged({ pod_ids: ['aaa1', 'bbb2'] })
    expect(r.entries.map((e) => `${e.pod_name}:${e.text}`)).toEqual(['nf-1:ComfyUI listening', 'nf-2:warning: slow disk', 'nf-1:Failed to validate prompt', 'nf-1:CUDA out of memory'])
    expect((await podlogs.merged({ pod_ids: ['aaa1', 'bbb2'], level: 'errors' })).entries.map((e) => e.text)).toEqual(['Failed to validate prompt', 'CUDA out of memory'])
    expect((await podlogs.merged({ pod_ids: ['aaa1', 'bbb2'], level: 'warnings' })).entries).toHaveLength(3)
    expect((await podlogs.merged({ pod_ids: ['aaa1', 'bbb2'], text: 'SLOW' })).entries).toHaveLength(1)   // the search ignores case
    expect((await podlogs.merged({ pod_ids: ['aaa1', 'bbb2'], lines: 2 }))).toMatchObject({ truncated: true, total: 4 })
  })
  it('a pod that is not running shows the log saved for it, with a note; history reads every saved file once, repeated lines shown once', async () => {
    await podlogs.save('aaa1')   // a snapshot of the live pod
    podlogs.setDeps({ now: () => new Date('2026-12-04T13:20:00Z') }); await podlogs.save('aaa1')   // a second snapshot, the same lines
    const stopped = await podlogs.merged({ pod_ids: ['ccc3'] }); expect(stopped.entries).toEqual([]); expect(stopped.pods[0].note).toMatch(/not running; no saved log either/)
    live.ccc3 = []; delete live.aaa1
    const fromSaved = await podlogs.merged({ pod_ids: ['aaa1'] }); expect(fromSaved.pods[0]).toMatchObject({ live: 0 }); expect(fromSaved.pods[0].note).toMatch(/showing the log saved/); expect(fromSaved.entries.some((e) => e.source === 'saved' && /out of memory/.test(e.text))).toBe(true)
    const hist = await podlogs.merged({ pod_ids: ['aaa1'], mode: 'history' })
    expect(hist.entries.filter((e) => /out of memory/.test(e.text))).toHaveLength(1); expect(hist.entries.every((e) => e.source === 'saved')).toBe(true)
    expect((await podlogs.merged({ pod_ids: ['aaa1'], mode: 'history', text: 'validate' })).entries).toHaveLength(1)
    expect((await podlogs.merged({ pod_ids: ['aaa1'], mode: 'history', since: '2030-01-01' })).entries).toEqual([])
    live.aaa1 = [{ ts: '2026-12-04T13:00:01Z', source: 'container', line: 'back' }]
  })
  it('refuses nothing chosen, a bad id, too many pods, a bad level or mode', async () => {
    await expect(podlogs.merged({ pod_ids: [] })).rejects.toMatchObject({ status: 400 })
    await expect(podlogs.merged({ pod_ids: ['a;b'] })).rejects.toMatchObject({ status: 400 })
    await expect(podlogs.merged({ pod_ids: Array.from({ length: 101 }, (_, i) => `p${i}`) })).rejects.toMatchObject({ status: 400 })
    await expect(podlogs.merged({ pod_ids: ['aaa1'], level: 'x' })).rejects.toMatchObject({ status: 400 })
    await expect(podlogs.merged({ pod_ids: ['aaa1'], mode: 'x' as never })).rejects.toMatchObject({ status: 400 })
  })
})
