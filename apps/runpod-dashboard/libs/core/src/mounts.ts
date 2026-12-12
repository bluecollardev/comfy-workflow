/**
 * Mount configuration: the three folders on this PC that every runtime needs, and how a pod gets them.
 *
 * The app runs on one PC. On each PC the user maps three folders, anywhere on its disks: the
 * project tree, the served plates and ComfyUI-Shared. That mapping is the whole configuration
 * (~/.config/runpod-pod-manager/mounts.json). Everything else is derived: on this PC the folders
 * are used where they are through PROJECT_ROOT, PLATES_ROOT and COMFY_SHARED; on a pod the network
 * volume carries them at fixed places under the mount path, the same env points at them, and the
 * paths the project's own files declare (the job files' root line, the shots' SOURCES.csv, the
 * structure master) are linked onto them by the image's entrypoint (COMFY_LINKS).
 *
 * Same file formats and the same derivations as the Python module it replaces (docs/ADR-005).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { statfs } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { bad, CoreError } from './errors.js'
import * as modelsonly from './modelsonly.js'
import * as outputseen from './outputseen.js'
import { mirrorDir, mountsFile } from './paths.js'
import * as wanted from './wanted.js'
import * as gpus from './gpus.js'
import * as history from './history.js'
import * as settings from './settings.js'
import { folderShapes, shape } from './shape.js'
import * as platestree from './platestree.js'

/** The ComfyUI-Shared subfolders a push can carry, in the order the panel shows them; and what carries by default: not `output`, which pods write and a push of it only sends the PC's own old renders up. */
export const SYNC_SHARED = ['input', 'models', 'node-packs', 'output', 'workflows'] as const
/** What the Up and Down lists can name: the ComfyUI-Shared subfolders and `plates`, which is not one of them (its own mount, /workspace/plates, with its own folder row). Up: a push carries the custom Plates folder, which still needs a named yes on each run; Down: a pull brings /workspace/plates to the Plates folder (else ComfyUI-Shared/plates). Off in both by default. The plates INSIDE ComfyUI-Shared are not a choice here: they go with its sync (SHARED_PLATES_KEY). */
export const SYNC_CHOICES = [...SYNC_SHARED, 'plates'] as const
export const SYNC_SHARED_DEFAULT = ['input', 'models', 'node-packs', 'workflows'] as const
export const PULL_SHARED_DEFAULT = ['output'] as const
/** Sync To Storage uploads at once (docs/ADR-066): the default and the most the setting accepts. */
export const VOLUME_SYNC_WORKERS_DEFAULT = 12, VOLUME_SYNC_WORKERS_MAX = 32
/** The pod image selected by default (ADR-020, ADR-024): ours, on GitHub's registry, built by Actions. A pod cannot pull a bare local name, so the default is the registry reference;
 *  COMFY_IMAGE overrides it, and an image saved in the Default Configuration wins over both. */
/** Pinned by digest (ADR-020 amendment 2026-11-15): the contract-v26 tag is re-pushed on every rebuild, a digest is not. Bump it with a release when a new build is trusted. */
export const DEFAULT_IMAGE_REF = 'ghcr.io/bluecollardev/comfy-app@sha256:c0b6ec76db493318d0b28b5e9905523abe0cfb2246baca92326044dc462d5969'
/** `latest` (ADR-077): the newest build of our image on the registry, found when a pod is created. COMFY_IMAGE still overrides it; a saved image wins over both. */
export const DEFAULT_IMAGE = () => process.env.COMFY_IMAGE || 'latest'

export interface Link { path: string; target: string; required: boolean; mode: string; what: string; folder: string }
export interface CustomFolder { name: string; local: string; container: string; link: string; mode: string }
/** Auto sync for the pods a configuration creates (docs/ADR-046): applied to each new pod right after it is created. Turning it on needs the name of who says yes. */
export interface AutoSyncConfig { enabled: boolean; pull: boolean; push: boolean; approved_by: string }
export const AUTO_SYNC_DEFAULT: AutoSyncConfig = { enabled: false, pull: true, push: false, approved_by: '' }
export const normalizeAutoSync = (v: unknown): AutoSyncConfig => {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<AutoSyncConfig>
  return { enabled: o.enabled === true, pull: o.pull === undefined ? true : o.pull === true, push: o.push === true, approved_by: typeof o.approved_by === 'string' ? o.approved_by.trim() : '' }
}
/** How DPX sequences are rendered into mp4 for playback and review (docs/ADR-048): where, which kind, the sizes, the codecs, the frame rate, whether the proxies are pulled to this PC. NEVER holds an approver or an allow_partial default: a review needs a named yes on each run, and partial is chosen per run. */
/** Auto-publish (ADR-050): approved review videos go to the publish destination by themselves. APP-WIDE (the Default Configuration only; a pod's own configuration never keeps it). `standing` is the named approval that turned it on: it is only ever created by autopublish.setSettings (a person, in the window) and never travels in an import. */
export interface AutoPublishTargets { s3: boolean; slack: boolean; tunnel: boolean }
/** Auto-publish can render the finished sequences itself (ADR-050); `enabled_at` is when it was switched on (nothing older is ever rendered). */
/** What the DPX frames can be STATED to be (policy/colour.md: stated by a person, never guessed); the proxy or review is a converted Rec.709 view of it (kodak-log: tagged only). */
export const COLOUR_INS: readonly string[] = ['p3-d65-gamma26', 'p3-d65-srgb', 'p3-d65-gamma22', 'kodak-log', 'linear-p3-d65', 'linear-rec709', 'cineon']
export interface AutoGenerateConfig { enabled: boolean; where: 'local' | 'pod'; preset: 'review' | 'tunnel'; max_per_day: number | null; settle_minutes: number; fallback_local: boolean; /** what the DPX frames are, STATED by a person (policy/colour.md: never guessed): used for every generated sequence whose header says log or linear; null = such sequences are skipped */ colour_in: string | null; enabled_at?: string }
export const AUTO_GENERATE_DEFAULT: AutoGenerateConfig = { enabled: false, where: 'local', preset: 'review', max_per_day: 20, settle_minutes: 5, fallback_local: false, colour_in: null }
export function normalizeAutoGenerate(v: unknown): AutoGenerateConfig {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>, d = AUTO_GENERATE_DEFAULT
  const cap = o.max_per_day === undefined ? d.max_per_day : typeof o.max_per_day === 'number' && Number.isFinite(o.max_per_day) && o.max_per_day !== 0 ? o.max_per_day : null
  return { enabled: o.enabled === true, where: (o.where === undefined ? d.where : o.where) as AutoGenerateConfig['where'], preset: (o.preset === undefined ? d.preset : o.preset) as AutoGenerateConfig['preset'], max_per_day: cap, settle_minutes: typeof o.settle_minutes === 'number' && Number.isFinite(o.settle_minutes) ? o.settle_minutes : d.settle_minutes, fallback_local: o.fallback_local === true, colour_in: typeof o.colour_in === 'string' ? o.colour_in : null, ...(typeof o.enabled_at === 'string' && o.enabled === true ? { enabled_at: o.enabled_at } : {}) }
}
export function validateAutoGenerate(g: AutoGenerateConfig): void {
  if (g.where !== 'local' && g.where !== 'pod') throw bad('auto_publish.generate.where is local or pod')
  if (g.preset !== 'review' && g.preset !== 'tunnel') throw bad('auto_publish.generate.preset is review or tunnel')
  if (g.max_per_day !== null && !(Number.isInteger(g.max_per_day) && g.max_per_day >= 1 && g.max_per_day <= 500)) throw bad('auto_publish.generate.max_per_day is empty (no limit) or a whole number from 1 to 500')
  if (g.colour_in !== null && !COLOUR_INS.includes(g.colour_in)) throw bad(`auto_publish.generate.colour_in is empty or one of ${COLOUR_INS.join(', ')}`)
  if (!(Number.isInteger(g.settle_minutes) && g.settle_minutes >= 1 && g.settle_minutes <= 120)) throw bad('auto_publish.generate.settle_minutes is a whole number of minutes from 1 to 120')
}
export interface AutoPublishConfig { /** Auto-generate: render the new finished sequences too (off by default; Default Configuration only) */ generate: AutoGenerateConfig; /** where Auto-publish looks for finished reviews: this PC's output/deliver/ and/or the volume's (Default Configuration only) */ sources: { local: boolean; volume: boolean }; /** how often the volume is listed, in minutes (1 to 120) */ volume_scan_minutes: number; /** the round a shot is published into, `{date}` = the local day: `tunnel-v11_{date}_r01` */ round: string; /** also publish the source DPX frames a review's sidecar names (this PC, else streamed from the volume) */ include_dpx: boolean; /** with include_dpx: make the corrected copy of each sequence (`dpx_fix`, the Prepare For Delivery settings) before the upload and send the copy; false = the DPX frames are never uploaded (the review video only) */ fix_dpx: boolean; /** which sequences and reviews Auto-generate and Auto-publish touch: `edl` (the default) = only elements of the loaded EDL, everything else is skipped with `not in the EDL` (and with no EDL loaded nothing is queued: `no EDL loaded`); `all` = everything they find (the old behaviour) */ scope: 'edl' | 'all'; /** true = a person must approve each review version first (the old gate); false (the default) = every eligible review goes under the standing approval (Default Configuration only) */ require_approval: boolean; enabled: boolean; dry_run: boolean; /** what turning it on does: start in dry run (true, the default) or go live at once (false); only a preference, window-only like `enabled` */ dry_run_first: boolean; window_minutes: number; /** at most this many automatic uploads a day (1..50); null = no limit (the default) */ daily_cap: number | null; /** where it sends: S3, a Slack announcement of the upload (needs S3), Tunnel (not available yet) */ targets: AutoPublishTargets; standing?: { approved_by: string; at: string } }
export const AUTO_PUBLISH_DEFAULT: AutoPublishConfig = { generate: { ...AUTO_GENERATE_DEFAULT }, sources: { local: true, volume: true }, volume_scan_minutes: 5, round: 'tunnel-v11_{date}_r01', include_dpx: false, fix_dpx: true, scope: 'edl', require_approval: false, enabled: false, dry_run: true, dry_run_first: true, window_minutes: 0, daily_cap: null, targets: { s3: true, slack: false, tunnel: false } }
export function normalizeAutoPublish(v: unknown): AutoPublishConfig {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>, d = AUTO_PUBLISH_DEFAULT
  const num = (x: unknown, dflt: number) => (typeof x === 'number' && Number.isFinite(x) ? x : dflt)
  const st = o.standing && typeof o.standing === 'object' ? (o.standing as Record<string, unknown>) : null
  const standing = st && typeof st.approved_by === 'string' && st.approved_by.trim() && typeof st.at === 'string' ? { approved_by: st.approved_by.trim().slice(0, 80), at: st.at } : undefined
  const t = (o.targets && typeof o.targets === 'object' ? o.targets : {}) as Record<string, unknown>
  // an earlier shape (never released) had a boolean `slack`: it maps to targets.slack and is dropped on the next save
  const targets = { s3: t.s3 === undefined ? true : t.s3 === true, slack: t.slack === undefined ? o.slack === true : t.slack === true, tunnel: t.tunnel === true }
  const round = typeof o.round === 'string' && o.round.trim() ? o.round.trim() : d.round
  const so = (o.sources && typeof o.sources === 'object' ? o.sources : {}) as Record<string, unknown>
  return { generate: normalizeAutoGenerate(o.generate), sources: { local: so.local !== false, volume: so.volume !== false }, volume_scan_minutes: num(o.volume_scan_minutes, d.volume_scan_minutes), round, include_dpx: o.include_dpx === true, fix_dpx: o.fix_dpx !== false, scope: o.scope === 'all' ? 'all' : 'edl', require_approval: o.require_approval === true, enabled: o.enabled === true, dry_run: o.dry_run !== false, dry_run_first: o.dry_run_first !== false, window_minutes: num(o.window_minutes, d.window_minutes), daily_cap: typeof o.daily_cap === 'number' && Number.isFinite(o.daily_cap) && o.daily_cap !== 0 ? o.daily_cap : null, targets, ...(standing ? { standing } : {}) }
}
export function validateAutoPublish(a: AutoPublishConfig): void {
  if (a.scope !== 'edl' && a.scope !== 'all') throw bad("auto_publish.scope is 'edl' (only elements of the loaded EDL) or 'all'")
  if (!(Number.isInteger(a.window_minutes) && a.window_minutes >= 0 && a.window_minutes <= 120)) throw bad('auto_publish.window_minutes is a whole number of minutes from 0 to 120')
  if (a.daily_cap !== null && !(Number.isInteger(a.daily_cap) && a.daily_cap >= 1 && a.daily_cap <= 100)) throw bad('auto_publish.daily_cap is empty or 0 (no limit) or a whole number from 1 to 100')
  if (!/^[A-Za-z0-9._{}-]{3,100}$/.test(a.round) || !/^[A-Za-z0-9._-]{3,100}$/.test(a.round.replace(/\{date\}/g, '2026-01-01')) || a.round.includes('..')) throw bad('auto_publish.round is a round name (3 to 100 letters, digits . _ -), with {date} for the day')
  if (typeof a.fix_dpx !== 'boolean') throw bad('auto_publish.fix_dpx is true or false')
  validateAutoGenerate(a.generate)
  if (!a.sources.local && !a.sources.volume) throw bad('Choose at least one place to watch')
  if (!(Number.isInteger(a.volume_scan_minutes) && a.volume_scan_minutes >= 1 && a.volume_scan_minutes <= 120)) throw bad('auto_publish.volume_scan_minutes is a whole number of minutes from 1 to 120')
  if (a.targets.tunnel) throw bad('auto_publish.targets.tunnel: Tunnel is not available yet')
  if (a.targets.slack && !a.targets.s3) throw bad('auto_publish.targets.slack: Slack announces an upload: turn S3 on')
  if (a.enabled && !a.targets.s3 && !a.targets.slack) throw bad('auto_publish.targets: at least one of s3 or slack must be on while Auto-publish is on')
  if (a.enabled && !a.standing) throw bad('auto_publish.enabled needs a standing approval: Auto-publish is turned on in the window, by a person')
}
/** The Outputs window's choices, app-wide (the Default Configuration only; a pod's own configuration never keeps it). */
export interface OutputsConfig { hide_empty_folders: boolean }
export const OUTPUTS_DEFAULT: OutputsConfig = { hide_empty_folders: true }
export const normalizeOutputs = (v: unknown): OutputsConfig => ({ hide_empty_folders: !(v && typeof v === 'object') || (v as Record<string, unknown>).hide_empty_folders === undefined ? OUTPUTS_DEFAULT.hide_empty_folders : ((v as Record<string, unknown>).hide_empty_folders as boolean) })
export function validateOutputs(o: OutputsConfig): void { if (typeof o.hide_empty_folders !== 'boolean') throw bad('outputs.hide_empty_folders is true or false') }
/** Where the EDL is read from (ADR-050): null = the V11 path of the Panama exchange bucket. Default Configuration only. */
export interface EdlConfig { source: { bucket: string; key: string } | { file: string } | null }
export const EDL_DEFAULT: EdlConfig = { source: null }
export function normalizeEdl(v: unknown): EdlConfig {
  const s = (v && typeof v === 'object' ? (v as Record<string, unknown>).source : null) as Record<string, unknown> | null | undefined
  if (s && typeof s === 'object') { if (typeof s.file === 'string' && s.file.trim()) return { source: { file: s.file.trim() } }; if (typeof s.bucket === 'string' && typeof s.key === 'string' && s.bucket.trim() && s.key.trim()) return { source: { bucket: s.bucket.trim(), key: s.key.trim() } } }
  return { source: null }
}
export function validateEdl(e: EdlConfig): void {
  const s = e.source; if (!s) return
  if ('file' in s) { if (!s.file.startsWith('/')) throw bad('edl.source.file is an absolute path') } else if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(s.bucket) || s.key.startsWith('/') || s.key.split('/').includes('..')) throw bad('edl.source is { bucket, key } (a bucket name and a key with no leading slash and no ..), or { file }')
}
/**
 * Prepare For Delivery (ADR-055 section 12): the defaults of the corrected DPX copies (`dpx_fix`, the Outputs window's Prepare For Delivery). Default Configuration only, exported and imported
 * with the other settings. The clip name and the start timecode come from the EDL (the `edl` block says where it is read from), the rest is here. A person's yes (`approved_by`) is NOT part of it.
 * An older configuration without the block loads with the defaults below.
 */
