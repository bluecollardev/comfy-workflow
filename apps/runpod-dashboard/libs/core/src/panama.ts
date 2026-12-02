/**
 * The Panama exchange bucket as an import source (docs/ADR-015, the Panama connection guide): delivery rounds sit under
 * rounds/<round>/ in one S3 bucket. This reads them with the AWS CLI and a named profile (default `panama`, the one the
 * guide has you put in ~/.aws/credentials), so the app stores no secret. A round is downloaded to a staging folder on
 * this PC, never into ComfyUI-Shared directly: the Import Shot Pack adapters take it from there like any package folder.
 * Read-only against the bucket: ls and cp from it, nothing written to it.
 */
import { spawn, spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize, relative } from 'node:path'
import { cp as cpAsync, mkdir as mkdirAsync, readFile, realpath as realpathAsync, rm as rmAsync, stat as statAsync } from 'node:fs/promises'
import { walkFiles, yieldLoop } from './asyncfs.js'
import { bad } from './errors.js'
import { prepareSource, prepareSourceAsync } from './imports.js'
import * as mounts from './mounts.js'
import { STAGED_ROUNDS } from './paths.js'
import * as settings from './settings.js'
import { assertPanamaOn } from './storage.js'

const val = (name: string, fallback: string) => settings.lookup(name) || fallback
export const profile = () => val('PANAMA_S3_PROFILE', settings.PANAMA_DEFAULTS.profile)
export const bucket = () => val('PANAMA_S3_BUCKET', settings.PANAMA_DEFAULTS.bucket)
export const region = () => val('PANAMA_S3_REGION', settings.PANAMA_DEFAULTS.region)
/** Where rounds are staged on this PC. */
export const stagingDir = () => {
  const set = settings.lookup('PANAMA_ROUNDS_DIR')
  if (set) return set
  const shared = mounts.load().folders['comfy-shared']   // inside the mapped ComfyUI-Shared, so everything is in one place
  return shared ? join(shared, STAGED_ROUNDS) : join(homedir(), STAGED_ROUNDS)   // ComfyUI-Shared/temp/rounds, or ~/temp/rounds with no mapping
}
const touch = (p: string) => writeFileSync(p, new Date().toISOString() + '\n')
const ROUND = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/   // one folder name under rounds/: no slashes, no dots-only

/** The keys the app holds (Default Configuration) win; with none, the AWS profile named `panama` on this PC is the fallback. */
export const appKeys = () => { const id = settings.lookup('PANAMA_AWS_ACCESS_KEY_ID'), secret = settings.lookup('PANAMA_AWS_SECRET_ACCESS_KEY'); return id && secret ? { id, secret } : null }
const aws = (args: string[]) => { assertPanamaOn(); return [...(appKeys() ? [] : ['--profile', profile()]), '--region', region(), ...args] }   // the Panama S3 adapter (docs/ADR-063) can be switched off: nothing here touches the bucket then
/** The environment an aws call runs in: the app's keys in the standard variables, never on the command line. */
export const awsEnv = (): NodeJS.ProcessEnv => {
  const k = appKeys()
  if (!k) return process.env
  // The app's keys win over any profile the shell has set: UNSET the profile variables. An empty AWS_PROFILE is not "none", the CLI looks for a profile named "".
  const { AWS_PROFILE: _p, AWS_DEFAULT_PROFILE: _d, AWS_SESSION_TOKEN: _t, ...rest } = process.env
  return { ...rest, AWS_ACCESS_KEY_ID: k.id, AWS_SECRET_ACCESS_KEY: k.secret, AWS_REGION: region() }
}

/** The command for listing the rounds, as data so it can be tested without a bucket. */
export const listCmd = () => ['aws', 's3', 'ls', `s3://${bucket()}/rounds/`, ...aws([])]
export const sizeCmd = (round: string) => ['aws', 's3', 'ls', `s3://${bucket()}/rounds/${round}/`, '--recursive', '--summarize', ...aws([])]
export const pullCmd = (round: string, dest: string) => ['aws', 's3', 'sync', `s3://${bucket()}/rounds/${round}/`, dest, ...aws([])]   // sync, not cp: a stopped or cancelled download carries on over what is already there; no --delete, ever

function run(cmd: string[], timeoutMs = 60_000) {
  const r = spawnSync(cmd[0], cmd.slice(1), { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: awsEnv() })
  if (r.error) throw bad(r.error.message.includes('ENOENT') ? 'The AWS CLI (aws) is not installed on this PC: brew install awscli.' : r.error.message)
  return r
}

/** The same as run(), without blocking: the app's main process also serves the window, and a listing of a big round takes seconds. */
function runAsync(cmd: string[], timeoutMs = 60_000): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const c = spawn(cmd[0], cmd.slice(1), { env: awsEnv() })
    let out = '', err = '', over = false
    const timer = setTimeout(() => { c.kill(); resolve({ status: null, stdout: out, stderr: `${err}\ntimed out after ${timeoutMs / 1000}s` }) }, timeoutMs)
    c.stdout.on('data', (d) => { out += d; if (out.length > 64 * 1024 * 1024 && !over) { over = true; c.kill() } })
    c.stderr.on('data', (d) => { err += d })
    c.on('error', (e: NodeJS.ErrnoException) => { clearTimeout(timer); reject(bad(e.code === 'ENOENT' ? 'The AWS CLI (aws) is not installed on this PC: brew install awscli.' : e.message)) })
    c.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout: out, stderr: err }) })
  })
}

