import { test, expect, podCard, openVolumeSync, openVolumes } from './fixtures'
import { t } from './i18n'

// The Sync window's From and To (docs/ADR-067): two dropdowns of places (Local PC, storages, network volumes with S3) and a Swap button; the title, the push or pull and the sections below follow them.
// The Storage target sections (ADR-066), the Download section, and the shared Folders table.
// The core is faked: state.volumesync / state.sourcesync and state.storage in e2e/fixtures.js. The page treats a present window.core as the whole app, so the pod sync calls are a stand-in (window.__e2eSync).
const ADAPTERS = () => JSON.parse(JSON.stringify([
  { id: 'publish-s3', name: 'Panama BH (S3)', builtin: true, kind: 'publish', enabled: true, endpoint: '', region: 'us-west-2', bucket: 'bh-panama', prefix: 'returns/', ready: true, key_hint: '' },
  { id: 'wasabi', name: 'Wasabi', builtin: true, kind: 'wasabi', enabled: true, endpoint: 'https://s3.wasabisys.com', region: 'eu-central-1', bucket: 'bh-wasabi', prefix: '', ready: true, key_hint: '…1111' },
  { id: 'other', name: 'Other Bucket', builtin: false, kind: 'custom', enabled: true, endpoint: 'https://s3.example.com', region: 'us-east-1', bucket: 'other', prefix: '', ready: true, key_hint: '…2222' },
  { id: 'mine', name: 'My Bucket', builtin: false, kind: 'custom', enabled: true, endpoint: 'https://s3.example.com', region: 'us-east-1', bucket: 'mine', prefix: '', ready: true, key_hint: '…3333', default: true },
  { id: 'b2', name: 'Backblaze B2', builtin: false, kind: 'custom', enabled: false, endpoint: '', region: '', bucket: '', prefix: '', ready: false, problem: 'Add a bucket', key_hint: '' },
]))
async function openSync(page, api, extra = {}, volume = 'vol1', via = '') {
  api.state.storage = { adapters: ADAPTERS() }
  Object.assign(api.state, extra)
  await page.addInitScript(() => {
    window.__e2eSync = {
      plan: async (req) => (window.__plans = (window.__plans || []).concat([req]), { steps: [{ key: 'project', local: '/Users/me/project', remote: '/workspace/project' }, { key: 'comfy-shared', local: '/Users/me/ComfyUI-Shared', remote: '/workspace/ComfyUI-Shared' }, { key: 'workflows', local: '/Users/me/workflows', remote: '/workspace/workflows' }], transport: String(req.pod_id).startsWith('pod-') ? { kind: 'ssh', reason: 'ssh' } : { kind: 's3', reason: 'over S3' }, shared: null }),
      count: async () => ({ pending: false, all: { total_files: 10, total_bytes: 1e9 } }), start: async (req) => { window.__started = req; return { ok: true } }, cancel: async () => ({ ok: true }), state: async () => ({ running: false, events: [] }),
      onEvent: () => () => {}, folders: async () => ({ steps: [] }),
    }
  })
  await page.goto('/')
  let d
  if (via === 'local') { await openVolumes(page); await page.locator('.modal.show', { hasText: 'Network Volumes' }).getByTestId('volume-local').getByTestId('volume-local-sync').click(); d = page.getByTestId('sync-modal') } else d = await openVolumeSync(page, volume)
  await expect(d.getByTestId('sync-route')).toBeVisible()
  await expect(d.locator('[data-testid="sync-to-option"][data-kind="storage"]').first()).toBeAttached()
  return d
}
const sel = (d, side) => d.getByTestId(`sync-${side}`)
const opt = (d, side, kind, id) => d.locator(`[data-testid="sync-${side}-option"][data-kind="${kind}"]${id ? `[data-id="${id}"]` : ''}`)
const texts = (d, side) => sel(d, 'from' === side ? 'from' : 'to').locator('option').allInnerTexts()
const route = async (d, from, to) => { await expect(sel(d, 'from')).toHaveValue(from); await expect(sel(d, 'to')).toHaveValue(to) }
const swap = (d) => d.getByTestId('sync-swap')
const title = (d) => d.locator('.modal-title, header').first()
/** A volume to Local PC with the S3 download (no pod): swap, then No Pod. */
const download = async (d) => { await swap(d).click(); await d.getByTestId('sync-from-pod').selectOption(''); await expect(d.getByTestId('sync-confirm')).toHaveCount(0) }
const startBtn = (d) => d.locator('.modal-footer .btn-warning')
const target = (d, key) => d.locator(`[data-testid="sync-target"][data-key="${key}"]`)
const job = (d, label) => d.locator(`[data-testid="sync-job"][data-target="${label}"]`)

