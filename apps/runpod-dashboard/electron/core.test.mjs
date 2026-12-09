// The IPC dispatch table: every call the page makes has to exist in the right namespace.
// (A volumes namespace once landed inside the pods table and took setIdle, details, recreate and the
// per-pod configuration with it; the page said "no core call pods.recreate".)
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
const require = createRequire(import.meta.url)
const { TABLE } = require('./core.cjs')

const EXPECTED = {
  mounts: ['get', 'put', 'reset', 'preview', 'dirs', 'volumes'],
  pods: ['dashboard', 'list', 'get', 'create', 'stop', 'resume', 'remove', 'gpus', 'volume', 'datacenters', 'setIdle', 'rename', 'credits', 'details', 'recreate', 'config', 'setConfig'],
  history: ['list', 'spend', 'runs', 'export', 'logs'],
  volumes: ['list', 'create', 'resize', 'remove', 'useAsDefault'],
  governance: ['summary'],
  settings: ['get', 'set', 'checkAnthropic'],
  git: ['accounts', 'disconnect', 'repos', 'connect'],
  repositories: ['list', 'add', 'remove', 'search', 'branches', 'folders'],
  images: ['env', 'dockerfile'],
  remote: ['status', 'check', 'setKey'],
  ratelimit: ['status'],
  configio: ['export', 'suggestedName', 'plan', 'apply', 'undo', 'backups'],
  panama: ['status', 'rounds', 'size', 'files', 'pull', 'job', 'cancel', 'remove', 'podRounds', 'podPlan', 'podPull', 'podJob', 'podCancel', 'podRemove'],
  imports: ['list', 'detect', 'plan', 'apply', 'source', 'save', 'spec', 'draftPreview', 'draft', 'validateSource', 'describe', 'syncAfter', 'remove', 'template', 'duplicate', 'getPrompt', 'savePrompt', 'rename', 'history'],
  studio: ['step', 'saveChecked', 'document', 'tree', 'file', 'problems', 'context'],
  mcp: ['endpoints', 'targets', 'probe', 'serve', 'blocks', 'setBlocked'],
  autosync: ['get', 'set', 'status', 'pause', 'syncNow', 'approve', 'dismiss'],
  syncs: ['active', 'recent', 'log', 'watch'],
  sync: ['folders', 'measure', 'measureCancel'],
  renders: ['plan', 'start', 'status', 'cancel', 'proxies', 'clearLocal'],   // docs/ADR-046
}
for (const [ns, fns] of Object.entries(EXPECTED)) {
  test(`core.${ns} answers ${fns.join(', ')}`, () => {
    assert.ok(TABLE[ns], `namespace ${ns}`)
    for (const fn of fns) assert.equal(typeof TABLE[ns][fn], 'function', `${ns}.${fn}`)
  })
}

// Auto sync's dispatch entries answer plain JSON over the real (built) core, with a scratch configuration (docs/ADR-046)
test('autosync.get/set/status/pause/dismiss: defaults, the named yes (400), plain JSON', async () => {
  const { mkdtempSync } = await import('node:fs'), { tmpdir } = await import('node:os'), { join } = await import('node:path'), { pathToFileURL } = await import('node:url')
  const dir = mkdtempSync(join(tmpdir(), 'ipc-autosync-'))
  Object.assign(process.env, { POD_MANAGER_CONFIG_DIR: dir, AUTOSYNC_FILE: join(dir, 'a.json'), AUTOSYNC_STATE_FILE: join(dir, 's.json'), HISTORY_FILE: join(dir, 'h.jsonl') })
  const core = await import(pathToFileURL(join(import.meta.dirname, '..', 'libs', 'core', 'dist', 'index.js')).href)
  const T = TABLE.autosync
  assert.deepEqual(T.get(core, 'p1'), { enabled: false, pull: true, push: false, folders: true, approved_by: '' })
  assert.throws(() => T.set(core, 'p1', { enabled: true }), (e) => e.status === 400 && /name of who says yes/.test(e.message))
  assert.equal(T.set(core, 'p1', { enabled: false }).enabled, false)
  const st = T.status(core); assert.deepEqual(Object.keys(st).sort(), ['items', 'paused']); assert.equal(st.paused, false)
  assert.equal(T.pause(core, true).paused, true); assert.equal(T.pause(core, false).paused, false)
  assert.equal(T.dismiss(core, 'p1').state, 'idle')
  JSON.stringify(st)
  core.autosync.stop()
})

// The folder picker's 403 reaches the IPC wrapper with status, code and hint (the wrapper in core.cjs copies exactly these three)
test('mounts.dirs: an unreadable folder is 403, code no_permission, with the macOS hint', async () => {
  const { mkdtempSync, mkdirSync, chmodSync } = await import('node:fs'), { tmpdir } = await import('node:os'), { join } = await import('node:path'), { pathToFileURL } = await import('node:url')
  if (process.getuid && process.getuid() === 0) return
  const core = await import(pathToFileURL(join(import.meta.dirname, '..', 'libs', 'core', 'dist', 'index.js')).href)
  const dir = mkdtempSync(join(tmpdir(), 'ipc-dirs-')), locked = join(dir, 'locked'); mkdirSync(locked); chmodSync(locked, 0)
  const was = Object.getOwnPropertyDescriptor(process, 'platform'); Object.defineProperty(process, 'platform', { value: 'darwin' })
  try {
    let e; try { await TABLE.mounts.dirs(core, locked) } catch (x) { e = x }
    const wrapped = { status: e.status || 500, message: e.message, ...(e.code ? { code: e.code } : {}), ...(e.hint ? { hint: e.hint } : {}) }   // the shape core.cjs's invoke wrapper sends
    assert.equal(wrapped.status, 403); assert.equal(wrapped.code, 'no_permission'); assert.match(wrapped.hint, /System Settings > Privacy & Security > Files and Folders \(or Full Disk Access\)/)
  } finally { Object.defineProperty(process, 'platform', was); chmodSync(locked, 0o755) }
})

