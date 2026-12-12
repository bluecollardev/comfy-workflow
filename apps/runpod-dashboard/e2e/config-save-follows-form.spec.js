import { test, expect, modal, cfgTab, podCard } from './fixtures'
import { t } from './i18n'

// Lucas, 2026-12-12: "fix all form inputs; if form changes state we enable save button, period" and "if form is not dirty (unchanged) it should be disabled".
// The Default Configuration's Save and a pod configuration's Apply follow the form: any input changed makes it clickable, the same input put back makes it
// disabled again, and nothing is written before it is pressed. One test per input, so a field that is not tracked names itself.
const openConfig = async (page, tab) => {
  await page.goto('/'); await page.getByTestId('open-config').click()
  const d = modal(page, t('config.title'))
  await cfgTab(d, tab)
  await expect(d.getByTestId('cfg-tabs')).toBeVisible()
  return d
}
/** Every call that writes something the Default Configuration owns. A read, a preview and a key check write nothing. */
const writes = (api) => api.calls.filter((c) => ['PUT', 'POST', 'DELETE', 'PATCH'].includes(c.method) && /^\/(mounts$|settings$|depth-cleanup|publish\/settings|storage)/.test(c.path))
const put = (api, path) => api.calls.filter((c) => c.method === 'PUT' && c.path === path).at(-1)?.body
const cfgPut = (api) => put(api, '/mounts')
const row = (d, key) => d.getByTestId(`folder-row-${key}`)