test('a volume row opens Local PC to that volume through its running pod; both dropdowns list the places by name, the default storage first', async ({ page, api }) => {
  const d = await openSync(page, api)
  await expect(title(d)).toHaveText('Sync Local PC to comfy-workspace')
  await route(d, 'pc', 'volume:vol1')
  // the labels are the names; an option the core cannot carry with the other side as it is stays, disabled, with its short reason
  expect(await texts(d, 'from')).toEqual(['Local PC', 'My Bucket · Not built yet', 'Wasabi · Not built yet', 'Other Bucket · Not built yet', 'comfy-workspace · This is the destination'])
  expect(await texts(d, 'to')).toEqual(['Local PC · This is the source', 'My Bucket', 'Wasabi', 'Other Bucket', 'comfy-workspace'])
  for (const side of ['from', 'to']) expect((await texts(d, side)).join('|')).not.toMatch(/\(no pod\)|over S3|This volume|This PC|Backblaze|scratch/)   // not ready: not offered; scratch has no S3
  await expect(d.getByTestId('sync-route-hint')).toHaveText('A pod is running on comfy-workspace: Local PC copies over SSH through the pod.')
  await expect(d.getByTestId('sync-from-pod')).toHaveValue('pod-aaaaaaaa')
  await expect(d.getByTestId('sync-confirm')).toHaveAttribute('data-direction', 'push')   // Local PC to the volume is a push
  await expect(d.getByTestId('sync-direction')).toHaveCount(0)   // no Push and Pull switch: the direction is the route's
  await expect(d.getByTestId('sync-target')).toHaveCount(0)
  await expect(startBtn(d)).toHaveText(t('sync.startPush'))
})

test('the From option for this PC is just "Local PC"; with no pod running the hint says it copies over S3 without one, with a pod over SSH', async ({ page, api }) => {
  const d = await openSync(page, api, {}, 'vol2')
  await expect(opt(d, 'from', 'pc')).toHaveText('Local PC')
  await expect(sel(d, 'from').locator('option:checked')).toHaveText('Local PC')
  await expect(d.getByTestId('sync-route-hint')).toHaveText('No pod is running on scratch: Local PC copies over S3 without one.')
  await expect(d.getByTestId('sync-from-pod')).toHaveCount(0)   // no pod to pick
  await expect(title(d)).toHaveText('Sync Local PC to scratch')
  await expect(d.getByTestId('sync-confirm')).toHaveAttribute('data-direction', 'push')
})

test('Swap exchanges From and To: Local PC to the volume is a push, the volume to Local PC through its pod is a pull; the amber text, the Start button and the plan follow', async ({ page, api }) => {
  const d = await openSync(page, api)
  await expect(d.getByTestId('sync-confirm')).toContainText('onto the network volume over SSH')
  await expect(d.getByTestId('sync-skip-renders')).toBeVisible()   // a push option
  await swap(d).click()
  await route(d, 'volume:vol1', 'pc')
  await expect(title(d)).toHaveText('Sync comfy-workspace to Local PC')
  await expect(d.getByTestId('sync-confirm')).toHaveAttribute('data-direction', 'pull')
  await expect(d.getByTestId('sync-confirm')).toContainText('brings the renders on the network volume back to this PC over SSH')
  await expect(startBtn(d)).toHaveText(t('sync.startPull'))
  await expect(d.getByTestId('sync-skip-renders')).toHaveCount(0)   // push-only options go with the push
  await expect(d.getByTestId('sync-shared')).toHaveCount(0)
  await expect(d.getByTestId('sync-route-hint')).toHaveText('A pod is running on comfy-workspace: the renders come back over SSH through the pod.')
  await expect(d.getByTestId('sync-from-pod')).toHaveValue('pod-aaaaaaaa')
  await swap(d).click()
  await route(d, 'pc', 'volume:vol1')
  await expect(title(d)).toHaveText('Sync Local PC to comfy-workspace')
  await expect(startBtn(d)).toHaveText(t('sync.startPush'))
  await expect(d.getByTestId('sync-skip-renders')).toBeVisible()
  await swap(d).click()
  await startBtn(d).click()
  await expect.poll(() => page.evaluate(() => window.__started)).toMatchObject({ direction: 'pull', pod_id: 'pod-aaaaaaaa' })
})

test('Swap is off, with its reason, when the other way round is not built: a volume to a storage cannot be turned into a storage to the volume', async ({ page, api }) => {
  const d = await openSync(page, api)
  await expect(swap(d)).toBeEnabled(); await expect(d.getByTestId('sync-swap-reason')).toHaveCount(0)
  await swap(d).click()
  await sel(d, 'to').selectOption('storage:wasabi')
  await route(d, 'volume:vol1', 'storage:wasabi')
  await expect(swap(d)).toBeDisabled()
  await expect(d.getByTestId('sync-swap-reason')).toHaveText('Swap is off: Not built yet')
  await sel(d, 'to').selectOption('pc'); await expect(swap(d)).toBeEnabled()   // back to a pair that turns round
  await sel(d, 'from').selectOption('storage:wasabi')   // a storage to Local PC turns round (Local PC to a storage goes straight over S3)
  await expect(swap(d)).toBeEnabled(); await swap(d).click()
  await route(d, 'pc', 'storage:wasabi')
})

