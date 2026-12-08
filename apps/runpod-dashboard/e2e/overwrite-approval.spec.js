import { test, expect, queueTab, podCard } from './fixtures'

// ADR-091: a run that would write over files on the volume is said first and needs a person's yes.
const P = (shot, code, folder, o = {}) => ({ shot, code, folder, files: 12, clearable: code === 'cache-unfinished', approvable: code !== 'cache-unfinished', message: `${code} in ${folder}.`, ...o })
const OVER = P('archival-080', 'overwrite', 'comfy-shared/output/a080/dpx', { message: 'This run WRITES OVER 12 DPX frame(s) already in comfy-shared/output/a080/dpx.' })
const FRAMES = P('archival-084', 'frames-exist', 'comfy-shared/output/a084/plates')
const CACHE = P('archival-084', 'cache-unfinished', 'comfy-shared/output/a084/depth_cache', { files: 42 })

/** Import Round, volume source, up to step 3 with the rounds ticked and a name in Approved by. */
async function toStep3(page, api, rounds = ['proxy_v005']) {
  api.state.sharedVolume = 'vol1'
  await page.goto('/')
  await page.getByTestId('open-import-round').click()
  const dlg = page.getByTestId('import-round-modal')
  await dlg.getByTestId('import-round-source').selectOption('volume')
  for (const r of rounds) await dlg.locator(`[data-testid="import-round-option"][data-round="${r}"] input`).check()
  await dlg.getByTestId('import-round-next').click()
  await expect(dlg.getByTestId('import-round-shot').first()).toBeVisible()
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-next').click()
  await dlg.getByTestId('import-round-approved-by').fill('Lucas')
  return dlg
}
const panel = (dlg) => dlg.getByTestId('import-round-preflight')
const rows = (dlg) => dlg.getByTestId('import-round-preflight-row')
const yes = (dlg) => dlg.getByRole('checkbox', { name: /I approve running over/ })
const start = (dlg) => dlg.getByTestId('import-round-start')
const sent = async (api) => { await expect.poll(() => api.state.volumeImportCalls?.length).toBe(1); return api.state.volumeImportCalls[0] }

