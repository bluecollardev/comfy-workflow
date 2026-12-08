import { test, expect, podCard, fileTiles } from './fixtures'
import { makeDpx } from '../src/utils/dpx-fixture.mjs'

// While a render writes frames, the file list and the pod cards refresh. An open viewer (and the Outputs window) must stay.
const SUB = 'proxy_v004/archival-080/archival-080_a_v004_dpx16'
const frameName = (n) => `archival-080_a_v004_proxy.${String(n).padStart(4, '0')}.dpx`
const dpx = (n) => makeDpx({ width: 16, height: 8, bits: 16, fn: (x, y, c) => (c === 0 ? Math.min(65535, (n + 1) * 2000 + x * 500) : c === 1 ? 30000 : 0) })
const frames = (count) => Array.from({ length: count }, (_, n) => ({ filename: frameName(n), subfolder: SUB, type: 'output' }))
const run = (count, id = 'dddddddd-1111-2222') => ({ prompt_id: id, workflow: 'rounds/r1/archival-080/proxy.json', status: 'success', started_at: '2026-11-17T10:00:00Z', duration_s: 80, cost_estimate: 0.02, outputs: frames(count) })

async function openViewer(page, api, name = 'ComfyUI-Dev') {
  await page.context().route('**/view?*', (r) => {
    const fr = /\.(\d+)\.dpx/.exec(decodeURIComponent(r.request().url()))
    return r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: fr ? 'image/png' : 'text/plain', body: fr ? dpx(Number(fr[1])) : '{}' })
  })
  await page.goto('/')
  await podCard(page, name).getByTestId('pod-outputs').click()
  await page.getByTestId('pod-outputs-modal').locator('[data-testid="outputs-tile"][data-kind="dpx"]').first().click()
  const v = page.locator('.viewer-overlay[data-testid="dpx-viewer"]')
  await expect(v.getByTestId('dpx-viewer-canvas')).toHaveAttribute('data-drawn', '0')
  return v
}
// The buttons sit under the viewer's overlay: fire them the way a timer would, without a pointer.
const refreshWindow = (page) => page.getByTestId('pod-outputs-refresh').dispatchEvent('click')
const refreshDashboard = (page) => page.getByTestId('refresh').dispatchEvent('click')
const settle = (page) => page.waitForTimeout(700)

test('a refresh of the file list keeps the viewer open on the same frame', async ({ page, api }) => {
  api.state.history.runs['pod-aaaaaaaa'].unshift(run(6))
  const v = await openViewer(page, api)
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight')
  await expect(v.getByTestId('dpx-viewer-frame')).toHaveText(/3 \/ 6/)
  await refreshDashboard(page); await settle(page)
  await refreshWindow(page); await settle(page)
  await expect(v).toBeVisible()
  await expect(v.getByTestId('dpx-viewer-frame')).toHaveText(/3 \/ 6/)
})

test('frames added by a running render appear without closing the viewer or losing the place', async ({ page, api }) => {
  api.state.history.runs['pod-aaaaaaaa'].unshift(run(4))
  const v = await openViewer(page, api)
  await page.keyboard.press('ArrowRight')
  await expect(v.getByTestId('dpx-viewer-frame')).toHaveText(/2 \/ 4/)
  api.state.history.runs['pod-aaaaaaaa'][0] = run(9)
  await refreshWindow(page); await settle(page)
  await expect(v).toBeVisible()
  await expect(v.getByTestId('dpx-viewer-frame')).toHaveText(/2 \/ (4|9)/)
})

test('playing goes on through a refresh', async ({ page, api }) => {
  api.state.history.runs['pod-aaaaaaaa'].unshift(run(48))
  const v = await openViewer(page, api)
  await page.keyboard.press(' ')
  await expect(v.getByTestId('dpx-viewer-frame')).not.toHaveText(/^\s*1 \/ 48/)
  await refreshDashboard(page); await refreshWindow(page); await settle(page)
  await expect(v).toBeVisible()
  const a = await v.getByTestId('dpx-viewer-frame').textContent()
  await expect.poll(() => v.getByTestId('dpx-viewer-frame').textContent()).not.toBe(a)
})

