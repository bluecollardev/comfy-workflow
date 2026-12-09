import { test, expect, openCreatePod, podCard, cfgTab } from './fixtures'
import { t } from './i18n'

// docs/ADR-097, "Pods mount the models volume": the Default Configuration's Models Volume, a pod's second network volume at /models-volume. The core is faked (e2e/fixtures.js): the volume list,
// the saved configuration (state.mounts.config, api.state.mountPuts) and, on POST /pods, the core's own refusals and its no-spend answer (api.state.podCreates). The real core's checks and the exact
// REST v2 request body are asserted in libs/core/tests/modelsmount.test.ts.
// vol1 (comfy-workspace, EU-RO-1) is the working volume; vol3 (models-eu-ro-1, EU-RO-1) the models volume; vol2 (scratch, CA-MTL-1) is in another datacenter.
const configModal = (page) => page.locator('.modal.show', { has: page.getByTestId('config-modal') })
const lastPut = (api) => api.calls.filter((c) => c.method === 'PUT' && c.path === '/mounts').at(-1).body
const withVolumes = (api, { working = 'vol1', models = '' } = {}) => {
  api.state.volumes.vol3 = { id: 'vol3', name: 'models-eu-ro-1', size_gb: 650, datacenter: 'EU-RO-1', cost_per_month: 45.5, s3: true, is_default: false, pods: [] }
  api.state.mounts.config.network_volume_id = working; api.state.mounts.config.data_center_id = 'EU-RO-1'; api.state.mounts.config.models_volume_id = models
}
const open = async (page) => { await page.goto('/'); await page.getByTestId('open-config').click(); const d = configModal(page); await cfgTab(d, 'volume'); return d }

test.describe('the Models Volume setting', () => {
  test('is off, disabled without a working volume, and offers only the volumes of the working volume\'s datacenter other than itself', async ({ page, api }) => {
    withVolumes(api, { working: '' })
    api.state.mounts.config.data_center_id = ''
    const d = await open(page)
    await expect(d.getByTestId('cfg-models-volume')).toBeDisabled()
    await d.getByTestId('cfg-volume').selectOption('vol1')
    const sel = d.getByTestId('cfg-models-volume')
    await expect(sel).toBeEnabled(); await expect(sel).toHaveValue('')
    await expect(sel.locator('option')).toHaveText([t('config.modelsVolumeNone'), /models-eu-ro-1 · 650 GB · vol3/])   // not the working volume, not scratch (CA-MTL-1)
    await expect(d.getByTestId('cfg-models-volume-info')).toHaveCount(0)
  })

  test('choosing one saves models_volume_id; a volume not marked Models Only is warned about, a marked one is not', async ({ page, api }) => {
    withVolumes(api)
    const d = await open(page)
    await d.getByTestId('cfg-models-volume').selectOption('vol3')
    await expect(d.getByTestId('cfg-models-volume-warn')).toContainText(t('config.modelsVolumeNotMarked'))
    await d.getByTestId('config-save').click(); await expect(d).toBeHidden()
    expect(lastPut(api)).toMatchObject({ network_volume_id: 'vol1', models_volume_id: 'vol3' })
    api.state.modelsOnly = ['vol3']
    await page.reload(); await page.getByTestId('open-config').click(); const d2 = configModal(page); await cfgTab(d2, 'volume')
    await expect(d2.getByTestId('cfg-models-volume')).toHaveValue('vol3')   // kept
    await expect(d2.getByTestId('cfg-models-volume-warn')).toHaveCount(0)
    await expect(d2.getByTestId('cfg-models-volume-info')).toContainText('/models-volume')
    await expect(d2.getByTestId('cfg-models-volume').locator('option', { hasText: 'vol3' })).toContainText(t('volumes.modelsOnlyLabel'))
  })

  test('clearing it saves an empty models_volume_id; changing the working volume to another datacenter clears it', async ({ page, api }) => {
    withVolumes(api, { models: 'vol3' })
    api.state.modelsOnly = ['vol3']
    const d = await open(page)
    await expect(d.getByTestId('cfg-models-volume')).toHaveValue('vol3')
    await d.getByTestId('cfg-models-volume').selectOption('')
    await d.getByTestId('config-save').click(); await expect(d).toBeHidden()
    expect(lastPut(api).models_volume_id).toBe('')
    // a models volume follows its working volume: moving the working volume to CA-MTL-1 drops it (it would be in another datacenter)
    api.state.mounts.config.models_volume_id = 'vol3'; api.state.mounts.config.data_center_id = ''   // no datacenter chosen: the menu lists every volume
    await page.reload(); await page.getByTestId('open-config').click(); const d2 = configModal(page); await cfgTab(d2, 'volume')
    await d2.getByTestId('cfg-volume').selectOption('vol2')
    await expect(d2.getByTestId('cfg-models-volume')).toHaveValue('')
  })

  test('a saved models volume that is in another datacenter, or gone, is flagged in the window', async ({ page, api }) => {
    withVolumes(api, { models: 'vol2' })   // CA-MTL-1 beside a working volume in EU-RO-1
    const d = await open(page)
    await expect(d.getByTestId('cfg-models-volume-warn')).toContainText('CA-MTL-1')
    await expect(d.getByTestId('cfg-models-volume-warn')).toContainText('EU-RO-1')
    await d.getByTestId('cfg-models-volume').selectOption('')
    api.state.mounts.config.models_volume_id = 'gone999'
    await page.reload(); await page.getByTestId('open-config').click(); const d2 = configModal(page); await cfgTab(d2, 'volume')
    await expect(d2.getByTestId('cfg-models-volume-warn')).toContainText('gone999')
  })
})

