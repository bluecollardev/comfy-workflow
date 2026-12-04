import { test, expect, modal } from './fixtures'
import { t } from './i18n'

const openHistory = async (page) => {
  await page.getByTestId('open-history').click()
  const dialog = page.getByTestId('history-modal')
  await expect(dialog).toBeVisible()
  return dialog
}

test.describe('history', () => {
  test('Jobs tab shows jobs with state, size and error', async ({ page }) => {
    await page.goto('/')
    const d = await openHistory(page)
    await d.getByRole('tab', { name: t('history.tabJobs') }).click()
    await expect(d.getByTestId('history-job-row')).toHaveCount(2)
    await expect(d.getByTestId('history-jobs')).toContainText('round-3')
    await expect(d.getByTestId('history-jobs')).toContainText('3.0 MB')
    await expect(d.getByTestId('history-jobs')).toContainText('rsync: connection reset')
    await expect(d.getByTestId('history-state').nth(1)).toHaveText('failed')
  })

  test('Jobs & changes lists change events newest first, with their origin', async ({ page }) => {
    await page.goto('/')
    const d = await openHistory(page)
    await d.getByRole('tab', { name: t('history.tabJobs') }).click()
    await expect(d.getByTestId('history-change-row')).toHaveCount(1)
    const row = d.getByTestId('history-change-row')
    await expect(row.getByTestId('history-change-area')).toHaveText(t('history.area_volume'))
    await expect(row.getByTestId('history-change-action')).toHaveText('resized')
    await expect(row).toContainText('comfy-workspace')
    await expect(row).toContainText('120 GB to 200 GB')
    await expect(row.getByTestId('history-via-mcp')).toHaveAttribute('title', t('history.viaMcpTitle', { tool: 'resize_volume', who: 'Lucas' }))
    // the change (14:00) is above the two jobs (13:30, 13:00)
    await expect(d.getByTestId('history-jobs').locator('tbody tr').first()).toHaveAttribute('data-testid', 'history-change-row')
    await expect(d.getByTestId('history-job-row').first().getByTestId('history-via-app')).toHaveText(t('history.viaApp'))
  })

  test('empty states', async ({ page, api }) => {
    api.state.history = { events: [], spend: { total: 0, running_now: 0, sessions: [], by_day: [], note: '' }, runs: { 'pod-aaaaaaaa': [] }, logs: { 'pod-aaaaaaaa': { entries: [], truncated: false } } }
    await page.goto('/')
    const d = await openHistory(page)
    await d.getByRole('tab', { name: t('history.tabJobs') }).click()
    await expect(d.getByTestId('history-jobs-empty')).toBeVisible()
  })

  test('Export saves JSON and CSV files', async ({ page }) => {
    await page.goto('/')
    const d = await openHistory(page)
    const grab = async (item) => {
      await d.getByTestId('history-export').locator('button').first().click()
      const [dl] = await Promise.all([page.waitForEvent('download'), d.getByTestId(item).click()])
      return dl.suggestedFilename()
    }
    expect(await grab('history-export-json')).toBe('history-all.json')
    expect(await grab('history-export-csv-events')).toBe('history-events.csv')
    expect(await grab('history-export-csv-spend')).toBe('history-spend.csv')
  })

  test('the open window updates by itself (a poll in a browser, a push in the app)', async ({ page, api }) => {
    await page.goto('/')
    const d = await openHistory(page)
    await d.getByRole('tab', { name: t('history.tabJobs') }).click()
    const before = await d.getByTestId('history-job-row').count()
    api.state.history.events.unshift({ ts: '2026-11-04T10:00:00Z', kind: 'job', job: 'sync', state: 'done', what: 'Appeared-elsewhere', pod_name: 'x' })
    await expect(d.getByTestId('history-job-row')).toHaveCount(before + 1, { timeout: 12000 })
    await expect(d.getByTestId('history-jobs')).toContainText('Appeared-elsewhere')
  })

  test('Jobs & Changes filters: kind, state, where it came from and a search, with a count and a way back', async ({ page }) => {
    await page.goto('/')
    const d = await openHistory(page)
    await d.getByRole('tab', { name: t('history.tabJobs') }).click()
    const count = d.getByTestId('history-jobs-count')
    await expect(count).toHaveText(t('history.filterCount', { n: 3, of: 3 }))
    await expect(d.getByTestId('history-jobs-clear')).toHaveCount(0)
    await d.getByTestId('history-jobs-kind').selectOption('changes')
    await expect(d.getByTestId('history-change-row')).toHaveCount(1); await expect(d.getByTestId('history-job-row')).toHaveCount(0)
    await d.getByTestId('history-jobs-kind').selectOption('job:sync')
    await expect(d.getByTestId('history-job-row')).toHaveCount(1); await expect(d.getByTestId('history-jobs')).toContainText('ComfyUI-Shared')
    await d.getByTestId('history-jobs-kind').selectOption('')
    await d.getByTestId('history-jobs-state').selectOption('failed')
    await expect(d.getByTestId('history-job-row')).toHaveCount(1); await expect(d.getByTestId('history-change-row')).toHaveCount(0)   // a change has no state
    await d.getByTestId('history-jobs-state').selectOption('')
    await d.getByTestId('history-jobs-via').selectOption('mcp')
    await expect(d.getByTestId('history-change-row')).toHaveCount(1); await expect(d.getByTestId('history-job-row')).toHaveCount(0)
    await d.getByTestId('history-jobs-via').selectOption('')
    await d.getByTestId('history-jobs-text').fill('connection reset')
    await expect(count).toHaveText(t('history.filterCount', { n: 1, of: 3 }))
    await d.getByTestId('history-jobs-text').fill('nothing like this')
    await expect(d.getByTestId('history-jobs-nomatch')).toBeVisible()
    await d.getByTestId('history-jobs-clear').click()
    await expect(count).toHaveText(t('history.filterCount', { n: 3, of: 3 }))
    await expect(d.getByTestId('history-jobs-text')).toHaveValue('')
  })

  test('configuration changes are hidden until asked for (the switch, or the Configuration kind)', async ({ page }) => {
    await page.goto('/')
    const d = await openHistory(page)
    await d.getByRole('tab', { name: t('history.tabJobs') }).click()
    await expect(d.getByTestId('history-change-row')).toHaveCount(1)   // the volume change only
    await expect(d.getByTestId('history-jobs')).not.toContainText('Default Configuration')
    await expect(d.getByTestId('history-jobs-count')).toHaveText(t('history.filterCount', { n: 3, of: 3 }))
    await d.getByTestId('history-jobs-kind').selectOption('area:configuration')   // asking for them by kind shows them
    await expect(d.getByTestId('history-change-row')).toHaveCount(1); await expect(d.getByTestId('history-jobs')).toContainText('Default Configuration')
    await d.getByTestId('history-jobs-kind').selectOption('')
    await d.getByTestId('history-jobs-show-config').check({ force: true })
    await expect(d.getByTestId('history-change-row')).toHaveCount(2)
    await expect(d.getByTestId('history-jobs-count')).toHaveText(t('history.filterCount', { n: 4, of: 4 }))
  })

  test('long names, items and errors wrap inside their cells instead of widening the table', async ({ page, api }) => {
    const long = 'cgi-042-left-eye-plates-v013-final-graded-delivery_ProRes4444XQ_2048x858_24fps_rec709_gamma24_0001-0240.mov'
    api.state.history.events.unshift({ ts: '2026-11-04T09:00:00Z', kind: 'job', job: 'sync', state: 'failed', what: long, pod_name: 'ComfyUI-Dev', error: 'rsync: ' + long + ': connection reset by peer while sending the file list' })
    await page.goto('/')
    const d = await openHistory(page)
    await d.getByRole('tab', { name: t('history.tabJobs') }).click()
    const cell = d.getByTestId('history-job-row').first().locator('td').nth(2)
    await expect(cell).toContainText('cgi-042-left-eye')
    const box = await cell.boundingBox()
    expect(box.width).toBeLessThan(430)   // 26rem at most: the text wrapped
    const tab = d.getByTestId('history-jobs')
    expect(await tab.evaluate((el) => el.scrollWidth <= el.parentElement.clientWidth + 1)).toBe(true)   // and the table fits its window
  })

  test('Jobs & Changes pages: 100 per page by default, next and previous, the size, and a filter goes back to page one', async ({ page, api }) => {
    for (let i = 0; i < 127; i++) api.state.history.events.push({ ts: `2026-10-${String(1 + (i % 28)).padStart(2, '0')}T10:${String(i % 60).padStart(2, '0')}:00Z`, kind: 'job', job: 'pull', state: 'done', what: `bulk-round-${i}`, pod_name: 'ComfyUI-Dev', files: 1, bytes: 1024 })
    await page.goto('/')
    const d = await openHistory(page)
    await d.getByRole('tab', { name: t('history.tabJobs') }).click()
    await expect(d.getByTestId('history-jobs-page-size')).toHaveValue('100')
    await expect(d.getByTestId('history-jobs').locator('tbody tr')).toHaveCount(100)   // 130 rows in all: 129 jobs and the volume change (the configuration change is hidden)
    await expect(d.getByTestId('history-jobs-page')).toHaveText(t('history.pageOf', { n: 1, of: 2 }))
    await expect(d.getByTestId('history-jobs-range')).toHaveText(t('history.range', { from: 1, to: 100, of: 130 }))
    await expect(d.getByTestId('history-jobs-prev')).toBeDisabled()
    await d.getByTestId('history-jobs-next').click()
    await expect(d.getByTestId('history-jobs').locator('tbody tr')).toHaveCount(30)
    await expect(d.getByTestId('history-jobs-next')).toBeDisabled()
    await d.getByTestId('history-jobs-page-size').selectOption('10')
    await expect(d.getByTestId('history-jobs-page')).toHaveText(t('history.pageOf', { n: 1, of: 13 }))   // a size change goes back to page one
    await d.getByTestId('history-jobs-last').click()
    await expect(d.getByTestId('history-jobs-page')).toHaveText(t('history.pageOf', { n: 13, of: 13 }))
    await d.getByTestId('history-jobs-text').fill('bulk-round-1')   // 38 rounds match (1, 10-19, 100-126) at 10 a page
    await expect(d.getByTestId('history-jobs-page')).toHaveText(t('history.pageOf', { n: 1, of: 4 }))   // a filter goes back to page one too
  })
})
