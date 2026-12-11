import { describe, expect, it } from 'vitest'
import * as gc from '../src/graphchunks.js'
import * as outputsources from '../src/outputsources.js'
import * as preflight from '../src/preflight.js'
import { isOcio, ocioKind } from '../src/ocionodes.js'

// The v051 pack carries its own copies of the two nodes the Manager reads by type (CanalV2_v051_OCIORead, CanalV2_v051_OCIOWrite). The widgets are
// the same and in the same order up to the ones the Manager touches (read from the v050a graphs on the volume, 2026-12-12), so the rule is: a graph with
// the versioned names behaves exactly like the same graph with the plain names. These tests rename the nodes of the existing fixtures and compare.

/** The same graph, its two OCIO nodes under the versioned class names. */
const versioned = <T>(x: T, prefix = 'CanalV2_v051_'): T => JSON.parse(JSON.stringify(x).replaceAll('"OCIORead"', `"${prefix}OCIORead"`).replaceAll('"OCIOWrite"', `"${prefix}OCIOWrite"`))

const ui = (first = 88, last = 720) => ({ nodes: [
  { id: 1, type: 'OCIORead', widgets_values: ['/x/clip.mp4', 'video', 'a', 'b', true, first, last, 0, 'error', 'hold', 23.976] },
  { id: 2, type: 'ImageScale', widgets_values: ['bicubic', 3840, 2160, 'disabled'] },
  { id: 14, type: 'OCIOWrite', widgets_values: ['none', 'g', 'g', 'sequence', 'dpx', 'prores_4444', '16', 'zip', false, 1, last - first + 1, 0, 1, false, false, 'delivery_v008/CLIP', 'CLIP', false] },
] })
// the input names of CanalV2_v051_OCIOWrite as the v050a carter-reframe API graph lists them
const WRITE_INPUTS = { profile: 'none', input_colorspace: 'g', output_colorspace: 'g', container: 'sequence', still_format: 'dpx', video_codec: 'prores_4444', bit_depth: '16', compression: 'zip', auto_range: false, first_frame: 1, last_frame: 633, start_number: 0, source_start: 1, raw_data: false, colorspace_in_name: false, output_folder: 'output/canalv2/v050a/carter-reframe/LEFT', filename: 'carter' }
const api = () => ({
  1: { class_type: 'OCIORead', inputs: { source: '/x/clip.mov', frame_mode: 'video', input_colorspace: 'a', output_colorspace: 'b', raw_data: false, start_frame: 88, end_frame: 720, frame_shift: 0, missing_frames: 'error', edge_mode: 'hold' } },
  2: { class_type: 'ImageScaleBy', inputs: { image: ['1', 0], upscale_method: 'bicubic', scale_by: 2 } },
  14: { class_type: 'OCIOWrite', inputs: { ...WRITE_INPUTS, images: ['2', 0] } },
})

describe('ocioKind and isOcio', () => {
  it('know the plain nodes and the CanalV2_vNNN[a]_ copies of them', () => {
    expect(ocioKind('OCIORead')).toBe('OCIORead'); expect(ocioKind('OCIOWrite')).toBe('OCIOWrite')
    expect(ocioKind('CanalV2_v051_OCIORead')).toBe('OCIORead'); expect(ocioKind('CanalV2_v051_OCIOWrite')).toBe('OCIOWrite')
    expect(ocioKind('CanalV2_v051a_OCIOWrite')).toBe('OCIOWrite')   // a re-cut with a letter
    expect(ocioKind('CanalV2_v9_OCIORead')).toBe('OCIORead')
    expect(isOcio('CanalV2_v051_OCIOWrite', 'OCIOWrite')).toBe(true); expect(isOcio('CanalV2_v051_OCIOWrite', 'OCIORead')).toBe(false)
  })
  it('refuse anything else: another pack with the same tail could have another layout', () => {
    for (const t of ['CanalV2_OCIOWrite', 'OtherPack_v051_OCIOWrite', 'CanalV2_v051_OCIOWriteX', 'canalv2_v051_OCIOWrite', 'CanalV2_v051_OCIOColorSpace', 'OCIOColorSpace', 'XOCIOWrite', 'CanalV2_v_OCIOWrite', '', undefined, null, 5]) expect(ocioKind(t)).toBeNull()
  })
})

