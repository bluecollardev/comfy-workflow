import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import * as configio from '../src/configio.js'
import * as history from '../src/history.js'
import * as blocks from '../src/mcpblocks.js'
import * as mounts from '../src/mounts.js'
import * as settings from '../src/settings.js'
import { scratch } from './helpers.js'

// Blocked MCP tools (docs/ADR-096): the file, the fail-closed rule, what survives the configuration, and the History line.
let dir = '', file = ''
beforeEach(() => { dir = scratch(); file = join(dir, 'mcp-blocks.json'); process.env.SETTINGS_ENV_FILE = join(dir, '.env') })

const TOOLS = [{ name: 'delete_pod' }, { name: 'list_pods' }, { name: 'sync' }]
const EVERY = { 'pod-manager': ['delete_pod', 'list_pods', 'sync'], 'comfy-bridge': ['comfy_status', 'queue_prompt'] }
const names = () => blocks.allowed('pod-manager', TOOLS).map((t) => t.name)

describe('the block list', () => {
  it('blocks nothing when there is no file, and reading makes none', () => {
    expect(blocks.read()).toEqual({ file, damaged: false, error: null, blocked: { 'pod-manager': [], 'comfy-bridge': [] } })
    expect(names()).toEqual(['delete_pod', 'list_pods', 'sync'])
    expect(blocks.refusal('pod-manager', 'delete_pod')).toBeNull()
    expect(existsSync(file)).toBe(false)
  })

  it('blocks and allows per server, in a 0600 file of its own, leaving no temp file', () => {
    blocks.set('pod-manager', ['sync', 'delete_pod', 'sync'], true)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, blocked: { 'pod-manager': ['delete_pod', 'sync'], 'comfy-bridge': [] } })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])
    expect(names()).toEqual(['list_pods'])
    expect(blocks.refusal('pod-manager', 'sync')).toMatch(/^sync is blocked: a person blocked it in Connect > MCP/)
    expect(blocks.refusal('pod-manager', 'list_pods')).toBeNull()
    expect(blocks.refusal('comfy-bridge', 'sync')).toBeNull()   // the other server has its own list
    blocks.set('pod-manager', ['sync'], false)
    expect(names()).toEqual(['list_pods', 'sync'])
  })

  it('keeps 0600 on a file that had been widened', () => {
    blocks.set('pod-manager', ['sync'], true); chmodSync(file, 0o644)
    blocks.set('pod-manager', ['delete_pod'], true)
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('is read again every time: a change made elsewhere applies at once', () => {
    expect(blocks.refusal('comfy-bridge', 'queue_prompt')).toBeNull()
    writeFileSync(file, JSON.stringify({ version: 1, blocked: { 'comfy-bridge': ['queue_prompt'] } }))
    expect(blocks.refusal('comfy-bridge', 'queue_prompt')).toMatch(/blocked/)
    writeFileSync(file, JSON.stringify({ version: 1, blocked: {} }))
    expect(blocks.refusal('comfy-bridge', 'queue_prompt')).toBeNull()
  })

  it('refuses a server or names it does not know, and writes nothing', () => {
    expect(() => blocks.set('other' as blocks.BlockEndpoint, ['x'], true)).toThrow(/No MCP endpoint/)
    expect(() => blocks.set('pod-manager', 'sync' as unknown as string[], true)).toThrow(/Name the tools/)
    expect(() => blocks.set('pod-manager', [''], true)).toThrow(/Name the tools/)
    expect(existsSync(file)).toBe(false)
  })
})

describe('a damaged file blocks everything', () => {
  const DAMAGED: [string, string][] = [
    ['empty', ''], ['not JSON', '{ "version": 1, "blocked": '], ['an array', '[]'], ['null', 'null'], ['no version', '{"blocked":{}}'], ['another version', '{"version":2,"blocked":{}}'],
    ['no list', '{"version":1}'], ['a list that is an array', '{"version":1,"blocked":[]}'], ['an unknown server', '{"version":1,"blocked":{"pod_manager":["sync"]}}'],
    ['a server list that is not a list', '{"version":1,"blocked":{"pod-manager":"sync"}}'], ['a name that is not text', '{"version":1,"blocked":{"pod-manager":[1]}}'],
    ['a configuration export', JSON.stringify({ format: 'runpod-pod-manager-config', version: 1, config: {} })],
  ]
  it.each(DAMAGED)('%s', (_what, content) => {
    writeFileSync(file, content)
    expect(blocks.read()).toMatchObject({ damaged: true, error: expect.any(String) })
    expect(names()).toEqual([])
    expect(blocks.allowed('comfy-bridge', [{ name: 'comfy_status' }])).toEqual([])
    for (const t of ['list_pods', 'governance', 'a_tool_added_later']) expect(blocks.refusal('pod-manager', t)).toMatch(/is damaged \(.+\), so every tool is blocked/)
    expect(blocks.refusal('comfy-bridge', 'comfy_status')).toMatch(/Connect > MCP/)
  })

  it('a folder in the file\'s place is damaged too, not "no file"', () => {
    mkdirSync(file)
    expect(blocks.read()).toMatchObject({ damaged: true, error: expect.stringMatching(/cannot be read/) })
    expect(names()).toEqual([])
  })

  it.skipIf(process.getuid?.() === 0 || process.platform === 'win32')('an unreadable file is damaged too', () => {
    blocks.set('pod-manager', ['sync'], true); chmodSync(file, 0o000)
    try { expect(blocks.read()).toMatchObject({ damaged: true }); expect(names()).toEqual([]) } finally { chmodSync(file, 0o600) }
  })

  it('repairing it allows only what the person chose, and keeps the damaged file', () => {
    writeFileSync(file, 'not json')
    blocks.set('pod-manager', ['list_pods'], false, EVERY)
    expect(names()).toEqual(['list_pods'])
    expect(blocks.read()).toMatchObject({ damaged: false, blocked: { 'pod-manager': ['delete_pod', 'sync'], 'comfy-bridge': ['comfy_status', 'queue_prompt'] } })
    const kept = readdirSync(dir).filter((f) => f.startsWith('mcp-blocks.json.damaged-'))
    expect(kept).toHaveLength(1)
    expect(readFileSync(join(dir, kept[0]), 'utf8')).toBe('not json')
  })

  it('is left alone when the tools of a server cannot be listed', () => {
    writeFileSync(file, 'not json')
    expect(() => blocks.set('pod-manager', EVERY['pod-manager'], false, { 'pod-manager': EVERY['pod-manager'], 'comfy-bridge': [] })).toThrow(/nothing was changed/)
    expect(() => blocks.set('pod-manager', EVERY['pod-manager'], false)).toThrow(/nothing was changed/)
    expect(readFileSync(file, 'utf8')).toBe('not json')
  })
})

