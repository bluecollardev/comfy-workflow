// Run reports (docs/ADR-092): the pod card's Reports button and +/- details, the Activity window's Run Reports tab, History's buttons, the Queue's Batch Summary, Send To Slack.
import { test, expect, modal, podCard, queueTab } from './fixtures'
import { t } from './i18n'

const counts = { done: 1, failed: 1, not_started: 1, stopped: 0, running: 0 }
const REPORT = {
  v: 1, import_id: 'imp-1', round: 'demo-round', source: 'bh', state: 'finished', approved_by: 'Dana', created_at: '2026-10-19T10:00:00Z', finished_at: '2026-10-19T11:00:00Z', counts,
  shots: [{ shot: 'sh-001', outcome: 'done', made: '24 DPX', minutes: 30, pod: 'pool-1' }, { shot: 'sh-002', outcome: 'failed', reason: 'Ran out of memory', pod: 'pool-2' }, { shot: 'sh-003', outcome: 'not_started', reason: 'Its pull did not finish' }],
  pull: { state: 'done' }, pods: [{ name: 'pool-1', gpu: 'RTX 4090' }], minutes: { wall: 60, busy: 45 }, cost: { estimate_usd: 8, runs_usd: 1.5, pods_usd: null, cap_usd: 50 },
}
const podRun = (job_id, pod_id, title) => ({ job_id, pod_id, pod_name: pod_id === 'pod-aaaaaaaa' ? 'ComfyUI-Dev' : 'other', title, state: 'done', counts: '1 done, 0 failed, 0 not tried', finished_at: '2026-10-19T11:00:00Z', import_id: 'imp-1' })
const docOf = (job, title) => ({ job_id: job, name: `analysis-${job}.md`, text: `# ${title}: outputs and analysis, 19 October 2026\n\n## Findings` })
const state = () => ({
  reports: [REPORT],
  previews: { 'imp-1': { import_id: 'imp-1', round: 'demo-round', text: '*Run report* demo-round: 1 done, 1 failed', digest: 'd1', destination: 'Slack: #renders', ready: true } },
  podRuns: [podRun('rj-dev', 'pod-aaaaaaaa', 'demo-round sh-001'), podRun('rj-other', 'pod-zzzz', 'demo-round sh-002')],
  docs: { 'rj-dev': docOf('rj-dev', 'demo-round sh-001'), 'rj-other': docOf('rj-other', 'demo-round sh-002') },
  current: { exists: true, path: '/scratch/analysis/pod-run-analysis.md', name: 'pod-run-analysis.md', text: '# latest: outputs and analysis' },
  batches: [{ batch_id: 'imp-1', rounds: ['demo-round'], state: 'in progress', created_at: '2026-10-19T10:00:00Z', counts }],
  batchDocs: { 'imp-1': { batch_id: 'imp-1', rounds: ['demo-round'], state: 'in progress', name: 'batch-summary.md', path: '/scratch/analysis/batch-imp-1.md', text: '# demo-round: batch summary (in progress)', shots: [{ round: 'demo-round', shot: 'sh-001', outcome: 'done', job_id: 'rj-dev', runs: 1 }, { round: 'demo-round', shot: 'sh-003', outcome: 'not_started', runs: 0 }] } },
  batchPreviews: { 'imp-1': { import_id: 'imp-1', round: 'demo-round', text: '*Batch summary* demo-round', digest: 'b1', destination: 'Slack: #renders', ready: true } },
})

