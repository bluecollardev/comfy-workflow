/**
 * The pod run analysis (docs/ADR-092): when a run of workflows on one pod ends (done, failed or cancelled; started by the Queue or by Run Workflows), ONE document is rewritten
 * with what the records show about that run: <config>/analysis/pod-run-analysis.md. The facts are also kept on a History entry (`pod_run`), so an earlier run can be read
 * again without a pile of files. Nothing is guessed: what the records do not say is written as not checked or not recorded. The only outside read is a listing of the run's
 * own output folders on the volume over S3 (read-only). Nothing is posted anywhere.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { CoreError } from './errors.js'
import * as failures from './failures.js'
import * as history from './history.js'
import * as mounts from './mounts.js'
import * as outputruns from './outputruns.js'
import { configDir } from './paths.js'
import * as publish from './publish.js'
import * as queue from './queue.js'
import * as runflows from './runflows.js'

export type GraphState = 'done' | 'failed' | 'cancelled' | 'not tried'
export interface GraphFact { path: string; state: GraphState; started_at?: string; seconds?: number; error?: string; node?: string; reason?: string; recovery?: string; /** files the run recorded, by extension */ files: Record<string, number> }
export interface FolderFact { /** the output folder listed (under comfy-shared/output/) */ root: string; /** below the root; '' is the root itself */ dir: string; ext: string; count: number; first?: number; last?: number; total: number; min: number; max: number; empty: number }
export interface PodRunFacts {
  v: 1; job_id: string; pod_id: string; pod_name: string; gpu?: string; cost_per_hr: number | null
  state: 'done' | 'failed' | 'cancelled'; started_at: string; finished_at: string
  round?: string; shot?: string; import_id?: string; approved_by?: string; error?: string
  graphs: GraphFact[]; log: { ts: string; level: string; path?: string; text: string }[]
  volume_id: string; roots: string[]; folders: FolderFact[]; /** why the folders were not (all) read, or when they were */ folders_note: string; folders_read_at?: string
}
export interface Deps {
  /** a recursive listing of a prefix on the volume; null: it cannot be read over S3 */
  listVolume(volumeId: string, prefix: string): Promise<{ key: string; bytes: number }[] | null>
  volumeId(podId: string): string
  /** true: nothing outside this PC is asked (no-spend mode) */
  offline(): boolean
  now(): Date
}
const defaults = (): Deps => ({
  listVolume: (v, prefix) => publish.listVolume(v, prefix),
  volumeId: (podId) => outputruns.saved({ pod_id: podId }).find((r) => r.volume_id)?.volume_id || publish.volumeIdNow(),
  offline: () => mounts.dryRun(mounts.load()),
  now: () => new Date(),
})
let deps = defaults()
export const setDeps = (d: Partial<Deps> | null) => { deps = d ? { ...deps, ...d } : defaults() }

export const dir = () => process.env.RUN_ANALYSIS_DIR || join(configDir(), 'analysis')
export const FILE_NAME = 'pod-run-analysis.md'
export const file = () => join(dir(), FILE_NAME)
const OUTPUT = 'comfy-shared/output/'
const MAX_GRAPHS = 100, MAX_LOG = 40, MAX_ROOTS = 8, MAX_FOLDERS = 60

/** No credential, no URL, and not this PC's home folder, in anything a report holds. */
export const safe = (text: unknown, max = 500): string => failures.clean(String(text ?? '')).split(homedir()).join('~').slice(0, max)

