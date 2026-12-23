import { test, expect, queueTab, answerConfirm } from './fixtures'

// The render runs (graph generations) in the Queue (Lucas, 2026-11-21: "in queue why don't i see these renderings happening", "these are generations"): one row per run with the pod, the element,
// frames and chunk, ComfyUI's own step, the rate and ETA; Cancel asks first; the Generations tab and the Overview count them.
const T0 = '2026-11-21T10:07:00.000Z'
const eta = new Date(Date.now() + 40 * 60000).toISOString()
const run = (o) => ({ job_id: `run-${o.pod_id}-1`, pod_name: o.pod_name, state: 'running', started_at: T0, external: false, path: `base_v008/x/${o.element}.json`, rate_spf: 29, eta, ...o })
const JOBS = [
  run({ pod_id: 'kqdx2u4xqs8jef', pod_name: 'ComfyUI-v008-top-2x4500', element: 'photoreal-013 top', frames_done: 122, frames_total: 209, chunk: 5, chunks: 8, live: { state: 'live', node: '7', node_class: 'SeedVR2VideoUpscaler', node_title: 'SeedVR2 sampling', step: 3, max: 12, percent: 25, ts: 1 } }),
  run({ pod_id: 'h563hjyoacn5p0', pod_name: 'ComfyUI-v008-landing-2x4500', element: 'photoreal-013 landing', frames_done: 166, frames_total: 226, chunk: 7, chunks: 9, live: { state: 'waiting', reason: 'waiting for the next step', ts: 1 } }),
  run({ pod_id: 'zlujagddxx5gop', pod_name: 'ComfyUI-v008-sunlight-2x4500', element: 'photoreal-013 sunlight', frames_done: 94, frames_total: 212, chunk: 4, chunks: 8, external: true, client: 'claude-code', live: { state: 'none', reason: 'no live progress (socket closed (403))', ts: 1 } }),
  { job_id: 'run-old-1', pod_id: 'so7icc2vb2j80o', pod_name: 'ComfyUI-v008-ram-test', element: 'cgi-072 backhalf-b', state: 'done', started_at: '2026-11-21T09:00:00.000Z', finished_at: '2026-11-21T09:50:00.000Z', external: false, path: 'p', frames_done: 70, frames_total: 70, chunk: 7, chunks: 7 },
]

test('the three running renders are rows in Generations with their pod, element, frames, chunk, ComfyUI step and rate; the tab counts them', async ({ page, api }) => {
  api.state.runJobs = JOBS
  await page.goto('/')
  await queueTab(page, 'generations')
  const q = page.getByTestId('queue-modal'), sec = q.getByTestId('queue-generations')
  await expect(sec.getByTestId('generations-filter-graph')).toContainText('4')
  const rows = sec.getByTestId('queue-runjob')
  await expect(rows).toHaveCount(4)   // 3 running + 1 finished
  const top = rows.filter({ hasText: 'photoreal-013 top' })
  await expect(top.getByTestId('queue-runjob-pod')).toHaveText('ComfyUI-v008-top-2x4500')
  await expect(top.getByTestId('queue-runjob-progress')).toContainText('122 of 209 frames · chunk 5 of 8 · SeedVR2 sampling 3/12 · 25%')
  await expect(top.getByTestId('queue-runjob-bar')).toHaveAttribute('data-percent', '58')
  await expect(top.getByTestId('queue-runjob-rate')).toContainText('29 s/frame')
  const landing = rows.filter({ hasText: 'photoreal-013 landing' })
  await expect(landing.getByTestId('queue-runjob-waiting')).toHaveText('waiting for the next step')
  const sun = rows.filter({ hasText: 'photoreal-013 sunlight' })
  await expect(sun.getByTestId('queue-runjob-nolive')).toHaveText('no live progress')
  await expect(sun.getByTestId('queue-runjob-nolive')).toHaveAttribute('title', /socket closed/)
  await expect(sun.getByTestId('queue-runjob-external')).toHaveText('claude-code')
  await expect(rows.filter({ hasText: 'cgi-072 backhalf-b' }).getByTestId('queue-runjob-progress')).toContainText('70 of 70 frames')
  await expect(q.getByTestId('queue-tab-generations')).toContainText('3')
})

