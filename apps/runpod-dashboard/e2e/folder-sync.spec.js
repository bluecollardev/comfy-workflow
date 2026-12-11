import { test, expect, openCreatePod, queueTab, cfgTab, modal } from './fixtures'
import { t } from './i18n'

// Which folders sync, and where (docs/ADR-095): the Folders of the Default Configuration, the same list on the new-pod form and on Import Rounds' fourth step,
// and Sync Before The Run. The fake core (e2e/fixtures.js); the form's copy is a stand-in (window.__e2eSync): nothing leaves this PC.
const FOLDERS = { project: '/Users/me/project', plates: '/Users/me/plates', 'comfy-shared': '/Users/me/ComfyUI-Shared' }
const withFolders = (api, extra = {}) => { api.state.mounts.config.folders = { ...FOLDERS }; Object.assign(api.state.mounts.config, extra); api.state.mounts.stored = true }
const withVolume = (api, extra = {}) => withFolders(api, { network_volume_id: 'vol1', data_center_id: 'EU-RO-1', ...extra })
const row = (scope, key) => scope.locator(`[data-testid="folders-row"][data-key="${key}"]`)
const calls = (api, method, path) => api.calls.filter((c) => c.method === method && c.path === path)

/** The stand-in for the app's sync job: it records the request; window.__sync.end(result) finishes it. */
async function fakeCopy(page, { auto } = {}) {
  await page.addInitScript((auto) => {
    const listeners = new Set()
    const emit = (e) => { for (const f of [...listeners]) f({ id: window.__sync.req?.pod_id, ...e }) }
    window.__sync = { req: null, cancelled: 0, emit, end: (result) => emit({ kind: 'result', result: { steps: 2, failed: 0, warned: 0, cancelled: false, ...result } }) }
    window.__e2eSync = {
      plan: async () => ({ steps: [], transport: { kind: 's3', reason: 's3' }, shared: null }), count: async () => ({ all: {} }), state: async () => ({ running: false, events: [] }), folders: async () => ({ steps: [] }),
      start: async (req) => { window.__sync.req = req; if (auto) setTimeout(() => window.__sync.end(auto), 50); return { ok: true } },
      cancel: async () => { window.__sync.cancelled += 1; window.__sync.end({ cancelled: true }) },
      onEvent: (f) => { listeners.add(f); return () => listeners.delete(f) },
    }
  }, auto || null)
}

// ----- Default Configuration -----

const openFoldersTab = async (page) => { await page.goto('/'); await page.getByTestId('open-config').click(); const d = modal(page, t('config.title')); await cfgTab(d, 'folders'); return d }
const cfgRow = (d, key) => d.getByTestId(`folder-row-${key}`)

test('Default Configuration: the project and plates pod paths are editable, ComfyUI-Shared and custom_nodes are not; every row has a Sync tick', async ({ page, api }) => {
  withFolders(api)
  const d = await openFoldersTab(page)
  await expect(cfgRow(d, 'project').getByTestId('folder-pod-path')).toHaveValue('/workspace/project')
  await expect(cfgRow(d, 'plates').getByTestId('folder-pod-path')).toHaveValue('/workspace/plates')
  await expect(cfgRow(d, 'comfy-shared').getByTestId('folder-pod-path')).toHaveCount(0)
  await expect(cfgRow(d, 'comfy-shared').getByTestId('folder-pod-fixed')).toBeVisible()
  await expect(cfgRow(d, 'project').getByTestId('folder-sync')).toBeChecked()
  await expect(cfgRow(d, 'plates').getByTestId('folder-sync')).not.toBeChecked()
  await expect(cfgRow(d, 'comfy-shared').getByTestId('folder-sync')).toBeChecked()
  await expect(d.getByTestId('folder-sync-custom-nodes')).not.toBeChecked()
})

