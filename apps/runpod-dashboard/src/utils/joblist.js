// The Queue's one list of generations (Lucas, 2026-12-07: "status, progress, pod, date created / updated element", "graph vs proxy or video generation", "think of a compact list that makes sense").
// One shape for the three kinds of job, so a row, a filter and a sort read the same fields.
export const TYPES = ['graph', 'proxy', 'video', 'previews']
export const STATUSES = ['running', 'done', 'failed', 'cancelled']
export const SORTS = ['updated', 'created', 'progress']
import { isPartial } from './runjobs.js'
export const statusOf = (state) => (state === 'done' ? 'done' : state === 'failed' || state === 'error' ? 'failed' : state === 'cancelled' || state === 'stopped' ? 'cancelled' : 'running')
/** `item`: { type: 'run' | 'preview' | 'render', job }; `facts`: { element, pod, percent } read by the caller from each kind's own helpers. */
export function rowOf(item, facts) {
  const j = item.job
  return { ...item, kind: item.type === 'run' ? 'graph' : item.type === 'preview' ? 'previews' : j.kind === 'review' ? 'video' : 'proxy', status: item.type === 'run' && isPartial(j) ? 'failed' : statusOf(j.state),   // a run with a graph that failed is not a success, whatever the others did
    element: facts.element || '', pod: facts.pod || '', percent: facts.percent ?? null, created: j.started_at || '', updated: j.finished_at || j.updated_at || j.started_at || '' }
}
/** Nothing picked in a group = everything of that group. */
export const filterRows = (rows, f) => rows.filter((r) => (!f.types.length || f.types.includes(r.kind)) && (!f.statuses.length || f.statuses.includes(r.status)) && (!f.pod || r.pod === f.pod) && (!f.text || r.element.toLowerCase().includes(f.text.trim().toLowerCase())))
const newest = (k) => (a, b) => String(b[k]).localeCompare(String(a[k]))
/** Newest first by update (a running job counts as updated now) or by creation; progress: the least finished first. */
export function sortRows(rows, by) {
  const out = [...rows]
  if (by === 'progress') return out.sort((a, b) => (a.percent ?? 101) - (b.percent ?? 101) || newest('created')(a, b))
  if (by === 'created') return out.sort(newest('created'))
  return out.sort((a, b) => (b.status === 'running') - (a.status === 'running') || newest('updated')(a, b))
}
