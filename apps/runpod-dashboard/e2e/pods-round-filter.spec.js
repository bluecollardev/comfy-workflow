import { test, expect, podCard } from './fixtures'
import { t } from './i18n'

// The pod list's round filter: the exact round name shows that round alone, a part of a name shows every round it is in, and bulk select acts only on what is shown.
test('Filter by round narrows the pod list, and Select All Stopped only picks the pods on screen', async ({ page, api }) => {
  const [dev, batch, other] = api.state.pods
  Object.assign(dev, { round: 'canalv2-v020', round_label: 'canalv2-v020' })
  Object.assign(batch, { round: 'canalv2-v020-archival-083-repair-v001', round_label: 'canalv2-v020-archival-083-repair-v001' })
  delete other.round
  await page.goto('/')
  const filter = page.getByTestId('pods-round-filter'), count = page.getByTestId('pods-count')
  await expect(count).toHaveText('3')

  await filter.fill('canalv2-v020')   // exact: the repair round stays out, and so does the pod in no round
  await expect(count).toHaveText('1 of 3')
  await expect(podCard(page, dev.name)).toBeVisible()
  await expect(podCard(page, batch.name)).toHaveCount(0)
  await expect(podCard(page, other.name)).toHaveCount(0)
  await expect(page.getByTestId('pods-select-toggle')).toBeDisabled()   // the only stopped pod is hidden

  await filter.fill('v020')   // a part of a name: both rounds
  await expect(count).toHaveText('2 of 3')
  await expect(podCard(page, batch.name)).toBeVisible()

  await page.getByTestId('pods-select-toggle').click()
  await page.getByTestId('pods-select-all').click()
  await expect(page.getByTestId('pods-select-count')).toContainText('1 of 1')
  await filter.fill('canalv2-v020')   // the picked pod leaves the screen, so it leaves the selection
  await expect(page.getByTestId('pods-select-count')).toContainText('0 of 0')
  await expect(page.getByTestId('pods-delete-selected')).toBeDisabled()

  await filter.fill('nothing-here')
  await expect(page.getByTestId('pods-empty')).toHaveText(t('dashboard.filterNone', { q: 'nothing-here' }))
  await page.getByTestId('pods-round-filter-clear').click()
  await expect(count).toHaveText('3')
})

test('the grouping switches are on a second row that is closed until opened, and the choice is remembered', async ({ page }) => {
  await page.goto('/')
  const row = page.getByTestId('pods-view-row'), btn = page.getByTestId('pods-view-toggle')
  await expect(row).toBeHidden()
  await btn.click()
  await expect(row).toBeVisible()
  await expect(row.getByTestId('pods-round-toggle')).toBeVisible()
  await expect(row.getByTestId('pods-group-toggle')).toBeVisible()
  await page.reload()
  await expect(row).toBeVisible()
  await btn.click()
  await expect(row).toBeHidden()
})

test('numbered runs of one name are one stack; a click opens a window with those pods, and Stack Pod Runs turns it off', async ({ page, api }) => {
  const [dev, batch, other] = api.state.pods
  Object.assign(dev, { name: 'queue-canalv2-v020-1', round: 'canalv2-v020' })
  Object.assign(batch, { name: 'queue-canalv2-v020-2', round: 'canalv2-v020' })
  Object.assign(other, { name: 'ComfyUI-Solo', round: 'canalv2-v020' })
  await page.goto('/')
  const stack = page.getByTestId('pod-stack')
  await expect(stack).toHaveCount(1)
  await expect(stack.getByTestId('pod-stack-name')).toHaveText('queue-canalv2-v020')
  await expect(podCard(page, 'queue-canalv2-v020-1')).toHaveCount(0)
  await expect(podCard(page, 'ComfyUI-Solo')).toHaveCount(1)
  await stack.getByTestId('pod-stack-open').click()
  await expect(page.getByTestId('pod-stack-list').getByTestId('pod-drag')).toHaveCount(2)
  const modal = page.getByRole('dialog')
  await modal.getByRole('button', { name: 'Close' }).click()
  await expect(modal).toHaveCount(0)
  await page.getByTestId('pods-view-toggle').click()
  await page.getByTestId('pods-stack-toggle').click()
  await expect(stack).toHaveCount(0)
  await expect(podCard(page, 'queue-canalv2-v020-1')).toHaveCount(1)
})

