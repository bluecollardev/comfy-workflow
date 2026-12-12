import { test, expect, openVolumeSync } from './fixtures'

// Lucas, 2026-12-12 (desktop screenshot): the Sync window drew a red alert with the ban icon and no message. The transport alert starts as { kind: 'none', reason: '' } until the first plan answers;
// it is drawn only when it has a reason to say, so there is no empty box before the plan arrives (and none for a route that says nothing).
test('the Sync window draws no alert with no message while the plan is still loading; the transport line appears with its reason when the plan answers', async ({ page }) => {
  await page.addInitScript(() => {
    window.__e2eSync = {
      plan: () => new Promise((resolve) => setTimeout(() => resolve({ steps: [{ key: 'comfy-shared', local: '/Users/me/ComfyUI-Shared', remote: '/workspace/ComfyUI-Shared' }], transport: { kind: 's3', reason: 'over S3, no pod' }, shared: null }), 1500)),
      count: async () => ({ pending: false, all: { total_files: 10, total_bytes: 1e9 } }), start: async () => ({ ok: true }), cancel: async () => ({ ok: true }), state: async () => ({ running: false, events: [] }),
      onEvent: () => () => {}, folders: async () => ({ steps: [] }),
    }
  })
  await page.goto('/')
  const dialog = await openVolumeSync(page, 'vol1')
  await expect(dialog.getByTestId('sync-route')).toBeVisible()
  const started = Date.now()
  while (Date.now() - started < 1000) {   // the plan is still pending: no red alert, and no alert at all without text
    await expect(dialog.getByTestId('sync-transport')).toHaveCount(0)
    for (const a of await dialog.locator('.alert').all()) expect((await a.innerText()).trim().length).toBeGreaterThan(0)
    await page.waitForTimeout(50)
  }
  await expect(dialog.getByTestId('sync-transport')).toContainText('over S3, no pod', { timeout: 5000 })   // the plan answered: the line is there, with its words
})
