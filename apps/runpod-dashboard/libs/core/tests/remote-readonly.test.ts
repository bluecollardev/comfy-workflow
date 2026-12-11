import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as remote from '../src/remote.js'
import { scratch } from './helpers.js'

// The console's key can write (role partner), so the app may call only list_shots and get_shot (docs/ADR-019, amendment 2026-12-11).
// Every test here uses a mocked fetch and a made-up key: nothing reaches the real console, and the real key is never read
// (the environment wins over the settings file, which is a scratch one anyway).
const KEY = 'test-console-key-NOT-A-REAL-KEY-9f3a1c7d'
const URL_OK = 'https://console.test.invalid/api/mcp'
const WRITE_TOOLS = ['set_shot_stage', 'set_shot_planning', 'plan_item', 'mark_step_done', 'reopen_step', 'reestimate_item', 'set_rounds_left', 'record_round_done', 'log_day_off', 'log_capacity']

const rpcText = (text: string) => JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }] } })
const answer = (value: unknown) => new Response(rpcText(JSON.stringify(value)), { status: 200, headers: { 'Content-Type': 'application/json' } })
let fetchMock: ReturnType<typeof vi.fn>
const sent = (i = 0) => { const [u, init] = fetchMock.mock.calls[i] as [string, RequestInit]; return { url: u, init, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) } }
const failureOf = async (p: Promise<unknown>): Promise<Error> => { try { await p } catch (e) { return e as Error } throw new Error('expected a failure') }