// [name, tab, change(d), put it back(d), what the save wrote (api) => true]
const CASES = [
  // RunPod
  ['RunPod API key', 'runpod', (d) => d.getByTestId('cfg-key').fill('rpa_typed_key_12345'), (d) => d.getByTestId('cfg-key').fill(''), (api) => put(api, '/settings')?.runpod_api_key === 'rpa_typed_key_12345'],
  ['RunPod S3 access key', 'runpod', (d) => d.getByTestId('cfg-s3-access').fill('user_abc123'), (d) => d.getByTestId('cfg-s3-access').fill(''), (api) => put(api, '/settings')?.runpod_s3_access_key === 'user_abc123'],
  ['RunPod S3 secret key', 'runpod', (d) => d.getByTestId('cfg-s3-secret').fill('rps_secret'), (d) => d.getByTestId('cfg-s3-secret').fill(''), (api) => put(api, '/settings')?.runpod_s3_secret_key === 'rps_secret'],
  ['Anthropic key', 'runpod', (d) => d.getByTestId('cfg-claude-key').fill('sk-ant-x'), (d) => d.getByTestId('cfg-claude-key').fill(''), (api) => put(api, '/settings')?.anthropic_api_key === 'sk-ant-x'],
  ['Hugging Face token', 'runpod', (d) => d.getByTestId('cfg-hf-token').fill('hf_abcdef'), (d) => d.getByTestId('cfg-hf-token').fill(''), (api) => put(api, '/settings')?.hf_token === 'hf_abcdef'],
  ['FAL API key', 'runpod', (d) => d.getByTestId('cfg-fal-key').fill('fal_id:fal_secret_1'), (d) => d.getByTestId('cfg-fal-key').fill(''), (api) => put(api, '/settings')?.fal_api_key === 'fal_id:fal_secret_1'],
  ['agents: named yes (switch)', 'runpod', (d) => d.getByTestId('cfg-agent-named-yes').check(), (d) => d.getByTestId('cfg-agent-named-yes').uncheck(), (api) => put(api, '/settings')?.agent_named_yes_required === true],
  ['agents: spend cap (number)', 'runpod', (d) => d.getByTestId('cfg-agent-cap').fill('75'), (d) => d.getByTestId('cfg-agent-cap').fill('0'), (api) => put(api, '/settings')?.agent_spend_cap_usd === 75],
  // Pod volume and defaults
  ['mount path (text)', 'volume', (d) => d.getByTestId('cfg-mount').fill('/mnt/work'), (d) => d.getByTestId('cfg-mount').fill('/workspace'), (api) => cfgPut(api)?.mount_path === '/mnt/work'],
  ['image (text)', 'volume', (d) => d.getByTestId('cfg-image').fill('ghcr.io/example/other:v1'), (d) => d.getByTestId('cfg-image').fill('ghcr.io/example/comfy-app:v26'), (api) => cfgPut(api)?.image === 'ghcr.io/example/other:v1'],
  ['image: the clear button', 'volume', (d) => d.getByTestId('cfg-image-clear').click(), (d) => d.getByTestId('cfg-image').fill('ghcr.io/example/comfy-app:v26'), (api) => cfgPut(api)?.image === ''],
  ['image: the Latest menu entry', 'volume', async (d) => { await d.getByTestId('cfg-image-menu').locator('button').first().click(); await d.getByTestId('cfg-image-latest').click() }, (d) => d.getByTestId('cfg-image').fill('ghcr.io/example/comfy-app:v26'), (api) => cfgPut(api)?.image === 'latest'],
  ['registry credential (text)', 'volume', (d) => d.getByTestId('cfg-registry-auth').fill('cred123'), (d) => d.getByTestId('cfg-registry-auth').fill(''), (api) => cfgPut(api)?.registry_auth_id === 'cred123'],
  ['idle stop minutes (number)', 'volume', (d) => d.getByTestId('cfg-idle').fill('45'), (d) => d.getByTestId('cfg-idle').fill('30'), (api) => cfgPut(api)?.idle_stop_minutes === 45],
  ['default VAE (text)', 'volume', (d) => d.getByTestId('cfg-vae').fill('my_vae.safetensors'), (d) => d.getByTestId('cfg-vae').fill(''), (api) => cfgPut(api)?.models?.vae === 'my_vae.safetensors'],
  ['default diffusion model (text)', 'volume', (d) => d.getByTestId('cfg-diffusion').fill('my_dit.safetensors'), (d) => d.getByTestId('cfg-diffusion').fill(''), (api) => cfgPut(api)?.models?.diffusion_model === 'my_dit.safetensors'],
  ['parallel syncs (number)', 'volume', (d) => d.getByTestId('cfg-sync-parallel').fill('4'), (d) => d.getByTestId('cfg-sync-parallel').fill('8'), (api) => cfgPut(api)?.sync_parallel === 4],
  ['volume sync workers (number)', 'volume', (d) => d.getByTestId('cfg-volume-sync-workers').fill('20'), (d) => d.getByTestId('cfg-volume-sync-workers').fill('12'), (api) => cfgPut(api)?.volume_sync_workers === 20],
  ['single-part S3 uploads (switch)', 'volume', (d) => d.getByTestId('cfg-s3-single-part').check(), (d) => d.getByTestId('cfg-s3-single-part').uncheck(), (api) => cfgPut(api)?.s3_single_part === true],
  ['apply by default (switch)', 'volume', (d) => d.getByTestId('cfg-apply-default').uncheck(), (d) => d.getByTestId('cfg-apply-default').check(), (api) => cfgPut(api)?.apply_by_default === false],
  ['pull on any card (switch)', 'volume', (d) => d.getByTestId('cfg-pull-any-card').uncheck(), (d) => d.getByTestId('cfg-pull-any-card').check(), (api) => cfgPut(api)?.pull_any_card === false],
  ['import cap (switch)', 'volume', (d) => d.getByTestId('cfg-import-cap-enabled').uncheck(), (d) => d.getByTestId('cfg-import-cap-enabled').check(), (api) => cfgPut(api)?.import_cap_enabled === false],
  ['import: most pods (number)', 'volume', (d) => d.getByTestId('cfg-import-max-pods').fill('5'), (d) => d.getByTestId('cfg-import-max-pods').fill('2'), (api) => cfgPut(api)?.import_max_pods === 5],
  ['import: cost cap (number)', 'volume', (d) => d.getByTestId('cfg-import-cost-cap').fill('80'), (d) => d.getByTestId('cfg-import-cost-cap').fill('50'), (api) => cfgPut(api)?.import_cost_cap_usd === 80],
  ['no-spend mode (switch)', 'volume', (d) => d.getByTestId('cfg-dry-run').check(), (d) => d.getByTestId('cfg-dry-run').uncheck(), (api) => cfgPut(api)?.dry_run === true],
  ['Clear Depth Working Passes (switch, its own file)', 'volume', (d) => d.getByTestId('cfg-clear-depth').check(), (d) => d.getByTestId('cfg-clear-depth').uncheck(), (api) => put(api, '/depth-cleanup')?.enabled === true],
  // Folders
  ['folder on this PC (text)', 'folders', (d) => row(d, 'project').getByTestId('folder-local').fill('/Users/me/project'), (d) => row(d, 'project').getByTestId('folder-local').fill(''), (api) => cfgPut(api)?.folders?.project === '/Users/me/project'],
  ['folder: its pod path (text)', 'folders', (d) => row(d, 'project').getByTestId('folder-pod-path').fill('/workspace/proj2'), (d) => row(d, 'project').getByTestId('folder-pod-path').fill('/workspace/project'), (api) => cfgPut(api)?.containers?.project === '/workspace/proj2'],
  ['folder: the Sync tick (checkbox)', 'folders', (d) => row(d, 'project').getByTestId('folder-sync').click(), (d) => row(d, 'project').getByTestId('folder-sync').click(), (api) => cfgPut(api)?.sync_folders?.project !== undefined],
  ['folder: required (switch)', 'folders', (d) => row(d, 'plates').getByTestId('folder-required').check(), (d) => row(d, 'plates').getByTestId('folder-required').uncheck(), (api) => cfgPut(api)?.required?.plates === true],
  ['folder: exclude list (textarea)', 'folders', (d) => row(d, 'plates').getByTestId('config-folder-exclude').fill('CANALV2/'), (d) => row(d, 'plates').getByTestId('config-folder-exclude').fill(''), (api) => (cfgPut(api)?.folder_excludes?.plates || []).includes('CANALV2/')],
  ['ComfyUI-Shared push list (checkbox)', 'folders', (d) => d.getByTestId('cfg-sync-shared-output').check(), (d) => d.getByTestId('cfg-sync-shared-output').uncheck(), (api) => (cfgPut(api)?.sync_shared || []).includes('output')],
  ['ComfyUI-Shared pull list (checkbox)', 'folders', (d) => d.getByTestId('cfg-pull-shared-input').check(), (d) => d.getByTestId('cfg-pull-shared-input').uncheck(), (api) => (cfgPut(api)?.pull_shared || []).includes('input')],
  ['Output Folder (text)', 'folders', (d) => d.getByTestId('output-folder-input').fill('/Volumes/Big/out'), (d) => d.getByTestId('output-folder-input').fill(''), (api) => cfgPut(api)?.output_folder === '/Volumes/Big/out'],
  ['Outputs window: hide empty folders (checkbox)', 'folders', (d) => d.getByTestId('config-outputs-hide-empty').uncheck(), (d) => d.getByTestId('config-outputs-hide-empty').check(), (api) => cfgPut(api)?.outputs?.hide_empty_folders === false],
  ['sync: leave out (textarea)', 'folders', (d) => d.getByTestId('config-sync-exclude').fill('CANALV2/'), (d) => d.getByTestId('config-sync-exclude').fill(''), (api) => (cfgPut(api)?.sync_exclude || []).includes('CANALV2/')],
  ['sync: delete what is left out (checkbox)', 'folders', (d) => d.getByTestId('config-sync-exclude-delete').check(), (d) => d.getByTestId('config-sync-exclude-delete').uncheck(), (api) => cfgPut(api)?.sync_exclude_delete === true],
  // Environment
  ['environment: a variable added, then removed', 'environment', async (d) => { await d.getByRole('button', { name: 'Add variable' }).click(); await d.getByTestId('cfg-env-key').fill('MY_VAR'); await d.getByTestId('cfg-env-value').fill('1') }, (d) => d.getByRole('button', { name: 'Remove variable' }).click(), (api) => cfgPut(api)?.env?.MY_VAR === '1'],
  // Storage tab: the Panama bucket and the publish destination
  ['Panama access key', 'storage', (d) => d.getByTestId('cfg-panama-access').fill('AKIAEXAMPLE12345'), (d) => d.getByTestId('cfg-panama-access').fill(''), (api) => put(api, '/settings')?.panama_aws_access_key === 'AKIAEXAMPLE12345'],
  ['Panama secret key', 'storage', (d) => d.getByTestId('cfg-panama-secret').fill('panamasecretvalue1234'), (d) => d.getByTestId('cfg-panama-secret').fill(''), (api) => put(api, '/settings')?.panama_aws_secret_key === 'panamasecretvalue1234'],
  ['Panama bucket (text)', 'storage', (d) => d.getByTestId('cfg-panama-bucket').fill('another-bucket'), (d) => d.getByTestId('cfg-panama-bucket-reset').click(), (api) => put(api, '/settings')?.panama_bucket === 'another-bucket'],
  ['Panama region (text)', 'storage', (d) => d.getByTestId('cfg-panama-region').fill('eu-west-1'), (d) => d.getByTestId('cfg-panama-region-reset').click(), (api) => put(api, '/settings')?.panama_region === 'eu-west-1'],
  ['Panama profile (text)', 'storage', (d) => d.getByTestId('cfg-panama-profile').fill('other'), (d) => d.getByTestId('cfg-panama-profile-reset').click(), (api) => put(api, '/settings')?.panama_profile === 'other'],
  ['Panama pull on start (text)', 'storage', (d) => d.getByTestId('cfg-panama-pull').fill('b/rounds/r1=/workspace/comfy-shared/input/r1'), (d) => d.getByTestId('cfg-panama-pull').fill(''), (api) => cfgPut(api)?.env?.S3_PULL === 'b/rounds/r1=/workspace/comfy-shared/input/r1'],
  ['publish destination: prefix (text)', 'storage', (d) => d.getByTestId('publish-s3-prefix').fill('returns/NEW/'), (d) => d.getByTestId('publish-s3-prefix').fill('returns/BKK/'), (api) => put(api, '/publish/settings')?.s3?.prefix === 'returns/NEW/'],
  ['publish destination: signed link hours (number)', 'storage', (d) => d.getByTestId('publish-s3-presign').fill('24'), (d) => d.getByTestId('publish-s3-presign').fill('72'), (api) => put(api, '/publish/settings')?.s3?.presign_hours === 24],
]

