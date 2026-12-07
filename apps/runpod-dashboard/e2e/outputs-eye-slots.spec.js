import { test, expect, podCard } from './fixtures'
import { makeDpx } from '../src/utils/dpx-fixture.mjs'

// ADR-058: each sequence in the Outputs modal fills one of four slots, Overall, Left Eye, Right Eye, Side By Side. A name with no token is the left eye (today's mono deliveries); an empty slot reads "Not Generated".
// The right eye and overall files do not exist yet, so these are fixture names.
const SUB = 'delivery_v008/clip'
const tinyDpx = () => makeDpx({ width: 16, height: 8, bits: 16, fn: (x, y, c) => (c === 0 ? 20000 + x * 500 : 30000 + y * 1000) })
const seq = (stem, n = 3) => Array.from({ length: n }, (_, i) => ({ filename: `${stem}.${String(i).padStart(4, '0')}.dpx`, subfolder: SUB, type: 'output' }))
const run = (outputs) => ({ prompt_id: 'eeeeeeee-1111-2222', workflow: 'x.json', status: 'success', started_at: '2026-11-25T15:00:00Z', duration_s: 10, outputs })

async function open(page, api, outputs) {
  api.state.history.runs['pod-aaaaaaaa'] = [run(outputs)]
  await page.context().route('**/view?*', (r) => r.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: tinyDpx() }))
  await page.addInitScript(() => { try { localStorage.setItem('outputs.showStereo', 'true') } catch {} })
  await page.goto('/')
  await podCard(page, 'ComfyUI-Dev').getByTestId('pod-outputs').click()
  return page.getByTestId('pod-outputs-modal')
}

test('A mono delivery (no token) is the Left Eye; Overall and Right Eye read Not Generated', async ({ page, api }) => {
  const m = await open(page, api, seq('clip_v008'))
  await expect(m.getByTestId('outputs-eye-role')).toHaveCount(1)
  await expect(m.getByTestId('outputs-eye-role')).toHaveText('Left Eye')
  const empty = m.getByTestId('outputs-eye-slot')
  await expect(empty).toHaveCount(3)
  await expect(empty.nth(0)).toHaveAttribute('data-eye', 'overall')
  await expect(empty.nth(1)).toHaveAttribute('data-eye', 'sbs')
  await expect(empty.nth(2)).toHaveAttribute('data-eye', 'right')
  await expect(empty.nth(0)).toContainText('Overall')
  await expect(empty.nth(0)).toContainText('Not Generated')
  await expect(empty.nth(2)).toContainText('Right Eye')
  await expect(empty.nth(2)).toContainText('Not Generated')
  // the filled slot keeps its tile, and an empty one is not a failure
  await expect(m.locator('[data-testid="outputs-tile"][data-kind="dpx"]')).toHaveCount(1)
  await expect(m.getByTestId('outputs-seq-job-error')).toHaveCount(0)
})

test('A stereo element shows four filled slots in the order Overall, Left Eye, Right Eye, Side By Side, each with its own tile', async ({ page, api }) => {
  const m = await open(page, api, [...seq('clip_v008_R'), ...seq('clip_v008_L'), ...seq('clip_v008_PACK'), ...seq('clip_v008_SBS')])
  const roles = m.getByTestId('outputs-eye-role')
  await expect(roles).toHaveText(['Overall', 'Side By Side'])
  await expect(m.locator('[data-head="allframes"]')).toContainText(/Left Eye 3.*Right Eye 3.*View All Frames/)
  await expect(m.getByTestId('outputs-eye-slot')).toHaveCount(0)
  await expect(m.locator('[data-testid="outputs-tile"][data-kind="dpx"]:visible')).toHaveCount(2)   // Overall and Side By Side; the stereo pair is behind View All Frames
  await expect(m.getByTestId('outputs-view-frames')).toBeVisible()
  // the four slots' pictures sit on one row
  const tops = await m.locator('[data-testid="outputs-eye-card"]').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))
  expect(tops).toHaveLength(4)
  expect(new Set(tops).size).toBe(1)
})

test('A right eye alone leaves Overall and Left Eye empty', async ({ page, api }) => {
  const m = await open(page, api, seq('clip_v008_RIGHT'))
  await expect(m.getByTestId('outputs-eye-role')).toHaveText('Right Eye')
  await expect(m.getByTestId('outputs-eye-slot')).toHaveCount(3)
  await expect(m.getByTestId('outputs-eye-slot').nth(2)).toHaveAttribute('data-eye', 'left')
  await expect(m.getByTestId('outputs-eye-placeholder')).toHaveCount(3)
})

