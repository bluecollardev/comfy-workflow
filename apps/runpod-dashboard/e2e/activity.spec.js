import { test, expect } from './fixtures'

// The Activity window (docs/ADR-080): pods and their runs and logs in one view.
const line = (pod_id, pod_name, ts, level, text, extra = {}) => ({ ts, pod_id, pod_name, source: 'container', level, text, ...extra })

test('Activity: pick pods, one stream with their lines and runs, filter by level, search with the match marked, and Live or History', async ({ page, api }) => {
  api.state.merged = [
    line('pod-aaaaaaaa', 'ComfyUI-Dev', '2026-12-04T13:00:01Z', 'info', 'ComfyUI listening on 8188'),
    line('pod-bbbbbbbb', 'ComfyUI-Batch', '2026-12-04T13:00:02Z', 'warning', 'warning: slow disk'),
    line('pod-aaaaaaaa', 'ComfyUI-Dev', '2026-12-04T13:00:04Z', 'error', 'CUDA out of memory', { source: 'comfy' }),
    { ts: '2026-12-04T13:00:05Z', pod_id: 'pod-aaaaaaaa', pod_name: 'ComfyUI-Dev', source: 'event', level: 'error', what: 'run', state: 'failed', text: 'run failed: rounds/x/a.json — No files match *.dpx' },
    { ts: '2026-12-04T13:00:06Z', pod_id: 'pod-bbbbbbbb', pod_name: 'ComfyUI-Batch', source: 'event', level: 'info', what: 'run', state: 'done', text: 'run done: rounds/x/b.json' },
  ]
  api.state.merged.push(
    line('pod-aaaaaaaa', 'ComfyUI-Dev', '2026-12-04T13:00:04Z', 'error', '[container] [ERROR] CUDA out of memory'),   // the same error from the container log: one row in the summary
    line('pod-aaaaaaaa', 'ComfyUI-Dev', '2026-12-04T13:00:07Z', 'warning', '[WARNING] Traceback (most recent call last):'),
    line('pod-aaaaaaaa', 'ComfyUI-Dev', '2026-12-04T13:00:07Z', 'error', '  File "/opt/ComfyUI/execution.py", line 547, in execute'),
    line('pod-aaaaaaaa', 'ComfyUI-Dev', '2026-12-04T13:00:07Z', 'error', '    ^^^^^^^^^^^^^^^^^^^'),
    line('pod-aaaaaaaa', 'ComfyUI-Dev', '2026-12-04T13:00:08Z', 'error', 'The above exception was the direct cause of the following exception:'))
  api.state.runwatch = { enabled: true, every_s: 60, match: '', started_at: 'x', last_read: 'y', totals: { succeeded: 1, failed: 1, running: 0 }, pods: [], notes: [],
    runs: [{ pod_id: 'pod-aaaaaaaa', status: 'error' }, { pod_id: 'pod-bbbbbbbb', status: 'success' }] }
  await page.goto('/')
  await page.getByTestId('open-history').click()
  const m = page.getByTestId('activity-modal')
  await m.getByTestId('activity-pick-none').click()
  await expect(m.getByTestId('activity-pick')).toBeVisible()   // nothing picked: it says so
  await m.locator('[data-testid="activity-pod"][data-pod="pod-aaaaaaaa"] input').check()
  await m.locator('[data-testid="activity-pod"][data-pod="pod-bbbbbbbb"] input').check()
  await expect(m.getByTestId('activity-line')).toHaveCount(10)   // both pods, one list, oldest first
  // the summary groups the warnings and errors: the same message on several pods is one row with a count
  await expect(m.getByTestId('activity-summary-row')).toHaveCount(2)
  await expect(m.getByTestId('activity-summary')).toContainText('CUDA out of memory')
  await expect(m.getByTestId('activity-line').first()).toContainText('ComfyUI listening')
  await expect(m.getByTestId('activity-event')).toHaveCount(2)   // the runs are in the same list
  await expect(m.locator('[data-testid="activity-line"][data-state="failed"]')).toContainText('No files match *.dpx')
  await expect(m.getByTestId('activity-total-ok')).toContainText('1 succeeded'); await expect(m.getByTestId('activity-total-failed')).toContainText('1 failed')
  await expect(m.locator('[data-testid="activity-pod"][data-pod="pod-aaaaaaaa"] [data-testid="activity-pod-runs"]')).toContainText('✗ 1')
  await m.getByTestId('activity-level').selectOption('errors')
  await expect(m.getByTestId('activity-line')).toHaveCount(6)
  await m.getByTestId('activity-level').selectOption('all')
  await m.getByTestId('activity-search').fill('memory')
  await expect(m.getByTestId('activity-line')).toHaveCount(2)
  await expect(m.locator('mark')).toHaveText(['memory', 'memory'])   // the match is marked
  await m.getByTestId('activity-search-clear').click()
  await expect(m.getByTestId('activity-line')).toHaveCount(10)
  await page.getByRole('tab', { name: 'History', exact: true }).click()
  await expect.poll(() => api.state.mergedAsked.at(-1)?.mode).toBe('history')   // History asks for the saved lines
  await expect(page.getByTestId('activity-history').getByTestId('activity-since')).toBeVisible()   // the History tab has its own pod list and a Since filter
  await page.getByRole('tab', { name: 'Pods and Logs' }).click()
  await expect.poll(() => api.state.mergedAsked.at(-1)?.mode).toBe('live')
  await m.getByTestId('activity-pick-none').click()
  await expect(m.getByTestId('activity-pick')).toBeVisible()
})