test.describe('Default Configuration: Save follows the form', () => {
  test('a freshly opened window has Save disabled, and says nothing is unsaved', async ({ page }) => {
    const d = await openConfig(page, 'volume')
    await expect(d.getByTestId('cfg-idle')).toHaveValue('30')
    await expect(d.getByTestId('config-save')).toBeDisabled()
    await expect(d.getByTestId('config-unsaved')).toHaveCount(0)
    for (const tab of ['folders', 'environment', 'storage', 'adapters', 'runpod']) { await cfgTab(d, tab); await expect(d.getByTestId('config-save')).toBeDisabled() }   // looking is not a change
  })

  for (const [name, tab, change, back, wrote] of CASES) {
    test(`${name}: a change enables Save, putting it back disables it, nothing is written before Save, Save writes it`, async ({ page, api }) => {
      const d = await openConfig(page, tab)
      const save = d.getByTestId('config-save')
      await expect(save).toBeDisabled()
      await change(d)
      await expect(save).toBeEnabled()
      await expect(d.getByTestId('config-unsaved')).toHaveText(t('config.unsaved'))
      expect(writes(api)).toEqual([])   // nothing is written before Save
      await back(d)
      await expect(save).toBeDisabled()
      await expect(d.getByTestId('config-unsaved')).toHaveCount(0)
      await change(d)
      await expect(save).toBeEnabled()
      await save.click()
      await expect(d).toBeHidden()
      expect(wrote(api)).toBe(true)
    })
  }

  test('a custom folder added then removed is a change and then none; a named one is saved', async ({ page, api }) => {
    const d = await openConfig(page, 'folders')
    const save = d.getByTestId('config-save')
    await d.getByTestId('add-folder').click()
    await expect(save).toBeEnabled()
    await d.getByTestId('custom-remove').click()
    await expect(save).toBeDisabled()
    await d.getByTestId('add-folder').click()
    await d.getByTestId('custom-name').fill('extra'); await d.getByTestId('custom-local').fill('/Users/me/extra')
    expect(writes(api)).toEqual([])
    await save.click(); await expect(d).toBeHidden()
    expect(cfgPut(api).custom.find((c) => c.name === 'extra')).toMatchObject({ local: '/Users/me/extra' })
  })

  test('the card choice is a change too: Choose Card, then back to the stock list', async ({ page, api }) => {
    const d = await openConfig(page, 'volume')
    const save = d.getByTestId('config-save')
    await d.getByTestId('cfg-choose-card-btn').click()
    const m = page.getByTestId('choose-card-modal')
    await m.getByTestId('dc-dc-filter').selectOption('')
    await m.locator('[data-testid="dc-card-row"][data-card="RTX 4090"] [data-testid="dc-chip"][data-dc="EU-RO-1"]').click()
    await m.getByRole('button', { name: 'Use these cards' }).click()
    await expect(save).toBeEnabled()
    expect(writes(api)).toEqual([])
    await save.click(); await expect(d).toBeHidden()
    expect(cfgPut(api)).toMatchObject({ data_center_id: 'EU-RO-1', default_gpu: 'rtx4090' })
  })

  test('the volume menu is a change (and the datacenter it brings along): Save writes both', async ({ page, api }) => {
    const d = await openConfig(page, 'volume')
    const save = d.getByTestId('config-save')
    await d.getByTestId('cfg-volume').selectOption('vol1')
    await expect(save).toBeEnabled()
    expect(writes(api)).toEqual([])
    await save.click(); await expect(d).toBeHidden()
    expect(cfgPut(api)).toMatchObject({ network_volume_id: 'vol1', data_center_id: 'EU-RO-1' })
  })

  test('a window that is saved is clean again (a second change enables Save once more)', async ({ page, api }) => {
    const d = await openConfig(page, 'volume')
    await d.getByTestId('cfg-idle').fill('45')
    await d.getByTestId('config-save').click(); await expect(d).toBeHidden()
    expect(cfgPut(api).idle_stop_minutes).toBe(45)
    await page.getByTestId('open-config').click()
    const d2 = modal(page, t('config.title')); await cfgTab(d2, 'volume')
    await expect(d2.getByTestId('cfg-idle')).toHaveValue('45')
    await expect(d2.getByTestId('config-save')).toBeDisabled()
    await d2.getByTestId('cfg-idle').fill('46')
    await expect(d2.getByTestId('config-save')).toBeEnabled()
  })
})

