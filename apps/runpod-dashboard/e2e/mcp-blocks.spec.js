import { test, expect, modal } from './fixtures'
import { t } from './i18n'

// Connect > MCP: blocking tools (docs/ADR-096), against the fake API.
const openMcp = async (page) => {
  await page.getByTestId('open-connect').click()
  const dialog = modal(page, t('connect.title'))
  await dialog.getByRole('tab', { name: t('connect.mcp') }).click()
  await expect(dialog.getByTestId('connect-mcp')).toBeVisible()
  return dialog
}
const card = (dialog, id) => dialog.locator(`[data-testid="mcp-endpoint"][data-id="${id}"]`)
const row = (c, name) => c.locator(`[data-testid="mcp-block-row"][data-name="${name}"]`)
const count = (blocked, n) => t('mcp.toolsCount', { blocked, n })

test.describe('Connect > MCP > Blocked Tools', () => {
  test('each endpoint lists its own tools with a switch each; a switch blocks and allows one tool', async ({ page, api }) => {
    await page.goto('/')
    const dialog = await openMcp(page)
    const pm = card(dialog, 'pod-manager'), br = card(dialog, 'comfy-bridge')
    await expect(pm.getByTestId('mcp-block-row')).toHaveCount(5)
    await expect(br.getByTestId('mcp-block-row')).toHaveCount(2)
    await expect(pm.getByTestId('mcp-block-count')).toHaveText(count(0, 5))
    await expect(row(pm, 'delete_pod').getByTestId('mcp-block-switch')).not.toBeChecked()

    await row(pm, 'delete_pod').getByTestId('mcp-block-switch').check({ force: true })
    await expect(row(pm, 'delete_pod')).toHaveAttribute('data-blocked', 'true')
    await expect(row(pm, 'delete_pod')).toContainText(t('mcp.toolBlocked'))
    await expect(pm.getByTestId('mcp-block-count')).toHaveText(count(1, 5))
    await expect(br.getByTestId('mcp-block-count')).toHaveText(count(0, 2))
    expect(api.state.mcp.blockCalls).toEqual([{ id: 'pod-manager', tools: ['delete_pod'], blocked: true }])

    await row(pm, 'delete_pod').getByTestId('mcp-block-switch').uncheck({ force: true })
    await expect(row(pm, 'delete_pod')).toHaveAttribute('data-blocked', 'false')
    expect(api.state.mcp.blockCalls.at(-1)).toEqual({ id: 'pod-manager', tools: ['delete_pod'], blocked: false })
  })

  test('Block All and Allow All apply to every tool of that endpoint, filtered or not', async ({ page, api }) => {
    await page.goto('/')
    const dialog = await openMcp(page)
    const pm = card(dialog, 'pod-manager')
    await expect(pm.getByTestId('mcp-allow-all')).toBeDisabled()                    // nothing blocked
    await pm.getByTestId('mcp-block-filter').fill('sync')
    await expect(pm.getByTestId('mcp-block-row')).toHaveCount(2)
    await pm.getByTestId('mcp-block-all').click()
    await expect(pm.getByTestId('mcp-block-count')).toHaveText(count(5, 5))
    await expect(pm.getByTestId('mcp-block-all')).toBeDisabled()
    expect(api.state.mcp.blocked['pod-manager']).toHaveLength(5)
    expect(api.state.mcp.blocked['comfy-bridge']).toEqual([])
    await pm.getByTestId('mcp-allow-all').click()
    await expect(pm.getByTestId('mcp-block-count')).toHaveText(count(0, 5))
    expect(api.state.mcp.blocked['pod-manager']).toEqual([])
    await expect(pm.getByTestId('mcp-allow-all')).toHaveText(t('mcp.allowAll'))
    expect([t('mcp.blockAll'), t('mcp.allowAll')]).toEqual(['Block All', 'Allow All'])
  })

  test('the filter narrows by name or description and says when nothing matches', async ({ page }) => {
    await page.goto('/')
    const dialog = await openMcp(page)
    const pm = card(dialog, 'pod-manager')
    const filter = pm.getByTestId('mcp-block-filter')
    await filter.fill('DELETE')
    await expect(pm.getByTestId('mcp-block-row')).toHaveCount(1)
    await filter.fill('spends money')
    await expect(pm.getByTestId('mcp-block-row')).toHaveAttribute('data-name', 'create_pod')
    await filter.fill('nothing like this')
    await expect(pm.getByTestId('mcp-block-row')).toHaveCount(0)
    await expect(pm.getByTestId('mcp-block-none')).toHaveText(t('mcp.toolsNoMatch'))
    await expect(card(dialog, 'comfy-bridge').getByTestId('mcp-block-row')).toHaveCount(2)   // each card has its own filter
    await filter.fill('')
    await expect(pm.getByTestId('mcp-block-row')).toHaveCount(5)
  })

  test('what is blocked is shown when the tab is opened', async ({ page, api }) => {
    api.state.mcp.blocked['comfy-bridge'] = ['queue_prompt']
    await page.goto('/')
    const dialog = await openMcp(page)
    const br = card(dialog, 'comfy-bridge')
    await expect(row(br, 'queue_prompt').getByTestId('mcp-block-switch')).toBeChecked()
    await expect(br.getByTestId('mcp-block-count')).toHaveText(count(1, 2))
    await expect(dialog.getByTestId('mcp-blocks-damaged')).toHaveCount(0)
  })

  test('a damaged file says so, shows everything blocked, and allowing one tool repairs it with only that one allowed', async ({ page, api }) => {
    api.state.mcp.damaged = 'it is not valid JSON'
    await page.goto('/')
    const dialog = await openMcp(page)
    const pm = card(dialog, 'pod-manager')
    await expect(dialog.getByTestId('mcp-blocks-damaged')).toContainText('every MCP tool is blocked')
    await expect(dialog.getByTestId('mcp-blocks-damaged')).toContainText('it is not valid JSON')
    await expect(pm.getByTestId('mcp-block-count')).toHaveText(count(5, 5))
    await expect(pm.getByTestId('mcp-block-all')).toBeEnabled()                      // writes a good file
    await row(pm, 'list_pods').getByTestId('mcp-block-switch').uncheck({ force: true })
    await expect(dialog.getByTestId('mcp-blocks-damaged')).toHaveCount(0)
    await expect(pm.getByTestId('mcp-block-count')).toHaveText(count(4, 5))
    await expect(card(dialog, 'comfy-bridge').getByTestId('mcp-block-count')).toHaveText(count(2, 2))
  })

  test('a change that fails says why and the switch stays as it was', async ({ page, api }) => {
    api.state.failures['PUT /mcp/blocks'] = 'cannot write mcp-blocks.json: permission denied'
    await page.goto('/')
    const dialog = await openMcp(page)
    const pm = card(dialog, 'pod-manager')
    await row(pm, 'delete_pod').getByTestId('mcp-block-switch').check({ force: true })
    await expect(dialog.getByTestId('mcp-blocks-error')).toContainText('permission denied')
    await expect(row(pm, 'delete_pod').getByTestId('mcp-block-switch')).not.toBeChecked()
    await expect(pm.getByTestId('mcp-block-count')).toHaveText(count(0, 5))
  })

  test('a refused call shows in the History under MCP', async ({ page, api }) => {
    api.state.history.events.unshift({ ts: new Date().toISOString(), kind: 'change', area: 'mcp', action: 'refused', what: 'delete_pod', detail: 'claude-code called delete_pod on the pod manager: blocked in Connect > MCP', source: 'mcp', tool: 'delete_pod', client: 'claude-code' })
    await page.goto('/')
    await page.getByTestId('open-history').click()
    const d = page.getByTestId('history-modal')
    await d.getByRole('tab', { name: t('history.tabJobs') }).click()
    const refused = d.getByTestId('history-change-row').filter({ has: page.getByTestId('history-change-area').getByText(t('history.area_mcp'), { exact: true }) })
    await expect(refused).toHaveCount(1)
    await expect(refused).toContainText('delete_pod')
    await expect(refused.getByTestId('history-change-action')).toHaveText('refused')
  })
})
