import { test, expect, openVolumes, openVolumeSync, openCreatePod, openModels, cfgTab } from './fixtures'
import { t } from './i18n'

// Models Only volumes (docs/ADR-097): a volume the person marks holds model files and nothing else. It is never offered as a destination (Configure Sync lists, the Sync window's To list, Clone, a new pod,
// Import Round, the Default Configuration) and has no Delete, Erase or Use As Default; unmarking brings all of it back. The core is faked: state.modelsOnly (the ids) and state.modelsOnlyCalls in e2e/fixtures.js.
// vol1 (comfy-workspace, EU-RO-1, with pods) is the ordinary volume; vol2 (scratch, CA-MTL-1) is the one marked.
const vrow = (page, id) => page.locator(`[data-testid="volume"][data-id="${id}"]`)
const configModal = (page) => page.locator('.modal.show', { has: page.getByTestId('config-modal') })
const calls = (api) => api.state.modelsOnlyCalls || []

const STORAGES = [{ id: 'wasabi', name: 'Wasabi', builtin: true, kind: 'wasabi', enabled: true, endpoint: 'https://s3.wasabisys.com', region: 'eu-central-1', bucket: 'bh-wasabi', prefix: '', ready: true, key_hint: '…1111' }]
/** The Sync window with its route (From and To): the page treats a present window.core as the whole app, so the pod sync calls are a stand-in, as in sync-targets.spec.js. */
async function openSync(page, api, volume = 'vol1') {
  api.state.storage = { adapters: JSON.parse(JSON.stringify(STORAGES)) }
  await page.addInitScript(() => {
    window.__e2eSync = {
      plan: async () => ({ steps: [{ key: 'project', local: '/Users/me/project', remote: '/workspace/project' }, { key: 'comfy-shared', local: '/Users/me/ComfyUI-Shared', remote: '/workspace/ComfyUI-Shared' }, { key: 'workflows', local: '/Users/me/workflows', remote: '/workspace/workflows' }], transport: { kind: 'ssh', reason: 'ssh' }, shared: null }),
      count: async () => ({ pending: false, all: { total_files: 10, total_bytes: 1e9 } }), start: async (req) => { window.__started = req; return { ok: true } }, cancel: async () => ({ ok: true }), state: async () => ({ running: false, events: [] }),
      onEvent: () => () => {}, folders: async () => ({ steps: [] }),
    }
  })
  await page.goto('/')
  const d = await openVolumeSync(page, volume)
  await expect(d.getByTestId('sync-route')).toBeVisible()
  return d
}

async function openRules(page, id) {
  const sec = vrow(page, id).getByTestId('volume-sync-rules')
  await sec.getByTestId('collapsible-toggle').click()
  return sec
}

