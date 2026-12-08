import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import * as mounts from '../src/mounts.js'
import * as podpull from '../src/podpull.js'
import * as volumeround from '../src/volumeround.js'
import * as empty from '../src/emptyfiles.js'
import { scratch } from './helpers.js'

// Empty output files (docs/ADR-088): listed, removed only on a yes, one exact key each, never a locked shot. No volume: the listing and aws are faked.
const K = (name: string, bytes = 0) => ({ key: `comfy-shared/output/${name}`, bytes })
let listing: { key: string; bytes: number }[] = []
const ran: string[][] = []
const aws = (async (args: string[]) => { ran.push(args); return { code: 0, stdout: '', stderr: '' } }) as never

beforeEach(() => {
  const dir = scratch(); process.env.HISTORY_FILE = join(dir, 'history.jsonl'); ran.length = 0
  vi.spyOn(volumeround, 'listPrefix').mockImplementation(async () => listing)
  vi.spyOn(podpull, 's3ReadAccess').mockResolvedValue({ ok: true, id: 'i', secret: 's', endpoint: 'e', bucket: 'b', region: 'r' })
  const cfg = mounts.defaults(); cfg.network_volume_id = 'vol'; mounts.save(cfg)
  listing = [K('nf/nf-45/LEFT/1.dpx'), K('nf/nf-45/LEFT/2.dpx', 100), K('x/cgi-042/1.dpx'), { key: 'comfy-shared/models/a.safetensors', bytes: 0 }, K('nf/nf-45/')]
})
afterEach(() => vi.restoreAllMocks())

describe('empty files', () => {
  it('lists only empty output files and leaves locked shots out', async () => {
    expect(await empty.find()).toEqual({ volume_id: 'vol', files: ['comfy-shared/output/nf/nf-45/LEFT/1.dpx'], locked: 1, truncated: false })
  })
  it('removes nothing without a yes', async () => {
    await expect(empty.remove('vol', [listing[0].key])).rejects.toThrow(/needs a yes/)
    expect(ran).toHaveLength(0)
  })
  it('removes only what is still listed as empty, one key at a time', async () => {
    const asked = [listing[0].key, listing[1].key, listing[2].key, listing[3].key]
    expect(await empty.remove('vol', asked, { confirmed: true }, { aws })).toEqual({ removed: 1, skipped: 3, failed: [] })
    expect(ran.map((a) => a.slice(0, 3))).toEqual([['s3', 'rm', 's3://b/comfy-shared/output/nf/nf-45/LEFT/1.dpx']])
    expect(ran[0]).not.toContain('--recursive')
  })
})