test('Default Configuration: a changed pod path and tick are saved; an untouched configuration gets neither', async ({ page, api }) => {
  withFolders(api)
  let d = await openFoldersTab(page)
  await d.getByRole('button', { name: t('config.save'), exact: true }).click()
  await expect.poll(() => api.state.mountPuts?.length).toBe(1)
  expect(api.state.mountPuts[0]).not.toHaveProperty('containers')
  expect(api.state.mountPuts[0].sync_folders || {}).toEqual({})
  await page.getByTestId('open-config').click()
  d = modal(page, t('config.title')); await cfgTab(d, 'folders')
  await cfgRow(d, 'project').getByTestId('folder-pod-path').fill('/workspace/show/project')
  await cfgRow(d, 'project').getByTestId('folder-pod-path').blur()
  await cfgRow(d, 'plates').getByTestId('folder-sync').check()
  await d.getByRole('button', { name: t('config.save'), exact: true }).click()
  await expect.poll(() => api.state.mountPuts.length).toBe(2)
  expect(api.state.mountPuts[1].containers).toEqual({ project: '/workspace/show/project' })
  expect(api.state.mountPuts[1].sync_folders).toEqual({ plates: true })
  expect(api.state.mountPuts[1].folders).toMatchObject(FOLDERS)   // the whole configuration is put, not a piece of it
})

test('Default Configuration: typing the usual pod path again removes the saved other one', async ({ page, api }) => {
  withFolders(api, { containers: { plates: '/workspace/served' } })
  const d = await openFoldersTab(page)
  const path = cfgRow(d, 'plates').getByTestId('folder-pod-path')
  await expect(path).toHaveValue('/workspace/served')
  await path.fill('/workspace/plates'); await path.blur()
  await d.getByRole('button', { name: t('config.save'), exact: true }).click()
  await expect.poll(() => api.state.mountPuts?.length).toBe(1)
  expect(api.state.mountPuts[0].containers).toEqual({})
})

// ----- the new-pod form -----

async function podForm(page, api, copy) {
  await fakeCopy(page, copy || {})
  await page.goto('/')
  await openCreatePod(page)
  await page.locator('#pod-name').fill('ComfyUI-Test')
  await page.getByTestId('pod-folders-toggle').click()
  return page.getByTestId('pod-folders')
}
const submit = (page) => page.getByTestId('pod-submit').click()
const created = (api) => calls(api, 'POST', '/pods')

test('new pod: the folders come filled from the Default Configuration; untouched, the request carries none and no copy runs', async ({ page, api }) => {
  withVolume(api)
  const f = await podForm(page, api)
  await expect(row(f, 'project').getByTestId('folders-local')).toHaveValue(FOLDERS.project)
  await expect(row(f, 'project').getByTestId('folders-pod')).toHaveValue('/workspace/project')
  await expect(row(f, 'comfy-shared').getByTestId('folders-pod-fixed')).toHaveText('/workspace/comfy-shared')
  await expect(row(f, 'project').getByTestId('folders-sync')).toBeChecked()
  await expect(row(f, 'plates').getByTestId('folders-sync')).not.toBeChecked()
  await expect(f.getByTestId('folders-up-output')).not.toBeChecked()
  await expect(f.getByTestId('folders-down-output')).toBeChecked()
  await expect(f.getByTestId('folders-up-plates')).not.toBeChecked()   // plates ride in the same Up and Down lists, off until chosen
  await expect(f.getByTestId('folders-down-plates')).not.toBeChecked()
  await expect(f.getByTestId('folders-reset')).toHaveCount(0)
  await submit(page)
  await expect.poll(() => created(api).length).toBe(1)
  expect(created(api)[0].body).not.toHaveProperty('folders')
  expect(await page.evaluate(() => window.__sync.req)).toBeNull()
})

