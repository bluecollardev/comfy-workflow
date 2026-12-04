import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseArgs } from './run-watch.mjs'

// scripts/run-watch.mjs is a thin CLI over core.runwatch (observing mode); the report, the events and "writes nothing to the History" are tested with the core (libs/core/tests/runwatch.test.ts).
test('the command line: defaults, flags, every at least 15 s', () => {
  const d = parseArgs([], new Date('2026-12-04T13:44:49Z'))
  assert.equal(d.every_s, 60); assert.equal(d.hours, 12); assert.equal(d.match, ''); assert.equal(d.once, false)
  assert.match(d.out, /run-reports\/2026-12-04T13-44-49$/)
  const o = parseArgs(['--every', '5', '--match', 'nf-4k', '--hours', '2', '--out', '/tmp/x', '--once'])
  assert.deepEqual({ ...o }, { every_s: 15, hours: 2, match: 'nf-4k', once: true, out: '/tmp/x' })
})
test('the script keeps no copy of the run logic: it goes through core.runwatch', () => {
  const src = readFileSync(new URL('./run-watch.mjs', import.meta.url), 'utf8')
  assert.match(src, /core\.runwatch\.observe/); assert.match(src, /core\.runwatch\.tick/); assert.match(src, /core\.runwatch\.report/)
  assert.doesNotMatch(src, /comfyruns|buildReport|history\.record/)
})
