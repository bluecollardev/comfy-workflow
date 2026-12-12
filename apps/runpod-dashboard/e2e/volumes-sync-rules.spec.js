import { test, expect, openVolumes } from './fixtures'

// Configure Sync (docs/ADR-068, ADR-069): per event, send to where. A volume row lists each event with its storages; a storage row is a matrix (All Volumes, then every volume, three events);
// the BH row keeps only Approved = Auto-publish; This PC edits each volume's Auto Sync. The core is faked (state.storage, state.syncrules, state.autopublish, state.autosync in e2e/fixtures.js).
const ADAPTERS = () => JSON.parse(JSON.stringify([
  { id: 'publish-s3', name: 'Panama BH (S3)', builtin: true, kind: 'publish', enabled: true, endpoint: '', region: 'us-west-2', bucket: 'bh-panama', prefix: 'returns/', ready: true, key_hint: '', events: [] },
  { id: 'panama-s3', name: 'Panama BH exchange (S3)', builtin: true, kind: 'panama', enabled: true, endpoint: '', region: 'us-west-2', bucket: 'bh-panama', prefix: 'rounds/', ready: true, key_hint: '' },
  { id: 'wasabi', name: 'Wasabi', builtin: true, kind: 'wasabi', enabled: true, endpoint: 'https://s3.wasabisys.com', region: 'eu-central-1', bucket: 'bh-wasabi', prefix: '', ready: true, key_hint: '…1111', events: [] },
]))
const rulesOf = (api) => api.state.syncrules?.rules || {}
const setCalls = (api) => (api.state.syncrules?.calls || [])
const EVS = ['generated', 'approved', 'published']
const MINE = { id: 'mine', name: 'My Bucket', builtin: false, kind: 'custom', enabled: true, endpoint: 'https://s3.example.com', region: 'us-east-1', bucket: 'mine', prefix: '', ready: true, key_hint: '…3333', default: true }
async function open(page, api, extra = []) {
  api.state.storage = { adapters: ADAPTERS().concat(extra) }; api.state.panama = { configured: true }
  await page.goto('/'); await openVolumes(page)
  const w = page.locator('[data-testid="volume-storage"][data-id="wasabi"]'), bh = page.getByTestId('volume-bh')
  await expect(w).toBeVisible(); await expect(bh).toBeVisible()
  return { w, bh }
}
const vrow = (page, id) => page.locator(`[data-testid="volume"][data-id="${id}"]`)
const vsec = async (page, id) => { const sec = vrow(page, id).getByTestId('volume-sync-rules'); await sec.getByTestId('collapsible-toggle').click(); return sec }
const tick = (sec, ev, id) => sec.locator(`[data-testid="volume-event-tick"][data-event="${ev}"][data-id="${id}"]`)

test('every volume row has a Configure Sync section, collapsed by default, with a summary badge', async ({ page, api }) => {
  const { w, bh } = await open(page, api)
  for (const [row, id] of [[vrow(page, 'vol1'), 'volume-sync-rules']]) {
    const sec = row.getByTestId(id)
    await expect(sec).toHaveAttribute('data-open', 'false'); await expect(sec.getByTestId('collapsible-title').first()).toHaveText('Configure Sync'); await expect(sec.getByTestId('collapsible-icon')).toBeAttached()
  }
  await expect(w.getByTestId('storage-events')).toHaveCount(0)   // a storage only receives: its rules are set on the volume rows
  await expect(bh.getByTestId('storage-events')).toHaveCount(0)   // Auto-publish is under Publishing there
})

