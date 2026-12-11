#!/usr/bin/env node
// The RunPod availability report: every card type each datacenter offers, in stock or not, as a PDF (docs/AVAILABILITY-REPORT.md).
//   node scripts/availability-report.mjs [--out DIR] [--no-pdf] [--open] [--from availability.json]     (or ./start.sh availability ...)
// Reads RunPod through the core (libs/core/dist, build it first: `npm run core:build`) and writes, in --out
// (default ~/.config/runpod-pod-manager/availability-reports/<time>/):
//   runpod-availability-all-datacenters-<date>.pdf    the report (headless Chrome prints the HTML; bookmarks per datacenter)
//   runpod-availability-all-datacenters-<date>.html   the same as a page
//   runpod-availability-all-datacenters-<date>.json   what was read: render it again with --from, no RunPod calls
// Read-only: three kinds of GraphQL query (listed datacenters and their cards; card names and memory; lowestPrice per datacenter and pod size). It starts,
// stops and creates nothing, and spends nothing. The RunPod key is RUNPOD_API_KEY, .env, or the app's settings (Default Configuration).
//
// What RunPod does NOT report is how many physical GPUs a datacenter has: totalCount, rentedCount, rentalPercentage, maxUnreservedGpuCount and
// availableGpuCounts come back empty for every card (checked 2026-12-11). So "how many" is card types, and the pod sizes (1, 2, 4, 8 GPUs in one pod)
// RunPod will place now, which lowestPrice(gpuCount: N) answers with a stock level.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const COUNTS = [1, 2, 4, 8]
const FLAGS = new Set(['--out', '--from', '--no-pdf', '--open', '--help', '-h'])

