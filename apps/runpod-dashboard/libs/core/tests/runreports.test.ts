import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as history from '../src/history.js'
import * as mounts from '../src/mounts.js'
import * as publish from '../src/publish.js'
import * as queue from '../src/queue.js'
import * as analysis from '../src/runanalysis.js'
import * as runbatch from '../src/runbatch.js'
import * as runflows from '../src/runflows.js'
import * as reports from '../src/runreports.js'
import { scratch } from './helpers.js'

// Run reports, the pod run analysis and the batch summary (docs/ADR-092). Fakes for every outside effect: no pod, no volume, no Slack.
const HOOK = 'https://hooks.slack.com/services/T000/B000/abcdefSECRET'
let dir: string, posted: string[]
beforeEach(() => {
  dir = scratch(); posted = []
  process.env.HISTORY_FILE = join(dir, 'history.jsonl'); process.env.QUEUE_FILE = join(dir, 'queue.json'); process.env.DRY_PODS_FILE = join(dir, 'dry-pods.json')
  process.env.SETTINGS_ENV_FILE = join(dir, 'settings.env'); process.env.PUBLISH_SLACK_HOST_ALLOW = 'hooks.slack.com'
  delete process.env.PUBLISH_SLACK_WEBHOOK_URL; delete process.env.RUN_ANALYSIS_DIR
  const cfg = mounts.defaults(); cfg.dry_run = false; mounts.save(cfg); queue.forget()
  publish.setDeps({ fetch: (async (_u: string, init: { body: string }) => { posted.push(JSON.parse(init.body).text); return { ok: true, status: 200, text: async () => 'ok' } }) as never })
})
afterEach(async () => { await settle(); queue.stop(); queue.reset(); queue.forget(); analysis.setDeps(null); publish.reset(); delete process.env.PUBLISH_SLACK_WEBHOOK_URL })

const settle = async () => { await analysis.settled(); await reports.settled(); await runbatch.settled() }
const slack = async (auto?: boolean) => publish.setSettings({ slack: { enabled: true, webhook_url: HOOK, ...(auto === undefined ? {} : { reports_auto: auto }) } } as never)

const SHOTS = ['sh-001', 'sh-002', 'sh-003']
const graphsOf = (round: string, shots = SHOTS) => ({ graphs: shots.map((s) => ({ shot: s, name: `${s}.json`, path: `/workspace/comfy-shared/workflows/rounds/${round}/${s}.json` })), linked: 3 })
const FRAMES_EXIST = 'node 12 (BH_SaveDPX): frames exist in /workspace/comfy-shared/output/demo/sh-002/LEFT, this writer never overwrites'

