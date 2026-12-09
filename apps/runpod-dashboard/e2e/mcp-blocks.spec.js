import { test, expect, modal, POD_MANAGER_DEFS, BRIDGE_DEFS } from './fixtures'
import { t } from './i18n'

// Connect > MCP > MCP Tools: enabling and disabling tools, one by one, by group or all of an endpoint (docs/ADR-096), against the fake API.
// Pod manager groups in the fixture: pool (list_agents, get_pool_status, create_agent), pods (list_pods, delete_pod), other (cost_now).
// Bridge: queue (get_queue, clear_queue), nodes (node_info).
const openMcp = async (page) => {
  await page.getByTestId('open-connect').click()
  const dialog = modal(page, t('connect.title'))
  await dialog.getByRole('tab', { name: t('connect.mcp') }).click()
  await expect(dialog.getByTestId('connect-mcp')).toBeVisible()
  return dialog
}
const card = (dialog, id) => dialog.locator(`[data-testid="mcp-endpoint"][data-id="${id}"]`)
const openTools = async (page, id = 'pod-manager') => {
  const dialog = await openMcp(page)
  await card(dialog, id).getByTestId('mcp-tools').click()
  const tools = page.getByTestId('mcp-tools-modal')
  await expect(tools).toBeVisible()
  await expect(tools.getByTestId('mcp-tools-summary')).toBeVisible()
  return { dialog, tools }
}
const group = (m, g) => m.locator(`[data-testid="mcp-tools-group"][data-group="${g}"]`)
const gswitch = (m, g) => group(m, g).getByTestId('mcp-tools-group-switch')
const tool = (m, name) => m.locator(`[data-testid="mcp-tools-tool"][data-name="${name}"]`)
const tswitch = (m, name) => tool(m, name).getByTestId('mcp-tools-switch')
const openGroup = async (m, g) => { if (!(await group(m, g).getByTestId('mcp-tools-tool').count())) await group(m, g).getByTestId('mcp-tools-group-toggle').click() }
const closeTools = (m) => m.getByText(t('mcp.toolsClose'), { exact: true }).click()   // the footer button (the header's X has only an aria-label)
const count = (enabled, n) => t('mcp.toolsCount', { enabled, n })
const PM = POD_MANAGER_DEFS.map((d) => d.name), BR = BRIDGE_DEFS.map((d) => d.name)