test('a volume row: each event has its own destination list: the storages (default first, with its badge), then This PC; no other volume is listed (volume to volume copy is not built)', async ({ page, api }) => {
  await open(page, api, [MINE])
  const sec = await vsec(page, 'vol1')
  for (const ev of EVS) await expect(sec.getByTestId(`sync-push-${ev}`)).toBeVisible()
  await expect(sec.getByTestId('sync-push').locator('xpath=.//div[@data-testid="volume-event-dest"]').first()).toBeVisible()
  for (const ev of EVS) {
    const box = sec.locator(`[data-testid="sync-push-${ev}"]`)
    const ids = await box.locator('[data-testid="volume-event-dest"]').evaluateAll((els) => els.map((e) => e.dataset.id))
    expect(ids).toEqual(['mine', 'wasabi'])
    await expect(box.locator('[data-testid="volume-event-dest"][data-id="mine"]').getByTestId('volume-event-default')).toHaveText('Default')
    await expect(box.locator('[data-testid="volume-event-dest"][data-id="wasabi"]').getByTestId('volume-event-default')).toHaveCount(0)
    await expect(box.getByTestId('volume-event-notbuilt')).toHaveCount(0)   // vol2 (scratch) is not listed: no "Copy to volume" row
    await expect(box.locator('[data-id="vol2"]')).toHaveCount(0)
    await expect(box.getByText('Copy to volume')).toHaveCount(0)
    await expect(box.getByTestId('volume-event-local-tick')).toBeEnabled()
  }
  await expect(sec.locator('[data-testid="sync-push-generated"]').getByTestId('volume-event-help')).toHaveText('Generated: when a render on this volume finishes')
  await expect(sec.locator('[data-testid="sync-push-approved"]').getByTestId('volume-event-help')).toHaveText('Approved: when a shot version is approved')
  await expect(sec.locator('[data-testid="sync-push-published"]').getByTestId('volume-event-help')).toHaveText('Published: after a publish that sent files from this volume')
  await expect(sec).not.toContainText('Sends To'); await expect(sec).not.toContainText("Send this volume's outputs here")
})

test('a volume row: ticking a storage for one event is an unsaved change; the window\'s Save writes the rule', async ({ page, api }) => {
  const { w } = await open(page, api, [MINE])
  const sec = await vsec(page, 'vol1')
  const save = page.getByTestId('volumes-save')
  await expect(save).toBeDisabled()
  await tick(sec, 'generated', 'wasabi').check()
  await expect(save).toBeEnabled(); await expect(page.getByTestId('volumes-unsaved')).toBeVisible()
  await tick(sec, 'generated', 'mine').check()
  await expect(tick(sec, 'approved', 'wasabi')).not.toBeChecked()   // each event has its own list
  await expect(sec.getByTestId('volume-rules-summary')).toContainText('2 rule(s)')
  expect(setCalls(api)).toHaveLength(0)                             // nothing is written before Save
  await save.click(); await expect(page.getByTestId('volumes-saved')).toBeVisible()
  expect(setCalls(api)).toHaveLength(1)
  expect(setCalls(api).at(-1)).toMatchObject({ set: 'vol1', event: 'generated', destinations: [{ type: 'storage', id: 'wasabi' }, { type: 'storage', id: 'mine' }] })
  await expect(save).toBeDisabled()
})

// Lucas, 2026-12-12: "fix all form inputs if form changes state we enable save button period". Every tick of the Push block, on a volume and on the This PC row, is a draft: Save lights up, and a tick put back is not a change.
test('every rule tick enables the window\'s Save, and ticking it back disables it again', async ({ page, api }) => {
  await open(page, api)
  const save = page.getByTestId('volumes-save'), v = await vsec(page, 'vol1')
  const local = page.getByTestId('volume-local').getByTestId('local-sync-rules'); await local.getByTestId('collapsible-toggle').click()
  const boxes = [
    v.locator('[data-testid="volume-event-tick"][data-event="published"][data-id="wasabi"]'),            // a volume's Push to a storage
    v.locator('[data-testid="volume-event-local-tick"][data-event="approved"]'),                         // a volume's Push to This PC
    local.locator('[data-testid="local-receives"][data-id="vol1"] [data-testid="local-event-tick"][data-event="generated"]'),   // This PC row, Pull
    local.locator('[data-testid="local-pull-storage"][data-id="wasabi"] [data-testid="local-storage-tick"][data-event="approved"]'),   // This PC row, a storage
  ]
  for (const b of boxes) {
    await expect(save).toBeDisabled()
    await b.check(); await expect(save).toBeEnabled()
    await b.uncheck(); await expect(save).toBeDisabled(); await expect(page.getByTestId('volumes-unsaved')).toHaveCount(0)
  }
  expect(setCalls(api)).toHaveLength(0)
})

