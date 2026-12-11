// node --test scripts/availability-report.test.mjs: the availability report's numbers and page (docs/AVAILABILITY-REPORT.md). No RunPod calls.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COUNTS, buildHtml, collect, findChrome, parseArgs, readAt, regionOf, summarise } from './availability-report.mjs'

const card = (id, name, vram, stock, sizes = {}, runs = true) => ({ id, name, vram, available: !!stock, stock, runs, price: stock ? 2.5 : null, sizes: { 1: null, 2: null, 4: null, 8: null, ...sizes } })
const data = {
  read_at: '2026-12-11T10:22:52.403Z', counts: COUNTS, secure_cloud: true,
  datacenters: [
    // US-CA-2 has 9 card types: 4 available, 5 not (Lucas's example)
    { id: 'US-CA-2', s3: true, cards: [
      card('h100', 'H100 SXM', 80, 'Low', { 1: 'Low', 2: 'Low', 4: 'Low' }), card('a100', 'A100 SXM', 80, null), card('b200', 'B200', 180, 'Low', { 1: 'Low', 2: 'Low' }),
      card('4090', 'RTX 4090', 24, null), card('h200', 'H200 SXM', 141, 'Low', { 1: 'Low', 2: 'Low' }), card('4000ada', 'RTX 4000 Ada', 20, null),
      card('h100nvl', 'H100 NVL', 94, 'Low', { 1: 'Low' }), card('a5000', 'RTX A5000', 24, null), card('pro6000', 'RTX PRO 6000', 96, null) ] },
    { id: 'EU-RO-1', s3: true, cards: [card('h100', 'H100 SXM', 80, null), card('mi300x', 'MI300X', 192, null, {}, false), card('4500', 'RTX PRO 4500', 32, 'Medium', { 1: 'Medium', 2: 'Medium', 4: 'Low' })] },
    { id: 'EU-NL-1', s3: false, cards: [card('b300', 'B300', 288, 'Low', { 1: 'Low', 2: 'Low', 4: 'Low' }), card('l40s', 'L40S', 48, null)] },
    { id: 'AP-IN-1', s3: false, cards: [card('h100', 'H100 SXM', 80, 'Low', { 1: 'Low', 2: 'Low', 4: 'Low' })] },
    { id: 'AP-IN-3', s3: false, cards: [] },
    { id: 'US-NE-1', s3: true, cards: [card('x', 'RTX Odd', 16, 'Low')] },   // RunPod says available, no pod size could be priced
  ],
}

test('parseArgs: the defaults, the flags, and unknown flags named', () => {
  const o = parseArgs([], new Date('2026-12-11T10:22:52Z'), '/home/x')
  assert.equal(o.out, '/home/x/.config/runpod-pod-manager/availability-reports/2026-12-11T10-22-52')
  assert.deepEqual([o.pdf, o.open, o.from, o.help, o.unknown], [true, false, '', false, []])
  const p = parseArgs(['--out', '/tmp/o', '--no-pdf', '--open', '--from', 'a.json', '--wat'])
  assert.deepEqual([p.out, p.pdf, p.open, p.from, p.unknown], ['/tmp/o', false, true, 'a.json', ['--wat']])
})

test('summarise: two groups, S3 and not, and in each datacenter available + unavailable = total', () => {
  const s = summarise(data)
  assert.deepEqual(s.groups.map((g) => [g.title, g.perDc.map((d) => d.id)]), [['S3-compatible datacenters', ['EU-RO-1', 'US-CA-2', 'US-NE-1']], ['Datacenters without S3', ['EU-NL-1', 'AP-IN-1']]])
  const ca = s.groups[0].perDc.find((d) => d.id === 'US-CA-2')
  assert.deepEqual([ca.total, ca.available, ca.unavailable], [9, 4, 5])
  for (const g of s.groups) for (const d of g.perDc) assert.equal(d.available + d.unavailable, d.total)
  assert.deepEqual(s.groups[1].none, ['AP-IN-3'])   // a datacenter with no cards is named in its own group, not in a table
  assert.deepEqual(s.noSize, ['US-NE-1 RTX Odd'])
})