/** Is Panama configured: the AWS CLI is there and the profile exists. The only thing the picker looks at. */
/** Whether a round can be pulled onto the network volume by a pod (ADR-022). podpull.ts registers the real check when it loads (it needs the pod and volume modules, which
 *  import this one), so until then the answer is "no". */
export interface PodCapability { available: boolean; reason: string; volume: { id: string; name: string; datacenter: string } | null }
let podCapabilityFn: () => PodCapability = () => ({ available: false, reason: 'The pod download is not loaded.', volume: null })
export const setPodCapability = (fn: () => PodCapability) => { podCapabilityFn = fn }

/** `aws configure list-profiles` starts Python (a second or so, on the thread that serves the window): asked at most every 20 seconds. */
let profilesAt = 0, profilesLast: SpawnSyncReturns<string> | null = null
function profiles() {
  if (profilesLast && Date.now() - profilesAt < 20_000 && !process.env.VITEST) return profilesLast
  profilesLast = spawnSync('aws', ['configure', 'list-profiles'], { encoding: 'utf8', timeout: 15_000 }); profilesAt = Date.now()
  return profilesLast!
}
export function status() {
  const withPod = <T extends object>(o: T) => ({ ...o, pod: podCapabilityFn() })
  if (appKeys()) return withPod({ configured: true, via: 'app keys', profile: profile(), bucket: bucket(), region: region(), staging: stagingDir(), reason: '' })
  const r = profiles()
  if (r.error || r.status !== 0) return withPod({ configured: false, via: 'none', profile: profile(), bucket: bucket(), region: region(), staging: stagingDir(), reason: r.error ? 'The AWS CLI (aws) is not installed.' : 'The AWS CLI could not list its profiles.' })
  const has = r.stdout.split('\n').map((s) => s.trim()).includes(profile())
  return withPod({ configured: has, via: has ? 'aws profile' : 'none', profile: profile(), bucket: bucket(), region: region(), staging: stagingDir(), reason: has ? '' : `No Panama keys: enter them in Default Configuration (or add an AWS profile named "${profile()}").` })
}

/** One level of the exchange bucket, read-only (the Network Volumes window's "Explore"). */
export interface BucketFolder { name: string; prefix: string }
export interface BucketFile { name: string; key: string; bytes: number; modified: string }
export interface BucketListing { bucket: string; prefix: string; folders: BucketFolder[]; files: BucketFile[]; truncated: boolean }
export const BROWSE_CAP = 2000
const BROWSE_PREFIX = /^[\w .+@=,()/-]{0,300}$/
/** A prefix inside the bucket: '' (the top) or folders like `returns/BKK/`; no `..`, no leading slash. Returned with one trailing slash (or ''). */
export function browsePrefix(prefix: string): string {
  const p = String(prefix ?? '')
  if (!BROWSE_PREFIX.test(p) || p.startsWith('/') || p.split('/').includes('..') || p.includes('//')) throw bad(`Not a folder in the bucket: ${p.slice(0, 80)}`)
  return p === '' ? '' : p.replace(/\/+$/, '') + '/'
}
/** The first line of an aws error with anything key-like removed, never the keys the app holds. */
function scrub(text: string): string {
  let t = (text.trim().split('\n')[0] || 'the listing failed').slice(0, 300)
  const k = appKeys()
  for (const v of [k?.id, k?.secret]) if (v) t = t.split(v).join('***')
  return t.replace(/\b(AKIA|ASIA)[A-Z0-9]{12,}\b/g, '***')
}
/** Folders and files directly under `prefix` (`aws s3 ls`, one level; only ever a list). `opts.aws` is podpull's runner type (tests inject a fake). */
export async function browse(prefix: string, opts: { aws?: import('./podpull.js').AwsRunner; cap?: number } = {}): Promise<BucketListing> {
  const dir = browsePrefix(prefix), cap = opts.cap ?? BROWSE_CAP
  const k = appKeys()
  if (!k && !opts.aws) { const s = status(); if (!s.configured) throw bad(s.reason || 'No Panama keys: enter them in Default Configuration.') }
  const args = ['s3', 'ls', `s3://${bucket()}/${dir}`, ...(k ? [] : ['--profile', profile()]), '--region', region()]
  const env: Record<string, string> = k ? { AWS_ACCESS_KEY_ID: k.id, AWS_SECRET_ACCESS_KEY: k.secret, AWS_REGION: region() } : {}
  const run = opts.aws ?? (await import('./podpull.js')).defaultAws
  let r
  try { r = await run(args, env, { stallMs: 60_000 }) } catch (e) { throw bad(`The bucket could not be read: ${scrub(String((e as Error).message))}`) }
  if (r.code !== 0) throw bad(`The bucket could not be read: ${scrub(r.stderr || r.stdout)}`)
  const folders: BucketFolder[] = [], files: BucketFile[] = []
  let truncated = false
  for (const line of r.stdout.split('\n')) {
    const d = /^\s*PRE\s+(.+)\/\s*$/.exec(line)
    const f = d ? null : /^(\d{4}-\d\d-\d\d)\s+(\d\d:\d\d:\d\d)\s+(\d+)\s+(.+)$/.exec(line)
    if (!d && !f) continue
    if (folders.length + files.length >= cap) { truncated = true; break }
    if (d) folders.push({ name: d[1], prefix: `${dir}${d[1]}/` })
    else if (f) files.push({ name: f[4], key: dir + f[4], bytes: Number(f[3]), modified: `${f[1]}T${f[2]}` })
  }
  return { bucket: bucket(), prefix: dir, folders, files, truncated }
}