beforeEach(() => {
  scratch()
  process.env.PANAMA_CONSOLE_KEY = KEY
  process.env.PANAMA_CONSOLE_URL = URL_OK
  fetchMock = vi.fn(async () => answer({ ok: true }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { vi.unstubAllGlobals(); delete process.env.PANAMA_CONSOLE_KEY; delete process.env.PANAMA_CONSOLE_URL })

describe('the allowlist', () => {
  it('holds exactly list_shots and get_shot, and cannot be added to at run time', () => {
    expect([...remote.READ_ONLY_TOOLS]).toEqual(['list_shots', 'get_shot'])
    expect(Object.isFrozen(remote.READ_ONLY_TOOLS)).toBe(true)
  })

  it.each(WRITE_TOOLS)('refuses the write tool %s before any request, with or without arguments', async (tool) => {
    for (const args of [undefined, {}, { shot: 'corrosion-001' }, { shot: 'corrosion-001', stage: 'done' }]) {
      const e = await failureOf(remote.call(tool, args))
      expect(e.message).toMatch(/not allowed/)
      expect(e.message).toMatch(/write tools are blocked/)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses anything unknown, including near misses, before any request', async () => {
    const names: unknown[] = ['whoami', 'tools/list', 'initialize', '', ' ', 'LIST_SHOTS', 'List_Shots', ' list_shots', 'list_shots ', 'list_shots\n', 'list_shots;set_shot_stage', 'list_shots,set_shot_stage',
      'get_shots', 'list_shot', 'list_shots/../set_shot_stage', '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'x'.repeat(5000), null, undefined, 42, {}, ['list_shots'], { toString: () => 'list_shots' }]
    for (const n of names) await expect(remote.call(n as string, {})).rejects.toThrow(/not allowed/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not echo a long tool name in full', async () => {
    const e = await failureOf(remote.call('x'.repeat(5000), {}))
    expect(e.message.length).toBeLessThan(400)
  })

  it('allows the two read tools', async () => {
    await remote.call('list_shots', {})
    await remote.call('get_shot', { shot: 'corrosion-001' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(sent(0).body.params.name).toBe('list_shots'); expect(sent(1).body.params.name).toBe('get_shot')
  })
})

describe('the arguments are the shapes the console declares', () => {
  const longFilter = 'f'.repeat(65)
  it.each<[string, string, unknown]>([
    ['list_shots', 'a filter over 64 characters', { filter: longFilter }],
    ['list_shots', 'a filter that is not a string', { filter: 5 }],
    ['list_shots', 'a limit of 0', { limit: 0 }],
    ['list_shots', 'a limit of 201', { limit: 201 }],
    ['list_shots', 'a fractional limit', { limit: 1.5 }],
    ['list_shots', 'a limit that is a string', { limit: '5' }],
    ['list_shots', 'a negative offset', { offset: -1 }],
    ['list_shots', 'a fractional offset', { offset: 0.5 }],
    ['list_shots', 'an offset that is a string', { offset: '0' }],
    ['list_shots', 'an argument the console does not declare', { stage: 'done' }],
    ['list_shots', 'arguments that are an array', []],
    ['list_shots', 'arguments that are a string', 'filter'],
    ['get_shot', 'no shot', {}],
    ['get_shot', 'an empty shot', { shot: '' }],
    ['get_shot', 'capitals', { shot: 'Corrosion-001' }],
    ['get_shot', 'a space', { shot: 'corrosion 001' }],
    ['get_shot', 'a path', { shot: '../corrosion-001' }],
    ['get_shot', 'a slash', { shot: 'a/b' }],
    ['get_shot', 'an underscore', { shot: 'corrosion_001' }],
    ['get_shot', 'a newline after a good name', { shot: 'corrosion-001\n' }],
    ['get_shot', 'a shot over 64 characters', { shot: 'a'.repeat(65) }],
    ['get_shot', 'a shot that is a number', { shot: 1 }],
    ['get_shot', 'an argument the console does not declare', { shot: 'corrosion-001', stage: 'done' }],
  ])('%s refuses %s, with no request', async (tool, _what, args) => {
    await expect(remote.call(tool, args)).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('accepts the edges of the shapes, and sends exactly the arguments given', async () => {
    await remote.call('list_shots', { filter: 'f'.repeat(64), limit: 200, offset: 0 })
    await remote.call('list_shots', { limit: 1 })
    await remote.call('list_shots')
    await remote.call('list_shots', { filter: undefined, limit: undefined })
    await remote.call('get_shot', { shot: 'a'.repeat(64) })
    await remote.call('get_shot', { shot: 'corrosion-001' })
    expect(sent(0).body.params.arguments).toEqual({ filter: 'f'.repeat(64), limit: 200, offset: 0 })
    expect(sent(1).body.params.arguments).toEqual({ limit: 1 })
    expect(sent(2).body.params.arguments).toEqual({})
    expect(sent(3).body.params.arguments).toEqual({})
    expect(sent(5).body.params.arguments).toEqual({ shot: 'corrosion-001' })
  })
})

describe('the request', () => {
  it('is one JSON-RPC tools/call with the Bearer key, the way check sends one, and a redirect is never followed', async () => {
    fetchMock.mockImplementation(async () => answer({ shots: [{ id: 'corrosion-001' }], total: 1 }))
    const out = await remote.call('list_shots', { filter: 'corr', limit: 10, offset: 5 })
    expect(out).toEqual({ shots: [{ id: 'corrosion-001' }], total: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const r = sent()
    expect(r.url).toBe(URL_OK)
    expect(r.init.method).toBe('POST'); expect(r.init.redirect).toBe('manual')
    expect(r.init.signal).toBeInstanceOf(AbortSignal)
    expect(r.headers.get('authorization')).toBe(`Bearer ${KEY}`)
    expect(r.headers.get('content-type')).toBe('application/json'); expect(r.headers.get('accept')).toBe('application/json, text/event-stream')
    expect(r.body).toMatchObject({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'list_shots', arguments: { filter: 'corr', limit: 10, offset: 5 } } })
    expect(JSON.stringify(r.body)).not.toContain(KEY)   // the key travels in the header only
  })

  it('goes to the console address by default', async () => {
    delete process.env.PANAMA_CONSOLE_URL
    await remote.call('get_shot', { shot: 'corrosion-001' })   // fetch is the mock: nothing leaves this process
    expect(sent().url).toBe('https://panama-console.beinghuman.studio/api/mcp')
  })

  it('reads an SSE answer (a `data:` line) the way check does', async () => {
    fetchMock.mockImplementation(async () => new Response(`event: message\ndata: ${rpcText(JSON.stringify({ shot: 'corrosion-001', stage: 'plates' }))}\n\n`, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
    expect(await remote.call('get_shot', { shot: 'corrosion-001' })).toEqual({ shot: 'corrosion-001', stage: 'plates' })
  })

  it('does not follow a redirect, and says where it pointed without sending the key there', async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 302, headers: { Location: 'https://evil.test.invalid/steal?x=1' } }))
    const e = await failureOf(remote.call('list_shots', {}))
    expect(e.message).toMatch(/redirected to evil\.test\.invalid; not followed/)
    expect(e.message).not.toContain('steal')
    expect(fetchMock).toHaveBeenCalledTimes(1)   // no second request, to anywhere
    expect(sent().url).toBe(URL_OK); expect(sent().init.redirect).toBe('manual')
    for (const status of [301, 303, 307, 308]) {
      fetchMock.mockClear(); fetchMock.mockImplementation(async () => new Response(null, { status, headers: { Location: 'https://evil.test.invalid/' } }))
      await expect(remote.call('get_shot', { shot: 'a' })).rejects.toThrow(/not followed/)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
  })

  it('needs https: http is refused before any request, except for 127.0.0.1 and localhost', async () => {
    for (const u of ['http://console.test.invalid/api/mcp', 'http://127.0.0.1.evil.test.invalid/api/mcp', 'ftp://console.test.invalid/', 'ws://127.0.0.1/', 'not a url', '//console.test.invalid/api/mcp']) {
      process.env.PANAMA_CONSOLE_URL = u
      await expect(remote.call('list_shots', {})).rejects.toThrow(/https|Not a URL/)
    }
    expect(fetchMock).not.toHaveBeenCalled()
    for (const u of ['http://127.0.0.1:9100/api/mcp', 'http://localhost:9100/api/mcp', URL_OK]) {
      process.env.PANAMA_CONSOLE_URL = u
      await remote.call('list_shots', {})
    }
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('needs a key, and says so before any request', async () => {
    delete process.env.PANAMA_CONSOLE_KEY
    await expect(remote.call('list_shots', {})).rejects.toThrow(/No console key/)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('the key never comes back', () => {
  const none = (e: Error) => { expect(e.message).not.toContain(KEY); expect(JSON.stringify(e)).not.toContain(KEY); expect(String(e.stack)).not.toContain(KEY) }

  it('is not in the error of a refusal, a bad key, a role, a server error, a JSON-RPC error, a tool error or a network failure, even when the server echoes it', async () => {
    const cases: [string, () => Promise<Response>][] = [
      ['HTTP 401', async () => new Response(`unauthorized ${KEY}`, { status: 401 })],
      ['HTTP 403', async () => new Response(`forbidden ${KEY}`, { status: 403 })],
      ['HTTP 500', async () => new Response(`boom Bearer ${KEY}`, { status: 500 })],
      ['JSON-RPC error', async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: `bad ${KEY}` } }), { status: 200 })],
      ['isError', async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: `no such shot ${KEY}` }] } }), { status: 200 })],
      ['not JSON', async () => new Response(`<html>${KEY}</html>`, { status: 200 })],
      ['no content', async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }), { status: 200 })],
      ['text that is not JSON', async () => new Response(rpcText(`plain words ${KEY}`), { status: 200 })],
      ['network', async () => { throw new Error(`connect failed, sent Authorization: Bearer ${KEY}`) }],
    ]
    for (const [_name, make] of cases) {
      fetchMock.mockImplementation(make)
      none(await failureOf(remote.call('get_shot', { shot: 'corrosion-001' })))
    }
    none(await failureOf(remote.call('set_shot_stage', {})))
    none(await failureOf(remote.call('list_shots', { limit: 999 })))
  })

  it('says what went wrong in words a person can act on', async () => {
    fetchMock.mockImplementation(async () => new Response('', { status: 401 }))
    await expect(remote.call('list_shots', {})).rejects.toThrow(/refused the key \(401\)/)
    fetchMock.mockImplementation(async () => new Response('', { status: 403 }))
    await expect(remote.call('list_shots', {})).rejects.toThrow(/role may not call list_shots \(403\)/)
    fetchMock.mockImplementation(async () => { throw new Error('The operation was aborted due to timeout') })
    await expect(remote.call('list_shots', {})).rejects.toThrow(/Could not reach the console: .*timeout/)
  })

  it('is not in a result either, if the console were to echo it', async () => {
    fetchMock.mockImplementation(async () => answer({ shot: 'corrosion-001', note: `key ${KEY}`, nested: { auth: `Bearer ${KEY}` } }))
    const out = await remote.call('get_shot', { shot: 'corrosion-001' })
    expect(JSON.stringify(out)).not.toContain(KEY)
    expect(out).toMatchObject({ shot: 'corrosion-001', note: 'key [key]' })
  })

  it('is not in status() beyond its last four characters, and call() does not change that', async () => {
    await remote.call('list_shots', {})
    const s = remote.status()
    expect(JSON.stringify(s)).not.toContain(KEY)
    expect(s.key_hint).toBe(`••••${KEY.slice(-4)}`)
  })
})

describe('listShots: all pages in one call', () => {
  const shots = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `shot-${String(i).padStart(3, '0')}` }))
  /** A console with `n` shots that answers { shots, total, offset, limit } for each page asked, and records the pages asked. */
  const console_ = (n: number, shape: 'object' | 'array' | 'no-total' = 'object') => {
    const all = shots(n), asked: { offset: number; limit: number }[] = []
    fetchMock.mockImplementation(async (_u: string, init: RequestInit) => {
      const a = JSON.parse(String(init.body)).params.arguments as { offset?: number; limit?: number }
      const offset = a.offset ?? 0, limit = a.limit ?? 50
      asked.push({ offset, limit })
      const page = all.slice(offset, offset + limit)
      return answer(shape === 'array' ? page : shape === 'no-total' ? { shots: page } : { shots: page, total: n, offset, limit })
    })
    return asked
  }

  it('without all, is one plain call', async () => {
    const asked = console_(450)
    const out = await remote.listShots({ limit: 10, offset: 20 }) as { shots: unknown[] }
    expect(asked).toEqual([{ offset: 20, limit: 10 }]); expect(out.shots).toHaveLength(10)
  })

  it('with all, loops offset by 200 until total and returns every shot once, in order', async () => {
    const asked = console_(450)
    const out = await remote.listShots({ all: true }) as { shots: { id: string }[]; total: number; returned: number; pages: number }
    expect(asked).toEqual([{ offset: 0, limit: 200 }, { offset: 200, limit: 200 }, { offset: 400, limit: 200 }])
    expect(out.shots.map((s) => s.id)).toEqual(shots(450).map((s) => s.id))
    expect(out).toMatchObject({ total: 450, returned: 450, pages: 3 })
    expect(out).not.toHaveProperty('offset'); expect(out).not.toHaveProperty('limit')
  })

  it('stops at total when the last page is full, and never sends all to the console', async () => {
    const asked = console_(400)
    const out = await remote.listShots({ all: true, filter: 'corr' }) as { returned: number }
    expect(asked).toHaveLength(2); expect(out.returned).toBe(400)
    for (const i of [0, 1]) expect(sent(i).body.params.arguments).toEqual({ filter: 'corr', limit: 200, offset: i * 200 })
  })

  it('takes limit as the page size and offset as where to start', async () => {
    const asked = console_(95)
    const out = await remote.listShots({ all: true, limit: 40, offset: 10 }) as { shots: unknown[]; total: number }
    expect(asked).toEqual([{ offset: 10, limit: 40 }, { offset: 50, limit: 40 }, { offset: 90, limit: 40 }])
    expect(out.shots).toHaveLength(85); expect(out.total).toBe(95)
  })

  it('stops on a short page when the console gives no total, and reads a bare array', async () => {
    console_(250, 'no-total')
    expect(await remote.listShots({ all: true })).toMatchObject({ returned: 250, total: 250, pages: 2 })
    fetchMock.mockReset(); console_(250, 'array')
    expect(await remote.listShots({ all: true })).toMatchObject({ shots: expect.any(Array), returned: 250, pages: 2 })
  })

  it('returns an empty list for no shots, and stops on an empty page', async () => {
    console_(0)
    expect(await remote.listShots({ all: true })).toMatchObject({ shots: [], returned: 0, pages: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('cannot loop for ever: a console that ignores offset is cut off and says so', async () => {
    fetchMock.mockImplementation(async () => answer({ shots: shots(200) }))
    const out = await remote.listShots({ all: true }) as { pages: number; truncated?: boolean }
    expect(out.pages).toBe(100); expect(out.truncated).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(100)
  })

  it('says so, rather than guess, when the answer has no list to page through', async () => {
    fetchMock.mockImplementation(async () => answer({ message: 'hello' }))
    await expect(remote.listShots({ all: true })).rejects.toThrow(/no list I can page/)
  })

  it('checks its arguments like call does', async () => {
    for (const a of [{ all: 'yes' }, { all: true, limit: 500 }, { all: true, offset: -1 }, { all: true, filter: 'x'.repeat(65) }, { all: true, stage: 'done' }] as unknown[]) await expect(remote.listShots(a as never)).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