test('the All Volumes rule is said to apply on a volume with no rule of its own', async ({ page, api }) => {
  api.state.syncrules = { rules: { '*': { generated: [{ type: 'storage', id: 'wasabi' }], approved: [], published: [] } }, calls: [] }
  await open(page, api)
  const sec = await vsec(page, 'vol1')
  await expect(sec.locator('[data-testid="sync-push-generated"]').getByTestId('volume-event-inherited')).toContainText('All Volumes')
  await expect(sec.locator('[data-testid="sync-push-approved"]').getByTestId('volume-event-inherited')).toHaveCount(0)
})

test('the BH row has no Configure Sync: Auto-publish is under Publishing, and nothing there is a sync rule', async ({ page, api }) => {
  const { bh } = await open(page, api)
  await expect(bh.getByTestId('storage-events')).toHaveCount(0)
  await bh.getByTestId('bh-publishing').getByTestId('collapsible-toggle').first().click()
  await expect(bh.getByTestId('bh-publishing').getByTestId('bh-autopublish-options')).toBeVisible()
  expect(setCalls(api)).toHaveLength(0)
})

test('This PC row: each volume ticks which events come down; On Change pushes up under the approver\'s name', async ({ page, api }) => {
  await page.addInitScript(() => { if (!sessionStorage.getItem('c')) { localStorage.removeItem('runpod-manager.approved-by'); sessionStorage.setItem('c', '1') } })
  await open(page, api)
  const sec = page.getByTestId('volume-local').getByTestId('local-sync-rules')
  await expect(sec.getByTestId('local-rules-summary')).toHaveText('None')
  await sec.getByTestId('collapsible-toggle').click()
  await expect(sec.getByTestId('local-receives')).toHaveCount(2)
  await expect(sec.getByTestId('local-onchange-pull')).toHaveCount(2)   // each volume's Auto Sync down to this PC
  const r1 = sec.locator('[data-testid="local-receives"][data-id="vol1"]')
  await r1.locator('[data-testid="local-event-tick"][data-event="generated"]').check()
  await expect(sec.getByTestId('local-rules-summary')).toHaveText('1 rule(s)')
  expect(setCalls(api)).toHaveLength(0)   // a tick is a draft until the window's Save
  await page.getByTestId('volumes-save').click(); await expect(page.getByTestId('volumes-saved')).toBeVisible()
  expect(setCalls(api).at(-1)).toMatchObject({ set: 'vol1', event: 'generated', destinations: [{ type: 'local' }] })
  const s1 = sec.locator('[data-testid="local-sends"][data-id="vol1"]')
  await s1.getByTestId('volume-autosync-push').check(); await page.getByTestId('volumes-save').click()
  await expect(s1.getByTestId('volume-autosync-error')).toContainText('needs the name')
  await s1.getByTestId('volume-autosync-approved-by').fill('Lucas'); await page.getByTestId('volumes-save').click()
  await expect(page.getByTestId('volumes-saved')).toBeVisible()
  expect(api.state.autosync.volumeCalls.at(-1)).toMatchObject({ volume_id: 'vol1', enabled: true, pull: false, push: true, folders: true, approved_by: 'Lucas' })
  // Lucas, 2026-12-12: "we don't need Mapped Folders Too": the Folders list decides which folders go with Push, so there is no switch for it and the saved flag stays on
  await expect(s1.getByTestId('volume-autosync-folders')).toHaveCount(0)
})

test('a storage row has the same icon-only buttons as a volume row: Explore, Sync, Erase (Not built yet) and Delete (unlinks after a confirm; disabled for the default)', async ({ page, api }) => {
  const { w } = await open(page, api, [MINE])
  const m = page.locator('[data-testid="volume-storage"][data-id="mine"]')
  for (const row of [w, m]) {
    for (const id of ['volume-storage-explore', 'storage-sync-btn', 'storage-erase-btn', 'storage-delete-btn']) { const b = row.getByTestId(id); await expect(b).toBeVisible(); await expect(b).toHaveText(''); await expect(b).toHaveAttribute('title', /.+/); await expect(b).toHaveClass(/vol-icon/) }
    await expect(row.getByTestId('storage-delete-btn')).toHaveAttribute('aria-label', 'Delete'); await expect(row.getByTestId('storage-erase-btn')).toHaveAttribute('aria-label', 'Erase')
    await expect(row.locator('.vol-side')).toBeVisible()
  }
  await expect(vrow(page, 'vol1').locator('.vol-side')).toBeVisible()
  await expect(w.getByTestId('storage-erase-btn')).toBeDisabled(); await expect(w.getByTestId('storage-erase-btn')).toHaveAttribute('title', 'Not built yet')
  await expect(m.getByTestId('storage-erase-btn')).toBeDisabled()
  await expect(m.getByTestId('storage-delete-btn')).toBeDisabled()
  await expect(m.getByTestId('storage-delete-btn')).toHaveAttribute('title', 'The default storage cannot be deleted: make another storage the default first')
  await w.getByTestId('storage-delete-btn').click()
  await expect(page.getByTestId('confirm-message')).toContainText('only removes the link')
  await page.getByTestId('confirm-cancel').click()
  await expect(w).toBeVisible()
  await w.getByTestId('storage-delete-btn').click()
  await page.getByTestId('confirm-ok').click()
  await expect.poll(() => (api.state.storage.calls || []).some((c) => c.remove === 'wasabi')).toBe(true)
  await expect(w).toHaveCount(0)
})