test('new pod: changed paths and ticks go with this pod only; the Default Configuration is not written', async ({ page, api }) => {
  withVolume(api)
  const f = await podForm(page, api)
  await row(f, 'project').getByTestId('folders-local').fill('/Users/me/other'); await row(f, 'project').getByTestId('folders-local').blur()
  await row(f, 'plates').getByTestId('folders-pod').fill('/workspace/served'); await row(f, 'plates').getByTestId('folders-pod').blur()
  await row(f, 'comfy-shared').getByTestId('folders-sync').uncheck()
  await f.getByTestId('folders-down-workflows').check()
  await f.getByTestId('folders-down-plates').check()
  await expect(page.getByTestId('pod-folders-changed')).toBeVisible()
  await submit(page)
  await expect.poll(() => created(api).length).toBe(1)
  expect(created(api)[0].body.folders).toEqual({ local: { project: '/Users/me/other' }, container: { plates: '/workspace/served' }, sync: { 'comfy-shared': false }, pull_shared: ['output', 'workflows', 'plates'] })
  expect(api.state.mountPuts || []).toHaveLength(0)
})

test('new pod: Reset To Default takes the changes back', async ({ page, api }) => {
  withVolume(api)
  const f = await podForm(page, api)
  await row(f, 'plates').getByTestId('folders-sync').check()
  await f.getByTestId('folders-reset').click()
  await expect(row(f, 'plates').getByTestId('folders-sync')).not.toBeChecked()
  await expect(page.getByTestId('pod-folders-changed')).toHaveCount(0)
})

test('new pod, Sync Before The Run: the pod is made only when the copy has finished', async ({ page, api }) => {
  withVolume(api)
  const f = await podForm(page, api)
  await f.getByTestId('pod-sync-before').check()
  await submit(page)
  await expect(page.getByTestId('pod-sync-progress')).toContainText(t('folders.copying'))
  await page.evaluate(() => { window.__sync.emit({ kind: 'totals', total_files: 4 }); window.__sync.emit({ kind: 'file', key: 'project' }) })
  await expect(page.getByTestId('pod-sync-progress')).toContainText('project: 1 / 4')
  expect(created(api)).toHaveLength(0)
  expect(await page.evaluate(() => window.__sync.req)).toEqual({ pod_id: 'volume:vol1', direction: 'push', existing: 'keep', delete_excluded: false, strict: true })
  await page.evaluate(() => window.__sync.end({}))
  await expect.poll(() => created(api).length).toBe(1)
  await expect(page.getByTestId('pod-sync-progress')).toHaveCount(0)
})

test('new pod, Sync Before The Run: a failed copy makes no pod and says why', async ({ page, api }) => {
  withVolume(api)
  const f = await podForm(page, api)
  await f.getByTestId('pod-sync-before').check()
  await submit(page)
  await page.evaluate(() => { window.__sync.emit({ kind: 'problem', text: 'project: /Users/me/project does not exist on this PC' }); window.__sync.end({ failed: 1 }) })
  await expect(page.getByTestId('pod-form-error')).toContainText('project: /Users/me/project does not exist on this PC. No pod was made.')
  expect(created(api)).toHaveLength(0)
})

test('new pod, Sync Before The Run: Cancel Copy stops it and makes no pod', async ({ page, api }) => {
  withVolume(api)
  const f = await podForm(page, api)
  await f.getByTestId('pod-sync-before').check()
  await submit(page)
  await page.getByTestId('pod-sync-cancel').click()
  await expect(page.getByTestId('pod-form-error')).toContainText(t('folders.copyCancelled'))
  expect(await page.evaluate(() => window.__sync.cancelled)).toBe(1)
  expect(created(api)).toHaveLength(0)
})

test('new pod: plates in the copy need a named yes, and it is sent with the copy', async ({ page, api }) => {
  withVolume(api)
  const f = await podForm(page, api, { auto: { failed: 0 } })
  await f.getByTestId('pod-sync-before').check()
  await expect(f.getByTestId('pod-plates-by')).toHaveCount(0)
  await row(f, 'plates').getByTestId('folders-sync').check()
  await submit(page)
  await expect(page.getByTestId('pod-form-error')).toContainText(t('folders.platesYesNeeded'))
  expect(await page.evaluate(() => window.__sync.req)).toBeNull()
  expect(created(api)).toHaveLength(0)
  await f.getByTestId('pod-plates-by').fill('Lucas')
  await submit(page)
  await expect.poll(() => created(api).length).toBe(1)
  expect(await page.evaluate(() => window.__sync.req)).toMatchObject({ plates: true, approved_by: 'Lucas', folders: { sync: { plates: true } } })
})