/** How many objects a listing of everything under a folder stops at. */
export const DEEP_CAP = 5000
/** `s3api list-objects-v2 --output json` as files named by their path under `dir`. Folder markers and dot folders (the app's own caches) are left out. */
export function parseObjects(out: string, dir: string): { files: { name: string; bytes: number; modified: string }[]; truncated: boolean } {
  const j = out.trim() ? JSON.parse(out) as { Contents?: { Key: string; Size: number; LastModified: string }[]; NextToken?: string } : {}
  const files = (j.Contents ?? []).map((o) => ({ name: o.Key.slice(dir.length), bytes: Number(o.Size), modified: String(o.LastModified).slice(0, 19) }))
    .filter((f) => f.name && !f.name.endsWith('/') && !f.name.split('/').slice(0, -1).some((s) => s.startsWith('.')))
  return { files, truncated: !!j.NextToken }
}
export const deepArgs = (b: string, dir: string): string[] => ['s3api', 'list-objects-v2', '--bucket', b, '--prefix', dir, '--max-items', String(DEEP_CAP), '--output', 'json']

/** Every object under a folder of the exchange bucket, read-only, at most DEEP_CAP. */
export async function browseDeep(prefix: string, opts: { aws?: import('./podpull.js').AwsRunner } = {}) {
  const dir = browsePrefix(prefix), k = appKeys()
  if (!k && !opts.aws) { const s = status(); if (!s.configured) throw bad(s.reason || 'No Panama keys: enter them in Default Configuration.') }
  const args = [...deepArgs(bucket(), dir), ...(k ? [] : ['--profile', profile()]), '--region', region()]
  const env: Record<string, string> = k ? { AWS_ACCESS_KEY_ID: k.id, AWS_SECRET_ACCESS_KEY: k.secret, AWS_REGION: region() } : {}
  const run = opts.aws ?? (await import('./podpull.js')).defaultAws
  let r
  try { r = await run(args, env, { stallMs: 60_000 }) } catch (e) { throw bad(`The bucket could not be read: ${scrub(String((e as Error).message))}`) }
  if (r.code !== 0) throw bad(`The bucket could not be read: ${scrub(r.stderr || r.stdout)}`)
  return { bucket: bucket(), prefix: dir, ...parseObjects(r.stdout, dir) }
}

/** What is on this PC for a round: nothing, some of it, all of it but never checked, or all of it and verified (the done marker). */
export interface Staged { state: 'none' | 'partial' | 'unverified' | 'complete'; present: number; expected: number | null; missing: number | null }
export interface Round { name: string; staged: boolean; state: Staged['state']; present: number; expected: number | null; missing: number | null; bytes: number }
/** Bytes under a folder (what Delete would free). */
const dirBytes = (d: string): number => { let n = 0; try { for (const e of readdirSync(d, { withFileTypes: true })) { const f = join(d, e.name); n += e.isDirectory() ? dirBytes(f) : e.isFile() ? statSync(f).size : 0 } } catch { /* not there */ } return n }
const countFiles = (d: string): number => { let n = 0; try { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) n += countFiles(join(d, e.name)); else if (!e.name.startsWith('.panama-pull')) n++ } } catch { /* not there */ } return n }
/** Cheap (existence and size, no hashing) so the list can show it for every round: a folder with some files is `partial`, with every listed file present and the right size but no marker `unverified`. */
export function stagedState(round: string): Staged {
  const dir = join(stagingDir(), round)
  if (!existsSync(dir)) return { state: 'none', present: 0, expected: null, missing: null }
  const l = listedFiles(dir)
  if (existsSync(join(dir, '.panama-pull.done'))) { const n = l ? l.files.size : countFiles(dir); return { state: 'complete', present: n, expected: n, missing: 0 } }
  if (!l || l.files.size === 0) { const n = countFiles(dir); return { state: n ? 'partial' : 'none', present: n, expected: null, missing: null } }
  let present = 0
  for (const f of l.files.values()) { try { if (statSync(join(dir, f.path)).size === f.bytes) present++ } catch { /* missing */ } }
  const expected = l.files.size
  return { state: present === expected ? 'unverified' : 'partial', present, expected, missing: expected - present }
}
export function rounds(): Round[] {
  const r = run(listCmd())
  if (r.status !== 0) throw bad(`Could not list the bucket: ${(r.stderr || r.stdout).trim().split('\n').pop()}`)
  return r.stdout.split('\n').map((l) => /^\s*PRE (.+)\/\s*$/.exec(l)?.[1]).filter((n): n is string => !!n && ROUND.test(n))
    .map((name) => { const st = stagedState(name); return { name, staged: st.state === 'complete', ...st, bytes: st.state === 'none' ? 0 : dirBytes(join(stagingDir(), name)) } })
}