test('a volume row has a Push block only, in two columns (Auto Sync and the three events); This PC has Push and Pull; storage rows have no Configure Sync; a storage only receives', async ({ page, api }) => {
  const { w, bh } = await open(page, api)
  const v = await vsec(page, 'vol1')
  await expect(v.getByTestId('sync-push').locator('.fw-semibold').first()).toHaveText('Push')
  await expect(v.getByTestId('sync-pull')).toHaveCount(0)   // what comes in from This PC is the Local PC row's: it handles push and pull to the volumes and what folders to sync
  await expect(v.getByTestId('volume-autosync-push')).toHaveCount(0); await expect(v.getByTestId('volume-autosync-folders')).toHaveCount(0); await expect(v.locator('[data-testid="volume-pull-notbuilt"]')).toHaveCount(0)
  await expect(v.getByTestId('sync-push-on_change')).toBeVisible()
  const blocks = ['on_change', 'generated', 'approved', 'published'].map((k) => v.getByTestId(`sync-push-${k}`))
  for (const b of blocks) await expect(b).toBeVisible()
  const box = await Promise.all(blocks.map((b) => b.boundingBox()))
  expect(box[0].y).toBeCloseTo(box[1].y, 0); expect(box[2].y).toBeCloseTo(box[3].y, 0)   // two to a row: Auto Sync beside Generated, Approved beside Published
  expect(box[2].y).toBeGreaterThan(box[0].y + 20); expect(box[1].x).toBeGreaterThan(box[0].x + 100)
  await expect(w.getByTestId('storage-events')).toHaveCount(0)
  await expect(bh.getByTestId('storage-events')).toHaveCount(0)
  const local = page.getByTestId('volume-local').getByTestId('local-sync-rules'); await local.getByTestId('collapsible-toggle').click()
  await expect(local.getByTestId('sync-push')).toBeVisible(); await expect(local.getByTestId('sync-pull')).toBeVisible()
  await expect(local.getByTestId('local-sends')).toHaveCount(2)
})

test('a refused save says why in the footer and keeps the tick as an unsaved change', async ({ page, api }) => {
  api.state.syncrules = { rules: {}, calls: [], refuse: 'Not built yet: refused by the test' }
  await open(page, api)
  const sec = page.getByTestId('volume-local').getByTestId('local-sync-rules')
  await sec.getByTestId('collapsible-toggle').click()
  const box = sec.locator('[data-testid="local-receives"][data-id="vol1"] [data-testid="local-event-tick"][data-event="generated"]')
  await box.click()
  await page.getByTestId('volumes-save').click()
  await expect(page.getByTestId('volumes-save-error')).toContainText('refused by the test')
  await expect(box).toBeChecked()                                          // still a draft: undo it or Save again
  await expect(page.getByTestId('volumes-save')).toBeEnabled()
})

test('This PC row: Pull Now on a storage opens Sync from that bucket', async ({ page, api }) => {
  await open(page, api)
  const sec = page.getByTestId('volume-local').getByTestId('local-sync-rules')
  await sec.getByTestId('collapsible-toggle').click()
  const row = sec.locator('[data-testid="local-pull-storage"][data-id="wasabi"]')
  await expect(row).toContainText('bh-wasabi')
  await row.getByTestId('local-pull-now').click()
  await expect(page.getByTestId('sync-modal')).toBeVisible()
  await expect(page.getByTestId('sync-modal')).toContainText('Wasabi')
})

