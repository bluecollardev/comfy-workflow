import { beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import * as history from '../src/history.js'
import * as runflows from '../src/runflows.js'
import { scratch } from './helpers.js'

beforeEach(() => { const dir = scratch(); process.env.HISTORY_FILE = join(dir, 'history.jsonl') })

describe('the Queue lists finished graph runs from the History', () => {
  it('after a restart the runs the History kept (done and failed) are listed, newest first, with the shot, pod and error', () => {
    const at = (m: number) => () => new Date(Date.UTC(2026, 11, 5, 20, m))
    history.record({ kind: 'job', job: 'run', state: 'done', what: 'canalv2/archival-077/archival-077__qc72.json', pod_id: 'p1', pod_name: 'queue-1', detail: '540s' }, at(10))
    history.record({ kind: 'job', job: 'run', state: 'failed', what: 'canalv2/archival-093/archival-093__qc72.json', pod_id: 'p2', pod_name: 'queue-2', error: 'out of memory' }, at(20))
    history.record({ kind: 'job', job: 'pull', state: 'done', what: 'round-1' }, at(25))   // not a graph run
    const rows = runflows.jobsList()
    expect(rows.map((r) => [r.element, r.state, r.pod_name, r.error ?? ''])).toEqual([['archival-093 qc72', 'failed', 'queue-2', 'out of memory'], ['archival-077 qc72', 'done', 'queue-1', '']])
    expect(new Set(rows.map((r) => r.job_id)).size).toBe(2)
  })
})