/** What is on this PC for one round, without holding the process: one async walk (state and bytes together), and the answer is kept for ten seconds while the round folder's mtime is unchanged, so a second click does not scan again. */
const scanCache = new Map<string, { at: number; mtime: number; value: { st: Staged; bytes: number } }>()
const SCAN_TTL_MS = 10_000
export const forgetScans = (round?: string): void => { if (round) scanCache.delete(round); else scanCache.clear() }
async function listedFilesAsync(root: string): Promise<{ files: Map<string, Listed>; kind?: string } | null> {
  const read = async (p: string) => JSON.parse(await readFile(p, 'utf8'))
  let m: { files?: Listed[]; shots?: Record<string, unknown>; kind?: string }
  try { m = await read(join(root, 'MANIFEST.json')) } catch { return null }   // not there yet, or cut short by an interrupted download
  const files = new Map<string, Listed>()
  for (const f of (m.files || []) as Listed[]) files.set(normalize(f.path), f)
  const shots = Object.keys(m.shots || {})
  for (let i = 0; i < shots.length; i++) {
    try { for (const f of ((await read(join(root, shots[i], 'MANIFEST.json'))).files || []) as Listed[]) if (!files.has(normalize(f.path))) files.set(normalize(f.path), f) } catch { /* that shot's manifest is not whole yet */ }
    if (i % 20 === 19) await yieldLoop()
  }
  return { files, kind: m.kind }
}
export async function stagedScanAsync(round: string): Promise<{ st: Staged; bytes: number }> {
  const dir = join(stagingDir(), round)
  let mtime: number
  try { mtime = (await statAsync(dir)).mtimeMs } catch { return { st: { state: 'none', present: 0, expected: null, missing: null }, bytes: 0 } }
  const hit = scanCache.get(round)
  if (hit && hit.mtime === mtime && Date.now() - hit.at < SCAN_TTL_MS) return hit.value
  const walk = await walkFiles(dir)
  const sizes = new Map(walk.files.map((f) => [normalize(f.rel), f.bytes]))
  const bytes = walk.files.reduce((n, f) => n + (f.bytes ?? 0), 0)
  const count = walk.files.filter((f) => !f.rel.slice(f.rel.lastIndexOf('/') + 1).startsWith('.panama-pull')).length
  const l = await listedFilesAsync(dir)
  let st: Staged
  if (sizes.has('.panama-pull.done')) { const n = l ? l.files.size : count; st = { state: 'complete', present: n, expected: n, missing: 0 } }
  else if (!l || l.files.size === 0) st = { state: count ? 'partial' : 'none', present: count, expected: null, missing: null }
  else {
    let present = 0, i = 0
    for (const f of l.files.values()) {
      const known = sizes.get(normalize(f.path))
      if (known != null) { if (known === f.bytes) present++ }
      else { try { if ((await statAsync(join(dir, f.path))).size === f.bytes) present++ } catch { /* missing */ } }   // a link or a file the walk did not see
      if (++i % 500 === 0) await yieldLoop()
    }
    const expected = l.files.size
    st = { state: present === expected ? 'unverified' : 'partial', present, expected, missing: expected - present }
  }
  const value = { st, bytes: st.state === 'none' ? 0 : bytes }
  scanCache.set(round, { at: Date.now(), mtime, value })
  return value
}
export async function roundsAsync(): Promise<Round[]> {
  const r = await runAsync(listCmd())
  if (r.status !== 0) throw bad(`Could not list the bucket: ${(r.stderr || r.stdout).trim().split('\n').pop()}`)
  const names = r.stdout.split('\n').map((l) => /^\s*PRE (.+)\/\s*$/.exec(l)?.[1]).filter((n): n is string => !!n && ROUND.test(n))
  return roundsOf(names)
}
/** The rounds' staged state, two at a time, off the main loop. */
export async function roundsOf(names: string[]): Promise<Round[]> {
  const out: Round[] = new Array(names.length)
  let next = 0
  const worker = async () => { while (next < names.length) { const i = next++; const { st, bytes } = await stagedScanAsync(names[i]); out[i] = { name: names[i], staged: st.state === 'complete', ...st, bytes } } }
  await Promise.all([worker(), worker()])
  return out
}
/** One recursive listing of a round is slow (seconds for thousands of files) and the plan needs it twice (the shots and the size): share a running one, and keep the answer for a minute. */
const listings = new Map<string, { at: number; p: Promise<string> }>()
const LISTING_TTL_MS = 60_000
function listingOf(round: string): Promise<string> {
  const hit = listings.get(round)
  if (hit && Date.now() - hit.at < LISTING_TTL_MS) return hit.p
  const p = runAsync(['aws', 's3', 'ls', `s3://${bucket()}/rounds/${round}/`, '--recursive', ...aws([])], 120_000).then((r) => {
    if (r.status !== 0) throw bad(`Could not list ${round}: ${(r.stderr || r.stdout).trim().split('\n').pop()}`)
    return r.stdout
  })
  listings.set(round, { at: Date.now(), p }); p.catch(() => { if (listings.get(round)?.p === p) listings.delete(round) })   // a failure is not kept
  return p
}
/** The shot folders of a round: the top-level folders that hold their own MANIFEST.json (`templates/` and the like are the round's shared files, not a shot). A round with no per-shot manifests: every top-level folder. */
export function shotDirsOf(entries: RoundEntry[]): string[] {
  const top = [...new Set(entries.filter((e) => e.dir && !e.path.includes('/')).map((e) => e.path))].sort()
  const withManifest = top.filter((d) => entries.some((e) => !e.dir && e.path === `${d}/MANIFEST.json`))
  return withManifest.length ? withManifest : top
}
/** Size of a round, or of what a pull that skips some shot folders would copy (`skip`). */
export async function sizeAsync(round: string, skip: string[] = []) {
  if (!ROUND.test(round)) throw bad(`Not a round name: ${round}`)
  const skipped = new Set(skip)
  const f = roundTree(round, await listingOf(round)).filter((e) => !e.dir && !skipped.has(e.path.split('/')[0]))
  return { round, files: f.length, bytes: f.reduce((n, e) => n + e.bytes, 0) }
}
export async function filesAsync(round: string) {
  if (!ROUND.test(round)) throw bad(`Not a round name: ${round}`)
  const out = await listingOf(round)
  const dir = join(stagingDir(), round)
  const entries = roundTree(round, out)
  const fileEntries = entries.filter((e) => !e.dir)
  for (let i = 0; i < fileEntries.length; i += 64) {   // which are already on this PC: async stats, 64 at a time, the loop yielded to between batches
    await Promise.all(fileEntries.slice(i, i + 64).map(async (e) => { try { e.local = (await statAsync(join(dir, e.path))).size === e.bytes } catch { e.local = false } }))
    await yieldLoop()
  }
  return { round, entries, files: fileEntries.length, bytes: fileEntries.reduce((n, e) => n + e.bytes, 0) }
}

