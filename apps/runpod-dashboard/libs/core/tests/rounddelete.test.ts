import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import * as pods from '../src/pods.js'
import * as history from '../src/history.js'
import * as podrounds from '../src/podrounds.js'
import * as podnames from '../src/podnames.js'
import { scratch } from './helpers.js'

beforeEach(() => {
  const dir = scratch()
  for (const [k, f] of [['POD_ROUNDS_FILE', 'pod-rounds.json'], ['POD_SHOTS_FILE', 'pod-shots.json'], ['ROUND_NAMES_FILE', 'round-names.json'], ['POD_NAMES_FILE', 'pod-names.json'], ['HISTORY_FILE', 'history.jsonl'], ['POD_CONFIGS_FILE', 'pod-configs.json'], ['POD_MODELS_FILE', 'pod-models.json']]) process.env[k] = join(dir, f)
  delete process.env.RUNPOD_DRY_RUN
  process.env.POD_LOGS_OFF = '1'
})
afterEach(() => { delete process.env.POD_LOGS_OFF })

/** A RunPod that holds stopped pods; `refuse` makes it turn a terminate down. */
function runpod(names: Record<string, string>, refuse = false) {
  const left = new Map(Object.entries(names)), mutations: string[] = []
  const raw = (id: string) => ({ id, name: left.get(id)!, desiredStatus: 'EXITED' })
  const fetchFn = (async (_u: string, init: RequestInit) => {
    const q = JSON.parse(String(init.body)).query as string, id = /podId: "([^"]+)"/.exec(q)?.[1] ?? ''
    const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
    if (q.startsWith('mutation')) { mutations.push(q); if (refuse) return answer({ errors: [{ message: 'no can do' }] }); left.delete(id); return answer({ data: { podTerminate: null } }) }
    if (q.includes('myPods')) return answer({ data: { myself: { pods: [...left.keys()].map(raw) } } })
    return answer({ data: { pod: left.has(id) ? raw(id) : null } })
  }) as unknown as typeof fetch
  return { client: { apiKey: 'k', fetchFn }, mutations }
}
const rounds = async (c: ReturnType<typeof runpod>['client']) => (await pods.list(c)).map((p) => p.round ?? null)

describe('deleting a round', () => {
  it('a queue pod whose round comes from its name alone stays out after the round is deleted, and nothing on RunPod is touched', async () => {
    const rp = runpod({ a: 'queue-canalv2-qc72-v002-1', b: 'queue-canalv2-qc72-v002-2', c: 'queue-other-1' })
    expect(await rounds(rp.client)).toEqual(['canalv2-qc72-v002', 'canalv2-qc72-v002', 'other'])
    expect(await pods.deleteRound('canalv2-qc72-v002', rp.client)).toEqual({ round: 'canalv2-qc72-v002', pods_released: 2 })
    expect(await rounds(rp.client)).toEqual([null, null, 'other'])
    expect(rp.mutations).toEqual([])
  })
  it('a pod in the map and named by the queue does not fall back into the round; putting it in a round again works', async () => {
    const rp = runpod({ a: 'queue-r1-1' })
    podrounds.set('a', 'r1')
    await pods.deleteRound('r1', rp.client)
    expect(await rounds(rp.client)).toEqual([null])
    await pods.setRound('a', 'r1', rp.client)
    expect(await rounds(rp.client)).toEqual(['r1'])
    await pods.setRound('a', '', rp.client)   // "No round" from the card or a drag
    expect(await rounds(rp.client)).toEqual([null])
  })
  it('two rounds deleted within five minutes are two History lines, and neither reads as a deleted pod', async () => {
    const rp = runpod({})
    await pods.deleteRound('one', rp.client); await pods.deleteRound('two', rp.client)
    await pods.list(rp.client)   // observe
    expect(history.list({ kind: 'pod' }).map((e: any) => [e.action, e.name])).toEqual([['moved', 'two'], ['moved', 'one']])
  })
})
describe('deleting a pod RunPod refuses', () => {
  it('keeps what this app knows about it and says so in the History', async () => {
    const rp = runpod({ a: 'queue-r1-1' }, true)
    podrounds.set('a', 'mine'); podnames.set('a', 'my name')
    await expect(pods.remove('a', rp.client)).rejects.toThrow(/no can do/)
    expect(podrounds.get('a')).toBe('mine'); expect(podnames.get('a')).toBe('my name')
    expect(history.list({ kind: 'change' })[0]).toMatchObject({ area: 'pod', action: 'delete failed', what: 'my name', detail: 'pod a: no can do' })
    expect(history.list({ kind: 'pod' })).toEqual([])
  })
})
