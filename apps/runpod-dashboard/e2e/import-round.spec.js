import { readFileSync } from 'node:fs'
import { test, expect, answerConfirm, queueTab } from './fixtures'

// Import Round and Queue (docs/ADR-038): a call to action at the right of the top bar; one approval queues a pull and a run per shot; the Queue shows each task with its state and error.
test('Import Round: four steps - rounds, shots, folders, cards - then Import with the approval in the footer; the Queue shows the tasks', async ({ page, api }) => {
  api.state.datacenters.datacenters[2].cards = [{ key: 'rtx6000ada', name: 'RTX 6000 Ada', vram: 48, price: 1.09, stock: 'Low' }]   // a datacenter with a card but no volume of ours
  await page.goto('/')
  await expect(page.getByTestId('open-queue')).toBeVisible()
  await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  // 1. Choose rounds
  await expect(dlg.locator('[data-testid="import-round-step"][data-active="true"]')).toContainText('Choose Rounds')
  await dlg.getByTestId('import-round-next').click()   // nothing chosen: Next says why instead of doing nothing
  await expect(dlg.getByTestId('import-round-error')).toBeVisible()
  await expect(dlg.locator('[data-testid="import-round-step"][data-active="true"]')).toContainText('Choose Rounds')
  await dlg.getByTestId('import-round-option').first().locator('input').check()
  await dlg.getByTestId('import-round-browse').first().click()   // the round's files as a folder tree
  await expect(page.getByTestId('round-files-modal').getByTestId('round-files-row')).toHaveCount(5)
  await page.getByTestId('round-files-modal').getByText('Close', { exact: true }).click()
  await expect(dlg.locator('.stepper-item[data-done="true"]')).toHaveCount(1)   // step 1 is green with a check as soon as the round is chosen
  await dlg.getByTestId('import-round-next').click()
  // 2. Choose shots
  await expect(dlg.locator('[data-testid="import-round-step"][data-active="true"]')).toContainText('Choose Shots')
  await expect(dlg.getByTestId('import-round-shot')).toHaveCount(2)
  await page.route('**/panama/files*', (r) => r.fulfill({ json: { round: 'r', files: 3, bytes: 600, entries: [{ path: 'cgi-042', dir: true, bytes: 300, files: 1 }, { path: 'cgi-042/a.json', dir: false, bytes: 300 }, { path: 'cgi-043', dir: true, bytes: 300, files: 1 }, { path: 'cgi-043/b.json', dir: false, bytes: 300 }] } }))
  await dlg.getByTestId('import-round-shot').filter({ hasText: 'cgi-042' }).getByTestId('import-round-shot-browse').click()   // each shot has its own Browse: that shot's files only
  const files = page.getByTestId('round-files-modal')
  await expect(files.getByTestId('round-files-row')).toHaveCount(2)
  await expect(files).toContainText('a.json'); await expect(files).not.toContainText('b.json')
  await files.getByText('Close', { exact: true }).click()
  const all = dlg.getByTestId('import-round-shots-select-all')
  const left = async (l) => (await l.boundingBox()).x
  expect(Math.abs(await left(all) - await left(dlg.getByTestId('import-round-shot').first().locator('input')))).toBeLessThan(2)   // above the checkbox column
  await expect(all).toBeChecked()
  await all.uncheck()   // select all clears every shot, then ticks them again
  await expect(dlg.getByTestId('import-round-shot').locator('input:checked')).toHaveCount(0)
  await all.check()
  await expect(dlg.getByTestId('import-round-shot').locator('input:checked')).toHaveCount(2)
  await dlg.getByTestId('import-round-shot').filter({ hasText: 'cgi-043' }).locator('input').uncheck()
  await dlg.getByTestId('import-round-next').click()
  // 3. Folders and sync, filled from the Default Configuration
  await expect(dlg.locator('[data-testid="import-round-step"][data-active="true"]')).toContainText('Folders And Sync')
  await dlg.getByTestId('import-round-next').click()
  // 4. Configure deployment: cards for the shots, volume, caps
  await dlg.locator('[data-testid="import-round-step"][data-step="1"]').click()   // a finished step can be revisited from the stepper
  await expect(dlg.getByTestId('import-round-option').first()).toBeVisible()
  await dlg.locator('[data-testid="import-round-step"][data-step="4"]').click()   // and so can a later one, once its shots are chosen
  await expect(dlg.getByTestId('import-round-card-row')).toHaveCount(0)   // no per-shot card rows: Choose Card gives every shot its card
  await expect(dlg.getByTestId('import-round-estimate')).toContainText('6.98')
  await expect(dlg.getByTestId('import-round-max-pods')).toHaveValue('1')   // one pod per shot ticked
  await expect(dlg.getByTestId('import-round-run')).not.toBeChecked()   // Run each shot's workflows is on step 3, off until ticked
  await dlg.getByTestId('import-round-run').check()
  { const y = async (id) => (await dlg.getByTestId(id).boundingBox()).y; const c = await y('import-round-choose-card'), e = await y('import-round-estimate'), v = await y('import-round-volume'); expect(c).toBeLessThan(e); expect(e).toBeLessThan(v); expect(v).toBeLessThan(await y('import-round-run')) }   // the price and caps sit right below Choose Card, above the volume; Run each shot's workflows is the last item
  await dlg.getByTestId('import-round-run').uncheck(); await expect(dlg.getByTestId('import-round-choose-card')).toHaveCount(0)   // off: no cards to choose
  await dlg.getByTestId('import-round-run').check()
  // Choose Card: the Create Pod table. A card at a datacenter sets the card of every shot, and the volume that lives in that datacenter is picked
  await expect(dlg.getByTestId('import-round-choose-card')).toContainText('Choose Card')   // a button: the table is in its own window
  await dlg.getByTestId('import-round-choose-card-btn').click()
  const table = page.getByTestId('choose-card-modal')
  await table.locator('[data-testid="dc-card-row"][data-card="RTX 4090"] [data-testid="dc-chip"][data-dc="EU-RO-1"]').click()
  await expect(table).toBeVisible()   // several cards can be ticked: the window stays open until Done
  await table.getByRole('button', { name: 'Use these cards' }).click()
  await expect(table).toBeHidden()
  await expect(dlg.getByTestId('import-round-chosen-card')).toContainText('RTX 4090')
  await expect(dlg.getByTestId('import-round-volume')).toHaveValue('vol1')   // the volume in EU-RO-1
  await expect(dlg.getByTestId('import-round-dc-volumes')).toContainText('Network volumes in EU-RO-1')   // and the volumes there are listed
  await expect(dlg.getByTestId('import-round-dc-volume').first()).toHaveAttribute('aria-pressed', 'true')
  await dlg.getByTestId('import-round-choose-card-btn').click()
  await page.getByTestId('choose-card-modal').getByTestId('dc-dc-filter').selectOption('')   // a datacenter with no volume of ours starts hidden: All datacenters
  await page.getByTestId('choose-card-modal').locator('[data-testid="dc-card-row"][data-card="RTX 6000 Ada"] [data-testid="dc-chip"][data-dc="US-KS-2"]').click()
  await page.getByTestId('choose-card-modal').getByRole('button', { name: 'Use these cards' }).click()
  await expect(dlg.getByTestId('import-round-dc-novolume')).toBeVisible()   // no volume in US-KS-2: it says so, and offers to make one
  await dlg.getByTestId('import-round-volume').selectOption('vol1')   // choosing a volume goes back to its datacenter
  await expect(dlg.getByTestId('import-round-chosen-card')).toHaveCount(0)   // the card was at US-KS-2: a volume elsewhere clears it
  await dlg.getByTestId('import-round-choose-card-btn').click()
  await page.getByTestId('choose-card-modal').locator('[data-testid="dc-card-row"][data-card="RTX 4090"] [data-testid="dc-chip"][data-dc="EU-RO-1"]').click()
  await page.getByTestId('choose-card-modal').getByRole('button', { name: 'Use these cards' }).click()
  await expect(dlg.getByTestId('import-round-chosen-card')).toContainText('EU-RO-1')
  await dlg.getByTestId('import-round-volume').selectOption('')
  await expect(dlg.getByTestId('import-round-volume-problem')).toBeVisible()   // no default volume: one has to be picked
  await dlg.getByTestId('import-round-approved-by').fill('Lucas')
  await expect(dlg.getByTestId('import-round-start')).toBeDisabled()   // no volume yet
  await dlg.getByTestId('import-round-volume').selectOption('vol1')
  await expect(dlg.getByTestId('import-round-volume-note')).toBeVisible()   // it becomes the default
  await expect(dlg.locator('.stepper-item[data-done="true"]')).toHaveCount(4)   // all four are green with a check once it can be imported
  await expect(dlg.locator('.stepper-item.done .fa-check')).toHaveCount(4)
  await page.route('**/queue/import-many', async (route) => { await new Promise((r) => setTimeout(r, 1200)); await route.fallback() })   // planning takes a while
  await dlg.getByTestId('import-round-start').click()   // Approved by is in the footer
  await expect(dlg).toBeHidden()   // the wizard gives way at once to the Queue, which says what is going on
  await expect(page.getByTestId('queue-modal').getByTestId('queue-starting')).toContainText('Queueing')
  await expect(page.getByTestId('queue-modal').getByTestId('queue-starting')).toBeHidden()
  expect(api.state.imported).toMatchObject({ shots: ['cgi-042'], cards: { 'cgi-042': 'rtx4090' }, approved_by: 'Lucas', run_workflows: true, max_pods: 1, cost_cap_usd: 50 })
  const q = page.getByTestId('queue-modal')
  await expect(q.getByTestId('queue-task')).toHaveCount(2)
  await expect(q.getByTestId('queue-task').filter({ hasText: 'cgi-042' })).toContainText('boom (node 4, KSampler)')
  await expect(q.getByTestId('queue-task').filter({ hasText: 'cgi-042' }).getByTestId('queue-retry')).toBeVisible()
  const bs = await q.getByTestId('queue-task').filter({ hasText: 'cgi-042' }).getByTestId('queue-actions').locator('button').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()))
  for (let i = 1; i < bs.length; i++) expect(bs[i].left - bs[i - 1].right).toBeGreaterThanOrEqual(4)   // the buttons do not touch
})