/** Files and bytes under one round (a listing, so a big round takes a few seconds). */
export function size(round: string) {
  if (!ROUND.test(round)) throw bad(`Not a round name: ${round}`)
  const r = run(sizeCmd(round), 120_000)
  if (r.status !== 0) throw bad(`Could not size ${round}: ${(r.stderr || r.stdout).trim().split('\n').pop()}`)
  const files = Number(/Total Objects:\s*(\d+)/.exec(r.stdout)?.[1] ?? 0)
  const bytes = Number(/Total Size:\s*(\d+)/.exec(r.stdout)?.[1] ?? 0)
  return { round, files, bytes }
}

/** One entry of a round's file tree, in walk order (a folder, then its children): what the explorer modal shows. `local` marks a file already on this PC with the bucket's size. */
export interface RoundEntry { path: string; dir: boolean; bytes: number; files?: number; local?: boolean }
/** The lines of `aws s3 ls --recursive` (`2026-10-20 10:11:12   12345 rounds/<round>/a/b.txt`) as a tree under the round. Pure, so it is tested without a bucket. */
export function roundTree(round: string, listing: string, hasLocal: (path: string, bytes: number) => boolean = () => false): RoundEntry[] {
  const prefix = `rounds/${round}/`
  const files: { path: string; bytes: number }[] = []
  for (const line of listing.split('\n')) {
    const m = /^\S+\s+\S+\s+(\d+)\s(.+)$/.exec(line.trimEnd())
    if (!m || !m[2].startsWith(prefix)) continue
    const path = m[2].slice(prefix.length)
    if (path && !path.endsWith('/')) files.push({ path, bytes: Number(m[1]) })
  }
  const segs = (p: string) => p.split('/')
  files.sort((a, b) => { const x = segs(a.path), y = segs(b.path); for (let i = 0; i < Math.min(x.length, y.length); i++) { if (x[i] !== y[i]) return (i === x.length - 1) !== (i === y.length - 1) ? (i === x.length - 1 ? 1 : -1) : x[i] < y[i] ? -1 : 1 } return x.length - y.length })   // folders before the files beside them
  const out: RoundEntry[] = []; const dirs = new Map<string, RoundEntry>()
  for (const f of files) {
    const parts = segs(f.path)
    for (let i = 1; i < parts.length; i++) {
      const dp = parts.slice(0, i).join('/')
      let d = dirs.get(dp)
      if (!d) { d = { path: dp, dir: true, bytes: 0, files: 0 }; dirs.set(dp, d); out.push(d) }
      d.bytes += f.bytes; d.files = (d.files ?? 0) + 1
    }
    out.push({ path: f.path, dir: false, bytes: f.bytes, local: hasLocal(f.path, f.bytes) })
  }
  return out
}
/** The files of one round in the bucket (read-only listing), each marked when it is already staged on this PC. */
export function files(round: string) {
  if (!ROUND.test(round)) throw bad(`Not a round name: ${round}`)
  const r = run(['aws', 's3', 'ls', `s3://${bucket()}/rounds/${round}/`, '--recursive', ...aws([])], 120_000)
  if (r.status !== 0) throw bad(`Could not list ${round}: ${(r.stderr || r.stdout).trim().split('\n').pop()}`)
  const dir = join(stagingDir(), round)
  const entries = roundTree(round, r.stdout, (p, bytes) => { try { return statSync(join(dir, p)).size === bytes } catch { return false } })
  return { round, entries, files: entries.filter((e) => !e.dir).length, bytes: entries.filter((e) => !e.dir).reduce((n, e) => n + e.bytes, 0) }
}

