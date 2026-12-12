import { test, expect, openCreatePod, cfgTab, modal, podCard, touchConfig } from './fixtures'
import { t } from './i18n'

// The Output Folder on this PC (docs/ADR-095): Default Configuration > Folders, the new-pod form and Import Rounds' Folders And Sync. The fake core: no disk, no service.
const FOLDERS = { project: '/Users/me/project', plates: '/Users/me/plates', 'comfy-shared': '/Users/me/ComfyUI-Shared' }
const DEFAULT = '/Users/me/ComfyUI-Shared/output', DRIVE = '/Volumes/Rushes é/renders 4K'
const setup = (api, extra = {}) => { api.state.mounts.config.folders = { ...FOLDERS }; Object.assign(api.state.mounts.config, { network_volume_id: 'vol1', data_center_id: 'EU-RO-1', ...extra }); api.state.mounts.stored = true }
const field = (scope) => scope.getByTestId('output-folder')
const input = (scope) => field(scope).getByTestId('output-folder-input')
const type = async (scope, value) => { await input(scope).fill(value); await input(scope).blur() }
const openFoldersTab = async (page) => { await page.getByTestId('open-config').click(); const d = modal(page, t('config.title')); await cfgTab(d, 'folders'); return d }
const save = (d) => d.getByRole('button', { name: t('config.save'), exact: true }).click()

test('Default Configuration: empty by default, with the folder in use and its free space; an untouched save adds nothing', async ({ page, api }) => {
  setup(api)
  await page.goto('/')
  const d = await openFoldersTab(page)
  await expect(input(d)).toHaveValue('')
  await expect(input(d)).toHaveAttribute('placeholder', DEFAULT)
  await expect(field(d).getByTestId('output-folder-where')).toContainText(DEFAULT)
  await expect(field(d).getByTestId('output-folder-free')).toContainText('free')
  await expect(field(d).getByTestId('output-folder-clear')).toHaveCount(0)
  await expect(d.getByTestId('config-save')).toBeDisabled()   // nothing changed: nothing to save
  await touchConfig(d); await save(d)
  await expect.poll(() => api.state.mountPuts?.length).toBe(1)
  expect(api.state.mountPuts[0]).not.toHaveProperty('output_folder')
})

test('Default Configuration: a folder is saved with the whole configuration, comes back, and can be cleared', async ({ page, api }) => {
  setup(api)
  await page.goto('/')
  let d = await openFoldersTab(page)
  await type(d, DRIVE)
  await expect(field(d).getByTestId('output-folder-where')).toContainText(DRIVE)
  await save(d)
  await expect.poll(() => api.state.mountPuts?.length).toBe(1)
  expect(api.state.mountPuts[0]).toMatchObject({ output_folder: DRIVE, folders: FOLDERS })
  d = await openFoldersTab(page)
  await expect(input(d)).toHaveValue(DRIVE)
  await field(d).getByTestId('output-folder-clear').click()
  await expect(input(d)).toHaveValue('')
  await expect(field(d).getByTestId('output-folder-where')).toContainText(DEFAULT)
  await save(d)
  await expect.poll(() => api.state.mountPuts.length).toBe(2)
  expect(api.state.mountPuts[1].output_folder).toBe('')
})

test('Default Configuration: a folder that cannot be used says why, and shows no free space it does not know', async ({ page, api }) => {
  setup(api, { output_folder: '/Volumes/Gone/out' })
  api.state.outputInfo = { '/Volumes/Gone/out': { problem: 'the Output Folder /Volumes/Gone/out is not there (is its drive connected?)', free_bytes: null } }
  await page.goto('/')
  const d = await openFoldersTab(page)
  await expect(field(d).getByTestId('output-folder-problem')).toContainText('is its drive connected?')
  await expect(field(d).getByTestId('output-folder-free')).toHaveCount(0)
  await type(d, DRIVE)
  await expect(field(d).getByTestId('output-folder-problem')).toHaveCount(0)
})

test('Default Configuration: Browse puts the chosen folder in the field', async ({ page, api }) => {
  setup(api)
  await page.goto('/')
  const d = await openFoldersTab(page)
  await field(d).getByTestId('output-folder-browse').click()
  const picker = modal(page, t('outputFolder.pick'))
  await expect(picker).toBeVisible()
  await picker.getByRole('button', { name: t('picker.cancel'), exact: true }).click()
  await expect(input(d)).toHaveValue('')
})

async function podForm(page) {
  await page.goto('/')
  await openCreatePod(page)
  await page.locator('#pod-name').fill('ComfyUI-Test')
  await page.getByTestId('pod-folders-toggle').click()
  return page.getByTestId('pod-folders')
}
const created = (api) => api.calls.filter((c) => c.method === 'POST' && c.path === '/pods')

