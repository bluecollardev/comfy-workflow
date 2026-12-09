import { test, expect, modal, BRIDGE_DEFS } from './fixtures'
import { t } from './i18n'

// The Connect › MCP tab against the fake API: the two endpoints, the client snippets with the bridge's
// target in them, Copy, and Check (green badges or the red error).
const DIR = '/Users/lucas/Workspaces/comfy_workflow/apps/runpod-dashboard/mcp/dist'
const EXE = '/Applications/RunPod Manager.app/Contents/MacOS/RunPod Manager'   // the app's own executable, run as Node: no Node install
const RUN = `ELECTRON_RUN_AS_NODE=1 '${EXE}'`
const POD_URL = 'https://pod-aaaaaaaa-8188.proxy.runpod.net'

const openMcp = async (page) => {
  await page.getByTestId('open-connect').click()
  const dialog = modal(page, t('connect.title'))
  await dialog.getByRole('tab', { name: t('connect.mcp') }).click()
  await expect(dialog.getByTestId('connect-mcp')).toBeVisible()
  return dialog
}
const endpoint = (dialog, id) => dialog.locator(`[data-testid="mcp-endpoint"][data-id="${id}"]`)
const snippet = async (card, client) => { await card.getByTestId('mcp-client-select').selectOption(client); return card.locator(`[data-testid="mcp-client"][data-client="${client}"]`).getByTestId('mcp-snippet') }

test.describe('Connect: tabs and the shell guard', () => {
  test('MCP is the first tab and the one shown; Repositories holds the Git accounts on top and the repositories below', async ({ page }) => {
    await page.goto('/')
    await page.getByTestId('open-connect').click()
    const dialog = modal(page, t('connect.title'))
    expect(await dialog.getByRole('tab').allTextContents()).toEqual([t('connect.mcp'), t('connect.slack'), t('connect.repositories')])
    await expect(dialog.getByTestId('connect-mcp')).toBeVisible()                        // the default tab
    await dialog.getByRole('tab', { name: t('connect.repositories') }).click()
    await expect(dialog.getByTestId('connect-accounts')).toBeVisible()
    await expect(dialog.getByTestId('connect-repositories')).toBeVisible()
    const [a, r] = [await dialog.getByTestId('connect-accounts').boundingBox(), await dialog.getByTestId('connect-repositories').boundingBox()]
    expect(a.y).toBeLessThan(r.y)                                                         // accounts above repositories
  })
  test('the shell guard switch installs it and shows where, switches it off again, and says why when it fails', async ({ page, api }) => {
    await page.goto('/')
    const dialog = await openMcp(page)
    const status = dialog.getByTestId('mcp-shell-guard-status')
    await expect(dialog.getByTestId('mcp-shell-guard-block')).toContainText(t('mcp.guardTitle'))
    await expect(dialog.getByTestId('mcp-shell-guard-help')).toContainText('runpodctl')
    await expect(dialog.getByTestId('mcp-shell-guard')).not.toBeChecked()
    await expect(status).toContainText(t('mcp.guardNotInstalled'))
    await dialog.getByTestId('mcp-shell-guard').check({ force: true })
    await expect(status).toContainText(t('mcp.guardInstalled'))
    await expect(dialog.getByTestId('mcp-shell-guard-files')).toContainText('/Users/me/.claude/settings.json')
    await expect(dialog.getByTestId('mcp-shell-guard-files')).toContainText('agent-shell-guard.sh')
    expect(api.state.agentguardCalls).toEqual([true])
    await dialog.getByTestId('mcp-shell-guard').uncheck({ force: true })
    await expect(status).toContainText(t('mcp.guardNotInstalled'))
    expect(api.state.agentguardCalls).toEqual([true, false])
    api.state.failures['POST /agentguard'] = 'cannot write /Users/me/.claude/settings.json: permission denied'
    await dialog.getByTestId('mcp-shell-guard').check({ force: true })
    await expect(dialog.getByTestId('mcp-shell-guard-error')).toContainText('permission denied')
    await expect(dialog.getByTestId('mcp-shell-guard')).not.toBeChecked()                // it did not take
  })
})