test.describe('Connect > MCP > MCP Tools', () => {
  test('the button is called MCP Tools, carries "n of m tools enabled", and the pane has no inline tool list any more', async ({ page, api }) => {
    await page.goto('/')
    const dialog = await openMcp(page)
    const pm = card(dialog, 'pod-manager'), br = card(dialog, 'comfy-bridge')
    await expect(pm.getByTestId('mcp-tools')).toContainText('MCP Tools')
    expect(t('mcp.toolsOpen')).toBe('MCP Tools')
    await expect(pm.getByTestId('mcp-tools')).toHaveAttribute('title', t('mcp.toolsOpenHint'))
    await expect(pm.getByTestId('mcp-tools-count')).toHaveText(count(6, 6))
    await expect(br.getByTestId('mcp-tools-count')).toHaveText(count(3, 3))
    await expect(dialog.getByTestId('mcp-block')).toHaveCount(0)
    await expect(dialog.getByTestId('mcp-block-switch')).toHaveCount(0)
    await expect(dialog.getByTestId('mcp-docs')).toHaveCount(0)
    api.state.mcp.blocked['pod-manager'] = ['delete_pod', 'cost_now']
    await page.reload()
    const again = await openMcp(page)
    await expect(card(again, 'pod-manager').getByTestId('mcp-tools-count')).toHaveText(count(4, 6))
    await expect(card(again, 'comfy-bridge').getByTestId('mcp-tools-count')).toHaveText(count(3, 3))
  })

  test('the modal says what disabled means and lists every tool of the endpoint with an Enabled switch each', async ({ page }) => {
    await page.goto('/')
    const { tools } = await openTools(page)
    await expect(tools.getByTestId('mcp-tools-title')).toHaveText(t('mcp.toolsModalTitle', { name: 'Pod manager' }))
    await expect(tools.getByTestId('mcp-tools-help')).toContainText('not listed to agents')
    await expect(tools.getByTestId('mcp-tools-help')).toContainText('refused and written to the History')
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(6, 6))
    for (const g of ['pool', 'pods', 'other']) await openGroup(tools, g)
    await expect(tools.getByTestId('mcp-tools-tool')).toHaveCount(6)
    for (const n of PM) { await expect(tswitch(tools, n)).toBeChecked(); await expect(tool(tools, n)).toHaveAttribute('data-enabled', 'true') }
    expect([t('mcp.enableAll'), t('mcp.disableAll')]).toEqual(['Enable All', 'Disable All'])
  })

  test('a tool switch disables and enables one tool: dimmed, a Blocked badge, the counts follow, one write each', async ({ page, api }) => {
    await page.goto('/')
    const { dialog, tools } = await openTools(page)
    await openGroup(tools, 'pods')
    await expect(tool(tools, 'delete_pod').getByTestId('mcp-tools-blocked')).toHaveCount(0)
    await tswitch(tools, 'delete_pod').uncheck({ force: true })
    await expect(tool(tools, 'delete_pod')).toHaveAttribute('data-enabled', 'false')
    await expect(tool(tools, 'delete_pod')).toHaveClass(/opacity-50/)
    await expect(tool(tools, 'delete_pod').getByTestId('mcp-tools-blocked')).toHaveText(t('mcp.toolBlocked'))
    await expect(tswitch(tools, 'delete_pod')).not.toBeChecked()
    await expect(tool(tools, 'list_pods')).toHaveAttribute('data-enabled', 'true')
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(5, 6))
    await expect(group(tools, 'pods').getByTestId('mcp-tools-group-count')).toHaveText('1/2')
    expect(api.state.mcp.blockCalls).toEqual([{ id: 'pod-manager', tools: ['delete_pod'], blocked: true }])
    expect(api.state.mcp.blocked['pod-manager']).toEqual(['delete_pod'])
    expect(api.state.mcp.blocked['comfy-bridge']).toEqual([])
    await closeTools(tools)
    await expect(card(dialog, 'pod-manager').getByTestId('mcp-tools-count')).toHaveText(count(5, 6))   // the pane's badge follows

    await card(dialog, 'pod-manager').getByTestId('mcp-tools').click()
    await openGroup(tools, 'pods')
    await expect(tswitch(tools, 'delete_pod')).not.toBeChecked()                                          // reopened: what is saved
    await tswitch(tools, 'delete_pod').check({ force: true })
    await expect(tool(tools, 'delete_pod')).toHaveAttribute('data-enabled', 'true')
    await expect(tool(tools, 'delete_pod').getByTestId('mcp-tools-blocked')).toHaveCount(0)
    expect(api.state.mcp.blockCalls.at(-1)).toEqual({ id: 'pod-manager', tools: ['delete_pod'], blocked: false })
    expect(api.state.mcp.blocked['pod-manager']).toEqual([])
  })

  test('a disabled tool keeps its docs', async ({ page, api }) => {
    api.state.mcp.blocked['pod-manager'] = ['create_agent']
    await page.goto('/')
    const { tools } = await openTools(page)
    await openGroup(tools, 'pool')
    await expect(tool(tools, 'create_agent')).toHaveAttribute('data-enabled', 'false')
    await expect(tool(tools, 'create_agent').locator('[data-testid="mcp-tools-param"][data-name="agent_name"]')).toBeVisible()
    await expect(tool(tools, 'create_agent').getByTestId('mcp-tools-confirm')).toHaveCount(0)
  })

  test('a group switch turns every tool of the group off in one write, and back on; the other groups stay as they are', async ({ page, api }) => {
    await page.goto('/')
    const { tools } = await openTools(page)
    await expect(group(tools, 'pool')).toHaveAttribute('data-state', 'on')
    await expect(gswitch(tools, 'pool')).toBeChecked()
    await gswitch(tools, 'pool').click()
    await expect(group(tools, 'pool')).toHaveAttribute('data-state', 'off')
    await expect(gswitch(tools, 'pool')).not.toBeChecked()
    await expect(group(tools, 'pool').getByTestId('mcp-tools-group-count')).toHaveText('0/3')
    await expect(group(tools, 'pods')).toHaveAttribute('data-state', 'on')
    await expect(group(tools, 'other')).toHaveAttribute('data-state', 'on')
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(3, 6))
    expect(api.state.mcp.blockCalls).toEqual([{ id: 'pod-manager', tools: ['list_agents', 'get_pool_status', 'create_agent'], blocked: true }])   // one call
    await openGroup(tools, 'pool')
    for (const n of ['list_agents', 'get_pool_status', 'create_agent']) await expect(tool(tools, n)).toHaveAttribute('data-enabled', 'false')
    await gswitch(tools, 'pool').click()
    await expect(group(tools, 'pool')).toHaveAttribute('data-state', 'on')
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(6, 6))
    expect(api.state.mcp.blockCalls).toHaveLength(2)
    expect(api.state.mcp.blockCalls[1]).toEqual({ id: 'pod-manager', tools: ['list_agents', 'get_pool_status', 'create_agent'], blocked: false })
    expect(api.state.mcp.blocked['pod-manager']).toEqual([])
  })

  test('a group with some tools off is mixed; its switch then enables all, and the next click disables all', async ({ page, api }) => {
    await page.goto('/')
    const { tools } = await openTools(page)
    await openGroup(tools, 'pods')
    await tswitch(tools, 'delete_pod').uncheck({ force: true })
    await expect(group(tools, 'pods')).toHaveAttribute('data-state', 'mixed')
    await expect(gswitch(tools, 'pods')).toHaveJSProperty('indeterminate', true)
    await expect(gswitch(tools, 'pods')).not.toBeChecked()
    await expect(group(tools, 'pods').getByTestId('mcp-tools-group-count')).toHaveText('1/2')
    await expect(group(tools, 'pool')).toHaveAttribute('data-state', 'on')
    await gswitch(tools, 'pods').click()                                                                   // mixed -> all on
    await expect(group(tools, 'pods')).toHaveAttribute('data-state', 'on')
    await expect(gswitch(tools, 'pods')).toHaveJSProperty('indeterminate', false)
    await expect(gswitch(tools, 'pods')).toBeChecked()
    expect(api.state.mcp.blockCalls.at(-1)).toEqual({ id: 'pod-manager', tools: ['list_pods', 'delete_pod'], blocked: false })
    expect(api.state.mcp.blocked['pod-manager']).toEqual([])
    await gswitch(tools, 'pods').click()                                                                   // all on -> all off
    await expect(group(tools, 'pods')).toHaveAttribute('data-state', 'off')
    expect(api.state.mcp.blockCalls.at(-1)).toEqual({ id: 'pod-manager', tools: ['list_pods', 'delete_pod'], blocked: true })
    await tswitch(tools, 'list_pods').check({ force: true })                                               // one back on: mixed again
    await expect(group(tools, 'pods')).toHaveAttribute('data-state', 'mixed')
  })

  test('Enable All and Disable All change every tool of this endpoint and none of the other', async ({ page, api }) => {
    await page.goto('/')
    const { dialog, tools } = await openTools(page)
    await expect(tools.getByTestId('mcp-tools-enable-all')).toBeDisabled()                                  // nothing is off
    await tools.getByTestId('mcp-tools-disable-all').click()
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(0, 6))
    await expect(tools.getByTestId('mcp-tools-disable-all')).toBeDisabled()
    for (const g of ['pool', 'pods', 'other']) await expect(group(tools, g)).toHaveAttribute('data-state', 'off')
    expect(api.state.mcp.blockCalls).toEqual([{ id: 'pod-manager', tools: PM, blocked: true }])
    expect([...api.state.mcp.blocked['pod-manager']].sort()).toEqual([...PM].sort())
    expect(api.state.mcp.blocked['comfy-bridge']).toEqual([])
    await tools.getByTestId('mcp-tools-enable-all').click()
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(6, 6))
    expect(api.state.mcp.blockCalls.at(-1)).toEqual({ id: 'pod-manager', tools: PM, blocked: false })
    expect(api.state.mcp.blocked['pod-manager']).toEqual([])
    expect(api.state.mcp.blockCalls).toHaveLength(2)
    await closeTools(tools)
    await expect(card(dialog, 'comfy-bridge').getByTestId('mcp-tools-count')).toHaveText(count(3, 3))
  })

  test('the endpoints are independent: the bridge has its own tools, groups, counts and writes', async ({ page, api }) => {
    await page.goto('/')
    const { dialog, tools } = await openTools(page, 'comfy-bridge')
    await expect(tools.getByTestId('mcp-tools-title')).toHaveText(t('mcp.toolsModalTitle', { name: 'ComfyUI bridge' }))
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(3, 3))
    await expect(tools.getByTestId('mcp-tools-group')).toHaveCount(2)
    await gswitch(tools, 'queue').click()
    await expect(group(tools, 'queue')).toHaveAttribute('data-state', 'off')
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(1, 3))
    expect(api.state.mcp.blockCalls).toEqual([{ id: 'comfy-bridge', tools: ['get_queue', 'clear_queue'], blocked: true }])
    expect(api.state.mcp.blocked['pod-manager']).toEqual([])
    await closeTools(tools)
    await expect(card(dialog, 'comfy-bridge').getByTestId('mcp-tools-count')).toHaveText(count(1, 3))
    await expect(card(dialog, 'pod-manager').getByTestId('mcp-tools-count')).toHaveText(count(6, 6))
    await card(dialog, 'pod-manager').getByTestId('mcp-tools').click()
    await expect(page.getByTestId('mcp-tools-modal').getByTestId('mcp-tools-summary')).toHaveText(count(6, 6))
    await page.getByTestId('mcp-tools-modal').getByTestId('mcp-tools-disable-all').click()
    await expect(page.getByTestId('mcp-tools-modal').getByTestId('mcp-tools-summary')).toHaveText(count(0, 6))
    expect(api.state.mcp.blocked['comfy-bridge']).toEqual(['get_queue', 'clear_queue'])                      // untouched by the other endpoint's Disable All
  })

  test('the search narrows the groups and tools; a group switch still changes only its own group, whole, and Enable All the whole endpoint', async ({ page, api }) => {
    await page.goto('/')
    const { tools } = await openTools(page)
    await tools.getByTestId('mcp-tools-search').fill('delete')
    await expect(tools.getByTestId('mcp-tools-group')).toHaveCount(1)                                      // the search filters the groups too
    await expect(tools.getByTestId('mcp-tools-tool')).toHaveText([/delete_pod/])
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(6, 6))                           // totals do not follow the search
    await gswitch(tools, 'pods').click()
    await expect(group(tools, 'pods')).toHaveAttribute('data-state', 'off')
    expect(api.state.mcp.blockCalls).toEqual([{ id: 'pod-manager', tools: ['list_pods', 'delete_pod'], blocked: true }])   // list_pods was hidden by the search and is in the group
    await tools.getByTestId('mcp-tools-search').fill('')
    await expect(group(tools, 'pool')).toHaveAttribute('data-state', 'on')
    await expect(group(tools, 'other')).toHaveAttribute('data-state', 'on')
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(4, 6))
    await tools.getByTestId('mcp-tools-search').fill('zzz nothing')
    await expect(tools.getByTestId('mcp-tools-empty')).toHaveText(t('mcp.toolsNoMatch'))
    await tools.getByTestId('mcp-tools-enable-all').click()                                                // all of the endpoint, filtered or not
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(6, 6))
    expect(api.state.mcp.blockCalls.at(-1)).toEqual({ id: 'pod-manager', tools: PM, blocked: false })
    await tools.getByTestId('mcp-tools-search').fill('per hour')                                            // a description match
    await expect(tools.getByTestId('mcp-tools-tool')).toHaveText([/cost_now/])
  })

  test('what is blocked is shown when the tab and the modal are opened', async ({ page, api }) => {
    api.state.mcp.blocked['comfy-bridge'] = ['clear_queue']
    await page.goto('/')
    const { dialog, tools } = await openTools(page, 'comfy-bridge')
    await expect(card(dialog, 'comfy-bridge').getByTestId('mcp-tools-count')).toHaveText(count(2, 3))
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(2, 3))
    await expect(group(tools, 'queue')).toHaveAttribute('data-state', 'mixed')
    await openGroup(tools, 'queue')
    await expect(tswitch(tools, 'clear_queue')).not.toBeChecked()
    await expect(tswitch(tools, 'get_queue')).toBeChecked()
    await expect(dialog.getByTestId('mcp-blocks-damaged')).toHaveCount(0)
    await expect(tools.getByTestId('mcp-tools-damaged')).toHaveCount(0)
  })

  test('a damaged file says so in the pane and the modal and shows everything off; enabling one tool repairs it with only that one on', async ({ page, api }) => {
    api.state.mcp.damaged = 'it is not valid JSON'
    await page.goto('/')
    const { dialog, tools } = await openTools(page)
    await expect(dialog.getByTestId('mcp-blocks-damaged')).toContainText('every MCP tool is blocked')
    await expect(dialog.getByTestId('mcp-blocks-damaged')).toContainText('it is not valid JSON')
    await expect(tools.getByTestId('mcp-tools-damaged')).toContainText('it is not valid JSON')
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(0, 6))
    for (const g of ['pool', 'pods', 'other']) await expect(group(tools, g)).toHaveAttribute('data-state', 'off')
    await expect(tools.getByTestId('mcp-tools-disable-all')).toBeEnabled()                                  // writes a good file
    await expect(tools.getByTestId('mcp-tools-enable-all')).toBeEnabled()
    await openGroup(tools, 'pods')
    await tswitch(tools, 'list_pods').check({ force: true })
    await expect(tools.getByTestId('mcp-tools-damaged')).toHaveCount(0)
    await expect(dialog.getByTestId('mcp-blocks-damaged')).toHaveCount(0)
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(1, 6))
    await expect(group(tools, 'pods')).toHaveAttribute('data-state', 'mixed')
    expect(api.state.mcp.blocked['pod-manager'].sort()).toEqual(PM.filter((n) => n !== 'list_pods').sort())
    expect(api.state.mcp.blocked['comfy-bridge'].sort()).toEqual([...BR].sort())                            // the other server stays all blocked
  })

  test('a damaged file can be repaired by Enable All', async ({ page, api }) => {
    api.state.mcp.damaged = 'it is not valid JSON'
    await page.goto('/')
    const { tools } = await openTools(page)
    await tools.getByTestId('mcp-tools-enable-all').click()
    await expect(tools.getByTestId('mcp-tools-damaged')).toHaveCount(0)
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(6, 6))
    expect(api.state.mcp.blocked['pod-manager']).toEqual([])
    expect(api.state.mcp.blocked['comfy-bridge'].sort()).toEqual([...BR].sort())
  })

  test('a write that fails says why and every switch stays as it was saved: tool, group and all', async ({ page, api }) => {
    api.state.failures['PUT /mcp/blocks'] = 'cannot write mcp-blocks.json: permission denied'
    await page.goto('/')
    const { dialog, tools } = await openTools(page)
    await openGroup(tools, 'pods')
    await tswitch(tools, 'delete_pod').uncheck({ force: true })
    await expect(tools.getByTestId('mcp-tools-write-error')).toContainText('permission denied')
    await expect(page.getByTestId('toast').last()).toContainText('permission denied')
    await expect(tswitch(tools, 'delete_pod')).toBeChecked()
    await expect(tool(tools, 'delete_pod')).toHaveAttribute('data-enabled', 'true')
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(6, 6))
    await gswitch(tools, 'pods').click()
    await expect(gswitch(tools, 'pods')).toBeChecked()
    await expect(group(tools, 'pods')).toHaveAttribute('data-state', 'on')
    await expect(gswitch(tools, 'pods')).toHaveJSProperty('indeterminate', false)
    await tools.getByTestId('mcp-tools-disable-all').click()
    await expect(tools.getByTestId('mcp-tools-summary')).toHaveText(count(6, 6))
    expect(api.state.mcp.blocked['pod-manager']).toEqual([])
    await expect(dialog.getByTestId('mcp-blocks-error')).toContainText('permission denied')                  // and the pane's banner
    delete api.state.failures['PUT /mcp/blocks']                                                           // the next write works and clears the message
    await tswitch(tools, 'delete_pod').uncheck({ force: true })
    await expect(tool(tools, 'delete_pod')).toHaveAttribute('data-enabled', 'false')
    await expect(tools.getByTestId('mcp-tools-write-error')).toHaveCount(0)
  })

  test('the switches wait while a write is in flight, so two changes cannot overwrite each other', async ({ page, api }) => {
    await page.goto('/')
    const { tools } = await openTools(page)
    await page.route('**/mcp/blocks', async (route) => { if (route.request().method() === 'PUT') await new Promise((r) => setTimeout(r, 600)); await route.fallback() })
    await openGroup(tools, 'pods')
    await tswitch(tools, 'delete_pod').uncheck({ force: true })
    await expect(tools.getByTestId('mcp-tools-saving')).toBeVisible()
    await expect(gswitch(tools, 'pool')).toBeDisabled()
    await expect(tools.getByTestId('mcp-tools-disable-all')).toBeDisabled()
    await expect(tools.getByTestId('mcp-tools-saving')).toHaveCount(0)
    await expect(gswitch(tools, 'pool')).toBeEnabled()
    expect(api.state.mcp.blockCalls).toHaveLength(1)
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