test('Activity: with no run on the picked pods it says no workflows have run, not a note per pod', async ({ page, api }) => {
  api.state.merged = [line('pod-aaaaaaaa', 'ComfyUI-Dev', '2026-12-04T13:00:01Z', 'info', 'ComfyUI listening')]; api.state.mergedNotes = { 'pod-aaaaaaaa': "ComfyUI's own log could not be read: Pod pod-aaaaaaaa is not running" }
  await page.goto('/')
  await page.getByTestId('open-history').click()
  const m = page.getByTestId('activity-modal')
  await m.locator('[data-testid="activity-pod"][data-pod="pod-aaaaaaaa"] input').check()
  await expect(m.getByTestId('activity-no-runs')).toHaveText('No workflows have run on these pods.')
  await expect(m.getByTestId('activity-pod-note')).toHaveCount(0)
})

test('Activity: clearing the search brings every line back even while a read is out', async ({ page, api }) => {
  api.state.mergedDelayMs = 800
  api.state.merged = [line('pod-aaaaaaaa', 'ComfyUI-Dev', '2026-12-04T13:00:01Z', 'info', 'ComfyUI listening'), line('pod-aaaaaaaa', 'ComfyUI-Dev', '2026-12-04T13:00:02Z', 'error', 'CUDA out of memory')]
  await page.goto('/')
  await page.getByTestId('open-history').click()
  const m = page.getByTestId('activity-modal')
  await m.locator('[data-testid="activity-pod"][data-pod="pod-aaaaaaaa"] input').check()
  await expect(m.getByTestId('activity-line')).toHaveCount(2)
  await m.getByTestId('activity-search').fill('memory')
  await expect(m.getByTestId('activity-line')).toHaveCount(1)
  await m.getByTestId('activity-search').fill('mem')   // a read starts ...
  await m.getByTestId('activity-search-clear').click()   // ... and the search is cleared while it is out
  await expect(m.getByTestId('activity-line')).toHaveCount(2)
  await expect(m.getByTestId('activity-search')).toHaveValue('')
})

test('Activity: Watch Runs switches the run watch on and off, and a pod that could not be read says why', async ({ page, api }) => {
  api.state.merged = []; api.state.mergedNotes = { 'pod-bbbbbbbb': 'no saved log for this pod' }
  await page.goto('/')
  await page.getByTestId('open-history').click()
  const m = page.getByTestId('activity-modal')
  await m.getByTestId('activity-watch-runs').check()
  await expect.poll(() => api.state.runwatchCalls).toEqual(['start'])
  await m.getByTestId('activity-keep-logs').selectOption({ label: 'Save logs every 10 min' })
  await expect.poll(() => api.state.runwatchKeep).toEqual([600])   // how often the pods' logs are kept is a setting
  await m.getByTestId('activity-watch-runs').uncheck()
  await expect.poll(() => api.state.runwatchCalls).toEqual(['start', 'stop'])
  await m.locator('[data-testid="activity-pod"][data-pod="pod-bbbbbbbb"] input').check()
  await expect(m.getByTestId('activity-pod-note')).toContainText('no saved log for this pod')
})

test('Activity: a slow read shows a spinner, not an empty list', async ({ page, api }) => {
  api.state.mergedDelayMs = 1500
  api.state.merged = [line('pod-aaaaaaaa', 'ComfyUI-Dev', '2026-12-04T13:00:01Z', 'info', 'ComfyUI listening')]
  await page.goto('/')
  await page.getByTestId('open-history').click()
  const m = page.getByTestId('activity-modal')
  await m.locator('[data-testid="activity-pod"][data-pod="pod-aaaaaaaa"] input').check()
  await expect(m.getByTestId('activity-loading')).toBeVisible()   // while it reads: the spinner, never "no lines"
  await expect(m.getByTestId('activity-empty')).toHaveCount(0)
  await expect(m.getByTestId('activity-line')).toHaveCount(1)
  await expect(m.getByTestId('activity-loading')).toHaveCount(0)
})

test('Activity: on the History tab Watch Runs leads the first row and Refresh and Export sit on the right', async ({ page, api }) => {
  api.state.merged = []
  await page.goto('/')
  await page.getByTestId('open-history').click()
  await page.getByRole('tab', { name: 'History', exact: true }).click()
  const h = page.getByTestId('activity-history')
  const tb = await h.getByTestId('activity-toolbar').boundingBox(), w = await h.getByTestId('activity-watch-runs').boundingBox()
  const r = await h.getByTestId('activity-refresh').boundingBox(), x = await h.getByTestId('activity-export').boundingBox()
  expect(w.x - tb.x).toBeLessThan(40)   // Watch Runs at the left of the toolbar row
  expect(w.y).toBeLessThan(tb.y + tb.height)   // on that row, not the next
  expect(tb.x + tb.width - (x.x + x.width)).toBeLessThan(40)   // Export at the right end
  expect(r.x).toBeGreaterThan(w.x + 200); expect(r.x + r.width).toBeLessThanOrEqual(x.x + 1)   // Refresh just before it
})
