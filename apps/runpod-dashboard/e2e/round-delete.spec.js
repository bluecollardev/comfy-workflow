import { test, expect, podCard, answerConfirm } from './fixtures'
import { t } from './i18n'

// Deleting a group (a round): one confirmation offers the round with its stopped pods, or the round alone; running pods are never deleted; what could not be deleted stays and is named.
const ROUND = 'canalv2-qc72-v002'
const section = (page) => page.locator(`[data-testid="round-section"][data-round="${ROUND}"]`)
function group(api) {
  const [dev, batch, other] = api.state.pods
  for (const p of [dev, batch, other]) Object.assign(p, { round: ROUND, round_label: ROUND })
  Object.assign(dev, { status: 'running' }); Object.assign(batch, { status: 'stopped' }); Object.assign(other, { status: 'stopped' })
  return { dev, batch, other }
}

test('Delete Round And Pods removes the stopped pods and the group, keeps the running one, and the group stays gone after a reload', async ({ page, api }) => {
  const { dev, batch, other } = group(api)
  await page.goto('/')
  await section(page).getByTestId('round-delete').click()
  await expect(page.getByTestId('confirm-ok')).toHaveText(t('dashboard.roundDeleteAll', { n: 2 }))
  await expect(page.getByTestId('confirm-alt')).toHaveText(t('dashboard.roundRemoveOnly'))
  const message = await answerConfirm(page, true)
  expect(message).toContain(batch.name)
  expect(message).toContain(other.name)
  expect(message).toContain(t('dashboard.roundKeepsRunning', { n: 1 }))
  await expect(section(page)).toHaveCount(0)
  expect(api.state.pods.map((p) => p.id)).toEqual([dev.id])
  await page.reload()
  await expect(podCard(page, dev.name)).toBeVisible()
  await expect(section(page)).toHaveCount(0)
})

test('Cancel deletes nothing; Remove Round Only keeps every pod', async ({ page, api }) => {
  group(api)
  await page.goto('/')
  await section(page).getByTestId('round-delete').click()
  await answerConfirm(page, false)
  await expect(section(page)).toHaveCount(1)
  await section(page).getByTestId('round-delete').click()
  await page.getByTestId('confirm-alt').click()
  await expect(section(page)).toHaveCount(0)
  expect(api.state.pods).toHaveLength(3)
  expect(api.state.pods.some((p) => p.round)).toBe(false)
})

test('a pod that cannot be deleted stays in its group and is named', async ({ page, api }) => {
  const { batch, other } = group(api)
  api.state.refuseDelete = [other.id]
  await page.goto('/')
  await section(page).getByTestId('round-delete').click()
  await answerConfirm(page, true)
  await expect(page.getByTestId('toast').filter({ hasText: t('dashboard.deleteLeft', { n: 1, total: 2, names: other.name }) })).toBeVisible()
  await expect(section(page)).toHaveCount(1)
  await expect(section(page).getByTestId('round-count')).toContainText('2')
  expect(api.state.pods.map((p) => p.id)).not.toContain(batch.id)
  expect(api.state.pods.find((p) => p.id === other.id).round).toBe(ROUND)
})

test('Select mode: Exit Selection beside Delete Selected leaves it, and so does Esc', async ({ page }) => {
  await page.goto('/')
  for (const leave of [() => page.getByTestId('pods-select-exit').click(), () => page.keyboard.press('Escape')]) {
    await page.getByTestId('pods-select-toggle').click()
    await expect(page.getByTestId('pods-select-bar')).toBeVisible()
    await leave()
    await expect(page.getByTestId('pods-select-bar')).toHaveCount(0)
  }
})