export interface DeliveryPrepareConfig {
  /** the folder under the volume's output/ the corrected copies are written to (a plain folder name) */ out_dir: string
  /** the DPX transfer and colorimetric code the copies carry: user-defined (0, the PDF) or linear (2, what the pipeline wrote) */ colour_code: 'user-defined' | 'linear'
  /** the gamma written to the TV information header */ gamma: number
  /** where the frame rate comes from: the clip name (24 for a `_24_` clip, else `fps`) or always `fps` */ fps_source: 'clip-name' | 'fixed'
  /** the frame rate for a clip whose name does not say, or for every clip when fps_source is fixed */ fps: number
  /** where the start timecode comes from: the EDL, or 00:00:00:00 for every clip */ timecode_source: 'edl' | 'zero'
  /** set the film header's frame position, sequence length and frame rate (the PDF), or leave them as the pipeline wrote them */ frame_position: 'set' | 'keep'
  /** a copy that already exists is kept (true) or written again (false); the original frames are never touched either way */ skip_existing: boolean
}
export const DELIVERY_PREPARE_DEFAULT: DeliveryPrepareConfig = { out_dir: '_delivery_v11', colour_code: 'user-defined', gamma: 2.6, fps_source: 'clip-name', fps: 23.976, timecode_source: 'edl', frame_position: 'set', skip_existing: false }
export function normalizeDeliveryPrepare(v: unknown): DeliveryPrepareConfig {
  const o = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>, d = DELIVERY_PREPARE_DEFAULT
  const num = (x: unknown, def: number) => (typeof x === 'number' && Number.isFinite(x) ? x : def)
  return {
    out_dir: typeof o.out_dir === 'string' && o.out_dir.trim() ? o.out_dir.trim() : d.out_dir,
    colour_code: o.colour_code === 'linear' ? 'linear' : o.colour_code === 'user-defined' ? 'user-defined' : (typeof o.colour_code === 'string' ? (o.colour_code as never) : d.colour_code),
    gamma: num(o.gamma, d.gamma),
    fps_source: o.fps_source === 'fixed' ? 'fixed' : o.fps_source === 'clip-name' || o.fps_source === undefined ? 'clip-name' : (o.fps_source as never),
    fps: num(o.fps, d.fps),
    timecode_source: o.timecode_source === 'zero' ? 'zero' : o.timecode_source === 'edl' || o.timecode_source === undefined ? 'edl' : (o.timecode_source as never),
    frame_position: o.frame_position === 'keep' ? 'keep' : o.frame_position === 'set' || o.frame_position === undefined ? 'set' : (o.frame_position as never),
    skip_existing: o.skip_existing === true,
  }
}
export function validateDeliveryPrepare(c: DeliveryPrepareConfig): void {
  if (!/^[A-Za-z0-9._-]{1,60}$/.test(c.out_dir) || c.out_dir === '.' || c.out_dir === '..' || c.out_dir.includes('..')) throw bad('delivery_prepare.out_dir is one plain folder name (letters, digits . _ -, at most 60) under the volume\'s output/')
  if (c.colour_code !== 'user-defined' && c.colour_code !== 'linear') throw bad('delivery_prepare.colour_code is user-defined or linear')
  if (!(c.gamma >= 0.1 && c.gamma <= 10)) throw bad('delivery_prepare.gamma is a number from 0.1 to 10')
  if (c.fps_source !== 'clip-name' && c.fps_source !== 'fixed') throw bad('delivery_prepare.fps_source is clip-name or fixed')
  if (!(c.fps >= 1 && c.fps <= 120)) throw bad('delivery_prepare.fps is a frame rate from 1 to 120')
  if (c.timecode_source !== 'edl' && c.timecode_source !== 'zero') throw bad('delivery_prepare.timecode_source is edl or zero')
  if (c.frame_position !== 'set' && c.frame_position !== 'keep') throw bad('delivery_prepare.frame_position is set or keep')
  if (typeof c.skip_existing !== 'boolean') throw bad('delivery_prepare.skip_existing is true or false')
}
/** What a render does with log or linear frames when nobody has stated their colour (ADR-048): `ask` skips them with a warning, `format` converts from `format`, `guess` converts from the DPX header (and says so). The Tunnel preset and a bkk-return publish never guess. */
export interface RenderColour { mode: 'ask' | 'format' | 'guess' | 'known'; format?: string; /** who and when last set it (kept for the manifest and the sidecar) */ set_by?: string; set_at?: string }
export const SBS_MODES = ['both', 'review', 'full', 'off'] as const
export type SbsMode = (typeof SBS_MODES)[number]
export interface RenderSettings { /** side-by-side videos of a stereo shot made by Generate Outputs: both, the 3840 review copy, the full width, or none */ sbs: SbsMode; /** the colour setting for frames whose header says log, linear or printing density */ colour: RenderColour; where: 'auto' | 'pod' | 'local'; kind: 'proxy' | 'review'; proxy_width: 'source' | 960 | 1280 | 1920; review_width: 'source' | 960 | 1280 | 1920; codecs: ('h264' | 'prores422hq')[]; fps: 'auto' | number; /** a preset: `tunnel` = the Tunnel proxy (H.264, 1920x1080, tagged Rec.709, a start timecode, no burn-ins) */ preset: 'none' | 'tunnel'; /** Convert To Rec.709 (default OFF): when ON the review and proxy videos are converted from the frames' stated colour (Gamma 2.6 P3-D65) to a Rec.709 view; OFF keeps the frames' signal and only states it in the sidecar and DELIVERY.md. The Tunnel preset always converts. A request or an import's own value wins. */ rec709: boolean; /** Sync the renders to this PC when done (default OFF) */ pull: boolean; /** Skip existing: the Generate window starts from it (default ON); a request's own value always wins */ skip_existing: boolean; /** what the Generate window pre-ticks for "Publish to S3 / Post to Slack when done" (default both off): a preference only, a run still needs its own `publish` field and approved_by */ publish: { s3: boolean; slack: boolean } }
export const RENDER_DEFAULT: RenderSettings = { sbs: 'off', colour: { mode: 'known' }, where: 'auto', kind: 'review', proxy_width: 'source', review_width: 'source', codecs: ['prores422hq'], fps: 'auto', preset: 'none', rec709: true, pull: false, skip_existing: true, publish: { s3: true, slack: false } }
export const RENDER_WIDTHS = ['source', 960, 1280, 1920] as const
export const RENDER_CODECS = ['h264', 'prores422hq'] as const
export function normalizeRenderColour(v: unknown): RenderColour {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>, mode = o.mode === 'format' || o.mode === 'guess' || o.mode === 'ask' ? o.mode : 'known'   // no setting: the project's known colour (renders.pickColour)
  return { mode, ...(typeof o.format === 'string' && o.format ? { format: o.format } : {}), ...(typeof o.set_by === 'string' && o.set_by ? { set_by: o.set_by.slice(0, 80) } : {}), ...(typeof o.set_at === 'string' && o.set_at ? { set_at: o.set_at.slice(0, 40) } : {}) }
}
export function normalizeRender(v: unknown): RenderSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>, d = RENDER_DEFAULT
  const width = (x: unknown, dflt: RenderSettings['proxy_width']) => ((RENDER_WIDTHS as readonly unknown[]).includes(x) ? x : (RENDER_WIDTHS as readonly unknown[]).includes(Number(x)) && x !== '' && x !== null ? Number(x) : x === undefined ? dflt : x) as RenderSettings['proxy_width']
  return {
    where: (o.where === undefined ? d.where : o.where) as RenderSettings['where'], kind: (o.kind === undefined ? d.kind : o.kind) as RenderSettings['kind'], proxy_width: width(o.proxy_width, d.proxy_width), review_width: width(o.review_width, d.review_width),
    codecs: (Array.isArray(o.codecs) ? [...new Set(o.codecs as RenderSettings['codecs'])] : [...d.codecs]), fps: (o.fps === undefined ? d.fps : o.fps) as RenderSettings['fps'], pull: o.pull === undefined ? d.pull : (o.pull as boolean),
    preset: (o.preset === undefined ? d.preset : o.preset) as RenderSettings['preset'],
    rec709: o.rec709 === undefined ? d.rec709 : (o.rec709 as boolean),
    sbs: o.sbs === undefined ? d.sbs : (o.sbs as SbsMode),
    colour: normalizeRenderColour(o.colour),
    skip_existing: o.skip_existing === undefined ? d.skip_existing : (o.skip_existing as boolean),
    publish: { s3: (o.publish as Record<string, unknown> | undefined)?.s3 === undefined ? d.publish.s3 : (o.publish as Record<string, unknown>).s3 === true, slack: (o.publish as Record<string, unknown> | undefined)?.slack === true },
  }
}
export function validateRender(r: RenderSettings): void {
  if (!['ask', 'format', 'guess', 'known'].includes(r.colour.mode)) throw bad('render.colour.mode is ask, format, guess or known')
  if (r.colour.mode === 'format' && !(r.colour.format && COLOUR_INS.includes(r.colour.format))) throw bad(`render.colour.format is one of ${COLOUR_INS.join(', ')} when the mode is format`)
  if (r.colour.format !== undefined && !COLOUR_INS.includes(r.colour.format)) throw bad(`render.colour.format is one of ${COLOUR_INS.join(', ')}`)
  if (!['auto', 'pod', 'local'].includes(r.where)) throw bad('render.where is auto, pod or local')
  if (!['proxy', 'review'].includes(r.kind)) throw bad('render.kind is proxy or review')
  for (const k of ['proxy_width', 'review_width'] as const) if (!(RENDER_WIDTHS as readonly unknown[]).includes(r[k])) throw bad(`render.${k} is source, 960, 1280 or 1920`)
  if (!Array.isArray(r.codecs) || !r.codecs.length || r.codecs.some((c) => !(RENDER_CODECS as readonly string[]).includes(c))) throw bad('render.codecs is a non-empty list of h264, prores422hq')
  if (!(r.fps === 'auto' || (typeof r.fps === 'number' && Number.isFinite(r.fps) && r.fps >= 1 && r.fps <= 240))) throw bad('render.fps is auto or a number from 1 to 240')
  if (typeof r.pull !== 'boolean') throw bad('render.pull is true or false')
  if (r.preset !== 'none' && r.preset !== 'tunnel') throw bad('render.preset is none or tunnel')
  if (typeof r.skip_existing !== 'boolean') throw bad('render.skip_existing is true or false')
  if (!(SBS_MODES as readonly string[]).includes(r.sbs)) throw bad(`render.sbs is one of ${SBS_MODES.join(', ')}`)
  if (typeof r.rec709 !== 'boolean') throw bad('render.rec709 is true or false')
  if (!r.publish || typeof r.publish.s3 !== 'boolean' || typeof r.publish.slack !== 'boolean') throw bad('render.publish is { s3, slack }, each true or false')
  if (r.publish.slack && !r.publish.s3) throw bad('Slack announces an upload: turn S3 on')
}
/** Patterns a push leaves out (rsync semantics, relative to each step's local root): a leading `/` anchors to the root, a trailing `/` means folders only, otherwise it matches at any depth. They only ever REMOVE things from a push; nothing on the volume is deleted. */
export const EXCLUDE_MAX = 100, EXCLUDE_LEN = 200
export function validateExcludes(list: unknown, field = 'sync_exclude'): string[] {
  if (list === undefined || list === null) return []
  if (!Array.isArray(list)) throw bad(`${field} is a list of folder or file patterns`)
  if (list.length > EXCLUDE_MAX) throw bad(`${field}: at most ${EXCLUDE_MAX} patterns`)
  const out: string[] = []
  for (const raw of list) {
    if (typeof raw !== 'string') throw bad(`${field}: each pattern is text`)
    const p = raw.trim()
    if (!p) throw bad(`${field}: a pattern is not empty`)
    if (p.length > EXCLUDE_LEN) throw bad(`${field}: a pattern is at most ${EXCLUDE_LEN} characters`)
    // eslint-disable-next-line no-control-regex
    if (/[\u0000\n\r]/.test(p)) throw bad(`${field}: a pattern has no NUL or line break`)
    if (p.split('/').includes('..')) throw bad(`${field}: a pattern has no .. segment (${JSON.stringify(p.slice(0, 60))})`)
    if (p.startsWith('~')) throw bad(`${field}: a pattern does not start with ~ (${JSON.stringify(p.slice(0, 60))})`)
    if (!out.includes(p)) out.push(p)
  }
  return out
}
/** Per-folder exclusion defaults, keyed by the push step (the mapped folder row): patterns relative to THAT step's root. A pod's own map replaces the Default's per key; keys it lacks fall back to the Default's; an empty list in the pod clears that key for the pod. */
export const FOLDER_EXCLUDE_KEYS = ['project', 'plates', 'comfy-shared', 'workflows'] as const
export const FOLDER_EXCLUDE_TOTAL = 300
export function normalizeFolderExcludes(v: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out
  for (const k of FOLDER_EXCLUDE_KEYS) { const l = (v as Record<string, unknown>)[k]; if (Array.isArray(l)) out[k] = [...new Set(l.map((x) => (typeof x === 'string' ? x.trim() : x)))].filter((x) => x !== '') as string[] }
  return out
}
export function validateFolderExcludes(m: Record<string, string[]> | undefined): void {
  let total = 0
  for (const [k, l] of Object.entries(m ?? {})) { total += validateExcludes(l, `folder_excludes.${k}`).length }
  if (total > FOLDER_EXCLUDE_TOTAL) throw bad(`folder_excludes: at most ${FOLDER_EXCLUDE_TOTAL} patterns in all`)
}
export interface MountsConfig {
  folders: Record<string, string>
  /** The pod path of a built-in folder when it is not the usual one (docs/ADR-095): only the folders in POD_PATH_EDITABLE; absent or empty = the usual place */
  containers?: Record<string, string>
  custom: CustomFolder[]
  /** The volume that holds the shared models (ADR-042): marked Shared in the Volumes list and never deleted from there; '' = none chosen (the models go to the Default Configuration's volume) */
  shared_volume_id: string
  /** The order the Volumes list is shown in (every row: volume ids, storage ids, 'local', 'bh'; drag to reorder); [] = the usual order. Travels in the export with the volume section. */
  volume_order: string[]
  /** The model files wanted on a Shared volume, as Hugging Face coordinates (ADR-042 section 12); travels in the export, tied to no volume */
  wanted_models: wanted.WantedModel[]
  network_volume_id: string
  /** docs/ADR-097, "Pods mount the models volume": a second network volume, mounted on every pod made under this configuration at /models-volume, from which ComfyUI reads the shared models first (the working volume's comfy-shared/models is the fallback). '' = off. Must be in the SAME datacenter as `network_volume_id` (checked when a pod is made and when the setting is saved from the window or MCP); normally a Models Only volume. */
  models_volume_id: string
  mount_path: string
  data_center_id: string
  links: Link[]
  env: Record<string, string>
  apply_by_default: boolean
  /** Pull pods (the Pod download of a round, ADR-022/024) may take any NVIDIA card RunPod has free in the volume's datacenter, not only the table's ten; a pull needs no GPU. Default on. */
  pull_any_card: boolean
  /** The card a new pod gets when the caller names none: a key of the card table (gpus.ts) or `auto` (the cheapest in stock). System-wide, not per pod. Default the RTX PRO 6000. */
  default_gpu: string
  /** The cards `auto` (Cheapest in Stock) tries, as keys of the card table, in the order they are tried when none has a stock answer. Empty: the built-in stock list (gpus.autoCards: the table without the explicit-only big cards). */
  auto_cards: string[]
  /** The default card as a ranked list (docs/ADR-063): two or more keys of the card table, tried in this order at the configured datacenter when a pod is made with no card named (`default_gpu` is the first of them). Empty: `default_gpu` alone. */
  default_cards: string[]
  /** Round import (ADR-038): how many pool pods one import may run at once, the dollar cap on one import's estimate, and whether those two limits apply at all (the governance cap does not depend on this). */
  import_max_pods: number
  import_cost_cap_usd: number
  import_cap_enabled: boolean
  required: Record<string, boolean>
  image: string
  registry_auth_id: string   // RunPod's saved credential for a private registry (saveRegistryAuth); '' for a public image
  idle_stop_minutes: number
  /** The VAE and diffusion model a pod's workflows use unless the pod has its own choice (ADR-042); '' = the graph's own */
  models: { vae: string; diffusion_model: string }
  pull_shared: string[]      // which ComfyUI-Shared subfolders (and `plates`) a pull brings back down (default: output)
  /** docs/ADR-095: where outputs come down on this PC; '' or absent: ComfyUI-Shared/output */
  output_folder?: string
  /** Per mapped folder (project, plates, custom names): an explicit on or off for Sync and Auto Sync, set on the Local PC card. A folder not listed keeps its usual default (the project and ComfyUI-Shared on; plates only with a named yes; custom folders only when asked). */
  sync_folders: Record<string, boolean>
  sync_shared: string[]      // which ComfyUI-Shared subfolders (and `plates`, with a named yes per run) a push carries: input, models, node-packs, workflows (a pod's own configuration can differ from the default)
  sync_parallel: number      // rsync streams at a time on a push (1..16); the uplink is the limit, streams keep it full across small files
  /** Fallback for RunPod's S3 API answering SignatureDoesNotMatch on CreateMultipartUpload: every file goes up as ONE request (the AWS CLI's multipart threshold raised to 5 GB); a file over 5 GB then fails. Default off. */
  s3_single_part: boolean
  /** Files a Sync To Storage (volume_sync, ADR-066) uploads at once from the pod, 1..32. Each file costs a fixed second or two of overhead (an ssh exec on the pod and a signed link), so many small files need many in flight; absent in an older config = 12. */
  volume_sync_workers: number
  /** Auto sync for each pod created under this configuration (default off; Pull on, Push off); enabled needs approved_by */
  auto_sync?: AutoSyncConfig
  /** Auto-publish (ADR-050), app-wide: the Default Configuration only */
  auto_publish?: AutoPublishConfig
  /** The Outputs window's preferences (hide empty folders), app-wide */
  outputs?: OutputsConfig
  /** Where the V11 edit list is read from (Default Configuration only) */
  edl?: EdlConfig
  /** Prepare For Delivery defaults (the corrected DPX copies); Default Configuration only, exported and imported, no approval in it */
  delivery_prepare?: DeliveryPrepareConfig
  /** Patterns a push leaves out (see validateExcludes); a pod's own configuration may carry its own (it replaces the default's) */
  sync_exclude?: string[]
  /** A push with exclusions also REMOVES what the patterns match on the volume (a targeted, guarded removal, never rsync --delete-excluded); default off; the run still needs a named yes */
  sync_exclude_delete?: boolean
  /** Per-folder exclusion defaults (see normalizeFolderExcludes), added to `sync_exclude` for that step only */
  folder_excludes?: Record<string, string[]>
  /** Render settings for DPX sequences (ADR-048); a pod's own configuration may carry its own */
  render?: RenderSettings
  dry_run: boolean
  mcp_http: McpHttp          // the MCP servers the app itself serves over HTTP on 127.0.0.1 (Connect › MCP); off by default
}
export interface McpHttpEntry { enabled: boolean; port: number }
export type McpHttp = Record<'pod-manager' | 'comfy-bridge', McpHttpEntry>
export const MCP_HTTP_PORTS = { 'pod-manager': 8765, 'comfy-bridge': 8766 } as const
export const mcpHttpDefaults = (): McpHttp => ({ 'pod-manager': { enabled: false, port: MCP_HTTP_PORTS['pod-manager'] }, 'comfy-bridge': { enabled: false, port: MCP_HTTP_PORTS['comfy-bridge'] } })
export interface Declared { path: string; source: string; count: number }
export interface FolderRow {
  key: string; what: string; mode: string; required: boolean; custom?: boolean
  /** The folder on this PC that is used: the one mapped for the row. '' = none. (The plates inside ComfyUI-Shared are not this row's: see platesSources.) */
  local: string
  /** The folder exactly as mapped for this row in the Default Configuration (a pod's own configuration); '' = not mapped. The same as `local`. */
  mapped: string
  /** Where `local` comes from: `mapped` (set for this row), '' (none) */
  local_from: 'mapped' | ''
  exists: boolean; mirror: boolean
  container: string; env_key: string; env_keys: string[]; declared: Declared | null
  /** docs/ADR-095: whether the pod path can be changed, and (built-in folders) the usual one */
  container_editable: boolean; default_container?: string
}

