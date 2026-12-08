// ADR-090: videos from number-named stereo frames (<shot>/LEFT/135308.dpx), side by side, and what a graph states about colour.
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as ag from '../src/autogenerate.js'
import * as renders from '../src/renders.js'
import * as outputsources from '../src/outputsources.js'
import * as mounts from '../src/mounts.js'

const parts = { left: 'left', right: 'right', proxy: null }
const cand = (dir: string, over: Partial<ag.Candidate> = {}): ag.Candidate => ({ key: `${dir}/`, dir, stem: '', shot: '', gaps: 0, count: 8, first: 135308, last: 135315, pad: 6, oldest: 10, newest: 20, weights: false, ...over })
const pair = () => [cand('nf-v030/nf-41/LEFT'), cand('nf-v030/nf-41/RIGHT', { newest: 30 })]

describe('number-named frames in eye folders', () => {
  it('are named after the shot and the eye, with both side-by-side videos for a complete pair', () => {
    const got = ag.eyeSequences(pair(), parts, 'both')
    expect(got.map((c) => c.stem)).toEqual(['nf-41_LEFT', 'nf-41_RIGHT', 'nf-41_SBS', 'nf-41_SBS_full'])
    expect(got.every((c) => c.bare)).toBe(true)
    expect(got[2]).toMatchObject({ dir: 'nf-v030/nf-41/LEFT', right_dir: 'nf-v030/nf-41/RIGHT', sbs: 'review', newest: 30 })
  })
  it('follow the setting, and unequal or gapped eyes never make a side by side', () => {
    expect(ag.eyeSequences(pair(), parts, 'off').map((c) => c.stem)).toEqual(['nf-41_LEFT', 'nf-41_RIGHT'])
    expect(ag.eyeSequences(pair(), parts, 'full').map((c) => c.stem)).toContain('nf-41_SBS_full')
    for (const bad of [{ count: 7 }, { gaps: 1 }, { last: 135314 }]) expect(ag.eyeSequences([pair()[0], { ...pair()[1], ...bad }], parts, 'both')).toHaveLength(2)
  })
  it('stay unnamed outside an eye folder', () => { expect(ag.eyeSequences([cand('x/nf-41/other')], parts, 'both')[0].stem).toBe('') })
  it('the default is off: side-by-side videos are made only when chosen', () => { expect(mounts.RENDER_DEFAULT.sbs).toBe('off'); expect(() => mounts.validateRender({ ...mounts.RENDER_DEFAULT, sbs: 'x' as never })).toThrow(/render\.sbs/) })
})

describe('what a graph states about colour', () => {
  it('is the output colour space of its OCIO sequence writers; a graph without one states none', () => {
    const w = (kind: string, mode = 0) => ({ type: 'OCIOWrite', mode, widgets_values: ['none', 'ACEScg', 'Gamma 2.4 Encoded Rec.709', kind] })
    expect(outputsources.graphColourOf(JSON.stringify({ nodes: [w('sequence'), w('video')] }))).toBe('Gamma 2.4 Encoded Rec.709')
    expect(outputsources.graphColourOf(JSON.stringify({ nodes: [w('sequence', 4), { type: 'BincWritePlateDPXChunk', widgets_values: [] }] }))).toBe('')
  })
})

const FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0
describe('ffmpeg on number-named frames', () => {
  it('reads them, and joins two eyes side by side with every frame', () => {
    if (!FFMPEG) return
    const root = mkdtempSync(join(tmpdir(), 'sbs-'))
    for (const eye of ['LEFT', 'RIGHT']) { mkdirSync(join(root, 'nf-41', eye), { recursive: true }); expect(spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=24', '-frames:v', '4', '-pix_fmt', 'rgb48be', '-start_number', '135308', join(root, 'nf-41', eye, '%06d.dpx')]).status).toBe(0) }
    const base = { dir: 'nf-41/LEFT', first: 135308, last: 135311, frames: 4, pad: 6, bare: true }
    for (const [s, width] of [[{ ...base, name: 'nf-41_LEFT' }, 64], [{ ...base, name: 'nf-41_SBS_full', right_dir: 'nf-41/RIGHT', sbs: 'full' }, 128], [{ ...base, name: 'nf-41_SBS', right_dir: 'nf-41/RIGHT', sbs: 'review' }, 3840]] as const) {
      const final = join(root, `${s.name}.mp4`), args = renders.ffmpegArgs(renders.validateSequence(s), 'source', { outputDir: root, final, codec: 'h264', quality: 'review' })
      const run = spawnSync(args[0], args.slice(1)); expect(String(run.stderr)).not.toMatch(/Error/i); expect(run.status).toBe(0)
      const probe = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=width,nb_read_frames', '-of', 'csv=p=0', '-f', 'mp4', '-i', `${final}.part`])
      expect(String(probe.stdout).trim()).toBe(`${width},4`)
    }
    rmSync(root, { recursive: true, force: true })
  }, 60_000)
})