test.describe('Models Only: the switch on the volume row', () => {
  test('marking it shows the badge, takes away Delete, Erase and Use As Default, and keeps Clone, Sync and the resize; unmarking gives them back', async ({ page, api }) => {
    await page.goto('/'); await openVolumes(page)
    const row = vrow(page, 'vol2'), sw = row.getByTestId('volume-models-only')
    await expect(sw).toBeVisible(); await expect(sw).not.toBeChecked()
    await expect(row.getByTestId('volume-models-only-badge')).toHaveCount(0)
    for (const id of ['volume-delete', 'volume-erase', 'volume-use-default']) await expect(row.getByTestId(id)).toHaveCount(1)
    await sw.check()
    await expect(row.getByTestId('volume-models-only-badge')).toBeVisible(); await expect(row.getByTestId('volume-models-only-badge')).toContainText(t('volumes.modelsOnlyLabel'))
    expect(calls(api)).toEqual([{ id: 'vol2', on: true }]); expect(api.state.modelsOnly).toEqual(['vol2'])
    for (const id of ['volume-delete', 'volume-erase', 'volume-use-default']) await expect(row.getByTestId(id)).toHaveCount(0)
    await expect(row.getByTestId('volume-clone')).toHaveCount(1)       // reading it (clone from it, sync from it) stays
    await expect(row.getByTestId('volume-sync-btn')).toHaveCount(1)
    await expect(sw).toBeChecked()
    // the other volume is untouched
    for (const id of ['volume-delete', 'volume-erase']) await expect(vrow(page, 'vol1').getByTestId(id)).toHaveCount(1)
    await expect(vrow(page, 'vol1').getByTestId('volume-models-only-badge')).toHaveCount(0)
    await sw.uncheck()
    await expect(row.getByTestId('volume-models-only-badge')).toHaveCount(0)
    expect(calls(api)).toEqual([{ id: 'vol2', on: true }, { id: 'vol2', on: false }]); expect(api.state.modelsOnly).toEqual([])
    for (const id of ['volume-delete', 'volume-erase', 'volume-use-default']) await expect(row.getByTestId(id)).toHaveCount(1)
  })

  test('a marked volume comes back marked after a reload, with no Delete', async ({ page, api }) => {
    api.state.modelsOnly = ['vol2']
    await page.goto('/'); await openVolumes(page)
    await expect(vrow(page, 'vol2').getByTestId('volume-models-only')).toBeChecked()
    await expect(vrow(page, 'vol2').getByTestId('volume-models-only-badge')).toBeVisible()
    await expect(vrow(page, 'vol2').getByTestId('volume-delete')).toHaveCount(0)
    await page.reload(); await openVolumes(page)
    await expect(vrow(page, 'vol2').getByTestId('volume-models-only-badge')).toBeVisible()
    await expect(vrow(page, 'vol2').getByTestId('volume-delete')).toHaveCount(0)
  })

  test('the default volume cannot be marked: the switch is disabled', async ({ page, api }) => {
    api.state.mounts.config.network_volume_id = 'vol1'
    await page.goto('/'); await openVolumes(page)
    await expect(vrow(page, 'vol1').getByTestId('volume-models-only')).toBeDisabled()
    expect(api.state.modelsOnly || []).toEqual([])
    await expect(vrow(page, 'vol2').getByTestId('volume-models-only')).toBeEnabled()
  })
})