test.describe('the pod card', () => {
  test('the button row is Config, Reports, Logs; plus and minus in the header show and hide the details', async ({ page }) => {
    await page.goto('/')
    const card = podCard(page, 'ComfyUI-Dev')
    await expect(card.getByTestId('pod-card-actions').locator('button')).toHaveText([/Config/, /Reports/, /Logs/])
    const toggle = card.getByTestId('pod-head-actions').getByTestId('pod-details-toggle')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(toggle).toHaveAttribute('aria-label', t('pod.showDetails'))
    await expect(toggle.locator('i')).toHaveClass(/fa-plus/)
    await toggle.click()
    await expect(card.getByTestId('pod-details')).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(toggle).toHaveAttribute('title', t('pod.hideDetails'))
    await expect(toggle.locator('i')).toHaveClass(/fa-minus/)
    await toggle.click()
    await expect(card.getByTestId('pod-details')).toHaveCount(0)
  })

  test('Reports opens this pod\'s runs only', async ({ page, api }) => {
    api.state.runReports = state()
    await page.goto('/')
    await podCard(page, 'ComfyUI-Dev').getByTestId('pod-reports').click()
    const d = modal(page, t('runReports.podTitle', { name: 'ComfyUI-Dev' }))
    await expect(d.getByTestId('run-view-doc')).toContainText('demo-round sh-001: outputs and analysis')
    await expect(d.getByTestId('pod-reports-run').locator('option')).toHaveCount(1)
    await d.getByTestId('pod-reports-round').click()
    await expect(d.getByTestId('run-view-round')).toHaveText('demo-round')
    await d.getByTestId('pod-reports-back').click()
    await expect(d.getByTestId('run-view-doc')).toBeVisible()
  })

  test('Reports on a pod with no run says so', async ({ page, api }) => {
    api.state.runReports = { ...state(), podRuns: [] }
    await page.goto('/')
    await podCard(page, 'ComfyUI-Dev').getByTestId('pod-reports').click()
    await expect(page.getByTestId('pod-reports-empty')).toHaveText(t('runReports.noPodRunsFor'))
  })
})

const openTab = async (page) => {
  await page.goto('/')
  await page.getByTestId('open-history').click()
  const d = page.getByTestId('history-modal')
  await d.getByRole('tab', { name: t('history.tabReports') }).click()
  return d
}

test.describe('the Activity window', () => {
  test('empty', async ({ page }) => {
    const d = await openTab(page)
    await expect(d.getByTestId('run-reports-no-rounds')).toBeVisible()
    await expect(d.getByTestId('run-reports-no-pod-runs')).toBeVisible()
    await d.getByTestId('run-reports-current').click()
    await expect(d.getByTestId('run-view-error')).toHaveText(t('runReports.noPodRuns'))
  })

  test('a round report; Send To Slack shows the text, and nothing is sent until the yes', async ({ page, api }) => {
    api.state.runReports = state()
    const d = await openTab(page)
    await d.getByTestId('run-reports-round').click()
    await expect(d.getByTestId('run-view-shot')).toHaveCount(3)
    await expect(d.getByTestId('run-view-shots')).toContainText('Ran out of memory')
    await expect(d.getByTestId('run-view-cost')).toContainText('$1.50')
    await d.getByTestId('run-view-send').click()
    await expect(page.getByTestId('confirm-message')).toContainText('Slack: #renders')
    await expect(page.getByTestId('confirm-message')).toContainText('1 done, 1 failed')
    await page.getByTestId('confirm-modal').getByRole('button', { name: /cancel/i }).click()
    await expect(page.getByTestId('confirm-modal')).toBeHidden()
    expect(api.state.runReports.sent).toBeUndefined()
    await d.getByTestId('run-view-send').click()
    await page.getByTestId('confirm-ok').click()
    await expect(d.getByTestId('run-view-sent')).toContainText('Slack: #renders')
    expect(api.state.runReports.sent).toEqual([{ id: 'imp-1', batch: false, confirmed: true, digest: 'd1' }])
  })

  test('the latest analysis, a pod run, and a batch summary with its pod reports, exported and sent', async ({ page, api }) => {
    api.state.runReports = state()
    const d = await openTab(page)
    await d.getByTestId('run-reports-current').click()
    await expect(d.getByTestId('run-view-path')).toContainText('pod-run-analysis.md')
    await d.getByTestId('run-reports-pod-run').nth(1).click()
    await expect(d.getByTestId('run-view-doc')).toContainText('sh-002: outputs and analysis')
    await d.getByTestId('run-reports-batch').click()
    await expect(d.getByTestId('run-view-doc')).toContainText('batch summary (in progress)')
    await expect(d.getByTestId('run-view-batch-shot')).toHaveCount(2)
    await d.getByTestId('run-view-pod-report').click()
    await expect(d.getByTestId('run-view-pod-panel')).toContainText('sh-001: outputs and analysis')
    await d.getByTestId('run-view-pod-close').click()
    const download = page.waitForEvent('download')
    await d.getByTestId('run-view-export').click()
    expect((await download).suggestedFilename()).toBe('batch-summary.md')
    await d.getByTestId('run-view-send').click()
    await page.getByTestId('confirm-ok').click()
    await expect(d.getByTestId('run-view-sent')).toBeVisible()
    expect(api.state.runReports.sent).toEqual([{ id: 'imp-1', batch: true, confirmed: true, digest: 'b1' }])
  })

  test('History rows open their report, analysis and summary', async ({ page, api }) => {
    api.state.runReports = state()
    api.state.history.events = [
      { ts: '2026-10-19T11:00:00Z', kind: 'change', area: 'queue', action: 'run report', what: 'demo-round', run_report: { import_id: 'imp-1' } },
      { ts: '2026-10-19T10:50:00Z', kind: 'change', area: 'queue', action: 'pod run analysed', what: 'demo-round sh-001', pod_run: { job_id: 'rj-dev' } },
      { ts: '2026-10-19T10:40:00Z', kind: 'change', area: 'queue', action: 'batch summary', what: 'demo-round', batch_summary: { batch_id: 'imp-1' } },
    ]
    await page.goto('/')
    await page.getByTestId('open-history').click()
    const d = page.getByTestId('history-modal')
    for (const [button, shown] of [['history-view-report', 'run-view-round'], ['history-view-analysis', 'run-view-doc'], ['history-view-summary', 'run-view-batch-shots']]) {
      await d.getByRole('tab', { name: t('history.tabJobs') }).click()
      await d.getByTestId(button).click()
      await expect(d.getByTestId(shown)).toBeVisible()
    }
  })
})

