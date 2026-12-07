import test from 'node:test'
import assert from 'node:assert/strict'
import { rowOf, filterRows, sortRows } from './joblist.js'

const row = (type, job, facts = {}) => rowOf({ type, job, key: job.job_id }, facts)
const rows = [
  row('run', { job_id: 'a', state: 'running', started_at: '2026-12-01T10:00:00Z' }, { element: 'cgi-042 L', pod: 'p1', percent: 40 }),
  row('render', { job_id: 'b', kind: 'review', state: 'done', started_at: '2026-12-02T10:00:00Z', finished_at: '2026-12-02T11:00:00Z' }, { element: 'enhance-141', pod: 'p2', percent: 100 }),
  row('render', { job_id: 'c', state: 'failed', started_at: '2026-12-03T10:00:00Z' }, { element: 'archival-083', pod: 'p1' }),
  row('preview', { job_id: 'd', state: 'cancelled', started_at: '2026-11-30T10:00:00Z' }, { element: 'Thumbnails', pod: 'p2', percent: 10 }),
]
const none = { types: [], statuses: [], pod: '', text: '' }
const ids = (l) => l.map((r) => r.key).join('')

test('each job says its type and status', () => assert.deepEqual(rows.map((r) => `${r.kind}:${r.status}`), ['graph:running', 'video:done', 'proxy:failed', 'previews:cancelled']))
test('filters by type, status, pod and element', () => {
  assert.equal(ids(filterRows(rows, none)), 'abcd')
  assert.equal(ids(filterRows(rows, { ...none, types: ['graph', 'video'] })), 'ab')
  assert.equal(ids(filterRows(rows, { ...none, statuses: ['failed'], pod: 'p1' })), 'c')
  assert.equal(ids(filterRows(rows, { ...none, text: 'ENHANCE' })), 'b')
})
test('sorts by update (running first), creation and progress', () => {
  assert.equal(ids(sortRows(rows, 'updated')), 'acbd')
  assert.equal(ids(sortRows(rows, 'created')), 'cbad')
  assert.equal(ids(sortRows(rows, 'progress')), 'dabc')
})
