import { test, expect, podCard, answerConfirm } from './fixtures'
import { t } from './i18n'

const openView = async (page) => { const b = page.getByTestId('pods-view-toggle'); if ((await b.getAttribute('aria-expanded')) !== 'true') await b.click() }   // the grouping switches are on a second, closed row

test.describe('dashboard', () => {
  test('a shot waiting for a free card is a placeholder pod card in its round, like a waiting Recreate, and Cancel stops the wait (ADR-079)', async ({ page, api }) => {
    api.state.queue = { active: 2, imports: [{ id: 'imp1', round: 'canalv2/nf-round', state: 'active' }], tasks: [
      { id: 'tw1', import_id: 'imp1', round: 'canalv2/nf-round', shot: 'nf-shot-1', kind: 'run', state: 'waiting', pod_id: null, gpu: 'rtxpro6000', attempts: 3, retry_at: '2026-12-04T20:15:00Z' },
      { id: 'tw2', import_id: 'imp1', round: 'canalv2/nf-round', shot: 'nf-shot-2', kind: 'run', state: 'waiting', pod_id: null },   // waits for something else (no card try yet): no placeholder
    ] }
    await page.goto('/')
    await openView(page)
    await page.getByTestId('pods-round-toggle').check()
    const card = page.getByTestId('pod-wait-card')
    await expect(card).toHaveCount(1)
    await expect(card).toContainText('nf-shot-1')
    await expect(card.getByTestId('pod-wait-text')).toContainText('Waiting for a free rtxpro6000')
    await expect(card.getByTestId('pod-wait-text')).toContainText('tried 3×')
    await expect(page.getByTestId('round-section').filter({ has: card })).toHaveAttribute('data-round', 'canalv2/nf-round')
    await card.getByTestId('pod-wait-cancel').click()
    await expect(page.getByTestId('pod-wait-card')).toHaveCount(0)
    expect(api.state.cancelledTasks).toEqual(['tw1'])
  })


  test('Select Stopped picks several stopped pods and deletes them together after one confirmation', async ({ page }) => {
    await page.goto('/')
    const toggle = page.getByTestId('pods-select-toggle')
    await expect(toggle).toHaveText(t('dashboard.selectStopped'))
    await toggle.click()
    await expect(page.getByTestId('pods-select-bar')).toBeVisible()
    await expect(page.getByTestId('pod-pick')).toHaveCount(1)   // only the stopped pod has a checkbox (the fixture has one)
    await expect(page.getByTestId('pods-delete-selected')).toBeDisabled()
    await page.getByTestId('pods-select-all').click()
    await expect(page.getByTestId('pods-select-count')).toContainText('1 of 1')
    await page.getByTestId('pods-delete-selected').click()
    await expect(page.getByTestId('confirm-message')).toContainText('• ComfyUI-Batch')
    await expect(page.getByTestId('confirm-message')).toContainText(t('dashboard.noSavedLog'))   // no saved log for it in the fixture
    await answerConfirm(page, false)   // No: nothing is deleted, the selection stays
    await expect(page.getByTestId('pods-select-count')).toContainText('1 of 1')
    await page.getByTestId('pods-delete-selected').click()
    await answerConfirm(page, true)
    await expect(page.locator('.toast, [data-testid="toast"]').last()).toContainText(t('toast.podDeleted'))
    await expect(page.getByTestId('pods-select-bar')).toHaveCount(0)   // all done: selection mode ends
  })


  test('shows stats and a card per pod', async ({ page }) => {
    await page.goto('/')

    await expect(page.locator('.stat-card', { hasText: 'Total pods' })).toContainText('3')
    await expect(page.locator('.stat-card', { hasText: 'Running' })).toContainText('1')
    await expect(page.locator('.stat-card', { hasText: 'Stopped' })).toContainText('1')
    await expect(page.getByTestId('pods-count')).toHaveText('3')

    const dev = podCard(page, 'ComfyUI-Dev')
    await expect(dev.getByTestId('pod-status')).toHaveText(t('pod.statuses.running'))
    await expect(dev).toContainText('RTX 4090')
    await expect(dev).toContainText('24 GB')
    await expect(dev).toContainText('2h 2m')
    await expect(dev.getByRole('link', { name: /Open/ })).toHaveAttribute('href', 'https://pod-a.proxy.runpod.io:8188')
    await expect(dev).not.toContainText('ssh root@pod-a.proxy.runpod.io')   // SSH and the image are under Details, not on the card
    await dev.getByTestId('pod-details-toggle').click()
    await expect(dev.getByTestId('pod-ssh')).toHaveText('ssh root@pod-a.proxy.runpod.io')
    await dev.getByTestId('pod-details-toggle').click()
    await expect(dev.getByRole('button', { name: 'Stop' })).toBeVisible()

    await expect(podCard(page, 'ComfyUI-Batch').getByRole('button', { name: 'Resume' })).toBeVisible()
    await expect(podCard(page, 'ComfyUI-Test').getByTestId('pod-status')).toHaveText(t('pod.statuses.starting'))
  })

  test('stop, resume and delete hit the API and refresh the list', async ({ page, api }) => {
    await page.goto('/')
    const dev = podCard(page, 'ComfyUI-Dev')

    await dev.getByRole('button', { name: 'Stop' }).click()
    await expect(dev.getByRole('button', { name: 'Resume' })).toBeVisible()
    expect(api.calls).toContainEqual(expect.objectContaining({ method: 'POST', path: '/pods/pod-aaaaaaaa/stop' }))

    await dev.getByRole('button', { name: 'Resume' }).click()
    await expect(dev.getByRole('button', { name: 'Stop' })).toBeVisible()
    expect(api.calls).toContainEqual(expect.objectContaining({ method: 'POST', path: '/pods/pod-aaaaaaaa/resume' }))

    await podCard(page, 'ComfyUI-Test').getByRole('button', { name: 'Delete' }).click()
    await answerConfirm(page, true)
    await expect(page.locator('.card.h-100')).toHaveCount(2)
    expect(api.calls).toContainEqual(expect.objectContaining({ method: 'DELETE', path: '/pods/pod-cccccccc' }))
  })

  test('delete does nothing when the confirm is dismissed', async ({ page, api }) => {
    await page.goto('/')
    await podCard(page, 'ComfyUI-Test').getByRole('button', { name: 'Delete' }).click()
    await answerConfirm(page, false)
    await expect(page.locator('.card.h-100')).toHaveCount(3)
    expect(api.calls.filter((c) => c.method === 'DELETE')).toHaveLength(0)
  })

  test('shows the API error when an action fails', async ({ page, api }) => {
    api.state.failures['POST /pods/pod-aaaaaaaa/stop'] = 'RunPod says no'
    await page.goto('/')
    await podCard(page, 'ComfyUI-Dev').getByRole('button', { name: 'Stop' }).click()
    await expect(page.getByRole('alert')).toContainText('Stop pod failed: RunPod says no')
    await expect(page.locator('.toast-container .toast').first()).toContainText('Stop pod failed: RunPod says no')
  })

  test('empty account shows zeros and the empty state', async ({ page, api }) => {
    api.state.pods = []
    await page.goto('/')
    await expect(page.locator('.stat-card', { hasText: 'Total pods' })).toContainText('0')
    await expect(page.getByText('No pods')).toBeVisible()
  })

  test('dashboard load failure is reported', async ({ page, api }) => {
    api.state.failures['GET /dashboard'] = 'RUNPOD_API_KEY not set'
    await page.goto('/')
    await expect(page.getByRole('alert')).toContainText('RUNPOD_API_KEY not set')
  })

  test('refresh button re-fetches the dashboard', async ({ page, api }) => {
    await page.goto('/')
    await expect(page.locator('.card.h-100')).toHaveCount(3)
    const before = api.calls.filter((c) => c.path === '/dashboard').length
    api.state.pods.pop()
    await page.getByRole('button', { name: 'Refresh' }).click()
    await expect(page.locator('.card.h-100')).toHaveCount(2)
    expect(api.calls.filter((c) => c.path === '/dashboard').length).toBe(before + 1)
  })

  test('pause all stops every running pod and says so', async ({ page, api }) => {
    await page.goto('/')
    await page.getByTestId('pause-all').click()
    await expect(page.getByTestId('toast').first()).toContainText('2 pod(s) stopped')
    expect(api.calls.filter((c) => /\/pods\/[^/]+\/stop$/.test(c.path)).map((c) => c.path).sort()).toEqual(['/pods/pod-aaaaaaaa/stop', '/pods/pod-cccccccc/stop'])
    await expect(page.getByTestId('pause-all')).toBeDisabled()
  })
})