test('new runs pushing this one to the next page do not close the viewer', async ({ page, api }) => {
  api.state.history.runs['pod-aaaaaaaa'].unshift(run(4))
  const v = await openViewer(page, api)
  const newer = Array.from({ length: 120 }, (_, i) => ({ prompt_id: `n${String(i).padStart(7, '0')}-1111`, workflow: `rounds/r1/s${i}/g.json`, status: 'success', started_at: '2026-11-18T10:00:00Z', duration_s: 1, cost_estimate: 0, outputs: [{ filename: `s${i}.png`, subfolder: '', type: 'output' }] }))
  api.state.history.runs['pod-aaaaaaaa'].unshift(...newer)
  await refreshWindow(page); await settle(page)
  await expect(v).toBeVisible()
})

test('a pod card that gets stacked with another run keeps its Outputs window and viewer', async ({ page, api }) => {
  api.state.pods[0].name = 'queue-shots-1'
  api.state.history.runs['pod-aaaaaaaa'].unshift(run(4))
  const v = await openViewer(page, api, 'queue-shots-1')
  api.state.pods.push({ ...api.state.pods[0], id: 'pod-dddddddd', name: 'queue-shots-2' })
  await refreshDashboard(page); await settle(page)
  await expect(v).toBeVisible()
  await expect(page.getByTestId('pod-outputs-modal')).toBeVisible()
})

test('a pod that is gone from the list does not take the open viewer with it', async ({ page, api }) => {
  api.state.history.runs['pod-aaaaaaaa'].unshift(run(4))
  const v = await openViewer(page, api)
  api.state.pods = api.state.pods.filter((p) => p.id !== 'pod-aaaaaaaa')
  await refreshDashboard(page); await settle(page)
  await expect(v).toBeVisible()
})

test('what was held catches up when the viewer and the window are closed', async ({ page, api }) => {
  api.state.history.runs['pod-aaaaaaaa'].unshift(run(4))
  const v = await openViewer(page, api)
  api.state.history.runs['pod-aaaaaaaa'][0] = run(9)
  api.state.pods = api.state.pods.filter((p) => p.id !== 'pod-bbbbbbbb')
  await refreshWindow(page); await refreshDashboard(page); await settle(page)
  const tile = page.getByTestId('pod-outputs-modal').locator('[data-testid="outputs-tile"][data-kind="dpx"]').first()
  await expect(tile).toHaveAttribute('data-frames', '4')
  await page.keyboard.press('Escape')
  await expect(v).toHaveCount(0)
  await expect(podCard(page, 'ComfyUI-Batch')).toHaveCount(1)   // the dashboard is still held: the window is open
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('pod-outputs-modal')).toHaveCount(0)
  await expect(podCard(page, 'ComfyUI-Batch')).toHaveCount(0)
  await podCard(page, 'ComfyUI-Dev').getByTestId('pod-outputs').click()
  await expect(page.getByTestId('pod-outputs-modal').locator('[data-testid="outputs-tile"][data-kind="dpx"]').first()).toHaveAttribute('data-frames', '9')
})

test('the picture viewer stays open through a refresh too', async ({ page, api }) => {
  api.state.history.runs['pod-aaaaaaaa'].unshift({ ...run(0), outputs: [{ filename: 'still_0001.png', subfolder: '', type: 'output' }] })
  await page.context().route('**/view?*', (r) => r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64') }))
  await page.goto('/')
  await podCard(page, 'ComfyUI-Dev').getByTestId('pod-outputs').click()
  const m = page.getByTestId('pod-outputs-modal')
  await fileTiles(m).filter({ hasText: 'still_0001' }).first().locator('button, a, img').first().click()
  const open = page.locator('.viewer-overlay')
  await expect(open).toHaveCount(1)
  await refreshWindow(page); await refreshDashboard(page); await settle(page)
  await expect(open).toHaveCount(1)
})