test('the From side is never offered in To: the source volume is disabled there with "This is the source", and the other way round', async ({ page, api }) => {
  api.state.volumes.vol3 = { id: 'vol3', name: 'archive', size_gb: 200, datacenter: 'EU-RO-1', cost_per_month: 14, s3: true, is_default: false, pods: [] }
  const d = await openSync(page, api)
  await swap(d).click()   // comfy-workspace to Local PC
  await expect(opt(d, 'to', 'volume', 'vol1')).toBeDisabled(); await expect(opt(d, 'to', 'volume', 'vol1')).toHaveText('comfy-workspace · This is the source')
  await expect(opt(d, 'to', 'pc')).toBeEnabled()
  await expect(opt(d, 'from', 'pc')).toBeDisabled(); await expect(opt(d, 'from', 'pc')).toHaveText('Local PC · This is the destination')
  // volume to volume is not built: the other S3 volume is listed on both sides, disabled
  await expect(opt(d, 'to', 'volume', 'vol3')).toBeDisabled(); await expect(opt(d, 'to', 'volume', 'vol3')).toHaveText('archive · Not built yet')
  await expect(opt(d, 'from', 'volume', 'vol3')).toBeEnabled()   // archive to Local PC is a download
  await expect(opt(d, 'to', 'storage', 'wasabi')).toBeEnabled()   // a running pod carries a volume to a storage
  await sel(d, 'from').selectOption('volume:vol3')
  await route(d, 'volume:vol3', 'pc'); await expect(title(d)).toHaveText('Sync archive to Local PC')
  await expect(opt(d, 'to', 'storage', 'wasabi')).toBeEnabled()   // a running pod somewhere carries archive to a storage
})

test('the volume list holds the volumes with S3 only (and the one the window was opened for); a Models volume is in neither dropdown', async ({ page, api }) => {
  api.state.volumes.vol3 = { id: 'vol3', name: 'archive', size_gb: 200, datacenter: 'EU-RO-1', cost_per_month: 14, s3: true, is_default: false, pods: [] }
  api.state.volumes.vol4 = { id: 'vol4', name: 'Models (models-eu-ro-1)', size_gb: 650, datacenter: 'EU-RO-1', cost_per_month: 45, s3: true, is_default: false, pods: [] }
  api.state.modelsOnly = ['vol4']
  const d = await openSync(page, api)
  for (const side of ['from', 'to']) { await expect(opt(d, side, 'volume')).toHaveCount(2); await expect(opt(d, side, 'volume', 'vol3')).toHaveCount(1); await expect(opt(d, side, 'volume', 'vol4')).toHaveCount(0); await expect(opt(d, side, 'volume', 'vol2')).toHaveCount(0) }
})

