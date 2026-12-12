import { test, expect, modal, cfgTab, answerConfirm, openPublishing } from './fixtures'
import { t } from './i18n'

// Storage adapters (docs/ADR-063): Default Configuration > Adapters has an Import group and a Storage group. A storage adapter is one S3-compatible storage with an on/off switch.
// Built in: the publish destination (its form moved here from Publishing), Panama, and Wasabi. The core is faked (state.storage in e2e/fixtures.js).
const open = async (page, tab = 'storage') => { await page.goto('/'); await page.getByTestId('open-config').click(); const d = modal(page, t('config.title')); await cfgTab(d, tab); return d }
const card = (d, id) => d.locator(`[data-testid="storage-card"][data-id="${id}"]`)
const calls = (api, k) => (api.state.storage?.calls || []).filter((c) => k in c).map((c) => c[k])
// Lucas, 2026-12-12: "if form changes state we enable save button, period". Nothing on this tab is written when it is clicked: the switches, the default, the order, a title and each card's
// fields are drafts that the window's one Save writes, and putting one back where it was makes the window clean again.
const saveBtn = (d) => d.getByTestId('config-save')
const writesOf = (api) => (api.state.storage?.calls || []).filter((c) => !('list' in c))   // every call that is not a read

test('Storage is a tab of its own with the publish destination, Panama and Wasabi; Adapters keeps the import adapters; there is no Publishing tab', async ({ page }) => {
  const d = await open(page, 'adapters')
  await expect(d.getByTestId('section-adapters')).toHaveText('Adapters'); await expect(d.getByTestId('adapter-manager')).toBeVisible(); await expect(d.getByTestId('storage-card').first()).toBeHidden()
  await expect(d.getByTestId('cfg-tabs').getByRole('tab', { name: 'Publishing' })).toHaveCount(0)   // Publishing is on the BH row in Network Volumes
  await cfgTab(d, 'storage')
  await expect(d.getByTestId('section-storage')).toHaveText('Storage')
  await expect(d.getByTestId('storage-card')).toHaveCount(2)   // the Panama exchange is a role of the publish card
  await expect(d.getByTestId('storage-card').evaluateAll((els) => els.map((e) => e.dataset.id))).resolves.toEqual(['publish-s3', 'wasabi'])
  await expect(card(d, 'publish-s3')).toHaveAttribute('data-enabled', 'true'); await expect(card(d, 'publish-s3').getByTestId('storage-enabled-panama')).toBeChecked(); await expect(card(d, 'wasabi')).toHaveAttribute('data-enabled', 'false')
  await expect(card(d, 'wasabi').getByTestId('storage-ready')).toHaveText('not ready')
  await expect(card(d, 'publish-s3').getByTestId('storage-same-bucket')).toBeChecked(); await expect(card(d, 'publish-s3').getByTestId('publish-s3-prefix')).toHaveValue('returns/BKK/')   // the destination's form is in the card; its bucket is the Panama one
  await expect(card(d, 'publish-s3').getByTestId('cfg-panama-bucket')).toHaveValue('bh-panama-exchange-610140802195')   // so is the Panama bucket's (keys, bucket, region, profile, pull on start)
  await expect(card(d, 'publish-s3').getByTestId('cfg-panama-pull')).toBeVisible()
})

