import { readFileSync } from 'node:fs'
import { test, expect } from './fixtures'

// The navbar shows the app's version to the right of "RunPod Manager" (Lucas, 2026-12-12). It is package.json's version, put in by vite.config.js.
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

test('the navbar shows the app version to the right of the name, and the modals\' headers do not', async ({ page }) => {
  await page.goto('/')
  const navbar = page.getByTestId('navbar')
  const v = navbar.getByTestId('app-version')
  await expect(v).toHaveText(`v${version}`)
  await expect(v).toHaveAttribute('title', `RunPod Manager version ${version}`)
  const [name, ver] = await Promise.all([navbar.locator('.app-brand-name').boundingBox(), v.boundingBox()])
  expect(ver.x).toBeGreaterThanOrEqual(name.x + name.width - 0.5)                  // to the right of the name
  expect(Math.abs(ver.y + ver.height / 2 - (name.y + name.height / 2))).toBeLessThan(6)   // on the same line
  await page.getByTestId('open-config').click()
  await expect(page.getByTestId('app-version')).toHaveCount(1)                      // the navbar's only
})
