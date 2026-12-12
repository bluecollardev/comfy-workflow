import { test, expect, podCard, modal } from './fixtures'
import { t } from './i18n'

// Lucas, 2026-12-12: "if form changes state we enable save button, period", and "if form is not dirty (unchanged) it should be disabled".
// The small forms that have a button of their own: the Slack settings Save, the MCP bridge target's Apply, a pod's title, a pod's idle stop, a round's title and an adapter's title.
// Each button is off until the field differs from what is saved, goes off again when the old value is put back, and nothing is written before it is pressed.
const openConnect = async (page, tab) => { await page.goto('/'); await page.getByTestId('open-connect').click(); const d = modal(page, t('connect.title')); await d.getByRole('tab', { name: t(`connect.${tab}`) }).click(); return d }

test.describe('Connect > Slack: Save follows the form', () => {
  test('Save is off until a field differs from what is saved; the old value put back turns it off; nothing is written before it', async ({ page, api }) => {
    const d = await openConnect(page, 'slack'); await expect(d.getByTestId('slack-pane')).toBeVisible()
    const save = d.getByTestId('publish-slack-save')
    await expect(save).toBeDisabled()
    for (const id of ['publish-slack-channel', 'publish-slack-username']) {
      const input = d.getByTestId(id), was = await input.inputValue()
      await input.fill(`${was}x`)
      await expect(save).toBeEnabled()
      await input.fill(was)
      await expect(save).toBeDisabled()
    }
    await d.getByTestId('publish-slack-webhook').fill('https://hooks.slack.com/services/T0/B0/xxxx9f2k')
    await expect(save).toBeEnabled()
    await d.getByTestId('publish-slack-webhook').fill('')
    await expect(save).toBeDisabled()
    expect(api.calls.filter((c) => c.method === 'PUT' && c.path === '/publish/settings')).toHaveLength(0)
    await d.getByTestId('publish-slack-username').fill('Robot')
    await save.click(); await expect(d.getByTestId('publish-slack-saved')).toBeVisible()
    expect(api.calls.filter((c) => c.method === 'PUT' && c.path === '/publish/settings')).toHaveLength(1)
    await expect(save).toBeDisabled()   // saved: clean again
  })
})

test.describe('Connect > MCP: the bridge target\'s Apply follows the field', () => {
  test('Apply is off until the typed address differs from the target in use', async ({ page }) => {
    await page.goto('/')
    await page.getByTestId('open-connect').click()
    const d = modal(page, t('connect.title')); await d.getByRole('tab', { name: t('connect.mcp') }).click()
    const br = d.locator('[data-testid="mcp-endpoint"][data-id="comfy-bridge"]')
    await br.getByTestId('mcp-target-select').selectOption({ label: t('mcp.targetCustom') })
    const apply = br.getByTestId('mcp-target-apply'), url = br.getByTestId('mcp-target-url')
    await expect(apply).toBeDisabled()   // nothing typed
    await url.fill('http://10.0.0.5:8188'); await expect(apply).toBeEnabled()
    await url.fill(''); await expect(apply).toBeDisabled()
    await url.fill('http://10.0.0.5:8188'); await apply.click()
    await expect(br.getByTestId('mcp-command')).toContainText('--comfy http://10.0.0.5:8188')
    await expect(apply).toBeDisabled()   // the address typed is the one in use
    await url.fill('http://10.0.0.6:8188'); await expect(apply).toBeEnabled()
    await url.fill('http://10.0.0.5:8188'); await expect(apply).toBeDisabled()   // put back
  })
})