/** The options of a command line. `unknown` lists any flag this script does not have. Pure. */
export function parseArgs(argv, now = new Date(), home = homedir()) {
  const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d }
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return {
    out: arg('out', join(home, '.config', 'runpod-pod-manager', 'availability-reports', stamp)), from: arg('from', ''),
    pdf: !argv.includes('--no-pdf'), open: argv.includes('--open'), help: argv.includes('--help') || argv.includes('-h'),
    unknown: argv.filter((a) => a.startsWith('-') && !FLAGS.has(a)),
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const retry = async (f, tries = 4) => { for (let a = 1; ; a++) { try { return await f() } catch (e) { if (a >= tries) throw e; await sleep(2500) } } }

/**
 * Read RunPod: the listed datacenters with every card each offers (available or not), the card names and memory, and for each datacenter and pod size the
 * stock level of the cheapest pod RunPod would place (secure cloud: what a pod on a network volume pays). Returns the data the report is built from.
 * `core` is the built core (libs/core/dist/index.js); `say` gets progress lines.
 */
export async function collect(core, { apiKey, counts = COUNTS, say = () => {} } = {}) {
  const client = { apiKey, cache: false }   // cache:false: a report is a fresh read, not the app's two-minute cache
  const read = (q) => { if (!/^\s*query\b/.test(q)) throw new Error('availability-report is read-only: queries only'); return retry(() => core.runpod.graphql(q, client)) }
  const avail = await retry(() => core.runpod.datacenterAvailability(client))
  const types = await read('query { gpuTypes { id displayName memoryInGb } }')
  const info = new Map((types?.gpuTypes || []).map((g) => [g.id, g]))
  const ids = avail.map((d) => d.id)
  // sizes[datacenter][card][count] = the stock level; price1[card] = the lowest one-GPU price anywhere
  const sizes = {}, price1 = {}
  for (let n = 0; n < ids.length; n += 3) {   // three datacenters a query: RunPod answers 500 to a bigger one now and then
    const chunk = ids.slice(n, n + 3)
    const body = chunk.flatMap((dc, i) => counts.map((c) => `a${i}_c${c}: gpuTypes { id lowestPrice(input:{gpuCount:${c}, dataCenterId:${JSON.stringify(dc)}, secureCloud:true}) { uninterruptablePrice stockStatus } }`)).join(' ')
    let d
    try { d = await read(`query { ${body} }`) } catch (e) { say(`sizes for ${chunk.join(', ')} not read: ${e.message}`); continue }
    chunk.forEach((dc, i) => counts.forEach((c) => {
      for (const g of d?.[`a${i}_c${c}`] || []) {
        const lp = g.lowestPrice
        if (!lp?.stockStatus || lp.stockStatus === 'None') continue
        ;((sizes[dc] ||= {})[g.id] ||= {})[c] = lp.stockStatus
        if (c === 1 && lp.uninterruptablePrice != null) price1[g.id] = Math.min(price1[g.id] ?? Infinity, lp.uninterruptablePrice)
      }
    }))
    say(`pod sizes read for ${Math.min(n + 3, ids.length)} of ${ids.length} datacenters`)
    await sleep(600)
  }
  const inTable = new Set(Object.values(core.gpus.GPUS).map((g) => g.id))   // the cards the app can make a pod with (libs/core/src/gpus.ts)
  return {
    read_at: new Date().toISOString(), secure_cloud: true, counts,
    datacenters: avail.map((dc) => ({
      id: dc.id, s3: core.pods.S3_DATACENTERS.has(dc.id),
      cards: dc.cards.map((c) => ({
        id: c.id, name: c.name || info.get(c.id)?.displayName || c.id, vram: info.get(c.id)?.memoryInGb ?? null, available: c.available, stock: c.stock,
        runs: inTable.has(c.id), price: Number.isFinite(price1[c.id]) ? price1[c.id] : null,
        sizes: Object.fromEntries(counts.map((n) => [n, sizes[dc.id]?.[c.id]?.[n] ?? null])),
      })),
    })),
  }
}

const E = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const byMemory = (a, b) => (b.vram || 0) - (a.vram || 0) || a.name.localeCompare(b.name)

/** The region of a datacenter by its id's prefix (US-CA-2 is United States, CA-MTL-1 Canada, EU-RO-1 and EUR-IS-1 Europe, AP-IN-1 Asia Pacific, OC-AU-1 Oceania), in the order the summary lists them. */
export const REGIONS = ['Europe', 'United States', 'Canada', 'Asia Pacific', 'Oceania']
export function regionOf(id) {
  const p = String(id).split('-')[0]
  return { EU: 'Europe', EUR: 'Europe', US: 'United States', CA: 'Canada', AP: 'Asia Pacific', OC: 'Oceania' }[p] || 'Other'
}
const byRegion = (a, b) => (REGIONS.indexOf(regionOf(a.id)) + 1 || 99) - (REGIONS.indexOf(regionOf(b.id)) + 1 || 99) || a.id.localeCompare(b.id)

/**
 * The numbers the report shows, in two groups: the datacenters whose network volumes RunPod serves over S3 and the ones without. Each group has, per datacenter,
 * available + unavailable = total (`perDc`, ordered by region, then id), the datacenters that offer no cards (`none`), the datacenters with their cards sorted by memory (`withCards`), and
 * per card type its datacenters (`cards`: total, available, unavailable, and where each pod size can be placed, all within the group).
 * `noSize` lists the cards RunPod calls available but could place in no pod size. Pure.
 */
export function summarise(data) {
  const dcs = [...data.datacenters].sort((a, b) => a.id.localeCompare(b.id))
  const noSize = dcs.flatMap((d) => d.cards.filter((c) => c.available && !data.counts.some((n) => c.sizes[n])).map((c) => `${d.id} ${c.name}`))
  const group = (s3) => {
    const own = dcs.filter((d) => !!d.s3 === s3)
    const withCards = own.filter((d) => d.cards.length).map((d) => ({ ...d, cards: [...d.cards].sort(byMemory) }))
    const perDc = withCards.map((d) => { const available = d.cards.filter((c) => c.available).length; return { id: d.id, region: regionOf(d.id), s3: !!d.s3, available, unavailable: d.cards.length - available, total: d.cards.length } }).sort(byRegion)
    const cards = new Map()
    for (const d of withCards) for (const c of d.cards) {
      const k = cards.get(c.id) || { id: c.id, name: c.name, vram: c.vram, runs: c.runs, total: [], available: [], unavailable: [], sizes: Object.fromEntries(data.counts.map((n) => [n, []])) }
      k.total.push(d.id); (c.available ? k.available : k.unavailable).push(d.id)
      for (const n of data.counts) if (c.sizes[n]) k.sizes[n].push(d.id)
      cards.set(c.id, k)
    }
    return { s3, title: s3 ? 'S3-compatible datacenters' : 'Datacenters without S3', withCards, perDc, none: own.filter((d) => !d.cards.length).map((d) => d.id), cards: [...cards.values()].sort(byMemory) }
  }
  return { groups: [group(true), group(false)], noSize }
}

/** "2026-12-11 10:22 UTC" */
export const readAt = (data) => data.read_at.replace('T', ' ').slice(0, 16) + ' UTC'

/** The report as one HTML page (A4 landscape when printed). Pure. */
export function buildHtml(data) {
  const s = summarise(data), at = readAt(data), cols = data.counts
  const cell = (v) => `<td>${v ? E(v) : '-'}</td>`
  const name = (c) => E(c.name) + (c.runs ? '' : ' *')
  const out = []
  out.push(`<h1>RunPod GPU availability, all datacenters</h1><p class="sub">Read ${at} from RunPod (secure cloud), through the app. Every card type each datacenter offers, in stock or not.</p>`)
  out.push(`<h2>How to read it</h2><ul>
<li><b>Total = available + unavailable.</b> Every card type a datacenter offers is a row, with a <b>Status</b> column. <b>Available</b> means RunPod reports stock (Low, Medium or High). <b>Unavailable</b> is the same card type with none to place right now (stock level "Out of stock").</li>
<li><b>RunPod does not report how many physical GPUs there are.</b> Every count field it has (<code>totalCount</code>, <code>rentedCount</code>, <code>rentalPercentage</code>, <code>maxUnreservedGpuCount</code>, <code>availableGpuCounts</code>) came back empty for every card, in every datacenter. So "how many" here is <b>card types</b>, and which pod sizes can be placed: ${cols.map((n) => n + 'x').join(', ')} GPUs in one pod (our app creates pods of 1, 2 or 4). A level in a size column means a pod of that many GPUs can be placed at that stock level; <b>-</b> means it cannot.</li>
<li>$/GPU-h is the card's lowest hourly price per GPU anywhere it is in stock now (a list price, not a datacenter's); a config costs the count times that. <b>-</b> means it is in stock nowhere.</li>
<li>A network volume works only in its own datacenter. Ours (<code>brynley-rounds-eu-ro-1</code>) is in EU-RO-1. <b>S3</b> marks datacenters whose volumes the app can reach without a pod.</li>
<li><b>Greyed out:</b> we can only use S3-compatible datacenters, so the datacenters without S3 are greyed out wherever they appear. They are listed for reference and are not usable.</li>
<li>* the app has no entry for this card in its GPU table (AMD, or a card it does not offer), so it cannot make a pod with it. Stock changes by the minute.</li></ul>`)
  const sizeHead = cols.map((n) => `<th>${n}x</th>`).join('')
  out.push('<h2>Totals</h2><p>Per datacenter, in two groups: the datacenters whose network volumes RunPod serves over its S3 API, and the ones without. Each group is ordered by region (Europe, United States, Canada, Asia Pacific, Oceania), then by datacenter. We can only use the S3-compatible ones; the others are greyed out.</p>')
  for (const g of s.groups) {
    out.push(`<h3 class="grp ${g.s3 ? 's3' : 'nos3 dim'}">${g.title} <span class="tot">${g.perDc.length} offer cards${g.s3 ? '' : ', not usable by us'}</span></h3>`)
    out.push(`<table${g.s3 ? '' : ' class="dim"'}><thead><tr><th>Region</th><th>Datacenter</th><th>Available</th><th>Unavailable</th><th>Total</th></tr></thead><tbody>`)
    for (const d of g.perDc) out.push(`<tr><td>${E(d.region)}</td><td><b>${E(d.id)}</b></td><td>${d.available}</td><td>${d.unavailable}</td><td><b>${d.total}</b></td></tr>`)
    out.push('</tbody></table>')
    if (g.none.length) out.push(`<p>Offering no cards now: ${E(g.none.join(', '))}.</p>`)
  }
  for (const g of s.groups) {
    out.push(`<h2 class="grp ${g.s3 ? 's3' : 'nos3 dim'} brk">By datacenter: ${g.title}</h2>`)
    if (g.s3) out.push('<p>RunPod serves these datacenters\' network volumes over its S3 API: the app can list, upload and download without a pod.</p>')
    else out.push('<p class="dim">Greyed out: we can only use S3-compatible datacenters. These have no S3 API for volumes (files reach a volume only through a pod), so they are listed for reference and are not usable.</p>')
    for (const d of g.withCards) {
      const a = d.cards.filter((c) => c.available).length
      out.push(`<h3${g.s3 ? '' : ' class="dim"'}>${E(d.id)}${d.id === 'EU-RO-1' ? ' (our volume)' : ''} <span class="tot">${d.cards.length} card types = ${a} available + ${d.cards.length - a} unavailable</span></h3>`)
      out.push(`<table class="dc${g.s3 ? '' : ' dim'}"><thead><tr><th>Card</th><th>GB</th><th>$/GPU-h</th><th>Status</th><th>Stock level</th>${sizeHead}</tr></thead><tbody>`)
      for (const c of d.cards) {
        out.push(`<tr><td>${name(c)}</td><td>${c.vram ?? ''}</td><td>${c.price != null ? '$' + c.price.toFixed(2) : '-'}</td><td>${c.available ? 'Available' : 'Unavailable'}</td><td>${c.available ? E(c.stock) : 'Out of stock'}</td>${cols.map((n) => cell(c.available ? c.sizes[n] : null)).join('')}</tr>`)
      }
      out.push('</tbody></table>')
    }
  }
  out.push('<h2 class="brk">By card, across datacenters</h2><p>Datacenters that offer each card type, within each group: available + unavailable = total. The size columns list where a pod of that many GPUs can be placed.</p>')
  for (const g of s.groups) {
    out.push(`<h3 class="grp ${g.s3 ? 's3' : 'nos3 dim'}">${g.title}</h3><table${g.s3 ? '' : ' class="dim"'}><thead><tr><th>Card</th><th>GB</th><th>Available</th><th>Unavailable</th><th>Total</th>${sizeHead}</tr></thead><tbody>`)
    for (const c of g.cards) out.push(`<tr><td><b>${name(c)}</b></td><td>${c.vram ?? ''}</td><td>${c.available.length}</td><td>${c.unavailable.length}</td><td><b>${c.total.length}</b></td>${cols.map((n) => `<td>${c.sizes[n].length ? E(c.sizes[n].join(', ')) : '<span class="mute">-</span>'}</td>`).join('')}</tr>`)
    out.push('</tbody></table>')
  }
  if (s.noSize.length) out.push(`<p class="mute">Reported available by RunPod, but no pod size (${cols.join(', ')}) could be priced at that moment (${s.noSize.length}): ${E(s.noSize.join('; '))}. They show Available and their stock level, with "-" in the size columns.</p>`)
  const css = `@page{size:A4 landscape;margin:12mm 12mm 14mm;@bottom-right{content:counter(page);font:9px -apple-system,Helvetica,sans-serif;color:#666}@bottom-left{content:'RunPod GPU availability, all datacenters (read ${at})';font:9px -apple-system,Helvetica,sans-serif;color:#999}}
body{font:11px/1.4 -apple-system,Helvetica,Arial,sans-serif;color:#1a1a1a;margin:0}h1{font-size:22px;margin:0 0 4px}.sub{color:#555;margin:0 0 6px}
h2{font-size:15px;margin:18px 0 6px;border-bottom:1px solid #ccc;padding-bottom:3px;break-after:avoid}h3{font-size:12.5px;margin:14px 0 4px;break-after:avoid}.tot{font-weight:400;color:#555;font-size:11px;margin-left:6px}
table{border-collapse:collapse;width:100%;margin:4px 0 8px;font-size:10px}th,td{border:1px solid #ddd;padding:2px 6px;text-align:left;vertical-align:top}th{background:#f3f4f6}thead{display:table-header-group}tr{break-inside:avoid}
.mute{color:#888}code{font:10px ui-monospace,Menlo,monospace;background:#f1f1f1;padding:0 3px}
table.dc{table-layout:fixed}table.dc th:nth-child(1){width:24%}table.dc th:nth-child(2){width:6%}table.dc th:nth-child(3){width:9%}table.dc th:nth-child(4){width:12%}table.dc th:nth-child(5){width:13%}table.dc th:nth-child(n+6){width:9%}
ul{margin:4px 0;padding-left:18px}li{margin:2px 0}h3+table{break-before:avoid}
.grp.s3{border-left:5px solid #0b6b2e;padding-left:8px}.grp.nos3{border-left:5px solid #c4c7cc;padding-left:8px}
.dim,table.dim td,table.dim th,h3.dim .tot{color:#a3a6ab}table.dim th{background:#f6f6f6}table.dim td{background:#fafafa}table.dim,table.dim th,table.dim td{border-color:#e8e8e8}table.dim td b{font-weight:400}.brk{break-before:page}`
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>RunPod GPU availability, all datacenters (${at})</title><style>${css}</style></head><body>${out.join('\n')}</body></html>`
}

/** Chrome (or Chromium, or Edge) to print the PDF with: $CHROME_PATH, the Mac apps, then the names Linux uses. null when there is none. */
export function findChrome(env = process.env, exists = existsSync, which = (c) => spawnSync('which', [c], { encoding: 'utf8' }).stdout.trim()) {
  if (env.CHROME_PATH && exists(env.CHROME_PATH)) return env.CHROME_PATH
  for (const p of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']) if (exists(p)) return p
  for (const c of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) { const p = which(c); if (p) return p }
  return null
}

/** Print an HTML file to a PDF with headless Chrome (a bookmark per heading). True when the file was written. */
export function printPdf(chrome, htmlPath, pdfPath) {
  spawnSync(chrome, ['--headless=new', '--disable-gpu', '--no-sandbox', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'availability-chrome-'))}`, '--no-pdf-header-footer', '--generate-pdf-document-outline', `--print-to-pdf=${pdfPath}`, pathToFileURL(htmlPath).href], { stdio: 'ignore', timeout: 120_000 })
  return existsSync(pdfPath)
}

