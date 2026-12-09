import { test, expect } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp, openCreatePod, podCard, toast } from './app.js'

// docs/ADR-097, "Pods mount the models volume", in the real app over IPC with pods and volumes SIMULATED: the real core's checks run against the simulated volumes
// (dry-volumes.json), nothing reaches RunPod, nothing bills. The simulated pod keeps the exact REST v2 body a real create would send (dry-pods.json `request`).
const W = 'dryworkvol', M = 'drymodelsvol', ELSEWHERE = 'dryotherdc'
test.describe('a pod with two network volumes, no-spend', () => {
  let ctx
  test.beforeAll(async () => { ctx = await launchApp({ dry: true }) })
  test.afterAll(async () => { await ctx.app.close() })

  const setup = async (models) => {
    const { page, configDir } = ctx
    writeFileSync(join(configDir, 'dry-volumes.json'), JSON.stringify([
      { id: W, name: 'work', size: 100, dataCenterId: 'EU-RO-1' }, { id: M, name: 'models', size: 650, dataCenterId: 'EU-RO-1' }, { id: ELSEWHERE, name: 'models-ca', size: 100, dataCenterId: 'CA-MTL-1' }]))
    writeFileSync(join(configDir, 'mounts.json'), JSON.stringify({ image: 'ghcr.io/example/comfy-app:v26', network_volume_id: W, data_center_id: 'EU-RO-1', models_volume_id: models }, null, 2))
    await page.reload(); await page.locator('.navbar-brand').waitFor()
  }
  const create = async (name) => {
    const { page } = ctx
    await openCreatePod(page)
    await page.locator('#pod-name').fill(name)
    await page.getByTestId('pod-submit').click()
  }

  test('mounts the working volume at /workspace and the models volume at /models-volume, in one datacenter, and says so on the card', async () => {
    const { page, configDir } = ctx
    await setup(M)
    await create('Two-Vols')
    await expect(toast(page).first()).toBeVisible()
    const card = podCard(page, 'Two-Vols')
    await expect(card).toBeVisible()
    await expect(card.getByTestId('pod-models-volume')).toContainText(M)
    await expect(card.getByTestId('pod-models-volume-path')).toContainText('/models-volume')
    const pod = JSON.parse(readFileSync(join(configDir, 'dry-pods.json'), 'utf8')).find((p) => p.name === 'Two-Vols')
    expect(pod.models_volume_id).toBe(M); expect(pod.working_volume_id).toBe(W)
    expect(pod.request.mounts.network).toEqual([{ volumeId: W, path: '/workspace' }, { volumeId: M, path: '/models-volume' }])
    expect(pod.request).toMatchObject({ cloud: 'SECURE', dataCenterIds: ['EU-RO-1'] }); expect(pod.request.image).toMatch(/^ghcr\.io\/example\/comfy-app:v26/)   // the default card is a Blackwell one: the -cu13 twin of the image
    expect(pod.request.env.MODELS_VOLUME_PATH).toBe('/models-volume')
  })

  test('a models volume in another datacenter is refused with a clear message, and no pod is made', async () => {
    const { page, configDir } = ctx
    await setup(ELSEWHERE)
    await create('Wrong-DC')
    await expect(page.getByTestId('pod-form-error')).toContainText('models-ca (dryotherdc) is in CA-MTL-1')
    await expect(page.getByTestId('pod-form-error')).toContainText('Nothing was started')
    await expect(podCard(page, 'Wrong-DC')).toHaveCount(0)
    expect(existsSync(join(configDir, 'dry-pods.json')) ? JSON.parse(readFileSync(join(configDir, 'dry-pods.json'), 'utf8')).some((p) => p.name === 'Wrong-DC') : false).toBe(false)
  })
})