/** A failure in plain words. Only what the message itself says; an unknown message keeps its first line. */
export function plainReason(error: string): string {
  const e = String(error ?? '')
  const missing = failures.missingModels(e)
  if (missing.length) return `Missing model: ${missing.map((m) => m.name).join(', ')}`
  if (/^Not started: its pull did not finish/.test(e)) return 'Its pull did not finish'
  if (/dispatch was paused/i.test(e)) return 'Dispatch was paused after three graphs failed for the same cause'
  if (/frames exist/i.test(e) && /never overwrite/i.test(e)) return 'Output frames already exist, and the writer never overwrites'
  if (/cache folder is not empty/i.test(e)) return 'The cache folder is not empty (one run writes one new folder)'
  if (/RAM guard|out of memory|\bOOM\b/i.test(e)) return 'Ran out of memory'
  if (failures.STORAGE_FAILURE.test(e)) return 'The volume or disk did not take a write'
  if (/ComfyUI restarted while/i.test(e)) return 'ComfyUI restarted while the graph ran'
  if (/account balance is too low/i.test(e)) return 'The RunPod account balance was too low to rent a pod'
  if (/not enough free GPUs|No card available|does not have the resources/i.test(e)) return 'No card was free'
  if (/No files match|No such file or directory[^]*\/workspace\//i.test(e)) return 'An input is not on the volume'
  const line = safe(e.split('\n')[0].trim(), 160)
  return line || 'No reason was recorded'
}

const countByExt = (files: { filename: string }[] | undefined): Record<string, number> => {
  const out: Record<string, number> = {}
  for (const f of files ?? []) { const ext = /\.([A-Za-z0-9]+)$/.exec(f.filename)?.[1].toUpperCase(); if (ext) out[ext] = (out[ext] ?? 0) + 1 }
  return out
}

/** The output folder a path belongs to: a shot's folder, not its LEFT / RIGHT / depth_cache parts. '' (the top of output/) is never listed. */
export function rootOf(folder: string): string {
  const parts = folder.split('/').filter(Boolean), cut = parts.findIndex((p) => /^(LEFT|RIGHT|depth_cache|\.chunk_.*)$/i.test(p))
  return (cut >= 0 ? parts.slice(0, cut) : parts).join('/')
}
/** The folders this run wrote to, from the files it recorded and from the paths its errors name. */
function rootsOf(job: runflows.RunJob): string[] {
  const out = new Set<string>()
  for (const r of job.results) {
    for (const f of r.files ?? []) if (f.type === 'output' && f.subfolder) out.add(rootOf(f.subfolder))
    for (const m of String(r.error ?? '').matchAll(/\/workspace\/comfy-shared\/output\/([^\s"':),;]+)/g)) {
      const p = m[1].replace(/[./]+$/, '');out.add(rootOf(/\.[A-Za-z0-9]+$/.test(p) ? p.split('/').slice(0, -1).join('/') : p))
    }
  }
  return [...out].filter((r) => r && !r.split('/').includes('..') && /^[\w .+@=,()/-]{1,200}$/.test(r)).slice(0, MAX_ROOTS)
}

export function foldersOf(root: string, keys: { key: string; bytes: number }[]): FolderFact[] {
  const base = `${OUTPUT}${root}/`, groups = new Map<string, FolderFact>()
  for (const k of keys) {
    if (!k.key.startsWith(base) || k.key.endsWith('/')) continue
    const rel = k.key.slice(base.length), cut = rel.lastIndexOf('/'), d = cut < 0 ? '' : rel.slice(0, cut), name = rel.slice(cut + 1)
    const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1].toLowerCase() ?? '', frame = /(\d+)\.[A-Za-z0-9]+$/.exec(name)?.[1]
    let g = groups.get(`${d}\0${ext}`)
    if (!g) groups.set(`${d}\0${ext}`, g = { root, dir: d, ext, count: 0, total: 0, min: k.bytes, max: k.bytes, empty: 0 })
    g.count++; g.total += k.bytes; g.min = Math.min(g.min, k.bytes); g.max = Math.max(g.max, k.bytes)
    if (k.bytes === 0) g.empty++
    if (frame !== undefined) { const n = Number(frame); g.first = g.first === undefined ? n : Math.min(g.first, n); g.last = g.last === undefined ? n : Math.max(g.last, n) }
  }
  return [...groups.values()].sort((a, b) => a.dir.localeCompare(b.dir) || a.ext.localeCompare(b.ext))
}

/** What the records say about a run job, without the volume listing. */
export function factsOf(job: runflows.RunJob, ctx: { meta?: { task_id?: string; import_id?: string }; approved_by?: string } = {}): PodRunFacts {
  const q = ctx.meta?.import_id || ctx.meta?.task_id ? queue.list() : null
  const task = q?.tasks.find((t) => t.id === ctx.meta?.task_id), imp = q?.imports.find((i) => i.id === (ctx.meta?.import_id ?? task?.import_id))
  const session = history.spend(deps.now()).sessions.find((s) => s.pod_id === job.pod_id)
  const graphs = job.results.slice(0, MAX_GRAPHS).map((r): GraphFact => {
    const state: GraphState = r.state === 'done' ? 'done' : r.state === 'failed' ? 'failed' : r.started_at ? (r.state === 'skipped' ? 'cancelled' : 'failed') : 'not tried'
    const error = r.error ?? (state === 'failed' ? job.error : state === 'not tried' && job.state === 'failed' ? job.error : '') ?? ''
    return { path: r.path, state, ...(r.started_at ? { started_at: r.started_at } : {}), ...(r.seconds !== undefined ? { seconds: r.seconds } : {}), ...(error ? { error: safe(error), reason: plainReason(error) } : {}), ...(r.node ? { node: r.node } : {}), ...(state === 'failed' && r.recovery ? { recovery: safe(r.recovery) } : {}), files: countByExt(r.files) }
  })
  const state = job.state === 'running' ? 'failed' : job.state
  const approver = imp?.approved_by || ctx.approved_by
  return {
    v: 1, job_id: job.id, pod_id: job.pod_id, pod_name: job.pod_name, ...(session?.gpu ? { gpu: session.gpu } : {}), cost_per_hr: session?.cost_per_hr || null,
    state, started_at: job.started_at, finished_at: job.finished_at ?? deps.now().toISOString(),
    ...(imp ? { round: imp.round, import_id: imp.id } : {}), ...(task?.shot ? { shot: task.shot } : {}), ...(approver ? { approved_by: safe(approver, 80) } : {}), ...(job.error ? { error: safe(job.error) } : {}),
    graphs, log: job.log.filter((l) => l.level !== 'info').slice(-MAX_LOG).map((l) => ({ ts: l.ts, level: l.level, ...(l.path ? { path: l.path } : {}), text: safe(l.text) })),
    volume_id: '', roots: rootsOf(job), folders: [], folders_note: '',
  }
}

/** Fill in what is in the run's output folders now (a read-only listing); says why when it cannot. */
async function readFolders(f: PodRunFacts): Promise<void> {
  if (!f.roots.length) { f.folders_note = 'The records name no output folder for this run, so none was listed.'; return }
  if (deps.offline()) { f.folders_note = 'No-spend mode: the volume was not read.'; return }
  try { f.volume_id = deps.volumeId(f.pod_id) } catch { f.volume_id = '' }
  if (!f.volume_id) { f.folders_note = 'No volume is known for this pod, so the output folders were not listed.'; return }
  const problems: string[] = []
  for (const root of f.roots) {
    try {
      const keys = await deps.listVolume(f.volume_id, `${OUTPUT}${root}`)
      if (keys === null) { problems.push('The volume cannot be read over its S3 API (the datacenter has none, or the S3 keys are not set).'); break }
      f.folders.push(...foldersOf(root, keys))
      f.folders_read_at = deps.now().toISOString()
    } catch (e) { problems.push(`${root} could not be listed: ${safe((e as Error).message, 160)}`) }
  }
  if (f.folders.length > MAX_FOLDERS) { problems.push(`Only the first ${MAX_FOLDERS} folder lines are kept.`); f.folders = f.folders.slice(0, MAX_FOLDERS) }
  f.folders_note = problems.join(' ')
}

// ----- the document -----
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const day = (iso: string) => { const d = new Date(iso); return Number.isNaN(+d) ? iso : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` }
const stamp = (iso: string) => iso.replace('T', ' ').slice(0, 19)
const clock = (iso: string) => iso.slice(11, 19)
export const duration = (seconds: number) => { const s = Math.max(0, Math.round(seconds)), m = Math.round(s / 60); return s < 90 ? `${s} s` : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min` }
export const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(2)} MB` : b >= 1e3 ? `${(b / 1e3).toFixed(1)} KB` : `${b} B`)
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()
const graphName = (p: string) => p.slice(p.lastIndexOf('/') + 1).replace(/\.json$/i, '')
const madeText = (files: Record<string, number>) => Object.entries(files).map(([ext, n]) => `${n} ${ext}`).join(', ')
const titleOf = (f: PodRunFacts) => [f.round, f.shot ?? (f.graphs.length === 1 ? graphName(f.graphs[0].path) : '')].filter(Boolean).join(' ') || f.pod_name
export const countsLine = (f: PodRunFacts) => { const n = (s: GraphState) => f.graphs.filter((g) => g.state === s).length; return [`${n('done')} done`, `${n('failed')} failed`, ...(n('cancelled') ? [`${n('cancelled')} cancelled`] : []), `${n('not tried')} not tried`].join(', ') }

export function folderLines(f: Pick<PodRunFacts, 'roots' | 'folders' | 'folders_read_at'>, hasErrors: boolean): string[] {
  const out: string[] = []
  for (const root of f.roots) {
    const groups = f.folders.filter((x) => x.root === root)
    out.push(`${root}/`)
    if (!groups.length) { out.push(f.folders_read_at ? '  (no files)' : '  (not listed)'); continue }
    for (const g of groups) {
      const frames = g.first === undefined || g.count < 2 ? '' : `  ${g.first}..${g.last}`
      const each = g.min === g.max ? size(g.min) : `${size(g.min)} to ${size(g.max)}`
      const marks = hasErrors && g.empty ? `  <- ${g.empty} file${g.empty === 1 ? ' is' : 's are'} 0 bytes` : ''
      out.push(`  ${`${g.dir || '.'}/`.padEnd(22)} ${g.count} .${g.ext || '(none)'}${frames} | total ${size(g.total)} | each ${each}${marks}`)
    }
    const dirs = new Set(groups.map((g) => g.dir.toUpperCase()))
    if (hasErrors && dirs.has('LEFT') !== dirs.has('RIGHT')) out.push(`  ${`${dirs.has('LEFT') ? 'RIGHT' : 'LEFT'}/`.padEnd(22)} MISSING`)
  }
  return out
}

/** The document, in the shape of the analysis written by hand: sources, what we got, inputs against outputs, findings, next steps, error log, folders. */
export function markdown(f: PodRunFacts): string {
  const failed = f.graphs.filter((g) => g.state === 'failed'), notTried = f.graphs.filter((g) => g.state === 'not tried'), cancelled = f.graphs.filter((g) => g.state === 'cancelled')
  const errors = f.log.filter((l) => l.level === 'error'), hasErrors = failed.length > 0 || errors.length > 0 || !!f.error
  const secs = (Date.parse(f.finished_at) - Date.parse(f.started_at)) / 1000
  const total: Record<string, number> = {}
  for (const g of f.graphs) for (const [k, n] of Object.entries(g.files)) total[k] = (total[k] ?? 0) + n
  const files = Object.values(total).reduce((a, b) => a + b, 0)
  const L: string[] = [`# ${titleOf(f)}: outputs and analysis, ${day(f.finished_at)}`, '']
  L.push(`Sources: the app's record of this pod run (graph results and run log) and the History${f.folders_read_at ? `, and a read-only listing of volume \`${f.volume_id}\` over its S3 API (read ${stamp(f.folders_read_at)})` : ''}.`)
  L.push('Times are UTC. This document is rewritten each time a pod run ends.', '')
  L.push('## The run', '', '| | |', '|---|---|')
  L.push(`| Pod | ${cell(f.pod_name)} (${f.pod_id})${f.gpu ? `, ${cell(f.gpu)}` : ''} |`)
  if (f.round) L.push(`| Round and shot | ${cell(f.round)}${f.shot ? `, ${cell(f.shot)}` : ''} |`)
  L.push(`| Result | ${f.state}: ${countsLine(f)} (of ${f.graphs.length} graph${f.graphs.length === 1 ? '' : 's'}) |`)
  L.push(`| Started and finished | ${stamp(f.started_at)} to ${stamp(f.finished_at)} (${duration(secs)}) |`)
  L.push(`| Cost | ${f.cost_per_hr ? `about $${(f.cost_per_hr * secs / 3600).toFixed(2)} for the run time at $${f.cost_per_hr}/h (an estimate; not RunPod's bill, and idle time is not in it)` : 'not recorded (no price for this pod in the History)'} |`)
  L.push(`| Approved by | ${f.approved_by ? cell(f.approved_by) : 'not recorded'} |`, '')
  if (f.error) L.push(`The run itself stopped with: ${cell(f.error)}`, '')

  L.push('## What we got', '')
  L.push(files ? `**${files} file${files === 1 ? '' : 's'}** recorded by the graphs: ${madeText(total)}. Files were not opened, so content is not checked.` : 'No output files were recorded for this run. That does not prove none were written: a graph that fails records nothing.', '')

  L.push('## Inputs against outputs', '', 'Input files were not checked.', '', '| Graph | Files recorded | Time | State |', '|---|---|---|---|')
  for (const g of f.graphs) {
    const state = g.state === 'done' ? 'Done' : g.state === 'failed' ? `Run, failed: ${g.reason ?? 'no reason recorded'}` : g.state === 'cancelled' ? 'Run, cancelled' : `**Not tried**${g.reason ? `: ${g.reason}` : ''}`
    L.push(`| ${cell(graphName(g.path))} | ${madeText(g.files) || '0'} | ${g.seconds !== undefined ? duration(g.seconds) : ''} | ${cell(state)} |`)
  }
  L.push('')

  const findings: [string, string][] = [], steps: string[] = []
  const byReason = new Map<string, GraphFact[]>()
  for (const g of failed) byReason.set(g.reason ?? 'No reason was recorded', [...(byReason.get(g.reason ?? 'No reason was recorded') ?? []), g])
  for (const [reason, gs] of byReason) {
    const held = gs.reduce((a, g) => a + (g.seconds ?? 0), 0)
    findings.push([`${reason}`, `${gs.length} graph${gs.length === 1 ? '' : 's'} failed this way: ${gs.map((g) => `${graphName(g.path)}${g.node ? ` (node ${g.node})` : ''}`).join(', ')}.${held >= 60 ? ` ${duration(held)} of pod time went into ${gs.length === 1 ? 'it' : 'them'}.` : ''}`])
    const rec = gs.find((g) => g.recovery)?.recovery
    if (rec && !steps.includes(rec)) steps.push(rec)
  }
  if (cancelled.length) findings.push(['The run was cancelled', `Stopped while running: ${cancelled.map((g) => graphName(g.path)).join(', ')}. What it had written so far is not known from the records.`])
  if (notTried.length) { findings.push([`${notTried.length} graph${notTried.length === 1 ? ' was' : 's were'} not tried`, notTried.map((g) => graphName(g.path)).join(', ') + '.']); steps.push(`Run the graph${notTried.length === 1 ? '' : 's'} that ${notTried.length === 1 ? 'was' : 'were'} not tried: ${notTried.map((g) => graphName(g.path)).join(', ')}.`) }
  const empty = f.folders.reduce((a, x) => a + x.empty, 0)
  if (hasErrors && empty) { findings.push(['Empty files in the output folders', `${empty} file${empty === 1 ? ' is' : 's are'} 0 bytes. They are marked below; which run left them is not recorded.`]); steps.push('Look at the 0-byte files before running again (Queue, Find Empty Files). Nothing has been removed.') }
  L.push('## Findings', '')
  if (!findings.length) L.push(hasErrors ? 'Errors were logged but every graph ended well; see the error log.' : 'Nothing in the records points to a problem.', '')
  findings.forEach(([h, body], i) => L.push(`### ${i + 1}. ${h}`, '', body, ''))
  if (steps.length) { L.push('## Suggested next steps', ''); steps.forEach((s, i) => L.push(`${i + 1}. ${s}`)); L.push('') }

  L.push('## Error log', '')
  if (!errors.length && !failed.length && !f.error) L.push('No errors were recorded for this run.', '')
  else {
    L.push('The error text the app recorded. It is not a full traceback.', '', '| Time (UTC) | Graph | Pod | Error |', '|---|---|---|---|')
    const rows = errors.length ? errors.map((l) => [clock(l.ts), l.path ? graphName(l.path) : '', l.text]) : failed.map((g) => [g.started_at ? clock(g.started_at) : '', graphName(g.path), g.error ?? ''])
    if (!rows.length && f.error) rows.push([clock(f.finished_at), '', f.error])
    for (const [t, g, e] of rows) L.push(`| ${t} | ${cell(g)} | ${cell(f.pod_name)} | ${cell(e)} |`)
    L.push('')
  }

  L.push('## Folder structure', '')
  if (f.folders_note) L.push(f.folders_note, '')
  if (f.roots.length) {
    L.push(`Per folder: file count and frame range, total size, size of each file, as listed when this was written (earlier runs' files are in these counts too).${hasErrors ? ' Errors are marked on the folder.' : ''}`, '', '```', ...folderLines(f, hasErrors), '```', '')
  }
  return L.join('\n')
}

// ----- keeping it -----
type PodRunEvent = history.ChangeEvent & history.Origin & { pod_run?: PodRunFacts }
const written = new Set<(f: PodRunFacts) => void>()
/** Told after a pod run's document is written (the batch summary rolls it up). */
export function onWritten(cb: (f: PodRunFacts) => void): () => void { written.add(cb); return () => { written.delete(cb) } }
/** Every pod run the History keeps, newest first. */
export const allFacts = (): PodRunFacts[] => events().map((e) => e.pod_run!)
const events = (): PodRunEvent[] => (history.list({ kind: 'change', limit: 5000 }) as PodRunEvent[]).filter((e) => e.pod_run?.v === 1)

let writing: Promise<void> = Promise.resolve()
export const settled = (): Promise<void> => writing
/** A run ended: rewrite the document and keep the facts on a History entry. Never throws. One at a time, so the run that ended last is the one on disk. */
export function ended(job: runflows.RunJob, ctx: { meta?: { task_id?: string; import_id?: string }; approved_by?: string } = {}): Promise<void> {
  const origin = history.currentOrigin()
  let f: PodRunFacts
  try { f = factsOf(job, { ...ctx, approved_by: ctx.approved_by ?? origin?.approved_by }) } catch (e) { console.warn(`run analysis: ${(e as Error).message}`); return writing }
  writing = writing.then(async () => {
    await readFolders(f)
    mkdirSync(dir(), { recursive: true })
    const tmp = `${file()}.${process.pid}.tmp`
    writeFileSync(tmp, markdown(f), { mode: 0o600 }); renameSync(tmp, file())
    history.record({ kind: 'change', area: 'queue', action: 'pod run analysed', what: titleOf(f), detail: `pod ${f.pod_name}; ${f.state}: ${countsLine(f)}`, pod_run: f } as never)
    for (const l of written) { try { l(f) } catch { /* a listener never breaks the writing */ } }
  }).catch((e) => console.warn(`run analysis not written: ${(e as Error).message}`))
  return writing
}

export interface PodRunRow { job_id: string; title: string; pod_id: string; pod_name: string; state: string; counts: string; finished_at: string; round?: string; import_id?: string }
/** The pod runs whose facts the History keeps, newest first; `pod_id` narrows to one pod. */
export function runs(o: { pod_id?: string; limit?: number } = {}): PodRunRow[] {
  return events().filter((e) => !o.pod_id || e.pod_run!.pod_id === o.pod_id).slice(0, Math.max(1, Math.min(500, Math.floor(Number(o.limit) || 50)))).map(({ pod_run: f }) => ({ job_id: f!.job_id, title: titleOf(f!), pod_id: f!.pod_id, pod_name: f!.pod_name, state: f!.state, counts: countsLine(f!), finished_at: f!.finished_at, ...(f!.round ? { round: f!.round } : {}), ...(f!.import_id ? { import_id: f!.import_id } : {}) }))
}
/** An earlier run's document, made again from the facts the History kept (no file is written, nothing is read from the volume). */
export function get(jobId: string): { job_id: string; name: string; text: string } {
  const f = events().find((e) => e.pod_run!.job_id === jobId)?.pod_run
  if (!f) throw new CoreError(404, `No analysis is kept for run ${jobId}.`)
  return { job_id: f.job_id, name: `analysis-${f.pod_name.replace(/[^\w.-]+/g, '-')}-${f.finished_at.slice(0, 19).replace(/[:T]/g, '-')}.md`, text: markdown(f) }
}
/** The current document on disk: the run that ended last. */
export function current(): { exists: boolean; path: string; name: string; text: string } {
  try { return { exists: true, path: file(), name: FILE_NAME, text: readFileSync(file(), 'utf8') } } catch { return { exists: false, path: file(), name: FILE_NAME, text: '' } }
}

runflows.onFinished((job, ctx) => { void ended(job, ctx) })
