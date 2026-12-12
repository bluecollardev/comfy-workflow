import { test, expect, openVolumes, cfgTab } from './fixtures'
import { t } from './i18n'

// The plates are a member of the ComfyUI-Shared group on the Local PC card (docs/ADR-095 amendment 2026-12-12): the sixth entry after input, models, node-packs, output and workflows.
// Where they are comes from the core (mounts.platesFolder, faked in e2e/fixtures.js mountsPayload): the Plates folder mapped in Default Configuration when there is one, else ComfyUI-Shared/plates.
const SHARED = '/Users/me/ComfyUI-Shared'
const state = (api, { shared = SHARED, plates = '', there = false } = {}) => {
  api.state.mounts.config.folders['comfy-shared'] = shared; api.state.mounts.config.folders.plates = plates; api.state.mounts.platesThere = there
  api.state.fsVolumes = [{ name: 'Macintosh HD', path: '/Users/me', link: false, size_bytes: 5e11, free_bytes: 2.5e11, readable: true }]
}
const localPc = async (page) => { await page.goto('/'); await openVolumes(page); return page.getByTestId('volume-local').getByTestId('local-folders') }
const plates = (card) => card.locator('[data-testid="local-shared-folder"][data-key="plates"]')
const configModal = (page) => page.locator('.modal.show', { has: page.getByTestId('config-modal') })

test.describe('Local PC card: plates inside the ComfyUI-Shared group', () => {
  test('plates are the sixth entry of the group, once, at ComfyUI-Shared/plates when no Plates folder is mapped', async ({ page, api }) => {
    state(api)
    const card = await localPc(page)
    await expect(card.getByTestId('local-shared-folders').getByTestId('local-shared-folder')).toHaveCount(6)
    const keys = await card.getByTestId('local-shared-folders').getByTestId('local-shared-folder').evaluateAll((els) => els.map((e) => e.dataset.key))
    expect(keys).toEqual(['input', 'models', 'node-packs', 'output', 'workflows', 'plates'])
    await expect(card.locator('[data-testid="local-folder"][data-key="plates"]')).toHaveCount(0)   // no second Plates row at the top level
    await expect(card.getByText(t('volumes.folderPlates'), { exact: true })).toHaveCount(0)
    const row = plates(card)
    await expect(row).toContainText('plates')
    await expect(row.getByTestId('local-plates-path')).toHaveText(`${SHARED}/plates`)   // ComfyUI-Shared's, nothing mapped for it
    await expect(row.getByTestId('local-plates-custom')).toHaveCount(0)
    await expect(row.getByTestId('local-plates-notmapped')).toHaveCount(0)
    await expect(row.getByTestId('local-plates-switch')).toBeEnabled()
    await expect(row.getByTestId('local-plates-yes')).toHaveText('client material: ticking Plates in the Sync window is the yes')
    await expect(row.getByTestId('local-plates-yes')).toHaveText(t('volumes.platesNeedYes'))
  })

  test('the folder that is not there yet says so; once it is there the note goes', async ({ page, api }) => {
    state(api, { there: false })
    let card = await localPc(page)
    await expect(plates(card).getByTestId('local-plates-absent')).toHaveText(t('volumes.platesNotThere'))
    state(api, { there: true })
    card = await localPc(page)
    await expect(plates(card).getByTestId('local-plates-absent')).toHaveCount(0)
  })

  test('a Plates folder mapped in Default Configuration is shown as a custom folder, and ComfyUI-Shared/plates is not', async ({ page, api }) => {
    state(api, { plates: '/Volumes/Client/plates' })
    const card = await localPc(page)
    const row = plates(card)
    await expect(row.getByTestId('local-plates-path')).toHaveText('/Volumes/Client/plates')
    await expect(row.getByTestId('local-plates-custom')).toHaveText(`(${t('volumes.platesCustomFolder')})`)
    await expect(row).not.toContainText(`${SHARED}/plates`)
    await expect(card.locator('[data-testid="local-folder"][data-key="plates"]')).toHaveCount(0)
  })

  test('with neither mapped it says where to map, and the switch is off and disabled', async ({ page, api }) => {
    state(api, { shared: '' })
    const card = await localPc(page)
    const row = plates(card)
    await expect(row.getByTestId('local-plates-notmapped')).toHaveText('Not mapped: set it in Default Configuration > Folders')
    await expect(row.getByTestId('local-plates-notmapped')).toHaveText(t('volumes.localNotMapped'))
    await expect(row.getByTestId('local-plates-path')).toHaveCount(0)
    await expect(row.getByTestId('local-plates-switch')).toBeDisabled()
    await expect(card.getByTestId('local-shared-folders').getByTestId('local-shared-folder')).toHaveCount(6)   // the group is still there, with its sixth entry
  })

  test('the plates switch is the plates folder\'s own Sync switch: it saves sync_folders.plates and leaves the ComfyUI-Shared lists alone', async ({ page, api }) => {
    state(api)
    const card = await localPc(page)
    const sw = plates(card).getByTestId('local-plates-switch')
    await expect(sw).not.toBeChecked()   // off until it is turned on
    await sw.check()
    await expect.poll(() => (api.state.mountPuts || []).length).toBeGreaterThan(0)
    const put = api.state.mountPuts.at(-1)
    expect(put.sync_folders).toMatchObject({ plates: true })
    expect(put.sync_shared).toEqual(['input', 'models', 'node-packs', 'workflows'])   // the Up list did not change
    expect(put.folders).toMatchObject({ 'comfy-shared': SHARED, plates: '' })   // and the mapping was put back as it was: no Plates folder made up
    await expect(sw).toBeChecked()
    await sw.uncheck()
    await expect.poll(() => api.state.mountPuts.at(-1).sync_folders.plates).toBe(false)
  })

  test('the five ComfyUI-Shared switches still write the Up list', async ({ page, api }) => {
    state(api)
    const card = await localPc(page)
    await card.locator('[data-testid="local-shared-folder"][data-key="models"]').getByTestId('local-shared-switch').uncheck()
    await expect.poll(() => (api.state.mountPuts || []).length).toBeGreaterThan(0)
    expect(api.state.mountPuts.at(-1).sync_shared).toEqual(['input', 'node-packs', 'workflows'])
    expect(api.state.mountPuts.at(-1).sync_folders?.plates).toBeUndefined()
  })
})

