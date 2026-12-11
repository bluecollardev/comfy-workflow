// The availability report against the REAL RunPod (docs/AVAILABILITY-REPORT.md): `./start.sh availability-live`, or
//   RUNPOD_LIVE=1 node --test --test-timeout=300000 scripts/availability-report.live.test.mjs
// Read-only: GraphQL queries only. Nothing is created, started, stopped or spent. Skipped without RUNPOD_LIVE=1 or without a key
// (RUNPOD_API_KEY, .env, or the app's settings). Not in the gate (`npm test`): it needs the network and a key, and stock moves by the minute,
// so it asserts what must hold whatever the stock is, never a number of cards.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { buildHtml, collect, findChrome, summarise } from './availability-report.mjs'

const LIVE = !!process.env.RUNPOD_LIVE
const core = LIVE ? await import('../libs/core/dist/index.js') : null
const apiKey = LIVE ? process.env.RUNPOD_API_KEY || core.settings.lookup('RUNPOD_API_KEY') : ''
const skip = !LIVE ? 'set RUNPOD_LIVE=1 (./start.sh availability-live)' : !apiKey ? 'no RUNPOD_API_KEY (the environment, .env or the app\'s settings)' : false
const SCRIPT = fileURLToPath(new URL('./availability-report.mjs', import.meta.url))
const LEVELS = ['Low', 'Medium', 'High']

// One real read, shared by the tests that look at its data. `sent` is every query the report itself sent through the core's graphql.
const sent = []
let reading
const read = () => (reading ||= collect({ ...core, runpod: { ...core.runpod, graphql: (q, c) => { sent.push(q); return core.runpod.graphql(q, c) } } }, { apiKey }))

test('live: reads RunPod (queries only): datacenters, cards with a status, pod sizes with a level', { skip, timeout: 240_000 }, async () => {
  const d = await read()
  assert.ok(Date.now() - Date.parse(d.read_at) < 5 * 60_000, 'read_at is the time of the read')
  assert.ok(d.datacenters.length >= 10, `RunPod lists ${d.datacenters.length} datacenters`)
  assert.ok(sent.length >= 2 && sent.every((q) => /^\s*query\b/.test(q)) && !sent.some((q) => /mutation/i.test(q)), 'only queries were sent')
  for (const dc of d.datacenters) {
    assert.equal(dc.s3, core.pods.S3_DATACENTERS.has(dc.id), `${dc.id}: the S3 flag is the core's S3_DATACENTERS`)
    for (const c of dc.cards) {
      assert.ok(c.id && c.name, `${dc.id}: a card has an id and a name`)
      assert.equal(typeof c.available, 'boolean', `${dc.id} ${c.name}: available is a boolean`)
      if (c.available) assert.ok(c.stock, `${dc.id} ${c.name}: an available card has a stock level`)
      for (const n of d.counts) assert.ok(c.sizes[n] === null || LEVELS.includes(c.sizes[n]), `${dc.id} ${c.name} ${n}x: ${c.sizes[n]} is a stock level or nothing`)
    }
  }
  assert.ok(d.datacenters.some((dc) => dc.cards.some((c) => c.sizes[1])), 'somewhere a one-GPU pod can be placed')
})

test('live: on the real data available + unavailable = total in every datacenter, and S3 and non-S3 never mix', { skip, timeout: 240_000 }, async () => {
  const d = await read(), s = summarise(d), [s3, other] = s.groups
  for (const g of s.groups) for (const x of g.perDc) assert.equal(x.available + x.unavailable, x.total, `${x.id}: ${x.available} + ${x.unavailable} = ${x.total}`)
  assert.ok(s3.perDc.every((x) => core.pods.S3_DATACENTERS.has(x.id)) && other.perDc.every((x) => !core.pods.S3_DATACENTERS.has(x.id)))
  assert.equal(s3.perDc.length + s3.none.length + other.perDc.length + other.none.length, d.datacenters.length, 'every datacenter is in exactly one group')
  for (const g of s.groups) for (const c of g.cards) assert.equal(c.available.length + c.unavailable.length, c.total.length, `${c.name}: available + unavailable = total`)
  // the S3 datacenters this project depends on are listed by RunPod (if EU-RO-1, our volume's, is not, the report is the first thing to say so)
  assert.ok(d.datacenters.some((x) => x.id === 'EU-RO-1'), 'RunPod lists EU-RO-1, where our volume is')
})