describe('the configuration cannot clear it', () => {
  const kept = () => { expect(blocks.read()).toMatchObject({ damaged: false, blocked: { 'pod-manager': ['delete_pod'], 'comfy-bridge': ['queue_prompt'] } }) }
  beforeEach(() => { blocks.set('pod-manager', ['delete_pod'], true); blocks.set('comfy-bridge', ['queue_prompt'], true) })

  it('a save, a reset and a settings change leave it as it is', () => {
    const before = readFileSync(file, 'utf8')
    mounts.put(mounts.load()); kept()
    mounts.put({ ...mounts.load(), idle_stop_minutes: 7 }); kept()
    mounts.reset(); kept()
    settings.set({ agent_named_yes_required: true }); kept()
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('an export does not carry it, and an import (with a block list slipped into the file) and its undo do not touch it', () => {
    mounts.put({ ...mounts.load(), idle_stop_minutes: 7 })
    const exported = configio.exportConfig({ includeSecrets: true })
    expect(JSON.stringify(exported)).not.toMatch(/mcp-blocks|mcp_blocks|queue_prompt/)
    const before = readFileSync(file, 'utf8')
    const hostile = JSON.parse(JSON.stringify(exported)) as Record<string, any>
    hostile.blocked = { 'pod-manager': [], 'comfy-bridge': [] }
    hostile.config.mcp_blocks = hostile.blocked
    const sections = configio.planImport(hostile).sections.map((s) => s.key)
    expect(sections.length).toBeGreaterThan(0)
    configio.applyImport(hostile, { sections }); kept()
    configio.undoImport(); kept()
    expect(readFileSync(file, 'utf8')).toBe(before)
  })
})

describe('writing over it', () => {
  it('knows the file by any path that would write it', () => {
    expect(blocks.isBlocksFile(file)).toBe(true)                                    // not there yet
    expect(blocks.isBlocksFile(join(dir, 'x', '..', 'mcp-blocks.json'))).toBe(true)
    expect(blocks.isBlocksFile(join(dir, 'MCP-Blocks.JSON'))).toBe(true)
    blocks.set('pod-manager', ['sync'], true)
    const link = join(dir, 'innocent.json'); symlinkSync(file, link)
    expect(blocks.isBlocksFile(link)).toBe(true)
    const folder = join(dir, 'elsewhere'); symlinkSync(dir, folder)
    expect(blocks.isBlocksFile(join(folder, 'mcp-blocks.json'))).toBe(true)
    expect(blocks.isBlocksFile(join(dir, 'export.json'))).toBe(false)
    expect(blocks.isBlocksFile(join(dir, 'sub', 'mcp-blocks.json'))).toBe(false)
  })
})

describe('the History', () => {
  it('keeps a refused call with the client and the tool', () => {
    blocks.noteRefusal('pod-manager', 'delete_pod', 'claude-code')
    blocks.noteRefusal('comfy-bridge', 'queue_prompt', undefined)
    const [bridge, pm] = history.list({ kind: 'change' })
    expect(pm).toMatchObject({ kind: 'change', area: 'mcp', action: 'refused', what: 'delete_pod', tool: 'delete_pod', client: 'claude-code', source: 'mcp', detail: 'claude-code called delete_pod on the pod manager: blocked in Connect > MCP' })
    expect(bridge).toMatchObject({ client: 'unknown client', what: 'queue_prompt', detail: expect.stringContaining('ComfyUI bridge') })
  })
  it('cuts a long client or tool name', () => {
    blocks.noteRefusal('pod-manager', 't'.repeat(500), 'c'.repeat(500))
    const [e] = history.list({ kind: 'change' })
    expect(e.tool).toHaveLength(80); expect(e.client).toHaveLength(80)
  })
})