test('new pod: without a network volume Sync Before The Run is off and says why', async ({ page, api }) => {
  withFolders(api)
  const f = await podForm(page, api)
  await expect(f.getByTestId('pod-sync-before')).toBeDisabled()
  await expect(f.getByTestId('pod-sync-before-hint')).toHaveText(t('folders.beforeNoVolume'))
})

// ----- Import Rounds -----

const step = (dlg, n) => dlg.locator(`[data-testid="import-round-step"][data-step="${n}"]`)
async function toFolders(page) {
  await page.goto('/')
  await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  await dlg.getByTestId('import-round-option').first().locator('input').check()
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-next').click()
  await expect(row(dlg, 'project')).toBeVisible()
  return dlg
}
async function deploy(dlg) {
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-run').check()
  await dlg.getByTestId('import-round-volume').selectOption('vol1')
  await dlg.getByTestId('import-round-approved-by').fill('Lucas')
}
const imported = async (dlg, api) => { await dlg.getByTestId('import-round-start').click(); await expect.poll(() => api.state.importManyBodies?.length).toBe(1); return api.state.importManyBodies[0] }

test('Import Rounds: Folders And Sync is the third of four steps, between Choose Shots and Configure Deployment', async ({ page, api }) => {
  withVolume(api)
  const dlg = await toFolders(page)
  await expect(dlg.getByTestId('import-round-step')).toHaveText([/Choose Rounds/, /Choose Shots/, /Folders And Sync/, /Configure Deployment/])
  await expect(step(dlg, 3)).toHaveAttribute('data-active', 'true')
  await expect(dlg.getByTestId('import-round-start')).toBeDisabled()
  await expect(dlg.getByTestId('import-round-sync-before')).not.toBeChecked()
  await expect(dlg.getByTestId('import-round-sync-pc')).not.toBeChecked()
  await expect(dlg.getByTestId('import-round-dest-note')).toContainText(t('importRound.destNeedsRun'))
})

test('Import Rounds: untouched, the import carries no folders and no copy', async ({ page, api }) => {
  withVolume(api)
  const dlg = await toFolders(page)
  await deploy(dlg)
  const body = await imported(dlg, api)
  for (const k of ['folders', 'sync_before', 'plates_approved_by']) expect(body).not.toHaveProperty(k)
})

test('Import Rounds: its own folders and Sync Before The Run are sent, planned and summed up; the default is not written; a new window starts from the default again', async ({ page, api }) => {
  withVolume(api)
  const dlg = await toFolders(page)
  await row(dlg, 'project').getByTestId('folders-local').fill('/Users/me/round'); await row(dlg, 'project').getByTestId('folders-local').blur()
  await dlg.getByTestId('import-round-sync-before').check()
  await deploy(dlg)
  await expect(dlg.getByTestId('import-round-sync-before-line')).toHaveText(t('importRound.syncBeforeLine'))
  await expect(dlg.getByTestId('import-round-folders-line')).toHaveText(t('importRound.foldersOwnLine'))
  await expect.poll(() => calls(api, 'POST', '/queue/plan').at(-1).body.folders).toEqual({ local: { project: '/Users/me/round' } })
  expect(await imported(dlg, api)).toMatchObject({ folders: { local: { project: '/Users/me/round' } }, sync_before: true, run_workflows: true })
  expect(api.state.mountPuts || []).toHaveLength(0)
  await page.keyboard.press('Escape')
  await page.getByTestId('open-import-round').click()
  await dlg.getByTestId('import-round-option').first().locator('input').check()
  await step(dlg, 3).click()
  await expect(row(dlg, 'project').getByTestId('folders-local')).toHaveValue(FOLDERS.project)
  await expect(dlg.getByTestId('import-round-sync-before')).not.toBeChecked()
})

