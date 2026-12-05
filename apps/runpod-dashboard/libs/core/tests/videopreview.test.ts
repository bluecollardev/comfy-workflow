import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import * as vp from '../src/videopreview.js'

let calls: string[][]
beforeEach(async () => { process.env.VIDEO_PREVIEWS_DIR = await mkdtemp(join(tmpdir(), 'vp-')); calls = [] })
const deps = (code = 0, path: string | null = '/bin/ffmpeg'): vp.Deps => ({
  source: async (u) => ({ input: ['-i', u], stamp: u }),
  ffmpeg: async () => ({ path }),
  run: async (_b, args) => { calls.push(args); if (code === 0) await writeFile(args[args.length - 1], 'mp4'); return { code, stderr: code ? 'x\nbad input' : '' } },
})
describe('videopreview', () => {
  it('makes an H.264 faststart copy, then serves it from the cache', async () => {
    const a = await vp.make('s3file://v/k', { stamp: '1' }, deps())
    expect(a).toMatchObject({ ok: true, cached: false, url: `localfile://v/${a.name}` })
    expect(calls[0]).toContain('+faststart'); expect(calls[0]).toContain('libx264')
    const b = await vp.make('s3file://v/k', { stamp: '1' }, deps())
    expect(b.cached).toBe(true); expect(calls).toHaveLength(1)
    expect((await vp.make('s3file://v/k', { stamp: '2' }, deps())).name).not.toBe(a.name)
    expect(await readFile((await vp.resolveFile(`/${a.name}`) as any).path, 'utf8')).toBe('mp4')
  })
  it('says so without ffmpeg and reports its last error line', async () => {
    await expect(vp.make('u', {}, deps(0, null))).rejects.toThrow(/ffmpeg is not installed/)
    await expect(vp.make('u2', {}, deps(1))).rejects.toThrow(/bad input/)
  })
  it('refuses foreign addresses and names outside its folder', async () => {
    await expect(vp.sourceOf('https://example.com/view')).rejects.toThrow()
    await expect(vp.sourceOf('file:///etc/passwd')).rejects.toThrow()
    expect((await vp.resolveFile('/../x.mp4')).ok).toBe(false)
  })
})