/** Pods that are there and ready, a pull that ends when told, and run jobs the test ends by hand (each end also writes the pod run analysis, as runflows would). */
function world(o: { pods?: number; price?: number } = {}) {
  const price = o.price ?? 2
  const w = {
    pods: Array.from({ length: o.pods ?? 2 }, (_, i) => ({ id: `pod${i + 1}`, name: `pool-${i + 1}`, state: 'running' as const, price, gpu: 'RTX 4090' })),
    pull: 'done' as 'done' | 'failed', round: '',
    runs: new Map<string, { podId: string; paths: string[]; meta: { task_id: string; import_id: string }; state: runflows.RunJob['state']; err?: string; started: string }>(),
  }
  queue.configure({
    shotsOf: async () => SHOTS, planPull: async () => ({ price_per_hour: price, ceiling_minutes: 60, bytes: 1 }),
    volumePods: async () => w.pods, podReady: async () => ({ ready: true, price }), resumePod: async () => {}, ensureVolume: async () => {}, cardPrice: async () => price,
    createPod: async () => { throw new Error('no pod is created in this test') }, assignShot: () => {}, stopPod: async () => {}, autoSync: () => true,
    pull: async (r: string) => { w.round = r; return { id: `pj-${r}` } },
    pullJob: ((id: string) => ({ id, state: w.pull, files: 9, place: graphsOf(id.slice(3)), error: w.pull === 'failed' ? 'aws failed' : undefined })) as never,
    cancelPull: () => {},
    run: async (podId: string, paths: string[], x: { meta: { task_id: string; import_id: string } }) => { const id = `rj${w.runs.size + 1}`; w.runs.set(id, { podId, paths, meta: x.meta, state: 'running', started: new Date().toISOString() }); return { id } },
    runJob: ((id: string) => { const r = w.runs.get(id); return r ? jobOf(id, r) : null }) as never,
    cancelRun: (id: string) => { const r = w.runs.get(id); if (r) r.state = 'cancelled' },
  } as never)
  return w
}
type FakeRun = { podId: string; paths: string[]; state: runflows.RunJob['state']; err?: string; started: string }
const jobOf = (id: string, r: FakeRun): runflows.RunJob => ({
  id, pod_id: r.podId, pod_name: `pool-${r.podId.slice(3)}`, base_url: 'http://fake', state: r.state, started_at: r.started, ...(r.state === 'running' ? {} : { finished_at: new Date().toISOString() }),
  ok: r.state === 'done' ? r.paths.length : 0, failed: r.state === 'failed' ? 1 : 0,
  results: r.paths.map((p) => ({ path: p, state: r.state === 'running' ? 'running' : r.state === 'done' ? 'done' : 'failed', started_at: r.started, seconds: 120, ...(r.err ? { error: r.err, node: '12' } : {}), files: r.state === 'done' ? [{ filename: 'f_000001.dpx', subfolder: `demo/${p.slice(p.lastIndexOf('/') + 1, -5)}/LEFT`, type: 'output', kind: 'image', node: '12' }] : [] })) as never,
  log: r.err ? [{ ts: new Date().toISOString(), level: 'error', path: r.paths[0], text: r.err }] : [],
}) as runflows.RunJob

const importOf = (round: string) => queue.list().imports.find((i) => i.round === round)!
const until = async (ok: () => boolean) => { for (let n = 0; n < 40 && !ok(); n++) await queue.tick(); expect(ok()).toBe(true) }
/** End the run of a shot the way the app would: the job ends, its analysis is written, the queue reads it. */
async function endRun(w: ReturnType<typeof world>, shot: string, state: 'done' | 'failed', err?: string) {
  await until(() => [...w.runs.values()].some((r) => r.state === 'running' && r.paths[0].endsWith(`${shot}.json`)))
  const [id, r] = [...w.runs].find(([, x]) => x.state === 'running' && x.paths[0].endsWith(`${shot}.json`))!
  r.state = state; r.err = err
  await analysis.ended(jobOf(id, r), { meta: r.meta })
  await queue.tick()
}