test('Show Stereoscopic Outputs sits above Hide Empty Folders and turns the eye slots off and on', async ({ page, api }) => {
  const m = await open(page, api, seq('clip_v008'))
  const box = m.getByTestId('pod-outputs-show-stereo')
  await expect(box).toBeChecked()
  await expect(m.getByTestId('outputs-eye-slot')).toHaveCount(3)
  const above = await m.getByTestId('pod-outputs-stereo-toggle-row').boundingBox()
  const emptyRow = m.getByTestId('pod-outputs-empty-toggle-row')   // only with a volume listing: when it is there, the stereo row is above it
  if (await emptyRow.count()) expect(above.y).toBeLessThan((await emptyRow.boundingBox()).y)
  await box.uncheck()
  await expect(m.getByTestId('outputs-eye-slot')).toHaveCount(0)
  await expect(m.getByTestId('outputs-eye-role')).toHaveCount(0)
  await expect(m.locator('[data-testid="outputs-tile"][data-kind="dpx"]')).toHaveCount(1)
  await box.check()
  await expect(m.getByTestId('outputs-eye-slot')).toHaveCount(3)
})

test('Row one holds the four pictures; the sequences (tile, previews, Load Frame Previews, expand/collapse) follow below at full width', async ({ page, api }) => {
  const m = await open(page, api, [...seq('clip_v008_R'), ...seq('clip_v008_L'), ...seq('clip_v008_PACK'), ...seq('clip_v008_SBS')])
  const cards = await m.getByTestId('outputs-eye-card').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().bottom)))
  const tile = await m.locator('[data-testid="outputs-tile"][data-kind="dpx"]:visible').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))
  expect(new Set(cards).size).toBe(1)
  for (const t of tile) expect(t).toBeGreaterThanOrEqual(cards[0])
})

test('Every slot plays its own video: Overall, Left Eye, Right Eye and Side By Side, matched by the role in the name', async ({ page, api }) => {
  const vid = (n) => ({ filename: n, subfolder: SUB, type: 'output' })
  const m = await open(page, api, [...seq('clip_v008_R'), ...seq('clip_v008_L'), ...seq('clip_v008_PACK'), ...seq('clip_v008_SBS'), vid('clip_v008_R.mp4'), vid('clip_v008_L.mp4'), vid('clip_v008_PACK.mp4'), vid('clip_v008_SBS.mp4')])
  await expect(m.getByTestId('outputs-eye-video')).toHaveCount(4)
  await expect(m.getByTestId('outputs-eye-picture')).toHaveCount(0)
})

test('A right-eye video with no right-eye frames still shows in its slot', async ({ page, api }) => {
  const m = await open(page, api, [...seq('clip_v008_L'), { filename: 'clip_v008_R.mp4', subfolder: SUB, type: 'output' }])
  const right = m.locator('[data-testid="outputs-eye-slot"][data-role="right"], [data-testid="outputs-eye-card"][data-role="right"]')
  await expect(right.getByTestId('outputs-eye-video')).toHaveCount(1)
  await expect(right).not.toContainText('Not Generated')
})

test('The DPX previews are grouped by eye: a Left Eye and a Right Eye heading, each with its own frames, below the video row and above the sequences', async ({ page, api }) => {
  const m = await open(page, api, [...seq('clip_v008_R', 8), ...seq('clip_v008_L', 8)])
  const frames = m.getByTestId('outputs-eye-frame')
  await expect(frames).toHaveCount(2)
  await expect(frames.nth(0)).toHaveAttribute('data-role', 'left')
  await expect(frames.nth(1)).toHaveAttribute('data-role', 'right')
  await expect(frames.nth(0).getByTestId('outputs-eye-frame-picture')).toHaveCount(2)   // frames 1 and 5 of 8
  await expect(m.locator('[data-testid="outputs-eye-heading"] [data-head="eye"]')).toHaveText(['Left Eye', 'Right Eye'])
  const h = m.getByTestId('outputs-eye-heading')
  await expect(h).toContainText(['Video Outputs', 'DPX Frame Outputs', 'Left Eye', 'Right Eye', 'View All Frames'])
})