test.describe('Pod list grouped by datacenter', () => {
  test('a toggle groups the pods under their datacenter (off: the plain list); groups in name order, each with a count', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByTestId('pod-group')).toHaveCount(0)   // the plain list until the toggle is on
    await expect(page.locator('[data-testid="pod-card"]')).toHaveCount(3)
    await openView(page)
    await page.getByTestId('pods-group-toggle').check({ force: true })
    const groups = page.getByTestId('pod-group')
    await expect(groups).toHaveCount(2)
    await expect(groups.nth(0)).toHaveAttribute('data-dc', 'CA-MTL-1')
    await expect(groups.nth(1)).toHaveAttribute('data-dc', 'EU-RO-1')
    await expect(groups.nth(1).getByTestId('pod-group-title')).toContainText('2')
    await expect(groups.nth(1).locator('[data-testid="pod-card"]')).toHaveCount(2)
    await expect(groups.nth(0).locator('[data-testid="pod-card"]')).toHaveCount(1)
  })

  test('a Credits Remaining card shows the account balance and how long it lasts; it warns as it runs low and is left out when RunPod does not say', async ({ page, api }) => {
    await page.goto('/')
    const card = page.getByTestId('stat-credits')
    await expect(card).toContainText(t('stats.credits')); await expect(card.getByTestId('stat-value')).toHaveText('$36.42')
    await expect(card.getByTestId('stat-sub')).toContainText('about 29 days left'); await expect(card.getByTestId('stat-sub')).toContainText('$0.05/h')
    await expect(card.locator('.stat-card')).toHaveCSS('border-left-color', /./)
    api.state.credits = { balance: 12.5, spend_per_hr: 1.18, spend_limit: 80, hours_left: 10.6, level: 'low' }
    await page.reload()
    await expect(page.getByTestId('stat-credits').getByTestId('stat-sub')).toContainText('about 11 h left')
    api.state.credits = { balance: 3.1, spend_per_hr: 1.18, spend_limit: 80, hours_left: 2.6, level: 'critical' }
    await page.reload()
    await expect(page.getByTestId('stat-credits').getByTestId('stat-value')).toHaveText('$3.10')
    api.state.credits = null
    await page.reload()
    await expect(page.getByTestId('stat-credits')).toHaveCount(0)
    await expect(page.getByTestId('stat-total')).toBeVisible()
  })

  test('the stat cards are all the same height, with or without a line under the value', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByTestId('stat-credits')).toBeVisible()   // the only card with a second line
    const heights = await page.locator('.stat-card').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)))
    expect(heights.length).toBeGreaterThanOrEqual(4)
    expect(new Set(heights).size).toBe(1)
    const value = await page.getByTestId('stat-total').getByTestId('stat-value').evaluate((e) => parseFloat(getComputedStyle(e).fontSize))
    expect(value).toBeLessThan(30)   // the values are smaller than the old fs-1 (40px)
  })
})

