import { test, expect, openVolumes, openVolumeSync } from './fixtures'
import { t } from './i18n'

// The built-in volume in Network Volumes: this PC's mapped ComfyUI-Shared folder. Always one, first (before the volumes and storages; the BH bucket is last), with only Explore.
// The core's explorer for it is localoutputs.browse (ComfyUI-Shared/output), faked by GET /local-outputs/browse in e2e/fixtures.js.
const SHARED = '/Users/me/ComfyUI-Shared'
const mapped = (api, on = true) => { api.state.mounts.config.folders['comfy-shared'] = on ? SHARED : ''; api.state.fsVolumes = [{ name: 'Macintosh HD', path: '/Users/me', link: false, size_bytes: 5e11, free_bytes: 2.5e11, readable: true }] }
const modalOf = (page) => page.locator('.modal.show', { hasText: t('volumes.title') })

test('the This PC row is built in, present even with no volumes (first, before the volumes and storages; the BH bucket is last), and has Explore only', async ({ page, api }) => {
  mapped(api); api.state.volumes = {}
  await page.goto('/'); await openVolumes(page)
  const d = modalOf(page), row = d.getByTestId('volume-local')
  await expect(row).toBeVisible()
  const order = await d.getByTestId('volumes-list').locator(':scope > .list-group-item').evaluateAll((els) => els.map((e) => e.dataset.testid)); expect(order.indexOf('volume-local')).toBeGreaterThanOrEqual(0); expect(order.at(-1)).toBe('volume-bh'); expect(order.filter((x) => x !== 'volumes-empty').indexOf('volume-local')).toBe(0)   // first (it configures push and pull to the others; 'No network volumes' is a note above the rows), BH last
  await expect(row.getByTestId('volume-local-name')).toHaveText('Local PC'); await expect(row.getByTestId('volume-local-id')).toHaveText('Mapped folders')
  await expect(row.getByTestId('volume-local-badge')).toHaveText('Local'); await expect(row.getByTestId('volume-local-builtin')).toHaveText(t('storage.builtin'))
  await expect(row.getByTestId('volume-local-facts')).toContainText(SHARED); await expect(row.getByTestId('volume-local-facts')).toContainText('250 GB free')
  for (const id of ['volume-delete', 'volume-resize', 'volume-clone', 'volume-erase', 'volume-use-default', 'volume-sync-btn', 'volume-browse']) await expect(row.getByTestId(id)).toHaveCount(0)
  const ex = row.getByTestId('volume-local-explore')
  await expect(ex).toHaveText(''); await expect(ex).toHaveAttribute('aria-label', t('volumes.bhExplore')); await expect(ex).toHaveAttribute('title', t('volumes.bhExplore')); await expect(ex.locator('i')).toHaveClass(/fa-folder-open/)
  await expect(row.getByTestId('volume-local-facts')).not.toContainText('$')   // no price, no datacenter
})

test('the This PC Sync is an icon button like the volumes\' (no text, a name, the same square), close to Explore', async ({ page, api }) => {
  mapped(api)
  await page.goto('/'); await openVolumes(page)
  const row = modalOf(page).getByTestId('volume-local'), sync = row.getByTestId('volume-local-sync'), ex = row.getByTestId('volume-local-explore')
  await expect(sync).toHaveText(''); await expect(sync).toHaveAttribute('aria-label', t('volumes.localSync')); await expect(sync.locator('i.fa-arrows-rotate')).toHaveCount(1)
  const a = await sync.boundingBox(), b = await ex.boundingBox()
  expect(Math.round(a.width)).toBe(Math.round(b.width))   // the same square as the other icons
  expect(Math.round(b.x - (a.x + a.width))).toBeLessThanOrEqual(6)   // the volumes' rows keep their icons 0.25rem apart
})

test('Explore lists the folders and files of this PC read-only with a note, a breadcrumb and folders to open', async ({ page, api }) => {
  mapped(api)
  await page.goto('/'); await openVolumes(page)
  await modalOf(page).getByTestId('volume-local-explore').click()
  const e = page.getByTestId('bucket-modal')
  await expect(e).toBeVisible()
  await expect(e.getByTestId('local-explorer-note')).toContainText('ComfyUI-Shared folder mapped on this PC')   // the folder set in Default Configuration, not only its output/
  await expect(e.getByTestId('bucket-row')).toHaveCount(3)
  await expect(e.locator('[data-testid="bucket-row"][data-name="deliver"]')).toHaveAttribute('data-kind', 'folder')
  await e.getByTestId('bucket-folder').filter({ hasText: 'deliver' }).click()
  await expect(e.locator('[data-testid="bucket-row"][data-name="clip.mov"]')).toContainText('5.2 MB')
  await expect(e.getByTestId('bucket-crumb-current')).toHaveText('deliver')
  expect(api.state.localOutputs.calls).toEqual(['', 'deliver/'])
  expect([...new Set(api.state.localOutputs.roots)]).toEqual(['shared'])   // the Local PC row's Explore reads the mapped ComfyUI-Shared, never only output/
})

test('with no ComfyUI-Shared folder mapped the row still shows, says where to map it and Explore is off', async ({ page, api }) => {
  mapped(api, false)
  await page.goto('/'); await openVolumes(page)
  const row = modalOf(page).getByTestId('volume-local')
  await expect(row.getByTestId('volume-local-badge')).toBeVisible(); await expect(row.getByTestId('volume-local-builtin')).toBeVisible()
  await expect(row.getByTestId('volume-local-facts')).toHaveText('Not mapped: set it in Default Configuration > Folders')
  await expect(row.getByTestId('volume-local-explore')).toBeDisabled()
})

test('nothing in the window adds a second one: the create form offers a volume, Wasabi and S3 only; the Sync window names Local PC once on each side, never This PC', async ({ page, api }) => {
  mapped(api)
  await page.addInitScript(() => { window.__e2eSync = { plan: async () => ({ steps: [], transport: { kind: 'ssh', reason: 'ssh' }, shared: null }), count: async () => ({ all: {} }), start: async () => ({ ok: true }), cancel: async () => ({ ok: true }), state: async () => ({ running: false, events: [] }), onEvent: () => () => {}, folders: async () => ({ steps: [] }) } })
  await page.goto('/'); await openVolumes(page)
  const d = modalOf(page)
  await expect(d.getByTestId('volume-new-type').locator('input[type=radio]')).toHaveCount(3)
  await expect(d.getByTestId('volume-new-type-volume')).toBeVisible(); await expect(d.getByTestId('volume-new-type-wasabi')).toBeVisible(); await expect(d.getByTestId('volume-new-type-s3')).toBeVisible()
  await expect(d.getByTestId('volume-local')).toHaveCount(1)
  await d.locator('[data-testid="volume"][data-id="vol1"]').getByTestId('volume-sync-btn').click()
  const s = page.getByTestId('sync-modal')
  for (const side of ['from', 'to']) {
    const opts = await s.getByTestId(`sync-${side}`).locator('option').allInnerTexts()
    expect(opts.join('|')).not.toMatch(/This PC|ComfyUI-Shared/)
    await expect(s.locator(`[data-testid="sync-${side}-option"][data-kind="pc"]`)).toHaveCount(1)   // Local PC, once
  }
  await expect(s.getByTestId('sync-from')).toHaveValue('pc'); await expect(s.getByTestId('sync-to')).toHaveValue('volume:vol1')
})
