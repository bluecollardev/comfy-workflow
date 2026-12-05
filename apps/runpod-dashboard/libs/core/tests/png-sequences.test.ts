import { afterEach, describe, expect, it } from 'vitest'
import * as autogenerate from '../src/autogenerate.js'
import * as renders from '../src/renders.js'

// The qc72 graphs write PNG sequences (OCIOWrite still_format png): the review-video step reads them too. Nothing reaches a pod or S3.
const files = (folder: string, stem: string, ns: number[], ext: string, modified = '2026-12-05T10:30:00Z') => ({ folder, files: ns.map((n) => ({ filename: `${stem}.${String(n).padStart(5, '0')}.${ext}`, modified })) })
afterEach(() => autogenerate.setDeps(null))

describe('Generate Outputs finds PNG sequences', () => {
  it('a finished PNG sequence is offered, marked png; a DPX one stays unmarked; a single PNG (a still, a poster) is not a sequence', async () => {
    autogenerate.setDeps({ volumeListing: async () => [
      files('canalv2-v020/archival-083/main_main/L', 'archival-083_MAIN_L_4k', [0, 1, 2, 3], 'png'),
      files('canalv2-v020/archival-083/dpx', 'archival-083_MAIN_D', [0, 1, 2], 'dpx'),
      files('canalv2-v020/archival-101/still', 'archival-101_still', [0], 'png'),
    ] })
    const r = await autogenerate.newVolumeSequences('archival-083', Date.parse('2026-12-05T10:00:00Z'))
    expect(r.sequences).toEqual([
      { dir: 'canalv2-v020/archival-083/main_main/L', name: 'archival-083_MAIN_L_4k', first: 0, last: 3, frames: 4, pad: 5, ext: 'png' },
      { dir: 'canalv2-v020/archival-083/dpx', name: 'archival-083_MAIN_D', first: 0, last: 2, frames: 3, pad: 5 },
    ])
    expect((await autogenerate.newVolumeSequences('archival-101', 0)).sequences).toEqual([])
  })
  it('a PNG sequence with gaps is incomplete, like a DPX one', async () => {
    autogenerate.setDeps({ volumeListing: async () => [files('archival-083/L', 'archival-083_L', [0, 1, 3], 'png')] })
    const r = await autogenerate.newVolumeSequences('archival-083', 0); expect(r.sequences).toEqual([]); expect(r.skipped[0].reason).toMatch(/incomplete: 1 gap/)
  })
})

describe('renders read PNG frames', () => {
  const S = { dir: 'a/L', name: 'archival-083_MAIN_L_4k', first: 0, last: 3, frames: 4, pad: 5 }
  it('ext png is accepted, anything else but dpx is refused', () => {
    expect(renders.validateSequence({ ...S, ext: 'png' }).ext).toBe('png'); expect(renders.validateSequence({ ...S, ext: 'dpx' }).ext).toBeUndefined(); expect(() => renders.validateSequence({ ...S, ext: 'exr' })).toThrow(/ext is dpx or png/)
  })
  it('ffmpeg is given the .png frames, and the probe looks for them', () => {
    const a = renders.ffmpegArgs({ ...S, ext: 'png' }, 1280, { outputDir: '/o' }); expect(a[a.indexOf('-i') + 1]).toBe('/o/a/L/archival-083_MAIN_L_4k.%05d.png')
    expect(renders.ffmpegArgs(S, 1280, { outputDir: '/o' })[renders.ffmpegArgs(S, 1280, { outputDir: '/o' }).indexOf('-i') + 1]).toMatch(/%05d\.dpx$/)
    expect(renders.probeScript({ ...S, ext: 'png' }, 1280, '/o')).toMatch(/-name 'archival-083_MAIN_L_4k\.\*\.png'/)
    const p = renders.parseProbe(['F 100 1700000000.0 archival-083_MAIN_L_4k.00000.png', 'F 100 1700000000.0 archival-083_MAIN_L_4k.00001.png', 'F 100 1700000000.0 archival-083_MAIN_L_4k.00002.png', 'F 100 1700000000.0 archival-083_MAIN_L_4k.00003.png', 'F 100 1700000000.0 archival-083_MAIN_L_4k.00004.dpx'], { ...S, ext: 'png' })
    expect(p.complete).toBe(true); expect(p.odd).toBe(1); expect(p.header).toBeNull()   // a PNG has no DPX header: colour is never read from it
  })
  it('a review of PNG frames with no stated colour is refused (colour.md: stated, never guessed)', () => {
    expect(renders.colourRefusal(null)).toMatch(/cannot be stated/)
  })
})