test('Import Round(s): several rounds can be ticked; each is its own import, the dollar cap is split between them', async ({ page, api }) => {
  await page.goto('/')
  await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  await dlg.getByTestId('import-round-option').nth(0).locator('input').check()
  await dlg.getByTestId('import-round-option').nth(1).locator('input').check()
  await dlg.getByTestId('import-round-next').click()
  await expect(dlg.getByTestId('import-round-group')).toHaveCount(2)
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-next').click()
  await expect(dlg.getByTestId('import-round-estimate')).toContainText('13.96')   // 6.98 for each round
  await dlg.getByTestId('import-round-volume').selectOption('vol1')
  await dlg.getByTestId('import-round-approved-by').fill('Lucas')
  await dlg.getByTestId('import-round-start').click()
  await expect.poll(() => api.state.importedAll?.length).toBe(2)
  expect(api.state.importedAll.map((i) => i.round)).toEqual(['brynley-comfy-2026-10-23', 'brynley-comfy-2026-10-20'])
  expect(api.state.importedAll.every((i) => i.approved_by === 'Lucas' && i.cost_cap_usd === 25 && i.max_pods === 2)).toBe(true)
})

test('Import Round(s): the Import button is always there; a zip or folder dropped from the desktop is staged and imported on this PC', async ({ page, api }) => {
  await page.goto('/')
  await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  await page.setViewportSize({ width: 1000, height: 520 })   // a short window: the button is in the modal's footer, never scrolled out of sight
  await expect(dlg.getByTestId('import-round-start')).toBeDisabled()   // there before anything is ticked
  await expect(dlg.getByTestId('import-round-start')).toBeInViewport()
  await expect(dlg.getByTestId('import-round-hint')).toBeVisible()
  await dlg.getByTestId('import-round-drop').evaluate((el) => {
    const dt = new DataTransfer(); const f = new File(['x'], 'brynley-extra.zip'); Object.defineProperty(f, 'path', { value: '/Users/x/brynley-extra.zip' }); dt.items.add(f)
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  })
  const row = dlg.getByTestId('import-round-dropped-row')
  await expect(row).toContainText('brynley-extra')
  await expect(row).toContainText('zip extracted')
  expect(api.state.staged).toEqual(['/Users/x/brynley-extra.zip'])
  await row.getByTestId('import-round-dropped-import').click()
  await expect(page.getByTestId('import-modal')).toBeVisible()   // Import Shot Pack, on the dropped folder
})