describe('the pod run analysis', () => {
  const run = (state: FakeRun['state'], err?: string, paths = ['/workspace/comfy-shared/workflows/rounds/r/sh-002.json']) => jobOf('rjA', { podId: 'pod1', paths, state, err, started: '2026-12-08T01:00:00.000Z' })
  const listing = (keys: [string, number][]) => async () => keys.map(([key, bytes]) => ({ key: `comfy-shared/output/${key}`, bytes }))

  it('writes one file, rewritten at each run, with a failure in plain words, the folders and no secret', async () => {
    analysis.setDeps({ listVolume: listing([['demo/sh-002/LEFT/f_000001.dpx', 10], ['demo/sh-002/LEFT/f_000002.dpx', 0]]), volumeId: () => 'vol1', offline: () => false })
    history.record({ kind: 'pod', action: 'created', pod_id: 'pod1', name: 'pool-1', gpu: 'RTX 4090', cost_per_hr: 2 } as never)
    await analysis.ended(run('failed', `${FRAMES_EXIST} api_key=rpa_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456 https://user:pw@example.com/x?token=zzz`), { approved_by: 'Dana' })
    const text = analysis.current().text
    expect(analysis.current().path).toBe(join(dir, 'analysis', 'pod-run-analysis.md'))
    expect(text).toMatch(/outputs and analysis/)
    for (const h of ['## What we got', '## Inputs against outputs', '## Findings', '## Error log', '## Folder structure']) expect(text).toContain(h)
    expect(text).toContain('Output frames already exist')
    expect(text).toContain('Input files were not checked.')
    expect(text).toContain('Approved by | Dana')
    expect(text).toMatch(/LEFT\/\s+2 \.dpx\s+1\.\.2 .*<- 1 file is 0 bytes/)
    expect(text).toMatch(/RIGHT\/\s+MISSING/)
    expect(text).not.toMatch(/rpa_ABC|user:pw|token=zzz/)
    await analysis.ended(run('done'))
    expect(readdirSync(join(dir, 'analysis'))).toEqual(['pod-run-analysis.md'])
    expect(analysis.current().text).toContain('1 done, 0 failed')
    expect(analysis.current().text).toContain('Nothing in the records points to a problem.')
    expect(analysis.runs({ pod_id: 'pod1' })).toHaveLength(2)
    expect(analysis.runs({ pod_id: 'another' })).toEqual([])
    expect(analysis.get('rjA').text).toContain('outputs and analysis')
  })

  it('marks empty files only when there are errors, and says when the folders were not read', async () => {
    analysis.setDeps({ listVolume: listing([['demo/sh-002/LEFT/f_000001.dpx', 0]]), volumeId: () => 'vol1', offline: () => false })
    await analysis.ended(run('done'))
    expect(analysis.current().text).not.toMatch(/0 bytes|MISSING/)
    analysis.setDeps({ listVolume: async () => null })
    await analysis.ended(run('done'))
    expect(analysis.current().text).toContain('cannot be read over its S3 API')
    expect(analysis.current().text).toContain('(not listed)')
  })

  it('a cancelled run says what was never tried', async () => {
    const job = run('cancelled', undefined, ['/w/a.json', '/w/b.json'])
    job.results[0] = { path: '/w/a.json', state: 'skipped', started_at: job.started_at } as never
    job.results[1] = { path: '/w/b.json', state: 'skipped' } as never
    await analysis.ended(job)
    expect(analysis.current().text).toContain('**Not tried**')
    expect(analysis.current().text).toContain('Run, cancelled')
    expect(analysis.current().text).toContain('The records name no output folder for this run')
    expect(posted).toEqual([])
  })

  it('is written when a run started by Run Workflows ends (no-spend mode: the volume is not read)', async () => {
    const cfg = mounts.load(); cfg.dry_run = true; mounts.save(cfg)
    const j = await runflows.run('x', ['rounds/simulated-round/cgi-042/cgi-042-stereo-v01.json'], { pollMs: 5 })
    for (let n = 0; n < 200 && runflows.job(j.id)!.state === 'running'; n++) await new Promise((r) => setTimeout(r, 10))
    for (let n = 0; n < 200 && !analysis.runs().length; n++) await new Promise((r) => setTimeout(r, 10))
    expect(analysis.runs()[0]).toMatchObject({ job_id: j.id, state: 'done' })
    expect(analysis.current().text).toContain('cgi-042-stereo-v01')
  })

  it('has plain words for the usual failures', () => {
    expect(analysis.plainReason('Not enough free GPUs on the host')).toBe('No card was free')
    expect(analysis.plainReason('Your account balance is too low to rent this pod')).toMatch(/balance/)
    expect(analysis.plainReason('RAM guard: stopped at 97%')).toBe('Ran out of memory')
    expect(analysis.plainReason('something odd\nTraceback')).toBe('something odd')
  })
})