test('the top bar reads Connect, Shared, Queue, History, Settings, Pause all, Refresh', async ({ page }) => {
  await page.goto('/')
  const ids = await page.locator('nav [data-testid], .navbar [data-testid]').evaluateAll((els) => els.map((e) => e.dataset.testid).filter((id) => ['open-connect', 'open-shared', 'open-queue', 'open-history', 'open-config', 'pause-all', 'refresh'].includes(id)))
  expect(ids).toEqual(['open-connect', 'open-shared', 'open-queue', 'open-history', 'open-config', 'pause-all', 'refresh'])
})

test('the content below the nav bar is wide (up to 1680px) and never wider than the window', async ({ page }) => {
  const width = async () => (await page.locator('.app-content').boundingBox()).width
  await page.setViewportSize({ width: 2200, height: 900 }); await page.goto('/')
  expect(await width()).toBeLessThanOrEqual(1680); expect(await width()).toBeGreaterThan(1500)
  await page.setViewportSize({ width: 1440, height: 900 })
  expect(await width()).toBeGreaterThan(1380); expect(await width()).toBeLessThanOrEqual(1440)   // a MacBook screen: the whole width, never more
  await page.setViewportSize({ width: 1000, height: 900 })
  expect(await width()).toBeLessThanOrEqual(1000)
})

