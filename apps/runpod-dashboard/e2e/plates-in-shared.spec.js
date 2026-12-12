import { test, expect, openVolumes, cfgTab } from './fixtures'
import { t } from './i18n'

// The plates on the Local PC card (docs/ADR-095 amendment 2026-12-13): TWO items that never hide each other.
//  - the Plates folder mapped in Default Configuration (plates on another drive or folder): its own row after Project, always listed, client material, its own switch (sync_folders.plates);
//  - the plates INSIDE ComfyUI-Shared (its plates folder, and the plates folders of rounds and shots): the sixth entry of the ComfyUI-Shared group, own path, own switch (sync_folders['comfy-shared/plates']).
// Where they are comes from the core (mounts.platesSources and the payload's `plates_in_shared`, faked in e2e/fixtures.js mountsPayload).
const SHARED = '/Users/me/ComfyUI-Shared'
const state = (api, { shared = SHARED, plates = '', there = false, gone = false, rounds = 0 } = {}) => {
  api.state.mounts.config.folders['comfy-shared'] = shared; api.state.mounts.config.folders.plates = plates
  api.state.mounts.platesThere = there; api.state.mounts.platesFolderGone = gone; api.state.mounts.platesInRounds = rounds
  api.state.fsVolumes = [{ name: 'Macintosh HD', path: '/Users/me', link: false, size_bytes: 5e11, free_bytes: 2.5e11, readable: true }]
}
const localPc = async (page) => { await page.goto('/'); await openVolumes(page); return page.getByTestId('volume-local').getByTestId('local-folders') }
const custom = (card) => card.locator('[data-testid="local-folder"][data-key="plates"]')           // the Plates folder: a row of its own
const inShared = (card) => card.locator('[data-testid="local-shared-folder"][data-key="plates"]')   // the plates inside ComfyUI-Shared: the group's sixth entry
const modalOf = (page) => page.locator('.modal.show', { hasText: t('volumes.title') })
const configModal = (page) => page.locator('.modal.show', { has: page.getByTestId('config-modal') })
const keys = (loc) => loc.evaluateAll((els) => els.map((e) => e.dataset.key))