test('the Pod column says which card the run has, as the pod card does; a run whose pod is not in the list shows the name alone', async ({ page, api }) => {
  api.state.runJobs = JOBS
  api.state.pods = [{ id: 'kqdx2u4xqs8jef', name: 'ComfyUI-v008-top-2x4500', status: 'running', datacenter: 'EU-RO-1', gpu: 'RTX PRO 6000', vram: 96, gpu_count: 2, vram_total: 192, image: 'ghcr.io/example/comfy-app:v26', uptime_seconds: 60, web_ui_url: 'https://x.proxy.runpod.io', ssh_command: 'ssh root@x' },
    { id: 'h563hjyoacn5p0', name: 'ComfyUI-v008-landing-2x4500', status: 'running', datacenter: 'EU-RO-1', gpu: 'RTX 4090', vram: 24, image: 'ghcr.io/example/comfy-app:v26', uptime_seconds: 60, web_ui_url: 'https://y.proxy.runpod.io', ssh_command: 'ssh root@y' }]
  await page.goto('/')
  await queueTab(page, 'generations')
  const rows = page.getByTestId('queue-modal').getByTestId('queue-generations').getByTestId('queue-runjob')
  await expect(rows.filter({ hasText: 'photoreal-013 top' }).getByTestId('queue-runjob-card')).toHaveText('RTX PRO 6000 x2 · 192 GB VRAM')
  await expect(rows.filter({ hasText: 'photoreal-013 landing' }).getByTestId('queue-runjob-card')).toHaveText('RTX 4090 · 24 GB')
  await expect(rows.filter({ hasText: 'photoreal-013 sunlight' }).getByTestId('queue-runjob-card')).toHaveCount(0)
})

test('the Overview lists them as Working rows and Cancel asks first, then cancels that run only', async ({ page, api }) => {
  api.state.runJobs = JOBS
  await page.goto('/')
  await page.getByTestId('open-queue').click()
  const q = page.getByTestId('queue-modal')
  const g = q.getByTestId('queue-working-row').filter({ hasText: 'Generation: photoreal-013 top' })
  await expect(g).toHaveCount(1)
  await expect(g.getByTestId('queue-working-progress')).toHaveCount(0)   // the progress cell has no own test id: its text is checked on the row
  await expect(g).toContainText('122 of 209 frames · chunk 5 of 8')
  await g.getByTestId('queue-working-cancel').click()
  const msg = await answerConfirm(page, false)
  expect(msg).toContain('photoreal-013 top'); expect(msg).toContain('ComfyUI-v008-top-2x4500')
  expect(api.state.cancelledRuns || []).toHaveLength(0)
  await g.getByTestId('queue-working-cancel').click()
  await answerConfirm(page, true)
  await expect.poll(() => api.state.cancelledRuns || []).toEqual(['run-kqdx2u4xqs8jef-1'])
  await q.getByTestId('queue-tab-generations').click()
  await expect(q.getByTestId('queue-runjob').filter({ hasText: 'photoreal-013 top' })).toHaveAttribute('data-state', 'cancelled')
})

test('the Generations Cancel on a row asks first too', async ({ page, api }) => {
  api.state.runJobs = JOBS
  await page.goto('/')
  await queueTab(page, 'generations')
  const q = page.getByTestId('queue-modal')
  const land = q.getByTestId('queue-runjob').filter({ hasText: 'photoreal-013 landing' })
  await land.getByTestId('queue-runjob-cancel').click()
  await answerConfirm(page, false)
  expect(api.state.cancelledRuns || []).toHaveLength(0)
  await land.getByTestId('queue-runjob-cancel').click()
  await answerConfirm(page, true)
  await expect.poll(() => api.state.cancelledRuns || []).toEqual(['run-h563hjyoacn5p0-1'])
})

