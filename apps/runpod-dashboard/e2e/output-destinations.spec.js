import { test, expect, queueTab } from './fixtures'

// Where a run's outputs go (docs/ADR-094): Sync To This PC (off by default) and Push To Storage on Folders And Sync, and the push on the Queue's task. The fake core; nothing is uploaded.
const TARGETS = [
  { id: 'wasabi', name: 'Wasabi', ready: true, default: false },
  { id: 'mine', name: 'My Archive', ready: true, default: false },
  { id: 'off', name: 'Old Bucket', ready: false, problem: 'It is switched off', default: false },
]
async function toStep3(page) {
  await page.goto('/')
  await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  await dlg.getByTestId('import-round-option').first().locator('input').check()
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-run').check()
  await dlg.getByTestId('import-round-volume').selectOption('vol1')
  await dlg.getByTestId('import-round-approved-by').fill('Lucas')
  await dlg.getByTestId('import-round-back').click()   // Folders And Sync (docs/ADR-095): where the outputs go
  return dlg
}
const on = (dlg) => dlg.getByTestId('import-round-next').click()
const back = (dlg) => dlg.getByTestId('import-round-back').click()
const sent = async (dlg, api) => { if (await dlg.getByTestId('import-round-next').count()) await dlg.getByTestId('import-round-next').click(); await dlg.getByTestId('import-round-start').click(); await expect.poll(() => api.state.importManyBodies?.length).toBe(1); return api.state.importManyBodies[0] }

test('defaults: Sync To This PC off, push to Wasabi; the summary and the help say so, and the request carries both', async ({ page, api }) => {
  api.state.pushTargets = TARGETS
  const dlg = await toStep3(page)
  await expect(dlg.getByTestId('import-round-sync-pc')).not.toBeChecked()
  await expect(dlg.getByTestId('import-round-sync-pc-hint')).toContainText('Off (default): the app copies nothing of this run to this PC')
  await expect(dlg.getByTestId('import-round-push')).toHaveValue('wasabi')
  await expect(dlg.getByTestId('import-round-push').locator('option')).toHaveText(['None', 'Wasabi', 'My Archive', 'Old Bucket (not ready: It is switched off)'])
  await expect(dlg.getByTestId('import-round-push').locator('option').nth(3)).toBeDisabled()
  await on(dlg)
  await expect(dlg.getByTestId('import-round-syncpc-line')).toContainText('Sync To This PC: off')
  await expect(dlg.getByTestId('import-round-push-line')).toHaveText('Push To Storage: Wasabi')
  expect(await sent(dlg, api)).toMatchObject({ sync_to_pc: false, push_to: ['wasabi'] })
})

test('another destination, or None, and Sync To This PC on', async ({ page, api }) => {
  api.state.pushTargets = TARGETS
  const dlg = await toStep3(page)
  await dlg.getByTestId('import-round-sync-pc').check()
  await dlg.getByTestId('import-round-push').selectOption('mine')
  await on(dlg)
  await expect(dlg.getByTestId('import-round-push-line')).toHaveText('Push To Storage: My Archive')
  await back(dlg)
  await dlg.getByTestId('import-round-push').selectOption('')
  await on(dlg)
  await expect(dlg.getByTestId('import-round-push-line')).toHaveText('Push To Storage: none')
  await expect.poll(() => api.state.planCalls.at(-1)).toMatchObject({ sync_to_pc: true, push_to: [] })
  expect(await sent(dlg, api)).toMatchObject({ sync_to_pc: true, push_to: [] })
})

test('no storage ready: None, with the reason', async ({ page, api }) => {
  api.state.pushTargets = [TARGETS[2]]
  const dlg = await toStep3(page)
  await expect(dlg.getByTestId('import-round-push')).toHaveValue('')
  await expect(dlg.getByTestId('import-round-push-reason')).toContainText('Old Bucket: It is switched off')
  expect(await sent(dlg, api)).toMatchObject({ push_to: [] })
})