// ----- pulling: one job per round, in this process, polled -----
export interface Verify { listed: number; bad: string[]; extra: number; kind?: string; ok: boolean }
// ----- progress read from the tools' own output (the same bar and file list as the Sync window) -----
const UNIT: Record<string, number> = { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }
const toBytes = (n: string, u: string) => Math.round(parseFloat(n) * (UNIT[u] ?? 1))
export interface Progress { bytes_done: number; bytes_total: number | null; rate: number | null; remaining: number | null }
/** `aws s3` progress: `Completed 1.2 GiB/9.5 GiB (45.2 MiB/s) with 12 file(s) remaining`; the total has a `~` while the listing is still running. */
export function parseAwsProgress(line: string): Progress | null {
  const m = /^Completed ([\d.]+) (\S+?)\/(~?)([\d.]+) (\S+?) \(([\d.]+) (\S+?)\/s\)(?: with ~?(\d+) file\(s\) remaining)?/.exec(line.trim())
  if (!m) return null
  return { bytes_done: toBytes(m[1], m[2]), bytes_total: toBytes(m[4], m[5]), rate: toBytes(m[6], m[7]), remaining: m[8] != null ? Number(m[8]) : null }
}
/** `rclone --stats-one-line`: `609.227 KiB / 609.227 KiB, 100%, 53.696 KiB/s, ETA 0s`. */
export function parseRcloneStats(line: string): Progress | null {
  const m = /([\d.]+) (\S+?) \/ ([\d.]+) (\S+?), \d+%, ([\d.]+) (\S+?)\/s/.exec(line)
  return m ? { bytes_done: toBytes(m[1], m[2]), bytes_total: toBytes(m[3], m[4]), rate: toBytes(m[5], m[6]), remaining: null } : null
}
/** The file an `aws s3` line says it downloaded, relative to the round: `download: s3://bucket/rounds/<round>/a/b.txt to ../x/a/b.txt`. */
export const awsDownloadedPath = (line: string): string | null => /^download: s3:\/\/[^/]+\/rounds\/[^/]+\/(.+?) to /.exec(line.trim())?.[1] ?? null
/** The file an rclone line says it copied: `INFO  : 03_INBOX/a/ENTRY.md: Copied (new)`. */
export const rcloneCopiedPath = (line: string): string | null => /(?:INFO\s*:\s*)?(.+?): Copied \((?:new|replaced)\)\s*$/.exec(line.replace(/^\s*\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d\s+/, '').trim())?.[1]?.replace(/^INFO\s*:\s*/, '') ?? null
export const RECENT_FILES = 300

export interface PullJob {
  id: string; round: string; dest: string; state: 'running' | 'verifying' | 'done' | 'failed' | 'cancelled'; files: number; lines: string[]; error?: string; verify?: Verify
  /** Read from aws's progress line: bytes so far, the total it knows (grows while it is still listing), the rate, and the files left. */
  bytes_done: number; bytes_total: number | null; rate: number | null; remaining: number | null
  /** The files downloaded so far, newest last (the last 300), for the live list. */
  recent: string[]
}
const jobs = new Map<string, PullJob>()
const children = new Map<string, ReturnType<typeof spawn>>()

export function pull(round: string): PullJob {
  if (!ROUND.test(round)) throw bad(`Not a round name: ${round}`)
  scanCache.delete(round)
  const running = [...jobs.values()].find((j) => j.round === round && j.state === 'running')
  if (running) return running
  const dest = join(stagingDir(), round)
  mkdirSync(dest, { recursive: true })
  const cmd = pullCmd(round, dest)
  const job: PullJob = { id: `${round}-${Date.now()}`, round, dest, state: 'running', files: 0, lines: [], bytes_done: 0, bytes_total: null, rate: null, remaining: null, recent: [] }
  jobs.set(job.id, job)
  const child = spawn(cmd[0], cmd.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], env: awsEnv() })
  children.set(job.id, child)
  const onData = (buf: Buffer) => {
    for (const l of buf.toString().split(/\r|\n/).filter(Boolean)) {
      const pr = parseAwsProgress(l)
      if (pr) { job.bytes_done = pr.bytes_done; job.bytes_total = pr.bytes_total; job.rate = pr.rate; job.remaining = pr.remaining; continue }   // a progress line, not a log line
      const f = awsDownloadedPath(l)
      if (f) { job.files++; job.recent.push(f); if (job.recent.length > RECENT_FILES) job.recent.shift(); continue }
      job.lines.push(l); if (job.lines.length > 200) job.lines.shift()   // what is left is worth reading: errors, warnings
    }
  }
  child.stdout.on('data', onData); child.stderr.on('data', onData)
  child.on('error', (e) => { job.state = 'failed'; job.error = e.message })
  child.on('close', (code) => {
    children.delete(job.id)
    if (job.state === 'cancelled') return   // stopped on request: what was fetched stays, a new Download carries on from it
    if (code !== 0) { if (job.state === 'running') { job.state = 'failed'; job.error = `aws exited ${code}: ${job.lines.slice(-1)[0] ?? ''}` } return }
    // Downloaded; now what the guide says to do before anything reads a round: check every file against its MANIFEST.json.
    job.state = 'verifying'
    verify(dest).then((v) => {
      job.verify = v
      if (v.ok) { job.state = 'done'; try { touch(join(dest, '.panama-pull.done')) } catch { /* the folder is there either way */ } }
      else { job.state = 'failed'; job.error = v.listed === 0 ? 'No MANIFEST.json file list in this round, so it cannot be verified.' : `${v.bad.length} file(s) do not match the manifest: ${v.bad.slice(0, 3).join('; ')}` }
    }).catch((e) => { job.state = 'failed'; job.error = String(e?.message || e) })
  })
  return job
}

