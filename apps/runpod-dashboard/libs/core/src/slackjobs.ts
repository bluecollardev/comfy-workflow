/**
 * Slack messages for the jobs of the Queue (Connect > Slack > Job Messages): renders, graph runs, round imports / outputs / previews and transfers, when they end.
 * One listener on History, so whatever is recorded there is what can be posted; every kind is off until chosen. Events of a few seconds are posted as one message
 * (a run of twenty graphs, or one failure recorded twice, is not twenty posts). Publishing has its own message and is not repeated here.
 * Only the process that records an event posts it (the app, or the tool server), so nothing is posted twice.
 */
import * as history from './history.js'
import * as publish from './publish.js'

export type Group = 'render' | 'run' | 'queue' | 'transfer' | 'pods'
export type Outcome = 'started' | 'done' | 'failed' | 'cancelled' | 'pod'
export const BATCH_MS = 20_000, MAX_LINES = 15

const GROUPS: Record<string, Group> = { render: 'render', run: 'run', queue: 'queue', pull: 'transfer', fetch: 'transfer', clone: 'transfer', sync: 'transfer' }
const LABEL: Record<string, string> = { render: 'Render', run: 'Run', queue: 'Round', pull: 'Download', fetch: 'Model download', clone: 'Volume clone', sync: 'Sync', previews: 'Previews' }
const MARK: Record<Outcome, string> = { started: ':arrow_forward:', pod: ':desktop_computer:', done: ':white_check_mark:', failed: ':x:', cancelled: ':no_entry_sign:' }

export interface Note { group: Group; outcome: Outcome; line: string; /** two notes with the same key are one */ key: string }

const first = (s: string, n: number) => { const l = s.split('\n')[0].trim(); return l.length > n ? `${l.slice(0, n - 1)}…` : l }
const took = (from: string | undefined, to: string) => { const ms = from ? Date.parse(to) - Date.parse(from) : NaN; if (!(ms >= 1000)) return ''; const m = Math.round(ms / 60000); return ms < 60000 ? `${Math.round(ms / 1000)} s` : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min` }
/** Slack reads <, > and & as markup. */
const plain = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const START_GROUPS: Record<string, Group> = { run: 'run', render: 'render', volume: 'transfer', sync: 'transfer', 'volume-sync': 'transfer', 'source-sync': 'transfer', 'bucket-sync': 'transfer', 'storage-upload': 'transfer' }
const START_LABEL: Record<string, string> = { run: 'Run', render: 'Render', sync: 'Sync' }
const POD_ACTIONS = new Set(['created', 'started', 'stopped', 'recreated', 'deleted'])

/** A job starting, or null: publishing has its own message, automatic syncs are noise, and a chunked run is already told as a run. */
export function startOf(s: history.StartNote): Note | null {
  const group = START_GROUPS[s.kind]; if (!group || s.trigger?.startsWith('auto-sync') || s.what.startsWith('chunked run ')) return null
  const parts = [`*${START_LABEL[s.kind] ?? 'Job'} started*`, plain(first(s.what, 160)), s.pod_name && `pod ${plain(s.pod_name)}`]
  return { group, outcome: 'started', line: `${MARK.started} ${parts.filter(Boolean).join(' · ')}`, key: `started|${s.kind}|${s.what}|${s.pod_name ?? ''}` }
}

/** What an event says in Slack, or null when it is not a job of the Queue (or is only noise: an automatic sync, one finished chunk of many). */
export function noteOf(e: history.HistoryEvent): Note | null {
  if (e.kind === 'pod') {
    if (!POD_ACTIONS.has(e.action)) return null
    return { group: 'pods', outcome: 'pod', line: `${MARK.pod} ${[`*Pod ${e.action}*`, plain(e.name || e.pod_id), e.gpu && plain(e.gpu)].filter(Boolean).join(' · ')}`, key: `pod|${e.action}|${e.pod_id}` }
  }
  let kind: string, group: Group, outcome: Outcome, what: string, pod = '', started: string | undefined, error = '', files = '', made = ''
  if (e.kind === 'change') {
    if (e.area !== 'outputs' || e.action !== 'Frame previews') return null
    kind = 'previews'; group = 'queue'; what = e.what
    const state = String(e.detail ?? '').split(';')[0]
    outcome = state === 'failed' ? 'failed' : state === 'cancelled' ? 'cancelled' : 'done'
  } else if (e.kind === 'job') {
    const g = GROUPS[e.job]; if (!g) return null
    if (e.trigger?.startsWith('auto-sync') && e.state !== 'failed') return null
    if (e.job === 'run' && e.state === 'done' && / chunk \d+\/\d+ /.test(e.what) && !/ chunk (\d+)\/\1 /.test(e.what)) return null
    kind = e.job; group = g; what = e.what; pod = e.pod_name || e.pod_id || ''; started = e.started_at; error = e.error ?? ''
    if (e.state === 'done') made = e.made ?? ''
    outcome = e.state === 'done' ? 'done' : e.state === 'cancelled' ? 'cancelled' : 'failed'
    if (e.files) files = `${e.files} file${e.files === 1 ? '' : 's'}${e.bytes ? `, ${(e.bytes / 1e9).toFixed(1)} GB` : ''}`
  } else return null
  const parts = [`*${LABEL[kind]} ${outcome}*`, plain(first(what, 160)), pod && `pod ${plain(pod)}`, made && plain(first(made, 160)), took(started, e.ts), files, outcome === 'failed' && error && plain(first(error, 220))]
  return { group, outcome, line: `${MARK[outcome]} ${parts.filter(Boolean).join(' · ')}`, key: outcome === 'failed' && error ? `${pod}|${first(error, 220)}` : `${kind}|${outcome}|${what}|${pod}` }
}

let pending: Note[] = [], timer: ReturnType<typeof setTimeout> | null = null

/** Post what has gathered, now. */
export async function flush(): Promise<{ posted: number; error?: string }> {
  if (timer) { clearTimeout(timer); timer = null }
  const batch = pending; pending = []
  if (!batch.length) return { posted: 0 }
  const o = await publish.jobMessageOptions()
  const lines = [...new Map(batch.filter((n) => o.groups[n.group] && (n.outcome === 'pod' || o.outcomes[n.outcome])).map((n) => [n.key, n.line])).values()]
  if (!lines.length || !o.ready) return { posted: 0 }
  const more = lines.length - MAX_LINES
  const r = await publish.postJobMessage([...lines.slice(0, MAX_LINES), ...(more > 0 ? [`…and ${more} more (see History)`] : [])].join('\n'))
  return r.ok ? { posted: lines.length } : { posted: 0, error: r.error }
}

function take(n: Note | null): void {
  if (!n) return
  pending.push(n)
  if (!timer) { timer = setTimeout(() => { void flush().then((r) => { if (r.error) console.warn(`Slack job message not posted: ${r.error}`) }).catch(() => undefined) }, BATCH_MS); timer.unref?.() }
}

history.onRecord((e) => take(noteOf(e)))
history.onStart((s) => take(startOf(s)))