test('a volume to a storage through its running pod: the storage section only, one plan with the price, one Start, a confirmation, a job; Local PC is not part of it', async ({ page, api }) => {
  const d = await openSync(page, api)
  await swap(d).click()
  await sel(d, 'to').selectOption('storage:mine')
  await route(d, 'volume:vol1', 'storage:mine')
  await expect(title(d)).toHaveText('Sync comfy-workspace to My Bucket')
  await expect(d.getByTestId('sync-route-hint')).toHaveText('A running pod carries the files from comfy-workspace to My Bucket; nothing passes through this PC.')
  await expect(d.getByTestId('sync-confirm')).toHaveCount(0); await expect(d.getByTestId('sync-plan')).toHaveCount(0)   // not the Local PC window
  const a = target(d, 'vs:mine')
  await expect(a.getByTestId('sync-target-listing')).toContainText('files so far')
  await expect(a.getByTestId('sync-target-counts')).toBeVisible()
  // the hidden and test folders start left out (a second plan asks the core with them)
  await expect(a.locator('[data-testid="sync-target-leave-out"][data-name=".previews"]')).toBeChecked()
  await expect(a.locator('[data-testid="sync-target-leave-out"][data-name="_TEST_A"]')).toBeChecked()
  await expect(a.locator('[data-testid="sync-target-leave-out"][data-name="shot-001"]')).not.toBeChecked()
  await expect(a.getByTestId('sync-target-counts')).toContainText('160 files')
  await expect(a.getByTestId('sync-target-already')).toContainText('already there'); await expect(a.getByTestId('sync-target-copy')).toContainText('to copy')
  await expect(a.getByTestId('sync-target-toobig')).toContainText('huge-0001.exr'); await expect(a.getByTestId('sync-target-weights')).toContainText('3 model weights')
  await expect(a.getByTestId('sync-target-pod')).toHaveText('Pod ComfyUI-Dev at $0.69 an hour does the copy.')
  await expect(a.getByTestId('sync-target-estimate')).toContainText('About')
  const plans = api.state.volumesync.calls.filter((c) => c.plan).map((c) => c.plan)
  expect(plans.some((p) => p.storage_id === 'mine' && p.volume_id === 'vol1' && p.pod_id === 'pod-aaaaaaaa' && p.skip_folders.join() === '.previews,_TEST_A')).toBe(true)
  await expect(startBtn(d)).toHaveText(t('syncTargets.start')); await expect(startBtn(d)).toBeEnabled()
  await startBtn(d).click()
  await expect(page.getByTestId('confirm-message')).toContainText('$0.69 an hour')
  await expect(page.getByTestId('confirm-message')).toContainText('about')
  expect(api.state.volumesync.calls.filter((c) => c.start)).toHaveLength(0)   // nothing starts before the yes
  await page.getByTestId('confirm-ok').click()
  expect(await page.evaluate(() => window.__started)).toBeFalsy()   // no pod sync with Local PC: this is a volume to a storage
  expect(api.state.volumesync.calls.filter((c) => c.start).map((c) => c.key)).toEqual(['mine'])
  const jm = job(d, 'To My Bucket')
  await expect(jm).toBeVisible()
  await expect(jm.getByTestId('sync-job-progress')).toContainText('files')
  await expect(jm).toHaveAttribute('data-state', 'done', { timeout: 10000 })
  await expect(jm.getByTestId('sync-job-retry')).toHaveCount(0)
})

test('a volume to a storage that ends with a failed file: Retry Failed completes it', async ({ page, api }) => {
  api.state.volumesync = { scripts: { wasabi: { fail: true } } }
  const d = await openSync(page, api)
  await swap(d).click(); await sel(d, 'to').selectOption('storage:wasabi')
  await expect(target(d, 'vs:wasabi').getByTestId('sync-target-counts')).toBeVisible()
  await startBtn(d).click(); await page.getByTestId('confirm-ok').click()
  const jw = job(d, 'To Wasabi')
  await expect(jw).toHaveAttribute('data-state', 'failed', { timeout: 10000 })
  await expect(jw.getByTestId('sync-job-warning').first()).toContainText('connection reset'); await expect(jw.getByTestId('sync-job-error')).toBeVisible()
  await expect(jw.getByTestId('sync-job-retry')).toBeVisible()
  await jw.getByTestId('sync-job-retry').click()
  await expect(job(d, 'To Wasabi')).toHaveAttribute('data-state', 'done', { timeout: 10000 })
  expect(api.state.volumesync.calls.some((c) => c.retry)).toBe(true)
})

test('a storage section with no running pod says why and Start stays off', async ({ page, api }) => {
  api.state.volumesync = { pod: null }
  const d = await openSync(page, api)
  await swap(d).click(); await sel(d, 'to').selectOption('storage:mine')
  await expect(target(d, 'vs:mine').getByTestId('sync-target-reason')).toContainText('No pod is running')
  await expect(startBtn(d)).toBeDisabled()
})

test('with no pod running anywhere the storages are disabled in To with "Needs a running pod to carry it"; a storage to Local PC and Local PC to a storage need none', async ({ page, api }) => {
  api.state.pods = []
  api.state.volumes.vol1.pods = []
  const d = await openSync(page, api)
  await expect(d.getByTestId('sync-from-pod')).toHaveCount(0)
  await expect(opt(d, 'to', 'storage', 'wasabi')).toBeEnabled()   // Local PC straight to a storage over S3
  await swap(d).click()   // comfy-workspace to Local PC: a download over S3
  await route(d, 'volume:vol1', 'pc')
  await expect(opt(d, 'to', 'storage', 'wasabi')).toBeDisabled(); await expect(opt(d, 'to', 'storage', 'wasabi')).toHaveText('Wasabi · Needs a running pod to carry it')
  await expect(opt(d, 'from', 'storage', 'wasabi')).toBeEnabled()   // Wasabi to Local PC: a download
  await expect(d.getByTestId('sync-route-hint')).toHaveText('No pod needed: comfy-workspace is read over S3 and copied to Local PC.')
})

test('a plan that fails is an alert in its section', async ({ page, api }) => {
  api.state.volumesync = { planFail: { mine: 'The storage could not be read' } }
  const d = await openSync(page, api)
  await swap(d).click(); await sel(d, 'to').selectOption('storage:mine')
  await expect(target(d, 'vs:mine').getByTestId('sync-target-error')).toContainText('The storage could not be read')
})