// ----- mode and what is required -----

/** No-spend mode: pods are simulated, nothing reaches RunPod. The configuration's switch, or RUNPOD_DRY_RUN=1. */
export const dryRun = (cfg?: MountsConfig): boolean => process.env.RUNPOD_DRY_RUN === '1' || !!cfg?.dry_run

/** COMFY_MODE: `dev` (default; a local run) or `prod` (every required folder must be mapped). */
export const mode = (): 'dev' | 'prod' => ((process.env.COMFY_MODE || 'dev').trim().toLowerCase() === 'prod' ? 'prod' : 'dev')

/** Who decides which folders are required: prod (all), env (COMFY_REQUIRE is set), or config (the panel's toggles). */
export function requireSource(): 'prod' | 'env' | 'config' {
  if (mode() === 'prod') return 'prod'
  return (process.env.COMFY_REQUIRE || '').trim() ? 'env' : 'config'
}

/** Which of the three folders must be mapped. Prod: all. Dev: COMFY_REQUIRE when set (`project,plates,comfy-shared`,
 *  `all`, `none`), else the toggles saved in the configuration, off by default: no plates on a dev machine yet. */
export function requiredKeys(cfg?: MountsConfig): Set<string> {
  const keys = new Set(folderShapes().map((m) => m.name))
  const src = requireSource()
  if (src === 'prod') return keys
  if (src === 'env') {
    const raw = (process.env.COMFY_REQUIRE || '').trim().toLowerCase()
    if (raw === 'all') return keys
    if (raw === 'none') return new Set()
    return new Set(raw.split(',').map((k) => k.trim()).filter((k) => keys.has(k)))
  }
  return new Set([...keys].filter((k) => cfg?.required?.[k] === true))
}