test.describe('Import Round, step 3', () => {
  test('a loading line while the volume is checked, Start disabled meanwhile; no problems: no panel, no tick, the import goes without overwrite_ok', async ({ page, api }) => {
    let release; const gate = new Promise((r) => { release = r })
    api.state.preflight = async () => { await gate; return [] }
    const dlg = await toStep3(page, api)
    await expect(dlg.getByTestId('import-round-preflight-loading')).toContainText('Checking the volume')
    await expect(start(dlg)).toBeDisabled()
    release()
    await expect(dlg.getByTestId('import-round-preflight-loading')).toHaveCount(0)
    await expect(panel(dlg)).toHaveCount(0)
    await expect(start(dlg)).toBeEnabled()
    expect(api.state.preflightCalls).toEqual([{ volume: 'vol1', round: 'proxy_v005', shots: ['archival-080', 'archival-084'] }])
    await start(dlg).click()
    expect(await sent(api)).not.toHaveProperty('overwrite_ok')
  })

  test('problems are listed with their codes; Start waits for the tick; the ticked folders (not the cache) go as overwrite_ok', async ({ page, api }) => {
    api.state.preflight = [OVER, FRAMES, CACHE]
    const dlg = await toStep3(page, api)
    await expect(panel(dlg)).toContainText('2 shot(s) need your attention')
    await expect(rows(dlg)).toHaveCount(3)
    expect(await rows(dlg).evaluateAll((els) => els.map((e) => e.dataset.code))).toEqual(['overwrite', 'frames-exist', 'cache-unfinished'])
    await expect(rows(dlg).first()).toContainText('archival-080')
    await expect(rows(dlg).first()).toContainText('WRITES OVER 12 DPX frame(s)')
    await expect(panel(dlg).getByTestId('import-round-preflight-clear')).toHaveCount(1)
    await expect(panel(dlg)).toContainText('(2 folder(s))')
    await expect(dlg.getByTestId('import-round-overwrite-yes')).toHaveCount(1)
    await expect(yes(dlg)).not.toBeChecked()
    await expect(start(dlg)).toBeDisabled()
    await yes(dlg).check(); await expect(start(dlg)).toBeEnabled()
    await yes(dlg).uncheck(); await expect(start(dlg)).toBeDisabled()
    expect(api.state.volumeImportCalls).toBeUndefined()
    await yes(dlg).check(); await start(dlg).click()
    expect((await sent(api)).overwrite_ok).toEqual([OVER.folder, FRAMES.folder])
  })

  for (const code of ['may-overwrite', 'unchecked']) {
    test(`${code} alone also needs the tick`, async ({ page, api }) => {
      const folder = code === 'unchecked' ? 'unchecked:archival-080' : 'comfy-shared/output/x'
      api.state.preflight = [P('archival-080', code, folder)]
      const dlg = await toStep3(page, api)
      await expect(rows(dlg)).toHaveAttribute('data-code', code)
      await expect(start(dlg)).toBeDisabled()
      await yes(dlg).check(); await start(dlg).click()
      expect((await sent(api)).overwrite_ok).toEqual([folder])
    })
  }

  test('only an unfinished cache: no tick to give, nothing sent as approved', async ({ page, api }) => {
    api.state.preflight = [CACHE]
    const dlg = await toStep3(page, api)
    await expect(rows(dlg)).toHaveAttribute('data-code', 'cache-unfinished')
    await expect(dlg.getByTestId('import-round-overwrite-yes')).toHaveCount(0)
    await expect(yes(dlg)).toHaveCount(0)
    await expect(start(dlg)).toBeEnabled()
    await start(dlg).click()
    expect(await sent(api)).not.toHaveProperty('overwrite_ok')
  })

  test('the tick is taken back when the list changes', async ({ page, api }) => {
    api.state.preflight = [OVER, FRAMES]
    const dlg = await toStep3(page, api)
    await yes(dlg).check(); await expect(start(dlg)).toBeEnabled()
    await dlg.getByTestId('import-round-back').click()
    await dlg.getByTestId('import-round-back').click()
    await dlg.getByTestId('import-round-shot').filter({ hasText: 'archival-084' }).locator('input[type="checkbox"]').uncheck()
    await dlg.getByTestId('import-round-next').click()
    await dlg.getByTestId('import-round-next').click()
    await expect(rows(dlg)).toHaveCount(1)
    await expect(yes(dlg)).not.toBeChecked()
    await expect(start(dlg)).toBeDisabled()
    await yes(dlg).check(); await start(dlg).click()
    expect((await sent(api)).overwrite_ok).toEqual([OVER.folder])
  })

  test('two rounds are each checked, and one tick covers the folders of both', async ({ page, api }) => {
    api.state.preflight = (body) => [P('archival-080', 'overwrite', `comfy-shared/output/${body.round}`)]
    const dlg = await toStep3(page, api, ['proxy_v005', 'proxy_v004g'])
    await expect(rows(dlg)).toHaveCount(2)
    expect(api.state.preflightCalls.map((c) => c.round).sort()).toEqual(['proxy_v004g', 'proxy_v005'])
    await yes(dlg).check(); await start(dlg).click()
    expect((await sent(api)).overwrite_ok.sort()).toEqual(['comfy-shared/output/proxy_v004g', 'comfy-shared/output/proxy_v005'])
  })

  test('Clear takes two presses; after it the volume is looked at again and the removal is said', async ({ page, api }) => {
    api.state.preflight = [OVER, CACHE]
    const dlg = await toStep3(page, api)
    const clear = dlg.getByTestId('import-round-preflight-clear')
    await expect(clear).toHaveText('Clear Unfinished Cache')
    await clear.click()
    await expect(clear).toHaveText('Yes, Remove 42 File(s)')
    expect(api.state.clearCalls).toBeUndefined()
    await clear.click()
    await expect(rows(dlg)).toHaveCount(1)
    expect(api.state.clearCalls).toEqual([{ volume: 'vol1', folder: CACHE.folder }])
    expect(api.state.preflightCalls).toHaveLength(2)
    await expect(dlg.getByTestId('import-round-preflight-note')).toHaveText('Removed 42 file(s) from the depth cache of archival-084.')
  })

  test('a refused Clear says why and keeps the row', async ({ page, api }) => {
    api.state.preflight = [CACHE]; api.state.clearFail = 'This cache is not unfinished: nothing is removed.'
    const dlg = await toStep3(page, api)
    const clear = dlg.getByTestId('import-round-preflight-clear')
    await clear.click(); await clear.click()
    await expect(dlg.getByTestId('import-round-preflight-note')).toHaveText(api.state.clearFail)
    await expect(rows(dlg)).toHaveCount(1)
  })

  test('clearing the last problem still says what was removed', async ({ page, api }) => {
    api.state.preflight = [CACHE]
    const dlg = await toStep3(page, api)
    const clear = dlg.getByTestId('import-round-preflight-clear')
    await clear.click(); await clear.click()
    await expect(rows(dlg)).toHaveCount(0)
    await expect(dlg).toContainText('Removed 42 file(s)', { timeout: 4000 })
  })

  test('a check that fails is said, not shown as nothing found', async ({ page, api }) => {
    api.state.preflightFail = () => 'the volume could not be listed'
    const dlg = await toStep3(page, api)
    await expect.poll(() => api.state.preflightCalls?.length).toBe(1)
    await expect(dlg).toContainText('the volume could not be listed', { timeout: 4000 })
  })

  test('BUG: the check failing for a second round does not drop what was found in the first', async ({ page, api }) => {
    api.state.preflight = [OVER]
    api.state.preflightFail = (body) => (body.round === 'proxy_v004g' ? 'the volume could not be listed' : '')
    const dlg = await toStep3(page, api, ['proxy_v005', 'proxy_v004g'])
    await expect.poll(() => api.state.preflightCalls?.length).toBe(2)
    await expect(rows(dlg).filter({ hasText: 'WRITES OVER' })).toHaveCount(1, { timeout: 4000 })
  })

  test('BUG: after a failed check, coming back to step 3 checks again and drops the old error', async ({ page, api }) => {
    api.state.preflight = [OVER]
    api.state.preflightFail = () => 'the volume could not be listed'
    const dlg = await toStep3(page, api)
    await expect(dlg.getByTestId('import-round-preflight-note')).toHaveText('the volume could not be listed')
    api.state.preflightFail = null
    await dlg.getByTestId('import-round-back').click()
    await dlg.getByTestId('import-round-next').click()
    await expect(rows(dlg)).toHaveCount(1, { timeout: 4000 })
    await expect(dlg.getByTestId('import-round-preflight-note')).toHaveCount(0)
  })
})