test('a volume to Local PC over S3 (No Pod): the plan names conflicts and the unmapped folder, Start, progress, Cancel; a failed run offers Retry Failed', async ({ page, api }) => {
  api.state.sourcesync = { scripts: { 'volume:vol1': { hold: true } } }
  const d = await openSync(page, api)
  await download(d)   // the pod window gives way
  const c = target(d, 'ss:volume:vol1')
  await expect(c.getByTestId('sync-target-counts')).toContainText('80 files')
  await expect(c.getByTestId('sync-target-conflicts')).toContainText('2 file(s)'); await expect(c.getByTestId('sync-target-conflicts')).toContainText('a.exr')
  const plates = c.locator('[data-testid="sync-target-folder"][data-name="plates"]')
  await expect(plates.getByTestId('sync-target-folder-reason')).toHaveText('not mapped on this PC'); await expect(plates.getByTestId('sync-target-leave-out')).toBeDisabled()
  await expect(c.locator('[data-testid="sync-target-folder"][data-name="project"]').getByTestId('sync-target-folder-dir')).toContainText('/Users/me/project')
  await expect(c.getByTestId('sync-target-dir')).toHaveCount(2)
  await expect(c.getByTestId('sync-target-free')).toContainText('free')
  await expect(c.getByTestId('sync-dest-dir')).toHaveCount(0)   // a volume lands in the mapped folders
  // a tick plans again
  await c.locator('[data-testid="sync-target-leave-out"][data-name="project"]').check()
  await expect(c.getByTestId('sync-target-counts')).toContainText('50 files')
  expect(api.state.sourcesync.calls.filter((x) => x.plan).pop().plan.skip_folders).toEqual(['project'])
  await expect(startBtn(d)).toHaveText(t('syncTargets.start')); await startBtn(d).click()
  await expect(page.getByTestId('confirm-modal')).toBeHidden()   // no pod, no price: no confirmation
  const j = job(d, 'To This PC')
  await expect(j).toBeVisible(); await expect(j.getByTestId('sync-job-sub')).toHaveText('from comfy-workspace')
  await expect(j.getByTestId('sync-job-current')).toBeVisible()
  await expect(j.getByTestId('sync-job-progress')).toContainText('of')
  await j.getByTestId('sync-job-cancel').click()
  await expect(j).toHaveAttribute('data-state', 'cancelled')
  await expect(j.getByTestId('sync-job-retry')).toHaveCount(0)
  await expect(d.locator('.modal-footer button').last()).toHaveText(t('sync.again'))
  await d.locator('.modal-footer button').last().click()
  await expect(target(d, 'ss:volume:vol1').getByTestId('sync-target-counts')).toBeVisible()   // planned again
})

test('a volume to Local PC that ends with failed files: Retry Failed starts a new job', async ({ page, api }) => {
  api.state.sourcesync = { scripts: { 'volume:vol1': { fail: true } } }
  const d = await openSync(page, api)
  await download(d)
  await expect(target(d, 'ss:volume:vol1').getByTestId('sync-target-counts')).toBeVisible()
  await startBtn(d).click()
  const j = job(d, 'To This PC')
  await expect(j).toHaveAttribute('data-state', 'failed', { timeout: 10000 })
  await expect(j.getByTestId('sync-job-counts')).toContainText('2 failed')
  await j.getByTestId('sync-job-retry').click()
  await expect(job(d, 'To This PC')).toHaveAttribute('data-state', 'done', { timeout: 10000 })
  expect(api.state.sourcesync.calls.some((x) => x.retry)).toBe(true)
})

test('a storage to Local PC: the destination folder is editable and a change plans again; a refused plan is an alert and the field stays', async ({ page, api }) => {
  api.state.sourcesync = { planFail: {} }
  const d = await openSync(page, api)
  await swap(d).click(); await sel(d, 'from').selectOption('storage:wasabi')
  await expect(title(d)).toHaveText('Sync Wasabi to Local PC')
  const c = target(d, 'ss:storage:wasabi')
  await expect(c.getByTestId('sync-target-counts')).toContainText('120 files')
  const dest = c.getByTestId('sync-dest-dir')
  await expect(dest).toHaveAttribute('placeholder', '/Users/me/ComfyUI-Shared/output')
  api.state.sourcesync.planFail['storage:wasabi'] = 'The destination must be an absolute folder'
  await dest.fill('relative/dir'); await dest.blur()
  await expect(c.getByTestId('sync-target-error')).toContainText('absolute folder')
  await expect(dest).toBeVisible()
  delete api.state.sourcesync.planFail['storage:wasabi']
  await dest.fill('/Volumes/Big/wasabi'); await dest.blur()
  await expect(c.getByTestId('sync-target-counts')).toBeVisible()
  expect(api.state.sourcesync.calls.filter((x) => x.plan).pop().plan.dest_dir).toBe('/Volumes/Big/wasabi')
  await startBtn(d).click()
  await expect(job(d, 'To This PC')).toBeVisible()
  expect(api.state.sourcesync.calls.some((x) => x.start)).toBe(true)
})