test('new pod: empty shows the saved folder; one typed goes with this pod only and is gone for the next', async ({ page, api }) => {
  setup(api, { output_folder: '/Volumes/Saved/out' })
  const f = await podForm(page)
  await expect(input(f)).toHaveValue('')
  await expect(input(f)).toHaveAttribute('placeholder', '/Volumes/Saved/out')
  await type(f, DRIVE)
  await expect(page.getByTestId('pod-folders-changed')).toBeVisible()
  await page.getByTestId('pod-submit').click()
  await expect.poll(() => created(api).length).toBe(1)
  expect(created(api)[0].body.folders).toEqual({ output: DRIVE })
  expect(api.state.mountPuts || []).toHaveLength(0)
  await expect(page.locator('#pod-name')).toBeHidden()
  await openCreatePod(page)
  if (!(await page.getByTestId('pod-folders').isVisible())) await page.getByTestId('pod-folders-toggle').click()
  await expect(input(page.getByTestId('pod-folders'))).toHaveValue('')
})

test('new pod: cleared again, the request carries no folders', async ({ page, api }) => {
  setup(api)
  const f = await podForm(page)
  await type(f, DRIVE)
  await field(f).getByTestId('output-folder-clear').click()
  await expect(page.getByTestId('pod-folders-changed')).toHaveCount(0)
  await page.getByTestId('pod-submit').click()
  await expect.poll(() => created(api).length).toBe(1)
  expect(created(api)[0].body).not.toHaveProperty('folders')
})

test('new pod: the default shown follows a ComfyUI-Shared changed for this pod', async ({ page, api }) => {
  setup(api)
  const f = await podForm(page)
  const shared = f.locator('[data-testid="folders-row"][data-key="comfy-shared"]').getByTestId('folders-local')
  await shared.fill('/Users/me/Other-Shared'); await shared.blur()
  await expect(input(f)).toHaveAttribute('placeholder', '/Users/me/Other-Shared/output')
})

test('Import Rounds: its own Output Folder is planned, summed up and sent; the default is not written', async ({ page, api }) => {
  setup(api)
  await page.goto('/')
  await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  await dlg.getByTestId('import-round-option').first().locator('input').check()
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-next').click()
  await type(dlg, DRIVE)
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-run').check()
  await dlg.getByTestId('import-round-volume').selectOption('vol1')
  await dlg.getByTestId('import-round-approved-by').fill('Lucas')
  await expect(dlg.getByTestId('import-round-folders-line')).toHaveText(t('importRound.foldersOwnLine'))
  await expect.poll(() => api.calls.filter((c) => c.method === 'POST' && c.path === '/queue/plan').at(-1)?.body.folders).toEqual({ output: DRIVE })
  await dlg.getByTestId('import-round-start').click()
  await expect.poll(() => api.state.importManyBodies?.length).toBe(1)
  expect(api.state.importManyBodies[0].folders).toEqual({ output: DRIVE })
  expect(api.state.mountPuts || []).toHaveLength(0)
})

// ----- the hand downloads: the Outputs window's Save goes there too -----
const plans = (api) => (api.state.sourcesync?.calls || []).filter((c) => c.plan).map((c) => c.plan)
async function volumeClip(page, api) {
  for (const p of api.state.pods) { p.status = 'stopped'; p.web_ui_url = null; p.uptime_seconds = null }
  api.state.history.runs = {}; api.state.s3Outputs = { files: [{ key: 'proxy_v004/archival-080/clip/clip.mp4', bytes: 9000, modified: '2026-11-16T08:00:00' }] }
  await page.goto('/')
  await podCard(page, 'ComfyUI-Dev').getByTestId('pod-outputs').click()
  const m = page.getByTestId('pod-outputs-modal')
  await m.getByTestId('pod-outputs-source-arrow').click()
  await m.getByTestId('pod-outputs-source-option').filter({ hasText: /^\s*Volume \(\d+\)/ }).click()
  for (const n of ['proxy_v004', 'archival-080', 'clip']) await m.locator(`[data-testid="pod-outputs-folder"][data-name="${n}"]`).click()
  return m
}
const saveClip = async (m, api) => {
  await m.getByTestId('outputs-save-shared').first().click()
  await expect(m.getByTestId('bucket-download-plan')).toBeVisible()
  return plans(api).at(-1)
}

test('Outputs, Save: with no Output Folder it is ComfyUI-Shared/output, as before', async ({ page, api }) => {
  setup(api)
  const m = await volumeClip(page, api)
  await expect(m.getByTestId('outputs-save-shared').first()).toHaveText(t('volumes.saveShared'))
  expect((await saveClip(m, api)).dest_dir).toBe(`${DEFAULT}/proxy_v004/archival-080/clip`)
})

test('Outputs, Save: with one saved, the button says so and the files go there, in the same sub-folders', async ({ page, api }) => {
  setup(api, { output_folder: DRIVE })
  const m = await volumeClip(page, api)
  await expect(m.getByTestId('outputs-save-shared').first()).toHaveText(t('volumes.saveOutput'))
  expect((await saveClip(m, api)).dest_dir).toBe(`${DRIVE}/proxy_v004/archival-080/clip`)
})