test('This PC row: a storage has its own event ticks', async ({ page, api }) => {
  await open(page, api)
  const sec = page.getByTestId('volume-local').getByTestId('local-sync-rules')
  await sec.getByTestId('collapsible-toggle').click()
  const box = sec.locator('[data-testid="local-pull-storage"][data-id="wasabi"] [data-testid="local-storage-tick"][data-event="approved"]')
  await box.check()
  expect(setCalls(api)).toHaveLength(0)
  await page.getByTestId('volumes-save').click(); await expect(page.getByTestId('volumes-saved')).toBeVisible()
  expect(setCalls(api).at(-1)).toMatchObject({ set: 'wasabi', event: 'approved', destinations: [{ type: 'local' }] })
  await expect(box).toBeChecked()
  await expect(sec.getByTestId('local-rules-summary')).toHaveText('1 rule(s)')
})

// Lucas, 2026-12-12: Pull and Push on This PC "look different ... especially the borders". Both are the same widget now: a heading, the Auto Sync subheading with a line of what it does, then one bordered box
// per volume with its Auto Sync switch first and the section's own options indented under it (Push: Mapped Folders Too and the approver; Pull: the events whose files come down).
test('This PC row: Pull and Push are built alike, one bordered box per volume with its own Auto Sync switch', async ({ page, api }) => {
  await open(page, api)
  const sec = page.getByTestId('volume-local').getByTestId('local-sync-rules')
  await sec.getByTestId('collapsible-toggle').click()
  const pull = sec.getByTestId('sync-pull'), push = sec.getByTestId('sync-push')
  for (const col of [pull, push]) {
    await expect(col.locator('.sync-lead > .fw-semibold').first()).toBeVisible()   // the heading
    await expect(col.locator('.sync-auto > .fw-semibold.small')).toHaveCount(1)   // then the Auto Sync subheading, once, set the same way in both
    await expect(col.locator('.sync-lead > .form-text, .sync-auto > .form-text')).toHaveCount(2)   // the section's help and the line of what Auto Sync does
  }
  await expect(pull.locator('.sync-auto > .fw-semibold.small')).toHaveText('Auto Sync (When a Volume Changes)')
  await expect(push.locator('.sync-auto > .fw-semibold.small')).toHaveText('Auto Sync (When a Mapped Folder Changes)')
  const pulls = pull.getByTestId('local-receives'), pushes = push.getByTestId('local-sends')
  await expect(pulls).toHaveCount(2); await expect(pushes).toHaveCount(2)
  for (const box of [pulls.first(), pulls.nth(1), pushes.first(), pushes.nth(1)]) await expect(box).toHaveClass(/\bborder\b.*\brounded\b/)   // the same border
  for (const i of [0, 1]) {
    await expect(pulls.nth(i).getByTestId('volume-autosync-pull')).toHaveCount(1)   // an Auto Sync switch in each volume's box, Pull and Push
    await expect(pushes.nth(i).getByTestId('volume-autosync-push')).toHaveCount(1)
    await expect(pulls.nth(i).getByTestId('local-event-tick')).toHaveCount(3)
    await expect(pushes.nth(i).getByTestId('volume-autosync-folders')).toHaveCount(0)   // no Mapped Folders Too: the Folders list decides
  }
  // the headings, the Auto Sync texts and the bordered boxes start on the same lines in both columns, whatever the lengths of the texts (the columns share grid rows)
  for (const [w, h] of [[1280, 900], [1500, 1000], [1920, 1080]]) {
    await page.setViewportSize({ width: w, height: h })
    for (const part of ['.sync-lead', '.sync-auto', '.sync-boxes']) {
      const [a, b] = await Promise.all([sec.getByTestId('sync-pull').locator(part).boundingBox(), sec.getByTestId('sync-push').locator(part).boundingBox()])
      expect(Math.abs(a.y - b.y), `${part} top at ${w} px wide`).toBeLessThanOrEqual(1)   // heading, Auto Sync text and boxes start on the same lines
      expect(b.x).toBeGreaterThan(a.x + a.width / 2)   // side by side
    }
  }
  // a volume's name is not repeated as a title above its switch: the switch says Pull from / Push to {name}
  await expect(pulls.first()).toContainText('Pull from'); await expect(pushes.first()).toContainText('Push to')
})