test('Queue: the latest import is at the top, the oldest at the bottom, and the list scrolls', async ({ page, api }) => {
  api.state.queue = { imports: Array.from({ length: 4 }, (_, n) => ({ id: `imp${n}`, round: `round-${n}`, approved_by: 'L', created_at: `2026-11-09T0${n}:00:00Z`, state: 'done', spent_usd: 0, cap_enabled: true, cost_cap_usd: 10, max_pods: 2, counts: {} })), tasks: Array.from({ length: 4 }, (_, n) => Array.from({ length: 8 }, (_, k) => ({ id: `t${n}-${k}`, import_id: `imp${n}`, round: `round-${n}`, shot: k ? `shot-${k}` : null, kind: k ? 'run' : 'pull', state: 'failed' }))).flat(), active: 0 }
  await page.goto('/'); await queueTab(page, 'imports')
  const q = page.getByTestId('queue-modal')
  await expect(q.getByTestId('queue-import').locator('strong').first()).toHaveText('round-3')
  await expect(q.getByTestId('queue-import').locator('strong').last()).toHaveText('round-0')
  const body = q.locator('.modal-body')
  await body.hover(); await page.mouse.wheel(0, 600)
  await expect.poll(() => body.evaluate((b) => b.scrollTop)).toBeGreaterThan(300)
})

