import { describe, expect, it } from 'vitest'
import * as runflows from '../src/runflows.js'

const PATH = 'canalv2-v022/cgi-072/cgi-072__main.json'
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })

describe('references are not graphs', () => {
  it('toFiles drops <shot>/references/*.json, keeps the graph beside them', () => {
    const f = runflows.toFiles(['v020/creature-266/creature-266__main.json', 'v020/creature-266/references/creature-266_alt1_editorial_reference.json'])
    expect(f.map((x) => x.path)).toEqual(['v020/creature-266/creature-266__main.json'])
  })
})

describe('postPrompt: a /prompt request that times out may still have queued', () => {
  it('adopts the pod\'s own queued prompt instead of failing (so a retry cannot queue it twice)', async () => {
    let posts = 0
    const fetchFn = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/prompt') && init?.method === 'POST') { posts++; throw new Error('The operation was aborted due to timeout') }
      if (url.endsWith('/queue')) return json({ queue_running: [[1, 'p-running', {}, { pod_manager: { workflow: 'other.json' } }, []]], queue_pending: [[2, 'p-mine', {}, { pod_manager: { workflow: PATH } }, []]] })
      throw new Error(`unexpected ${url}`)
    }) as unknown as typeof fetch
    const r = await runflows.postPrompt(fetchFn, 'http://pod', {}, PATH, 50)
    expect(posts).toBe(1); expect(r.status).toBe(200); expect(r.body).toEqual({ prompt_id: 'p-mine', adopted: true })
  })
  it('still fails when the pod\'s queue has no prompt of this run', async () => {
    const fetchFn = (async (url: string) => { if (url.endsWith('/queue')) return json({ queue_running: [], queue_pending: [] }); throw new Error('The operation was aborted due to timeout') }) as unknown as typeof fetch
    await expect(runflows.postPrompt(fetchFn, 'http://pod', {}, PATH, 50)).rejects.toThrow(/timeout/)
  }, 20000)
  it('another error is not swallowed', async () => {
    const fetchFn = (async () => { throw new Error('fetch failed') }) as unknown as typeof fetch
    await expect(runflows.postPrompt(fetchFn, 'http://pod', {}, PATH, 50)).rejects.toThrow(/fetch failed/)
  })
})

describe('ignoredOutputs: an accepted prompt can still drop outputs', () => {
  it('names the node, the problem and how many were dropped; empty when nothing was', () => {
    const body = { prompt_id: 'x', node_errors: { '15': { class_type: 'FrameInterpolationModelLoader', errors: [{ message: 'Value not in list', details: "model_name: 'rife_v4.26.safetensors' not in []" }] }, '8': { class_type: 'FrameInterpolationModelLoader', errors: [] } } }
    const t = runflows.ignoredOutputs(body)
    expect(t).toContain('ignored 2 output(s)'); expect(t).toContain('node 15 (FrameInterpolationModelLoader)'); expect(t).toContain('rife_v4.26.safetensors')
    expect(runflows.ignoredOutputs({ prompt_id: 'x', node_errors: {} })).toBe('')
  })
})