test('Pause all, Refresh and Settings are icons without labels; each shows the app tooltip below it, even Pause all when it is disabled', async ({ page, api }) => {
  await page.goto('/')
  await expect(page.getByTestId('pod-card').first()).toBeVisible()
  for (const [id, label] of [['pause-all', t('app.pauseAll')], ['refresh', t('app.refresh')], ['open-config', t('app.configuration')]]) {
    const b = page.getByTestId(id)
    await expect(b).toHaveText('')                                                       // no label, only the icon
    await b.locator('..').hover()
    const tip = page.locator('.app-tip')
    await expect(tip).toHaveText(label)
    const [bb, tb] = [await b.boundingBox(), await tip.boundingBox()]
    expect(tb.y, `${id}: the tooltip is below the button`).toBeGreaterThan(bb.y + bb.height - 1)
    await page.mouse.move(0, 400)
  }
  api.state.pods = []
  await page.getByTestId('refresh').click()
  await expect(page.getByTestId('pause-all')).toBeDisabled()
  await page.getByTestId('pause-all').locator('..').hover()
  await expect(page.locator('.app-tip')).toHaveText(t('app.pauseAll'))                   // a disabled button's tooltip still shows
})

test('any icon-only button gets the app tooltip, and its slow native title goes', async ({ page }) => {
  await page.goto('/')
  const copy = page.getByTestId('pod-copy-id').first()
  await expect(copy).toBeVisible()
  await copy.hover()
  await expect(page.locator('.app-tip')).toHaveText(t('pod.copyId'))
  await expect(copy).not.toHaveAttribute('title', /.+/)
})

// Lucas, 2026-12-07: "why are these not visible in bincs copy" / "can you group the waiting cards by round / shot": 49 waiting cards pushed the running pods off the screen.
test('many waiting shots are one block per round, below the pods, with a line per shot when opened', async ({ page, api }) => {
  const retry_at = new Date(Date.now() + 60000).toISOString()
  api.state.queue = { imports: [], tasks: Array.from({ length: 6 }, (_, i) => ({ id: `w${i}`, kind: 'run', state: 'waiting', round: 'nf-v030', shot: `nf-${40 + i}`, gpus: ['b200', 'a100'], gpu: 'b200', gpu_count: 2, retry_at, attempts: 1, events: [] })) }
  await page.goto('/')
  const group = page.getByTestId('pod-wait-group')
  await expect(group.getByTestId('pod-wait-group-count')).toContainText('6 waiting · 6 shots')
  await expect(group.getByTestId('pod-wait-group-cards')).toHaveText('2x b200 or a100')
  await expect(page.getByTestId('pod-wait-card')).toHaveCount(0)
  await group.getByTestId('pod-wait-group-toggle').click()
  await expect(group.getByTestId('pod-wait-shot')).toHaveCount(6)
  await page.screenshot({ path: process.env.SHOT_WAIT || 'test-results/wait-group.png' })
})