test('Queue: a task shows its pod, its stage and, opened, what happened and when', async ({ page, api }) => {
  api.state.queue = { imports: [{ id: 'imp1', round: 'round-a', approved_by: 'L', created_at: '2026-11-09T01:00:00Z', state: 'active', spent_usd: 0, cap_enabled: true, cost_cap_usd: 10, max_pods: 2, counts: {} }], tasks: [{ id: 't1', import_id: 'imp1', round: 'round-a', shot: 'cgi-042', kind: 'run', state: 'running', pod_id: 'pod9', pod_name: 'queue-round-a-1', gpu: 'rtxpro6000', card: 'rtxpro6000', started_at: '2026-11-09T01:00:05Z', stage: 'running 1/3 graphs', events: [{ at: '2026-11-09T01:00:05Z', text: 'created pod queue-round-a-1 (rtxpro6000) in round round-a' }, { at: '2026-11-09T01:03:00Z', text: 'pod queue-round-a-1 is ready: running 3 graph(s)' }] }], active: 1 }
  await page.goto('/'); await queueTab(page, 'imports')
  const q = page.getByTestId('queue-modal')
  await expect(q.getByTestId('queue-task-stage')).toHaveText('running 1/3 graphs')
  await expect(q.getByTestId('queue-task')).toContainText('pod9')
  await expect(q.getByTestId('queue-task-card')).toHaveText('rtxpro6000')   // the card is in the queue
  await q.getByTestId('queue-details').click()
  await expect(q.getByTestId('queue-task-events')).toContainText('created pod queue-round-a-1 (rtxpro6000)')
  await expect(q.getByTestId('queue-task-events')).toContainText('is ready: running 3 graph(s)')
})

test('Import Round(s): the steps are clickable in any order once their needs are met; a step that is not ready says why', async ({ page }) => {
  await page.goto('/'); await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  const step = (n) => dlg.locator(`[data-testid="import-round-step"][data-step="${n}"]`)
  await step(3).click()   // nothing chosen yet: it says why and stays
  await expect(dlg.getByTestId('import-round-error')).toBeVisible()
  await expect(step(1)).toHaveAttribute('data-active', 'true')
  await dlg.getByTestId('import-round-option').first().locator('input').check()
  await step(3).click()   // straight to the last step, without Next
  await expect(step(3)).toHaveAttribute('data-active', 'true')
  await step(2).click()   // and back to the middle
  await expect(dlg.getByTestId('import-round-shot').first()).toBeVisible()
  await step(1).click()
  await expect(dlg.getByTestId('import-round-option').first()).toBeVisible()
})