const sha256 = (path: string) => new Promise<string>((res, rej) => {
  const h = createHash('sha256'); const s = createReadStream(path)
  s.on('data', (b) => h.update(b)); s.on('error', rej); s.on('end', () => res(h.digest('hex')))
})
interface Listed { path: string; bytes: number; sha256: string }

/** verify_round.py in TypeScript (the Panama console's scripts/panama-gen/migration): every file the round's MANIFEST.json lists is
 *  present, the same size and the same sha256. The root manifest may list all files; older rounds list them per shot too. Files
 *  on disk that no manifest lists are counted, never touched. */
/** The files a staged round's manifests list (root file list plus per-shot ones), or null when the root manifest is not there yet. */
function listedFiles(root: string): { files: Map<string, Listed>; kind?: string } | null {
  const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'))
  const rootManifest = join(root, 'MANIFEST.json')
  if (!existsSync(rootManifest)) return null
  let m: { files?: Listed[]; shots?: Record<string, unknown>; kind?: string }
  try { m = read(rootManifest) } catch { return null }   // a manifest cut short by an interrupted download
  const files = new Map<string, Listed>()
  for (const f of (m.files || []) as Listed[]) files.set(normalize(f.path), f)
  for (const shot of Object.keys(m.shots || {})) {
    const sm = join(root, shot, 'MANIFEST.json')
    if (existsSync(sm)) { try { for (const f of (read(sm).files || []) as Listed[]) if (!files.has(normalize(f.path))) files.set(normalize(f.path), f) } catch { /* that shot's manifest is not whole yet */ } }
  }
  return { files, kind: m.kind }
}

export async function verify(root: string): Promise<Verify> {
  const l = listedFiles(root)
  if (!l) return { listed: 0, bad: [], extra: 0, ok: false }
  const { files } = l
  const m = { kind: l.kind }
  const bad: string[] = []
  for (const f of files.values()) {
    const p = join(root, f.path)
    if (!existsSync(p)) bad.push(`MISSING ${f.path}`)
    else if (statSync(p).size !== f.bytes) bad.push(`SIZE ${f.path}`)
    else if ((await sha256(p)) !== f.sha256) bad.push(`SHA256 ${f.path}`)
  }
  let extra = 0
  const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) {
    const full = join(d, e.name)
    if (e.isDirectory()) walk(full)
    else { const rel = normalize(relative(root, full)); if (!files.has(rel) && e.name !== 'MANIFEST.json' && !e.name.startsWith('.panama-pull')) extra++ }
  } }
  walk(root)
  return { listed: files.size, bad, extra, kind: m.kind, ok: files.size > 0 && bad.length === 0 }
}

/** Delete a round's staged copy on THIS PC (ComfyUI-Shared/temp/rounds/<round>) to free disk. Never touches the bucket, a pod, or anything outside the staging folder:
 *  the name must be one folder name, the resolved path must sit directly inside the staging folder, and a running download of it blocks the delete. */
export function remove(round: string): { round: string; freed: number } {
  if (!ROUND.test(round)) throw bad(`Not a round name: ${round}`)
  if ([...jobs.values()].some((j) => j.round === round && ['running', 'verifying'].includes(j.state))) throw bad(`${round} is downloading: cancel it first.`)
  const root = stagingDir(), dir = join(root, round)
  if (!existsSync(dir)) return { round, freed: 0 }
  const real = realpathSync(dir), realRoot = realpathSync(root)
  if (dirname(real) !== realRoot) throw bad(`Refusing to delete ${dir}: it is not directly inside the staging folder ${root}.`)
  scanCache.delete(round)
  const freed = dirBytes(real)
  rmSync(real, { recursive: true, force: true })
  return { round, freed }
}

/** `remove`, without holding the process: the bytes are counted and the folder deleted by async calls (a round of thousands of files took the window with it). */
export async function removeAsync(round: string): Promise<{ round: string; freed: number }> {
  if (!ROUND.test(round)) throw bad(`Not a round name: ${round}`)
  if ([...jobs.values()].some((j) => j.round === round && ['running', 'verifying'].includes(j.state))) throw bad(`${round} is downloading: cancel it first.`)
  const root = stagingDir(), dir = join(root, round)
  if (!(await statAsync(dir).catch(() => null))) return { round, freed: 0 }
  const real = await realpathAsync(dir), realRoot = await realpathAsync(root)
  if (dirname(real) !== realRoot) throw bad(`Refusing to delete ${dir}: it is not directly inside the staging folder ${root}.`)
  scanCache.delete(round)
  const freed = (await walkFiles(real)).files.reduce((n, f) => n + (f.bytes ?? 0), 0)
  await rmAsync(real, { recursive: true, force: true })
  return { round, freed }
}