test('a stack has Outputs, Logs and Delete for the pods in it', async ({ page, api }) => {
  const [dev, batch] = api.state.pods
  Object.assign(dev, { name: 'queue-canalv2-v020-1', round: 'canalv2-v020' })
  Object.assign(batch, { name: 'queue-canalv2-v020-2', round: 'canalv2-v020' })
  await page.goto('/')
  const stack = page.getByTestId('pod-stack')
  await stack.getByTestId('pod-stack-outputs').click()
  await expect(page.getByTestId('pod-outputs-modal')).toBeVisible()
  await page.getByTestId('pod-outputs-modal').getByRole('button', { name: 'Close' }).first().click()
  await expect(page.getByTestId('pod-outputs-modal')).toHaveCount(0)
  await stack.getByTestId('pod-stack-logs').click()
  await expect(page.getByTestId('pod-stack-logs-modal').getByTestId('activity-pod-check').and(page.locator(':checked'))).toHaveCount(2)
  await expect(page.getByTestId('pod-stack-logs-modal').getByTestId('activity-pod')).toHaveCount(2)   // the group's pods only
  await expect.poll(() => api.state.mergedAsked?.[0]?.pod_ids?.length).toBe(2)   // read without the Activity window being open
  await page.getByTestId('pod-stack-logs-modal').getByRole('button', { name: 'Close' }).first().click()
  await stack.getByTestId('pod-stack-delete').click()
  await expect(page.getByRole('dialog')).toContainText('queue-canalv2-v020-2')
})

test('a stack\'s Outputs starts at the group\'s folder (the round), not in the shot one of its pods ran', async ({ page, api }) => {
  const [dev, batch] = api.state.pods
  Object.assign(dev, { name: 'queue-canalv2-v020-1', round: 'canalv2-v020', shot: 'archival-084' })
  Object.assign(batch, { name: 'queue-canalv2-v020-2', round: 'canalv2-v020', shot: 'archival-080', status: 'stopped', web_ui_url: null, uptime_seconds: null })
  api.state.s3Outputs = { files: [{ key: 'canalv2-v020/archival-084/a/a.png', bytes: 10, modified: '2026-12-12T08:00:00' }, { key: 'canalv2-v020/archival-080/b/b.png', bytes: 10, modified: '2026-12-12T09:00:00' }] }
  await page.goto('/')
  await page.getByTestId('pod-stack').getByTestId('pod-stack-outputs').click()
  await expect(page.getByTestId('pod-outputs-modal')).toBeVisible()
  await expect.poll(() => (api.state.outputCalls || []).filter((c) => c.source === 'volume-s3' && !c.all).length).toBeGreaterThan(0)
  const first = api.state.outputCalls.find((c) => c.source === 'volume-s3' && !c.all)
  expect(first.shot || '').toBe('')   // no shot: the core starts at the round's folder
  expect(first.round).toBe('canalv2-v020')
})

test('a stack looks like a pod card and its icon drags every pod in it to another round', async ({ page, api }) => {
  const [dev, batch, other] = api.state.pods
  Object.assign(dev, { name: 'queue-x-1', round: 'round-a' })
  Object.assign(batch, { name: 'queue-x-2', round: 'round-a' })
  Object.assign(other, { name: 'ComfyUI-Solo', round: 'round-b' })
  await page.setViewportSize({ width: 1280, height: 1400 })   // the drop target must be on screen: a scroll mid-drag would pick up another handle
  await page.goto('/')
  const stack = page.getByTestId('pod-stack')
  await expect(stack.getByTestId('pod-stack-round')).toHaveText('round-a')
  await expect(stack.getByTestId('pod-stack-uptime')).toBeVisible()
  await stack.getByTestId('pod-stack-handle').dragTo(page.locator('[data-testid="round-section"][data-round="round-b"]').getByTestId('round-toggle'))
  await expect(page.getByTestId('confirm-message')).toContainText('Move the 2 pods of queue-x to round-b?')
})
