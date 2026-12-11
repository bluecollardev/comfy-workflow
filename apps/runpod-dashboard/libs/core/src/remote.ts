/**
 * Remote MCP servers this app USES (docs/ADR-019), as opposed to the two it provides (mcp.ts). The first is BH's Panama console
 * (`/api/mcp`, Bearer key made on its /connect page, tools by role). The key is a secret in the settings file, shown by its last four
 * characters only; the URL must be https (http only for 127.0.0.1, for tests); a redirect is never followed with the key.
 *
 * What the app may CALL on the console is a fixed allowlist, in code (`READ_ONLY_TOOLS`, docs/ADR-019 amendment 2026-12-11): the console's
 * key has role `partner`, which can also write (set_shot_stage, mark_step_done...). `call` refuses every other tool name before any request.
 */
import { bad, CoreError } from './errors.js'
import * as settings from './settings.js'
import { probeHttp, type ProbeResult } from './mcp.js'

export const DEFAULT_URL = 'https://panama-console.beinghuman.studio/api/mcp'
export const url = () => settings.lookup('PANAMA_CONSOLE_URL') || DEFAULT_URL
const key = () => settings.lookup('PANAMA_CONSOLE_KEY')

export function checkUrl(u: string): string {
  let x: URL
  try { x = new URL(u) } catch { throw bad(`Not a URL: ${u}`) }
  if (x.protocol === 'https:' || (x.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(x.hostname))) return u
  throw bad('The console URL must be https (http is allowed only for 127.0.0.1)')
}

export function status() {
  const k = key()
  return { name: 'Panama console', url: url(), key_set: !!k, key_hint: k ? `••••${k.slice(-4)}` : '' }
}

/** Save (or with null remove) the key. */
export function setKey(value: string | null) {
  settings.set({ panama_console_key: value })
  return status()
}

export interface RemoteCheck extends ProbeResult { who: string | null; role: string | null; hint: string | null }

/** Check: initialize + tools/list with the key, then whoami when the server has it. Says why when it fails (no key, 401, 403). */
export async function check(timeoutMs = 15_000): Promise<RemoteCheck> {
  const k = key()
  const empty = { tools: [], definitions: [], ms: 0, who: null, role: null }
  if (!k) return { ok: false, error: 'No console key yet: make one on the console\'s Connect page and paste it here.', hint: 'no-key', ...empty }
  const u = checkUrl(url())
  const auth = { Authorization: `Bearer ${k}` }
  const r = await probeHttp(u, timeoutMs, auth)
  const hint = r.ok ? null : /HTTP 401/.test(r.error || '') ? 'bad-key' : /HTTP 403/.test(r.error || '') ? 'role' : 'unreachable'
  let who: string | null = null, role: string | null = null
  if (r.ok && r.tools.includes('whoami')) {
    try {
      const res = await fetch(u, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...auth },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'whoami', arguments: {} } }) })
      const text = await res.text()
      const json = JSON.parse(text.trimStart().startsWith('{') ? text : (text.split('\n').find((l) => l.startsWith('data:')) || '').slice(5))
      const inner = JSON.parse(json?.result?.content?.[0]?.text || '{}')
      who = inner.name || inner.email || null; role = inner.role || null
    } catch { /* whoami is a nicety; the tool list already proved the key */ }
  }
  return { ...r, who, role, hint }
}

// ---------- calling the console: read-only by construction (docs/ADR-019, amendment 2026-12-11) ----------

/** The only console tools this app ever calls. Anything else (every write tool, anything unknown) is refused before a request is made. */
export const READ_ONLY_TOOLS = Object.freeze(['list_shots', 'get_shot'] as const)
export type ReadOnlyTool = (typeof READ_ONLY_TOOLS)[number]

const SHOT_ID = /^[a-z0-9-]+$/
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)

/** The tool name if it is allowed; otherwise a clear refusal. Exact match only: no trimming, no case folding, no prefix. */
function allowed(tool: unknown): ReadOnlyTool {
  if (typeof tool === 'string' && (READ_ONLY_TOOLS as readonly string[]).includes(tool)) return tool as ReadOnlyTool
  const shown = typeof tool === 'string' ? JSON.stringify(tool.slice(0, 64)) : typeof tool
  throw bad(`The console tool ${shown} is not allowed: this app only reads from the console (${READ_ONLY_TOOLS.join(', ')}); its write tools are blocked`)
}

/** The arguments of an allowed tool, checked against the shapes the console declares; unknown arguments are refused, so nothing rides along. Values are never echoed. */
function checkArgs(tool: ReadOnlyTool, args: unknown): Record<string, unknown> {
  if (args == null) args = {}
  if (typeof args !== 'object' || Array.isArray(args)) throw bad(`${tool}: the arguments must be an object`)
  const a = args as Record<string, unknown>
  const allowedKeys = tool === 'list_shots' ? ['filter', 'limit', 'offset'] : ['shot']
  const extra = Object.keys(a).filter((k) => a[k] !== undefined && !allowedKeys.includes(k))
  if (extra.length) throw bad(`${tool} takes only ${allowedKeys.join(', ')}; not ${extra.slice(0, 5).map((k) => JSON.stringify(k.slice(0, 32))).join(', ')}`)
  const out: Record<string, unknown> = {}
  if (tool === 'list_shots') {
    if (a.filter !== undefined) {
      if (typeof a.filter !== 'string' || a.filter.length > 64) throw bad('list_shots: filter must be a string of at most 64 characters')
      out.filter = a.filter
    }
    if (a.limit !== undefined) {
      if (!isInt(a.limit) || a.limit < 1 || a.limit > 200) throw bad('list_shots: limit must be a whole number from 1 to 200')
      out.limit = a.limit
    }
    if (a.offset !== undefined) {
      if (!isInt(a.offset) || a.offset < 0) throw bad('list_shots: offset must be a whole number, 0 or more')
      out.offset = a.offset
    }
  } else {
    if (typeof a.shot !== 'string' || a.shot.length < 1 || a.shot.length > 64 || !SHOT_ID.test(a.shot)) throw bad('get_shot: shot is required and must be lower-case letters, digits and hyphens, at most 64 characters')
    out.shot = a.shot
  }
  return out
}

