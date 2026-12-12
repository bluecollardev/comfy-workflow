import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as mounts from '../src/mounts.js'
import * as storage from '../src/storage.js'
import * as syncrun from '../src/syncrun.js'

// From this PC straight to a storage (docs/ADR-080), skipping what is already there (docs/ADR-081): the run's commands, with a fake aws.
let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'syncstorage-')); process.env.STORAGE_ADAPTERS_FILE = join(dir, 'storage-adapters.json'); process.env.SYNC_RULES_FILE = join(dir, 'sync-rules.json'); process.env.POD_MANAGER_CONFIG_DIR = dir })
afterEach(() => { delete process.env.STORAGE_ADAPTERS_FILE; delete process.env.SYNC_RULES_FILE; rmSync(dir, { recursive: true, force: true }) })

const tree = () => {
  const p = join(dir, 'proj'); mkdirSync(join(p, 'shots'), { recursive: true })
  for (const [n, c] of [['a.dpx', '1234'], ['shots/b.dpx', '12345678'], ['shots/c.dpx', '1'], ['shots/d.dpx', '12']]) writeFileSync(join(p, n), c)
  return p
}
const setup = async () => {
  await storage.save({ id: 'wasabi', bucket: 'bkt', region: 'eu-central-1', prefix: 'Brynley', access_key_id: 'WASABIKEY12345678', secret_access_key: 'wasabisecretwasabisecret1234', enabled: true })
  const cfg = mounts.defaults(); cfg.folders.project = tree(); cfg.sync_folders = { project: true, 'comfy-shared': false }; mounts.save(cfg)
}
const exec = (listing: string[], seen: string[][]): syncrun.Exec => async (cmd, onLine) => {
  seen.push(cmd)
  if (cmd[2] === 'ls') { listing.forEach(onLine); return 0 }
  if (cmd[2] === 'cp') { onLine(`upload: ${cmd[cmd.length - 2]} to ${cmd[cmd.length - 1]}`); return 0 }
  return 0
}

// The fake listings carry 2099 as when the target's files were written: the files these tests make on this PC are new, and a small file of the same size written here after the target's copy is sent again (docs/ADR-081 amendment 2026-12-13); these tests are about the size.

