import { describe, expect, it } from 'vitest'
import * as nodecheck from '../src/nodecheck.js'

// A graph against the pod's own node list (GET /object_info), before it is queued.
const info: nodecheck.ObjectInfo = {
  BincStereoFromDepthFill: { input: { required: {
    image: ['IMAGE'], depth: ['IMAGE'], convergence: ['FLOAT', { default: 0.35 }], first_frame: ['INT', { default: 0 }],
    resample: [['bicubic', 'bicubic_neighbour_limit']], eye_mode: [['symmetric', 'right_only']],
  } } },
  LoadImage: { input: { required: { image: [['a.png', 'b.png']] }, optional: { upload: ['IMAGEUPLOAD'] } } },
  Flag: { input: { required: { on: ['BOOLEAN'], note: ['STRING'] } } },
  NewCombo: { input: { required: { mode: ['COMBO', { options: ['x', 'y'] }] } } },
}
const node = (class_type: string, inputs: Record<string, unknown>) => ({ class_type, inputs })

describe('nodecheck.check', () => {
  it('a graph that fits gives no issues; links and a combo value in the list are fine', () => {
    const api = { 1: node('LoadImage', { image: 'a.png' }), 2: node('BincStereoFromDepthFill', { image: ['1', 0], depth: ['1', 0], convergence: 0.5, first_frame: 0, resample: 'bicubic', eye_mode: 'symmetric' }) }
    expect(nodecheck.check(api, info)).toEqual([])
    expect(nodecheck.describe([])).toBe('')
  })

  it('a node type the pod does not have is an error that names the node', () => {
    const issues = nodecheck.check({ 7: node('BincNFConvert', {}) }, info)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ severity: 'error', kind: 'missing_type', node_id: '7', class_type: 'BincNFConvert' })
    const why = nodecheck.describe(issues)
    expect(why).toContain('(node 7, BincNFConvert)')
    expect(why).toMatch(/not installed on this pod/)
    expect(why).toMatch(/Not retried/)
  })

  it('the shifted-widget case: text in an INT input (BincStereoFromDepthFill first_frame = bicubic_neighbour_limit) is an error with the likely cause', () => {
    const api = { 42: node('BincStereoFromDepthFill', { image: ['1', 0], depth: ['1', 0], convergence: 0.35, first_frame: 'bicubic_neighbour_limit', resample: 'bicubic', eye_mode: 'symmetric' }) }
    const issues = nodecheck.check(api, info)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ severity: 'error', kind: 'bad_value', node_id: '42', input: 'first_frame', value: 'bicubic_neighbour_limit' })
    expect(issues[0].text).toContain("input first_frame is 'bicubic_neighbour_limit', but it must be a whole number")
    const why = nodecheck.describe(issues)
    expect(why).toContain('(node 42, BincStereoFromDepthFill)')
    expect(why).toMatch(/NEWER version of the node pack/)
  })

  it('numbers given as numeric strings fit; 1.5 does not fit an INT; true/false text fits a BOOLEAN', () => {
    const ok = { 1: node('BincStereoFromDepthFill', { image: ['1', 0], depth: ['1', 0], convergence: '0.4', first_frame: '12', resample: 'bicubic', eye_mode: 'symmetric' }), 2: node('Flag', { on: 'true', note: 'x' }) }
    expect(nodecheck.check(ok, info)).toEqual([])
    const bad = { 1: node('BincStereoFromDepthFill', { image: ['1', 0], depth: ['1', 0], convergence: 'wide', first_frame: 1.5, resample: 'bicubic', eye_mode: 'symmetric' }), 2: node('Flag', { on: 'maybe', note: 'x' }) }
    expect(nodecheck.check(bad, info).map((i) => `${i.node_id}:${i.input}`).sort()).toEqual(['1:convergence', '1:first_frame', '2:on'])
  })

  it('a value the pod does not list for a combo is only a warning (both list forms), and a warning alone never stops a run', () => {
    const issues = nodecheck.check({ 1: node('LoadImage', { image: 'missing.png' }), 2: node('NewCombo', { mode: 'z' }) }, info)
    expect(issues.map((i) => [i.kind, i.severity, i.node_id])).toEqual([['not_in_list', 'warning', '1'], ['not_in_list', 'warning', '2']])
    expect(nodecheck.describe(issues)).toBe('')
  })

  it('a required widget with no value is an error; a missing link input or an optional one is not judged', () => {
    const issues = nodecheck.check({ 1: node('BincStereoFromDepthFill', { image: ['1', 0], depth: ['1', 0], convergence: 0.3, resample: 'bicubic', eye_mode: 'symmetric' }), 2: node('LoadImage', { image: 'a.png' }) }, info)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ kind: 'missing_input', node_id: '1', input: 'first_frame' })
  })

  it('describe lists at most 8 problems and counts the rest', () => {
    const api: Record<string, unknown> = {}
    for (let k = 0; k < 11; k++) api[String(k)] = node('Nope', {})
    const why = nodecheck.describe(nodecheck.check(api, info))
    expect(why).toContain('11 problems')
    expect(why).toContain('and 3 more')
  })
})