test.describe('Default Configuration > Folders: the Plates row is the override', () => {
  test('its help says it is only needed for another drive or folder, and the empty field names ComfyUI-Shared/plates', async ({ page, api }) => {
    state(api)
    await page.goto('/')
    await page.getByTestId('open-config').click()
    const dialog = configModal(page)
    await expect(dialog).toBeVisible()
    await cfgTab(dialog, 'folders')
    const row = dialog.getByTestId('folder-row-plates')
    await expect(row.getByTestId('folder-plates-help')).toHaveText(t('config.platesHelp'))
    await expect(row.getByTestId('folder-plates-help')).toContainText('Only needed when the plates live on another drive or folder')
    await expect(row.getByTestId('folder-plates-help')).toContainText('ComfyUI-Shared/plates')
    await expect(row.getByTestId('folder-local')).toHaveValue('')   // an override: empty means the default
    await expect(row.getByTestId('folder-local')).toHaveAttribute('placeholder', `${SHARED}/plates (default)`)
    await expect(dialog.getByTestId('folder-row-project').getByTestId('folder-plates-help')).toHaveCount(0)   // only the Plates row says it
    await expect(dialog.getByTestId('folder-row-comfy-shared').getByTestId('folder-plates-help')).toHaveCount(0)
    await expect(row.getByTestId('folder-pod-path')).toHaveValue('/workspace/plates')   // the pod's side does not change
  })

  test('with ComfyUI-Shared not mapped the empty field says not mapped; typing a folder maps the override', async ({ page, api }) => {
    state(api, { shared: '' })
    await page.goto('/')
    await page.getByTestId('open-config').click()
    const dialog = configModal(page)
    await cfgTab(dialog, 'folders')
    const row = dialog.getByTestId('folder-row-plates')
    await expect(row.getByTestId('folder-local')).toHaveAttribute('placeholder', t('config.notMapped'))
    await row.getByTestId('folder-local').fill('/Volumes/Client/plates')
    await dialog.getByTestId('config-save').click()
    await expect.poll(() => (api.state.mountPuts || []).length).toBeGreaterThan(0)
    expect(api.state.mountPuts.at(-1).folders.plates).toBe('/Volumes/Client/plates')
  })
})
