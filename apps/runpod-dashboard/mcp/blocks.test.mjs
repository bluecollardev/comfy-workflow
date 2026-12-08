// Blocked MCP tools (docs/ADR-096) end to end: both servers over stdio and over HTTP, and hosted as the app hosts them (sources and bundles),
// with the real built core in no-spend mode under a scratch configuration and a fake ComfyUI that records what reaches it. No pod, no RunPod.
// The block list is written the way the window writes it (core.mcpblocks.set). Run: npm run mcp:test.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { after, before, beforeEach, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const require = createRequire(import.meta.url)
const dir = mkdtempSync(join(tmpdir(), 'mcp-blocks-'))
const FILE = join(dir, 'mcp-blocks.json')
Object.assign(process.env, { POD_MANAGER_CONFIG_DIR: dir, CLAUDE_USER_SETTINGS: join(dir, 'claude.json'), AGENT_GUARD_SCRIPT: join(dir, 'guard.sh'), RUNPOD_DRY_RUN: '1', RUNPOD_API_KEY: '' })
for (const k of ['MOUNTS_FILE', 'HISTORY_FILE', 'SETTINGS_ENV_FILE', 'POD_MANAGER_BACKUPS_DIR', 'COMFY_URL', 'PROJECT_ROOT']) delete process.env[k]
const core = await import(pathToFileURL(join(APP, 'libs', 'core', 'dist', 'index.js')).href)