/** A round dropped from the desktop (ADR-038 amendment): folders and files are copied, a .zip is extracted, into a new folder under the staging folder, and the rest of the app treats it as a staged round.
 *  One folder or zip: it keeps its name; several things, or loose files: `dropped-<date>`. Nothing is overwritten (a name already taken gets a suffix), the sources are only read, nothing leaves this PC. */
export function stageDrop(paths: string[], now: Date = new Date()): { round: string; path: string; files: number; bytes: number; extracted: number } {
  const srcs = (Array.isArray(paths) ? paths : []).map(String).filter(Boolean)
  if (!srcs.length) throw bad('Nothing was dropped.')
  let extracted = 0
  const items = srcs.map((p) => {
    if (!isAbsolute(p)) throw bad(`Not an absolute path: ${p}`)
    if (!existsSync(p)) throw bad(`Not found: ${p}`)
    const st = statSync(p)
    if (st.isFile() && /\.zip$/i.test(p)) { extracted++; return { dir: prepareSource(p), name: basename(p).replace(/\.zip$/i, ''), file: false } }
    return { dir: p, name: basename(p), file: st.isFile() }
  })
  const pad = (n: number) => String(n).padStart(2, '0')
  const base = (items.length === 1 && !items[0].file ? items[0].name : `dropped-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[^A-Za-z0-9]+/, '').slice(0, 100) || 'dropped'
  const root = stagingDir(); mkdirSync(root, { recursive: true })
  let round = base
  for (let i = 2; existsSync(join(root, round)); i++) round = `${base}-${i}`
  if (!ROUND.test(round)) throw bad(`Not a usable round name: ${round}`)
  const dest = join(root, round); mkdirSync(dest, { recursive: true })
  for (const it of items) {
    if (it.file) cpSync(it.dir, join(dest, it.name), { force: false })
    else cpSync(it.dir, items.length === 1 ? dest : join(dest, it.name), { recursive: true, force: false })   // a single folder's contents are the round; several keep their own folders
  }
  return { round, path: dest, files: countFiles(dest), bytes: dirBytes(dest), extracted }
}

/** `stageDrop`, without holding the process: the zip is unpacked and the folders copied by async calls (a drop of many gigabytes froze the window for the whole copy), and the result is counted with an async walk. Same names, same refusals. */
export async function stageDropAsync(paths: string[], now: Date = new Date()): Promise<{ round: string; path: string; files: number; bytes: number; extracted: number }> {
  const srcs = (Array.isArray(paths) ? paths : []).map(String).filter(Boolean)
  if (!srcs.length) throw bad('Nothing was dropped.')
  let extracted = 0
  const items: { dir: string; name: string; file: boolean }[] = []
  for (const p of srcs) {
    if (!isAbsolute(p)) throw bad(`Not an absolute path: ${p}`)
    const st = await statAsync(p).catch(() => null)
    if (!st) throw bad(`Not found: ${p}`)
    if (st.isFile() && /\.zip$/i.test(p)) { extracted++; items.push({ dir: await prepareSourceAsync(p), name: basename(p).replace(/\.zip$/i, ''), file: false }) }
    else items.push({ dir: p, name: basename(p), file: st.isFile() })
  }
  const pad = (n: number) => String(n).padStart(2, '0')
  const base = (items.length === 1 && !items[0].file ? items[0].name : `dropped-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[^A-Za-z0-9]+/, '').slice(0, 100) || 'dropped'
  const root = stagingDir(); await mkdirAsync(root, { recursive: true })
  let round = base
  for (let i = 2; await statAsync(join(root, round)).then(() => true, () => false); i++) round = `${base}-${i}`
  if (!ROUND.test(round)) throw bad(`Not a usable round name: ${round}`)
  const dest = join(root, round); await mkdirAsync(dest, { recursive: true })
  for (const it of items) {
    if (it.file) await cpAsync(it.dir, join(dest, it.name), { force: false })
    else await cpAsync(it.dir, items.length === 1 ? dest : join(dest, it.name), { recursive: true, force: false })
  }
  scanCache.delete(round)
  const walk = await walkFiles(dest)
  return { round, path: dest, files: walk.files.filter((f) => !f.rel.slice(f.rel.lastIndexOf('/') + 1).startsWith('.panama-pull')).length, bytes: walk.files.reduce((n, f) => n + (f.bytes ?? 0), 0), extracted }
}

/** Stop a running download. The files already fetched stay; Download again carries on from them (sync skips what is complete). */
export function cancel(id: string): PullJob {
  const j = jobs.get(id)
  if (!j) throw bad(`No download ${id}`)
  if (j.state !== 'running') return j   // done, failed, verifying (hashing cannot be cut short) or already cancelled
  j.state = 'cancelled'
  j.error = undefined
  children.get(id)?.kill('SIGTERM')
  return j
}

export const job = (id: string) => jobs.get(id) ?? null