// ----- the configuration file -----

export function defaults(): MountsConfig {
  const names = folderShapes().map((m) => m.name)
  return {
    folders: Object.fromEntries(names.map((n) => [n, ''])),
    custom: [],
    shared_volume_id: '',
    volume_order: [],
    wanted_models: [],
    network_volume_id: '',
    models_volume_id: '',
    mount_path: '/workspace',
    data_center_id: '',
    links: [],
    env: {},
    apply_by_default: true,
    pull_any_card: true,
    default_gpu: 'rtxpro6000',
    auto_cards: [],
    default_cards: [],
    import_max_pods: 2,
    import_cost_cap_usd: 50,
    import_cap_enabled: true,
    required: Object.fromEntries(names.map((n) => [n, false])),
    image: DEFAULT_IMAGE(),
    registry_auth_id: '',
    idle_stop_minutes: 30,
    models: { vae: '', diffusion_model: '' },
    s3_single_part: false,
    volume_sync_workers: VOLUME_SYNC_WORKERS_DEFAULT,   // uploads at once for Sync To Storage: small files are bound by per-file overhead, not bandwidth (ADR-066); was a fixed 3
    sync_parallel: 8,   // streams at a time: the uplink is the limit and more streams keep it full across many small files (was 4)
    sync_shared: [...SYNC_SHARED_DEFAULT],
    sync_folders: {},
    pull_shared: [...PULL_SHARED_DEFAULT],
    auto_sync: { ...AUTO_SYNC_DEFAULT },
    auto_publish: { ...AUTO_PUBLISH_DEFAULT },
    outputs: { ...OUTPUTS_DEFAULT },
    edl: { ...EDL_DEFAULT },
    delivery_prepare: { ...DELIVERY_PREPARE_DEFAULT },
    render: { ...RENDER_DEFAULT, codecs: [...RENDER_DEFAULT.codecs] },
    sync_exclude: [],
    sync_exclude_delete: false,
    folder_excludes: {},
    dry_run: false,
    mcp_http: mcpHttpDefaults(),
  }
}

const normalizeLink = (l: Partial<Link>): Link => ({ path: l.path ?? '', target: l.target ?? '', required: l.required ?? true, mode: l.mode || 'rw', what: l.what ?? '', folder: l.folder ?? '' })
const normalizeCustom = (c: Partial<CustomFolder>): CustomFolder => ({ name: c.name ?? '', local: c.local ?? '', container: c.container ?? '', link: c.link ?? '', mode: c.mode || 'rw' })

/** mcp_http from any JSON: both endpoints present; a port that is not a whole number falls back to the default (validate() refuses it on a save). */
function normalizeMcpHttp(raw: unknown): McpHttp {
  const d = mcpHttpDefaults()
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, Partial<McpHttpEntry> | undefined>
  for (const id of Object.keys(d) as (keyof McpHttp)[]) {
    const e = r[id]
    if (e && typeof e === 'object') d[id] = { enabled: e.enabled === true, port: e.port === undefined ? d[id].port : (e.port as number) }
  }
  return d
}

/** A row of the Network Volumes list: a volume id, a storage id ('wasabi', 'mine-2') or one of the fixed keys 'local' and 'bh'. */
export const ORDER_ID = /^[A-Za-z0-9_-]{2,64}$/
export const MAX_VOLUME_ORDER = 300
/** volume_order from any JSON: only ids that look like row ids, each once, at most 300. Anything else is dropped (validate refuses a list that was not one). */
export function normalizeVolumeOrder(v: unknown): string[] {
  return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && ORDER_ID.test(x)))].slice(0, MAX_VOLUME_ORDER) : []
}
/** A config from any JSON, with every field present (the Python model's defaults). */
/** Only the pod paths that say something: a trailing slash dropped, empty ones left out. */
const normalizeContainers = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}).map(([k, x]) => [k, String(x ?? '').trim().replace(/(.)\/+$/, '$1')] as const).filter(([, x]) => x))

export function normalize(data: Partial<MountsConfig>): MountsConfig {
  const d = defaults()
  return {
    ...d,
    ...data,
    folders: { ...d.folders, ...(data.folders || {}) },
    ...(data.containers !== undefined ? { containers: normalizeContainers(data.containers) } : {}),
    ...(data.output_folder !== undefined ? { output_folder: String(data.output_folder ?? '').trim().replace(/(.)\/+$/, '$1') } : {}),
    custom: (data.custom || []).map(normalizeCustom),
    links: (data.links || []).map(normalizeLink),
    env: { ...(data.env || {}) },
    required: { ...d.required, ...(data.required || {}) },
    image: data.image ?? d.image,
    registry_auth_id: (data.registry_auth_id ?? '').trim(),
    models_volume_id: typeof data.models_volume_id === 'string' ? data.models_volume_id.trim() : '',   // an older saved configuration has none: off
    idle_stop_minutes: data.idle_stop_minutes ?? d.idle_stop_minutes,
    wanted_models: wanted.normalizeList(data.wanted_models),
    volume_order: normalizeVolumeOrder(data.volume_order),
    models: { vae: String(data.models?.vae ?? '').trim(), diffusion_model: String(data.models?.diffusion_model ?? '').trim() },
    sync_parallel: data.sync_parallel ?? d.sync_parallel,
    s3_single_part: data.s3_single_part === true,
    volume_sync_workers: data.volume_sync_workers ?? d.volume_sync_workers,
    pull_shared: Array.isArray(data.pull_shared) ? SYNC_CHOICES.filter((x) => data.pull_shared!.includes(x)) : d.pull_shared,
    sync_shared: Array.isArray(data.sync_shared) ? SYNC_CHOICES.filter((x) => data.sync_shared!.includes(x)) : d.sync_shared,
    sync_folders: data.sync_folders && typeof data.sync_folders === 'object' && !Array.isArray(data.sync_folders) ? Object.fromEntries(Object.entries(data.sync_folders as Record<string, unknown>).filter(([k, v]) => k.trim() && typeof v === 'boolean').map(([k, v]) => [k.trim(), v as boolean])) : {},
    pull_any_card: data.pull_any_card !== false,   // absent means on
    default_gpu: typeof data.default_gpu === 'string' && data.default_gpu.trim() ? data.default_gpu.trim() : d.default_gpu,   // absent or empty: the default; an unknown card is refused by validate
    auto_cards: Array.isArray(data.auto_cards) ? [...new Set(data.auto_cards.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean))] : [],   // unknown keys are refused by validate
    default_cards: Array.isArray(data.default_cards) ? [...new Set(data.default_cards.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean))] : [],
    import_max_pods: Number.isInteger(data.import_max_pods) && (data.import_max_pods as number) >= 1 && (data.import_max_pods as number) <= 20 ? data.import_max_pods as number : 2,
    import_cost_cap_usd: typeof data.import_cost_cap_usd === 'number' && data.import_cost_cap_usd > 0 ? data.import_cost_cap_usd : 50,
    import_cap_enabled: data.import_cap_enabled !== false,   // absent means the cap is on
    auto_sync: normalizeAutoSync(data.auto_sync),
    auto_publish: normalizeAutoPublish(data.auto_publish),
    outputs: normalizeOutputs(data.outputs),
    edl: normalizeEdl(data.edl),
    delivery_prepare: normalizeDeliveryPrepare(data.delivery_prepare),
    render: normalizeRender(data.render),
    sync_exclude: Array.isArray(data.sync_exclude) ? [...new Set(data.sync_exclude.map((x) => (typeof x === 'string' ? x.trim() : x)))].filter((x) => x !== '') as string[] : [],
    sync_exclude_delete: data.sync_exclude_delete === true,
    folder_excludes: normalizeFolderExcludes(data.folder_excludes),
    dry_run: data.dry_run === true,
    mcp_http: normalizeMcpHttp(data.mcp_http),
  }
}

