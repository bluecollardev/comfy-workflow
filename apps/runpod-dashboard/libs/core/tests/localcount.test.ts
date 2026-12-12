import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { countLocal, excludesOf, globToRegExp } from '../src/localcount.js'
import * as sync from '../src/sync.js'

// The fake listings carry 2099 as when the target's files were written: the files these tests make on this PC are new, and a small file of the same size written here after the target's copy is sent again (docs/ADR-081 amendment 2026-12-13); these tests are about the size.

describe('counting a push over S3 on this PC (ADR-080)', () => {
  it('counts files and bytes, leaves out what the command excludes and skips links', async () => {
    const d = mkdtempSync(join(tmpdir(), 'lc-')); mkdirSync(join(d, 'a/logs'), { recursive: true }); mkdirSync(join(d, '.git'))
    writeFileSync(join(d, 'x.dpx'), '12345'); writeFileSync(join(d, 'a/y.exr'), '123'); writeFileSync(join(d, 'a/logs/z.txt'), 'zz'); writeFileSync(join(d, '.DS_Store'), 'q'); writeFileSync(join(d, '.git/h'), 'q'); writeFileSync(join(d, 'a/c.pyc'), 'q')
    symlinkSync(join(d, 'x.dpx'), join(d, 'link'))
    const cmd = sync.s3Cmd(d + '/', { id: 'v', datacenter: 'EU-RO-1' }, '/workspace/project/', { exclude: ['/skipme/'] })
    expect(await countLocal(d, excludesOf(cmd))).toEqual({ total_files: 2, total_bytes: 8, scanned_files: 6 })
  })
  it('a glob: * crosses slashes, ? is one character', () => { expect(globToRegExp('*/logs/*').test('a/b/logs/z')).toBe(true); expect(globToRegExp('a?c').test('abc')).toBe(true); expect(globToRegExp('a.c').test('abc')).toBe(false) })
})

describe('a storage as the target of a push from this PC (ADR-080)', () => {
  it('s3Cmd with a storage: its endpoint, its bucket, its directory in front of the key', () => {
    const c = sync.s3Cmd('/l/', { id: 'bkt', datacenter: 'eu-central-1', endpoint: 'https://s3.wasabisys.com/', prefix: 'Brynley/', storage_id: 'wasabi' }, '/workspace/project/')
    expect(c[c.indexOf('--endpoint-url') + 1]).toBe('https://s3.wasabisys.com/'); expect(c[c.indexOf('--region') + 1]).toBe('eu-central-1'); expect(c.slice(-2)).toEqual(['/l/', 's3://bkt/Brynley/project/'])
  })
  it('its own keys, never RunPod\'s, and no shell profile', () => {
    const e = sync.storageProcessEnv({ AWS_ACCESS_KEY_ID: 'w', AWS_SECRET_ACCESS_KEY: 'x' }, { PATH: '/bin', AWS_PROFILE: 'p', AWS_SESSION_TOKEN: 't' })
    expect(e).toMatchObject({ PATH: '/bin', AWS_ACCESS_KEY_ID: 'w', AWS_SECRET_ACCESS_KEY: 'x' }); expect(e.AWS_PROFILE).toBeUndefined(); expect(e.AWS_SESSION_TOKEN).toBeUndefined()
  })
})

describe('the total follows aws when the count was short (ADR-080)', () => {
  it('aws\'s "Completed X/~Y" carries its own estimate, and the tally passes it on as step_total_bytes (the largest seen)', async () => {
    const { classify, RunMeter, stepMeter } = await import('../src/syncrun.js')
    expect(classify('Completed 1.0 GiB/~4.0 GiB (30.0 MiB/s) with ~5 file(s) remaining')).toMatchObject({ kind: 'progress', bytes: 1024 ** 3, total_bytes: 4 * 1024 ** 3 })
    const sent: { kind: string; step_total_bytes?: number }[] = [], m = stepMeter('plates', new RunMeter(), (e) => sent.push(e), (() => { let t = 0; return () => (t += 1000) })())
    m.line('Completed 1.0 GiB/~4.0 GiB (30.0 MiB/s) with ~5 file(s) remaining'); m.line('Completed 2.0 GiB/~6.0 GiB (30.0 MiB/s) with ~9 file(s) remaining'); m.line('Completed 3.0 GiB/~5.0 GiB (30.0 MiB/s) with ~3 file(s) remaining'); m.finish()
    expect(sent.filter((e) => e.kind === 'progress').map((e) => e.step_total_bytes)).toEqual([4 * 1024 ** 3, 6 * 1024 ** 3, 6 * 1024 ** 3, 6 * 1024 ** 3])
  })
})