test('mounts.dirs is async and takes a filter: a list with total, narrowed by name', async () => {
  const { mkdtempSync, mkdirSync } = await import('node:fs'), { tmpdir } = await import('node:os'), { join } = await import('node:path'), { pathToFileURL } = await import('node:url')
  const core = await import(pathToFileURL(join(import.meta.dirname, '..', 'libs', 'core', 'dist', 'index.js')).href)
  const dir = mkdtempSync(join(tmpdir(), 'ipc-dirs2-')); for (const n of ['CANALV2', 'other', 'canal-old']) mkdirSync(join(dir, n))
  const p = TABLE.mounts.dirs(core, dir, false, 'canal'); assert.equal(typeof p.then, 'function')
  const r = await p; assert.deepEqual(r.dirs.map((d) => d.name), ['canal-old', 'CANALV2']); assert.equal(r.total, 2); assert.equal((await TABLE.mounts.dirs(core, dir)).total, 3)
})

// Blocked MCP tools (docs/ADR-096): the window's two calls over the real (built) core and the servers' own factories, with a scratch configuration.
test('mcp.blocks lists every tool of both servers, blocked ones too; setBlocked blocks, allows and repairs a damaged file', async () => {
  const { mkdtempSync, readFileSync, writeFileSync } = await import('node:fs'), { tmpdir } = await import('node:os'), { join } = await import('node:path'), { pathToFileURL } = await import('node:url')
  const dir = mkdtempSync(join(tmpdir(), 'ipc-blocks-'))
  Object.assign(process.env, { POD_MANAGER_CONFIG_DIR: dir, HISTORY_FILE: join(dir, 'h.jsonl'), RUNPOD_DRY_RUN: '1' })
  const core = await import(pathToFileURL(join(import.meta.dirname, '..', 'libs', 'core', 'dist', 'index.js')).href)
  const T = TABLE.mcp
  const names = (s, id) => s.endpoints[id].tools.map((t) => t.name)
  const off = (s, id) => s.endpoints[id].tools.filter((t) => t.blocked).map((t) => t.name)
  const first = await T.blocks(core)
  assert.equal(first.damaged, false); assert.equal(first.file, join(dir, 'mcp-blocks.json'))
  for (const id of ['pod-manager', 'comfy-bridge']) { assert.equal(first.endpoints[id].error, null); assert.ok(names(first, id).length > 30, id); assert.deepEqual(off(first, id), []) }
  assert.ok(names(first, 'pod-manager').includes('delete_pod')); assert.ok(names(first, 'comfy-bridge').includes('queue_prompt'))
  // the MCP Tools window shows parameters for disabled tools too, so the catalog carries each tool's input schema
  for (const id of ['pod-manager', 'comfy-bridge']) for (const t of first.endpoints[id].tools) assert.equal(typeof t.inputSchema, 'object', `${id} ${t.name}`)
  assert.ok(Object.keys(first.endpoints['pod-manager'].tools.find((t) => t.name === 'delete_pod').inputSchema.properties).includes('pod_id'))

  const one = await T.setBlocked(core, 'pod-manager', ['delete_pod'], true)
  assert.deepEqual(off(one, 'pod-manager'), ['delete_pod'])
  assert.deepEqual(names(one, 'pod-manager'), names(first, 'pod-manager'))   // still listed for the person
  const all = await T.setBlocked(core, 'comfy-bridge', names(first, 'comfy-bridge'), true)
  assert.deepEqual(off(all, 'comfy-bridge'), names(first, 'comfy-bridge'))
  assert.deepEqual(off(await T.setBlocked(core, 'comfy-bridge', names(first, 'comfy-bridge'), false), 'comfy-bridge'), [])

  writeFileSync(first.file, 'broken')
  const broken = await T.blocks(core)
  assert.equal(broken.damaged, true); assert.match(broken.error, /not valid JSON/)
  assert.deepEqual(off(broken, 'pod-manager'), names(first, 'pod-manager'))
  const repaired = await T.setBlocked(core, 'pod-manager', ['list_pods'], false)
  assert.equal(repaired.damaged, false)
  assert.deepEqual(off(repaired, 'pod-manager'), names(first, 'pod-manager').filter((n) => n !== 'list_pods'))
  assert.deepEqual(off(repaired, 'comfy-bridge'), names(first, 'comfy-bridge'))
  assert.equal(JSON.parse(readFileSync(first.file, 'utf8')).version, 1)
  await assert.rejects(() => T.setBlocked(core, 'nope', ['x'], true), /No MCP endpoint/)
})
