import { test, expect, modal, cfgTab, touchConfig } from './fixtures'
import { t } from './i18n'

// Default Configuration > Clear Depth Working Passes After a Run (docs/ADR-098), against the fake API.
const openConfig = async (page) => {
  await page.getByTestId('open-config').click()
  const dialog = modal(page, t('config.title'))
  await cfgTab(dialog, 'volume')
  await expect(dialog.getByTestId('cfg-pull-any-card')).toBeVisible()
  return dialog
}
const toggle = (dialog) => dialog.getByTestId('cfg-clear-depth')   // the input itself
const puts = (api) => api.calls.filter((c) => c.method === 'PUT' && c.path === '/depth-cleanup')

test.describe('Clear Depth Working Passes After a Run', () => {
  test('is off by default, and a Save that leaves it alone does not write it', async ({ page, api }) => {
    await page.goto('/')
    const dialog = await openConfig(page)
    await expect(dialog.getByRole('checkbox', { name: t('config.clearDepth') })).toBeVisible()
    await expect(toggle(dialog)).not.toBeChecked()
    await expect(dialog.getByTestId('config-save')).toBeDisabled()
    await touchConfig(dialog); await dialog.getByTestId('config-save').click()
    await expect(dialog).toBeHidden()
    expect(puts(api)).toEqual([])
  })

  test('turning it on is saved on Save, on its own, and shows again; turning it off too', async ({ page, api }) => {
    await page.goto('/')
    let dialog = await openConfig(page)
    await toggle(dialog).check()
    expect(puts(api)).toEqual([])   // nothing before Save
    await dialog.getByTestId('config-save').click()
    await expect(dialog).toBeHidden()
    expect(puts(api).map((c) => c.body)).toEqual([{ enabled: true }])
    await expect(page.getByTestId('toast').filter({ hasText: t('config.clearDepthSection') })).toBeVisible()
    // never part of the configuration that is saved whole
    for (const c of api.calls.filter((x) => x.method === 'PUT' && x.path === '/mounts')) expect(JSON.stringify(c.body)).not.toMatch(/depth/i)

    dialog = await openConfig(page)
    await expect(toggle(dialog)).toBeChecked()
    await toggle(dialog).uncheck()
    await dialog.getByTestId('config-save').click()
    await expect(dialog).toBeHidden()
    expect(puts(api).map((c) => c.body)).toEqual([{ enabled: true }, { enabled: false }])
  })

  test('Close without Save changes nothing', async ({ page, api }) => {
    await page.goto('/')
    let dialog = await openConfig(page)
    await toggle(dialog).check()
    await dialog.getByTestId('config-close').click()
    await expect(dialog).toBeHidden()
    dialog = await openConfig(page)
    await expect(toggle(dialog)).not.toBeChecked()
    expect(puts(api)).toEqual([])
  })

  test('a refused save is said and the window stays open', async ({ page, api }) => {
    api.state.failures['PUT /depth-cleanup'] = 'The setting could not be written'
    await page.goto('/')
    const dialog = await openConfig(page)
    await toggle(dialog).check()
    await dialog.getByTestId('config-save').click()
    await expect(dialog.getByTestId('config-error')).toContainText('The setting could not be written')
    await expect(dialog).toBeVisible()
  })

  test('is not offered when the setting cannot be read', async ({ page, api }) => {
    api.state.failures['GET /depth-cleanup'] = 'not here'
    await page.goto('/')
    const dialog = await openConfig(page)
    await expect(dialog.getByTestId('cfg-clear-depth')).toHaveCount(0)
  })
})