test('summarise: the summary lists the S3 group first, and within a group by region (Europe, United States, Canada, Asia Pacific, Oceania), then datacenter', () => {
  const ids = ['US-WA-1', 'OC-AU-1', 'AP-JP-1', 'CA-MTL-3', 'EUR-IS-1', 'US-CA-2', 'EU-CZ-1', 'EUR-NO-1', 'CA-MTL-1', 'AP-IN-1']
  const many = { ...data, datacenters: ids.map((id) => ({ id, s3: false, cards: [card('x', 'X', 8, 'Low', { 1: 'Low' })] })).concat([{ id: 'US-KS-2', s3: true, cards: [card('x', 'X', 8, 'Low', { 1: 'Low' })] }]) }
  const [s3, no] = summarise(many).groups
  assert.deepEqual(s3.perDc.map((d) => d.id), ['US-KS-2'])
  assert.deepEqual(no.perDc.map((d) => d.id), ['EU-CZ-1', 'EUR-IS-1', 'EUR-NO-1', 'US-CA-2', 'US-WA-1', 'CA-MTL-1', 'CA-MTL-3', 'AP-IN-1', 'AP-JP-1', 'OC-AU-1'])
  assert.deepEqual(no.perDc.slice(0, 3).map((d) => d.region), ['Europe', 'Europe', 'Europe'])
  assert.ok(buildHtml(many).indexOf('<td>Europe</td><td><b>EU-CZ-1</b>') < buildHtml(many).indexOf('<td>United States</td><td><b>US-CA-2</b>'))
  assert.deepEqual(['EU-RO-1', 'EUR-IS-1', 'US-NC-3', 'CA-MTL-4', 'AP-IN-2', 'OC-AU-1', 'XX-1'].map(regionOf), ['Europe', 'Europe', 'United States', 'Canada', 'Asia Pacific', 'Oceania', 'Other'])
})

test('summarise: per card, the datacenters of its group only, with where each pod size can be placed', () => {
  const [s3, no] = summarise(data).groups
  const h100 = s3.cards.find((c) => c.id === 'h100')
  assert.deepEqual([h100.total, h100.available, h100.unavailable], [['EU-RO-1', 'US-CA-2'], ['US-CA-2'], ['EU-RO-1']])
  assert.deepEqual(h100.sizes[4], ['US-CA-2'])
  assert.equal(no.cards.find((c) => c.id === 'h100').total.join(), 'AP-IN-1')   // the non-S3 group does not count US-CA-2's H100
  assert.deepEqual(s3.cards.map((c) => c.vram), [...s3.cards.map((c) => c.vram)].sort((a, b) => b - a))   // biggest card first
})

test('buildHtml: every card is a row with Status, Stock level and the sizes; no check column, no all-datacenter total, nothing greyed', () => {
  const html = buildHtml(data)
  assert.match(html, /US-CA-2 <span class="tot">9 card types = 4 available \+ 5 unavailable<\/span>/)
  assert.match(html, /<th>Region<\/th><th>Datacenter<\/th><th>Available<\/th><th>Unavailable<\/th><th>Total<\/th>/)
  assert.ok(!/Check/.test(html) && !/class="sum"/.test(html) && !/All \d+ datacenters/.test(html) && !/class="out"/.test(html))
  assert.equal((html.match(/<td>Unavailable<\/td><td>Out of stock<\/td>/g) || []).length, 8)   // 5 in US-CA-2, 1 H100 + 1 MI300X in EU-RO-1, 1 L40S
  assert.match(html, /<td>H100 SXM<\/td><td>80<\/td><td>\$2\.50<\/td><td>Available<\/td><td>Low<\/td><td>Low<\/td><td>Low<\/td><td>Low<\/td><td>-<\/td>/)
  for (const n of COUNTS) assert.match(html, new RegExp(`<th>${n}x</th>`))
})

test('buildHtml: the S3 datacenters and the others are separate sections, in the totals, by datacenter and by card', () => {
  const html = buildHtml(data)
  const at = (re) => html.search(re)
  const totals = at(/<h2>Totals/), byDc = at(/By datacenter: S3-compatible datacenters/), byDcNo = at(/By datacenter: Datacenters without S3/), byCard = at(/By card, across datacenters/)
  assert.ok(totals < at(/<h3 class="grp s3">S3-compatible datacenters <span class="tot">3 offer cards/) && at(/<h3 class="grp s3">S3-compatible/) < at(/<h3 class="grp nos3 dim">Datacenters without S3 <span class="tot">2 offer cards, not usable by us/))
  assert.ok(byDc > 0 && byDc < byDcNo && byDcNo < byCard)
  // an S3 datacenter's table is inside the S3 section only
  assert.ok(at(/<h3>US-CA-2 /) > byDc && at(/<h3>US-CA-2 /) < byDcNo)
  assert.ok(at(/<h3 class="dim">AP-IN-1 /) > byDcNo && at(/<h3 class="dim">AP-IN-1 /) < byCard)
  assert.equal((html.match(/<h3 class="grp (?:s3|nos3 dim)">(?:S3-compatible datacenters|Datacenters without S3)<\/h3><table(?: class="dim")?>/g) || []).length, 2)   // by card: one table per group
  assert.match(html, /Offering no cards now: AP-IN-3\./)
  // we can only use S3 datacenters: the others are greyed out (class dim) in all three places, the S3 ones never are
  assert.equal((html.match(/<table class="dim">/g) || []).length, 2)   // totals and by card
  assert.equal((html.match(/<table class="dc dim">/g) || []).length, 2)   // EU-NL-1, AP-IN-1
  assert.ok(!/<h3 class="dim">(US-CA-2|EU-RO-1|US-NE-1)/.test(html) && /<h3 class="dim">AP-IN-1/.test(html) && /<h3 class="dim">EU-NL-1/.test(html))
  assert.ok(!/<table class="dim"><thead><tr><th>Region<\/th>[^]*?<b>US-CA-2<\/b>[^]*?<\/table>/.test(html.slice(html.search(/<h3 class="grp s3">/), html.search(/<h3 class="grp nos3 dim">/))))   // the S3 totals table is not dim
  assert.match(html, /Greyed out: we can only use S3-compatible datacenters/)
  assert.match(html, /EU-RO-1 \(our volume\)/)
})

