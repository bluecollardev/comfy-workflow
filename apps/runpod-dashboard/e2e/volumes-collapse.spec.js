import { test, expect, modal } from './fixtures'
import { t } from './i18n'

const openVolumes = async (page) => {
  await page.getByTestId('open-shared').click()
  await page.getByTestId('shared-volumes').click()
  const dialog = modal(page, t('volumes.title'))
  await expect(dialog).toBeVisible()
  return dialog
}

test('Collapse All leaves each row its name and facts; Expand All and the row chevron bring the rest back; it is remembered', async ({ page }) => {
  await page.goto('/')
  let dialog = await openVolumes(page)
  const first = dialog.locator('[data-testid="volume"][data-id="vol1"]'), local = dialog.getByTestId('volume-local')
  await expect(first.getByTestId('volume-sync-rules')).toBeVisible()
  await expect(dialog.getByTestId('volumes-expand-all')).toBeDisabled()
  await dialog.getByTestId('volumes-collapse-all').click()
  await expect(first.getByTestId('volume-name')).toBeVisible()
  await expect(first.getByTestId('volume-facts')).toBeVisible()
  await expect(first.getByTestId('volume-pods')).toBeHidden()
  await expect(first.getByTestId('volume-sync-rules')).toBeHidden()
  await expect(local.getByTestId('local-sync-rules')).toBeHidden()
  await expect(dialog.locator('[data-testid="volume-sync-rules"]:visible, [data-testid="local-sync-rules"]:visible, [data-testid="bh-publishing"]:visible')).toHaveCount(0)
  await expect(dialog.getByTestId('volumes-collapse-all')).toBeDisabled()
  await first.getByTestId('volume-toggle').click()   // one row on its own
  await expect(first.getByTestId('volume-sync-rules')).toBeVisible()
  await expect(local.getByTestId('local-sync-rules')).toBeHidden()
  await first.getByTestId('volume-toggle').click()
  await page.reload()
  dialog = await openVolumes(page)
  await expect(dialog.getByTestId('volume-local').getByTestId('local-sync-rules')).toBeHidden()
  await dialog.getByTestId('volumes-expand-all').click()
  await expect(dialog.getByTestId('volume-local').getByTestId('local-sync-rules')).toBeVisible()
  await expect(dialog.locator('[data-testid="volume"][data-id="vol1"]').getByTestId('volume-pods')).toBeVisible()
})