test.describe('Pod card: the title and the idle stop', () => {
  test('the title\'s check is off until the text differs from the title; the same text, or Cancel, changes nothing', async ({ page, api }) => {
    await page.goto('/')
    const card = podCard(page, 'ComfyUI-Batch')
    await card.getByTestId('pod-rename').click()
    const save = card.getByTestId('pod-rename-save'), input = card.getByTestId('pod-rename-input')
    await expect(save).toBeDisabled()
    await input.fill('cgi-042 plates'); await expect(save).toBeEnabled()
    expect(api.calls.filter((c) => c.method === 'PUT' && /^\/pods\/[^/]+\/name$/.test(c.path))).toHaveLength(0)   // typing writes nothing
    await input.fill('ComfyUI-Batch'); await expect(save).toBeDisabled()   // put back
    await input.fill('cgi-042 plates')
    await save.click()
    await expect(podCard(page, 'cgi-042 plates')).toBeVisible()
    expect(api.calls.filter((c) => c.method === 'PUT' && /^\/pods\/[^/]+\/name$/.test(c.path))).toHaveLength(1)
  })
  test('the idle stop\'s Save is off until the minutes differ; nothing is written before it', async ({ page, api }) => {
    api.state.pods[0].idle_stop_minutes = 30
    await page.goto('/')
    const card = podCard(page, 'ComfyUI-Dev')
    await card.getByTestId('pod-idle-edit').click()
    const save = card.getByTestId('pod-idle-save'), input = card.getByTestId('pod-idle-input')
    await expect(input).toHaveValue('30'); await expect(save).toBeDisabled()
    await input.fill('10'); await expect(save).toBeEnabled()
    expect(api.calls.filter((c) => c.method === 'PUT' && c.path === '/pods/pod-aaaaaaaa/idle')).toHaveLength(0)
    await input.fill('30'); await expect(save).toBeDisabled()   // put back
    await input.fill('10'); await save.click()
    await expect(card.getByTestId('pod-idle')).toContainText(t('pod.idleAfter', { n: 10 }))
    expect(api.calls.filter((c) => c.method === 'PUT' && c.path === '/pods/pod-aaaaaaaa/idle')).toHaveLength(1)
  })
})

test.describe('Rounds: the title\'s check follows the field', () => {
  test('the round\'s check is off until the text differs from the title', async ({ page, api }) => {
    const batch = api.state.pods.find((p) => p.name === 'ComfyUI-Batch')
    batch.round = 'brynley-comfy-2026-11-06'; batch.round_label = 'brynley-comfy-2026-11-06'
    await page.goto('/')
    const round = page.locator('[data-testid="round-section"][data-round="brynley-comfy-2026-11-06"]')
    await round.getByTestId('round-rename').click()
    const save = round.getByTestId('round-rename-save'), input = round.getByTestId('round-rename-input')
    await expect(save).toBeDisabled()
    await input.fill('Reel 1 conversions'); await expect(save).toBeEnabled()
    await input.fill('brynley-comfy-2026-11-06'); await expect(save).toBeDisabled()   // put back
    await input.fill('Reel 1 conversions'); await save.click()
    await expect(round.getByTestId('round-title')).toHaveText('Reel 1 conversions')
  })
})

test.describe('Default Configuration > Import adapters: the title\'s check follows the field', () => {
  test('the check is off until the title differs and is not empty', async ({ page }) => {
    await page.goto('/')
    await page.getByTestId('open-config').click()
    const cfg = page.locator('.modal.show', { has: page.getByTestId('config-modal') })
    await cfg.getByTestId('cfg-tab-adapters').click()
    const row = cfg.locator('[data-testid="adapter-row"][data-id="agent-made"]')
    await row.getByTestId('adapter-rename').click()
    const save = row.getByTestId('adapter-rename-save'), input = row.getByTestId('adapter-rename-input'), was = await input.inputValue()
    await expect(save).toBeDisabled()
    await input.fill(`${was} 2`); await expect(save).toBeEnabled()
    await input.fill(was); await expect(save).toBeDisabled()   // put back
    await input.fill(''); await expect(save).toBeDisabled()
    await input.fill(`${was} 2`); await save.click()
    await expect(row).toContainText(`${was} 2`)
  })
})