const HELD = 'Needs your approval before it runs. This run WRITES OVER 12 DPX frame(s) already in comfy-shared/output/a080/dpx.'
const heldQueue = () => ({
  imports: [{ id: 'imp1', round: 'r1', approved_by: 'Lucas', state: 'active', spent_usd: 0, cap_enabled: true, cost_cap_usd: 50, max_pods: 2, counts: {} }],
  tasks: [
    { id: 't1', import_id: 'imp1', round: 'r1', shot: 'archival-080', kind: 'run', state: 'held', needs_approval: [OVER.folder], held_reason: HELD },
    { id: 't2', import_id: 'imp1', round: 'r1', shot: 'archival-084', kind: 'run', state: 'held', held_reason: 'The input is not on the volume.' },
  ], active: 2,
})
/** Answer the next window.confirm and keep what it asked. */
function answer(page, accept) {
  const asked = []
  page.on('dialog', (d) => { asked.push({ type: d.type(), message: d.message() }); accept ? d.accept() : d.dismiss() })
  return asked
}

test.describe('Queue: a held run that needs an approval', () => {
  const open = async (page, api) => { api.state.queue = heldQueue(); await page.goto('/'); await queueTab(page, 'imports'); return page.getByTestId('queue-task') }

  test('only the task with needs_approval offers it; Cancel in the confirm sends nothing', async ({ page, api }) => {
    const asked = answer(page, false)
    const task = await open(page, api)
    await expect(task.first()).toContainText('WRITES OVER')
    await expect(page.getByTestId('queue-approve-overwrite')).toHaveCount(1)
    await expect(task.nth(1).getByTestId('queue-approve-overwrite')).toHaveCount(0)
    await task.first().getByTestId('queue-approve-overwrite').click()
    await expect.poll(() => asked.length).toBe(1)
    expect(asked[0].type).toBe('confirm')
    expect(asked[0].message).toContain(HELD)
    expect(asked[0].message).toContain('cannot be got back')
    await page.waitForTimeout(500)
    expect(api.state.approvals).toBeUndefined()
    expect(api.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/queue/tasks/'))).toEqual([])
  })

  test('accepting sends the approval under the import\'s name and the button goes', async ({ page, api }) => {
    answer(page, true)
    const task = await open(page, api)
    await task.first().getByTestId('queue-approve-overwrite').click()
    await expect.poll(() => api.state.approvals).toEqual([{ id: 't1', approved_by: 'Lucas' }])
    await expect(page.getByTestId('queue-approve-overwrite')).toHaveCount(0)
  })

  test('Retry is not a yes: it sends no approval and asks nothing', async ({ page, api }) => {
    const asked = answer(page, true)
    const task = await open(page, api)
    await task.first().getByTestId('queue-retry').click()
    await expect.poll(() => api.calls.filter((c) => c.path === '/queue/tasks/t1/retry').length).toBe(1)
    expect(api.state.approvals).toBeUndefined()
    expect(asked).toEqual([])
  })

  test('BUG: a refused approval is said and stays on screen', async ({ page, api }) => {
    answer(page, true); api.state.approveFail = 'Task t1 is not waiting for an approval.'
    const task = await open(page, api)
    await task.first().getByTestId('queue-approve-overwrite').click()
    await expect.poll(() => api.state.approvals?.length).toBe(1)
    await page.waitForTimeout(1000)
    await expect(page.getByTestId('queue-modal')).toContainText(api.state.approveFail, { timeout: 3000 })
  })
})

test.describe('Run Workflows: a refused manual run', () => {
  const run = async (page) => {
    await page.goto('/')
    await podCard(page, 'ComfyUI-Dev').getByTestId('pod-run-workflows').click()
    const dlg = page.getByTestId('runflows-modal')
    await expect(dlg.getByTestId('runflows-file')).toHaveCount(3)
    await dlg.getByTestId('runflows-run').click()
    return dlg
  }

  test('no: nothing is sent again and the refusal is shown', async ({ page, api }) => {
    api.state.needsApproval = HELD
    const asked = answer(page, false)
    const dlg = await run(page)
    await expect(dlg).toContainText('WRITES OVER')
    expect(asked).toEqual([{ type: 'confirm', message: `${HELD}\n\nRun anyway?` }])
    expect(api.state.runflowBodies).toHaveLength(1)
    expect(api.state.runflowBodies[0]).not.toHaveProperty('overwrite_ok')
    expect(api.state.ranFlows).toBeUndefined()
  })

  test('yes: the same run is sent again with the approval', async ({ page, api }) => {
    api.state.needsApproval = HELD
    const asked = answer(page, true)
    await run(page)
    await expect.poll(() => api.state.runflowBodies?.length).toBe(2)
    expect(api.state.runflowBodies[1]).toEqual({ ...api.state.runflowBodies[0], overwrite_ok: true })
    await expect.poll(() => api.state.ranFlows?.length).toBe(3)
    expect(asked).toHaveLength(1)
  })

  test('refused again after the yes: shown, asked once, no loop', async ({ page, api }) => {
    api.state.needsApproval = HELD; api.state.refuseAlways = true
    const asked = answer(page, true)
    const dlg = await run(page)
    await expect(dlg).toContainText('WRITES OVER')
    await page.waitForTimeout(500)
    expect(api.state.runflowBodies).toHaveLength(2)
    expect(asked).toHaveLength(1)
  })

  test('another refusal (an unfinished cache) is not offered an approval', async ({ page, api }) => {
    api.state.needsApproval = 'Not started: the depth cache is unfinished.'
    const asked = answer(page, true)
    const dlg = await run(page)
    await expect(dlg).toContainText('Not started: the depth cache is unfinished.')
    expect(asked).toEqual([])
    expect(api.state.runflowBodies).toHaveLength(1)
  })
})

test.describe('Failures: Retry of a graph that would write over files', () => {
  const REC = { id: 'f1', time: '2026-12-08T10:00:00', job_id: 'job-x', round: 'r1', shot: 'archival-080', graph: 'g.json', pod_id: 'pod-aaaaaaaa', pod_name: 'ComfyUI-Dev', stage: 'execute', message: 'CUDA out of memory', log_tail: [], missing_models: [], recovery: 'Retry', retryable: true, attempt: 1 }
  const retry = async (page, api) => {
    api.state.failures = [{ ...REC }]; api.state.needsApproval = HELD
    await page.goto('/'); await queueTab(page, 'generations')
    const row = page.locator('[data-testid="failure-row"][data-id="f1"]')
    await row.getByTestId('failure-retry').click()
    return row
  }

  test('no: nothing is sent again and the refusal is on the row', async ({ page, api }) => {
    const asked = answer(page, false)
    const row = await retry(page, api)
    await expect(row).toContainText('WRITES OVER')
    expect(asked).toEqual([{ type: 'confirm', message: `${HELD}\n\nRun anyway?` }])
    expect(api.state.failureRetryBodies).toEqual([{ id: 'f1' }])
    expect(api.state.failureRetries).toBeUndefined()
  })

  test('BUG: yes sends the retry again WITH the approval', async ({ page, api }) => {
    const asked = answer(page, true)
    await retry(page, api)
    await expect.poll(() => api.state.failureRetryBodies?.length).toBe(2)
    expect(asked).toHaveLength(1)
    expect(api.state.failureRetryBodies[1]).toEqual({ id: 'f1', overwrite_ok: true })
    await expect.poll(() => api.state.failureRetries).toEqual(['f1'])
  })
})
