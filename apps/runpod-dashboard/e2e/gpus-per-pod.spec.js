import { test, expect } from './fixtures'

// ADR-087: GPUs per pod in Import Round(s), what an out-of-memory run does, and Retry With More GPUs in the Queue.
test('Import Round: GPUs per pod, per shot, and the out-of-memory choice are sent', async ({ page }) => {
  let sent
  await page.route('**/queue/import-many', async (r) => { sent = r.request().postDataJSON(); await r.fallback() })
  await page.goto('/')
  await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  await dlg.getByTestId('import-round-option').first().locator('input').check()
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-next').click()
  await expect(dlg.getByTestId('import-round-gpus')).toHaveCount(0)   // nothing runs: no GPUs to choose
  await dlg.getByTestId('import-round-run').check()
  await dlg.getByTestId('import-round-gpus').selectOption('2')
  await expect(dlg.getByTestId('import-round-max-gpus')).toHaveValue('4')
  await dlg.getByTestId('import-round-on-oom').selectOption('ask')
  await expect(dlg.getByTestId('import-round-max-gpus')).toHaveCount(0)
  await dlg.getByTestId('import-round-on-oom').selectOption('step')
  await dlg.locator('[data-testid="import-round-step"][data-step="2"]').click()
  // one choice for all shots clears the shots' own, then a shot may differ again
  await dlg.getByTestId('import-round-shot-gpus').first().selectOption('1')
  await dlg.getByTestId('import-round-all-gpus').selectOption('2')
  await expect(dlg.getByTestId('import-round-shot-gpus').first()).toHaveValue('0')
  await expect(dlg.getByTestId('import-round-all-card')).toBeVisible()
  await page.screenshot({ path: process.env.SHOT_STEP2 || 'test-results/gpus-step2.png' })
  await dlg.getByTestId('import-round-shot-gpus').first().selectOption('4')
  await dlg.locator('[data-testid="import-round-step"][data-step="3"]').click()
  await dlg.getByTestId('import-round-volume').selectOption('vol1')
  await dlg.getByTestId('import-round-gpus').scrollIntoViewIfNeeded()
  await page.screenshot({ path: process.env.SHOT_IMPORT || 'test-results/gpus-import.png' })
  await dlg.locator('input[type="text"]').last().fill('Lucas')
  await dlg.getByTestId('import-round-start').click()
  await expect.poll(() => sent).toBeTruthy()
  expect(sent).toMatchObject({ gpu_count: 2, on_oom: 'step', max_gpus: 4 })
  expect(Object.values(sent.items[0].gpu_counts)).toEqual([4])
})

test('Queue: a failed run offers 2x and 4x, says the price first, and warns when memory was not the reason', async ({ page }) => {
  const view = { imports: [{ id: 'i1', round: 'r1', approved_by: 'Lucas', created_at: '2026-12-07T10:00:00Z', state: 'done', max_pods: 1, cost_cap_usd: 50, cap_enabled: true, est_total_usd: 1, spent_usd: 0, started_pods: [], price_per_hour: 1, counts: { failed: 1 } }],
    tasks: [{ id: 't1', import_id: 'i1', round: 'r1', shot: 'cgi-042', kind: 'run', state: 'failed', error: 'Prompt outputs failed validation', depends_on: [], pod_id: 'p1', pod_name: 'queue-r1-1', card: 'rtxpro4500' }] }
  await page.route('**/queue', (r) => r.fulfill({ json: view }))
  let sent
  await page.route('**/queue/tasks/t1/gpus', async (r) => {
    if (r.request().method() === 'POST') { sent = r.request().postDataJSON(); return r.fulfill({ json: {} }) }
    return r.fulfill({ json: { current: 1, oom: false, card: 'RTX PRO 4500', options: [{ gpus: 1, usd_per_hour: 0.72 }, { gpus: 2, usd_per_hour: 1.44 }, { gpus: 4, usd_per_hour: 2.88 }] } })
  })
  await page.goto('/')
  await page.getByTestId('open-queue').click()
  await page.getByTestId('queue-tab-imports').click().catch(() => {})
  const buttons = page.getByTestId('queue-retry-gpus')
  await expect(buttons).toHaveCount(2)
  await buttons.filter({ hasText: '4x' }).click()
  await expect(page.getByText('did not fail on memory')).toBeVisible()
  await expect(page.getByText('$2.88/h')).toBeVisible()
  await page.screenshot({ path: process.env.SHOT_QUEUE || 'test-results/gpus-queue.png' })
  await page.getByTestId('confirm-modal').getByRole('button', { name: 'Retry With 4x GPUs' }).click()
  await expect.poll(() => sent).toEqual({ gpus: 4 })
})