describe('the run report', () => {
  it('says what was asked and what happened, is kept in the History, and survives a purge; nothing is posted by default', async () => {
    await slack()
    expect((await publish.settings()).slack).toMatchObject({ reports_auto: false })
    const w = world()
    await queue.importRound('demo-round', { approved_by: 'Dana' })
    const id = importOf('demo-round').id
    expect(reports.get(id)).toMatchObject({ state: 'unfinished', approved_by: 'Dana' })
    await endRun(w, 'sh-001', 'done'); await endRun(w, 'sh-002', 'failed', FRAMES_EXIST)
    await until(() => [...w.runs.values()].some((r) => r.paths[0].endsWith('sh-003.json')))
    queue.cancelTask(queue.list().tasks.find((t) => t.shot === 'sh-003')!.id)
    await until(() => importOf('demo-round').state !== 'active')
    await settle()
    const r = reports.get(id)
    expect(r.counts).toMatchObject({ done: 1, failed: 1, stopped: 1 })
    expect(r.shots.find((s) => s.shot === 'sh-002')!.reason).toMatch(/frames already exist/)
    expect(r.pull!.state).toBe('done')
    expect(r.pods.map((p) => p.name)).toContain('pool-1')
    expect(posted).toEqual([])
    expect((history.list({ kind: 'change' }) as { action: string }[]).map((e) => e.action)).toEqual(expect.arrayContaining(['run report', 'batch summary', 'pod run analysed']))
    queue.purge({ confirmed: true })
    expect(queue.list().imports).toEqual([])
    expect(reports.get(id).counts).toMatchObject({ done: 1, failed: 1 })
    expect(reports.list()[0]).toMatchObject({ import_id: id, in_queue: false })
  })

  it('a pull that fails leaves every shot not started', async () => {
    const w = world(); w.pull = 'failed'
    await queue.importRound('demo-round', { approved_by: 'Dana' })
    await until(() => importOf('demo-round').state !== 'active')
    expect(reports.get(importOf('demo-round').id).counts).toMatchObject({ not_started: 3, failed: 0, done: 0 })
    expect(runbatch.get(importOf('demo-round').id).text).toContain('3 shots were not tried')
  })

  it('is sent by hand only with a yes for the text that was shown', async () => {
    const w = world(); w.pull = 'failed'
    await queue.importRound('demo <round> & co'.replace(/[^\w-]+/g, '-'), { approved_by: 'Dana <x> & y' })
    await until(() => queue.list().imports[0].state !== 'active')
    const id = queue.list().imports[0].id
    await expect(reports.send(id, {})).rejects.toThrow(/needs a yes/)
    expect((await reports.preview(id)).ready).toBe(false)
    await slack()
    const p = await reports.preview(id)
    expect(p.ready).toBe(true)
    expect(p.text).toContain('Dana &lt;x&gt; &amp; y')
    expect(p.text).not.toContain('SECRET')
    await expect(reports.send(id, { confirmed: true, digest: 'not-it' })).rejects.toThrow(/look at the preview again/)
    expect(posted).toEqual([])
    await reports.send(id, { confirmed: true, digest: p.digest, approved_by: 'Dana' })
    expect(posted).toEqual([p.text])
    expect(readFileSync(process.env.HISTORY_FILE!, 'utf8')).not.toContain('abcdefSECRET')
  })

  it('posts by itself when a round ends only after the setting is turned on', async () => {
    await slack(true)
    const w = world(); w.pull = 'failed'
    await queue.importRound('demo-round', { approved_by: 'Dana' })
    await until(() => importOf('demo-round').state !== 'active')
    await settle()
    expect(posted).toHaveLength(1)
    expect(posted[0]).toContain('*Run report* · demo-round')
  })
})

