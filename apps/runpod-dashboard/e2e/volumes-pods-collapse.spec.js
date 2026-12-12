import { test, expect, modal } from './fixtures'
import { t } from './i18n'

// The Attached To list in the Network Volumes window (Lucas, 2026-12-12: "it's a lot", 87 pods on one volume): a long list starts folded to its summary and the pods
// that are running or starting; Show All Pods lists the stopped ones too. A short list (up to three) is shown as it is. Deleted pods are not in RunPod's answer, so they are not listed.
const openVolumes = async (page) => {
  await page.getByTestId('open-shared').click()
  await page.getByTestId('shared-volumes').click()
  const dialog = modal(page, t('volumes.title'))
  await expect(dialog).toBeVisible()
  return dialog
}
const many = (n, running) => Array.from({ length: n }, (_, i) => ({ id: `pod-${String(i).padStart(8, '0')}`, name: `queue-nf-v030-production_20261207-${i + 1}`, status: i < running ? 'running' : 'stopped', via: 'runpod' }))

test('a long Attached To list starts folded: a summary and the pods that are on; Show All Pods lists the rest, Hide Stopped Pods folds it again', async ({ page, api }) => {
  api.state.volumes.vol1.pods = many(87, 2)
  await page.goto('/')
  const dialog = await openVolumes(page)
  const v1 = dialog.locator('[data-testid="volume"][data-id="vol1"]')
  await expect(v1.getByTestId('volume-pods-summary')).toHaveText(t('volumes.podsSummary', { n: 87, active: 2, stopped: 85 }))
  await expect(v1.getByTestId('volume-pod')).toHaveCount(2)                                        // only the running ones
  await expect(v1.getByTestId('volume-pods-toggle')).toHaveText(t('volumes.showPods'))
  await expect(v1.getByTestId('volume-pods-toggle')).toHaveAttribute('aria-expanded', 'false')
  await v1.getByTestId('volume-pods-toggle').click()
  await expect(v1.getByTestId('volume-pod')).toHaveCount(87)
  await expect(v1.getByTestId('volume-pods-toggle')).toHaveText(t('volumes.hidePods'))
  await expect(v1.getByTestId('volume-pods-toggle')).toHaveAttribute('aria-expanded', 'true')
  await v1.getByTestId('volume-pods-toggle').click()
  await expect(v1.getByTestId('volume-pod')).toHaveCount(2)
  const v2 = dialog.locator('[data-testid="volume"][data-id="vol2"]')
  await expect(v2.getByTestId('volume-pods-toggle')).toHaveCount(0)                                // another volume's list is its own
})

test('a short list (three pods or fewer) is shown whole, with no summary and no toggle', async ({ page, api }) => {
  api.state.volumes.vol1.pods = many(3, 0)
  await page.goto('/')
  const dialog = await openVolumes(page)
  const v1 = dialog.locator('[data-testid="volume"][data-id="vol1"]')
  await expect(v1.getByTestId('volume-pod')).toHaveCount(3)
  await expect(v1.getByTestId('volume-pods-summary')).toHaveCount(0)
  await expect(v1.getByTestId('volume-pods-toggle')).toHaveCount(0)
})

test('a long list with no pod on shows the summary and none of the stopped ones until opened', async ({ page, api }) => {
  api.state.volumes.vol1.pods = many(10, 0)
  await page.goto('/')
  const dialog = await openVolumes(page)
  const v1 = dialog.locator('[data-testid="volume"][data-id="vol1"]')
  await expect(v1.getByTestId('volume-pods-summary')).toHaveText(t('volumes.podsSummary', { n: 10, active: 0, stopped: 10 }))
  await expect(v1.getByTestId('volume-pod')).toHaveCount(0)
  await v1.getByTestId('volume-pods-toggle').click()
  await expect(v1.getByTestId('volume-pod')).toHaveCount(10)
})
