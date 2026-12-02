import { test, expect, modal } from './fixtures'
import { t } from './i18n'

test('volume Browse: a folder under comfy-shared is saved to the same place on this PC, over S3', async ({ page, api }) => {
  api.state.settings.s3_keys_set = true
  await page.goto('/')
  await page.getByTestId('open-shared').click()
  await page.getByTestId('shared-volumes').click()
  await modal(page, t('volumes.title')).locator('[data-testid="volume"][data-id="vol1"]').getByTestId('volume-browse').click()
  const m = page.getByTestId('volume-files-modal')
  await m.getByTestId('volume-files-start').click()
  await expect(m.getByTestId('volume-files-row').first()).toBeVisible()
  await m.getByTestId('volume-files-expand').click()
  const save = m.getByTestId('volume-files-save').first()
  await expect(save).toBeVisible()
  await save.click()
  await expect(m.getByTestId('bucket-download-plan')).toBeVisible()
  const plan = (api.state.sourcesync.calls || []).find((c) => c.plan).plan
  expect(plan.source).toEqual({ type: 'volume', volume_id: 'vol1' })
  expect(plan.prefix).toMatch(/^comfy-shared\/.+\/$/)
  await m.getByTestId('bucket-download-start').click()
  await expect(m.getByTestId('bucket-download-job')).toHaveAttribute('data-state', 'done')
})