const queueWith = (push) => ({
  imports: [{ id: 'imp1', round: 'r1', approved_by: 'Lucas', state: 'done', spent_usd: 0, cap_enabled: true, cost_cap_usd: 50, max_pods: 1, counts: {}, sync_to_pc: false, push_to: ['wasabi'] }],
  tasks: [{ id: 't1', import_id: 'imp1', round: 'r1', shot: 'cgi-043', kind: 'run', state: 'done', push }], active: 0,
})
test('the Queue says where the outputs go; a failed push is plain on a done task and Retry Push sends it again', async ({ page, api }) => {
  api.state.queue = queueWith({ state: 'failed', storages: ['wasabi'], note: '2 of 10 file(s) did not reach Wasabi' })
  await page.goto('/'); await queueTab(page, 'imports')
  const q = page.getByTestId('queue-modal')
  await expect(q.getByTestId('queue-import-dest')).toContainText('Sync To This PC: off · Push To Storage: wasabi')
  await expect(q.getByTestId('queue-task-state')).toHaveText('done')
  await expect(q.getByTestId('queue-task-push')).toContainText('Push to storage failed: 2 of 10 file(s) did not reach Wasabi')
  await q.getByRole('button', { name: 'Retry Push' }).click()
  await expect.poll(() => api.state.pushRetries).toEqual(['t1'])
  await expect(q.getByTestId('queue-task-push')).toContainText('Pushing to storage')
})
test('a refused Retry Push stays on screen', async ({ page, api }) => {
  api.state.queue = queueWith({ state: 'failed', storages: ['wasabi'] }); api.state.pushRetryFail = 'This import pushes nowhere.'
  await page.goto('/'); await queueTab(page, 'imports')
  await page.getByTestId('queue-retry-push').click()
  await page.waitForTimeout(3000)   // past the list's own refresh
  await expect(page.getByTestId('queue-action-error')).toContainText('This import pushes nowhere.')
})

// the window fits its table on a laptop; the pictures are for looking at (SHOTS=<folder>)
for (const [width, height] of [[1440, 900], [1280, 800]]) {
  test(`the window fits ${width}x${height} with no sideways scroll`, async ({ page, api }) => {
    await page.setViewportSize({ width, height })
    api.state.pushTargets = TARGETS; api.state.sharedVolume = 'vol1'; api.state.graphColours = { 'archival-080': 'ACEScg linear to Gamma 2.6 P3-D65', 'archival-084': '' }
    await page.goto('/')
    await page.getByTestId('open-import-round').click()
    const dlg = page.getByTestId('import-round-modal')
    const snap = async (name) => {
      const over = await dlg.locator('.modal-body').evaluate((el) => ({ body: el.scrollWidth - el.clientWidth, page: document.documentElement.scrollWidth - window.innerWidth }))
      expect(over, name).toEqual({ body: 0, page: 0 })
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-${width}.png` })
    }
    await dlg.getByTestId('import-round-source').selectOption('volume')
    await dlg.locator('[data-testid="import-round-option"][data-round="proxy_v005"] input').check()
    await snap('step1')
    await dlg.getByTestId('import-round-next').click()
    await expect(dlg.getByTestId('import-round-shot')).toHaveCount(2)
    await snap('step2')
    await dlg.getByTestId('import-round-next').click()
    await dlg.getByTestId('import-round-approved-by').fill('Lucas')
    await expect(dlg.getByTestId('import-round-push')).toBeVisible()
    await expect(dlg.getByTestId('folders-row')).not.toHaveCount(0)
    await snap('step3')
    await dlg.getByTestId('import-round-sync-before').check()
    await dlg.locator('[data-testid="folders-row"][data-key="plates"]').getByTestId('folders-sync').check()
    await dlg.locator('.modal-body').evaluate((el) => { el.scrollTop = el.scrollHeight })
    await snap('step3-sync-before')
    await dlg.getByTestId('import-round-plates-by').fill('Lucas')
    await dlg.getByTestId('import-round-next').click()
    await snap('step4')
    await dlg.getByTestId('import-round-generate').check()
    await dlg.locator('.modal-body').evaluate((el) => { el.scrollTop = el.scrollHeight })
    await snap('step4-options')
  })
}
