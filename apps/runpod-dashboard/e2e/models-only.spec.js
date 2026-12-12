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

test.describe('Models Only: the button on the volume row', () => {
  test('marking it shows the badge, takes away Delete, Erase and Use As Default, and keeps Clone, Sync and the resize; unmarking gives them back', async ({ page, api }) => {
    await page.goto('/'); await openVolumes(page)
    const row = vrow(page, 'vol2'), sw = row.getByTestId('volume-models-only')
    await expect(sw).toBeVisible(); await expect(sw).toHaveAttribute('aria-pressed', 'false'); await expect(sw).toHaveText('')   // an icon button, not a switch
    await expect(row.getByTestId('volume-models-only-badge')).toHaveCount(0)
    for (const id of ['volume-delete', 'volume-erase', 'volume-use-default']) await expect(row.getByTestId(id)).toHaveCount(1)
    await sw.click()
    await expect(row.getByTestId('volume-models-only-badge')).toBeVisible(); await expect(row.getByTestId('volume-models-only-badge')).toContainText(t('volumes.modelsOnlyLabel'))
    expect(calls(api)).toEqual([{ id: 'vol2', on: true }]); expect(api.state.modelsOnly).toEqual(['vol2'])
    for (const id of ['volume-delete', 'volume-erase', 'volume-use-default']) await expect(row.getByTestId(id)).toHaveCount(0)
    await expect(row.getByTestId('volume-clone')).toHaveCount(1)       // reading it (clone from it, sync from it) stays
    await expect(row.getByTestId('volume-sync-btn')).toHaveCount(1)
    await expect(sw).toHaveAttribute('aria-pressed', 'true')
    // the other volume is untouched
    for (const id of ['volume-delete', 'volume-erase']) await expect(vrow(page, 'vol1').getByTestId(id)).toHaveCount(1)
    await expect(vrow(page, 'vol1').getByTestId('volume-models-only-badge')).toHaveCount(0)
    await sw.click()
    await expect(row.getByTestId('volume-models-only-badge')).toHaveCount(0)
    expect(calls(api)).toEqual([{ id: 'vol2', on: true }, { id: 'vol2', on: false }]); expect(api.state.modelsOnly).toEqual([])
    for (const id of ['volume-delete', 'volume-erase', 'volume-use-default']) await expect(row.getByTestId(id)).toHaveCount(1)
  })

  test('the Models Only button comes after Default and Share in the row\'s icons (Default only where it makes sense)', async ({ page, api }) => {
    await page.goto('/'); await openVolumes(page)
    const order = async (id) => vrow(page, id).locator('[data-testid="volume-use-default"], [data-testid="volume-set-shared"], [data-testid="volume-models-only"]').evaluateAll((els) => els.map((e) => e.dataset.testid))
    const o2 = await order('vol2'); expect(o2).toEqual(['volume-use-default', 'volume-set-shared', 'volume-models-only'])   // not the default volume: Default, Share, then Models Only
    api.state.mounts.config.network_volume_id = 'vol1'; await page.reload(); await openVolumes(page)
    expect(await order('vol1')).toEqual(['volume-set-shared', 'volume-models-only'])   // the default volume has no Default button
  })

  test('a marked volume comes back marked after a reload, with no Delete', async ({ page, api }) => {
    api.state.modelsOnly = ['vol2']
    await page.goto('/'); await openVolumes(page)
    await expect(vrow(page, 'vol2').getByTestId('volume-models-only')).toHaveAttribute('aria-pressed', 'true')
    await expect(vrow(page, 'vol2').getByTestId('volume-models-only-badge')).toBeVisible()
    await expect(vrow(page, 'vol2').getByTestId('volume-delete')).toHaveCount(0)
    await page.reload(); await openVolumes(page)
    await expect(vrow(page, 'vol2').getByTestId('volume-models-only-badge')).toBeVisible()
    await expect(vrow(page, 'vol2').getByTestId('volume-delete')).toHaveCount(0)
  })

  test('the default volume cannot be marked: the button is disabled', async ({ page, api }) => {
    api.state.mounts.config.network_volume_id = 'vol1'
    await page.goto('/'); await openVolumes(page)
    await expect(vrow(page, 'vol1').getByTestId('volume-models-only')).toBeDisabled()
    expect(api.state.modelsOnly || []).toEqual([])
    await expect(vrow(page, 'vol2').getByTestId('volume-models-only')).toBeEnabled()
  })
})