test('Import Rounds: plates in Sync Before The Run hold Import until the named yes is given', async ({ page, api }) => {
  withVolume(api)
  const dlg = await toFolders(page)
  await dlg.getByTestId('import-round-sync-before').check()
  await row(dlg, 'plates').getByTestId('folders-sync').check()
  await expect(dlg.getByTestId('import-round-plates-by')).toBeVisible()
  await deploy(dlg)
  await expect(dlg.getByTestId('import-round-start')).toBeDisabled()
  await expect(dlg.getByTestId('import-round-hint')).toHaveText(t('folders.platesYesNeeded'))
  await dlg.getByTestId('import-round-back').click()
  await dlg.getByTestId('import-round-plates-by').fill('Binc')
  await dlg.getByTestId('import-round-next').click()
  expect(await imported(dlg, api)).toMatchObject({ sync_before: true, plates_approved_by: 'Binc', approved_by: 'Lucas', folders: { sync: { plates: true } } })
})

test('Queue: an import with Sync Before The Run says so, and a held run says why', async ({ page, api }) => {
  const why = 'held: the copy before the run did not finish: project does not exist on this PC. No pod is started; Retry the copy and this run goes on.'
  api.state.queue = {
    imports: [{ id: 'imp1', round: 'r1', approved_by: 'Lucas', state: 'active', spent_usd: 0, cap_enabled: true, cost_cap_usd: 50, max_pods: 1, counts: {}, sync_before: { volume_id: 'vol1' }, folders: { sync: { project: true } } }],
    tasks: [{ id: 't0', import_id: 'imp1', round: 'r1', shot: null, kind: 'sync', state: 'failed', error: 'project does not exist on this PC', depends_on: [] },
      { id: 't1', import_id: 'imp1', round: 'r1', shot: 'cgi-043', kind: 'run', state: 'held', error: why, depends_on: ['t0'] }], active: 1,
  }
  await page.goto('/'); await queueTab(page, 'imports')
  const q = page.getByTestId('queue-modal')
  await expect(q.getByTestId('queue-import-folders')).toContainText('Sync Before The Run · folders changed for this import')
  await expect(q.getByTestId('queue-task').filter({ hasText: 'cgi-043' })).toContainText('the copy before the run did not finish')
  await expect(q.getByTestId('queue-task').filter({ hasText: 'sync' }).first().getByTestId('queue-retry')).toBeVisible()
})

