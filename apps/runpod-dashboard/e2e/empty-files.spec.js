import { test, expect, answerConfirm } from './fixtures'

// ADR-088: a run that could not write to the volume offers Find Empty Files; they are shown, and removed only on a yes.
test('Queue: Find Empty Files lists them and removes them only after a yes', async ({ page, api }) => {
  const task = (id, over) => ({ id, import_id: 'imp1', kind: 'run', round: 'nf-v030', shot: id, events: [], depends_on: [], ...over })
  api.state.queue = { imports: [{ id: 'imp1', round: 'nf-v030', state: 'done', approved_by: 'Lucas', spent_usd: 0 }], tasks: [task('nf-45', { state: 'failed', error: 'Failed to write pixel data' }), task('nf-46', { state: 'failed', error: 'Prompt outputs failed validation' })] }
  const files = ['comfy-shared/output/nf/nf-45/LEFT/1.dpx', 'comfy-shared/output/nf/nf-45/LEFT/2.dpx']
  const removed = []
  await page.route('**/volumes/empty-files', async (r) => {
    if (r.request().method() === 'POST') { removed.push(r.request().postDataJSON()); return r.fulfill({ json: { removed: 2, skipped: 0, failed: [] } }) }
    return r.fulfill({ json: { volume_id: 'vol1', files, locked: 0, truncated: false } })
  })
  await page.goto('/')
  await page.getByTestId('open-queue').click()
  const q = page.getByTestId('queue-modal')
  await q.getByTestId('queue-tab-imports').click()
  await expect(q.getByTestId('queue-empty-files')).toHaveCount(1)   // only the run the volume failed
  await expect(q.getByTestId('queue-empty-files')).toHaveText('Find Empty Files')
  await q.getByTestId('queue-empty-files').click()
  await expect(page.getByTestId('confirm-message')).toContainText('nf-45/LEFT/2.dpx')
  await answerConfirm(page, false)
  expect(removed).toHaveLength(0)
  await q.getByTestId('queue-empty-files').click()
  await answerConfirm(page, true)
  await expect.poll(() => removed).toEqual([{ volume: 'vol1', files }])
})