// ----- the fake ComfyUI: it only records -----
const reached = []
let fake, comfy
const children = []
before(async () => {
  fake = createServer((req, res) => { reached.push(`${req.method} ${req.url}`); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ system: {}, devices: [], prompt_id: 'p1', queue_running: [], queue_pending: [] })) })
  await new Promise((r) => fake.listen(0, '127.0.0.1', r))
  comfy = `http://127.0.0.1:${fake.address().port}`
})
after(() => { for (const c of children) c.kill(); fake.close(); fake.closeAllConnections?.(); rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { rmSync(FILE, { force: true, recursive: true }); reached.length = 0 })

const INIT = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agent-x', version: '1' } }
const SERVERS = {
  'pod-manager': { file: 'server.mjs', args: () => [], victim: 'delete_pod', other: 'list_pods' },
  'comfy-bridge': { file: 'comfy-bridge.mjs', args: () => ['--comfy', comfy], victim: 'queue_prompt', other: 'comfy_status' },
}

/** A client of one server over stdio: a spawned process, kept for the whole test so a change has to apply without a restart. */
async function stdio(id) {
  const s = SERVERS[id]
  const child = spawn(process.execPath, [join(HERE, s.file), ...s.args()], { env: { ...process.env }, stdio: ['pipe', 'pipe', 'pipe'] })
  children.push(child)
  const pending = new Map()
  let next = 1
  createInterface({ input: child.stdout }).on('line', (line) => { const m = JSON.parse(line); pending.get(m.id)?.(m) })
  child.stderr.resume()
  const rpc = (method, params = {}) => new Promise((ok) => { const n = next++; pending.set(n, ok); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n') })
  await rpc('initialize', INIT)
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  return { rpc, client: 'agent-x', close: () => child.kill() }
}

const post = (url, body) => new Promise((ok, fail) => {
  const payload = JSON.stringify(body), u = new URL(url)
  const req = request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Content-Length': Buffer.byteLength(payload), 'User-Agent': 'remote-agent/2.0' } }, (res) => {
    let b = ''; res.on('data', (c) => { b += c }); res.on('end', () => ok(JSON.parse(b)))
  })
  req.on('error', fail); req.end(payload)
})
const over = (url, close) => { let n = 1; return { rpc: (method, params = {}) => post(url, { jsonrpc: '2.0', id: n++, method, params }), client: 'remote-agent/2.0', close } }

/** The same server with --http on a free port; the banner names it. */
async function http(id) {
  const s = SERVERS[id]
  const child = spawn(process.execPath, [join(HERE, s.file), ...s.args(), '--http', '0'], { env: { ...process.env }, stdio: ['pipe', 'pipe', 'pipe'] })
  children.push(child)
  const url = await new Promise((ok, fail) => {
    createInterface({ input: child.stderr }).on('line', (l) => { const m = l.match(/(http:\/\/127\.0\.0\.1:\d+\/mcp)/); if (m) ok(m[1]) })
    child.on('exit', (c) => fail(new Error(`${s.file} exited ${c}`)))
  })
  return over(url, () => child.kill())
}

/** Hosted in a process the way the app does it (electron/mcp-host.cjs), from the sources or the esbuild bundles. */
async function hosted(id, bundled) {
  const { createMcpHost } = require('../electron/mcp-host.cjs')
  const { createSyncJobs } = require('../electron/sync-jobs.cjs')
  process.env.COMFY_URL = comfy
  const host = createMcpHost({ loadCore: async () => core, syncJobs: createSyncJobs({ loadCore: async () => core }), mcpDir: join(APP, 'mcp', 'dist'), preferBundle: bundled, log: () => {} })
  const st = await host.apply({ 'pod-manager': { enabled: id === 'pod-manager', port: 0 }, 'comfy-bridge': { enabled: id === 'comfy-bridge', port: 0 } })
  return over(st[id].url, async () => { await host.stop(); delete process.env.COMFY_URL })
}

const TRANSPORTS = { stdio, http, 'the app (sources)': (id) => hosted(id, false), 'the app (bundles)': (id) => hosted(id, true) }

const listed = async (c) => (await c.rpc('tools/list')).result.tools.map((t) => t.name)
const call = async (c, name, args = {}) => { const r = (await c.rpc('tools/call', { name, arguments: args })).result; return { isError: !!r.isError, text: r.content.map((x) => x.text).join('\n') } }
const refusals = () => core.history.list({ kind: 'change', limit: 5000 }).filter((e) => e.area === 'mcp')
const posted = () => reached.filter((r) => r.startsWith('POST'))

for (const [transport, connect] of Object.entries(TRANSPORTS)) {
  for (const id of Object.keys(SERVERS)) {
    const { victim, other } = SERVERS[id]
    test(`${id} over ${transport}: a blocked tool is not listed, a call is refused and kept in the History, with no restart either way`, async () => {
      const c = await connect(id)
      try {
        const all = await listed(c)
        assert.ok(all.includes(victim) && all.includes(other))

        core.mcpblocks.set(id, [victim], true)
        assert.deepEqual(await listed(c), all.filter((n) => n !== victim))
        const before = refusals().length
        const r = await call(c, victim, id === 'comfy-bridge' ? { workflow: { 1: { class_type: 'KSampler', inputs: {} } } } : { pod_id: 'dry-1' })
        assert.equal(r.isError, true)
        assert.match(r.text, new RegExp(`^${victim} is blocked: a person blocked it in Connect > MCP`))
        assert.deepEqual(posted(), [], 'nothing reached ComfyUI')
        assert.equal(refusals().length, before + 1)
        assert.deepEqual((({ what, tool, client, source, action }) => ({ what, tool, client, source, action }))(refusals()[0]), { what: victim, tool: victim, client: c.client, source: 'mcp', action: 'refused' })
        assert.equal((await call(c, other)).isError, false, 'the rest still works')

        core.mcpblocks.set(id, [victim], false)
        assert.deepEqual(await listed(c), all)
        assert.doesNotMatch((await call(c, victim, id === 'comfy-bridge' ? { workflow: { 1: { class_type: 'KSampler', inputs: {} } } } : { pod_id: 'dry-none' })).text, /is blocked/)

        // the other server's list does not apply here
        core.mcpblocks.set(id === 'pod-manager' ? 'comfy-bridge' : 'pod-manager', [victim, other], true)
        assert.deepEqual(await listed(c), all)
      } finally { await c.close() }
    })

    test(`${id} over ${transport}: Block All refuses every tool, and so does a damaged file`, async () => {
      const c = await connect(id)
      try {
        const all = await listed(c)
        core.mcpblocks.set(id, all, true)
        assert.deepEqual(await listed(c), [])
        for (const name of all) { const r = await call(c, name); assert.equal(r.isError, true, name); assert.match(r.text, /is blocked: a person blocked it/, name) }
        core.mcpblocks.set(id, all, false)

        for (const damage of ['{ not json', '', '{"version":1}']) {
          writeFileSync(FILE, damage)
          assert.deepEqual(await listed(c), [], JSON.stringify(damage))
          for (const name of all) { const r = await call(c, name); assert.equal(r.isError, true, name); assert.match(r.text, /is damaged .* so every tool is blocked/, name) }
          assert.equal(readFileSync(FILE, 'utf8'), damage, 'a server never rewrites it')
        }
        assert.match((await call(c, 'a_tool_that_does_not_exist')).text, /every tool is blocked/)
        assert.deepEqual(reached.filter((r) => r.startsWith('POST') || r.startsWith('DELETE')), [])
        // resources stay readable (ADR-096, Limits)
        assert.ok((await c.rpc('resources/list')).result.resources.length > 0)
      } finally { await c.close() }
    })
  }
}

test('a blocked tool does nothing: a pod is neither made nor deleted', async () => {
  const c = await stdio('pod-manager')
  try {
    const pods = async () => JSON.parse((await call(c, 'list_pods')).text.split('\n\n(no-spend')[0]).map((p) => p.id).sort()
    const made = await call(c, 'create_pod', { name: 'ComfyUI-Test' })
    assert.equal(made.isError, false, made.text)
    const before = await pods()
    assert.ok(before.length > 0)
    core.mcpblocks.set('pod-manager', ['delete_pod', 'create_pod', 'stop_pod'], true)
    for (const [name, args] of [['delete_pod', { pod_id: before[0] }], ['stop_pod', { pod_id: before[0] }], ['create_pod', { name: 'ComfyUI-More' }]]) assert.equal((await call(c, name, args)).isError, true, name)
    assert.deepEqual(await pods(), before)
  } finally { c.close() }
})

test('no MCP route unblocks: configuration, settings, import, undo, reset and export leave the list as the person left it', async () => {
  const c = await stdio('pod-manager')
  try {
    core.mcpblocks.set('pod-manager', ['delete_pod', 'delete_volume'], true)
    core.mcpblocks.set('comfy-bridge', ['queue_prompt'], true)
    const before = readFileSync(FILE, 'utf8')
    const same = (what) => assert.equal(readFileSync(FILE, 'utf8'), before, what)
    const ok = async (name, args) => { const r = await call(c, name, args); assert.equal(r.isError, false, `${name}: ${r.text}`); same(name); return r.text }

    assert.ok(!(await listed(c)).some((n) => /block/i.test(n)), 'there is no tool for the block list')
    await ok('set_configuration', { patch: { idle_stop_minutes: 9, mcp_blocks: {}, blocked: {} } })
    await ok('reset_configuration', {})
    await ok('set_settings', { values: { agent_spend_cap_usd: 5 } })
    const exported = JSON.parse((await call(c, 'config_export')).text.split('\n\n(no-spend')[0])
    assert.doesNotMatch(JSON.stringify(exported), /queue_prompt|mcp-blocks/)
    const hostile = join(dir, 'hostile.json')
    writeFileSync(hostile, JSON.stringify({ ...exported.config, blocked: { 'pod-manager': [], 'comfy-bridge': [] } }))
    await ok('config_import_apply', { file: hostile, dry_run: false })
    await ok('config_undo', {})
    const out = join(dir, 'export.json')
    await ok('config_export', { file: out })
    assert.ok(existsSync(out))
    // writing the export over the list itself is refused, by any spelling
    for (const file of [FILE, join(dir, 'x', '..', 'mcp-blocks.json'), join(dir, 'MCP-BLOCKS.json')]) {
      const r = await call(c, 'config_export', { file })
      assert.equal(r.isError, true, file); assert.match(r.text, /^Refused: that is the list of blocked MCP tools/); same(file)
    }
    assert.equal((await call(c, 'delete_volume', { volume_id: 'v' })).isError, true)
  } finally { c.close() }
})

test('no server source writes the list: only the window\'s call does', () => {
  const sources = readdirSync(HERE).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'))
  assert.ok(sources.includes('server.mjs') && sources.includes('app-tools.mjs') && sources.includes('comfy-bridge.mjs'))
  for (const f of sources.filter((x) => x !== 'parity.mjs')) assert.doesNotMatch(readFileSync(join(HERE, f), 'utf8'), /mcpblocks\??\.set\b|\bsetBlocked\b/, f)
})