test('the Queue has Batch Summary on each import', async ({ page, api }) => {
  api.state.runReports = state()
  api.state.queue = { imports: [{ id: 'imp-1', round: 'demo-round', approved_by: 'Dana', created_at: '2026-10-19T10:00:00Z', state: 'done', shots: ['sh-001'], max_pods: 2, cost_cap_usd: 50, cap_enabled: true, est_total_usd: 8, spent_usd: 1, started_pods: [] }], tasks: [{ id: 't1', import_id: 'imp-1', round: 'demo-round', shot: 'sh-001', kind: 'run', state: 'done', depends_on: [], pod_id: null, pod_name: null }], active: 0 }
  await page.goto('/')
  await queueTab(page, 'imports')
  await page.getByTestId('queue-batch-summary').click()
  const d = modal(page, t('queue.batchSummary'))
  await expect(d.getByTestId('run-view-doc')).toContainText('batch summary')
})

test('Connect, Slack: posting reports by itself is off until it is ticked and saved', async ({ page, api }) => {
  api.state.publish = { reportsSupport: true }
  await page.goto('/')
  await page.getByTestId('open-connect').click()
  const d = modal(page, t('connect.title'))
  await d.getByRole('tab', { name: t('connect.slack') }).click()
  const box = d.getByTestId('slack-reports-auto')
  await expect(box).not.toBeChecked()
  await expect(d.getByTestId('slack-reports')).toContainText(t('publish.reports.auto'))
  await expect(d.getByTestId('slack-reports-help')).toContainText('Off by default')
  const mode = d.getByTestId('slack-reports-batch')
  await expect(mode).toHaveValue('summary')
  await expect(mode).toBeDisabled()
  await expect(mode.locator('option')).toHaveText(['One Batch Summary', 'One Report Per Round', 'Both'])
  await expect(d.getByTestId('slack-reports-batch-help')).toContainText('One Batch Summary is the default')
  await box.check()
  await d.getByTestId('publish-slack-save').click()
  await expect.poll(() => api.state.publish.puts?.at(-1)?.slack?.reports_auto).toBe(true)
  expect(api.state.publish.puts.at(-1).slack.reports_batch).toBe('summary')
  await expect(d.getByTestId('publish-slack-saved')).toBeVisible()
  await mode.selectOption('rounds')
  await d.getByTestId('publish-slack-save').click()
  await expect.poll(() => api.state.publish.puts.at(-1).slack.reports_batch).toBe('rounds')
})