describe('the batch summary', () => {
  it('rolls the pod runs of rounds queued together into one document, in progress until all end', async () => {
    await slack(true)
    analysis.setDeps({ listVolume: async (_v, prefix) => [{ key: `${prefix}/LEFT/f_000001.dpx`, bytes: 5 }], volumeId: () => 'vol1', offline: () => false })
    const w = world({ pods: 4 })
    await queue.importRounds([{ round: 'demo-a', shots: ['sh-001', 'sh-002'] }, { round: 'demo-b', shots: ['sh-003'] }], { approved_by: 'Dana' })
    const [a, b] = queue.list().imports
    expect(a.batch_id).toBeTruthy(); expect(b.batch_id).toBe(a.batch_id)
    const id = a.batch_id!
    await endRun(w, 'sh-001', 'done')
    await settle()
    expect(existsSync(runbatch.file(id))).toBe(true)
    expect(readFileSync(runbatch.file(id), 'utf8')).toContain('(in progress)')
    expect(runbatch.get(id)).toMatchObject({ state: 'in progress', rounds: ['demo-a', 'demo-b'] })
    expect(runbatch.get(id).shots.find((s) => s.shot === 'sh-001')).toMatchObject({ outcome: 'done', job_id: expect.any(String) })
    await endRun(w, 'sh-002', 'failed', FRAMES_EXIST)
    await until(() => importOf('demo-a').state !== 'active')
    await settle()
    expect(posted).toEqual([])   // rounds queued together post once, when the last of them ends
    await endRun(w, 'sh-003', 'failed', FRAMES_EXIST)
    await until(() => importOf('demo-b').state !== 'active')
    await settle()
    const doc = runbatch.get(id), text = readFileSync(runbatch.file(id), 'utf8')
    expect(doc.state).toBe('finished')
    expect(text).not.toContain('in progress')
    for (const h of ['## What was asked', '## What we got', '## Inputs against outputs, all 3 shots', '## Findings', '## Time and cost', '## Error log', '## Folder structure']) expect(text).toContain(h)
    expect(text).toMatch(/2 shots failed this way: demo-a sh-002, demo-b sh-003/)
    for (const s of doc.shots) expect(text).toContain(s.job_id!)
    expect(readdirSync(join(dir, 'analysis')).filter((f) => f.startsWith('batch-'))).toHaveLength(1)
    expect(posted).toHaveLength(1)
    expect(posted[0]).toContain('*Batch summary* · demo-a, demo-b')
    expect(runbatch.list()).toMatchObject([{ batch_id: id, state: 'finished' }])
    const p = await runbatch.preview(id)
    await expect(runbatch.send(id, { confirmed: true, digest: 'x' })).rejects.toThrow(/preview again/)
    await runbatch.send(id, { confirmed: true, digest: p.digest })
    expect(posted).toHaveLength(2)
    queue.purge({ confirmed: true })
    expect(runbatch.get(id).rounds).toEqual(['demo-a', 'demo-b'])
  })

  const together = async (mode?: 'rounds' | 'both') => {
    await slack(true)
    if (mode) await publish.setSettings({ slack: { reports_batch: mode } } as never)
    const w = world(); w.pull = 'failed'
    await queue.importRounds([{ round: 'demo-a' }, { round: 'demo-b' }], { approved_by: 'Dana' })
    await until(() => queue.list().imports.every((i) => i.state !== 'active'))
    await settle()
    return posted.map((p) => `${/\*(Run report|Batch summary)\*/.exec(p)![1]} ${/· (demo-a, demo-b|demo-a|demo-b) ·/.exec(p)![1]}`)
  }
  it('rounds queued together post one batch summary unless set otherwise', async () => {
    expect((await publish.settings()).slack.reports_batch).toBe('summary')
    expect(await together()).toEqual(['Batch summary demo-a, demo-b'])
  })
  it('set to one report per round, each round posts its own and no summary', async () => {
    expect((await together('rounds')).sort()).toEqual(['Run report demo-a', 'Run report demo-b'])
  })
  it('set to both, the round reports and then the summary; an unknown choice is refused', async () => {
    const sent = await together('both')
    expect(sent).toHaveLength(3)
    expect(sent.at(-1)).toBe('Batch summary demo-a, demo-b')
    await expect(publish.setSettings({ slack: { reports_batch: 'all' } } as never)).rejects.toThrow(/reports_batch is one of/)
  })

  it('one import is a batch of its own, and nothing is posted with the setting off', async () => {
    await slack()
    const w = world()
    await queue.importRound('demo-round', { shots: ['sh-001'], approved_by: 'Dana' } as never)
    const id = importOf('demo-round').id
    expect(importOf('demo-round').batch_id).toBeUndefined()
    await until(() => w.runs.size > 0)
    expect(runbatch.get(id).state).toBe('in progress')
    expect(posted).toEqual([])
  })

  it('an unknown batch or report is refused', () => {
    expect(() => runbatch.get('nope')).toThrow(/No batch/)
    expect(() => reports.get('nope')).toThrow(/No run report/)
  })
})