describe('a push from this PC to a storage', () => {
  it('lists the target, sends only what is not there at the same size, file by file, with the storage\'s endpoint, bucket and directory', async () => {
    await setup()
    const seen: string[][] = [], ev: syncrun.SyncEvent[] = []
    const listing = ['2099-01-01 00:00:00          4 Brynley/project/a.dpx', '2099-01-01 00:00:00          8 Brynley/project/shots/b.dpx', '2099-01-01 00:00:00          9 Brynley/project/shots/c.dpx']   // c is there at another size
    const r = await syncrun.run({ pod_id: 'storage:wasabi', direction: 'push', only: ['project'] }, (e) => ev.push(e), new AbortController().signal, undefined, exec(listing, seen))
    expect(r).toMatchObject({ failed: 0, cancelled: false })
    const ls = seen.find((c) => c[2] === 'ls')!
    expect(ls).toContain('s3://bkt/Brynley/project/'); expect(ls[ls.indexOf('--endpoint-url') + 1]).toBe('https://s3.eu-central-1.wasabisys.com'); expect(ls).toContain('--recursive')
    const cps = seen.filter((c) => c[2] === 'cp')
    expect(cps.map((c) => c[c.length - 1]).sort()).toEqual(['s3://bkt/Brynley/project/shots/c.dpx', 's3://bkt/Brynley/project/shots/d.dpx'])
    expect(cps.every((c) => !c.includes('--recursive'))).toBe(true)
    expect(ev.filter((e) => e.kind === 'totals').at(-1)).toMatchObject({ total_files: 2, total_bytes: 3 })
    expect(ev.some((e) => e.kind === 'line' && /already there/.test(e.text ?? ''))).toBe(true)
  })
  it('with nothing there it is one recursive copy, as before', async () => {
    await setup()
    const seen: string[][] = []
    await syncrun.run({ pod_id: 'storage:wasabi', direction: 'push', only: ['project'] }, () => {}, new AbortController().signal, undefined, exec([], seen))
    const cps = seen.filter((c) => c[2] === 'cp'); expect(cps).toHaveLength(1); expect(cps[0]).toContain('--recursive'); expect(cps[0].slice(-1)[0]).toBe('s3://bkt/Brynley/project/')
  })
  it('every folder is read at once and says what it found; the run total grows as each plan arrives and ends as the sum (ADR-081)', async () => {
    await setup()
    const extra = join(dir, 'extra'); mkdirSync(extra, { recursive: true }); writeFileSync(join(extra, 'x.bin'), '123456'); writeFileSync(join(extra, 'y.bin'), '1')
    const cfg = mounts.load(); cfg.custom = [{ name: 'extras', local: extra, mode: 'rw' } as never]; cfg.sync_folders = { project: true, 'comfy-shared': false, extras: true }; mounts.save(cfg)
    const ev: syncrun.SyncEvent[] = [], seen: string[][] = []
    await syncrun.run({ pod_id: 'storage:wasabi', direction: 'push' }, (e) => ev.push(e), new AbortController().signal, undefined, exec([], seen))
    const says = ev.filter((e) => e.kind === 'listing' && e.text).map((e) => `${e.key}: ${e.text}`)
    expect(says.some((t) => /^project: project: 4 file\(s\) to send/.test(t))).toBe(true); expect(says.some((t) => /^extras: extras: 2 file\(s\) to send/.test(t))).toBe(true); expect(says.some((t) => /Reading extras on this PC: 2 file\(s\)/.test(t))).toBe(true)
    const totals = ev.filter((e) => e.kind === 'totals'); expect(totals.at(-1)).toMatchObject({ total_files: 6, total_bytes: 22 })
    const order = ev.filter((e) => e.kind === 'step').map((e) => e.key); expect(order).toEqual(['project', 'extras'])
  })
  it('a storage takes a push only', async () => {
    await setup()
    await expect(syncrun.run({ pod_id: 'storage:wasabi', direction: 'pull' }, () => {}, new AbortController().signal, undefined, exec([], []))).rejects.toThrow(/push of the mapped folders/)
  })

  it('when the whole-tree listing fails, lists only the folders this PC has, one level at a time, and still skips what is there', async () => {
    await setup()
    const seen: string[][] = []
    const ex: syncrun.Exec = async (cmd, onLine, _s, _e) => {
      seen.push(cmd)
      if (cmd[2] === 'ls' && cmd.includes('--recursive')) return 255
      if (cmd[2] === 'ls') { const u = cmd[3]; if (u.endsWith('/shots/')) { onLine('2099-01-01 00:00:00          8 b.dpx'); onLine('                           PRE sub/') } else onLine('2099-01-01 00:00:00          4 a.dpx'); return 0 }
      if (cmd[2] === 'cp') { onLine(`upload: ${cmd[cmd.length - 2]} to ${cmd[cmd.length - 1]}`); return 0 }
      return 0
    }
    const ev: syncrun.SyncEvent[] = []
    const r = await syncrun.run({ pod_id: 'storage:wasabi', direction: 'push', only: ['project'] }, (e) => ev.push(e), new AbortController().signal, undefined, ex)
    expect(r).toMatchObject({ failed: 0 })
    expect(seen.filter((c) => c[2] === 'ls' && !c.includes('--recursive')).map((c) => c[3]).sort()).toEqual(['s3://bkt/Brynley/project/', 's3://bkt/Brynley/project/shots/'])
    expect(seen.filter((c) => c[2] === 'cp').map((c) => c[c.length - 1]).sort()).toEqual(['s3://bkt/Brynley/project/shots/c.dpx', 's3://bkt/Brynley/project/shots/d.dpx'])
  })
})