/**
 * Call one read-only tool of the console and return its answer parsed. The allowlist and the arguments are checked first, with no network
 * request on a refusal. The request is sent exactly as `check` sends one (Bearer key, https only, a timeout, a redirect never followed with
 * the key). The key is never in an error or a result: any place it would appear is replaced.
 */
export async function call(tool: string, args: unknown = {}, timeoutMs = 20_000): Promise<unknown> {
  const name = allowed(tool)
  const clean = checkArgs(name, args)
  const k = key()
  if (!k) throw bad('No console key yet: make one on the console\'s Connect page and paste it here.')
  const u = checkUrl(url())
  const scrub = (s: string) => s.split(k).join('[key]')
  const fail = (status: number, message: string) => new CoreError(status, scrub(message))

  let res: Response, body: string
  try {
    res = await fetch(u, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),   // manual: the key never follows a redirect to another host
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${k}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: clean } }) })
    body = await res.text()
  } catch (e) { throw fail(502, `Could not reach the console: ${(e as Error).message}`) }

  if ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect') {
    let to = 'another address'
    try { to = new URL(res.headers.get('location') || '', u).host || to } catch { /* keep the generic words */ }
    throw fail(502, `The console redirected to ${to}; not followed (the key is never sent on)`)
  }
  if (res.status === 401) throw fail(401, 'The console refused the key (401): make a new one on its Connect page')
  if (res.status === 403) throw fail(403, `This key's role may not call ${name} (403)`)
  if (!res.ok) throw fail(502, `The console answered HTTP ${res.status}: ${body.slice(0, 200)}`)

  // a server that streams answers one SSE `data:` line; one that does not answers JSON (as check does)
  let reply: { result?: { isError?: boolean; content?: { type?: string; text?: string }[] }; error?: { message?: string } }
  try { reply = JSON.parse(body.trimStart().startsWith('{') ? body : (body.split('\n').find((l) => l.startsWith('data:')) || '').slice(5)) } catch { throw fail(502, `The console's answer to ${name} was not JSON`) }
  if (reply?.error) throw fail(502, `The console refused ${name}: ${reply.error.message || 'no reason given'}`)
  const text = reply?.result?.content?.[0]?.text
  if (typeof text !== 'string') throw fail(502, `The console's answer to ${name} had no content`)
  if (reply.result?.isError) throw fail(502, `The console could not answer ${name}: ${text.slice(0, 300)}`)
  try { return JSON.parse(scrub(text)) } catch { throw fail(502, `The console's answer to ${name} was not JSON`) }
}

export interface ListShotsArgs { filter?: string; limit?: number; offset?: number; all?: boolean }

const MAX_PAGES = 100   // 100 pages of 200: a console that ignores offset cannot keep this running

/** Where the shots are in one page of the console's answer: the array itself, or the array under a key, and the total when it says one. */
function pageOf(res: unknown): { key: string | null; items: unknown[]; total: number | null } {
  if (Array.isArray(res)) return { key: null, items: res, total: null }
  if (res && typeof res === 'object') {
    const o = res as Record<string, unknown>
    const arrays = Object.keys(o).filter((k) => Array.isArray(o[k]))
    const key = ['shots', 'items', 'results', 'data'].find((k) => Array.isArray(o[k])) || (arrays.length === 1 ? arrays[0] : null)
    if (key) {
      const t = ['total', 'count', 'total_count', 'totalCount'].map((k) => o[k]).find((v) => typeof v === 'number' && Number.isFinite(v))
      return { key, items: o[key] as unknown[], total: typeof t === 'number' ? t : null }
    }
  }
  throw bad('The console\'s shot list has no list I can page through: ask without `all` and page with offset')
}

/**
 * list_shots. With `all`, pages through every shot itself (a page is at most 200; offset steps until `total` is reached, a page is short or empty)
 * and returns them in one answer, under the key the console used, with `total`, `returned` and `pages`.
 */
export async function listShots(args: ListShotsArgs = {}): Promise<unknown> {
  const { all, ...rest } = args || {}
  if (all !== undefined && typeof all !== 'boolean') throw bad('list_shots: all must be true or false')
  if (!all) return call('list_shots', rest)
  const first = checkArgs('list_shots', rest)
  const size = (first.limit as number | undefined) ?? 200
  let offset = (first.offset as number | undefined) ?? 0
  const items: unknown[] = []
  let head: Record<string, unknown> = {}, key: string | null = null, total: number | null = null, pages = 0, truncated = false
  for (;;) {
    const res = await call('list_shots', { ...first, limit: size, offset })
    const p = pageOf(res)
    pages++
    if (pages === 1) { key = p.key; head = res && !Array.isArray(res) ? { ...(res as Record<string, unknown>) } : {} }
    if (p.total != null) total = p.total
    items.push(...p.items)
    offset += p.items.length
    if (p.items.length === 0 || p.items.length < size || (total != null && offset >= total)) break
    if (pages >= MAX_PAGES) { truncated = true; break }
  }
  delete head.limit; delete head.offset
  return { ...head, [key || 'shots']: items, total: total ?? items.length, returned: items.length, pages, ...(truncated ? { truncated: true } : {}) }
}