test('Wasabi: switching it on is refused until its bucket and keys are saved; then it is saved on, all with the window\'s Save', async ({ page, api }) => {
  const d = await open(page), w = card(d, 'wasabi')
  await expect(saveBtn(d)).toBeDisabled()
  await w.getByTestId('storage-enabled').click({ force: true })
  await expect(w).toHaveAttribute('data-enabled', 'true')   // a draft: nothing is told to the core yet
  await expect(saveBtn(d)).toBeEnabled(); expect(calls(api, 'enable')).toEqual([])
  await saveBtn(d).click()
  await expect(d.getByTestId('storage-error')).toContainText('cannot be switched on')
  await expect(w).toHaveAttribute('data-enabled', 'false')   // a refused switch is back where it was saved
  await expect(saveBtn(d)).toBeDisabled()
  await w.getByTestId('storage-bucket').fill('bh-wasabi'); await w.getByTestId('storage-region').fill('eu-central-1')
  await w.getByTestId('storage-access-key').fill('WASABIKEY12345678'); await w.getByTestId('storage-secret-key').fill('wasabisecretwasabisecret1234')
  await expect(saveBtn(d)).toBeEnabled(); expect(calls(api, 'save')).toEqual([])
  await saveBtn(d).click(); await expect(d).toBeHidden()
  expect(calls(api, 'save')[0]).toMatchObject({ id: 'wasabi', bucket: 'bh-wasabi', region: 'eu-central-1' })
  const d2 = await open(page), w2 = card(d2, 'wasabi')
  await expect(w2.getByTestId('storage-ready')).toHaveText('ready')
  await expect(w2.getByTestId('storage-access-key')).toHaveValue(''); await expect(w2.getByTestId('storage-access-key')).toHaveAttribute('placeholder', /Saved: …5678/)   // a key is never shown again
  await w2.getByTestId('storage-test').click(); await expect(w2.getByTestId('storage-test-result')).toHaveText('OK: bh-wasabi answered')
  await w2.getByTestId('storage-enabled').click({ force: true })
  await saveBtn(d2).click(); await expect(d2).toBeHidden()
  const d3 = await open(page); await expect(card(d3, 'wasabi')).toHaveAttribute('data-enabled', 'true'); expect(calls(api, 'enable')).toEqual(['wasabi', 'wasabi'])   // the first was refused: no bucket, no keys
})

test('Add Storage makes your own S3-compatible adapter, and Delete removes it after a confirm', async ({ page, api }) => {
  const d = await open(page)
  await expect(d.getByTestId('storage-none')).toBeVisible()
  await d.getByTestId('storage-add').click(); await d.getByTestId('storage-new-type-s3').check()
  await d.getByTestId('storage-new-name').fill('Backblaze B2'); await d.getByTestId('storage-new-endpoint').fill('https://s3.us-west-004.backblazeb2.com')
  await d.getByTestId('storage-new-region').fill('us-west-004'); await d.getByTestId('storage-new-bucket').fill('bh-b2')
  await d.getByTestId('storage-new-save').click()
  const b = card(d, 'backblaze-b2'); await expect(b).toBeVisible(); await expect(b).toHaveAttribute('data-enabled', 'false'); await expect(d.getByTestId('storage-none')).toHaveCount(0)
  await b.getByTestId('storage-delete').click(); await answerConfirm(page, true)
  await expect(card(d, 'backblaze-b2')).toHaveCount(0); expect(calls(api, 'remove')).toEqual(['backblaze-b2'])
})

test('Panama is switched off and on here, in the same card as its keys and bucket: a draft until Save', async ({ page, api }) => {
  const d = await open(page), p = card(d, 'publish-s3')
  await p.getByTestId('storage-enabled-panama').click({ force: true })
  await expect(saveBtn(d)).toBeEnabled(); await expect(p.getByTestId('storage-unsaved')).toBeVisible()
  expect(calls(api, 'disable')).toEqual([])
  await p.getByTestId('storage-enabled-panama').click({ force: true })   // put back
  await expect(saveBtn(d)).toBeDisabled(); await expect(p.getByTestId('storage-unsaved')).toHaveCount(0)
  await p.getByTestId('storage-enabled-panama').click({ force: true })
  await expect(p.getByTestId('cfg-panama-access')).toBeVisible()
  await saveBtn(d).click()
  await expect.poll(() => calls(api, 'disable')).toEqual(['panama-s3'])
})

test('An older core says to restart', async ({ page, api }) => {
  api.state.storage = { old: true }
  const d = await open(page)
  await expect(d.getByTestId('storage-restart')).toHaveText('Restart the app to use Storage adapters')
})

// docs/ADR-064: the events moved to Network Volumes > Sync Rules (e2e/volumes-sync-rules.spec.js); this tab keeps the order of the cards.
test('the Storage tab has no Upload On block and no event switches (they are Sync Rules in Network Volumes)', async ({ page }) => {
  const d = await open(page)
  await expect(d.getByTestId('storage-card').first()).toBeVisible()
  await expect(d.getByTestId('storage-events')).toHaveCount(0); await expect(d.locator('[data-testid^="storage-event-"]')).toHaveCount(0)
  await expect(d.getByTestId('storage-publish-events')).toHaveCount(0); await expect(d).not.toContainText('Upload On')
  await expect(card(d, 'wasabi').getByTestId('storage-default')).toBeVisible()   // the rest of the card stays
})