test.describe('Connect › MCP', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

  test('lists both endpoints with their purpose, command and the client snippets (the app\'s executable as Node)', async ({ page }) => {
    await page.goto('/')
    const dialog = await openMcp(page)
    await expect(dialog.getByTestId('mcp-endpoint')).toHaveCount(2)
    const pm = endpoint(dialog, 'pod-manager')
    await expect(pm.getByTestId('mcp-title')).toContainText('Pod manager')
    await expect(pm.getByTestId('mcp-purpose')).toContainText('orchestrates RunPod')
    await expect(pm.getByTestId('mcp-command')).toHaveText(`${RUN} ${DIR}/server.cjs`)
    await expect(pm.getByTestId('mcp-not-built')).toHaveCount(0)
    for (const c of ['claude_code', 'claude_desktop', 'codex']) await expect(await snippet(pm, c)).toContainText(`${DIR}/server.cjs`)
    await expect(await snippet(pm, 'claude_code')).toHaveText(`claude mcp add pod-manager -e ELECTRON_RUN_AS_NODE=1 -- '${EXE}' ${DIR}/server.cjs`)
    await expect(await snippet(pm, 'claude_desktop')).toContainText('"mcpServers"')
    expect(JSON.parse(await (await snippet(pm, 'claude_desktop')).innerText()).mcpServers['pod-manager']).toEqual({ command: EXE, args: [`${DIR}/server.cjs`], env: { ELECTRON_RUN_AS_NODE: '1' } })
    await expect(await snippet(pm, 'codex')).toContainText('[mcp_servers.pod-manager.env]\nELECTRON_RUN_AS_NODE = "1"')
    for (const c of ['claude_code', 'claude_desktop', 'codex']) expect(await (await snippet(pm, c)).innerText()).not.toMatch(/\bnode\b/i)   // nothing to install
    await pm.getByTestId('mcp-client-select').selectOption('chatgpt')   // the in-app endpoint is off: the snippet says to switch it on
    await expect(pm.locator('[data-testid="mcp-client"][data-client="chatgpt"]')).toContainText(t('mcp.chatgptNote'))
    await expect(pm.locator('[data-testid="mcp-client"][data-client="chatgpt"]').getByTestId('mcp-snippet-off')).toHaveText(t('mcp.chatgptOff'))
    await expect(pm.getByTestId('mcp-client-select').locator('option')).toHaveText([t('mcp.claudeCode'), t('mcp.claudeDesktop'), t('mcp.codex'), t('mcp.chatgpt'), t('mcp.remote')])   // one client at a time, from a menu
    const br = endpoint(dialog, 'comfy-bridge')
    await expect(br.getByTestId('mcp-title')).toContainText('ComfyUI bridge')
    await expect(br.getByTestId('mcp-not-built')).toHaveText(t('mcp.notBuilt', { command: 'npm run mcp:bundle' }))
    await expect(pm.getByTestId('mcp-target')).toHaveCount(0)   // only the bridge has a target
  })

  test('the bridge\'s target (a running pod, the Mac, or a typed URL) flows into its command and every snippet', async ({ page, api }) => {
    await page.goto('/')
    const dialog = await openMcp(page)
    const br = endpoint(dialog, 'comfy-bridge')
    const select = br.getByTestId('mcp-target-select')
    await expect(select).toHaveValue(POD_URL)   // the first running pod with ComfyUI is the default
    await expect(select.locator('option')).toHaveText([t('mcp.targetAuto'), `ComfyUI-Dev · ${POD_URL}`, 'This Mac · http://127.0.0.1:8188', t('mcp.targetCustom')])
    await expect(br.getByTestId('mcp-command')).toHaveText(`${RUN} ${DIR}/comfy-bridge.cjs --comfy ${POD_URL}`)
    for (const c of ['claude_code', 'claude_desktop', 'codex']) await expect(await snippet(br, c)).toContainText(POD_URL)
    await expect(await snippet(br, 'claude_code')).toHaveText(`claude mcp add comfy-bridge -e ELECTRON_RUN_AS_NODE=1 -- '${EXE}' ${DIR}/comfy-bridge.cjs --comfy ${POD_URL}`)
    await expect(await snippet(br, 'codex')).toContainText(`args = ["${DIR}/comfy-bridge.cjs", "--comfy", "${POD_URL}"]`)

    await select.selectOption('http://127.0.0.1:8188')
    await expect(br.getByTestId('mcp-command')).toHaveText(`${RUN} ${DIR}/comfy-bridge.cjs --comfy http://127.0.0.1:8188`)
    await expect(await snippet(br, 'claude_desktop')).toContainText('"http://127.0.0.1:8188"')
    expect(api.calls.some((c) => c.path === '/mcp/endpoints' && c.query.comfy === 'http://127.0.0.1:8188')).toBe(true)

    await select.selectOption('__custom__')
    await br.getByTestId('mcp-target-url').fill('http://10.0.0.5:8188')
    await br.getByTestId('mcp-target-apply').click()
    await expect(br.getByTestId('mcp-command')).toHaveText(`${RUN} ${DIR}/comfy-bridge.cjs --comfy http://10.0.0.5:8188`)

    await select.selectOption('')   // let the bridge pick
    await expect(br.getByTestId('mcp-command')).toHaveText(`${RUN} ${DIR}/comfy-bridge.cjs`)
    await expect(await snippet(br, 'claude_code')).toHaveText(`claude mcp add comfy-bridge -e ELECTRON_RUN_AS_NODE=1 -- '${EXE}' ${DIR}/comfy-bridge.cjs`)
  })

  test('Copy puts the snippet or the command on the clipboard and says so', async ({ page }) => {
    await page.goto('/')
    const dialog = await openMcp(page)
    const pm = endpoint(dialog, 'pod-manager')
    await pm.getByTestId('mcp-client-select').selectOption('codex')
    await pm.locator('[data-testid="mcp-client"][data-client="codex"]').getByTestId('mcp-copy').click()
    await expect(page.getByTestId('toast').last()).toContainText(t('mcp.copied', { what: t('mcp.whatSnippet', { name: 'Pod manager', client: t('mcp.codex') }) }))
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`[mcp_servers.pod-manager]\ncommand = ${JSON.stringify(EXE)}\nargs = ["${DIR}/server.cjs"]\n\n[mcp_servers.pod-manager.env]\nELECTRON_RUN_AS_NODE = "1"`)
    await pm.getByTestId('mcp-copy-command').click()
    await expect(page.getByTestId('toast').last()).toContainText(t('mcp.copied', { what: t('mcp.whatCommand', { name: 'Pod manager' }) }))
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${RUN} ${DIR}/server.cjs`)
  })

  test('the header badge: probing -> connected for the pod manager, not connected for a failed probe', async ({ page, api }) => {
    api.state.mcp.delay = 600
    await page.goto('/')
    const dialog = await openMcp(page)
    const pm = endpoint(dialog, 'pod-manager')
    const br = endpoint(dialog, 'comfy-bridge')
    await expect(pm.getByTestId('mcp-probing')).toBeVisible()   // the tab probes both endpoints when it is first shown
    await expect(pm.getByTestId('mcp-connected')).toHaveText(t('mcp.connected'))
    await expect(pm.getByTestId('mcp-connected')).toHaveClass(/bg-success/)
    await expect(br.getByTestId('mcp-disconnected')).toHaveText(t('mcp.disconnected'))
    await expect(br.getByTestId('mcp-disconnected')).toHaveClass(/bg-danger/)
    await expect(br.getByTestId('mcp-disconnected')).toHaveAttribute('title', /No ComfyUI answers at/)
    expect(api.calls.filter((c) => c.path === '/mcp/probe').map((c) => c.body.id).sort()).toEqual(['comfy-bridge', 'pod-manager'])
  })

  test('Connected shows whenever the server answers; the target has its own badge: Pod, Local, Custom URL, or No target', async ({ page, api }) => {
    const ok = { ok: true, tools: BRIDGE_DEFS.map((d) => d.name), definitions: BRIDGE_DEFS, error: null, ms: 80 }
    api.state.mcp.probe['comfy-bridge'] = ok
    await page.goto('/')
    const dialog = await openMcp(page)
    const br = endpoint(dialog, 'comfy-bridge')
    await expect(br.getByTestId('mcp-connected')).toBeVisible()                              // answering: connected, whatever it points at
    await expect(br.getByTestId('mcp-target-pod')).toHaveText(t('mcp.targetPod', { name: 'ComfyUI-Dev' }))   // the first target is a pod
    await expect(br.getByTestId('mcp-target-pod')).toHaveAttribute('data-pod', 'pod-aaaaaaaa')
    await br.getByTestId('mcp-target-select').selectOption('http://127.0.0.1:8188')          // this Mac's own
    await expect(br.getByTestId('mcp-target-local')).toHaveText(t('mcp.targetLocal'))
    await expect(br.getByTestId('mcp-connected')).toBeVisible()
    const before = api.calls.filter((c) => c.path === '/mcp/probe').length
    await expect.poll(() => api.calls.filter((c) => c.path === '/mcp/probe').length).toBeGreaterThan(before - 1)
    expect(api.calls.filter((c) => c.path === '/mcp/probe').at(-1).body).toEqual({ id: 'comfy-bridge', comfy: 'http://127.0.0.1:8188' })
    await br.getByTestId('mcp-target-select').selectOption({ label: t('mcp.targetCustom') })
    await br.getByTestId('mcp-target-url').fill('http://10.0.0.5:8188')
    await br.getByTestId('mcp-target-apply').click()
    await expect(br.getByTestId('mcp-target-url-badge')).toHaveText(t('mcp.targetCustomBadge'))
  })

  test('No target when there is nothing locally or remote, and the server still shows Connected', async ({ page, api }) => {
    api.state.mcp.targets = []
    api.state.mcp.probe['comfy-bridge'] = { ok: true, tools: BRIDGE_DEFS.map((d) => d.name), definitions: BRIDGE_DEFS, error: null, ms: 80 }
    await page.goto('/')
    const dialog = await openMcp(page)
    const br = endpoint(dialog, 'comfy-bridge')
    await expect(br.getByTestId('mcp-no-target')).toHaveText(t('mcp.noTarget'))
    await expect(br.getByTestId('mcp-no-target')).toHaveClass(/bg-warning/)
    await expect(br.getByTestId('mcp-no-target')).toHaveAttribute('title', t('mcp.noTargetHint'))
    await expect(br.getByTestId('mcp-connected')).toBeVisible()                              // connected all the same
    await expect(endpoint(dialog, 'pod-manager').getByTestId('mcp-no-target')).toHaveCount(0)   // only the bridge has a target
  })

  test('Check re-runs the probe: the facts line, no chips, a toast; a failure shows the error in red', async ({ page, api }) => {
    await page.goto('/')
    const dialog = await openMcp(page)
    const pm = endpoint(dialog, 'pod-manager')
    await expect(pm.getByTestId('mcp-connected')).toBeVisible()
    await pm.getByTestId('mcp-check').click()
    await expect(page.getByTestId('toast').last()).toContainText(t('toast.mcpChecked', { name: 'Pod manager' }))
    await expect(pm.getByTestId('mcp-result')).toHaveAttribute('data-ok', 'true')
    await expect(pm.getByTestId('mcp-result-facts')).toHaveText(t('mcp.tools', { n: 6, ms: 120 }))
    await expect(pm.getByTestId('mcp-tool')).toHaveCount(0)   // the chips are gone; the MCP Tools button has the tools
    expect(api.calls.filter((c) => c.method === 'POST' && c.path === '/mcp/probe').at(-1).body).toEqual({ id: 'pod-manager', comfy: POD_URL })

    const br = endpoint(dialog, 'comfy-bridge')
    await br.getByTestId('mcp-check').click()
    await expect(page.getByTestId('toast').last()).toContainText(t('toast.failedWith', { label: t('toast.mcpCheck', { name: 'ComfyUI bridge' }), error: 'The server exited (code 2) before answering' }))
    await expect(br.getByTestId('mcp-result')).toHaveAttribute('data-ok', 'false')
    await expect(br.getByTestId('mcp-result-error')).toContainText('No ComfyUI answers at')
    await expect(br.getByTestId('mcp-result-error')).toHaveClass(/bg-danger/)
    expect(api.calls.filter((c) => c.path === '/mcp/probe').at(-1).body).toEqual({ id: 'comfy-bridge', comfy: POD_URL })
  })
})

test.describe('Connect › MCP › Serve from the app', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

  test('the switch serves the endpoint: a Serving :port badge, the Remote and ChatGPT URL, the port is editable', async ({ page, api }) => {
    await page.goto('/')
    const dialog = await openMcp(page)
    const pm = endpoint(dialog, 'pod-manager')
    const sw = pm.getByTestId('mcp-serve-pod-manager')
    await expect(sw).toBeVisible()
    await expect(pm.getByTestId('mcp-serve').getByText(t('mcp.serve'))).toBeVisible()
    await expect(pm.getByTestId('mcp-serving')).toHaveCount(0)                       // off by default
    await expect(pm.getByTestId('mcp-port-pod-manager')).toHaveValue('8765')
    await pm.getByTestId('mcp-client-select').selectOption('remote')
    const remote = pm.locator('[data-testid="mcp-client"][data-client="remote"]')
    await expect(remote.getByTestId('mcp-snippet-off')).toHaveText(t('mcp.remoteOff'))
    await expect(remote.getByTestId('mcp-copy')).toBeDisabled()

    await sw.check()
    await expect(page.getByTestId('toast').last()).toContainText(t('toast.mcpServing', { name: 'Pod manager', url: 'http://127.0.0.1:8765/mcp' }))
    await expect(pm.getByTestId('mcp-serving')).toHaveText(t('mcp.serving', { port: 8765 }))
    expect(api.calls.filter((c) => c.method === 'PUT' && c.path === '/mcp/serve').at(-1).body).toEqual({ id: 'pod-manager', enabled: true, port: 8765 })
    await expect(remote.getByTestId('mcp-snippet')).toHaveText('http://127.0.0.1:8765/mcp')
    await pm.getByTestId('mcp-client-select').selectOption('chatgpt')
    await expect(pm.locator('[data-testid="mcp-client"][data-client="chatgpt"]').getByTestId('mcp-snippet')).toHaveText('http://127.0.0.1:8765/mcp')
    await expect(endpoint(dialog, 'comfy-bridge').getByTestId('mcp-serving')).toHaveCount(0)   // per endpoint

    await pm.getByTestId('mcp-port-pod-manager').fill('9100')
    await pm.getByTestId('mcp-port-pod-manager').press('Enter')
    await expect(pm.getByTestId('mcp-serving')).toHaveText(t('mcp.serving', { port: 9100 }))
    expect(api.calls.filter((c) => c.method === 'PUT' && c.path === '/mcp/serve').at(-1).body).toEqual({ id: 'pod-manager', enabled: true, port: 9100 })
    await pm.getByTestId('mcp-client-select').selectOption('remote')
    await expect(remote.getByTestId('mcp-snippet')).toHaveText('http://127.0.0.1:9100/mcp')
    await remote.getByTestId('mcp-copy').click()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('http://127.0.0.1:9100/mcp')

    await sw.uncheck()
    await expect(pm.getByTestId('mcp-serving')).toHaveCount(0)
    await expect(page.getByTestId('toast').last()).toContainText(t('toast.mcpServingOff', { name: 'Pod manager' }))
    await expect(remote.getByTestId('mcp-snippet-off')).toBeVisible()
    await expect(pm.getByTestId('mcp-port-pod-manager')).toHaveValue('9100')          // the port is kept
  })

  test('a port in use is refused with the app\'s message and the switch stays off', async ({ page, api }) => {
    api.state.mcp.failServe = 'Port 8766 is in use'
    await page.goto('/')
    const dialog = await openMcp(page)
    const br = endpoint(dialog, 'comfy-bridge')
    await br.getByTestId('mcp-serve-comfy-bridge').click()   // refused: the switch goes back off
    await expect(page.getByTestId('toast').last()).toContainText(t('toast.failedWith', { label: t('toast.mcpServe', { name: 'ComfyUI bridge' }), error: 'Port 8766 is in use' }))
    await expect(br.getByTestId('mcp-serving')).toHaveCount(0)
    await expect(br.getByTestId('mcp-serve-comfy-bridge')).not.toBeChecked()
    await expect(page.getByTestId('toast')).toHaveCount(1)   // one refusal, not a stack
  })
})

test.describe('Connect › MCP › MCP Tools', () => {
  const openDocs = async (page, id = 'pod-manager') => {
    const dialog = await openMcp(page)
    await endpoint(dialog, id).getByTestId('mcp-tools').click()
    const docs = page.getByTestId('mcp-tools-modal')
    await expect(docs).toBeVisible()
    return docs
  }
  const tool = (docs, name) => docs.locator(`[data-testid="mcp-tools-tool"][data-name="${name}"]`)
  const group = (docs, g) => docs.locator(`[data-testid="mcp-tools-group"][data-group="${g}"]`)
  const open = async (docs, g) => { const s = group(docs, g); if (!(await s.getByTestId('mcp-tools-tool').count())) await s.getByTestId('mcp-tools-group-toggle').click() }
  const param = (docs, tl, name) => tool(docs, tl).locator(`[data-testid="mcp-tools-param"][data-name="${name}"]`)

  test('opens with the title, the status badge and the tools grouped by name with counts', async ({ page }) => {
    await page.goto('/')
    const docs = await openDocs(page)
    await expect(docs.getByTestId('mcp-tools-title')).toHaveText(t('mcp.toolsModalTitle', { name: 'Pod manager' }))
    await expect(docs.getByTestId('mcp-connected')).toBeVisible()
    await expect(docs.getByTestId('mcp-tools-group')).toHaveCount(3)
    await expect(group(docs, 'pool').getByTestId('mcp-tools-group-count')).toHaveText('3/3')   // enabled/total
    await expect(group(docs, 'pods').getByTestId('mcp-tools-group-count')).toHaveText('2/2')
    await expect(group(docs, 'other').getByTestId('mcp-tools-group-count')).toHaveText('1/1')
    await expect(group(docs, 'pool').getByTestId('mcp-tools-group-toggle')).toContainText(t('mcp.group.pool'))
  })

  test('groups collapse and expand', async ({ page }) => {
    await page.goto('/')
    const docs = await openDocs(page)
    await expect(docs.getByTestId('mcp-tools-tool')).toHaveCount(0)   // several groups start collapsed
    await group(docs, 'pool').getByTestId('mcp-tools-group-toggle').click()
    await expect(group(docs, 'pool').getByTestId('mcp-tools-tool')).toHaveCount(3)
    await expect(docs.getByTestId('mcp-tools-tool')).toHaveCount(3)
    await group(docs, 'pool').getByTestId('mcp-tools-group-toggle').click()
    await expect(docs.getByTestId('mcp-tools-tool')).toHaveCount(0)
  })

  test('search filters by name and description, and opens the groups it finds', async ({ page }) => {
    await page.goto('/')
    const docs = await openDocs(page)
    await docs.getByTestId('mcp-tools-search').fill('delete')
    await expect(docs.getByTestId('mcp-tools-tool')).toHaveCount(1)
    await expect(tool(docs, 'delete_pod')).toBeVisible()
    await docs.getByTestId('mcp-tools-search').fill('per hour')   // a description match
    await expect(docs.getByTestId('mcp-tools-tool')).toHaveText([/cost_now/])
    await docs.getByTestId('mcp-tools-search').fill('zzz')
    await expect(docs.getByTestId('mcp-tools-empty')).toHaveText(t('mcp.toolsNoMatch'))
    await docs.getByTestId('mcp-tools-search').fill('')
    await expect(docs.getByTestId('mcp-tools-tool')).toHaveCount(0)
  })

  test('the params table: type, required, default, options, nested properties; no params says so', async ({ page }) => {
    await page.goto('/')
    const docs = await openDocs(page)
    await open(docs, 'pool')
    await expect(tool(docs, 'list_agents').getByTestId('mcp-tools-no-params')).toHaveText(t('mcp.toolsNoParams'))
    await expect(tool(docs, 'list_agents').getByTestId('mcp-tools-param')).toHaveCount(0)
    const gpu = param(docs, 'create_agent', 'gpu_type')
    await expect(gpu.locator('[data-col="type"]')).toHaveText('string')
    await expect(gpu.locator('[data-col="options"] .badge')).toHaveText(['auto', 'rtx4090', 'a40'])
    await expect(gpu.locator('[data-col="required"] i')).toHaveCount(0)
    const storage = param(docs, 'create_agent', 'storage_gb')
    await expect(storage.locator('[data-col="type"]')).toHaveText('integer')
    await expect(storage.locator('[data-col="default"]')).toHaveText('100')
    await expect(storage.locator('[data-col="options"]')).toHaveText('0–500')
    await expect(param(docs, 'create_agent', 'approved_by').locator('[data-col="required"] i')).toHaveCount(1)
    await expect(param(docs, 'create_agent', 'tags').locator('[data-col="type"]')).toHaveText('array of string')
    await expect(param(docs, 'create_agent', 'env').locator('[data-col="type"]')).toHaveText('object')
    await expect(param(docs, 'create_agent', 'env.key')).toHaveCount(0)   // the sub-table is collapsed
    await tool(docs, 'create_agent').getByTestId('mcp-tools-nested-toggle').click()
    await expect(param(docs, 'create_agent', 'env.key').locator('[data-col="type"]')).toHaveText('string')
  })

  test('destructive tools (confirm required) carry the needs confirm badge', async ({ page }) => {
    await page.goto('/')
    const docs = await openDocs(page)
    await open(docs, 'pods')
    await expect(tool(docs, 'delete_pod').getByTestId('mcp-tools-confirm')).toHaveText(t('mcp.needsConfirm'))
    await expect(tool(docs, 'list_pods').getByTestId('mcp-tools-confirm')).toHaveCount(0)
  })

  test('the bridge: [group] tags, the text without tag and ComfyUI line, one call row per call', async ({ page, api }) => {
    api.state.mcp.probe['comfy-bridge'] = { ok: true, tools: BRIDGE_DEFS.map((d) => d.name), definitions: BRIDGE_DEFS, error: null, ms: 80 }
    await page.goto('/')
    const docs = await openDocs(page, 'comfy-bridge')
    await expect(docs.getByTestId('mcp-tools-group')).toHaveCount(2)
    await open(docs, 'queue')
    await expect(group(docs, 'queue').getByTestId('mcp-tools-group-toggle')).toContainText(t('mcp.group.queue'))
    const clear = tool(docs, 'clear_queue')
    await expect(clear.getByTestId('mcp-tools-text')).toHaveText('Clear queue or interrupt.')
    await expect(clear.getByTestId('mcp-tools-call')).toHaveCount(2)
    await expect(clear.getByTestId('mcp-tools-method')).toHaveText(['POST', 'POST'])
    await expect(clear.getByTestId('mcp-tools-path')).toHaveText(['/queue', '/interrupt'])
    await expect(tool(docs, 'get_queue').getByTestId('mcp-tools-method')).toHaveClass(/bg-success/)
    await expect(clear.getByTestId('mcp-tools-confirm')).toBeVisible()
    await open(docs, 'nodes')
    await expect(tool(docs, 'node_info').getByTestId('mcp-tools-path')).toHaveText('/object_info/{class}')
  })

  test('a failed probe shows its error above the tools, which can still be switched', async ({ page }) => {
    await page.goto('/')
    const docs = await openDocs(page, 'comfy-bridge')
    await expect(docs.getByTestId('mcp-tools-error')).toContainText('No ComfyUI answers at')
    await expect(docs.getByTestId('mcp-disconnected')).toBeVisible()
    await expect(docs.getByTestId('mcp-tools-search')).toBeVisible()
    await expect(docs.getByTestId('mcp-tools-group')).toHaveCount(2)                       // the catalog does not need the server to start
    await open(docs, 'queue')
    await expect(docs.getByTestId('mcp-tools-switch').first()).toBeEnabled()
    await expect(group(docs, 'queue').getByTestId('mcp-tools-group-switch')).toBeEnabled()
  })

  test('the modal shows the tools at once and shares the tab\'s own probe instead of probing twice', async ({ page, api }) => {
    api.state.mcp.delay = 800
    await page.goto('/')
    const dialog = await openMcp(page)
    await endpoint(dialog, 'pod-manager').getByTestId('mcp-tools').click()
    const docs = page.getByTestId('mcp-tools-modal')
    await expect(docs.getByTestId('mcp-probing')).toBeVisible()                             // the badge says it is still checking; the tools do not wait for it
    await expect(docs.getByTestId('mcp-tools-group')).toHaveCount(3)
    await expect(docs.getByTestId('mcp-connected')).toBeVisible()
    expect(api.calls.filter((c) => c.path === '/mcp/probe' && c.body.id === 'pod-manager').length).toBe(1)
  })

  test('MCP Tools opened while the automatic probe is still running shares it instead of probing twice', async ({ page, api }) => {
    api.state.mcp.probe['comfy-bridge'] = { ok: true, tools: BRIDGE_DEFS.map((d) => d.name), definitions: BRIDGE_DEFS, error: null, ms: 80 }
    api.state.mcp.delay = 2500   // long enough that the probe is still in flight when Docs opens, even on a slow run (500 ms raced it)
    await page.goto('/')
    const dialog = await openMcp(page)
    const br = endpoint(dialog, 'comfy-bridge')
    await br.getByTestId('mcp-tools').click()                       // the tab's own probe is still in flight
    const docs = page.getByTestId('mcp-tools-modal')
    await expect(docs.getByTestId('mcp-probing')).toBeVisible()
    await expect(docs.getByTestId('mcp-tools-group')).toHaveCount(2)
    expect(api.calls.filter((c) => c.path === '/mcp/probe' && c.body.id === 'comfy-bridge').length).toBe(1)   // shared, not repeated
  })
})
