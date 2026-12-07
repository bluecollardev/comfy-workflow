import { test, expect, podCard } from './fixtures'

// The tree a stereo render leaves on the volume (<element>/L, <element>/R, <element>/proxy; Lucas, 2026-12-07): ONE row in the Outputs window, both eyes filled.
const E = 'canalv2-production/canalv2-v020/archival-083/main_main'
const frames = (eye) => Array.from({ length: 3 }, (_, n) => ({ key: `${E}/${eye}/archival-083_MAIN_${eye}_4k.${String(n).padStart(4, '0')}.dpx`, bytes: 49445504, modified: '2026-12-06T13:15:00' }))
const FILES = [...frames('L'), ...frames('R'), { key: `${E}/proxy/archival-083_MAIN_SBS_proxy.mov`, bytes: 9000, modified: '2026-12-05T23:07:00' }]

test('a stopped pod: the L, R and proxy folders of one element are one row with both eyes and the side-by-side video', async ({ page, api }) => {
  for (const p of api.state.pods) { p.status = 'stopped'; p.web_ui_url = null; p.uptime_seconds = null }
  api.state.history.runs = {}
  api.state.s3Outputs = { files: FILES }
  await page.addInitScript(() => { try { localStorage.setItem('outputs.showStereo', 'true') } catch {} })
  await page.goto('/')
  await podCard(page, 'ComfyUI-Dev').getByTestId('pod-outputs').click()
  const m = page.getByTestId('pod-outputs-modal')
  const runs = m.getByTestId('pod-outputs-run')
  await expect(runs).toHaveCount(1)
  await expect(runs.locator('[data-head=\"allframes\"]')).toContainText(/Left Eye \d+.*Right Eye \d+/)
  await expect(runs.locator('[data-testid="outputs-eye-slot"][data-role="sbs"]').getByTestId('outputs-eye-video')).toHaveCount(1)
  await expect(runs.getByTestId('outputs-eye-view')).toHaveText(['Both', 'Left Eye', 'Right Eye'])
})

test('Refresh after a first listing that failed opens the round\'s folder, not the volume\'s top level', async ({ page, api }) => {
  const dev = api.state.pods.find((p) => p.name === 'ComfyUI-Dev'); dev.round = 'canalv2-v020'; dev.status = 'stopped'; dev.web_ui_url = null
  api.state.history.runs = {}
  api.state.s3Outputs = { files: FILES, fail: 'The volume listing did not answer in 45 s' }
  await page.goto('/')
  await podCard(page, 'ComfyUI-Dev').getByTestId('pod-outputs').click()
  const m = page.getByTestId('pod-outputs-modal')
  await expect(m).toContainText('could not be listed')
  await expect(m.getByTestId('pod-outputs-offline')).toHaveCount(0)   // a failed listing never says to start a pod
  api.state.s3Outputs = { files: FILES }
  await m.getByTestId('pod-outputs-refresh').click()
  await expect(m.getByTestId('pod-outputs-crumb')).toHaveText(['output', 'canalv2-production', 'canalv2-v020'])
})

test('This Round shows only the round\'s folders; with no folder for the round it offers none, and All Outputs still does', async ({ page, api }) => {
  const dev = api.state.pods.find((p) => p.name === 'ComfyUI-Dev'); dev.round = 'no-such-round'
  api.state.history.runs = {}
  api.state.s3Outputs = { files: [...FILES, { key: 'mono_v021/x/y.png', bytes: 1, modified: '2026-12-01T00:00:00' }] }
  await page.goto('/')
  await podCard(page, 'ComfyUI-Dev').getByTestId('pod-outputs').click()
  const m = page.getByTestId('pod-outputs-modal')
  await expect(m.getByTestId('pod-outputs-round-none')).toBeVisible()
  await expect(m.getByTestId('pod-outputs-folder')).toHaveCount(0)
  await m.getByTestId('pod-outputs-scope-all').click()
  await expect(m.getByTestId('pod-outputs-folder')).toHaveText(['canalv2-production', 'mono_v021'])
})
