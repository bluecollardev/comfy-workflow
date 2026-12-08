/**
 * Blocked MCP tools (docs/ADR-096): which tools of the two MCP servers a person has blocked in Connect > MCP.
 * Kept in its own file, mcp-blocks.json (0600) in the config folder, outside the Default Configuration, so a configuration save, import or
 * reset cannot clear it. Both servers read it on every request. Only the window writes it (`set`): no MCP tool may call that.
 * No file means nothing is blocked. A file that cannot be read or understood blocks EVERY tool and says so.
 */
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { bad } from './errors.js'
import * as history from './history.js'
import { mcpBlocksFile } from './paths.js'

export const ENDPOINTS = ['pod-manager', 'comfy-bridge'] as const
export type BlockEndpoint = (typeof ENDPOINTS)[number]
export type Blocked = Record<BlockEndpoint, string[]>
export interface Blocks { file: string; damaged: boolean; error: string | null; blocked: Blocked }

const NAMES: Record<BlockEndpoint, string> = { 'pod-manager': 'pod manager', 'comfy-bridge': 'ComfyUI bridge' }
const isEndpoint = (v: unknown): v is BlockEndpoint => (ENDPOINTS as readonly unknown[]).includes(v)
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const none = (): Blocked => ({ 'pod-manager': [], 'comfy-bridge': [] })

/** The file as it is now. Never cached: a change applies to the next request. */
export function read(): Blocks {
  const file = mcpBlocksFile()
  const damaged = (why: string): Blocks => ({ file, damaged: true, error: why, blocked: none() })
  let raw: string
  try { raw = readFileSync(file, 'utf8') } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { file, damaged: false, error: null, blocked: none() }
    return damaged(`it cannot be read (${(e as NodeJS.ErrnoException).code || (e as Error).message})`)
  }
  let doc: unknown
  try { doc = JSON.parse(raw) } catch { return damaged('it is not valid JSON') }
  if (!isObj(doc) || doc.version !== 1 || !isObj(doc.blocked)) return damaged('it is not a version 1 block list')
  const blocked = none()
  for (const [id, list] of Object.entries(doc.blocked)) {
    if (!isEndpoint(id)) return damaged(`it names an unknown server, ${id.slice(0, 40)}`)
    if (!Array.isArray(list) || !list.every((n) => typeof n === 'string')) return damaged(`its list for ${id} is not a list of tool names`)
    blocked[id] = [...new Set(list as string[])]
  }
  return { file, damaged: false, error: null, blocked }
}

/** Why this tool is not to be run, as the message the client gets; null when it is allowed. */
export function refusal(endpoint: BlockEndpoint, tool: string, state: Blocks = read()): string | null {
  const rest = 'It was not run. Do not do the same thing another way (shell, direct API calls); tell the person and ask them to allow it if it is needed.'
  if (state.damaged) return `${tool} is blocked: the list of blocked MCP tools (${state.file}) is damaged (${state.error}), so every tool is blocked until a person repairs it in Connect > MCP in RunPod Manager. ${rest}`
  if (!state.blocked[endpoint].includes(tool)) return null
  return `${tool} is blocked: a person blocked it in Connect > MCP in RunPod Manager. ${rest}`
}

/** The tools a client is told about: the blocked ones are left out, and all of them when the file is damaged. */
export function allowed<T extends { name: string }>(endpoint: BlockEndpoint, tools: T[]): T[] {
  const state = read()
  if (state.damaged) return []
  const off = new Set(state.blocked[endpoint])
  return tools.filter((t) => !off.has(t.name))
}

/** Would writing `path` write the block list? For the MCP tools that write a file where the caller says: none may write this one.
 *  Links are followed, and case is ignored (macOS and Windows treat the names as one file). */
export function isBlocksFile(path: string): boolean {
  const real = (p: string) => { try { return realpathSync(p) } catch { try { return join(realpathSync(dirname(p)), basename(p)) } catch { return resolve(p) } } }
  return real(path).toLowerCase() === real(mcpBlocksFile()).toLowerCase()
}

/** A call that was refused, for the History: which client asked for which tool of which server. */
export function noteRefusal(endpoint: BlockEndpoint, tool: string, client?: string | null): void {
  const who = typeof client === 'string' && client.trim() ? client.trim().slice(0, 80) : 'unknown client'
  const name = String(tool).slice(0, 80)
  history.record({ kind: 'change', area: 'mcp', action: 'refused', what: name, detail: `${who} called ${name} on the ${NAMES[endpoint]}: blocked in Connect > MCP`, source: 'mcp', tool: name, client: who })
}

/**
 * The window's switch (never an MCP tool): block or allow these tools of one server, and keep the file.
 * Over a damaged file the starting point is "everything blocked" (`everything` names every tool of each server), so repairing one switch allows
 * nothing else; the damaged file is kept beside the new one.
 */
export function set(endpoint: BlockEndpoint, tools: string[], blocked: boolean, everything: Partial<Blocked> = {}): Blocks {
  if (!isEndpoint(endpoint)) throw bad(`No MCP endpoint ${String(endpoint)}`)
  if (!Array.isArray(tools) || !tools.every((n) => typeof n === 'string' && n)) throw bad('Name the tools to block or allow')
  const state = read()
  const next: Blocked = state.blocked
  if (state.damaged) {
    for (const id of ENDPOINTS) {
      const all = everything[id]
      if (!all?.length) throw bad(`${state.file} is damaged and the tools of the ${NAMES[id]} could not be listed: nothing was changed`)
      next[id] = [...all]
    }
  }
  const list = new Set(next[endpoint])
  for (const n of tools) { if (blocked) list.add(n); else list.delete(n) }
  next[endpoint] = [...list].sort()
  if (state.damaged) { try { renameSync(state.file, `${state.file}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`) } catch { /* unreadable or gone: the write below replaces it */ } }
  write(state.file, next)
  return read()
}

/** Whole or not at all (a server may be reading it), 0600. */
function write(file: string, blocked: Blocked): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify({ version: 1, blocked }, null, 2) + '\n', { mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, file)
  } finally { rmSync(tmp, { force: true }) }
}