const podPanel = async (page) => {
  await page.goto('/')
  await podCard(page, 'ComfyUI-Dev').getByTestId('pod-config').click()
  const panel = modal(page, t('config.podTitle', { name: 'ComfyUI-Dev' }))
  await expect(panel.getByTestId('cfg-tabs')).toBeVisible()
  return panel
}
const podPuts = (api) => api.calls.filter((c) => c.method === 'PUT' && /^\/pods\/[^/]+\/config$/.test(c.path))
const renames = (api) => api.calls.filter((c) => /\/rename$/.test(c.path) || (c.method === 'PUT' && /^\/pods\/[^/]+\/name$/.test(c.path)))

const POD_CASES = [
  ['idle stop minutes (number)', 'volume', (d) => d.getByTestId('cfg-idle').fill('45'), (d) => d.getByTestId('cfg-idle').fill('30'), (b) => b.idle_stop_minutes === 45],
  ['mount path (text)', 'volume', (d) => d.getByTestId('cfg-mount').fill('/mnt/work'), (d) => d.getByTestId('cfg-mount').fill('/workspace'), (b) => b.mount_path === '/mnt/work'],
  ['parallel syncs (number)', 'volume', (d) => d.getByTestId('cfg-sync-parallel').fill('4'), (d) => d.getByTestId('cfg-sync-parallel').fill('8'), (b) => b.sync_parallel === 4],
  ['folder on this PC (text)', 'folders', (d) => row(d, 'project').getByTestId('folder-local').fill('/Users/me/project'), (d) => row(d, 'project').getByTestId('folder-local').fill(''), (b) => b.folders.project === '/Users/me/project'],
  ['folder: its pod path (text)', 'folders', (d) => row(d, 'project').getByTestId('folder-pod-path').fill('/workspace/proj2'), (d) => row(d, 'project').getByTestId('folder-pod-path').fill('/workspace/project'), (b) => b.containers?.project === '/workspace/proj2'],
  ['folder: exclude list (textarea; a pod\'s own list put back is Use The Default)', 'folders', (d) => row(d, 'plates').getByTestId('config-folder-exclude').fill('CANALV2/'), (d) => d.locator('[data-testid="config-folder-exclude-use-default"][data-folder="plates"]').click(), (b) => (b.folder_excludes?.plates || []).includes('CANALV2/')],
  ['ComfyUI-Shared push list (checkbox)', 'folders', (d) => d.getByTestId('cfg-sync-shared-output').check(), (d) => d.getByTestId('cfg-sync-shared-output').uncheck(), (b) => b.sync_shared.includes('output')],
  ['Output Folder (text)', 'folders', (d) => d.getByTestId('output-folder-input').fill('/Volumes/Big/out'), (d) => d.getByTestId('output-folder-input').fill(''), (b) => b.output_folder === '/Volumes/Big/out'],
  ['environment: a variable added, then removed', 'environment', async (d) => { await d.getByRole('button', { name: 'Add variable' }).click(); await d.getByTestId('cfg-env-key').fill('MY_VAR'); await d.getByTestId('cfg-env-value').fill('1') }, (d) => d.getByRole('button', { name: 'Remove variable' }).click(), (b) => b.env?.MY_VAR === '1'],
  ['render: where (select)', 'options', (d) => d.getByTestId('config-render-where').selectOption('pod'), (d) => d.getByTestId('config-render-where').selectOption('auto'), (b) => b.render?.where === 'pod'],
  ['render: codec (checkbox)', 'options', (d) => d.getByTestId('config-render-codec-h264').check(), (d) => d.getByTestId('config-render-codec-h264').uncheck(), (b) => (b.render?.codecs || []).includes('h264')],
  ['render: kind (radio)', 'options', (d) => d.getByTestId('config-render-kind-proxy').check(), (d) => d.getByTestId('config-render-kind-review').check(), (b) => b.render?.kind === 'proxy'],
  ['render: proxy width (select)', 'options', (d) => d.getByTestId('config-render-proxy-width').selectOption('1280'), (d) => d.getByTestId('config-render-proxy-width').selectOption('source'), (b) => b.render?.proxy_width === 1280],
  ['render: skip existing (checkbox)', 'options', (d) => d.getByTestId('config-render-skip-existing').click(), (d) => d.getByTestId('config-render-skip-existing').click(), (b) => b.render?.skip_existing !== undefined],
]

