import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildReport, problemText } from './run-watch.mjs'

const st = () => ({ started: '2026-12-04T13:00:00Z', match: '', notes: [],
  pods: new Map([['p1', { id: 'p1', name: 'queue-nf-1', gpu: 'RTX 4090', status: 'running', first_seen: 'a', last_seen: 'b' }]]),
  runs: new Map([
    ['p1:r1', { pod_id: 'p1', pod_name: 'queue-nf-1', prompt_id: 'r1', status: 'success', workflow: 'rounds/x/a.json', duration_s: 120, started_at: '2026-12-04T13:10:00Z', outputs: [{ filename: 'a_0001.png', subfolder: 'out', type: 'output' }] }],
    ['p1:r2', { pod_id: 'p1', pod_name: 'queue-nf-1', prompt_id: 'r2', status: 'error', workflow: 'rounds/x/b.json', duration_s: 0, started_at: '2026-12-04T13:20:00Z', outputs: [], error_detail: { message: 'No files match *.dpx', node_type: 'BH_ReadSequence', node_id: '11', exception_type: 'ValueError', traceback: ['  File "x.py", line 1'] }, failure: { missing_models: [], recovery: 'fix the plates', retryable: false }, problems: ['error: [ERROR] Output will be ignored'] }],
  ]) })

test('the report says what succeeded and what failed, with the failure in full', () => {
  const r = buildReport(st(), new Date('2026-12-04T14:00:00Z'))
  assert.match(r, /\*\*1 succeeded\*\*, \*\*1 failed\*\*/)
  assert.match(r, /✅ success/); assert.match(r, /❌ FAILED/)
  assert.match(r, /a_0001\.png/)   // what the success wrote
  assert.match(r, /Message: No files match \*\.dpx/); assert.match(r, /Node: BH_ReadSequence \(#11\)/); assert.match(r, /Exception: ValueError/)
  assert.match(r, /What to do: fix the plates/); assert.match(r, /Retryable: no/); assert.match(r, /Output will be ignored/)
})
test('a pod that is gone is marked, and with no runs the report still builds', () => {
  const s = st(); s.runs.clear(); s.pods.get('p1').gone_at = '2026-12-04T13:50:00Z'
  const r = buildReport(s)
  assert.match(r, /\*\*0 succeeded\*\*, \*\*0 failed\*\*/); assert.match(r, /gone 2026-12-04T13:50:00Z/)
})
test('a pod-log problem is one readable line', () => {
  assert.equal(problemText({ line: '[ERROR] boom', kind: 'error', missing_models: ['m.safetensors'] }), 'error: [ERROR] boom (missing: m.safetensors)')
  assert.equal(problemText('plain'), 'plain')
})
