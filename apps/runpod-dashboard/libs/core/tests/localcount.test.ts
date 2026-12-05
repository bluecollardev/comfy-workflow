import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { countLocal, excludesOf, globToRegExp } from '../src/localcount.js'
import * as sync from '../src/sync.js'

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
