import { test, expect, openVolumes } from './fixtures'
import { t } from './i18n'

// Lucas, 2026-12-12: "i have changed toggles but cannot save ... make sure there is a single save button". The Local PC card's folder switches saved on their own, so the window's
// Save stayed disabled and nothing said what had happened. They are now unsaved changes like the rest of the window, written by its one Save.
const SHARED = '/Users/me/ComfyUI-Shared'
const modalOf = (page) => page.locator('.modal.show', { hasText: t('volumes.title') })
const setup = (api) => {
  api.state.mounts.config.folders['comfy-shared'] = SHARED
  api.state.mounts.config.sync_shared = ['input', 'models', 'node-packs', 'plates']   // plates is a choice of the lists since 1.11.20: a save of this card must keep it
}
const sw = (d, key) => d.locator(`[data-testid="local-shared-folder"][data-key="${key}"]`).getByTestId('local-shared-switch')

test('a folder switch is an unsaved change: the window\'s Save lights up, writes it, and keeps every other choice (node-packs, plates)', async ({ page, api }) => {
  setup(api)
  await page.goto('/'); await openVolumes(page)
  const d = modalOf(page)
  await expect(d.getByTestId('volumes-save')).toBeDisabled()
  await expect(sw(d, 'output')).not.toBeChecked()
  await sw(d, 'output').click()
  await expect(d.getByTestId('volumes-unsaved')).toBeVisible()
  await expect(d.getByTestId('volumes-save')).toBeEnabled()
  expect(api.state.mounts.config.sync_shared).not.toContain('output')   // nothing is written before Save
  await d.getByTestId('volumes-save').click()
  await expect(d.getByTestId('volumes-saved')).toBeVisible()
  await expect(d.getByTestId('volumes-save')).toBeDisabled()
  expect(api.state.mounts.config.sync_shared).toEqual(expect.arrayContaining(['input', 'models', 'node-packs', 'output', 'plates']))
  await expect(sw(d, 'output')).toBeChecked()
})

test('a switch put back where it was is not a change, and Local PC\'s folder switches (the folder rows too) go through the same Save', async ({ page, api }) => {
  setup(api)
  await page.goto('/'); await openVolumes(page)
  const d = modalOf(page)
  await sw(d, 'models').click(); await expect(d.getByTestId('volumes-save')).toBeEnabled()
  await sw(d, 'models').click(); await expect(d.getByTestId('volumes-save')).toBeDisabled()
  await expect(d.getByTestId('volumes-unsaved')).toHaveCount(0)
  const row = d.locator('[data-testid="local-folder"][data-key="comfy-shared"]').getByTestId('local-folder-switch')
  await row.click()
  await expect(d.getByTestId('volumes-save')).toBeEnabled()
  expect(api.state.mounts.config.sync_folders?.['comfy-shared']).not.toBe(false)
  await d.getByTestId('volumes-save').click()
  await expect(d.getByTestId('volumes-saved')).toBeVisible()
  expect(api.state.mounts.config.sync_folders['comfy-shared']).toBe(false)
})

test('the Network Volumes window has one Save button', async ({ page, api }) => {
  setup(api)
  await page.goto('/'); await openVolumes(page)
  await expect(modalOf(page).getByRole('button', { name: t('volumes.save'), exact: true })).toHaveCount(1)
})

test('each of the two plates switches is an unsaved change of its own that the one Save writes (docs/ADR-095 amendment 2026-12-13): the Plates folder (off until ticked) and the plates inside ComfyUI-Shared (on until unticked)', async ({ page, api }) => {
  setup(api)
  api.state.mounts.config.folders.plates = '/Volumes/Client/plates'; api.state.mounts.platesThere = true
  await page.goto('/'); await openVolumes(page)
  const d = modalOf(page), save = d.getByTestId('volumes-save')
  const mine = d.locator('[data-testid="local-folder"][data-key="plates"]').getByTestId('local-folder-switch')
  const inside = d.locator('[data-testid="local-shared-folder"][data-key="plates"]').getByTestId('local-shared-plates-switch')
  await expect(mine).not.toBeChecked(); await expect(inside).toBeChecked(); await expect(save).toBeDisabled()
  await mine.click(); await expect(save).toBeEnabled(); await mine.click(); await expect(save).toBeDisabled()   // each put back is not a change
  await inside.click(); await expect(save).toBeEnabled(); await inside.click(); await expect(save).toBeDisabled()
  await mine.click(); await inside.click()
  await save.click(); await expect(d.getByTestId('volumes-saved')).toBeVisible(); await expect(save).toBeDisabled()
  expect(api.state.mounts.config.sync_folders).toMatchObject({ plates: true, 'comfy-shared/plates': false })
  expect(api.state.mounts.config.sync_shared).toEqual(expect.arrayContaining(['input', 'models', 'node-packs', 'plates']))   // the lists were not touched
})