test('a core without the new calls: the From and To still show; planning says to restart the app', async ({ page, api }) => {
  api.state.sourcesync = { old: true }
  const d = await openSync(page, api)
  await swap(d).click(); await sel(d, 'from').selectOption('storage:wasabi')
  await expect(target(d, 'ss:storage:wasabi').getByTestId('sync-target-error')).toContainText('Restart the app')
  await expect(startBtn(d)).toBeDisabled()
})

test('the Folders table is one collapsible block for push and pull, folded by default, and remembers its state', async ({ page, api }) => {
  const d = await openSync(page, api)
  const sec = d.getByTestId('sync-folders')
  await expect(sec).toHaveAttribute('data-open', 'false')
  await expect(sec.getByTestId('sync-folders-count')).toHaveText('3 folders')
  await expect(d.getByTestId('sync-plan')).toHaveCount(1); await expect(d.getByTestId('sync-plan')).toBeHidden()
  await sec.getByTestId('collapsible-toggle').click()
  await expect(sec).toHaveAttribute('data-open', 'true'); await expect(d.getByTestId('sync-plan')).toBeVisible()
  const heads = () => d.getByTestId('sync-plan').locator('th').allInnerTexts()
  expect(await heads()).toEqual(['Folder', 'From', 'To'])
  const row = d.locator('[data-testid="sync-step"]').first()
  await expect(row.locator('td').nth(1)).toHaveText('/Users/me/project'); await expect(row.locator('td').nth(2)).toHaveText('/workspace/project')
  await swap(d).click()   // the volume to Local PC is a pull: same block, still open, one table, the columns swap
  await expect(sec).toHaveAttribute('data-open', 'true'); await expect(d.getByTestId('sync-plan')).toHaveCount(1)
  expect(await heads()).toEqual(['Folder', 'From', 'To'])
  await expect(row.locator('td').nth(1)).toHaveText('/workspace/project'); await expect(row.locator('td').nth(2)).toHaveText('/Users/me/project')
  await sec.getByTestId('collapsible-toggle').click()
  await expect(sec).toHaveAttribute('data-open', 'false')
  await swap(d).click()
  await expect(sec).toHaveAttribute('data-open', 'false')   // switching direction never reopens it
  await sec.getByTestId('collapsible-toggle').click()
  await expect(sec).toHaveAttribute('data-open', 'true')
  await page.reload()   // remembered
  await openVolumeSync(page)
  await expect(page.getByTestId('sync-modal').getByTestId('sync-folders')).toHaveAttribute('data-open', 'true')
})

test('running storage and download jobs show in the Queue', async ({ page, api }) => {
  api.state.sourcesync = { scripts: { 'volume:vol1': { hold: true } } }
  const d = await openSync(page, api)
  await download(d)
  await expect(target(d, 'ss:volume:vol1').getByTestId('sync-target-counts')).toBeVisible()
  await startBtn(d).click()
  await expect(job(d, 'To This PC')).toBeVisible()
  await d.locator('.modal-footer').getByRole('button', { name: t('picker.cancel') }).click()
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape')   // the Sync window, then Network Volumes
  await expect(page.locator('.modal.show')).toHaveCount(0)
  await page.getByTestId('open-queue').click()
  const row = page.locator('[data-testid="queue-working-row"][data-kind="source-sync"]')
  await expect(row).toBeVisible(); await expect(row.getByTestId('queue-working-cancel')).toBeVisible()
})

test('the pod card has no Sync button and no Auto Sync badge (even with Auto sync on); it has three big buttons: Config, Reports, Logs', async ({ page, api }) => {
  api.state.autosync = { settings: { 'pod-aaaaaaaa': { enabled: true, pull: true, push: false, approved_by: 'Lucas' } }, status: { paused: false, items: [] } }
  await page.goto('/')
  const dev = podCard(page, 'ComfyUI-Dev')
  await expect(dev.getByTestId('pod-sync')).toHaveCount(0); await expect(dev.getByTestId('pod-autosync-status')).toHaveCount(0)
  const row = dev.getByTestId('pod-card-actions')
  await expect(row.locator('button')).toHaveCount(3)
  await expect(row.locator('button')).toHaveText([/Config/, /Reports/, /Logs/])
  for (const id of ['pod-config', 'pod-reports', 'pod-logs-toggle']) { const b = row.getByTestId(id); await expect(b).toBeVisible(); await expect(b).not.toHaveClass(/btn-sm/); }
})