test('live: the page has a row for every card; the S3 datacenters are not greyed out and the others are', { skip, timeout: 240_000 }, async () => {
  const d = await read(), html = buildHtml(d), withCards = d.datacenters.filter((x) => x.cards.length)
  assert.equal((html.match(/<td>(?:Available|Unavailable)<\/td>/g) || []).length, d.datacenters.reduce((n, x) => n + x.cards.length, 0), 'one status cell per card')
  assert.equal((html.match(/<table class="dc">/g) || []).length, withCards.filter((x) => x.s3).length, 'a plain table for each S3 datacenter')
  assert.equal((html.match(/<table class="dc dim">/g) || []).length, withCards.filter((x) => !x.s3).length, 'a greyed table for each other')
  assert.ok(!/Check<\/th>|class="sum"|All \d+ datacenters/.test(html))
})

test('live: ./start.sh availability writes the JSON, the HTML and a PDF, and --from renders the same page again with no RunPod call', { skip, timeout: 300_000 }, () => {
  const out = mkdtempSync(join(tmpdir(), 'availability-live-'))
  const run = (...args) => spawnSync('node', [SCRIPT, ...args], { encoding: 'utf8', timeout: 240_000, env: { ...process.env, RUNPOD_API_KEY: apiKey } })
  const pdf = !!findChrome()
  const r = run('--out', out, ...(pdf ? [] : ['--no-pdf']))
  assert.equal(r.status, 0, r.stdout + r.stderr)
  const json = readdirSync(out).find((f) => f.endsWith('.json'))
  assert.match(json || '', /^runpod-availability-all-datacenters-\d{4}-\d{2}-\d{2}\.json$/, 'the JSON is named for the read date')
  const base = join(out, json.replace(/\.json$/, ''))
  for (const ext of ['json', 'html']) assert.ok(existsSync(`${base}.${ext}`), `${ext} written`)
  if (pdf) { assert.ok(existsSync(`${base}.pdf`), 'pdf written'); assert.equal(readFileSync(`${base}.pdf`).subarray(0, 5).toString(), '%PDF-') }
  const again = mkdtempSync(join(tmpdir(), 'availability-live-'))
  const r2 = spawnSync('node', [SCRIPT, '--from', `${base}.json`, '--out', again, '--no-pdf'], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, RUNPOD_API_KEY: '' } })
  assert.equal(r2.status, 0, r2.stdout + r2.stderr)
  assert.equal(readFileSync(join(again, basename(base) + '.html'), 'utf8'), readFileSync(`${base}.html`, 'utf8'), '--from gives the same page')
  assert.equal(run('--wat').status, 2, 'an unknown option is refused')
})

test('live canary: RunPod still reports no physical GPU counts (when this fails, the report can show real counts)', { skip, timeout: 120_000 }, async () => {
  const f = ['totalCount', 'rentedCount', 'rentalPercentage', 'maxUnreservedGpuCount', 'availableGpuCounts']
  const q = `query { gpuTypes { id lowestPrice(input:{gpuCount:1, dataCenterId:"EU-RO-1", secureCloud:true}) { ${f.join(' ')} } } }`
  const d = await core.runpod.graphql(q, { apiKey, cache: false })
  const filled = d.gpuTypes.flatMap((g) => f.filter((k) => g.lowestPrice?.[k] != null && !(Array.isArray(g.lowestPrice[k]) && !g.lowestPrice[k].length)).map((k) => `${g.id}.${k}`))
  assert.deepEqual(filled, [], 'RunPod now reports GPU counts: use them in the report and rewrite "RunPod does not report how many physical GPUs there are" (docs/AVAILABILITY-REPORT.md)')
})