test.describe('creating a pod with two volumes', () => {
  const create = async (page, name) => {
    await page.goto('/')
    await openCreatePod(page)
    await page.locator('#pod-name').fill(name)
    await page.locator('form button[type=submit]').click()
  }

  test('the form says both volumes will be mounted; the pod is made with the models volume, and its card shows it mounted at /models-volume', async ({ page, api }) => {
    withVolumes(api, { models: 'vol3' }); api.state.modelsOnly = ['vol3']
    await page.goto('/'); await openCreatePod(page)
    await expect(page.getByTestId('pod-mounts-group')).toContainText('models volume vol3 at /models-volume')
    await page.locator('#pod-name').fill('Two-Volumes')
    await page.locator('form button[type=submit]').click()
    const card = podCard(page, 'Two-Volumes')
    await expect(card).toBeVisible()
    await expect(card.getByTestId('pod-models-volume')).toContainText('vol3')
    await expect(card.getByTestId('pod-models-volume-path')).toContainText('/models-volume')
    const made = api.state.podCreates.at(-1)
    expect(made).toMatchObject({ name: 'Two-Volumes', apply_mounts: true })
    const pod = api.state.pods.find((p) => p.name === 'Two-Volumes')
    expect(pod.simulated_request.mounts.network).toEqual([{ volumeId: 'vol1', path: '/workspace' }, { volumeId: 'vol3', path: '/models-volume' }])   // working first, models second, never nested
    expect(pod.simulated_request.cloud).toBe('SECURE')
  })

  test('without the setting a pod has one volume and no Models Volume row', async ({ page, api }) => {
    withVolumes(api, { models: '' })
    await create(page, 'One-Volume')
    const card = podCard(page, 'One-Volume')
    await expect(card).toBeVisible()
    await expect(card.getByTestId('pod-models-volume')).toHaveCount(0)
    expect(api.state.pods.find((p) => p.name === 'One-Volume').simulated_request).toBeUndefined()
  })

  test('a models volume in another datacenter is refused with the core\'s words, and no pod appears', async ({ page, api }) => {
    withVolumes(api, { models: 'vol2' })
    await create(page, 'Wrong-Place')
    await expect(page.getByTestId('pod-form-error')).toContainText('scratch (vol2) is in CA-MTL-1')
    await expect(page.getByTestId('pod-form-error')).toContainText('Nothing was started')
    await expect(podCard(page, 'Wrong-Place')).toHaveCount(0)
  })

  test('a models volume that no longer exists is refused before anything is spent', async ({ page, api }) => {
    withVolumes(api, { models: 'gone999' })
    await create(page, 'Gone')
    await expect(page.getByTestId('pod-form-error')).toContainText('gone999 was not found')
    await expect(podCard(page, 'Gone')).toHaveCount(0)
  })
})