test('more than five runs are paged like the other sections', async ({ page, api }) => {
  api.state.runJobs = Array.from({ length: 12 }, (_, i) => run({ pod_id: `pod${i}`, pod_name: `p-${i}`, element: `shot ${i}` }))
  await page.goto('/')
  await queueTab(page, 'generations')
  const sec = page.getByTestId('queue-modal').getByTestId('queue-generations'), rows = sec.getByTestId('queue-runjob')
  await expect(rows).toHaveCount(10)
  await sec.getByTestId('generations-page-next').click()
  await expect(rows).toHaveCount(2)
  await expect(sec.getByTestId('generations-page-info')).toHaveText('11–12 of 12')
  await sec.getByTestId('generations-page-size').selectOption('5')
  await expect(rows).toHaveCount(5)
})

test('the compact list: one line per job with status, type, element, pod and progress; filters, and the arrow opens the card', async ({ page, api }) => {
  api.state.runJobs = JOBS
  await page.addInitScript(() => localStorage.setItem('queue.compact', '1'))
  await page.goto('/')
  await queueTab(page, 'generations')
  const q = page.getByTestId('queue-modal'), rows = q.getByTestId('job-row')
  await expect(rows).toHaveCount(4)
  const top = rows.filter({ hasText: 'photoreal-013 top' })
  await expect(top.getByTestId('job-row-status')).toHaveText('Running'); await expect(top.getByTestId('job-row-type')).toHaveText('Graph')
  await expect(top.getByTestId('job-row-pod')).toHaveText('ComfyUI-v008-top-2x4500'); await expect(top.getByTestId('job-row-progress')).toContainText('58%')
  await expect(q.getByTestId('queue-runjob')).toHaveCount(0)
  await top.getByTestId('job-row-toggle').click()
  await expect(q.getByTestId('queue-runjob')).toHaveCount(1)
  await q.getByTestId('generations-status-done').click(); await expect(rows).toHaveCount(1)
  await q.getByTestId('generations-filter-all').click()
  await q.getByTestId('generations-element').fill('landing'); await expect(rows).toHaveCount(1)
})

// Lucas, 2026-12-07: "i've clicked all the buttons to clear records and they're still here": failed graph runs had no Dismiss, and the Dismiss buttons covered video renders only.
test('failed graph runs are dismissed one by one or all at once, older ones do not take their place, and they stay gone after a reload', async ({ page, api }) => {
  const failed = Array.from({ length: 12 }, (_, i) => run({ pod_id: `pod${i}`, pod_name: `queue-${i}`, element: `nf-${40 + i} v030`, state: 'failed', error: 'could not write', finished_at: `2026-11-21T11:${10 + i}:00.000Z` }))
  api.state.runJobs = [run({ pod_id: 'live', pod_name: 'still-going', element: 'nf-99 v030' }), ...failed]
  await page.goto('/')
  await queueTab(page, 'generations')
  const sec = page.getByTestId('queue-modal').getByTestId('queue-generations'), rows = sec.getByTestId('queue-runjob')
  await expect(rows).toHaveCount(9)   // the running one and the newest 8 finished
  await rows.filter({ hasText: 'nf-51 v030' }).getByTestId('queue-runjob-dismiss').click()
  await expect(rows.filter({ hasText: 'nf-51 v030' })).toHaveCount(0)
  await expect(rows.filter({ hasText: 'nf-99 v030' }).getByTestId('queue-runjob-dismiss')).toHaveCount(0)   // a running run is cancelled, never dismissed
  await expect(sec.getByTestId('generations-dismiss-failed')).toContainText('11')   // every failed run, the ones past the newest 8 too
  await sec.getByTestId('generations-dismiss-failed').click()
  await expect(rows).toHaveCount(1)
  await page.reload()
  await queueTab(page, 'generations')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('nf-99 v030')
})