test.describe('a pod\'s own configuration: Apply follows the form', () => {
  test('a freshly opened panel has Apply disabled', async ({ page }) => {
    const p = await podPanel(page)
    await expect(p.getByTestId('cfg-idle')).toHaveValue('30')
    await expect(p.getByTestId('config-apply')).toBeDisabled()
    await expect(p.getByTestId('config-unsaved')).toHaveCount(0)
  })

  for (const [name, tab, change, back, wrote] of POD_CASES) {
    test(`${name}: a change enables Apply, putting it back disables it, nothing is sent before Apply, Apply sends it`, async ({ page, api }) => {
      const p = await podPanel(page)
      await cfgTab(p, tab)
      const apply = p.getByTestId('config-apply')
      await expect(apply).toBeDisabled()
      await change(p)
      await expect(apply).toBeEnabled()
      await expect(p.getByTestId('config-unsaved')).toBeVisible()
      expect(podPuts(api)).toEqual([])
      await back(p)
      await expect(apply).toBeDisabled()
      await change(p)
      await expect(apply).toBeEnabled()
      await apply.click()
      await expect(p).toBeHidden()
      expect(wrote(podPuts(api).at(-1).body)).toBe(true)
      expect(api.state.mounts.config.idle_stop_minutes).toBe(30)   // the default is not changed
    })
  }

  test('the pod title is an edit like the others: it enables Apply, writes nothing until Apply, and Apply renames the pod', async ({ page, api }) => {
    const p = await podPanel(page)
    const apply = p.getByTestId('config-apply')
    await p.getByTestId('cfg-pod-name').fill('cgi-042 plates')
    await expect(apply).toBeEnabled()
    await expect(podCard(page, 'ComfyUI-Dev')).toBeVisible()   // not renamed yet
    expect(renames(api)).toEqual([])
    await p.getByTestId('cfg-pod-name').fill('ComfyUI-Dev')
    await expect(apply).toBeDisabled()
    await p.getByTestId('cfg-pod-name').fill('cgi-042 plates')
    await apply.click()
    await expect(podCard(page, 'cgi-042 plates')).toBeVisible()
  })
})