const drag = async (page, d, from, onto) => {
  // the cards are far apart in the window, so the drag events are sent to them directly
  const dt = await page.evaluateHandle(() => new DataTransfer())
  await card(d, from).getByTestId('storage-handle').dispatchEvent('dragstart', { dataTransfer: dt })
  await card(d, onto).dispatchEvent('dragover', { dataTransfer: dt }); await card(d, onto).dispatchEvent('drop', { dataTransfer: dt })
}
const order = (d) => d.getByTestId('storage-card').evaluateAll((els) => els.map((e) => e.dataset.id))

test('the cards are dragged into order with the handle; the order is a draft that Save writes, and dragging back is no change', async ({ page, api }) => {
  const d = await open(page)
  await drag(page, d, 'wasabi', 'publish-s3')
  await expect(order(d)).resolves.toEqual(['wasabi', 'publish-s3'])
  await expect(saveBtn(d)).toBeEnabled(); expect(calls(api, 'order')).toEqual([])   // nothing is written by the drop
  await drag(page, d, 'publish-s3', 'wasabi')   // and back
  await expect(order(d)).resolves.toEqual(['publish-s3', 'wasabi'])
  await expect(saveBtn(d)).toBeDisabled()
  await drag(page, d, 'wasabi', 'publish-s3')
  await saveBtn(d).click(); await expect(d).toBeHidden()
  await expect.poll(() => calls(api, 'order').at(-1)).toEqual(['wasabi', 'publish-s3', 'panama-s3'])
  const d2 = await open(page); await expect(order(d2)).resolves.toEqual(['wasabi', 'publish-s3'])
})

test('every storage card can be renamed, the built-ins too: a title is a draft that Save writes; the saved title typed again, or Cancel, is no change', async ({ page, api }) => {
  const d = await open(page), p = card(d, 'publish-s3'), w = card(d, 'wasabi')
  const saved = await p.getByTestId('storage-name').innerText()
  await p.getByTestId('storage-rename').click()
  await p.getByTestId('storage-rename-input').fill('Panama BH')
  await expect(saveBtn(d)).toBeEnabled(); expect(calls(api, 'save')).toEqual([])   // typing writes nothing
  await p.getByTestId('storage-rename-input').press('Enter')
  await expect(p.getByTestId('storage-name')).toHaveText('Panama BH'); await expect(p.getByTestId('storage-unsaved')).toBeVisible()
  await p.getByTestId('storage-rename').click(); await p.getByTestId('storage-rename-input').fill(saved); await p.getByTestId('storage-rename-done').click()   // the saved title typed again
  await expect(saveBtn(d)).toBeDisabled(); await expect(p.getByTestId('storage-unsaved')).toHaveCount(0)
  await w.getByTestId('storage-rename').click(); await w.getByTestId('storage-rename-input').fill('Long-term')
  await expect(saveBtn(d)).toBeEnabled()
  await w.getByTestId('storage-rename-cancel').click()   // Cancel puts the saved title back
  await expect(saveBtn(d)).toBeDisabled(); await expect(w.getByTestId('storage-name')).toHaveText('Wasabi')
  await p.getByTestId('storage-rename').click(); await p.getByTestId('storage-rename-input').fill('Panama BH'); await p.getByTestId('storage-rename-input').press('Enter')
  await w.getByTestId('storage-rename').click(); await w.getByTestId('storage-rename-input').fill('Long-term'); await w.getByTestId('storage-rename-done').click()
  await saveBtn(d).click(); await expect(d).toBeHidden()
  expect(calls(api, 'save').map((c) => `${c.id}:${c.name}`).sort()).toEqual(['publish-s3:Panama BH', 'wasabi:Long-term'])
  const d2 = await open(page); await expect(card(d2, 'wasabi').getByTestId('storage-name')).toHaveText('Long-term')
})