test('with pods running on the volume the Pod picker lists the running pods with SSH only, then No Pod (S3); the first pod is the default', async ({ page, api }) => {
  api.state.pods.push({ id: 'pod-dddddddd', name: 'ComfyUI-Two', status: 'running', datacenter: 'EU-RO-1', gpu: 'RTX 4090', vram: 24, ssh_command: 'ssh root@pod-d.proxy.runpod.io' })
  api.state.pods.push({ id: 'pod-eeeeeeee', name: 'ComfyUI-NoSsh', status: 'running', datacenter: 'EU-RO-1', gpu: 'RTX 4090', vram: 24 })
  api.state.volumes.vol1.pods.push({ id: 'pod-dddddddd', name: 'ComfyUI-Two', status: 'running', via: 'runpod' }, { id: 'pod-eeeeeeee', name: 'ComfyUI-NoSsh', status: 'running', via: 'runpod' })
  const d = await openSync(page, api)
  await route(d, 'pc', 'volume:vol1')
  expect(await d.getByTestId('sync-from-pod-option').allInnerTexts()).toEqual(['ComfyUI-Dev', 'ComfyUI-Two'])   // not the starting pod, not the one without SSH
  await expect(d.getByTestId('sync-from-pod-none')).toHaveText('No Pod (S3)')
  await expect(d.getByTestId('sync-from-pod')).toHaveValue('pod-aaaaaaaa')
  await d.getByTestId('sync-from-pod').selectOption('pod-dddddddd')
  await expect(d.getByTestId('sync-plan-counts')).toContainText('files')
  await startBtn(d).click()
  await expect.poll(() => page.evaluate(() => window.__started)).toMatchObject({ pod_id: 'pod-dddddddd', direction: 'push' })
})

test('No Pod (S3) on Local PC to the volume pushes over S3 without a pod, even while a pod runs', async ({ page, api }) => {
  const d = await openSync(page, api)
  await d.getByTestId('sync-from-pod').selectOption('')
  await expect(d.getByTestId('sync-route-hint')).toHaveText('No pod is running on comfy-workspace: Local PC copies over S3 without one.')
  await startBtn(d).click()
  await expect.poll(() => page.evaluate(() => window.__started)).toMatchObject({ pod_id: 'volume:vol1', direction: 'push' })
})

test('the Sync button on a volume row is icon-only: no label, an aria-label and a title', async ({ page, api }) => {
  await page.goto('/'); await page.getByTestId('open-shared').click().catch(() => undefined)
  const d = await openSync(page, api, {}, 'vol2')
  await page.keyboard.press('Escape')
  const btn = page.locator('[data-testid="volume-sync-btn"]').first()
  await expect(btn).toBeVisible(); await expect(btn).toHaveText(''); await expect(btn).toHaveAttribute('aria-label', 'Sync'); await expect(btn).toHaveAttribute('title', /.+/)
})

test('Local PC to a storage goes straight over S3, no pod: the window plans and starts a push to storage:<id> (ADR-080)', async ({ page, api }) => {
  api.state.mounts.config.folders['comfy-shared'] = '/Users/me/ComfyUI-Shared'
  const d = await openSync(page, api)
  await sel(d, 'to').selectOption('storage:mine')
  await route(d, 'pc', 'storage:mine')
  await expect(title(d)).toHaveText('Sync Local PC to My Bucket')
  await expect(d.getByTestId('sync-from-pod')).toHaveCount(0)   // no pod to pick
  await expect(d.getByTestId('sync-route-hint')).toHaveText('No pod needed: Local PC copies to My Bucket over S3.')
  await expect(d.getByTestId('sync-confirm')).toContainText('over S3')
  await expect(swap(d)).toBeEnabled()   // My Bucket to Local PC is a download
  await expect(startBtn(d)).toBeEnabled()
  await startBtn(d).click()
  await expect.poll(() => page.evaluate(() => window.__started)).toMatchObject({ pod_id: 'storage:mine', direction: 'push' })
})

// Every entry point opens the window with its own row on one side: the title and the From and To say which
test('the Local PC row opens Local PC to the default volume with S3, no pod; the title says so (not the volume alone)', async ({ page, api }) => {
  api.state.mounts.config.folders['comfy-shared'] = '/Users/me/ComfyUI-Shared'
  const d = await openSync(page, api, {}, 'vol1', 'local')
  await expect(title(d)).toHaveText('Sync Local PC to comfy-workspace')
  await route(d, 'pc', 'volume:vol1')
  await expect(d.getByTestId('sync-from-pod')).toHaveValue('')   // no pod: S3
  await expect(d.getByTestId('sync-route-hint')).toContainText('Local PC copies over S3 without one')
  await sel(d, 'to').selectOption('storage:mine')
  await expect(title(d)).toHaveText('Sync Local PC to My Bucket')   // the title follows the dropdowns
  await expect(startBtn(d)).toBeEnabled()
  await startBtn(d).click()
  await expect.poll(() => page.evaluate(() => window.__started)).toMatchObject({ pod_id: 'storage:mine', direction: 'push' })
})