test.describe('Local PC card: the two plates items', () => {
  test('the order is Project, Plates, ComfyUI-Shared; the group has six entries and the plates are the last', async ({ page, api }) => {
    state(api, { plates: '/Volumes/Client/plates' })
    const card = await localPc(page)
    expect(await keys(card.getByTestId('local-folder'))).toEqual(['project', 'plates', 'comfy-shared'])
    expect(await keys(card.getByTestId('local-shared-folders').getByTestId('local-shared-folder'))).toEqual(['input', 'models', 'node-packs', 'output', 'workflows', 'plates'])
    // top to bottom on the screen as well
    const y = async (loc) => (await loc.boundingBox()).y
    expect(await y(card.locator('[data-testid="local-folder"][data-key="project"]'))).toBeLessThan(await y(custom(card)))
    expect(await y(custom(card))).toBeLessThan(await y(card.locator('[data-testid="local-folder"][data-key="comfy-shared"]')))
    expect(await y(card.locator('[data-testid="local-folder"][data-key="comfy-shared"]'))).toBeLessThan(await y(inShared(card)))
  })

  test('the Plates folder row is always listed: unmapped it says where to map it, with the switch off, and the yes it needs', async ({ page, api }) => {
    state(api)
    const card = await localPc(page)
    const row = custom(card)
    await expect(row).toHaveCount(1)
    await expect(row.locator('label')).toHaveText(t('volumes.folderPlates'))   // Title Case, like Project
    await expect(row.getByTestId('local-plates-notmapped')).toHaveText('Not mapped: set it in Default Configuration > Folders')
    await expect(row.getByTestId('local-plates-notmapped')).toHaveText(t('volumes.localNotMapped'))
    await expect(row.getByTestId('local-plates-path')).toHaveCount(0)
    await expect(row.getByTestId('local-folder-switch')).not.toBeChecked()
    await expect(row.getByTestId('local-folder-switch')).toBeEnabled()   // there is nothing to turn on yet, but it can be pressed: it takes you to the field (the next test)
    await expect(row.getByTestId('local-plates-yes')).toHaveText('client material: ticking Plates in the Sync window is the yes')
    await expect(row.getByTestId('local-plates-yes')).toHaveText(t('volumes.platesNeedYes'))
  })

  test('pressing the unmapped Plates switch, or Map It, opens Default Configuration on the Folders tab with the Plates path in view and focused; the switch stays off', async ({ page, api }) => {
    state(api)
    const card = await localPc(page)
    const row = custom(card)
    await expect(row.getByTestId('local-plates-map')).toHaveText(t('volumes.platesMap'))
    await row.getByTestId('local-folder-switch').click()
    await expect(row.getByTestId('local-folder-switch')).not.toBeChecked()
    const cfg = configModal(page)
    await expect(cfg).toBeVisible()
    await expect(cfg.locator('#cfg-folder-plates')).toBeFocused()
    await expect(cfg.locator('[data-section="folders"]')).toBeVisible()
    await cfg.locator('.btn-close').click()
    await expect(configModal(page)).toHaveCount(0)
    await expect(modalOf(page)).toBeVisible()   // the Network volumes window is still there underneath
    await row.getByTestId('local-plates-map').click()
    await expect(configModal(page).locator('#cfg-folder-plates')).toBeFocused()
  })

  test('a Plates folder mapped in Default Configuration after the window was last open is there when it opens again, and its switch can be pressed', async ({ page, api }) => {
    state(api)
    let card = await localPc(page)
    await expect(custom(card).getByTestId('local-plates-notmapped')).toBeVisible()
    await modalOf(page).locator('.btn-close').click()
    await expect(modalOf(page)).toHaveCount(0)
    state(api, { plates: '/Volumes/Client/plates' })   // mapped and saved in Default Configuration meanwhile
    await openVolumes(page)
    card = page.getByTestId('volume-local').getByTestId('local-folders')
    await expect(custom(card).getByTestId('local-plates-path')).toHaveText('/Volumes/Client/plates')
    await expect(custom(card).getByTestId('local-plates-notmapped')).toHaveCount(0)
    await expect(custom(card).getByTestId('local-folder-switch')).toBeEnabled()
    await custom(card).getByTestId('local-folder-switch').check()
    await expect(custom(card).getByTestId('local-folder-switch')).toBeChecked()
  })

  test('a mapped Plates folder shows its path; if it is not on the disk it says so; its switch is off until turned on', async ({ page, api }) => {
    state(api, { plates: '/Volumes/Client/plates' })
    let card = await localPc(page)
    await expect(custom(card).getByTestId('local-plates-path')).toHaveText('/Volumes/Client/plates')
    await expect(custom(card).getByTestId('local-plates-absent')).toHaveCount(0)
    await expect(custom(card).getByTestId('local-plates-notmapped')).toHaveCount(0)
    await expect(custom(card).getByTestId('local-folder-switch')).toBeEnabled()
    await expect(custom(card).getByTestId('local-folder-switch')).not.toBeChecked()
    state(api, { plates: '/Volumes/Client/plates', gone: true })
    card = await localPc(page)
    await expect(custom(card).getByTestId('local-plates-absent')).toHaveText(t('volumes.platesNotThere'))
  })

  test('the plates inside ComfyUI-Shared are their own entry: their path, "not there yet" until the folder is, the plates folders found in rounds and shots', async ({ page, api }) => {
    state(api, { there: false })
    let card = await localPc(page)
    const e = inShared(card)
    await expect(e).toContainText('plates')
    await expect(e.getByTestId('local-shared-plates-path')).toHaveText(`${SHARED}/plates`)
    await expect(e.getByTestId('local-shared-plates-absent')).toHaveText(t('volumes.platesNotThere'))
    await expect(e.getByTestId('local-shared-plates-rounds')).toHaveCount(0)
    await expect(e.getByTestId('local-shared-plates-switch')).toBeEnabled()
    await expect(e.getByTestId('local-shared-plates-switch')).toBeChecked()   // they go with the sync of ComfyUI-Shared unless turned off
    await expect(card.getByTestId('local-shared-plates-help')).toContainText('/workspace/plates')
    state(api, { there: true, rounds: 3 })
    card = await localPc(page)
    await expect(inShared(card).getByTestId('local-shared-plates-absent')).toHaveCount(0)
    await expect(inShared(card).getByTestId('local-shared-plates-rounds')).toHaveText('plus 3 in rounds and shots')
  })

  test('a mapped Plates folder does not hide the plates inside ComfyUI-Shared: both items are there at once, each with its own path', async ({ page, api }) => {
    state(api, { plates: '/Volumes/Client/plates', there: true })
    const card = await localPc(page)
    await expect(custom(card).getByTestId('local-plates-path')).toHaveText('/Volumes/Client/plates')
    await expect(inShared(card).getByTestId('local-shared-plates-path')).toHaveText(`${SHARED}/plates`)
    await expect(custom(card)).not.toContainText(`${SHARED}/plates`)
    await expect(inShared(card)).not.toContainText('/Volumes/Client/plates')
  })

  test('with ComfyUI-Shared not mapped the plates entry says not mapped and its switch is disabled; the Plates folder row is unaffected', async ({ page, api }) => {
    state(api, { shared: '', plates: '/Volumes/Client/plates' })
    const card = await localPc(page)
    await expect(card.getByTestId('local-shared-folders').getByTestId('local-shared-folder')).toHaveCount(6)   // the group is still there
    await expect(inShared(card).getByTestId('local-shared-plates-notmapped')).toHaveText(t('volumes.localNotMapped'))
    await expect(inShared(card).getByTestId('local-shared-plates-switch')).toBeDisabled()
    await expect(custom(card).getByTestId('local-folder-switch')).toBeEnabled()
    await expect(modalOf(page).getByTestId('volumes-save')).toBeDisabled()
  })

  test('the Plates folder switch is its own Sync switch: an unsaved change the window\'s one Save writes to sync_folders.plates, leaving the lists alone', async ({ page, api }) => {
    state(api, { plates: '/Volumes/Client/plates' })
    const card = await localPc(page)
    const d = modalOf(page), save = d.getByTestId('volumes-save'), sw = custom(card).getByTestId('local-folder-switch')
    await expect(save).toBeDisabled()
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
    expect(api.state.mounts.config.sync_folders['comfy-shared/plates']).toBeUndefined()   // the other plates item was not touched
    expect(api.state.mounts.config.sync_shared).toEqual(['input', 'models', 'node-packs', 'workflows'])   // the Up list did not change
    expect(api.state.mounts.config.folders).toMatchObject({ 'comfy-shared': SHARED, plates: '/Volumes/Client/plates' })
    await expect(sw).toBeChecked()
    await sw.uncheck(); await expect(save).toBeEnabled()
    await save.click(); await expect(d.getByTestId('volumes-saved')).toBeVisible()
    expect(api.state.mounts.config.sync_folders.plates).toBe(false)
  })

  test('the plates-inside-ComfyUI-Shared switch is on by default, its own Save-able change (sync_folders[comfy-shared/plates]); put back where it was it is not a change', async ({ page, api }) => {
    state(api, { plates: '/Volumes/Client/plates', there: true })
    const card = await localPc(page)
    const d = modalOf(page), save = d.getByTestId('volumes-save'), sw = inShared(card).getByTestId('local-shared-plates-switch')
    await expect(sw).toBeChecked()
    await sw.uncheck(); await expect(save).toBeEnabled(); await expect(d.getByTestId('volumes-unsaved')).toBeVisible()
    await sw.check(); await expect(save).toBeDisabled(); await expect(d.getByTestId('volumes-unsaved')).toHaveCount(0)
    await sw.uncheck()
    expect(api.state.mounts.config.sync_folders?.['comfy-shared/plates']).toBeUndefined()   // nothing before Save
    await save.click(); await expect(d.getByTestId('volumes-saved')).toBeVisible(); await expect(save).toBeDisabled()
    expect(api.state.mounts.config.sync_folders).toMatchObject({ 'comfy-shared/plates': false })
    expect(api.state.mounts.config.sync_folders.plates).toBeUndefined()   // the Plates folder's own switch was not touched
    await expect(sw).not.toBeChecked()
    await sw.check(); await save.click(); await expect(d.getByTestId('volumes-saved')).toBeVisible()
    expect(api.state.mounts.config.sync_folders['comfy-shared/plates']).toBe(true)
  })

  test('both plates switches and a ComfyUI-Shared one go through ONE Save; a plates choice in the Up list (sync_shared) survives it', async ({ page, api }) => {
    state(api, { plates: '/Volumes/Client/plates', there: true })
    api.state.mounts.config.sync_shared = ['input', 'models', 'node-packs', 'plates']   // plates is a choice of the lists since 1.11.20
    const card = await localPc(page)
    const d = modalOf(page), save = d.getByTestId('volumes-save')
    await custom(card).getByTestId('local-folder-switch').check()
    await inShared(card).getByTestId('local-shared-plates-switch').uncheck()
    await card.locator('[data-testid="local-shared-folder"][data-key="output"]').getByTestId('local-shared-switch').check()
    await expect(save).toBeEnabled()
    await save.click(); await expect(d.getByTestId('volumes-saved')).toBeVisible()
    expect(api.state.mounts.config.sync_folders).toMatchObject({ plates: true, 'comfy-shared/plates': false })
    expect(api.state.mounts.config.sync_shared).toEqual(expect.arrayContaining(['input', 'models', 'node-packs', 'output', 'plates']))
    expect((api.state.mountPuts || []).length).toBe(1)
  })

  test('the five ComfyUI-Shared switches still write the Up list, through the window\'s Save, and do not touch either plates switch', async ({ page, api }) => {
    state(api, { plates: '/Volumes/Client/plates' })
    const card = await localPc(page)
    const d = modalOf(page)
    await card.locator('[data-testid="local-shared-folder"][data-key="models"]').getByTestId('local-shared-switch').uncheck()
    await expect(d.getByTestId('volumes-save')).toBeEnabled()
    await d.getByTestId('volumes-save').click(); await expect(d.getByTestId('volumes-saved')).toBeVisible()
    expect(api.state.mounts.config.sync_shared).toEqual(['input', 'node-packs', 'workflows'])
    expect(api.state.mounts.config.sync_folders?.plates).toBeUndefined()
    expect(api.state.mounts.config.sync_folders?.['comfy-shared/plates']).toBeUndefined()
  })

  test('the plates entry follows the ComfyUI-Shared switch: with ComfyUI-Shared off its entries, plates included, are disabled', async ({ page, api }) => {
    state(api, { there: true })
    const card = await localPc(page)
    await card.locator('[data-testid="local-folder"][data-key="comfy-shared"]').getByTestId('local-folder-switch').uncheck()
    await expect(inShared(card).getByTestId('local-shared-plates-switch')).toBeDisabled()
    await expect(card.locator('[data-testid="local-shared-folder"][data-key="input"]').getByTestId('local-shared-switch')).toBeDisabled()
  })
})

test.describe('Default Configuration > Folders: the Plates row is the other drive or folder', () => {
  test('its help says it is only needed for another drive or folder, and that the plates inside ComfyUI-Shared need no mapping', async ({ page, api }) => {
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
    await expect(row.getByTestId('folder-local')).toHaveValue('')   // an override: empty means no other folder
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
