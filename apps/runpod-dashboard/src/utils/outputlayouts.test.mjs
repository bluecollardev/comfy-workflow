// Output layout adapters: `<element>/L|R|proxy` is one element. `npm run dpx:test`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { placeOf, normalizeRuns, mergeElementRuns, layoutVideo, reviewSlotVideo, namesAnotherSlot } from './outputlayouts.js'
import { withEyeSlots } from './eyeroles.js'
import { galleryTiles, kindOf } from './outputs.js'

const E = 'canalv2-production/canalv2-v020/archival-083/main_main'
const file = (sub, filename, o = {}) => ({ filename, subfolder: sub, type: 'output', kind: kindOf(filename), ...o })
const frames = (eye, from, to, prefix = '') => Array.from({ length: to - from + 1 }, (_, i) => file(`${prefix}${E}/${eye}`, `clip_MAIN_${eye}_4k.${String(from + i).padStart(4, '0')}.dpx`))
const run = (id, files, o = {}) => ({ prompt_id: id, started_at: '2026-12-06T10:00:00', files, ...o })

test('placeOf: a part folder under an element, in either spelling; any other folder is left alone', () => {
  assert.deepEqual(placeOf(`${E}/L`), { element: E, role: 'left', layout: 'eye-folders' })
  assert.deepEqual(placeOf(`workspace/comfy-shared/output/${E}/proxy`), { element: E, role: null, layout: 'eye-folders' })
  for (const x of [E, 'L', '', 'deliver/archival-083/v001']) assert.equal(placeOf(x), null)
})

test('the volume runs of L, R and proxy become one run; the same frames from the saved record are counted once', () => {
  const runs = normalizeRuns([
    run('saved', [...frames('L', 2, 4, 'workspace/comfy-shared/output/'), ...frames('R', 2, 4, 'workspace/comfy-shared/output/')], { workflow: 'g.json', source: 'saved' }),
    run('volL', frames('L', 0, 4), { source: 'volume', folder: `${E}/L`, started_at: '2026-12-06T13:00:00' }),
    run('volR', frames('R', 0, 4), { source: 'volume', folder: `${E}/R` }),
    run('volP', [file(`${E}/proxy`, 'clip_MAIN_SBS_proxy.mp4', { bytes: 9 })], { source: 'volume', folder: `${E}/proxy` }),
    run('other', [file('deliver/x/v001', 'a.mov')]),
  ])
  const out = mergeElementRuns(runs)
  assert.deepEqual(out.map((r) => r.prompt_id), ['saved', 'other'])
  assert.equal(out[0].files.length, 11); assert.equal(out[0].started_at, '2026-12-06T13:00:00')

  const tiles = withEyeSlots(galleryTiles(out[0].files))
  assert.deepEqual(tiles.filter((x) => x.kind === 'eyecard').map((x) => x.eye), ['left', 'right'])   // one element, both eyes filled
  assert.deepEqual(tiles.filter((x) => x.kind === 'eyeslot').map((x) => x.eye), ['overall', 'sbs'])
  assert.equal(tiles.find((x) => x.kind === 'eyeslot' && x.eye === 'sbs').sub, E)
})

test('layoutVideo: the element\'s own video for the eye, never an empty file, .mp4 before .mov', () => {
  const p = `${E}/proxy`
  const files = [file(p, 'clip_SBS.mov', { bytes: 60 }), file(p, 'clip_SBS.mp4', { bytes: 0 })]
  assert.equal(layoutVideo(files, E, 'sbs'), null)   // the MP4 was written empty: the ProRes beside it cannot be drawn, so the slot says so
  assert.equal(layoutVideo([files[0]], E, 'sbs').filename, 'clip_SBS.mov')
  assert.equal(layoutVideo([...files, file(p, 'b_SBS.mp4', { bytes: 3 })], E, 'sbs').filename, 'b_SBS.mp4')
  assert.equal(layoutVideo(files, E, 'left'), null); assert.equal(layoutVideo(files, 'another/element', 'sbs'), null)
})

test('reviewSlotVideo: the newest version with an mp4 on the volume; a ProRes-only or local-only one is passed over', () => {
  const d = (version, files, remote = true) => ({ shot: 'enhance-141', version, files, exists_remote: remote })
  const v = reviewSlotVideo([d('v002', ['a_L.mov', 'a_L.mp4']), d('v010', ['a_L.mov']), d('v003', ['a_L.mp4'], false), d('v001', ['a_L.mp4'])])
  assert.deepEqual([v.subfolder, v.filename, v.version], ['deliver/enhance-141/v002', 'a_L.mp4', 'v002'])
  assert.equal(reviewSlotVideo([]), null)
})
test('namesAnotherSlot: an eye or side-by-side name is never the Overall video too', () => {
  assert.equal(namesAnotherSlot('shot_SBS_proxy.mov'), true)
  assert.equal(namesAnotherSlot('shot_L.mp4'), true)
  assert.equal(namesAnotherSlot('shot_preview.mp4'), false)
})
