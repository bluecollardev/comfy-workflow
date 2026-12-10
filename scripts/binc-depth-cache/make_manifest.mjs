// Builds copy.py for Binc: the depth caches that are in Wasabi right now (bucket path nf-v030-production/<shot>/depth_cache/...), each with a read-only signed link, embedded in one self-contained Python file.
// Run: node make_manifest.mjs --out <folder> [--days 120] [--reports <folder with nf-XX.json reports>]
// It reads the Wasabi storage from the app's saved settings at run time (libs/core/dist); no key is stored in this file and none is written to copy.py (a link carries the access key ID, not the secret).
// Links use the older query signing (AWS signature v2), which Wasabi honours for any expiry; the standard signing is capped at 7 days.
import { createHmac } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d }
const out = resolve(arg('out', '.')), days = Number(arg('days', '120')), reports = arg('reports', '')
const dist = process.env.CORE_DIST || resolve(here, '../../apps/runpod-dashboard/libs/core/dist')
const core = await import(`${dist}/index.js`), storage = await import(`${dist}/storage.js`)
core.settings.applyToEnv()
const a = storage.storageAccess('wasabi')
const host = (a.endpoint || `https://s3.${a.region}.wasabisys.com`).replace(/^https?:\/\//, '')
const ls = await storage.aws(['s3api', 'list-objects-v2', '--bucket', a.bucket, '--prefix', `${a.prefix}nf-v030-production/`, '--query', 'Contents[?contains(Key, `/depth_cache/`)].[Key,Size,ETag]', '--output', 'text', ...a.common], a.env, { stallMs: 120000 })
if (ls.code !== 0) { console.error('listing failed:', ls.stderr.slice(0, 200)); process.exit(1) }
const expires = Math.floor(Date.now() / 1000) + days * 86400
const files = []
for (const line of ls.stdout.split('\n')) {
  const [key, size, etag] = line.split('\t'); const m = /nf-v030-production\/(nf-\d+)\/depth_cache\/(.+)$/.exec(key || ''); if (!m) continue
  const rel = m[2], seg = rel.split('/')[0], part = rel === 'DEPTH_CACHE_REPORT.json' ? 'report' : seg
  const sig = createHmac('sha1', a.keys.secret).update(`GET\n\n\n${expires}\n/${a.bucket}/${key}`).digest('base64')
  const url = `https://${host}/${a.bucket}/${key.split('/').map(encodeURIComponent).join('/')}?AWSAccessKeyId=${a.keys.id}&Expires=${expires}&Signature=${encodeURIComponent(sig)}`
  const md5 = etag && /^"?[0-9a-f]{32}"?$/.test(etag) ? etag.replace(/"/g, '') : undefined
  files.push({ shot: m[1], part, rel, size: Number(size), url, ...(md5 ? { md5 } : {}) })
}
const exp = {}
if (reports) for (const f of files.filter((x) => x.part === 'report')) { const p = join(reports, `${f.shot}.json`); if (existsSync(p)) { const j = JSON.parse(readFileSync(p, 'utf8')); const q = j.params || j; if (q.first != null && q.last != null) exp[f.shot] = { first: q.first, last: q.last } } }
const manifest = { expires, expected: exp, files }
const b64 = deflateSync(Buffer.from(JSON.stringify(manifest))).toString('base64')
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'copy.py'), readFileSync(join(here, 'copy_template.py'), 'utf8').replace('@@MANIFEST@@', b64), { mode: 0o755 })
const shots = new Set(files.map((f) => f.shot)); const bytes = files.reduce((s, f) => s + f.size, 0)
console.log(`copy.py written to ${out}: ${files.length} files, ${(bytes / 1e9).toFixed(2)} GB, ${shots.size} shots, links valid until ${new Date(expires * 1000).toISOString().slice(0, 10)}; expected frame ranges known for ${Object.keys(exp).length} shots`)
process.exit(0)
