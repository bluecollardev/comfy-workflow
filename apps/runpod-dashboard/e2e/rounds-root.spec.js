import { test, expect } from './fixtures'

// ADR-073: Import Round, volume source: the Rounds Folder (under comfy-shared/workflows/) and the Round Adapter are settings, saved with Apply; the rounds are listed again after.
test('the volume source has a Rounds Folder and a Round Adapter; Apply saves both as settings and lists the rounds again', async ({ page, api }) => {
  api.state.sharedVolume = 'vol1'
  await page.goto('/')
  await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  await expect(dlg.getByTestId('import-round-rounds-row')).toHaveCount(0)   // BH is the default source: no rounds folder to choose
  await dlg.getByTestId('import-round-source').selectOption('volume')
  const root = dlg.getByTestId('import-round-rounds-root'), adapter = dlg.getByTestId('import-round-rounds-adapter'), apply = dlg.getByTestId('import-round-rounds-apply')
  await expect(root).toHaveValue(''); await expect(root).toHaveAttribute('placeholder', "every adapter's folder (default)")
  await expect(apply).toBeDisabled()
  await expect(adapter.locator('option')).toContainText(["Automatic (each round's own adapter)", 'Stereo (nf) rounds: on the volume', 'Agent made'])
  await adapter.selectOption('nf-rounds-layout')
  await expect(apply).toBeEnabled()
  await root.fill('canalv2/')
  await apply.click()
  await expect.poll(() => api.state.settings.rounds_adapter).toBe('nf-rounds-layout')
  expect(api.state.settings.rounds_root).toBe('canalv2/')
  await expect(apply).toBeDisabled()   // saved: nothing left to apply
})

// The rounds list of a volume with many rounds has a filter (nf, canal, proxy ...), and Select All follows it.
test('a long list of volume rounds has a filter; it narrows the list and Select All', async ({ page, api }) => {
  api.state.sharedVolume = 'vol1'
  api.state.volumeLib = { rounds: ['proxy_v004e', 'proxy_v004f', 'proxy_v005', 'canalv2/nf-4k-v18_pod_2026-12-03_v001', 'canalv2/nf-4k-pod_2026-11-06_v002', 'mono_v020', 'mono_v021'].map((n) => ({ source: 'volume', id: n, name: n, kind: 'round', volume_id: 'vol1', shots: ['a-001'], staged: true, verified: false, importable: true })) }
  await page.goto('/')
  await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  await dlg.getByTestId('import-round-source').selectOption('volume')
  await expect(dlg.getByTestId('import-round-option')).toHaveCount(7)
  await dlg.getByTestId('import-round-filter').fill('nf-4k')
  await expect(dlg.getByTestId('import-round-option')).toHaveCount(2)
  await dlg.getByTestId('import-round-select-all').check()
  await dlg.getByTestId('import-round-filter').fill('')
  await expect(dlg.locator('[data-testid="import-round-option"] input:checked')).toHaveCount(2)   // Select All took only what the filter showed
})