/** The cards `auto` may choose from: the Default Configuration's list (auto_cards) when it has one, else the built-in stock list. */
export function autoCards(cfg: MountsConfig = load()): { id: string; name: string; vram: number }[] {
  return cfg.auto_cards?.length ? cfg.auto_cards.filter((k) => k in gpus.GPUS).map((k) => gpus.GPUS[k]) : gpus.autoCards()
}

export function load(): MountsConfig {
  const file = mountsFile()
  if (!existsSync(file)) return defaults()
  let data: Partial<MountsConfig> & { links?: Partial<Link>[] }
  try {
    data = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    throw new CoreError(500, `${file} is not a valid mounts config: ${(e as Error).message}`)
  }
  if (!('folders' in data)) {   // a file from before the folder mapping: its links were the derived ones, now derived again
    const containers = new Set([...folderShapes().map((m) => m.container as string), '/workspace/CANALV2'])
    data.links = (data.links || []).filter((l) => !containers.has(l.target ?? ''))
  }
  return normalize(data)
}

export function save(cfg: MountsConfig): void {
  const file = mountsFile()
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n')
  outputseen.remember(cfg.output_folder)
}

export function reset(): MountsConfig {
  const file = mountsFile()
  if (existsSync(file)) unlinkSync(file)
  return defaults()
}

export const stored = () => existsSync(mountsFile())

// ----- what the project tree declares about its own paths -----

const isDir = (p: string) => { try { return statSync(p).isDirectory() } catch { return false } }
const readText = (p: string) => { try { return readFileSync(p, 'utf8') } catch { return '' } }

function mostCommon(values: string[]): string | null {
  const counts = new Map<string, number>()
  for (const v of values) if (v) counts.set(v, (counts.get(v) || 0) + 1)
  let best: string | null = null, n = 0
  for (const [v, c] of counts) if (c > n) { best = v; n = c }
  return best
}

const entries = (dir: string) => { try { return readdirSync(dir, { withFileTypes: true }) } catch { return [] } }   // unreadable: skipped, never fatal

/** A directory entry that is a folder, following a symlink to a folder (stat); a broken link or an unreadable one is not a folder. */
export const isDirFollow = (parent: string, e: { name: string; isDirectory(): boolean; isSymbolicLink(): boolean }): boolean => {
  if (e.isDirectory()) return true
  if (!e.isSymbolicLink()) return false
  try { return statSync(join(parent, e.name)).isDirectory() } catch { return false }
}
const WALK_DEPTH = 12
/** The tree readers below run when a folder is chosen (folderRows -> declared) in the main process: on a slow or sleeping volume they stop after a time budget (set by `declared`) and report what they found so far, instead of freezing the window. */
let budgetUntil = Infinity
const overBudget = () => Date.now() > budgetUntil
/** Every file under a folder, following links to folders safely: depth-bounded and loop-safe (a folder is entered once, by its realpath). */
function walk(dir: string, out: string[] = [], seen = new Set<string>(), depth = 0): string[] {
  let real = dir; try { real = realpathSync(dir) } catch { return out }
  if (seen.has(real) || depth > WALK_DEPTH || overBudget()) return out
  seen.add(real)
  for (const e of entries(dir)) {
    const p = join(dir, e.name)
    if (isDirFollow(dir, e)) walk(p, out, seen, depth + 1); else if (!e.isSymbolicLink() || isFileLink(p)) out.push(p)
  }
  return out
}
const isFileLink = (p: string) => { try { return statSync(p).isFile() } catch { return false } }

/** True when a mapped folder points into Binc's mirror, where a run must not write. */
/** Where a path really is: links followed (a dangling one too), also when its last parts do not exist yet. */
function realOf(p: string, depth = 0): string {
  const at = resolve(p)
  try { return realpathSync.native(at) } catch { /* not there: look further */ }
  if (depth > 40) return at
  try { return realOf(resolve(dirname(at), readlinkSync(at)), depth + 1) } catch { /* not a link */ }
  const up = dirname(at)
  return up === at ? at : join(realOf(up, depth + 1), basename(at))
}
/** Whether `inner` is `outer` or inside it, as typed or once links are followed. */
export function within(inner: string, outer: string): boolean {
  const under = (i: string, o: string) => i === o || i.startsWith(o.endsWith('/') ? o : `${o}/`)
  return under(resolve(inner), resolve(outer)) || under(realOf(inner), realOf(outer))
}
export function inMirror(local: string): boolean {
  if (!local) return false
  try { return within(local, mirrorDir()) } catch { return false }
}

// ----- the Output Folder on this PC (docs/ADR-095) -----
/** The subfolders of ComfyUI-Shared that are inputs of a push or the app's own: outputs never go into one. */
const NOT_FOR_OUTPUTS = ['input', 'models', 'node-packs', 'custom_nodes', 'workflows', 'temp']
/** Why a folder cannot be the Output Folder of `cfg`; '' when it can. Whether it is there is not checked here (a drive may be unplugged when it is saved). */
export function outputFolderProblem(dir: string, cfg: MountsConfig): string {
  if (!isAbsolute(dir) || dir.split('/').includes('..') || /[\u0000-\u001f]/.test(dir)) return 'the Output Folder is a full folder path on this PC (no "..")'
  if (resolve(dir) === '/' || resolve(dir) === resolve(homedir())) return 'the Output Folder cannot be the whole disk or the home folder: pick a folder in it'
  try { if (statSync(dir) && !isDir(dir)) return `the Output Folder ${dir} is a file, not a folder` } catch { /* not there */ }
  if (inMirror(dir) || within(mirrorDir(), dir)) return "the Output Folder cannot be, hold or be inside Binc's read-only mirror (projects/desktop/)"
  const src = platesSources(cfg), project = cfg.folders.project || '', shared = cfg.folders['comfy-shared'] || ''
  if ((src.custom && (within(dir, src.custom) || within(src.custom, dir))) || (src.shared && within(dir, src.shared))) return 'the Output Folder and the plates folder cannot be inside one another'   // ComfyUI-Shared/plates: inside it only; holding it is holding ComfyUI-Shared, said below
  if (project && within(project, dir)) return 'the Output Folder cannot be the project folder or hold it'
  if (shared && within(shared, dir)) return 'the Output Folder cannot be ComfyUI-Shared or hold it'
  const taken = shared ? NOT_FOR_OUTPUTS.find((d) => within(dir, join(shared, d))) : undefined
  return taken ? `the Output Folder cannot be inside ComfyUI-Shared/${taken}` : ''
}
export interface OutputDest { /** where outputs come down; null when nothing says */ dir: string | null; /** an Output Folder is set */ custom: boolean; /** why nothing may be written there; '' when it may */ problem: string }
/** Where outputs come down on this PC for `cfg` (a pod's or a run's, else the Default Configuration): its Output Folder, else the Default's, else ComfyUI-Shared/output. A set folder that is not there is a problem, never a silent fall back (an unplugged drive must not fill this disk). */
export function outputDest(cfg: MountsConfig = load()): OutputDest {
  return destOf(cfg, (cfg.output_folder || load().output_folder || '').trim())
}
/** The destination when `set` is the Output Folder ('' is none: ComfyUI-Shared/output). */
function destOf(cfg: MountsConfig, set: string): OutputDest {
  if (set) return { dir: set, custom: true, problem: outputFolderProblem(set, cfg) || (isDir(set) ? '' : `the Output Folder ${set} is not there (is its drive connected?)`) }
  const shared = (cfg.folders['comfy-shared'] || '').trim()
  if (!shared) return { dir: null, custom: false, problem: 'ComfyUI-Shared is not mapped on this PC' }
  const dir = join(shared, 'output')
  return { dir, custom: false, problem: inMirror(dir) ? "it is inside Binc's read-only mirror (projects/desktop/)" : '' }
}
/** Why nothing may be made at `dir` because it is in an Output Folder that is not there: making it again would fill this disk instead of the drive. '' when it may. */
export function outputGone(dir: string): string {
  const gone = [load().output_folder || '', ...outputseen.list()].find((f) => f && !isDir(f) && within(dir, f))
  return gone ? `the Output Folder ${gone} is not there (is its drive connected?)` : ''
}
export interface OutputInfo extends OutputDest { free_bytes: number | null; default_dir: string | null }
/** For the screens: the folder outputs would come down to (`typed` before it is saved; '' is ComfyUI-Shared/output), whether it can be used, and the free space of its drive. */
export async function outputInfo(typed?: string): Promise<OutputInfo> {
  const cfg = load(), d = destOf(cfg, String(typed ?? cfg.output_folder ?? '').trim().replace(/(.)\/+$/, '$1'))
  const shared = (cfg.folders['comfy-shared'] || '').trim()
  let free_bytes: number | null = null
  if (d.dir) {
    // the default folder is made on the first download: until then its parent says what is free; a set folder that is not there says nothing
    const ask = isDir(d.dir) ? d.dir : !d.custom && shared && isDir(shared) ? shared : ''
    if (ask) try { const s = await Promise.race([statfs(ask), new Promise<never>((_r, rej) => setTimeout(() => rej(new Error('slow')), 2000).unref())]); free_bytes = s.bavail * s.bsize } catch { /* a drive that does not answer: no figure */ }
  }
  return { ...d, free_bytes, default_dir: shared ? join(shared, 'output') : null }
}