const USAGE = `usage: availability-report.mjs [--out DIR] [--no-pdf] [--open] [--from availability.json]
  --out DIR        where to write the PDF, HTML and JSON (default ~/.config/runpod-pod-manager/availability-reports/<time>/)
  --no-pdf         write the HTML and JSON only
  --open           open the PDF when done (macOS)
  --from FILE      build the report from a saved .json instead of reading RunPod (no key needed)
  CHROME_PATH=...  the browser that prints the PDF, if it is not Chrome, Chromium or Edge in the usual place`

async function main() {
  const o = parseArgs(process.argv.slice(2))
  if (o.help) { console.log(USAGE); return }
  if (o.unknown.length) { console.error(`unknown option ${o.unknown.join(' ')}\n${USAGE}`); process.exit(2) }
  const say = (s) => console.log(`${new Date().toTimeString().slice(0, 8)} ${s}`)
  let data
  if (o.from) { data = JSON.parse(readFileSync(o.from, 'utf8')); say(`read ${o.from}`) } else {
    const core = await import(new URL('../libs/core/dist/index.js', import.meta.url).href)
    const apiKey = process.env.RUNPOD_API_KEY || core.settings.lookup('RUNPOD_API_KEY')
    if (!apiKey) { console.error('RUNPOD_API_KEY not set: export it or save it in the app\'s Settings'); process.exit(2) }
    say('reading RunPod: datacenters, cards, pod sizes (about a minute)')
    data = await collect(core, { apiKey, say })
  }
  const s = summarise(data)
  mkdirSync(o.out, { recursive: true })
  const base = join(o.out, `runpod-availability-all-datacenters-${data.read_at.slice(0, 10)}`)
  writeFileSync(`${base}.json`, JSON.stringify(data, null, 1)); writeFileSync(`${base}.html`, buildHtml(data))
  for (const g of s.groups) {
    const rows = g.perDc.reduce((n, d) => n + d.total, 0), free = g.perDc.reduce((n, d) => n + d.available, 0)
    say(`${g.title}: ${g.perDc.length} offer cards, ${rows} card rows = ${free} available + ${rows - free} unavailable${g.none.length ? `; none offered in ${g.none.join(', ')}` : ''}`)
  }
  if (!o.pdf) { say(`written: ${base}.html and .json`); return }
  const chrome = findChrome()
  if (!chrome || !printPdf(chrome, `${base}.html`, `${base}.pdf`)) { console.error(`no PDF: ${chrome ? 'Chrome did not write it' : 'no Chrome, Chromium or Edge found (set CHROME_PATH)'}. The page is ${base}.html: print it to PDF from any browser.`); process.exit(1) }
  say(`PDF: ${base}.pdf`)
  if (o.open && process.platform === 'darwin') spawnSync('open', [`${base}.pdf`])
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e.message || e); process.exit(1) })