test('Import Round(s): a round with no shots is refused on its own row and stays unticked', async ({ page, api }) => {
  await page.route('**/queue/plan', async (route) => { const body = route.request().postDataJSON(); await route.fulfill({ json: body.round === 'brynley-comfy-2026-10-20' ? { round: body.round, shots: [], price_per_hour: 3.99, pull_hours: 0.5, est_total_usd: 2, max_pods: 2, cost_cap_usd: 50, cap_enabled: true, over_cap: false } : { round: body.round, shots: ['cgi-042'], price_per_hour: 3.99, pull_hours: 0.5, est_total_usd: 6, max_pods: 2, cost_cap_usd: 50, cap_enabled: true, over_cap: false } }) })
  await page.goto('/'); await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  const row = dlg.locator('[data-testid="import-round-option"][data-round="brynley-comfy-2026-10-20"]')
  await row.locator('input').check()
  await expect(dlg.getByTestId('import-round-row-error')).toContainText('No shots in this round')
  await expect(row.locator('input')).not.toBeChecked()
  await dlg.getByTestId('import-round-next').click()   // still nothing valid chosen
  await expect(dlg.locator('[data-testid="import-round-step"][data-active="true"]')).toContainText('Choose Rounds')
  await dlg.locator('[data-testid="import-round-option"][data-round="brynley-comfy-2026-10-23"] input').check()
  await expect(dlg.getByTestId('import-round-row-error')).toHaveCount(1)   // the other round's check did not clear it
  await dlg.getByTestId('import-round-next').click()
  await expect(dlg.getByTestId('import-round-shot')).toHaveCount(1)
})

test('Import Round(s): step 2 opens right after a round is ticked, while its shots are still being read', async ({ page }) => {
  await page.route('**/queue/plan', async (route) => { const body = route.request().postDataJSON(); await new Promise((r) => setTimeout(r, 2000)); await route.fulfill({ json: { round: body.round, shots: ['cgi-042', 'cgi-043'], price_per_hour: 3.99, pull_hours: 0.5, est_total_usd: 6, max_pods: 2, cost_cap_usd: 50, cap_enabled: true, over_cap: false } }) })
  await page.goto('/'); await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  await dlg.getByTestId('import-round-option').first().locator('input').check()
  await dlg.locator('[data-testid="import-round-step"][data-step="2"]').click()   // not waiting for the plan
  await expect(dlg.locator('[data-testid="import-round-step"][data-step="2"]')).toHaveAttribute('data-active', 'true')
  await expect(dlg.getByTestId('import-round-reading')).toBeVisible()
  await dlg.getByTestId('import-round-next').click()   // still reading: says so
  await expect(dlg.getByTestId('import-round-error')).toBeVisible()
  await expect(dlg.getByTestId('import-round-shot')).toHaveCount(2)   // then the shots appear
  await expect(dlg.getByTestId('import-round-reading')).toHaveCount(0)
})

test('Import Round(s): Select all ticks every round (and clears them), and Next goes on with all of them', async ({ page }) => {
  await page.goto('/'); await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  const boxes = dlg.getByTestId('import-round-option').locator('input')
  { const x = async (l) => (await l.boundingBox()).x; expect(Math.abs(await x(dlg.getByTestId('import-round-select-all')) - await x(dlg.getByTestId('import-round-option').first().locator('input')))).toBeLessThan(2) }   // above the checkbox column
  await dlg.getByTestId('import-round-select-all').check()
  const n = await boxes.count()
  for (let i = 0; i < n; i++) await expect(boxes.nth(i)).toBeChecked()
  await dlg.getByTestId('import-round-next').click()
  await expect(dlg.getByTestId('import-round-group')).toHaveCount(n)
  await dlg.locator('[data-testid="import-round-step"][data-step="1"]').click()
  await dlg.getByTestId('import-round-select-all').uncheck()
  for (let i = 0; i < await boxes.count(); i++) await expect(boxes.nth(i)).not.toBeChecked()
})

test('Queue: Purge finished asks first; No keeps everything, Yes removes finished imports and leaves the running one', async ({ page, api }) => {
  const imp = (id, state) => ({ id, round: `round-${id}`, approved_by: 'L', created_at: '2026-11-09T01:00:00Z', state, spent_usd: 0, cap_enabled: true, cost_cap_usd: 10, max_pods: 2, counts: {} })
  api.state.queue = { imports: [imp('a', 'done'), imp('b', 'active')], tasks: [{ id: 't1', import_id: 'a', round: 'round-a', shot: null, kind: 'pull', state: 'done' }, { id: 't2', import_id: 'b', round: 'round-b', shot: 'x', kind: 'run', state: 'running' }], active: 1 }
  await page.goto('/'); await queueTab(page, 'imports')
  const q = page.getByTestId('queue-modal')
  await expect(q.getByTestId('queue-import')).toHaveCount(2)
  await q.getByTestId('queue-purge').click()
  await answerConfirm(page, false)   // the user says no
  await expect(q.getByTestId('queue-import')).toHaveCount(2)
  expect(api.state.purged).toBeUndefined()
  await q.getByTestId('queue-purge').click()
  expect(await answerConfirm(page, true)).toContain('1 finished')   // the user says yes
  await expect(q.getByTestId('queue-import')).toHaveCount(1)
  await expect(q.getByTestId('queue-import')).toContainText('round-b')
  expect(api.state.purged).toEqual({ confirmed: true, only: 'done' })
})