/** The path the tree calls itself: the job files' `root:` line, else the structure master's `Root:`. */
export function declaredRoot(tree: string): Declared | null {
  const queue = join(tree, '04_TRACKER', 'queue')
  const roots: string[] = []
  if (isDir(queue)) {
    for (const f of walk(queue).filter((p) => p.endsWith('.md')).sort()) {
      for (const line of readText(f).split('\n')) {
        const m = /^root:\s*(\S+)/.exec(line)
        if (m) { roots.push(m[1].replace(/\/+$/, '')); break }
      }
    }
  }
  if (roots.length) return { path: mostCommon(roots) as string, source: "the tree's job files", count: roots.length }
  const policy = join(tree, '00_POLICY')
  if (isDir(policy)) {
    const masters = entries(policy).map((e) => e.name).filter((n) => /^structure_v.*\.md$/.test(n)).sort().reverse()
    for (const n of masters) {
      const m = /Root:\s*`([^`]+)`/.exec(readText(join(policy, n)))
      if (m) return { path: m[1].replace(/\/+$/, ''), source: "the tree's structure page", count: 1 }
    }
  }
  return null
}

/** A minimal CSV reader for SOURCES.csv: header row, comma separated, quotes honoured. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []
  let row: string[] = [], cell = '', q = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') q = false
      else cell += ch
    } else if (ch === '"') q = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = '' }
    else cell += ch
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row) }
  const [header, ...body] = rows.filter((r) => r.length > 1 || (r[0] ?? '') !== '')
  if (!header) return []
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])))
}

/** The folder the shots' SOURCES.csv link their plates from: two levels above each eye folder. */
export function declaredPlates(tree: string): Declared | null {
  const found: string[] = []
  if (!isDir(tree)) return null
  for (const type of entries(tree).filter((e) => isDirFollow(tree, e))) {
    if (overBudget()) break
    const typeDir = join(tree, type.name)
    for (const shot of entries(typeDir).filter((e) => isDirFollow(typeDir, e))) {
      if (overBudget()) break
      const f = join(typeDir, shot.name, '02_SOURCE', 'SOURCES.csv')
      if (!existsSync(f)) continue
      for (const row of parseCsv(readText(f))) {
        const loc = (row.location || '').replace(/\/+$/, '')
        if (row.role === 'plate' && loc.startsWith('/')) found.push(dirname(dirname(loc)))
      }
    }
  }
  if (!found.length) return null
  return { path: mostCommon(found) as string, source: "the shots' source lists", count: found.length }
}

/** ComfyUI-Shared is `~/ComfyUI-Shared` on the tree's machine (structure master, systems page). */
export function declaredShared(root: string | null): Declared | null {
  const parts = (root || '').split('/')
  if (parts.length > 3 && parts[1] === 'home') return { path: `/home/${parts[2]}/ComfyUI-Shared`, source: "the tree's structure page", count: 1 }
  return null
}

/** Per folder key, the path the project's files name for it, read from the mapped project tree. */
export function declared(cfg: MountsConfig): Record<string, Declared | null> {
  const out: Record<string, Declared | null> = Object.fromEntries(folderShapes().map((m) => [m.name, null]))
  const tree = cfg.folders.project || ''
  if (!tree || !isDir(tree)) return out
  budgetUntil = Date.now() + 400   // a time budget for the whole read
  try {
    const root = declaredRoot(tree)
    out.project = root
    out.plates = declaredPlates(tree)
    out['comfy-shared'] = declaredShared(root ? root.path : null)
  } finally { budgetUntil = Infinity }
  return out
}

// ----- what a runtime receives -----

// ----- the plates on this PC (docs/ADR-095 amendments 2026-12-12 and 2026-12-13) -----
export const PLATES_KEY = 'plates', PLATES_DIR = 'plates'
/** The `sync_folders` key of the switch for the plates INSIDE ComfyUI-Shared: `<ComfyUI-Shared>/plates` and the `plates` folders in rounds and shots (`workflows/<round>/plates`, `workflows/<round>/<shot>/plates`). The custom Plates folder's own switch is `sync_folders.plates`. */
export const SHARED_PLATES_KEY = 'comfy-shared/plates'
export interface PlatesSources {
  /** the Plates folder mapped in Default Configuration (plates on another drive or folder); '' when none is set */ custom: string
  /** `plates` inside the mapped ComfyUI-Shared; '' when ComfyUI-Shared is not mapped, or when the Plates folder IS that folder (one folder is one source). Whether it is there is the caller's question */ shared: string
}
/**
 * Where the plates are on this PC: TWO sources, never one hiding the other. The custom Plates folder (its tree goes to `/workspace/plates`) and `plates` inside ComfyUI-Shared (its tree goes to `/workspace/plates`
 * too, with the sync of ComfyUI-Shared). A third place, the `plates` folders inside rounds and shots, is looked for on the disk (platestree.ts). Pure: it looks at the configuration, never at the disk.
 */
export function platesSources(cfg: Pick<MountsConfig, 'folders'>): PlatesSources {
  const custom = String(cfg.folders?.[PLATES_KEY] ?? '').trim()
  const root = String(cfg.folders?.['comfy-shared'] ?? '').trim()
  const shared = root ? join(root, PLATES_DIR) : ''
  return { custom, shared: shared && custom && resolve(shared) === resolve(custom) ? '' : shared }
}

/** The Custom Nodes folder (ADR-076): a built-in row of the folders list (a custom folder with this name, kept in `custom` once a path is set), the pod path ComfyUI scans for node packs. */
export const NODES_FOLDER = { name: 'custom-nodes', container: '/workspace/custom_nodes', what: 'ComfyUI custom node packs (Python code): ComfyUI on a pod scans it for packs at start, beside the ones in the image' } as const

/** One row per folder for the panel: what it is, where it is on this PC, where a pod has it, what the project calls it. */
/** docs/ADR-095: the built-in folders whose pod path can be changed. ComfyUI-Shared is not one: the pod image's model paths and the app's reading of the volume (outputs, rounds, preflight) look for comfy-shared. Nor is custom_nodes (ADR-076). */
export const POD_PATH_EDITABLE = ['project', 'plates']
const podPathOf = (cfg: MountsConfig, name: string, usual: string): string => (POD_PATH_EDITABLE.includes(name) && cfg.containers?.[name]) || usual
/** The key on the volume a built-in folder is under, with its slash (`project/`): its pod path below the mount path. */
export function volumeKeyOf(cfg: MountsConfig, name: string): string {
  const usual = (folderShapes().find((m) => m.name === name)?.container as string | undefined) ?? `/workspace/${name}`
  const base = (cfg.mount_path || '/workspace').replace(/\/+$/, ''), at = podPathOf(cfg, name, usual)
  return `${at.startsWith(`${base}/`) ? at.slice(base.length + 1) : name}/`
}

// ----- one run's, or one pod's, folders (docs/ADR-095) -----
/** What a new pod or one import changes of the Folders: nothing here is ever saved into the Default Configuration. Keys are folder keys (project, plates, comfy-shared, or a folder of your own). */
export interface FolderOverride { local?: Record<string, string>; container?: Record<string, string>; sync?: Record<string, boolean>; sync_shared?: string[]; pull_shared?: string[]; /** this run's or pod's Output Folder on this PC; empty or absent: the saved one */ output?: string }
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
/** The override checked for shape; undefined when it changes nothing. */
export function normalizeFolderOverride(raw: unknown): FolderOverride | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isMap(raw)) throw bad('folders is { local, container, sync, sync_shared, pull_shared, output }')
  const unknown = Object.keys(raw).filter((k) => !['local', 'container', 'sync', 'sync_shared', 'pull_shared', 'output'].includes(k))
  if (unknown.length) throw bad(`folders: unknown field ${unknown.join(', ')} (local, container, sync, sync_shared, pull_shared, output)`)
  const out: FolderOverride = {}
  for (const k of ['local', 'container'] as const) {
    const v = raw[k]
    if (v === undefined) continue
    if (!isMap(v) || Object.values(v).some((x) => typeof x !== 'string')) throw bad(`folders.${k} is folder name -> path`)
    if (Object.keys(v).length) out[k] = Object.fromEntries(Object.entries(v as Record<string, string>).map(([n, x]) => [n, x.trim()]))
  }
  if (raw.sync !== undefined) {
    if (!isMap(raw.sync) || Object.values(raw.sync).some((x) => typeof x !== 'boolean')) throw bad('folders.sync is folder name -> true or false')
    if (Object.keys(raw.sync).length) out.sync = { ...(raw.sync as Record<string, boolean>) }
  }
  for (const k of ['sync_shared', 'pull_shared'] as const) {
    const v = raw[k]
    if (v === undefined) continue
    if (!Array.isArray(v) || v.some((x) => !(SYNC_CHOICES as readonly string[]).includes(x as string))) throw bad(`folders.${k} is a list of ${SYNC_CHOICES.join(', ')}`)
    out[k] = SYNC_CHOICES.filter((x) => (v as string[]).includes(x))
  }
  if (raw.output !== undefined) {
    if (typeof raw.output !== 'string') throw bad('folders.output is a folder path on this PC')
    if (raw.output.trim()) out.output = raw.output.trim().replace(/(.)\/+$/, '$1')
  }
  return Object.keys(out).length ? out : undefined
}
/** A copy of `cfg` with the override applied and checked. `cfg` itself is not changed and nothing is saved. */
export function withFolders(cfg: MountsConfig, raw?: FolderOverride): MountsConfig {
  const o = normalizeFolderOverride(raw)
  if (!o) return cfg
  const next = structuredClone(cfg)
  const keys = new Set([...folderRows(cfg).map((r) => r.key)])
  const named = [...Object.keys(o.local ?? {}), ...Object.keys(o.container ?? {}), ...Object.keys(o.sync ?? {})].filter((k) => !keys.has(k))
  if (named.length) throw bad(`folders: no folder named ${[...new Set(named)].join(', ')} (${[...keys].join(', ')})`)
  const own = (name: string): CustomFolder => {
    let c = next.custom.find((x) => x.name === name)
    if (!c) next.custom.push((c = { name, local: '', container: name === NODES_FOLDER.name ? NODES_FOLDER.container : '', link: '', mode: 'rw' }))
    return c
  }
  const builtin = new Set(folderShapes().map((m) => m.name))
  for (const [k, v] of Object.entries(o.local ?? {})) { if (builtin.has(k)) next.folders[k] = v; else own(k).local = v }
  const base = (next.mount_path || '/workspace').replace(/\/+$/, '')
  for (const [k, v] of Object.entries(o.container ?? {})) {
    const row = folderRows(cfg).find((r) => r.key === k)!, path = v.replace(/\/+$/, '')
    if (!path || path === row.container) continue
    if (!row.container_editable) throw bad(`${k}: its pod path cannot be changed`)
    if (!path.startsWith(`${base}/`)) throw bad(`${k}: the pod path is under the mount path (${base}/...), not ${JSON.stringify(v)}`)
    if (badPodPath(path, base)) throw bad(`${k}: the pod path is a folder under the mount path ${base}/ (${POD_PATH_CHARS}), not ${JSON.stringify(v)}`)
    if (builtin.has(k)) (next.containers ??= {})[k] = path; else own(k).container = path
  }
  // a path set back to the usual one removes the saved other one
  for (const [k, v] of Object.entries(o.container ?? {})) if (builtin.has(k) && next.containers && (!v || v.replace(/\/+$/, '') === folderRows(cfg).find((r) => r.key === k)!.default_container)) delete next.containers[k]
  if (o.sync) next.sync_folders = { ...(next.sync_folders ?? {}), ...o.sync }
  if (o.sync_shared) next.sync_shared = o.sync_shared
  if (o.pull_shared) next.pull_shared = o.pull_shared
  if (o.output) next.output_folder = o.output
  return validate(normalize(next))
}

export function folderRows(cfg: MountsConfig): FolderRow[] {
  const dec = declared(cfg)
  const req = requiredKeys(cfg)
  // each path is looked at once per call (a path that may not be there: a drive that is unplugged, a slow share)
  const dirs = new Map<string, boolean>(), mirrors = new Map<string, boolean>()
  const dirOf = (p: string) => { let v = dirs.get(p); if (v === undefined) dirs.set(p, v = !!p && isDir(p)); return v }
  const mirrorOf = (p: string) => { let v = mirrors.get(p); if (v === undefined) mirrors.set(p, v = inMirror(p)); return v }
  const rows: FolderRow[] = folderShapes().map((m) => {
    const mapped = cfg.folders[m.name] || ''
    const local = mapped   // the plates row is the custom Plates folder and nothing else: the plates inside ComfyUI-Shared are the ComfyUI-Shared group's (platesSources)
    const envKeys = Object.keys(m.env || {})
    return {
      key: m.name, what: m.what || '', mode: m.mode || 'rw', required: req.has(m.name),
      local, mapped, local_from: (mapped ? 'mapped' : '') as FolderRow['local_from'], exists: dirOf(local), mirror: mirrorOf(local),
      container: podPathOf(cfg, m.name, m.container as string), env_key: envKeys[0] || '', env_keys: envKeys, declared: dec[m.name] ?? null,
      container_editable: POD_PATH_EDITABLE.includes(m.name), default_container: m.container as string,
    }
  })
  const base = (cfg.mount_path || '/workspace').replace(/\/+$/, '')
  for (const c of cfg.custom) {
    rows.push({
      key: c.name, what: '', mode: c.mode || 'rw', required: false, custom: true,
      local: c.local, mapped: c.local, local_from: c.local ? 'mapped' : '', exists: !!c.local && isDir(c.local), mirror: inMirror(c.local),
      container: c.container || `${base}/${c.name}`, env_key: '', env_keys: [],
      declared: c.link ? { path: c.link, source: 'the path typed here', count: 1 } : null, container_editable: c.name !== NODES_FOLDER.name,
    })
  }
  const nodes = rows.find((r) => r.custom && r.key === NODES_FOLDER.name)
  if (nodes) nodes.what ||= NODES_FOLDER.what
  else rows.push({ key: NODES_FOLDER.name, what: NODES_FOLDER.what, mode: 'rw', required: false, custom: true, local: '', mapped: '', local_from: '', exists: false, mirror: false, container: NODES_FOLDER.container, env_key: '', env_keys: [], declared: null, container_editable: false })
  return rows
}

/** The links a pod makes: each declared path onto its folder's place on the volume, then the hand-added ones. */
export function allLinks(cfg: MountsConfig): Link[] {
  const links: Link[] = []
  for (const r of folderRows(cfg)) {
    if (r.declared) links.push({ path: r.declared.path, target: r.container, required: r.required, mode: r.mode, what: r.what, folder: r.key })
  }
  return [...links, ...cfg.links]
}

/** The folders whose Local PC switch is on when `sync_folders` has no entry for them: the project and ComfyUI-Shared. The Plates folder and custom folders (Custom Nodes included) are off until turned on. */
export const FOLDER_DEFAULT_ON = ['project', 'comfy-shared'] as const
/** The Local PC card's switch for a mapped folder, as the card shows it: the folder's own `sync_folders` entry, else the default. Auto sync's folder push reads this answer (Sync reads the same entries: the Plates tick and a custom folder's explicit `true`). */
export const folderSwitch = (cfg: Pick<MountsConfig, 'sync_folders'>, key: string): boolean => cfg.sync_folders?.[key] ?? (FOLDER_DEFAULT_ON as readonly string[]).includes(key)

/** Env for a runtime on this PC: each folder's variable set to the local folder (launch.sh, compose.yml). */
export function localEnv(cfg: MountsConfig): Record<string, string> {
  const out: Record<string, string> = {}
  for (const r of folderRows(cfg)) if (r.local) for (const k of r.env_keys) out[k] = r.local
  // a runtime has ONE plates mount: the custom Plates folder when one is mapped, else the plates inside ComfyUI-Shared when that folder is there (a variable naming a folder that is not there would only mislead)
  const plates = folderShapes().find((m) => m.name === PLATES_KEY)
  if (plates && !cfg.folders[PLATES_KEY]) { const at = platesSources(cfg).shared; if (at && isDir(at)) for (const k of Object.keys(plates.env || {})) out[k] = at }
  return out
}

/** Env for a pod: each folder's variable set to its place on the volume. */
export function podEnv(cfg: MountsConfig): Record<string, string> {
  const out: Record<string, string> = {}
  for (const r of folderRows(cfg)) for (const k of r.env_keys) out[k] = r.container
  return out
}

/** COMFY_LINKS: 'path=target;path=target'. Paths may contain spaces; they may not contain ';' or '='. */
export function linksEnv(links: Link[]): string {
  const badOnes = links.filter((l) => /[;=]/.test(l.path) || /[;=]/.test(l.target)).map((l) => l.path)
  if (badOnes.length) throw bad(`';' and '=' cannot appear in a link: ${JSON.stringify(badOnes)}`)
  return links.map((l) => `${l.path}=${l.target}`).join(';')
}

export interface PodOverrides { env: Record<string, string>; network_volume_id?: string; volume_mount_path?: string; data_center_id?: string; registry_auth_id?: string; models_volume_id?: string; models_volume_path?: string }

/** Where the second (models) network volume is mounted on a pod, and where the image looks for the models on it (docs/ADR-097). A top-level folder of its own: RunPod rejects mounts whose paths overlap, so it cannot sit under /workspace. */
export const MODELS_VOLUME_PATH = '/models-volume'
export const MODELS_VOLUME_MODELS = `${MODELS_VOLUME_PATH}/comfy-shared/models`
const VOLUME_ID_SHAPE = /^[A-Za-z0-9_-]{3,64}$/

/** ComfyUI's memory flags for every pod: free each node's output once it is used and unload models after a run, so system RAM
 *  does not climb until the container is OOM-killed (exit 137). A pod's own COMFY_ARGS (even empty) replaces it; add --lowvram there. */
export const DEFAULT_COMFY_ARGS = '--cache-lru 1 --disable-smart-memory'

/** What pod creation adds: RunPod volume fields and the env the image reads. */
export function podOverrides(cfg: MountsConfig): PodOverrides {
  const env: Record<string, string> = { COMFY_ARGS: DEFAULT_COMFY_ARGS, ...podEnv(cfg), ...cfg.env }
  const links = allLinks(cfg)
  if (links.length) env.COMFY_LINKS = linksEnv(links)
  // S3_PULL (the image pulls from a bucket at start, ADR-015): give the pod the Panama keys the app holds, so nothing is typed twice.
  // They sit in the pod's environment on RunPod; a read-only key (the panama-pod one) is the point.
  if (env.S3_PULL?.trim() && !env.AWS_ACCESS_KEY_ID) {
    const id = settings.lookup('PANAMA_AWS_ACCESS_KEY_ID'), secret = settings.lookup('PANAMA_AWS_SECRET_ACCESS_KEY')
    if (id && secret) { env.AWS_ACCESS_KEY_ID = id; env.AWS_SECRET_ACCESS_KEY = secret; env.AWS_REGION ||= settings.lookup('PANAMA_S3_REGION') || 'us-west-2' }
  }
  const out: PodOverrides = { env }
  if (cfg.network_volume_id) { out.network_volume_id = cfg.network_volume_id; out.volume_mount_path = cfg.mount_path || '/workspace' }
  if (cfg.data_center_id) out.data_center_id = cfg.data_center_id
  if (cfg.network_volume_id && cfg.models_volume_id) { out.models_volume_id = cfg.models_volume_id; out.models_volume_path = MODELS_VOLUME_PATH; env.MODELS_VOLUME_PATH ??= MODELS_VOLUME_PATH }
  if (cfg.registry_auth_id) out.registry_auth_id = cfg.registry_auth_id
  return out
}

/** Required folders (COMFY_REQUIRE, by mode) not mapped on this PC, by key. */
/** The required folders with nothing mapped. A required Plates folder is not missing while ComfyUI-Shared is mapped: the plates are looked for in ComfyUI-Shared/plates. */
export const missingRequired = (cfg: MountsConfig): string[] => folderRows(cfg).filter((r) => r.required && !r.local && !(r.key === PLATES_KEY && platesSources(cfg).shared)).map((r) => r.key)

/** What the panel and the pod form read: the config, the mode, the rows, the links, what each runtime receives. */
/** The plates inside ComfyUI-Shared, for the Local PC card: `plates` inside the mapped ComfyUI-Shared (path '' when it is not mapped, or is the Plates folder itself), whether it is there, and how many `plates` folders rounds and shots hold (platestree.ts). */
export function platesInShared(cfg: MountsConfig): { path: string; exists: boolean; in_rounds: number } {
  const path = platesSources(cfg).shared, root = String(cfg.folders?.['comfy-shared'] ?? '').trim()
  return { path, exists: !!path && isDir(path), in_rounds: root ? platestree.inRounds(root).length : 0 }
}

export function payload(cfg: MountsConfig) {
  const sh = shape()
  return {
    config: cfg,
    mode: mode(),
    dry_run: dryRun(cfg),
    dry_run_forced: process.env.RUNPOD_DRY_RUN === '1',   // no-spend mode is on because of the environment: the switch cannot turn it off
    require: [...requiredKeys(cfg)].sort(),
    require_source: requireSource(),
    stored: stored(),
    store: mountsFile(),
    folders: folderRows(cfg),
    plates_in_shared: platesInShared(cfg),
    links: allLinks(cfg),
    local_env: localEnv(cfg),
    preview: podOverrides(cfg),
    catalog: { principle: sh.principle || '', runtimes: sh.runtimes || {} },
  }
}

/** The checks a save runs (the Python PUT): absolute folders, one-word unique custom names, no separators in links. */
export function validate(cfg: MountsConfig): MountsConfig {
  for (const [key, local] of [...Object.entries(cfg.folders), ...cfg.custom.map((c) => [c.name, c.local] as const)]) {
    if (local && !local.startsWith('/')) throw bad(`${key}: a folder is an absolute path on this PC, not ${JSON.stringify(local)}`)
  }
  const seen = new Set(Object.keys(cfg.folders))
  for (const c of cfg.custom) {
    if (!c.name.trim() || c.name.includes('/') || seen.has(c.name)) throw bad(`custom folder: a name is one word, not already used, not ${JSON.stringify(c.name)}`)
    seen.add(c.name)
    if (c.container && !c.container.startsWith('/')) throw bad(`${c.name}: the pod path is absolute, not ${JSON.stringify(c.container)}`)
  }
  validateContainers(cfg)
  validateModelsVolume(cfg)
  if (cfg.output_folder) { const no = outputFolderProblem(cfg.output_folder, cfg); if (no) throw bad(no) }
  linksEnv(allLinks(cfg))
  if (cfg.default_gpu !== gpus.AUTO && !(cfg.default_gpu in gpus.GPUS)) throw bad(`default_gpu is auto or one of ${Object.keys(gpus.GPUS).join(', ')}, not ${JSON.stringify(cfg.default_gpu)}`)
  { const unknown = cfg.auto_cards.filter((k) => !(k in gpus.GPUS)); if (unknown.length) throw bad(`auto_cards are keys of the card table (${Object.keys(gpus.GPUS).join(', ')}), not ${unknown.map((k) => JSON.stringify(k)).join(', ')}`) }
  { const unknown = cfg.default_cards.filter((k) => !(k in gpus.GPUS)); if (unknown.length) throw bad(`default_cards are keys of the card table (${Object.keys(gpus.GPUS).join(', ')}), not ${unknown.map((k) => JSON.stringify(k)).join(', ')}`) }
  if (!Array.isArray(cfg.volume_order) || cfg.volume_order.length > MAX_VOLUME_ORDER || cfg.volume_order.some((x) => typeof x !== 'string' || !ORDER_ID.test(x)) || new Set(cfg.volume_order).size !== cfg.volume_order.length) throw bad('volume_order is a list of row ids (volume ids, storage ids, local, bh: 2 to 64 letters, digits, - or _), each once, at most 300')
  if (cfg.idle_stop_minutes < 0) throw bad('idle_stop_minutes is 0 (never) or a number of minutes')
  if (!Number.isInteger(cfg.sync_parallel) || cfg.sync_parallel < 1 || cfg.sync_parallel > 16) throw bad('sync_parallel is a whole number of parallel uploads, 1 to 16')
  if (!Number.isInteger(cfg.volume_sync_workers) || cfg.volume_sync_workers < 1 || cfg.volume_sync_workers > VOLUME_SYNC_WORKERS_MAX) throw bad(`volume_sync_workers is a whole number of files uploaded at once by Sync To Storage, 1 to ${VOLUME_SYNC_WORKERS_MAX}`)
  if (cfg.render) validateRender(cfg.render)
  if (cfg.auto_publish) validateAutoPublish(cfg.auto_publish)
  if (cfg.outputs) validateOutputs(cfg.outputs)
  if (cfg.edl) validateEdl(cfg.edl)
  if (cfg.delivery_prepare) validateDeliveryPrepare(cfg.delivery_prepare)
  validateExcludes(cfg.sync_exclude)
  validateFolderExcludes(cfg.folder_excludes)
  if (cfg.auto_sync?.enabled && !cfg.auto_sync.approved_by.trim()) throw bad('Auto sync needs the name of who says yes')
  const ports = new Set<number>()
  for (const [id, e] of Object.entries(cfg.mcp_http)) {
    if (!Number.isInteger(e.port) || e.port < 1024 || e.port > 65535) throw bad(`mcp_http.${id}.port is a whole number from 1024 to 65535, not ${JSON.stringify(e.port)}`)
    if (ports.has(e.port)) throw bad(`mcp_http: the two endpoints cannot share port ${e.port}`)
    ports.add(e.port)
  }
  return cfg
}

/** The shape of the second volume (docs/ADR-097): an id, not the working volume, with a working volume beside it, and a working mount path that does not run into /models-volume. Its datacenter and Models Only mark need RunPod and are checked when a pod is made (modelsmount.check). */
function validateModelsVolume(cfg: MountsConfig): void {
  const id = cfg.models_volume_id
  if (!id) return
  if (!VOLUME_ID_SHAPE.test(id)) throw bad(`models_volume_id is a RunPod network volume id (letters, digits, - and _), not ${JSON.stringify(id)}; empty turns it off`)
  if (!cfg.network_volume_id) throw bad('models_volume_id needs the working volume too: set network_volume_id (the Volume ID) first, in the same datacenter')
  if (id === cfg.network_volume_id) throw bad('models_volume_id is the same volume as network_volume_id: a pod mounts the working volume at its mount path and the models volume as a second, different volume')
  const base = (cfg.mount_path || '/workspace').replace(/\/+$/, '') || '/'
  if (base === MODELS_VOLUME_PATH || base.startsWith(`${MODELS_VOLUME_PATH}/`) || MODELS_VOLUME_PATH.startsWith(`${base}/`) || base === '/') throw bad(`mount_path ${base} overlaps ${MODELS_VOLUME_PATH}, where the models volume is mounted: RunPod refuses mounts that overlap`)
}

/** The changed pod paths of the built-in folders (docs/ADR-095): under the mount path, and not on top of another folder. */
/** A pod path goes into the pod's environment, its links and a command line on the pod: no spaces, no `;` or `=`, nothing a shell reads. */
const POD_PATH_CHARS = 'letters, numbers and . _ - + @ , only; no spaces'
const badPodPath = (path: string, base: string): boolean => !path.startsWith(`${base}/`) || path.length > 200 || path.split('/').some((part, i) => (i > 0 && !part) || part === '.' || part === '..') || !/^[\p{L}\p{M}\p{N}._+@,/-]+$/u.test(path)
function validateContainers(cfg: MountsConfig): void {
  const changed = Object.entries(cfg.containers ?? {})
  if (!changed.length) return
  const base = (cfg.mount_path || '/workspace').replace(/\/+$/, '')
  const usual = folderShapes().map((m) => [m.name, podPathOf(cfg, m.name, m.container as string)] as const)
  const mine = cfg.custom.filter((c) => c.name !== NODES_FOLDER.name).map((c) => [c.name, (c.container || `${base}/${c.name}`).replace(/\/+$/, '')] as const)
  const others = [...usual, [NODES_FOLDER.name, NODES_FOLDER.container] as const, ...mine]
  for (const [name, path] of changed) {
    if (!POD_PATH_EDITABLE.includes(name)) throw bad(`containers: the pod path of ${name} cannot be changed (${POD_PATH_EDITABLE.join(', ')} can)`)
    if (badPodPath(path, base)) throw bad(`${name}: the pod path is a folder under ${base}/ (${POD_PATH_CHARS}), not ${JSON.stringify(path)}`)
    const clash = others.find(([n, p]) => n !== name && (p === path || p.startsWith(`${path}/`) || path.startsWith(`${p}/`)))
    if (clash) throw bad(`${name}: the pod path ${path} overlaps ${clash[0]} (${clash[1]})`)
  }
}

/** The payload for a configuration that is not saved: a pod's own configuration being edited. Validates it. */
export function preview(data: Partial<MountsConfig>) {
  return payload(validate(normalize(data)))
}

/** Save after validating; returns the payload the panel shows. */
export function put(data: Partial<MountsConfig>, opts: { quiet?: boolean } = {}) {
  // Auto-generate on a POD spends money: switching it to `pod` in a configuration save needs the approver's name in the same save (`auto_publish.approved_by`, never stored).
  const raw = data.auto_publish as (Partial<AutoPublishConfig> & { approved_by?: unknown }) | undefined
  if (!opts.quiet && raw?.generate?.where === 'pod' && load().auto_publish?.generate.where !== 'pod') {
    const who = typeof raw.approved_by === 'string' ? raw.approved_by.trim().slice(0, 80) : ''
    if (!who) throw bad("Rendering on a pod spends money: put the approver's name")
    history.record({ kind: 'change', area: 'configuration', action: 'auto-generate set to render on a pod', what: 'auto-publish', detail: `approved by ${who}`, approved_by: who })
  }
  const rawColour = raw?.generate?.colour_in
  if (!opts.quiet && typeof rawColour === 'string' && rawColour !== (load().auto_publish?.generate.colour_in ?? null)) {   // a person states the colour: the name is needed and recorded
    const who = typeof raw!.approved_by === 'string' ? raw!.approved_by.trim().slice(0, 80) : ''
    if (!who) throw bad("Stating the colour of frames is a person's act: put the approver's name (auto_publish.approved_by)")
    history.record({ kind: 'change', area: 'configuration', action: 'auto-generate colour stated', what: 'auto-publish', detail: `frames are ${rawColour}, stated by ${who}`, approved_by: who })
  }
  { const rc = (data.render as { colour?: unknown } | undefined)?.colour, prev = load().render?.colour ?? { mode: 'known' }; if (rc !== undefined && JSON.stringify({ mode: normalizeRenderColour(rc).mode, format: normalizeRenderColour(rc).format }) !== JSON.stringify({ mode: prev.mode, format: prev.format })) { const who = typeof (data as { approved_by?: unknown }).approved_by === 'string' && (data as { approved_by: string }).approved_by.trim() ? (data as { approved_by: string }).approved_by.trim().slice(0, 80) : 'unknown', n = normalizeRenderColour(rc); data = { ...data, render: { ...(data.render as object), colour: { ...n, set_by: who, set_at: new Date().toISOString() } } as never }; if (!opts.quiet) history.record({ kind: 'change', area: 'configuration', action: 'render colour setting changed', what: 'render.colour', detail: `mode ${n.mode}${n.format ? ` (${n.format})` : ''}, set by ${who}` }) } }
  // the Volumes list order is its own setter's: a save that does not name it (the panel's form, an older file) keeps what is stored
  const cfg = validate(normalize(data.volume_order === undefined ? { ...data, volume_order: load().volume_order } : data))
  if (cfg.network_volume_id && cfg.network_volume_id !== load().network_volume_id) modelsonly.assertNotTarget(cfg.network_volume_id, 'making it the default volume (every output, push and pod would go to it)')   // docs/ADR-097
  save(cfg)
  if (!opts.quiet) history.record({ kind: 'change', area: 'configuration', action: 'saved', what: 'Default Configuration' })
  return payload(cfg)
}

/** The order the Volumes list is shown in (volume ids). */
export const getVolumeOrder = (): string[] => [...load().volume_order]
/** Save the order of the Volumes list and nothing else: the configuration is loaded whole and put whole (a partial put would reset the other blocks). A bad list is a 400, not silently cut. */
export function setVolumeOrder(ids: unknown): string[] {
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string' || !ORDER_ID.test(x))) throw bad('order is a list of row ids (volume ids, storage ids, local, bh: 2 to 64 letters, digits, - or _)')
  if (ids.length > MAX_VOLUME_ORDER) throw bad(`order is at most ${MAX_VOLUME_ORDER} volume ids`)
  const cfg = load(), next = [...new Set(ids as string[])]
  if (JSON.stringify(cfg.volume_order) !== JSON.stringify(next)) put({ ...cfg, volume_order: next }, { quiet: true })
  return next
}

/** Shell lines for a runtime on this PC. */
export function envLines(cfg: MountsConfig): { env: Record<string, string>; sh: string } {
  const env = localEnv(cfg)
  return { env, sh: Object.entries(env).map(([k, v]) => `export ${k}=${JSON.stringify(v)}\n`).join('') }
}

export const basenameOf = (p: string) => basename(p.replace(/\/+$/, ''))