// the screens at a desk and a laptop: no sideways scroll; the pictures are for looking at (SHOTS=<folder>)
for (const [width, height] of [[1440, 900], [1280, 800]]) {
  test(`the folder screens fit ${width}x${height}`, async ({ page, api }) => {
    await page.setViewportSize({ width, height })
    withVolume(api, { containers: { plates: '/workspace/served' } })
    const snap = async (name, dialog) => {
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(over, name).toBeLessThanOrEqual(0)
      if (dialog) expect(await dialog.locator('.modal-body').evaluate((el) => el.scrollWidth - el.clientWidth), name).toBe(0)
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-${width}.png` })
    }
    await fakeCopy(page, {})
    const d = await openFoldersTab(page)
    await cfgRow(d, 'project').scrollIntoViewIfNeeded()
    await snap('config', d)
    await d.getByTestId('cfg-sync-shared').scrollIntoViewIfNeeded()
    await snap('config-shared', d)
    await page.goto('/')
    await openCreatePod(page)
    await page.locator('#pod-name').fill('ComfyUI-Test')
    await page.getByTestId('pod-folders-toggle').click()
    await page.getByTestId('pod-sync-before').check()
    await row(page, 'plates').getByTestId('folders-sync').check()
    await page.getByTestId('pod-folders').scrollIntoViewIfNeeded()
    await snap('podform')
    await page.getByTestId('pod-plates-by').fill('Lucas')
    await submit(page)
    await page.getByTestId('pod-sync-progress').scrollIntoViewIfNeeded()
    await snap('podform-copying')
  })
}

// ----- edge cases -----

test('new pod: paths with spaces and letters outside ASCII are sent exactly as typed', async ({ page, api }) => {
  withVolume(api)
  const f = await podForm(page, api, { auto: { failed: 0 } })
  const path = '/Users/me/Mes Plans é ü 日本 (v2) & co'
  await row(f, 'project').getByTestId('folders-local').fill(path); await row(f, 'project').getByTestId('folders-local').blur()
  await f.getByTestId('pod-sync-before').check()
  await submit(page)
  await expect.poll(() => created(api).length).toBe(1)
  expect(created(api)[0].body.folders.local.project).toBe(path)
  expect(await page.evaluate(() => window.__sync.req.folders.local.project)).toBe(path)
})

test('new pod: what one pod was given does not come back for the next', async ({ page, api }) => {
  withVolume(api)
  const f = await podForm(page, api, { auto: { failed: 0 } })
  await row(f, 'plates').getByTestId('folders-sync').check()
  await f.getByTestId('pod-sync-before').check()
  await f.getByTestId('pod-plates-by').fill('Lucas')
  await submit(page)
  await expect.poll(() => created(api).length).toBe(1)
  await page.evaluate(() => { window.__sync.req = null })
  await expect(page.locator('#pod-name')).toBeHidden()   // the form closes itself
  await openCreatePod(page)
  await page.locator('#pod-name').fill('Second')
  await expect(row(f, 'plates').getByTestId('folders-sync')).not.toBeChecked()
  await expect(f.getByTestId('pod-sync-before')).not.toBeChecked()
  await submit(page)
  await expect.poll(() => created(api).length).toBe(2)
  expect(created(api)[1].body).not.toHaveProperty('folders')
  expect(await page.evaluate(() => window.__sync.req)).toBeNull()
})

test('new pod: while the copy runs a second submit does nothing', async ({ page, api }) => {
  withVolume(api)
  const f = await podForm(page, api)
  await f.getByTestId('pod-sync-before').check()
  await submit(page)
  await expect(page.getByTestId('pod-submit')).toBeDisabled()
  await expect(page.getByTestId('pod-reset')).toBeDisabled()
  await page.locator('#pod-name').press('Enter')
  await page.evaluate(() => window.__sync.end({}))
  await expect.poll(() => created(api).length).toBe(1)
  await page.waitForTimeout(500)
  expect(created(api)).toHaveLength(1)
})

test('new pod: mounts off hides the folders and sends none, even after changes', async ({ page, api }) => {
  withVolume(api)
  const f = await podForm(page, api)
  await row(f, 'project').getByTestId('folders-sync').uncheck()
  await f.getByTestId('pod-sync-before').check()
  await page.locator('#pod-mounts').uncheck()
  await expect(page.getByTestId('pod-folders')).toHaveCount(0)
  await submit(page)
  await expect.poll(() => created(api).length).toBe(1)
  expect(created(api)[0].body).not.toHaveProperty('folders')
  expect(await page.evaluate(() => window.__sync.req)).toBeNull()
})

test('Import Rounds: going back and forth keeps this import\'s changes', async ({ page, api }) => {
  withVolume(api)
  const dlg = await toFolders(page)
  await row(dlg, 'plates').getByTestId('folders-pod').fill('/workspace/served'); await row(dlg, 'plates').getByTestId('folders-pod').blur()
  await dlg.getByTestId('import-round-back').click()
  await dlg.getByTestId('import-round-next').click()
  await expect(row(dlg, 'plates').getByTestId('folders-pod')).toHaveValue('/workspace/served')
  await deploy(dlg)
  expect((await imported(dlg, api)).folders).toEqual({ container: { plates: '/workspace/served' } })
})

test('Import Rounds: a path the core refuses is said on the step', async ({ page, api }) => {
  withVolume(api)
  const why = 'project: the pod path is under the mount path (/workspace/...), not "/etc"'
  await page.route('**/queue/plan', async (r) => (r.request().postDataJSON()?.folders ? r.fulfill({ status: 400, json: { detail: why } }) : r.fallback()))
  const dlg = await toFolders(page)
  await row(dlg, 'project').getByTestId('folders-pod').fill('/etc'); await row(dlg, 'project').getByTestId('folders-pod').blur()
  await expect(dlg.getByTestId('import-round-error')).toContainText(why)
})