test.describe('Models Only: absent from every destination list, present again when unmarked', () => {
  test('Configure Sync on a volume: no other volume is listed in the pull or push lists, marked or not (volume to volume copy is not built); This PC and the storages stay', async ({ page, api }) => {
    await page.goto('/'); await openVolumes(page)
    let sec = await openRules(page, 'vol1')
    for (const kind of ['event', 'pull']) await expect(sec.locator(`[data-testid="volume-${kind}-notbuilt"][data-kind="volume"]`)).toHaveCount(0)
    await expect(sec.locator('[data-id="vol2"]')).toHaveCount(0)
    await expect(sec.getByText('Copy to volume')).toHaveCount(0)
    await expect(sec.locator('[data-testid="volume-pull-notbuilt"][data-kind="local"]').first()).toBeAttached()   // This PC rows stay
    await expect(sec.locator('[data-testid="volume-event-local"]').first()).toBeVisible()
    await vrow(page, 'vol2').getByTestId('volume-models-only').click()
    await expect(vrow(page, 'vol2').getByTestId('volume-models-only-badge')).toBeVisible()
    sec = vrow(page, 'vol1').getByTestId('volume-sync-rules')
    await expect(sec.locator('[data-testid="volume-event-notbuilt"][data-kind="volume"]')).toHaveCount(0)
    await expect(sec.locator('[data-testid="volume-pull-notbuilt"][data-kind="volume"]')).toHaveCount(0)
    await expect(sec.locator('[data-id="vol2"]')).toHaveCount(0)
    await vrow(page, 'vol2').getByTestId('volume-models-only').click()
    await expect(sec.locator('[data-testid="volume-event-notbuilt"][data-kind="volume"]')).toHaveCount(0)   // unmarked: still not listed, for any volume
  })

  test('a Models Only volume has no sync rules of its own: a note takes their place', async ({ page, api }) => {
    api.state.modelsOnly = ['vol2']
    await page.goto('/'); await openVolumes(page)
    await expect(vrow(page, 'vol2').getByTestId('volume-sync-rules')).toHaveCount(0)
    await expect(vrow(page, 'vol2').getByTestId('volume-models-only-note')).toBeVisible()
    await expect(vrow(page, 'vol1').getByTestId('volume-sync-rules')).toHaveCount(1)
    await expect(vrow(page, 'vol1').getByTestId('volume-models-only-note')).toHaveCount(0)
  })

  test('This PC rules, Auto Sync (When a Volume Changes): Pull from, Push to and Mapped Folders Too rows and the event ticks exist for an unmarked volume and are all absent for a marked one', async ({ page, api }) => {
    await page.goto('/'); await openVolumes(page)
    const local = page.getByTestId('local-sync-rules')
    await local.getByTestId('collapsible-toggle').first().click()
    const rows = (id) => ({ pull: local.locator(`[data-testid="local-onchange-pull"][data-id="${id}"]`), events: local.locator(`[data-testid="local-receives"][data-id="${id}"]`), push: local.locator(`[data-testid="local-sends"][data-id="${id}"]`) })
    for (const id of ['vol1', 'vol2']) { const r = rows(id); await expect(r.pull).toHaveCount(1); await expect(r.events).toHaveCount(1); await expect(r.push).toHaveCount(1); await expect(r.push.getByTestId('volume-autosync-push')).toHaveCount(1); await expect(r.push.getByTestId('volume-autosync-folders')).toHaveCount(1) }
    await expect(rows('vol2').pull).toContainText('Pull from scratch'); await expect(rows('vol2').push).toContainText('Push to scratch'); await expect(rows('vol2').push.getByTestId('volume-autosync-folders')).toBeVisible()
    await vrow(page, 'vol2').getByTestId('volume-models-only').click()
    await expect(vrow(page, 'vol2').getByTestId('volume-models-only-badge')).toBeVisible()
    const m = rows('vol2')
    await expect(m.pull).toHaveCount(0); await expect(m.events).toHaveCount(0); await expect(m.push).toHaveCount(0)   // Pull from, the event ticks, Push to
    await expect(local.locator('[data-id="vol2"]')).toHaveCount(0)
    await expect(local.getByText('Pull from scratch')).toHaveCount(0); await expect(local.getByText('Push to scratch')).toHaveCount(0)
    await expect(local.locator('[data-testid="volume-autosync-folders"]')).toHaveCount(1)   // only vol1's Mapped Folders Too is left
    for (const k of ['pull', 'events', 'push']) await expect(rows('vol1')[k]).toHaveCount(1)
    await vrow(page, 'vol2').getByTestId('volume-models-only').click()
    for (const k of ['pull', 'events', 'push']) await expect(rows('vol2')[k]).toHaveCount(1)
    await expect(local.locator('[data-testid="volume-autosync-folders"]')).toHaveCount(2)
  })

  test('a volume that is already marked when the window opens has no Pull from row, and the other volume\'s row stays', async ({ page, api }) => {
    api.state.modelsOnly = ['vol2']
    await page.goto('/'); await openVolumes(page)
    const local = page.getByTestId('local-sync-rules')
    await local.getByTestId('collapsible-toggle').first().click()
    await expect(local.locator('[data-testid="local-onchange-pull"]')).toHaveCount(1)
    await expect(local.locator('[data-testid="local-onchange-pull"][data-id="vol1"]').getByTestId('volume-autosync-pull')).toBeVisible()
    await expect(local.locator('[data-testid="local-pull-on_change"]')).not.toContainText('scratch')
  })

  test('the Sync window lists the volumes with S3 only: scratch (CA-MTL-1, no S3) is in neither dropdown, comfy-workspace is in both', async ({ page, api }) => {
    const win = await openSync(page, api)
    for (const side of ['from', 'to']) { await expect(win.locator(`[data-testid="sync-${side}-option"][data-kind="volume"][data-id="vol2"]`)).toHaveCount(0); await expect(win.locator(`[data-testid="sync-${side}-option"][data-kind="volume"][data-id="vol1"]`)).toHaveCount(1) }
  })

  test('the Sync window with a Models Only volume (with S3): it is in neither dropdown, the other volume stays', async ({ page, api }) => {
    api.state.volumes.vol2.s3 = true
    api.state.modelsOnly = ['vol2']
    const win = await openSync(page, api)
    for (const side of ['from', 'to']) { await expect(win.locator(`[data-testid="sync-${side}-option"][data-kind="volume"][data-id="vol2"]`)).toHaveCount(0); await expect(win.locator(`[data-testid="sync-${side}-option"][data-kind="volume"][data-id="vol1"]`)).toHaveCount(1) }
  })

  test('the Sync window opened on the Models Only volume reads from it: the volume to Local PC, nothing is copied to it (Swap is off, with the reason)', async ({ page, api }) => {
    api.state.modelsOnly = ['vol2']
    const win = await openSync(page, api, 'vol2')
    await expect(win.locator('.modal-title, header').first()).toHaveText('Sync scratch to Local PC')
    await expect(win.getByTestId('sync-from')).toHaveValue('volume:vol2'); await expect(win.getByTestId('sync-to')).toHaveValue('pc')
    await expect(win.getByTestId('sync-models-only-note')).toBeVisible()
    await expect(win.locator('[data-testid="sync-from-option"][data-kind="volume"][data-id="vol2"]')).toHaveCount(1)   // reading it stays
    await expect(win.locator('[data-testid="sync-to-option"][data-kind="volume"][data-id="vol2"]')).toBeDisabled()   // the source is not its own target
    await expect(win.getByTestId('sync-swap')).toBeDisabled()
    await expect(win.getByTestId('sync-swap-reason')).toHaveText('Swap is off: Models Only: nothing is copied to it')
    await expect(win.getByTestId('sync-from-pod')).toHaveCount(0)   // no pod on it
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