test('Add Storage opens at the top and scrolled to, offers Wasabi or S3, and the new storage is first in the list', async ({ page, api }) => {
  const d = await open(page)
  await d.getByTestId('storage-add').click()
  await expect(d.getByTestId('storage-add-form')).toBeInViewport()
  const ids = async () => d.getByTestId('storage-card').evaluateAll((els) => els.map((e) => e.dataset.id))
  await expect(d.getByTestId('storage-new-type-wasabi')).toBeChecked()
  await expect(d.getByTestId('storage-new-endpoint')).toHaveCount(0)   // a Wasabi bucket gets its endpoint from the region
  await d.getByTestId('storage-new-type-s3').check(); await expect(d.getByTestId('storage-new-endpoint')).toBeVisible()
  await d.getByTestId('storage-new-type-wasabi').check()
  await d.getByTestId('storage-new-name').fill('Archive'); await d.getByTestId('storage-new-region').fill('eu-central-1'); await d.getByTestId('storage-new-bucket').fill('archive-bkt')
  await d.getByTestId('storage-new-save').click()
  await expect.poll(async () => (await ids())[0]).toBe('archive')
  expect(calls(api, 'save').find((x) => x.name === 'Archive').endpoint).toBe('https://s3.eu-central-1.wasabisys.com')
})

test('the bucket and region are shown once: the destination follows them while "same bucket and region" is ticked', async ({ page }) => {
  const d = await open(page), c = card(d, 'publish-s3')
  await expect(c.getByTestId('storage-same-bucket')).toBeChecked()   // the fake destination is the Panama bucket and region
  await expect(c.getByTestId('cfg-panama-bucket')).toHaveCount(1); await expect(c.getByTestId('publish-s3-bucket')).toHaveCount(0); await expect(c.getByTestId('publish-s3-region')).toHaveCount(0)
  await c.getByTestId('storage-same-bucket').uncheck()
  await expect(c.getByTestId('publish-s3-bucket')).toBeVisible()   // untick: the destination has its own
})

test('one storage is the default: a switch on the card, a badge, one at a time; the BH cards have none; it is a draft that Save writes', async ({ page, api }) => {
  const d = await open(page), w = card(d, 'wasabi')
  await expect(card(d, 'publish-s3').getByTestId('storage-default')).toHaveCount(0)
  await expect(w.getByTestId('storage-default-badge')).toHaveCount(0)
  await w.getByTestId('storage-default').click({ force: true })
  await expect(w.getByTestId('storage-default-badge')).toHaveText('Default'); await expect(saveBtn(d)).toBeEnabled()
  expect(calls(api, 'default')).toEqual([])
  await w.getByTestId('storage-default').click({ force: true })   // put back
  await expect(w.getByTestId('storage-default-badge')).toHaveCount(0); await expect(saveBtn(d)).toBeDisabled()
  await w.getByTestId('storage-default').click({ force: true })
  await saveBtn(d).click(); await expect(d).toBeHidden()
  await expect.poll(() => calls(api, 'default').at(-1)).toBe('wasabi')
  const d2 = await open(page), w2 = card(d2, 'wasabi')
  await expect(w2.getByTestId('storage-default-badge')).toHaveText('Default')
  await w2.getByTestId('storage-default').click({ force: true })
  await saveBtn(d2).click(); await expect(d2).toBeHidden()
  await expect.poll(() => calls(api, 'default').at(-1)).toBe('')
})

test('a storage card\'s own fields are part of the window: changing one enables Save, typing the saved value again disables it, and there is no Save button on the card', async ({ page, api }) => {
  const d = await open(page), w = card(d, 'wasabi')
  await expect(w.getByTestId('storage-save')).toHaveCount(0)
  await expect(saveBtn(d)).toBeDisabled()
  for (const [id, value] of [['storage-bucket', 'bh-wasabi'], ['storage-prefix', 'out/'], ['storage-region', 'eu-central-1'], ['storage-endpoint', 'https://s3.example.com'], ['storage-access-key', 'WASABIKEY12345678'], ['storage-secret-key', 'wasabisecretwasabisecret1234']]) {
    const was = await w.getByTestId(id).inputValue()
    await w.getByTestId(id).fill(value)
    await expect(saveBtn(d)).toBeEnabled(); await expect(w.getByTestId('storage-unsaved')).toBeVisible()
    await w.getByTestId(id).fill(was)
    await expect(saveBtn(d)).toBeDisabled()
  }
  expect(writesOf(api)).toEqual([])
  await w.getByTestId('storage-bucket').fill('bh-wasabi')
  await expect(w.getByTestId('storage-test')).toBeDisabled()   // the test acts on what is saved
  await saveBtn(d).click(); await expect(d).toBeHidden()
  expect(calls(api, 'save')[0]).toMatchObject({ id: 'wasabi', bucket: 'bh-wasabi' })
})