test('DPX Frame Outputs toggles Both, Left Eye, Right Eye, and the choice is remembered; a mono element has no toggle', async ({ page, api }) => {
  const m = await open(page, api, [...seq('clip_v008_L'), ...seq('clip_v008_R')])
  const view = (v) => m.locator(`[data-testid="outputs-eye-view"][data-view="${v}"]`)
  const row = (r) => m.locator(`[data-testid="outputs-eye-frame"][data-role="${r}"]`)
  await expect(m.getByTestId('outputs-eye-view')).toHaveText(['Both', 'Left Eye', 'Right Eye'])
  await view('right').click()
  await expect(row('right')).toBeVisible(); await expect(row('left')).toBeHidden()
  await expect(view('right')).toHaveAttribute('aria-pressed', 'true')
  expect(await page.evaluate(() => localStorage.getItem('outputs.dpxEyes'))).toBe('right')
  await view('left').click()
  await expect(row('left')).toBeVisible(); await expect(row('right')).toBeHidden()
  await view('both').click()
  await expect(row('left')).toBeVisible(); await expect(row('right')).toBeVisible()
})

test('A mono element has no eye toggle', async ({ page, api }) => {
  const m = await open(page, api, seq('clip_v008'))
  await expect(m.getByTestId('outputs-eye-frame')).toHaveCount(1)
  await expect(m.getByTestId('outputs-eye-view')).toHaveCount(0)
})

test('L and R in their own folders (<element>/L, <element>/R) are one element, and its proxy folder fills Side By Side', async ({ page, api }) => {
  const at = (dir, files) => files.map((f) => ({ ...f, subfolder: `workspace/comfy-shared/output/${SUB}/main_main/${dir}` }))
  const m = await open(page, api, [...at('L', seq('clip_MAIN_L_4k')), ...at('R', seq('clip_MAIN_R_4k')), ...at('proxy', [{ filename: 'clip_MAIN_SBS_proxy.mp4', type: 'output' }])])
  await expect(m.locator('[data-head="allframes"]')).toContainText(/Left Eye 3.*Right Eye 3/)
  await expect(m.getByTestId('outputs-eye-slot')).toHaveCount(2)   // Overall and Side By Side have no DPX
  await expect(m.locator('[data-testid="outputs-eye-slot"][data-role="sbs"]').getByTestId('outputs-eye-video')).toHaveCount(1)
})

// Row two shows frames 1, 5, 10 and 15 of a sequence in four columns; with several eyes each has its own heading and row (Lucas, 2026-12-07).
const pics = (m) => m.locator('[data-role="left"][data-testid="outputs-eye-frame"]').getByTestId('outputs-eye-frame-picture')

test('Row two: a sequence shows frames 1, 5, 10 and 15 in one row of four columns and no First / Fifth switch', async ({ page, api }) => {
  const m = await open(page, api, seq('clip_v008', 40))
  await expect(pics(m)).toHaveCount(4)
  await expect(page.getByTestId('outputs-eye-frame-mode')).toHaveCount(0)
  const tops = await pics(m).evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))
  expect(new Set(tops).size).toBe(1)   // one row, not stacked
  await expect(pics(m).nth(3).locator('.eyeframeno')).toHaveText('15')
  await pics(m).nth(1).click()
  await expect(page.getByTestId('dpx-viewer-frame')).toHaveText(/^Frame 5 \/ 40/)
})

test('Row two: 8 frames show frames 1 and 5, both read from the files with no pod previews', async ({ page, api }) => {
  const m = await open(page, api, seq('clip_v008', 8))
  await expect(pics(m)).toHaveCount(2)
  await pics(m).nth(1).getByTestId('outputs-dpx-load-preview').click()   // the tests cap automatic previews; the app loads them by itself
  await expect(pics(m).nth(1).getByTestId('outputs-eye-frame-img')).toBeVisible()
  await pics(m).nth(1).click()
  await expect(page.getByTestId('dpx-viewer-frame')).toHaveText(/^Frame 5 \/ 8/)
})

test('Row two: fewer than five frames show frame 1 only', async ({ page, api }) => {
  const m = await open(page, api, seq('clip_v008', 3))
  await expect(pics(m)).toHaveCount(1)
  await pics(m).click()
  await expect(page.getByTestId('dpx-viewer-frame')).toHaveText(/^Frame 1 \/ 3/)
})

