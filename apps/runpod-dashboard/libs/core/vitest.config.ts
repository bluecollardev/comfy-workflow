import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// The core's own suite, run from the app: `npm run core:test`. Rooted here, so no Vue plugin and no DOM.
// testTimeout 60 s: a limit catches a hang, not a slow machine (Lucas, 2026-12-03). retry: a timing race on a loaded machine gets two more tries; a real failure fails all three. Speed assertions run only with PERF=1 (ADR-005, amendment 2026-12-03).
export default defineConfig({ root: dirname(fileURLToPath(import.meta.url)), test: { include: ['tests/**/*.test.ts'], environment: 'node', setupFiles: ['tests/setup.ts'], retry: 2, testTimeout: 60_000, hookTimeout: 60_000 } })