test('the Local PC row picks the default volume that has S3', async ({ page, api }) => {
  api.state.volumes.vol3 = { id: 'vol3', name: 'archive', size_gb: 200, datacenter: 'EU-RO-1', cost_per_month: 14, s3: true, is_default: false, pods: [] }
  api.state.mounts.config.network_volume_id = 'vol3'
  api.state.mounts.config.folders['comfy-shared'] = '/Users/me/ComfyUI-Shared'
  const d = await openSync(page, api, {}, 'vol3', 'local')
  await expect(title(d)).toHaveText('Sync Local PC to archive')
  await route(d, 'pc', 'volume:vol3')
})

test('Plates is a checkbox beside Input, Models, Node Packs, Output and Workflows: no switch, no name field; unticked, a push carries no plates and no yes', async ({ page, api }) => {
  const d = await openSync(page, api)
  const box = d.getByTestId('sync-shared')
  await expect(box.locator('input[type=checkbox]')).toHaveCount(6)
  expect(await box.locator('label').allInnerTexts()).toEqual(['Input', 'Models', 'Node Packs', 'Output', 'Workflows', 'Plates (client material)'])
  await expect(d.getByTestId('sync-shared-plates')).not.toBeChecked()
  await expect(d.getByTestId('sync-plates')).toHaveCount(0); await expect(d.getByTestId('sync-approved-by')).toHaveCount(0)   // no toggle, no name field
  await expect(d.getByTestId('sync-plates-note')).toHaveText('(client material)')
  await startBtn(d).click()
  await expect.poll(() => page.evaluate(() => window.__started)).toMatchObject({ direction: 'push', plates: false, approved_by: '', plates_inside_yes: true })   // Start is the yes for the plates inside ComfyUI-Shared (not a name: it is never a yes to a removal)
})

test('ticking Plates is the yes: the push carries plates with no name asked, the window\'s own approved_by, and the plan is asked again with plates', async ({ page, api }) => {
  const d = await openSync(page, api)
  await d.getByTestId('sync-shared-plates').check()
  await expect(d.getByTestId('sync-approved-by')).toHaveCount(0)   // still no name field
  await expect.poll(() => page.evaluate(() => window.__plans.some((r) => r.plates === true && r.approved_by === 'ticked in the Sync window'))).toBe(true)
  await expect(startBtn(d)).toBeEnabled()   // nothing to type first
  await startBtn(d).click()
  await expect.poll(() => page.evaluate(() => window.__started)).toMatchObject({ direction: 'push', plates: true, approved_by: 'ticked in the Sync window', pod_id: 'pod-aaaaaaaa' })
  expect(await page.evaluate(() => window.__started.shared)).not.toContain('plates')   // plates ride the checkbox, not the ComfyUI-Shared list
})

test('a configuration that lists plates does not tick the box: the first plan goes out without plates, and Plates stays the window\'s own choice', async ({ page, api }) => {
  api.state.mounts.config.sync_shared = ['input', 'models', 'plates']
  const d = await openSync(page, api)
  await expect(d.getByTestId('sync-shared-plates')).not.toBeChecked()
  await expect(d.getByTestId('sync-shared-input')).toBeChecked(); await expect(d.getByTestId('sync-shared-workflows')).not.toBeChecked()   // the rest of the list is the configuration's
  const first = await page.evaluate(() => window.__plans[0])
  expect(first.shared).toEqual(['input', 'models']); expect(first.plates).toBe(false); expect(first.approved_by).toBe('')
  await startBtn(d).click()
  await expect.poll(() => page.evaluate(() => window.__started)).toMatchObject({ plates: false, approved_by: '', shared: ['input', 'models'] })
})

test('a pull has no folder list and no plates: the box is a push-only choice', async ({ page, api }) => {
  const d = await openSync(page, api)
  await d.getByTestId('sync-shared-plates').check()
  await swap(d).click()   // the volume to Local PC through its pod
  await expect(d.getByTestId('sync-shared')).toHaveCount(0)
  await startBtn(d).click()
  await expect.poll(() => page.evaluate(() => window.__started)).toMatchObject({ direction: 'pull', plates: false })
  expect(await page.evaluate(() => window.__started)).not.toHaveProperty('plates_inside_yes')   // a pull has no such yes
})
