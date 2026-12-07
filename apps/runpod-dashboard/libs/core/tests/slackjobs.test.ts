import { describe, expect, it } from 'vitest'
import { noteOf, startOf } from '../src/slackjobs.js'
import { madeOf } from '../src/writers.js'
import type { HistoryEvent } from '../src/history.js'

const job = (o: Record<string, unknown>) => ({ ts: '2026-12-07T10:30:00Z', kind: 'job', job: 'run', state: 'done', what: 'shot/graph.json', pod_name: 'pod-1', ...o }) as HistoryEvent

describe('Slack job messages', () => {
  it('says what ended, where and how long it took', () => {
    const n = noteOf(job({ job: 'render', what: 'render review 4 sequences', started_at: '2026-12-07T09:52:00Z', files: 4, bytes: 6.65e9 }))!
    expect(n.group).toBe('render')
    expect(n.line).toBe(':white_check_mark: *Render done* · render review 4 sequences · pod pod-1 · 38 min · 4 files, 6.7 GB')
  })
  it('tells a start and a pod, not a publish or an automatic sync starting', () => {
    expect(startOf({ kind: 'run', what: 'shot/graph.json', pod_name: 'pod-1' })!.line).toBe(':arrow_forward: *Run started* · shot/graph.json · pod pod-1')
    expect(startOf({ kind: 'publish', what: 'publish 3 files' })).toBeNull()
    expect(startOf({ kind: 'sync', what: 'sync', trigger: 'auto-sync:feed' })).toBeNull()
    expect(noteOf({ ts: '2026-12-07T10:00:00Z', kind: 'pod', action: 'started', pod_id: 'abc', name: 'queue-1', gpu: 'RTX 4090' } as HistoryEvent)!.line).toBe(':desktop_computer: *Pod started* · queue-1 · RTX 4090')
  })
  it('says what was made', () => {
    expect(noteOf(job({ job: 'render', made: 'enhance-141 v002: ProRes MOV + MP4' }))!.line).toContain('· enhance-141 v002: ProRes MOV + MP4')
    expect(madeOf([{ filename: 'a.0001.dpx' }, { filename: 'a.0002.dpx' }, { filename: 'a.json' }, { filename: 'p.mp4' }])).toBe('2 DPX, 1 MP4')
  })
  it('gives a failure its first error line, once for the same pod and error', () => {
    const a = noteOf(job({ state: 'failed', error: 'out of memory <node 3>\nTraceback' }))!, b = noteOf(job({ state: 'failed', what: 'graph failed: shot', error: 'out of memory <node 3>' }))!
    expect(a.line).toContain('out of memory &lt;node 3&gt;')
    expect(a.line).not.toContain('Traceback')
    expect(a.key).toBe(b.key)
  })
  it('takes preview jobs from their History entry', () => {
    const n = noteOf({ ts: '2026-12-07T10:00:00Z', kind: 'change', area: 'outputs', action: 'Frame previews', what: '12 written, 0 already there, 0 failed', detail: 'done; 2 sequences' } as HistoryEvent)!
    expect([n.group, n.outcome]).toEqual(['queue', 'done'])
  })
  it('leaves out noise: publishes, automatic syncs, chunks before the last', () => {
    expect(noteOf(job({ job: 'publish' }))).toBeNull()
    expect(noteOf(job({ job: 'sync', trigger: 'auto-sync:feed' }))).toBeNull()
    expect(noteOf(job({ what: 'shot chunk 2/5 (1-40)' }))).toBeNull()
    expect(noteOf(job({ what: 'shot chunk 5/5 (161-200)' }))).not.toBeNull()
    expect(noteOf(job({ what: 'shot chunk 2/5 (1-40)', state: 'failed', error: 'x' }))).not.toBeNull()
  })
})
