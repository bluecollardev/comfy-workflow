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
const modalOf = (page) => page.locator('.modal.show', { hasText: t('volumes.title') })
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

  test('the plates switch is the plates folder\'s own Sync switch: an unsaved change the window\'s one Save writes to sync_folders.plates, leaving the ComfyUI-Shared lists alone', async ({ page, api }) => {
    state(api)
    const card = await localPc(page)
    const d = modalOf(page), save = d.getByTestId('volumes-save')
    const sw = plates(card).getByTestId('local-plates-switch')
    await expect(save).toBeDisabled()
    await expect(sw).not.toBeChecked()   // off until it is turned on
    await sw.check()
    await expect(sw).toBeChecked()
    await expect(d.getByTestId('volumes-unsaved')).toBeVisible()
    await expect(save).toBeEnabled()   // the window's Save lights up
    expect(api.state.mountPuts || []).toHaveLength(0)   // and nothing is written before it is pressed
    expect(api.state.mounts.config.sync_folders?.plates).toBeUndefined()
    await save.click()
    await expect(d.getByTestId('volumes-saved')).toBeVisible()
    await expect(save).toBeDisabled()
    expect(api.state.mounts.config.sync_folders).toMatchObject({ plates: true })
    expect(api.state.mounts.config.sync_shared).toEqual(['input', 'models', 'node-packs', 'workflows'])   // the Up list did not change
    expect(api.state.mounts.config.folders).toMatchObject({ 'comfy-shared': SHARED, plates: '' })   // and the mapping was put back as it was: no Plates folder made up
    await expect(sw).toBeChecked()
    await sw.uncheck(); await expect(save).toBeEnabled()
    await save.click(); await expect(d.getByTestId('volumes-saved')).toBeVisible()
    expect(api.state.mounts.config.sync_folders.plates).toBe(false)
  })

  test('a plates switch put back where it was is not a change; a plates choice in the Up list (sync_shared) survives the Save', async ({ page, api }) => {
    state(api)
    api.state.mounts.config.sync_shared = ['input', 'models', 'node-packs', 'plates']   // plates is a choice of the lists since 1.11.20
    const card = await localPc(page)
    const d = modalOf(page), save = d.getByTestId('volumes-save'), sw = plates(card).getByTestId('local-plates-switch')
    await sw.check(); await expect(save).toBeEnabled()
    await sw.uncheck(); await expect(save).toBeDisabled()
    await expect(d.getByTestId('volumes-unsaved')).toHaveCount(0)
    await sw.check()
    await card.locator('[data-testid="local-shared-folder"][data-key="output"]').getByTestId('local-shared-switch').check()   // one Save for both
    await save.click(); await expect(d.getByTestId('volumes-saved')).toBeVisible()
    expect(api.state.mounts.config.sync_folders).toMatchObject({ plates: true })
    expect(api.state.mounts.config.sync_shared).toEqual(expect.arrayContaining(['input', 'models', 'node-packs', 'output', 'plates']))
  })

  test('the five ComfyUI-Shared switches still write the Up list, through the window\'s Save, and do not touch the plates switch', async ({ page, api }) => {
    state(api)
    const card = await localPc(page)
    const d = modalOf(page)
    await card.locator('[data-testid="local-shared-folder"][data-key="models"]').getByTestId('local-shared-switch').uncheck()
    await expect(d.getByTestId('volumes-save')).toBeEnabled()
    await d.getByTestId('volumes-save').click(); await expect(d.getByTestId('volumes-saved')).toBeVisible()
    expect(api.state.mounts.config.sync_shared).toEqual(['input', 'node-packs', 'workflows'])
    expect(api.state.mounts.config.sync_folders?.plates).toBeUndefined()
  })

  test('with neither mapped the plates switch is disabled and cannot make a change', async ({ page, api }) => {
    state(api, { shared: '' })
    const card = await localPc(page)
    await expect(plates(card).getByTestId('local-plates-switch')).toBeDisabled()
    await expect(modalOf(page).getByTestId('volumes-save')).toBeDisabled()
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