test('Queue: Purge Failed removes only the finished imports with a failed task, asks first; Purge Finished leaves them', async ({ page, api }) => {
  const imp = (id, state) => ({ id, round: `round-${id}`, approved_by: 'L', created_at: '2026-11-09T01:00:00Z', state, spent_usd: 0, cap_enabled: true, cost_cap_usd: 10, max_pods: 2, counts: {} })
  const task = (id, import_id, state) => ({ id, import_id, round: `round-${import_id}`, shot: null, kind: 'pull', state })
  api.state.queue = { imports: [imp('a', 'done'), imp('f', 'done'), imp('b', 'active')], tasks: [task('t1', 'a', 'done'), task('t2', 'f', 'failed'), task('t3', 'b', 'running')] }
  await page.goto('/'); await queueTab(page, 'imports')
  const q = page.getByTestId('queue-modal')
  await expect(q.getByTestId('queue-import')).toHaveCount(3)
  await q.getByTestId('queue-purge-failed').click()
  await answerConfirm(page, false)
  await expect(q.getByTestId('queue-import')).toHaveCount(3); expect(api.state.purged).toBeUndefined()
  await q.getByTestId('queue-purge-failed').click()
  expect(await answerConfirm(page, true)).toContain('1 failed')
  await expect(q.getByTestId('queue-import')).toHaveCount(2); await expect(q.getByTestId('queue-purge-failed')).toHaveCount(0)
  expect(api.state.purged).toEqual({ confirmed: true, only: 'failed' })
  await expect(q.getByTestId('queue-import').filter({ hasText: 'round-f' })).toHaveCount(0)
})

test('Queue: Purge Failed also clears the failed tasks of an import that is still going (the import and its live tasks stay)', async ({ page, api }) => {
  const imp = { id: 'b', round: 'round-b', approved_by: 'L', created_at: '2026-11-09T01:00:00Z', state: 'active', spent_usd: 0, cap_enabled: true, cost_cap_usd: 10, max_pods: 2, counts: {} }
  const task = (id, state) => ({ id, import_id: 'b', round: 'round-b', shot: null, kind: 'run', state })
  api.state.queue = { imports: [imp], tasks: [task('t1', 'running'), task('t2', 'failed'), task('t3', 'failed')] }
  await page.goto('/'); await queueTab(page, 'imports')
  const q = page.getByTestId('queue-modal')
  await expect(q.getByTestId('queue-purge-failed')).toBeVisible()   // no finished import, yet it shows: there are failed tasks to clear
  await q.getByTestId('queue-purge-failed').click()
  expect(await answerConfirm(page, true)).toContain('2 failed task(s) of imports that are still going')
  await expect(q.getByTestId('queue-purge-failed')).toHaveCount(0); await expect(q.getByTestId('queue-import')).toHaveCount(1)
  expect(api.state.purged).toEqual({ confirmed: true, only: 'failed' })
})

