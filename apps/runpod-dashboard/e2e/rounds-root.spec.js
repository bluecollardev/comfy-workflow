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
  await expect(root).toHaveValue(''); await expect(root).toHaveAttribute('placeholder', 'workflows (default)')
  await expect(apply).toBeDisabled()
  await expect(adapter.locator('option')).toContainText(["Default (Brynley's rounds)", 'nf rounds on a volume (<round>/nf-NN/<run>/nf-NN_graph_<ver>_<tag>.json), described in place', 'Agent made'])
  await adapter.selectOption('nf-rounds-layout')
  await expect(root).toHaveAttribute('placeholder', "canalv2 (this adapter's own)")   // the adapter carries its own folder
  await expect(apply).toBeEnabled()
  await root.fill('canalv2/')
  await apply.click()
  await expect.poll(() => api.state.settings.rounds_adapter).toBe('nf-rounds-layout')
  expect(api.state.settings.rounds_root).toBe('canalv2/')
  await expect(apply).toBeDisabled()   // saved: nothing left to apply
})