// A run with a graph that failed is `done` for the core (the others ran), but it is not a success: the row says how many failed, in red, with why (it was a green "done").
test('a finished run with a failed graph is red with "1 of 2 failed" and the reason; an all-ok run stays green; Dismiss Failed counts it', async ({ page, api }) => {
  api.state.runJobs = [
    { job_id: 'run-part-1', pod_id: 'so7icc2vb2j80o', pod_name: 'ComfyUI-v008-ram-test', element: 'cgi-050 left', state: 'done', ok: 1, failed: 1, total: 2, error: 'cgi-050 left: boom (node 4, KSampler)', started_at: '2026-11-21T09:00:00.000Z', finished_at: '2026-11-21T09:50:00.000Z', external: false, path: 'p' },
    { job_id: 'run-ok-1', pod_id: 'so7icc2vb2j80o', pod_name: 'ComfyUI-v008-ram-test', element: 'cgi-072 backhalf-b', state: 'done', ok: 2, failed: 0, total: 2, started_at: '2026-11-21T08:00:00.000Z', finished_at: '2026-11-21T08:50:00.000Z', external: false, path: 'p' },
  ]
  await page.goto('/')
  await queueTab(page, 'generations')
  const rows = page.getByTestId('queue-modal').getByTestId('queue-generations').getByTestId('queue-runjob')
  const bad = rows.filter({ hasText: 'cgi-050 left' }), ok = rows.filter({ hasText: 'cgi-072 backhalf-b' })
  await expect(bad.getByTestId('queue-runjob-state')).toHaveText('1 of 2 failed')
  await expect(bad.getByTestId('queue-runjob-state')).toHaveAttribute('data-partial', 'true')
  await expect(bad.getByTestId('queue-runjob-state')).toHaveClass(/text-bg-danger/)
  await expect(bad.getByTestId('queue-runjob-error')).toHaveText('cgi-050 left: boom (node 4, KSampler)')
  await expect(ok.getByTestId('queue-runjob-state')).toHaveText('done')
  await expect(ok.getByTestId('queue-runjob-state')).toHaveClass(/text-bg-success/)
  await expect(page.getByTestId('generations-dismiss-failed')).toContainText('1')
})
test('the compact list (the default in the app) calls a run with a failed graph Failed, red, and the Failed filter finds it; an all-ok run is Done', async ({ page, api }) => {
  api.state.runJobs = [
    { job_id: 'run-part-1', pod_id: 'so7icc2vb2j80o', pod_name: 'ComfyUI-v008-ram-test', element: 'cgi-050 left', state: 'done', ok: 1, failed: 1, total: 2, error: 'cgi-050 left: boom (node 4, KSampler)', started_at: '2026-11-21T09:00:00.000Z', finished_at: '2026-11-21T09:50:00.000Z', external: false, path: 'p' },
    { job_id: 'run-ok-1', pod_id: 'so7icc2vb2j80o', pod_name: 'ComfyUI-v008-ram-test', element: 'cgi-072 backhalf-b', state: 'done', ok: 2, failed: 0, total: 2, started_at: '2026-11-21T08:00:00.000Z', finished_at: '2026-11-21T08:50:00.000Z', external: false, path: 'p' },
  ]
  await page.addInitScript(() => localStorage.setItem('queue.compact', '1'))
  await page.goto('/')
  await queueTab(page, 'generations')
  const q = page.getByTestId('queue-modal'), rows = q.getByTestId('job-row')
  const bad = rows.filter({ hasText: 'cgi-050 left' }), ok = rows.filter({ hasText: 'cgi-072 backhalf-b' })
  await expect(bad.getByTestId('job-row-status')).toHaveText('Failed'); await expect(bad).toHaveAttribute('data-status', 'failed')
  await expect(ok.getByTestId('job-row-status')).toHaveText('Done'); await expect(ok).toHaveAttribute('data-status', 'done')
  await q.getByTestId('generations-status-failed').click(); await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('cgi-050 left')
})