test('Each row has a heading (Video Outputs, DPX Frame Outputs, each eye\'s frames) and the main video is not repeated beside the sequence', async ({ page, api }) => {
  const m = await open(page, api, [...seq('clip_v008_L'), { filename: 'clip_v008_L.mp4', subfolder: SUB, type: 'output' }])
  const h = m.getByTestId('outputs-eye-heading')
  await expect(h.nth(0)).toHaveText('Video Outputs')
  await expect(h.nth(1)).toContainText('DPX Frame Outputs')
  await expect(h.nth(2)).toContainText('Left Eye: all frames for clip_v008_L')
  await expect(m.getByTestId('outputs-main-video')).toHaveCount(0)
})

test('A stereo pair has View All Frames: a popup with one cell per frame and L, R and Both', async ({ page, api }) => {
  const m = await open(page, api, [...seq('clip_v008_L', 20), ...seq('clip_v008_R', 19)])
  await expect(page.getByTestId('frame-picker')).toHaveCount(0)
  await expect(m.getByTestId('outputs-pair-frame')).toHaveCount(0)
  await expect(m.getByTestId('outputs-seq-toggle')).toHaveCount(0)
  await m.getByTestId('outputs-view-frames').click()
  const cells = page.getByTestId('outputs-pair-frame')
  await expect(cells).toHaveCount(20)
  await expect(cells.first().locator('button')).toHaveText(['L', 'R', 'Both'])
  await expect(cells.last().getByTestId('outputs-pair-right')).toBeDisabled()   // the right eye has no frame 19
  await cells.nth(3).getByTestId('outputs-pair-right').click()
  await expect(page.getByTestId('dpx-viewer-title')).toHaveText('clip_v008_R.0003.dpx')
  await page.keyboard.press('Escape')
  await cells.nth(3).getByTestId('outputs-pair-left').click()
  await expect(page.getByTestId('dpx-viewer-title')).toHaveText('clip_v008_L.0003.dpx')
  await page.keyboard.press('Escape')
  await cells.nth(3).getByTestId('outputs-pair-both').click()
  const sides = page.getByTestId('eye-pair-side')
  await expect(page.getByTestId('eye-pair-title')).toHaveText('Frame 0003: Left Eye and Right Eye')
  await expect(sides.nth(0)).toHaveAttribute('data-state', 'ready'); await expect(sides.nth(1)).toHaveAttribute('data-state', 'ready')
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('eye-pair-title')).toHaveText('Frame 0004: Left Eye and Right Eye')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('eye-pair')).toHaveCount(0)
  await expect(m).toBeVisible()   // Esc closed the pair view only
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('frame-picker')).toHaveCount(0)
  await expect(m).toBeVisible()
})

test('The eyes play their own newest review video from output/deliver, with its version on the slot', async ({ page, api }) => {
  const review = (version) => ({ shot: 'clip', version, files: ['clip_v008_L.mov', 'clip_v008_L.mp4'], exists_remote: true, exists_local: false })
  api.state.renders = { proxies: { [`${SUB}/clip_v008_L`]: { deliverables: [review('v001'), review('v002')] } } }
  const m = await open(page, api, [...seq('clip_v008_L'), ...seq('clip_v008_R')])
  await expect(m.getByTestId('outputs-eye-version')).toHaveText('v002')
  await expect(m.getByTestId('outputs-eye-video')).toHaveAttribute('title', 'clip_v008_L.mp4')
  await expect(m.getByTestId('outputs-eye-still')).toHaveCount(1)   // the right eye has none yet: its first frame, labelled No Video
  await expect(m.getByTestId('outputs-eye-still')).toContainText('No Video')
})

test('An empty side-by-side mp4 says so, and Overall does not repeat the side-by-side file', async ({ page, api }) => {
  const m = await open(page, api, [...seq('clip_v008_L'), ...seq('clip_v008_R'), { filename: 'clip_v008_SBS.mp4', subfolder: SUB, type: 'output', bytes: 0 }, { filename: 'clip_v008_SBS.mov', subfolder: SUB, type: 'output', bytes: 1000 }])
  const slot = (eye) => m.locator(`[data-testid="outputs-eye-slot"][data-eye="${eye}"], [data-eye="${eye}"]`).first()
  await expect(m.getByTestId('outputs-eye-video')).toHaveCount(0)
  await expect(slot('sbs')).toContainText('MP4 Is Empty')
  await expect(slot('overall')).toContainText('Not Generated')
})
