import { defineConfig, devices } from '@playwright/test'

// The browser suite against the Vite dev server. PW_PORT runs it on another port (two checkouts side by
// side: 5173 reused by default would serve the other one's code).
const PORT = Number(process.env.PW_PORT || 5173)

export default defineConfig({
  expect: { timeout: 15_000 },   // a wait catches a hang, not a busy machine (Lucas, 2026-12-03; ADR-005 amendment)
  testDir: './e2e',
  fullyParallel: true,
  retries: 2,   // a timing race on a busy machine gets two more tries; a real failure fails all three (ADR-005 amendment 2026-12-03)
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npm run dev -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI && !process.env.PW_PORT,
  },
})