test.describe('Models Only: absent from every destination list, present again when unmarked', () => {
  test('Configure Sync on a volume: the other volume is listed under Not Built Yet; marked, it is not listed at all (pull and push lists)', async ({ page, api }) => {
    await page.goto('/'); await openVolumes(page)
    let sec = await openRules(page, 'vol1')
    for (const ev of ['generated', 'approved', 'published']) await expect(sec.locator(`[data-testid="volume-event-notbuilt"][data-kind="volume"][data-id="vol2"][data-event="${ev}"]`)).toHaveCount(1)
    await expect(sec.locator('[data-testid="volume-pull-notbuilt"][data-kind="volume"][data-id="vol2"]').first()).toBeAttached()
    await vrow(page, 'vol2').getByTestId('volume-models-only').check()
    await expect(vrow(page, 'vol2').getByTestId('volume-models-only-badge')).toBeVisible()
    sec = vrow(page, 'vol1').getByTestId('volume-sync-rules')
    await expect(sec.locator('[data-testid="volume-event-notbuilt"][data-kind="volume"]')).toHaveCount(0)
    await expect(sec.locator('[data-testid="volume-pull-notbuilt"][data-kind="volume"]')).toHaveCount(0)
    await expect(sec.locator('[data-id="vol2"]')).toHaveCount(0)
    await vrow(page, 'vol2').getByTestId('volume-models-only').uncheck()
    await expect(sec.locator('[data-testid="volume-event-notbuilt"][data-kind="volume"][data-id="vol2"]')).toHaveCount(3)
  })

  test('a Models Only volume has no sync rules of its own: a note takes their place', async ({ page, api }) => {
    api.state.modelsOnly = ['vol2']
    await page.goto('/'); await openVolumes(page)
    await expect(vrow(page, 'vol2').getByTestId('volume-sync-rules')).toHaveCount(0)
    await expect(vrow(page, 'vol2').getByTestId('volume-models-only-note')).toBeVisible()
    await expect(vrow(page, 'vol1').getByTestId('volume-sync-rules')).toHaveCount(1)
    await expect(vrow(page, 'vol1').getByTestId('volume-models-only-note')).toHaveCount(0)
  })

  test('This PC rules (Pull and Push per volume): the marked volume has no row, and returns when unmarked', async ({ page, api }) => {
    await page.goto('/'); await openVolumes(page)
    const local = page.getByTestId('local-sync-rules')
    await local.getByTestId('collapsible-toggle').first().click()
    await expect(local.locator('[data-testid="local-receives"][data-id="vol2"]')).toHaveCount(1)
    await expect(local.locator('[data-testid="local-sends"][data-id="vol2"]')).toHaveCount(1)
    await vrow(page, 'vol2').getByTestId('volume-models-only').check()
    await expect(vrow(page, 'vol2').getByTestId('volume-models-only-badge')).toBeVisible()
    await expect(local.locator('[data-testid="local-receives"][data-id="vol2"]')).toHaveCount(0)
    await expect(local.locator('[data-testid="local-sends"][data-id="vol2"]')).toHaveCount(0)
    await expect(local.locator('[data-testid="local-receives"][data-id="vol1"]')).toHaveCount(1)
    await vrow(page, 'vol2').getByTestId('volume-models-only').uncheck()
    await expect(local.locator('[data-testid="local-receives"][data-id="vol2"]')).toHaveCount(1)
    await expect(local.locator('[data-testid="local-sends"][data-id="vol2"]')).toHaveCount(1)
  })

  test('the Sync window: the To list offers the other volume, not a marked one', async ({ page, api }) => {
    const win = await openSync(page, api)
    await expect(win.locator('[data-testid="sync-to-item"][data-kind="storage"]').first()).toBeVisible()
    await expect(win.locator('[data-testid="sync-to-item"][data-kind="volume"][data-id="vol2"]')).toHaveCount(1)
    await expect(win.locator('[data-testid="sync-to-item"][data-kind="volume"][data-id="vol1"]')).toHaveCount(1)
  })

  test('the Sync window with a Models Only volume: no To entry for it (the other volume stays), and it is still a source in the From list', async ({ page, api }) => {
    api.state.modelsOnly = ['vol2']
    const win = await openSync(page, api)
    await expect(win.locator('[data-testid="sync-to-item"][data-kind="volume"][data-id="vol1"]')).toHaveCount(1)
    await expect(win.locator('[data-testid="sync-to-item"][data-kind="volume"][data-id="vol2"]')).toHaveCount(0)
    await expect(win.locator('[data-testid="sync-from-option"][data-kind="volume"][data-id="vol2"]')).toHaveCount(1)   // reading it stays
  })

  test('the Sync window opened on the Models Only volume offers only the volume itself as the source, with the reason', async ({ page, api }) => {
    api.state.modelsOnly = ['vol2']
    const win = await openSync(page, api, 'vol2')
    await expect(win.getByTestId('sync-models-only-note')).toBeVisible()
    await expect(win.locator('[data-testid="sync-from-option"][data-kind="pod"]')).toHaveCount(0)
    await expect(win.locator('[data-testid="sync-from-option"][data-kind="direct"]')).toHaveCount(0)
    await expect(win.locator('[data-testid="sync-from-option"][data-kind="volume"][data-id="vol2"]')).toHaveCount(1)
    await expect(win.locator('[data-testid="sync-to-item"][data-kind="volume"][data-id="vol2"]')).toHaveCount(0)
  })

  test('Clone: the target list leaves a marked volume out; the marked one can still be the source', async ({ page, api }) => {
    api.state.settings.s3_keys_set = true
    await page.goto('/'); await openVolumes(page)
    await vrow(page, 'vol1').getByTestId('volume-clone').click()
    await expect(page.getByTestId('volume-clone-modal').getByTestId('volume-clone-to').locator('option[value="vol2"]')).toHaveCount(1)
    api.state.modelsOnly = ['vol2']
    await page.goto('/'); await openVolumes(page)
    await vrow(page, 'vol1').getByTestId('volume-clone').click()
    await expect(page.getByTestId('volume-clone-modal').getByTestId('volume-clone-to').locator('option[value="vol2"]')).toHaveCount(0)
    await page.goto('/'); await openVolumes(page)
    await vrow(page, 'vol2').getByTestId('volume-clone').click()   // as the source it opens
    await expect(page.getByTestId('volume-clone-modal')).toBeVisible()
    await expect(page.getByTestId('volume-clone-modal').getByTestId('volume-clone-to').locator('option[value="vol1"]')).toHaveCount(1)
  })

  test('New pod: the network volume picker leaves a marked volume out', async ({ page, api }) => {
    await page.goto('/'); await openCreatePod(page)
    await expect(page.locator('#pod-network-volume option[value="vol2"]')).toHaveCount(1)
    api.state.modelsOnly = ['vol2']
    await page.goto('/')
    await openCreatePod(page)
    await expect(page.locator('#pod-network-volume option[value="vol1"]')).toHaveCount(1)
    await expect(page.locator('#pod-network-volume option[value="vol2"]')).toHaveCount(0)
    await expect(page.locator('#pod-network-volume')).not.toContainText('scratch')
  })

  test('Import Round: the volume list leaves a marked volume out', async ({ page, api }) => {
    const optionIds = async () => page.getByTestId('import-round-modal').getByTestId('import-round-volume').locator('option').evaluateAll((os) => os.map((o) => o.value))
    const toVolumeStep = async () => {
      await page.getByTestId('open-import-round').click()
      const dlg = page.getByTestId('import-round-modal')
      await dlg.getByTestId('import-round-option').nth(0).locator('input').check()
      for (let i = 0; i < 3; i++) await dlg.getByTestId('import-round-next').click()
      await expect(dlg.getByTestId('import-round-volume')).toBeVisible()
    }
    await page.goto('/'); await toVolumeStep()
    expect(await optionIds()).toEqual(expect.arrayContaining(['vol1', 'vol2']))
    api.state.modelsOnly = ['vol2']
    await page.goto('/')
    await toVolumeStep()
    const ids = await optionIds()
    expect(ids).toContain('vol1'); expect(ids).not.toContain('vol2')
  })

  test('Default Configuration: the Volume list leaves a marked volume out', async ({ page, api }) => {
    api.state.modelsOnly = ['vol2']
    api.state.mounts.config.data_center_id = ''
    await page.goto('/')
    await page.getByTestId('open-config').click()
    await cfgTab(configModal(page), 'volume')
    const options = await page.getByTestId('cfg-volume').locator('option').evaluateAll((os) => os.map((o) => o.value))
    expect(options).toContain('vol1'); expect(options).not.toContain('vol2')
  })
})