describe('a push over S3 skips what is already on the target (ADR-081)', () => {
  it('parseLs: size and key below the prefix, a key with spaces, other prefixes and noise left out', async () => {
    const { parseLs } = await import('../src/s3skip.js')
    const m = parseLs(['2099-01-01 00:00:00   13667731 project/a b.exr', '2099-01-01 00:00:00          0 project/dir/', '2026-12-05 08:53:05        12 other/x', 'PRE project/', ''], 'project/')
    expect([...m]).toEqual([['a b.exr', 13667731], ['dir/', 0]])
  })
  it('plan: same size is skipped; per file only when it saves a tenth of the bytes and few are left; else the folder goes whole', async () => {
    const { plan } = await import('../src/s3skip.js')
    const local = [{ rel: 'a', size: 100 }, { rel: 'b', size: 100 }, { rel: 'c', size: 100 }, { rel: 'd', size: 100 }]
    const p = plan(local, new Map([['a', 100], ['b', 100], ['c', 5]]))
    expect(p).toMatchObject({ skipped: 2, skipped_bytes: 200, total_bytes: 400, per_file: true }); expect(p.send.map((f) => f.rel)).toEqual(['c', 'd'])   // c is there at another size: sent again
    expect(plan(local, new Map()).per_file).toBe(false)                         // nothing there: one recursive copy
    expect(plan([{ rel: 'a', size: 1000 }, { rel: 'b', size: 1 }], new Map([['b', 1]])).per_file).toBe(false)   // what is there is under a tenth of the bytes
    expect(plan(local, new Map([['a', 100]]), 2).per_file).toBe(false)           // too many left to send file by file
    expect(plan(local, new Map(local.map((f) => [f.rel, f.size]))).send).toEqual([])   // all there: nothing to send, still per file
  })
  it('s3Plan: the counts are what is left to send, over the listing aws gives; a failed listing sends everything and says so; replace does not list', async () => {
    const { s3Plan } = await import('../src/syncrun.js')
    const d = mkdtempSync(join(tmpdir(), 'sk-')); for (const [n, c] of [['a.dpx', '1234'], ['b.dpx', '12345678'], ['c.dpx', '1']]) writeFileSync(join(d, n), c)
    const step = { key: 'project', local: d + '/', remote: '/workspace/project/' } as never, tr = { kind: 's3', reason: '', volume: { id: 'vol1', datacenter: 'EU-RO-1', name: 'v' } } as never
    const ctl = new AbortController(), req = { pod_id: 'volume:vol1', direction: 'push' } as never
    const ls = (lines: string[], code = 0) => async (_c: string[], on: (l: string) => void) => { lines.forEach(on); return code }
    const got = await s3Plan(req, tr, step, '/workspace', [], ctl.signal, ls(['2099-01-01 00:00:00          4 project/a.dpx', '2099-01-01 00:00:00          8 project/b.dpx']), {})
    expect(got.counts).toEqual({ total_files: 1, total_bytes: 1, scanned_files: 3 }); expect(got.skip?.skipped).toBe(2)
    const bad = await s3Plan(req, tr, step, '/workspace', [], ctl.signal, ls(['boom'], 255), {})
    expect(bad.counts.total_files).toBe(3); expect(bad.note).toMatch(/could not be listed/)
    const empty = await s3Plan(req, tr, step, '/workspace', [], ctl.signal, ls([], 1), {})   // an empty prefix: aws says 1 with nothing
    expect(empty.note).toBeUndefined(); expect(empty.counts.total_files).toBe(3)
    let listed = false
    const rep = await s3Plan({ ...req, existing: 'replace' } as never, tr, step, '/workspace', [], ctl.signal, async () => { listed = true; return 0 }, {})
    expect(listed).toBe(false); expect(rep.counts.total_files).toBe(3)
  })
})