test('buildHtml: cards outside the app\'s GPU table carry a *, a card RunPod calls available but no size could place is footnoted, text is escaped', () => {
  const html = buildHtml(data)
  assert.match(html, /<td>MI300X \*<\/td>/)
  assert.match(html, /Reported available by RunPod, but no pod size \(1, 2, 4, 8\) could be priced at that moment \(1\): US-NE-1 RTX Odd\./)
  const odd = JSON.parse(JSON.stringify(data)); odd.datacenters[0].cards[0].name = '<b>"A&B"</b>'
  assert.ok(buildHtml(odd).includes('&lt;b&gt;&quot;A&amp;B&quot;&lt;/b&gt;') && !buildHtml(odd).includes('<b>"A&B"</b>'))
})

test('readAt: the read time as UTC', () => assert.equal(readAt(data), '2026-12-11 10:22 UTC'))

test('findChrome: CHROME_PATH first, then the Mac apps, then names on PATH, else null', () => {
  const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  assert.equal(findChrome({ CHROME_PATH: '/x/chrome' }, (p) => p === '/x/chrome', () => ''), '/x/chrome')
  assert.equal(findChrome({}, (p) => p === mac, () => ''), mac)
  assert.equal(findChrome({}, () => false, (c) => (c === 'chromium' ? '/usr/bin/chromium' : '')), '/usr/bin/chromium')
  assert.equal(findChrome({ CHROME_PATH: '/gone' }, () => false, () => ''), null)
})

test('collect: reads datacenters, card names and pod sizes through the core, queries only, and merges them', async () => {
  const queries = []
  const core = {
    gpus: { GPUS: { h100: { id: 'NVIDIA H100 80GB HBM3' } } }, pods: { S3_DATACENTERS: new Set(['EU-RO-1']) },
    runpod: {
      datacenterAvailability: async () => [{ id: 'EU-RO-1', cards: [{ id: 'NVIDIA H100 80GB HBM3', name: 'H100 SXM', available: true, stock: 'Low' }, { id: 'AMD MI300X', name: 'MI300X', available: false, stock: null }] }, { id: 'AP-IN-3', cards: [] }],
      graphql: async (q) => {
        queries.push(q)
        if (/gpuTypes \{ id displayName/.test(q)) return { gpuTypes: [{ id: 'NVIDIA H100 80GB HBM3', displayName: 'H100 SXM', memoryInGb: 80 }] }
        const lp = (stockStatus, uninterruptablePrice) => ({ id: 'NVIDIA H100 80GB HBM3', lowestPrice: { stockStatus, uninterruptablePrice } })
        return { a0_c1: [lp('Low', 4.39)], a0_c2: [lp('Low', 4.39)], a0_c4: [lp('None', null)], a0_c8: [lp(null, null)], a1_c1: [], a1_c2: [], a1_c4: [], a1_c8: [] }
      },
    },
  }
  const d = await collect(core, { apiKey: 'k' })
  assert.ok(queries.length === 2 && queries.every((q) => /^\s*query\b/.test(q)) && !queries.some((q) => /mutation/i.test(q)))
  assert.deepEqual(d.datacenters.map((x) => [x.id, x.s3, x.cards.length]), [['EU-RO-1', true, 2], ['AP-IN-3', false, 0]])
  const [h, mi] = d.datacenters[0].cards
  assert.deepEqual([h.name, h.vram, h.available, h.stock, h.runs, h.price, h.sizes], ['H100 SXM', 80, true, 'Low', true, 4.39, { 1: 'Low', 2: 'Low', 4: null, 8: null }])
  assert.deepEqual([mi.runs, mi.available, mi.price, mi.vram], [false, false, null, null])
})