test('Import Round: no volume in the card\'s datacenter - tick Create a new volume there, and Import makes it first and imports into it', async ({ page, api }) => {
  api.state.datacenters.datacenters[2].cards = [{ key: 'rtx6000ada', name: 'RTX 6000 Ada', vram: 48, price: 1.09, stock: 'Low' }]
  await page.goto('/')
  await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  await dlg.getByTestId('import-round-option').first().locator('input').check()
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-approved-by').fill('Lucas')
  await dlg.getByTestId('import-round-run').check()
  await dlg.getByTestId('import-round-choose-card-btn').click()
  await page.getByTestId('choose-card-modal').getByTestId('dc-dc-filter').selectOption('')   // a datacenter with no volume of ours starts hidden: All datacenters
  await page.getByTestId('choose-card-modal').locator('[data-testid="dc-card-row"][data-card="RTX 6000 Ada"] [data-testid="dc-chip"][data-dc="US-KS-2"]').click()
  await page.getByTestId('choose-card-modal').getByRole('button', { name: 'Use these cards' }).click()
  await expect(dlg.getByTestId('import-round-dc-novolume')).toBeVisible()
  await expect(dlg.getByTestId('import-round-start')).toBeDisabled()   // no volume yet
  await dlg.getByTestId('import-round-create-volume').check()
  await expect(dlg.getByTestId('import-round-new-volume-name')).toHaveValue('brynley-rounds-us-ks-2')
  await expect(dlg.getByTestId('import-round-new-volume-size')).toHaveValue('250')
  await expect(dlg.getByTestId('import-round-new-volume-cost')).toContainText('17.5')
  await expect(dlg.getByTestId('import-round-start')).toBeEnabled()
  await dlg.getByTestId('import-round-start').click()
  await expect.poll(() => Object.values(api.state.volumes).find((v) => v.name === 'brynley-rounds-us-ks-2')).toMatchObject({ size_gb: 250, datacenter: 'US-KS-2' })   // made first
  const made = Object.values(api.state.volumes).find((v) => v.name === 'brynley-rounds-us-ks-2')
  await expect.poll(() => api.state.imported?.volume_id).toBe(made.id)   // and the import uses it
})

test('Queue: Cancel all asks first; No leaves the tasks, Yes cancels the import', async ({ page, api }) => {
  const calls = []
  await page.route('**/queue/imports/*/cancel', async (r) => { calls.push(r.request().url()); await r.fulfill({ json: {} }) })
  api.state.queue = { imports: [{ id: 'a', round: 'round-a', approved_by: 'L', created_at: '2026-11-09T01:00:00Z', state: 'active', spent_usd: 0, cap_enabled: true, cost_cap_usd: 10, max_pods: 2, counts: {} }], tasks: [{ id: 't1', import_id: 'a', round: 'round-a', shot: 'x', kind: 'run', state: 'running' }, { id: 't2', import_id: 'a', round: 'round-a', shot: 'y', kind: 'run', state: 'waiting' }], active: 2 }
  await page.goto('/'); await queueTab(page, 'imports')
  const q = page.getByTestId('queue-modal')
  await q.getByTestId('queue-cancel-import').click()
  expect(await answerConfirm(page, false)).toContain('2 unfinished')   // no
  await page.waitForTimeout(300); expect(calls).toHaveLength(0)
  await q.getByTestId('queue-cancel-import').click()
  await answerConfirm(page, true)   // yes
  await expect.poll(() => calls.length).toBe(1)
  // and the cancel of one task asks too
  const one = []
  await page.route('**/queue/tasks/*/cancel', async (r) => { one.push(r.request().url()); await r.fulfill({ json: {} }) })
  const row = q.getByTestId('queue-task').filter({ hasText: 'x' }).first()
  await row.getByTestId('queue-cancel').click()
  expect(await answerConfirm(page, false)).toContain('run x')
  await page.waitForTimeout(300); expect(one).toHaveLength(0)
  await row.getByTestId('queue-cancel').click()
  await answerConfirm(page, true)
  await expect.poll(() => one.length).toBe(1)
})

// ADR-044 step 1: Choose Rounds has a Source dropdown. The BH bucket is the only source so far and behaves as before; the rounds come through the library (the one item shape).
test('Import Round: step 1 has a Source dropdown with BH selected, its rounds listed; choosing BH again keeps them and a round can still be ticked', async ({ page }) => {
  const asked = []
  page.on('request', (r) => { if (r.url().includes('/library/')) asked.push(new URL(r.url()).pathname + new URL(r.url()).search) })
  await page.goto('/')
  await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  const src = dlg.getByTestId('import-round-source')
  await expect(src).toBeVisible()
  await expect(src).toHaveValue('panama-s3')   // BH, by default
  await expect(src.locator('option')).toHaveCount(2)   // BH and Volume (ADR-044 step 2)
  await expect(src.locator('option').first()).toHaveText('BH (Panama bucket)')   // the name comes from the source
  await expect(dlg.getByTestId('import-round-option')).toHaveCount(3)   // the same three rounds as ever
  await dlg.getByTestId('import-round-option').first().locator('input').check()
  await src.selectOption('panama-s3')   // BH again: nothing changes
  await expect(dlg.getByTestId('import-round-option')).toHaveCount(3)
  await expect(dlg.getByTestId('import-round-option').first().locator('input')).toBeChecked()
  expect(asked.some((u) => u.startsWith('/api/library/sources') || u.includes('/library/sources'))).toBe(true)
  expect(asked.some((u) => u.includes('/library/items') && u.includes('source=panama-s3'))).toBe(true)
})