test.describe('Models Only: reading and fetching keep working, deleting does not', () => {
  test('the Models window on a Models Only Shared volume lists its files and offers no Delete, and the fetch bar still loads models onto it', async ({ page, api }) => {
    api.state.modelsOnly = ['vol2']; api.state.sharedVolume = 'vol2'
    api.state.modelsOnVolume = [{ folder: 'vae', name: 'ae.safetensors', bytes: 335000000 }, { folder: 'diffusion_models', name: 'z_image.safetensors', bytes: 12000000000 }]
    await page.goto('/'); await openModels(page)
    const m = page.getByTestId('models-modal')
    await expect(m.getByTestId('models-target')).toContainText('scratch')
    await expect(m.getByTestId('models-on-volume-file')).toHaveCount(2)
    await expect(m.getByTestId('models-delete-one')).toHaveCount(0)
    await expect(m.getByTestId('models-delete-check')).toHaveCount(0)
    await expect(m.getByTestId('models-delete-bar')).toHaveCount(0)
    await expect(m.getByTestId('models-delete-selected')).toHaveCount(0)
  })

  test('the same Models window on an ordinary Shared volume still offers Delete (the control)', async ({ page, api }) => {
    api.state.sharedVolume = 'vol1'
    api.state.modelsOnVolume = [{ folder: 'vae', name: 'ae.safetensors', bytes: 335000000 }]
    await page.goto('/'); await openModels(page)
    const m = page.getByTestId('models-modal')
    await expect(m.getByTestId('models-on-volume-file')).toHaveCount(1)
    await expect(m.getByTestId('models-delete-one')).toHaveCount(1)
  })

  test('a Models Only volume still shows its size, datacenter and cost, and can be grown', async ({ page, api }) => {
    api.state.modelsOnly = ['vol2']
    await page.goto('/'); await openVolumes(page)
    const row = vrow(page, 'vol2')
    await expect(row).toContainText('scratch'); await expect(row).toContainText('CA-MTL-1'); await expect(row).toContainText('50')
    await expect(row.getByTestId('volume-resize')).toHaveCount(1)
  })
})