test('Outputs, Save: a pod with its own Output Folder saves there', async ({ page, api }) => {
  setup(api, { output_folder: DRIVE })
  api.state.podConfigs['pod-aaaaaaaa'] = { ...api.state.mounts.config, output_folder: '/Volumes/Pod/out' }
  const m = await volumeClip(page, api)
  await expect(m.getByTestId('outputs-save-shared').first()).toHaveText(t('volumes.saveOutput'))
  expect((await saveClip(m, api)).dest_dir).toBe('/Volumes/Pod/out/proxy_v004/archival-080/clip')
})

// ----- Explore of a bucket, and a volume's own files -----
const openStorageWindow = async (page) => { await page.goto('/'); await page.getByTestId('open-shared').click(); await page.getByTestId('shared-volumes').click(); return modal(page, t('volumes.title')) }

test('Explore: a folder downloaded from a bucket goes into the Output Folder, in the same place', async ({ page, api }) => {
  setup(api, { output_folder: DRIVE })
  api.state.storage = { adapters: [{ id: 'wasabi', name: 'Wasabi', builtin: true, kind: 'wasabi', enabled: true, endpoint: 'https://s3.wasabisys.com', region: 'eu-central-1', bucket: 'bh-wasabi', prefix: '', ready: true, key_hint: '...5678' }] }
  const d = await openStorageWindow(page)
  await d.locator('[data-testid="volume-storage"][data-id="wasabi"]').getByTestId('volume-storage-explore').click()
  const m = page.getByTestId('bucket-modal')
  await m.locator('[data-testid="bucket-row"][data-name="renders"]').getByTestId('bucket-download').click()
  await expect(m.getByTestId('bucket-download-plan')).toBeVisible()
  expect(plans(api).at(-1)).toMatchObject({ prefix: 'renders/', dest_dir: `${DRIVE}/renders` })
})

for (const [saved, where] of [['', 'ComfyUI-Shared'], [DRIVE, 'the Output Folder']]) {
  test(`a volume's files: output/ saves into ${where}; another folder of comfy-shared stays in ComfyUI-Shared`, async ({ page, api }) => {
    setup(api, saved ? { output_folder: saved } : {})
    api.state.levelTree = {
      '/workspace': { folders: ['comfy-shared'], files: [] },
      '/workspace/comfy-shared': { folders: ['output', 'workflows'], files: [] },
      '/workspace/comfy-shared/output': { folders: ['deliver'], files: [] },
    }
    const d = await openStorageWindow(page)
    await d.locator('[data-testid="volume"][data-id="vol2"]').getByTestId('volume-browse').click()
    const m = page.getByTestId('volume-files-modal')
    await m.locator('[data-testid="volume-level-folder"]', { hasText: 'comfy-shared' }).click()
    const saveOf = (name) => m.locator(`[data-testid="volume-level-row"][data-name="${name}"]`).getByTestId('volume-files-save')
    const saveRow = async (name) => {
      const before = plans(api).length
      await saveOf(name).click()
      await expect.poll(() => plans(api).length).toBeGreaterThan(before)
      return plans(api).at(-1)
    }
    const out = saved || DEFAULT
    expect((await saveRow('output')).dest_dir).toBe(out)
    expect((await saveRow('workflows')).dest_dir).toBe('/Users/me/ComfyUI-Shared/workflows')
    await m.locator('[data-testid="volume-level-folder"]', { hasText: 'output' }).click()
    expect((await saveRow('deliver')).dest_dir).toBe(`${out}/deliver`)
  })
}

// the screens at a desk and a laptop: no sideways scroll; the pictures are for looking at (SHOTS=<folder>)
for (const [width, height] of [[1440, 900], [1280, 800]]) {
  test(`the Output Folder fits ${width}x${height}`, async ({ page, api }) => {
    await page.setViewportSize({ width, height })
    setup(api, { output_folder: '/Volumes/A Very Long Drive Name For Renders/Client Work/2026/CanalV2/delivery rounds/outputs' })
    api.state.outputInfo = { [DRIVE]: { problem: `the Output Folder ${DRIVE} is not there (is its drive connected?)`, free_bytes: null } }
    const snap = async (name, dialog) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), name).toBeLessThanOrEqual(0)
      if (dialog) expect(await dialog.locator('.modal-body').first().evaluate((el) => el.scrollWidth - el.clientWidth), name).toBe(0)
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-${width}.png` })
    }
    await page.goto('/')
    const d = await openFoldersTab(page)
    await field(d).scrollIntoViewIfNeeded()
    await snap('output-config', d)
    const f = await podForm(page)
    await type(f, DRIVE)
    await expect(field(f).getByTestId('output-folder-problem')).toBeVisible()
    await field(f).getByTestId('output-folder-problem').scrollIntoViewIfNeeded()
    await snap('output-podform')
    await page.goto('/')
    await page.getByTestId('open-import-round').click()
    const dlg = page.getByTestId('import-round-modal')
    await dlg.getByTestId('import-round-option').first().locator('input').check()
    await dlg.getByTestId('import-round-next').click()
    await dlg.getByTestId('import-round-next').click()
    await field(dlg).scrollIntoViewIfNeeded()
    await snap('output-import')
    const m = await volumeClip(page, api)
    await saveClip(m, api)
    await snap('output-save', page.getByTestId('pod-outputs-modal'))
  })
}
