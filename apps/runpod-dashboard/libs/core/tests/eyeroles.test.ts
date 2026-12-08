import { describe, expect, it } from 'vitest'
import { EYE_TOKENS, eyeRoleOf, eyeStemOf } from '../src/eyeroles.js'
// @ts-expect-error the page's JS mirror
import * as page from '../../../src/utils/eyeroles.js'

describe('eye roles (ADR-058)', () => {
  it('reads the role from a whole token', () => {
    for (const n of ['clip_LEFT.0001.dpx', 'clip_L.0001.dpx', 'clip.L.0001.dpx', 'clip_LE', 'clip-left']) expect(eyeRoleOf(n)).toBe('left')
    for (const n of ['clip_RIGHT.0001.dpx', 'clip_R', 'clip.R.0001.dpx', 'clip_RE', 'clip_right']) expect(eyeRoleOf(n)).toBe('right')
    for (const n of ['clip_OVERALL', 'clip_STEREO.0001.dpx', 'clip_COMBINED', 'clip_PACK']) expect(eyeRoleOf(n)).toBe('overall')
    for (const n of ['clip_sbs', 'clip_SIDEBYSIDE.0001.dpx', 'clip_LR']) expect(eyeRoleOf(n)).toBe('sbs')
  })
  it('a name with no token is the left eye; a token inside a word is not a token', () => {
    expect(eyeRoleOf('delivery_v008_clip.0001.dpx')).toBe('left')
    expect(eyeRoleOf('RELEASE_REVIEW')).toBe('left')
    expect(eyeRoleOf('PACKAGE_x')).toBe('left')
    expect(eyeRoleOf('leftover_r2')).toBe('left')
  })
  it('side by side wins over overall, overall over a left or right token', () => { expect(eyeRoleOf('clip_SBS_L')).toBe('sbs'); expect(eyeRoleOf('clip_PACK_L')).toBe('overall') })
  it('the stem drops the token so the three slots share it', () => {
    expect(eyeStemOf('clip_v8_L')).toBe('clip_v8')
    expect(eyeStemOf('clip_v8_R')).toBe('clip_v8')
    expect(eyeStemOf('clip_v8_SBS')).toBe('clip_v8')
    expect(eyeStemOf('clip_v8')).toBe('clip_v8')
  })
  it('the page mirror has the same table and answers', () => {
    expect(page.EYE_TOKENS).toEqual(EYE_TOKENS)
    for (const n of ['a_L', 'a_R', 'a_SBS', 'a', 'a.RE.x']) { expect(page.eyeRoleOf(n)).toBe(eyeRoleOf(n)); expect(page.eyeStemOf(n)).toBe(eyeStemOf(n)) }
  })
})

describe('frames named by number only take their eye from the folder (nf-v030: <shot>/LEFT, <shot>/RIGHT)', () => {
  it('fills Left Eye and Right Eye of one element and offers each eye its frames', async () => {
    // @ts-expect-error the page's module has no types
    const { withEyeSlots } = await import('../../../src/utils/eyeroles.js')
    const tile = (eye: string) => ({ key: eye, kind: 'dpx', name: '######.dpx', frames: [{ filename: '135308.dpx' }, { filename: '135309.dpx' }], file: { subfolder: `nf-v030-production/nf-41/${eye}`, filename: '135308.dpx' } })
    const out = withEyeSlots([tile('LEFT'), tile('RIGHT')]) as { kind: string; eye?: string; slot?: { key: string } }[]
    expect(out.filter((t) => t.kind === 'eyecard').map((t) => [t.eye, t.slot?.key])).toEqual([['left', 'LEFT'], ['right', 'RIGHT']])
    expect(out.filter((t) => t.kind === 'eyeframe').map((t) => t.eye)).toEqual(['left', 'right'])
  })
})