describe('a graph with the versioned names is read and narrowed exactly like the plain one', () => {
  it('describeGraph (the Workflows panel format): the same window and numbering', () => {
    expect(gc.describeGraph(versioned(ui()))).toEqual(gc.describeGraph(ui()))
    expect(gc.describeGraph(versioned(ui(), 'CanalV2_v051a_'))).toEqual(gc.describeGraph(ui()))
  })
  it('narrowGraph: every chunk edits the same widgets', () => {
    const win = gc.describeGraph(ui()), chunks = gc.planGraphChunks(win, 50, 8)
    for (const c of chunks) expect(gc.narrowGraph(versioned(ui()), c)).toEqual(versioned(gc.narrowGraph(ui(), c)))
  })
  it('still refuses what it refused: auto_range on, and two writers it cannot window', () => {
    const g = versioned(ui()); (g.nodes[2].widgets_values as unknown[])[8] = true
    expect(() => gc.describeGraph(g)).toThrow(/auto_range/)
    const h = versioned(ui()); h.nodes.pop()
    expect(() => gc.describeGraph(h)).toThrow(/exactly one/)
  })
  it('narrowApi (the API format) edits first_frame, last_frame and start_number by name', () => {
    const win = gc.describeGraph(ui()), chunks = gc.planGraphChunks(win, 50, 8)
    for (const c of [chunks[0], chunks[1], chunks[12]]) expect(gc.narrowApi(versioned(api()), c)).toEqual(versioned(gc.narrowApi(api(), c)))
    const n = gc.narrowApi(versioned(api()), chunks[1]) as ReturnType<typeof api>
    expect(Object.keys(n)).toEqual(['1', '2', '14']); expect(n[14].class_type).toBe('CanalV2_v051_OCIOWrite')
  })
  it('apiGroups: the same groups', () => {
    expect(gc.apiGroups(versioned(api())).map((g) => ({ ...g }))).toEqual(gc.apiGroups(api()).map((g) => ({ ...g })))
  })
  it('does not take another pack\'s node with the same tail for one of ours', () => {
    expect(() => gc.describeGraph(versioned(ui(), 'OtherPack_v051_'))).toThrow(/exactly one/)
  })
})

describe('the colour a graph states and the folders its writers use', () => {
  it('graphColourOf reads the output colour space of a versioned sequence writer', () => {
    const g = (t: string) => JSON.stringify({ nodes: [{ id: 14, type: t, mode: 0, widgets_values: ['none', 'g', 'Gamma 2.6 P3-D65 - Display', 'sequence', 'dpx'] }] })
    expect(outputsources.graphColourOf(g('OCIOWrite'))).toBe('Gamma 2.6 P3-D65 - Display')
    expect(outputsources.graphColourOf(g('CanalV2_v051_OCIOWrite'))).toBe('Gamma 2.6 P3-D65 - Display')
    expect(outputsources.graphColourOf(g('OtherPack_v051_OCIOWrite'))).toBe('')
  })
  it('targetsOf finds the folder a versioned writer fills, in an API graph', () => {
    const plain = preflight.targetsOf(JSON.stringify(api())), v = preflight.targetsOf(JSON.stringify(versioned(api())))
    expect(plain.writers.length).toBe(1)
    expect(v.writers.map((w) => ({ folder: w.folder, mode: w.mode, match: String(w.match) }))).toEqual(plain.writers.map((w) => ({ folder: w.folder, mode: w.mode, match: String(w.match) })))
    expect(v.writers[0].node).toBe('CanalV2_v051_OCIOWrite')
  })
  it('targetsOf reads a versioned writer of the Workflows panel format by the names it carries', () => {
    const names = Object.keys(WRITE_INPUTS), values = Object.values(WRITE_INPUTS)
    const gui = (t: string) => JSON.stringify({ nodes: [{ id: 14, type: t, mode: 0, inputs: names.map((name) => ({ name, widget: { name } })), widgets_values: values }] })
    const plain = preflight.targetsOf(gui('OCIOWrite')), v = preflight.targetsOf(gui('CanalV2_v051_OCIOWrite'))
    expect(plain.writers.length).toBe(1)
    expect(v.writers.map((w) => w.folder)).toEqual(plain.writers.map((w) => w.folder))
  })
})