test('Queue: Export log saves a CSV of the tasks and opens the PDF page', async ({ page, api }) => {
  api.state.queue = { imports: [{ id: 'a', round: 'round-a', approved_by: 'L', created_at: '2026-11-09T01:00:00Z', state: 'done', spent_usd: 0, cap_enabled: true, cost_cap_usd: 10, max_pods: 2, counts: {} }], tasks: [{ id: 't1', import_id: 'a', round: 'round-a', shot: 'cgi-042', kind: 'run', state: 'done', events: [{ at: '2026-11-09T01:01:00Z', text: 'pod ready' }] }], active: 0 }
  await page.goto('/'); await queueTab(page, 'imports')
  const q = page.getByTestId('queue-modal')
  await q.getByTestId('queue-export').locator('button').first().click()
  const [dl] = await Promise.all([page.waitForEvent('download'), q.getByTestId('queue-export-csv').click()])
  expect(dl.suggestedFilename()).toMatch(/^queue-log-\d{4}-\d{2}-\d{2}\.csv$/)
  const text = readFileSync(await dl.path(), 'utf8')
  expect(text).toContain(',task,')
  expect(text).toContain('pod ready')
  await q.getByTestId('queue-export').locator('button').first().click()
  const [pop] = await Promise.all([page.waitForEvent('popup'), q.getByTestId('queue-export-pdf').click()])
  await expect(pop.locator('table')).toContainText('cgi-042')
})

test('Import Round: step 3 opens with the Default Configuration cards already chosen (and Choose Card can change them)', async ({ page, api }) => {
  api.state.mounts.config.default_gpu = 'rtx4090'; api.state.mounts.config.default_cards = ['rtx4090', 'rtx4000ada']; api.state.mounts.stored = true
  await page.goto('/')
  await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  await dlg.getByTestId('import-round-option').first().locator('input').check()
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-run').check()
  await expect(dlg.getByTestId('import-round-chosen-card')).toContainText('RTX 4090')
  await expect(dlg.getByTestId('import-round-chosen-card')).toContainText('RTX 4000 Ada')
})

test('Queue: Select All on an import picks every task that can be cancelled, and Cancel Selected cancels them after one confirmation', async ({ page, api }) => {
  const one = []
  await page.route('**/queue/tasks/*/cancel', async (r) => { one.push(r.request().url().split('/').slice(-2)[0]); await r.fulfill({ json: {} }) })
  const task = (id, shot, state) => ({ id, import_id: 'a', round: 'round-a', shot, kind: 'run', state, depends_on: [], pod_id: null, pod_name: null })
  api.state.queue = { active: 1, imports: [{ id: 'a', round: 'round-a', approved_by: 'L', created_at: '2026-11-09T01:00:00Z', state: 'active', spent_usd: 0, cap_enabled: true, cost_cap_usd: 10, max_pods: 2, counts: {} }],
    tasks: [task('t1', 's1', 'waiting'), task('t2', 's2', 'waiting'), task('t3', 's3', 'running'), task('t4', 's4', 'done')] }
  await page.goto('/'); await queueTab(page, 'imports')
  const q = page.getByTestId('queue-modal')
  await expect(q.getByTestId('queue-select')).toHaveCount(3)   // the finished task has no checkbox
  await q.getByTestId('queue-select-all').check()
  await expect(q.getByTestId('queue-select-count')).toContainText('3 selected')
  await q.getByTestId('queue-cancel-selected').click()
  expect(await answerConfirm(page, false)).toContain('3 selected tasks')   // no: nothing is cancelled
  await page.waitForTimeout(300); expect(one).toHaveLength(0)
  await q.getByTestId('queue-cancel-selected').click()
  await answerConfirm(page, true)
  await expect.poll(() => one.sort()).toEqual(['t1', 't2', 't3'])
  await expect(q.getByTestId('queue-select-bar')).toHaveCount(0)
})
