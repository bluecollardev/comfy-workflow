/**
 * Push and pull between this PC's mapped folders and the network volume (docs/ADR-007).
 *
 * One plan, two transports. Push: the mapped folders go to their places under the mount path,
 * plates only with a named yes (shared/governance/policy/agent-permissions.md), the repo's
 * workflows beside ComfyUI-Shared's. Pull: what the pod writes comes back, ComfyUI's output and
 * each shot's renders and packages (ADR-007's table of who writes where). Over SSH it is rsync
 * into a running pod; over RunPod's S3 API (option G) it is the AWS CLI straight onto the volume
 * with no pod, which only the S3 datacenters serve.
 *
 * Everything here is pure: the plans say which folder goes where, the command builders return
 * argv, the CLI runs the processes. Additive both ways: --delete is never passed, nothing on
 * either side is removed.
 */
import { readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { CoreError, bad } from './errors.js'
import * as mounts from './mounts.js'
import * as platestree from './platestree.js'
import { REPO_ROOT } from './paths.js'
import { S3_DATACENTERS } from './pods.js'
import type { RawPod } from './runpod.js'
import * as settings from './settings.js'

/** One copy: `local` on this PC, `remote` on the volume as the pod sees it (under the mount path). Both end in '/'. */
export interface Step { key: string; local: string; remote: string; /** the graphs step: where its local files come from (the repo's apps/comfy-app/workflows, else the mapped ComfyUI-Shared/workflows) */ source?: 'repo' | 'shared'; /** rsync patterns this step always leaves out, on top of the usual ones (a push, and the pull of the plates): the ComfyUI-Shared step leaves every plates folder inside it out (`/plates/`, `/workflows/<round>/plates/`), because the plates have their own place on the volume (/workspace/plates) and are steps of their own */ exclude?: string[] }

/** Why the custom Plates folder has no folder on this PC, in the words a warning uses (push and pull). */
export const PLATES_UNMAPPED = 'the Plates folder is not mapped on this PC (set it in Default Configuration > Folders)'
/** The same for a pull: plates come down into ComfyUI-Shared/plates when no Plates folder is mapped. */
export const PLATES_PULL_UNMAPPED = 'the Plates folder is not mapped on this PC, and neither is ComfyUI-Shared (plates come down into ComfyUI-Shared/plates unless a Plates folder is set)'

/** Every place the plates can be on this PC (docs/ADR-095 amendment 2026-12-13): the custom Plates folder, `plates` inside ComfyUI-Shared, and the `plates` folders in rounds and shots below ComfyUI-Shared/workflows (read from the disk). */
export interface PlatesPlaces extends mounts.PlatesSources { rounds: platestree.RoundPlates[] }
export function platesPlaces(cfg: Pick<mounts.MountsConfig, 'folders'>): PlatesPlaces {
  const src = mounts.platesSources(cfg), root = String(cfg.folders?.['comfy-shared'] ?? '').trim()
  return { ...src, rounds: root ? platestree.inRounds(root) : [] }
}

/** What plates are there inside ComfyUI-Shared, in words (`plates`, `3 in rounds and shots`): [] when there are none. Reads the disk. */
export function platesFound(cfg: Pick<mounts.MountsConfig, 'folders'>): string[] {
  const at = platesPlaces(cfg)
  return [at.shared && isDir(at.shared) ? 'plates' : '', at.rounds.length ? `${at.rounds.length} in rounds and shots` : ''].filter(Boolean)
}

/** The relative paths (`plates`, `workflows/canalv2/v050a/plates`; no slash at either end) of the plates places that lie below `root`. A path look: nothing is read from the disk. */
export function platesBelow(places: Pick<PlatesPlaces, 'custom' | 'shared' | 'rounds'>, root: string): string[] {
  if (!root) return []
  const out: string[] = []
  for (const at of [places.custom, places.shared, ...places.rounds.map((r) => r.local)]) {
    if (!at) continue
    const rel = relative(resolve(root), resolve(at))
    if (rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) out.push(rel.split(sep).join('/'))
  }
  return [...new Set(out)]
}

/** The order a PUSH runs in (docs/ADR-011, amendment 2026-11-18): the small and important first, so a later failure (a full volume) never costs the graphs. The panel's order is only for display. */
export const PUSH_ORDER = ['workflows', 'comfy-shared', 'project', 'plates']
export const orderForRun = <T extends { key: string }>(steps: T[]): T[] => steps.map((s, i) => ({ s, i, k: PUSH_ORDER.indexOf(s.key) })).sort((a, b) => (a.k < 0 ? 99 : a.k) - (b.k < 0 ? 99 : b.k) || a.i - b.i).map((x) => x.s)

/** What never leaves the PC: OS litter, git, Python caches, logs, virtualenvs. rsync patterns. */
export const EXCLUDE = ['.DS_Store', '._*', '.git', '__pycache__', '*.pyc', 'logs/', '.venv/']

/** The repo's workflows (ours, tracked in git) go to comfy-shared/workflows on the volume, the folder the image links
 *  ComfyUI's Workflows panel to. Key `workflows`. */
export const WORKFLOWS_DIR = resolve(REPO_ROOT, 'apps', 'comfy-app', 'workflows')
/** The repo's graphs folder (an installed app has no repo beside it); COMFY_APP_WORKFLOWS_DIR points elsewhere (tests). */
export const workflowsDir = (): string => process.env.COMFY_APP_WORKFLOWS_DIR || WORKFLOWS_DIR

const slash = (p: string) => p.replace(/\/+$/, '') + '/'

// ----- push -----

/** The folders to copy up, in the panel's order: the custom Plates folder only when asked (`plates`: the tick and the named yes), an unmapped folder skipped with a word to `warn`, `only` narrowing to the keys
 *  named (project, plates, comfy-shared, workflows, comfy-shared/plates). `ride`: the plates INSIDE ComfyUI-Shared go with its sync (docs/ADR-095 amendment 2026-12-13): `<ComfyUI-Shared>/plates` and the
 *  `plates` folders of rounds and shots, each as a step of its own into /workspace/plates (the caller says whether the push has its named yes). Either way the ComfyUI-Shared step itself never
 *  carries them under comfy-shared/. */
export function plan(cfg: mounts.MountsConfig, only: Set<string> = new Set(), plates = false, warn: (msg: string) => void = () => {}, ride = false): Step[] {
  const out: Step[] = []
  const rows = mounts.folderRows(cfg)
  const places = platesPlaces(cfg)
  for (const r of rows) {
    if ((r.custom && !only.has(r.key)) || (only.size && !only.has(r.key))) continue
    if (r.key === 'plates' && !plates) continue
    if (!r.local) { warn(r.key === 'plates' ? `skip plates: ${PLATES_UNMAPPED}` : `skip ${r.key}: not mapped on this PC`); continue }
    // the plates inside ComfyUI-Shared are never part of the ComfyUI-Shared copy: they are steps of their own (below), into /workspace/plates, not comfy-shared/plates
    const inside = r.key === 'comfy-shared' ? platesBelow(places, r.local) : []
    out.push({ key: r.key, local: slash(r.local), remote: slash(r.container), ...(inside.length ? { exclude: inside.map((x) => `/${x}/`) } : {}) })
  }
  // The workflows ride with comfy-shared's place on the volume. Their local source: the repo's apps/comfy-app/workflows when it exists, else the mapped local ComfyUI-Shared/workflows (an installed app has no repo beside it),
  // else the step is skipped with a plain warning: a missing source never fails a run.
  const shared = rows.find((r) => r.key === 'comfy-shared')
  if (shared && (!only.size || only.has('workflows'))) {
    if (isDir(workflowsDir())) out.push({ key: 'workflows', local: slash(workflowsDir()), remote: slash(shared.container) + 'workflows/', source: 'repo' })
    else if (shared.local && isDir(join(shared.local, 'workflows'))) {
      const own = platesBelow(places, join(shared.local, 'workflows'))   // the rounds' plates: their steps carry them, not this one
      out.push({ key: 'workflows', local: slash(join(shared.local, 'workflows')), remote: slash(shared.container) + 'workflows/', source: 'shared', ...(own.length ? { exclude: own.map((x) => `/${x}/`) } : {}) })
    } else warn('No local workflows folder: the graphs step was skipped')
  }
  // The plates that ride with ComfyUI-Shared: each one into /workspace/plates, the rounds' and shots' at their own path below it.
  const platesRow = rows.find((r) => r.key === 'plates')
  if (ride && shared?.local && platesRow && (!only.size || only.has('comfy-shared') || only.has(mounts.SHARED_PLATES_KEY))) {
    const base = slash(platesRow.container)
    if (places.shared && isDir(places.shared)) {
      const nested = places.custom ? platesBelow({ custom: places.custom, shared: '', rounds: [] }, places.shared) : []   // a custom Plates folder inside it goes with its own step, not twice
      out.push({ key: mounts.SHARED_PLATES_KEY, local: slash(places.shared), remote: base, ...(nested.length ? { exclude: nested.map((x) => `/${x}/`) } : {}) })
    }
    for (const rp of places.rounds) out.push({ key: `${mounts.SHARED_PLATES_KEY}/${rp.rel}`, local: slash(rp.local), remote: `${base}${rp.rel}/` })
  }
  return out
}

// ----- rsync over SSH -----

/** root@<public ip> and the port of the pod's 22/tcp mapping, from RunPod's pod record. */
export function sshTarget(pod: RawPod): { host: string; port: number } {
  for (const p of pod.runtime?.ports || []) {
    if (p.privatePort === 22 && p.isIpPublic) return { host: `root@${p.ip}`, port: Number(p.publicPort) }
  }
  throw new CoreError(409, `pod ${pod.id}: no public 22/tcp port; is it running with SSH exposed?`)
}

/** macOS ships openrsync, which has --progress but not --info=progress2. Takes `rsync --version`'s output. */
export const progressFlag = (version: string) => (/openrsync/.test(version) ? '--progress' : '--info=progress2')

/** What a copy does with a file that is already at the other end. `update` (rsync's own check: size and time) is the default and replaces what
 *  changed; `size` skips a file with the same name and size whatever its time says; `checksum` skips only files whose content is identical (reads
 *  every file at both ends: slow, exact); `replace` sends everything again; `keep` sends only what is not there at all, so nothing is ever overwritten (a push only, docs/ADR-095). */
export const EXISTING = ['update', 'size', 'checksum', 'replace', 'keep'] as const
export type Existing = (typeof EXISTING)[number]
const EXISTING_FLAG: Record<Exclude<Existing, 'update'>, string> = { size: '--size-only', checksum: '--checksum', replace: '--ignore-times', keep: '--ignore-existing' }

/** verbose: every file named as it lands (the app's progress view); stats: the counts at the end (the listing pass);
 *  existing: what to do with a file already there (docs/ADR-011): by default rsync sends what differs in size or time;
 *  exclude: patterns beyond EXCLUDE (the renders); shallow: the folder's own files and its directory entries, no recursion (the root stream). */
export interface RsyncOptions { dryRun?: boolean; progress?: string; verbose?: boolean; stats?: boolean; exclude?: string[]; shallow?: boolean; existing?: Existing; filesFrom?: string }

// -rlt, not -a: the network volume refuses chown, so no owner, group or perms; times and links are kept.
// With progress2 the whole list is scanned first (--no-inc-recursive): the percentage is of the real total and only
// climbs; scanned incrementally it falls back every time more files turn up. openrsync has neither option.
function rsyncBase(port: number, o: RsyncOptions): string[] {
  const progress = o.progress || '--info=progress2'
  return ['rsync', ...(o.dryRun ? ['-n'] : []), ...(o.verbose ? ['-v'] : []), ...(o.stats ? ['--stats'] : []), ...(o.existing && o.existing !== 'update' ? [EXISTING_FLAG[o.existing]] : []), ...(o.shallow ? ['-lt', '-d'] : ['-rlt']), ...(o.filesFrom ? ['--files-from', o.filesFrom] : []), progress, ...(progress === '--info=progress2' ? ['--no-inc-recursive'] : []), '--partial',
    '-e', `ssh -p ${port} -o StrictHostKeyChecking=accept-new`, ...[...EXCLUDE, ...(o.exclude || [])].flatMap((e) => ['--exclude', e])]
}
/** Push one folder into the pod. */
export const rsyncCmd = (local: string, host: string, port: number, remote: string, o: RsyncOptions = {}): string[] =>
  [...rsyncBase(port, o), local, `${host}:${remote}`]
/** Pull one folder out of the pod. */
export const rsyncPullCmd = (host: string, port: number, remote: string, local: string, o: RsyncOptions = {}): string[] =>
  [...rsyncBase(port, o), `${host}:${remote}`, local]

// ----- RunPod's S3 API onto the volume -----

/** A network volume as the S3 transport needs it: the bucket is the volume id, the endpoint is per datacenter. */
export interface VolumeRef { id: string; datacenter: string; /** a storage target (docs/ADR-080: Wasabi or your own): its own S3 endpoint, and the directory in its bucket the folders go under (ends with '/', or empty); `datacenter` then holds its region and `id` its bucket */ endpoint?: string; prefix?: string; storage_id?: string }
const endpointOf = (v: VolumeRef): string => v.endpoint || s3Endpoint(v.datacenter)

export const s3Endpoint = (datacenter: string) => `https://s3api-${datacenter.toLowerCase()}.runpod.io/`

/** Refuse the S3 transport unless the volume sits in a datacenter that serves it, and say where it is served. */
export function assertS3(volume: VolumeRef | null): VolumeRef {
  if (!volume) throw bad('No network volume: set one in Configuration or pass --volume <id>')
  if (!S3_DATACENTERS.has(volume.datacenter)) {
    throw bad(`Volume ${volume.id} is in ${volume.datacenter}, which has no S3 API. RunPod serves it in ${[...S3_DATACENTERS].join(', ')} (docs/ADR-007, option G): make a volume there, or sync over SSH into a running pod (--pod <id>).`)
  }
  return volume
}

/** The key prefix on the bucket for a path on the pod: the volume is the bucket, so the mount path comes off. */
export function s3Key(remote: string, mountPath = '/workspace'): string {
  const base = slash(mountPath || '/workspace')
  if (!remote.startsWith(base)) throw bad(`${remote} is not under the volume's mount path ${base}`)
  return remote.slice(base.length)
}

/** The AWS CLI's exclude globs for EXCLUDE: `*` crosses '/', so each name is matched at the root and below, as a file and as a folder. */
export const s3Excludes = (): string[] => EXCLUDE.map((e) => e.replace(/\/$/, '')).flatMap((n) => [n, `*/${n}`, `${n}/*`, `*/${n}/*`]).flatMap((p) => ['--exclude', p])

/** The AWS CLI's globs for the run's own excludes: `/NAME/` is the top level of the folder pushed, `NAME/` that folder anywhere below it. */
/** One rsync-style exclude pattern as AWS CLI globs (a pure function, `*` crosses `/`): `X/` is a folder anywhere (`X/*`, `*\/X/*`), `/X/` the one at the top (`X/*`), a plain `X` a file or folder at any depth (`X`, `*\/X` and what is under it), `/X` the top-level one; a pattern with a slash inside is anchored, as in rsync. */
export function s3Glob(p: string): string[] {
  const dirOnly = p.endsWith('/'), name = p.replace(/^\//, '').replace(/\/$/, ''), anchored = p.startsWith('/') || name.includes('/')
  if (dirOnly) return anchored ? [`${name}/*`] : [`${name}/*`, `*/${name}/*`]
  return anchored ? [name, `${name}/*`] : [name, `*/${name}`, `${name}/*`, `*/${name}/*`]
}
export const s3ExcludesFor = (exclude: string[] = []): string[] => exclude.flatMap((e) => s3Glob(e).flatMap((g) => ['--exclude', g]))

export const S3_KEYS = ['RUNPOD_S3_ACCESS_KEY', 'RUNPOD_S3_SECRET_KEY'] as const

/** The env the AWS CLI reads, from RUNPOD_S3_ACCESS_KEY / RUNPOD_S3_SECRET_KEY in the environment or the settings file. */
export function s3Env(lookup: (name: string) => string = settings.lookup): Record<string, string> {
  const [access, secret] = S3_KEYS.map(lookup)
  if (!access || !secret) throw new CoreError(401, `${S3_KEYS.join(' and ')} are not set: make an S3 API key in the RunPod console (Settings, S3 API keys; the secret shows once) and put both in the environment or ${settings.file()}`)
  return { AWS_ACCESS_KEY_ID: access, AWS_SECRET_ACCESS_KEY: secret }
}

/** AWS CLI 2.23+ adds a CRC checksum to every upload by default; RunPod's S3 API does not take it and answers SignatureDoesNotMatch on CreateMultipartUpload (every file over 8 MiB; small files, sent as one PutObject, went through: Binc's log, 2026-12-05, aws-cli 2.40.3). `when_required` sends the checksum only where an operation demands it. */
export const AWS_CHECKSUM_ENV = { AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required', AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required' } as const

/** The whole environment an `aws` call to RunPod's S3 runs in: the app's keys over the shell's. A profile or session token left in the shell (AWS_PROFILE, AWS_DEFAULT_PROFILE, AWS_SESSION_TOKEN) would sign with the wrong credentials (SignatureDoesNotMatch on CreateMultipartUpload), so they are dropped, as panama.ts does. */
export function s3ProcessEnv(lookup: (name: string) => string = settings.lookup, base: NodeJS.ProcessEnv = process.env, o: { singlePart?: boolean; requests?: number } = {}): NodeJS.ProcessEnv {
  const { AWS_PROFILE: _p, AWS_DEFAULT_PROFILE: _d, AWS_SESSION_TOKEN: _t, ...rest } = base
  const cfg = mounts.load()
  return { ...rest, ...AWS_CHECKSUM_ENV, AWS_CONFIG_FILE: awsConfigFile(o.singlePart ?? cfg.s3_single_part, o.requests ?? s3Requests(cfg.sync_parallel)), ...s3Env(lookup) }
}

/** The environment an `aws` call to a STORAGE (Wasabi or your own) runs in: that storage's own keys, never RunPod's; no profile or session token from the shell. */
export function storageProcessEnv(keys: { AWS_ACCESS_KEY_ID: string; AWS_SECRET_ACCESS_KEY: string; AWS_REGION?: string }, base: NodeJS.ProcessEnv = process.env, requests: number = s3Requests(mounts.load().sync_parallel)): NodeJS.ProcessEnv {
  const { AWS_PROFILE: _p, AWS_DEFAULT_PROFILE: _d, AWS_SESSION_TOKEN: _t, ...rest } = base
  return { ...rest, ...AWS_CHECKSUM_ENV, AWS_CONFIG_FILE: awsConfigFile(false, requests), ...keys }
}

/** How many requests the AWS CLI keeps in flight on a push over S3: it does 10 by default; the Default Configuration's Parallel uploads (default 8) sets it to twice that, never fewer than the CLI's 10, at most 64. */
export const s3Requests = (parallel: number | undefined): number => Math.min(64, Math.max(10, 2 * (Number.isFinite(parallel) ? Number(parallel) : 8)))

/** An AWS config file for one push: the requests in flight, and, for the fallback (Default Configuration, "Upload each file in one request"), a multipart threshold of 5 GB so no file goes through CreateMultipartUpload. The CLI has no environment variable for either, so AWS_CONFIG_FILE points at this file (the shell's profiles are dropped above anyway). */
export function awsConfigFile(singlePart: boolean, requests: number): string {
  const f = join(tmpdir(), `runpod-manager-aws-${singlePart ? 'single' : 'multi'}-${requests}.conf`)
  writeFileSync(f, `[default]\ns3 =\n  max_concurrent_requests = ${requests}\n${singlePart ? '  multipart_threshold = 5GB\n  multipart_chunksize = 5GB\n' : ''}`)
  return f
}

export interface S3Options { mountPath?: string; dryRun?: boolean; exclude?: string[]; /** a push over S3 skips symbolic links (`--no-follow-symlinks`): following one is how a 2.1 TB tree fills a volume; rsync copies a link as a link, so the two transports agree that the contents are not sent */ noFollow?: boolean }

// cp --recursive, not sync: sync struggles past 10,000 files (ADR-007 G), so the push goes folder by folder; a rerun
// carries on over what is there, files over the part size go up as multipart, and nothing is ever removed.
function s3Base(volume: VolumeRef, o: S3Options): string[] {
  return ['aws', 's3', 'cp', '--recursive', '--endpoint-url', endpointOf(volume), '--region', volume.datacenter, ...(o.dryRun ? ['--dryrun'] : []), ...(o.noFollow ? ['--no-follow-symlinks'] : []), ...s3Excludes(), ...s3ExcludesFor(o.exclude)]
}
const bucketUrl = (volume: VolumeRef, remote: string, o: S3Options) => `s3://${volume.id}/${volume.prefix ?? ''}${s3Key(remote, o.mountPath)}`
/** Push one folder onto the volume. */
export const s3Cmd = (local: string, volume: VolumeRef, remote: string, o: S3Options = {}): string[] => [...s3Base(volume, { ...o, noFollow: true }), local, bucketUrl(volume, remote, o)]
/** List what is on the target below a folder, with sizes (docs/ADR-081): the skip of a push over S3. */
export const s3LsCmd = (volume: VolumeRef, remote: string, o: S3Options = {}): string[] => ['aws', 's3', 'ls', bucketUrl(volume, remote, o), '--recursive', '--endpoint-url', endpointOf(volume), '--region', volume.datacenter]
/** The same, one folder level only (no `--recursive`): what is directly in `dir` below the step's folder. For a target whose whole-tree listing is too slow (renders and caches a pod wrote). */
export const s3LsDirCmd = (volume: VolumeRef, remote: string, dir: string, o: S3Options = {}): string[] => { const c = s3LsCmd(volume, remote, o); c[3] = `${c[3]}${dir ? `${dir}/` : ''}`; c.splice(4, 1); return c }
/** The key prefix the listing's lines start with. */
export const s3KeyPrefix = (volume: VolumeRef, remote: string, o: S3Options = {}): string => `${volume.prefix ?? ''}${s3Key(remote, o.mountPath)}`
/** Pull one folder off the volume. */
export const s3PullCmd = (volume: VolumeRef, remote: string, local: string, o: S3Options = {}): string[] => [...s3Base(volume, o), bucketUrl(volume, remote, o), local]

/** One file copied by key (`aws s3 cp`): the paths filter of an S3 sync (docs/ADR-046). `rel` is relative to the step's folder on both sides; additive, nothing is removed.
 *  Pull: the volume's file to `local`; push: this PC's file to the volume. `aws s3 cp` makes the folders it needs on this PC. */
export const s3FileCmd = (direction: 'push' | 'pull', volume: VolumeRef, remote: string, local: string, rel: string, o: S3Options = {}): string[] => {
  const url = `s3://${volume.id}/${volume.prefix ?? ''}${s3Key(remote, o.mountPath)}${rel}`, file = `${slash(local)}${rel}`
  return ['aws', 's3', 'cp', '--endpoint-url', endpointOf(volume), '--region', volume.datacenter, ...(o.dryRun ? ['--dryrun'] : []), ...(direction === 'push' ? [file, url] : [url, file])]
}

// ----- pull -----

/** Where the shots live and what a shot is called (shared/shapes/shot-folder.json: applies_to, name_pattern). */
export const SHOT_AREAS = ['10_CORROSION', '20_STEREO', '30_CREATIVE', '40_TITLES', '50_RND']
export const SHOT_NAME = /^[a-z]+-[0-9]{3}[a-z]?$/
/** The folders a pod writes in a shot (ADR-007's table). */
export const SHOT_OUTPUTS = { review: '06_REVIEW', deliver: '07_DELIVER' } as const
export const PULL_KEYS = ['output', 'shared/input', 'shared/models', 'shared/workflows', ...Object.keys(SHOT_OUTPUTS)]

const isDir = (p: string) => { try { return statSync(p).isDirectory() } catch { return false } }

/** The shots in the project tree on this PC, as `<area>/<shot>`, sorted. Templates and anything not shaped like a shot are left out. */
export function listShots(projectRoot: string): string[] {
  const out: string[] = []
  for (const area of SHOT_AREAS) {
    const dir = join(projectRoot, area)
    if (!isDir(dir)) continue
    for (const name of readdirSync(dir).sort()) if (SHOT_NAME.test(name) && isDir(join(dir, name))) out.push(`${area}/${name}`)
  }
  return out
}

/** What comes down: ComfyUI's output, then each shot's 06_REVIEW and 07_DELIVER. `shots` are `<area>/<shot>` under
 *  the project tree (listShots); `only` narrows to output, review, deliver. A folder not mapped here is skipped with a
 *  word to `warn`. */
export function pullPlan(cfg: mounts.MountsConfig, shots: string[], only: Set<string> = new Set(), warn: (msg: string) => void = () => {}): Step[] {
  const want = (k: string) => !only.size || only.has(k)
  const rows = mounts.folderRows(cfg)
  const out: Step[] = []
  const shared = rows.find((r) => r.key === 'comfy-shared')
  const keyOf = (d: string) => (d === 'output' ? 'output' : `shared/${d}`)
  const choices = cfg.pull_shared ?? [...mounts.PULL_SHARED_DEFAULT]
  const dirs = choices.filter((d) => d !== 'plates' && want(keyOf(d)))
  if (shared && dirs.length) {
    // docs/ADR-095: output comes down into the Output Folder when one is set; the other folders stay in ComfyUI-Shared
    const to = mounts.outputDest(cfg)
    if (!shared.local && (!to.custom || dirs.some((d) => d !== 'output'))) warn(`skip ${to.custom ? 'ComfyUI-Shared folders' : 'output'}: comfy-shared is not mapped on this PC`)
    for (const d of dirs) {
      const own = d === 'output' && to.custom
      if (own && to.problem) { warn(`skip output: ${to.problem}`); continue }
      if (!own && !shared.local) continue
      out.push({ key: keyOf(d), local: own ? slash(to.dir!) : slash(shared.local) + d + '/', remote: slash(shared.container) + d + '/' })
    }
  }
  // `plates` in the Down list: the pod's plates mount (/workspace/plates) comes down into the custom Plates folder when one is mapped, else into ComfyUI-Shared/plates; a round's or a shot's own plates folder that is there
  // gets its own part of it (/workspace/plates/<round>/<shot>/ into <round>/<shot>/plates), and that part is left out of the first so it does not come twice. A pull never makes a plates folder inside a round. A pull of a folder
  // never needs the named yes a push of plates does.
  const platesRow = rows.find((r) => r.key === 'plates')
  if (choices.includes('plates') && want('plates')) {
    const places = platesPlaces(cfg), base = platesRow ? slash(platesRow.container) : '/workspace/plates/'
    const apart = places.rounds.map((r) => `/${r.rel}/`)
    const home = platesRow?.local ? { key: 'plates', local: slash(platesRow.local) } : places.shared ? { key: mounts.SHARED_PLATES_KEY, local: slash(places.shared) } : null
    if (!home) warn(`skip plates: ${PLATES_PULL_UNMAPPED}`)
    else out.push({ ...home, remote: base, ...(apart.length ? { exclude: apart } : {}) })
    for (const rp of places.rounds) out.push({ key: `${mounts.SHARED_PLATES_KEY}/${rp.rel}`, local: slash(rp.local), remote: `${base}${rp.rel}/` })
  }
  const project = rows.find((r) => r.key === 'project')
  const shotKeys = Object.entries(SHOT_OUTPUTS).filter(([k]) => want(k))
  if (project && shotKeys.length) {
    if (!project.local) warn('skip shots: project is not mapped on this PC')
    else for (const shot of shots) for (const [, folder] of shotKeys) out.push({ key: `${shot}/${folder}`, local: `${slash(project.local)}${shot}/${folder}/`, remote: `${slash(project.container)}${shot}/${folder}/` })
  }
  return out
}
