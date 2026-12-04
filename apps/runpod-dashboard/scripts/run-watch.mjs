#!/usr/bin/env node
// Watch the pods of a run and write down what happened on them: which pods appear, start, stop or go, and for every ComfyUI run on a running pod, its workflow, whether it
// SUCCEEDED or FAILED, how long it took, what it wrote, and (for a failure) the node, the message, the missing models and what to do. Pods that have workflows run on them are
// logged whoever started them (the app, an MCP client or Binc's machine on the same RunPod account); --match narrows it to pods whose name contains a text.
// A stopped pod's ComfyUI history is gone, so the watch reads each running pod every tick and keeps what it saw.
// Read-only: it lists pods and reads ComfyUI's /history, /queue and log; it starts, stops and deletes nothing, and spends nothing.
//   node scripts/run-watch.mjs [--every 60] [--match nf-4k-v18] [--out DIR] [--hours 12] [--once]     (or ./start.sh run-watch ...)
// Writes, in --out (default ~/.config/runpod-pod-manager/run-reports/<start time>/):
//   report.md     the report, rewritten every tick: summary, pods, every run with its outcome, the failures in full
//   events.jsonl  one line per change, appended: pod_new, pod_status, pod_gone, run_new, run_status
// Ctrl-C writes the report one last time. The RunPod key is RUNPOD_API_KEY or the app's settings file.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : d }
const flag = (n) => process.argv.includes(`--${n}`)

/** One problem line from the pod log in words: the line, what kind it is. */
export const problemText = (x) => (typeof x === 'string' ? x : x?.line ? `${x.kind ? x.kind + ': ' : ''}${x.line}${x.missing_models?.length ? ` (missing: ${x.missing_models.join(', ')})` : ''}`.slice(0, 300) : JSON.stringify(x))

/** The report as Markdown from what the watch saw. Pure: the test feeds it a state. */
export function buildReport(st, now = new Date()) {
  const runs = [...st.runs.values()], pods = [...st.pods.values()]
  const ok = runs.filter((r) => r.status === 'success'), bad = runs.filter((r) => r.status === 'error'), live = runs.filter((r) => r.status === 'running' || r.status === 'pending')
  const mins = (s) => (s == null ? '' : s >= 90 ? `${(s / 60).toFixed(1)} min` : `${Math.round(s)} s`)
  const L = [`# Run report`, '', `Watch started ${st.started}, last read ${now.toISOString()}${st.match ? `, pods matching "${st.match}"` : ', every pod'}.`, '',
    `## Summary`, '', `- **${ok.length} succeeded**, **${bad.length} failed**, ${live.length} running or waiting, on ${pods.length} pod(s).`]
  const byWf = new Map()
  for (const r of runs) { const k = r.workflow || '(started in ComfyUI)'; const e = byWf.get(k) || { ok: 0, bad: 0, live: 0 }; r.status === 'success' ? e.ok++ : r.status === 'error' ? e.bad++ : e.live++; byWf.set(k, e) }
  if (byWf.size) { L.push('', '| Workflow | Succeeded | Failed | Running |', '|---|---|---|---|'); for (const [k, e] of [...byWf].sort()) L.push(`| ${k} | ${e.ok} | ${e.bad} | ${e.live} |`) }
  L.push('', '## Pods', '', '| Pod | Name | Card | Now | First seen | Last seen | Runs (ok / failed) |', '|---|---|---|---|---|---|---|')
  for (const p of pods) { const rs = runs.filter((r) => r.pod_id === p.id); L.push(`| ${p.id} | ${p.name} | ${p.gpu || ''} | ${p.gone_at ? `gone ${p.gone_at}` : p.status} | ${p.first_seen} | ${p.last_seen} | ${rs.filter((r) => r.status === 'success').length} / ${rs.filter((r) => r.status === 'error').length} |`) }
  L.push('', '## Runs', '', '| Outcome | Pod | Workflow | Took | Outputs | Seen |', '|---|---|---|---|---|---|')
  for (const r of [...runs].sort((a, b) => String(b.started_at || b.first_seen).localeCompare(String(a.started_at || a.first_seen)))) {
    const out = r.status === 'success' ? '✅ success' : r.status === 'error' ? '❌ FAILED' : `⏳ ${r.status}`
    L.push(`| ${out} | ${r.pod_name || r.pod_id} | ${r.workflow || r.prompt_id} | ${mins(r.duration_s)} | ${r.outputs?.length ?? 0} | ${r.started_at || r.first_seen} |`)
  }
  if (ok.length) { L.push('', '## What the successful runs wrote', ''); for (const r of ok) L.push(`- **${r.workflow || r.prompt_id}** on ${r.pod_name || r.pod_id} (${mins(r.duration_s)}): ${(r.outputs || []).map((o) => `${o.subfolder ? o.subfolder + '/' : ''}${o.filename}`).slice(0, 8).join(', ') || 'no files listed'}${(r.outputs || []).length > 8 ? `, +${r.outputs.length - 8}` : ''}`) }
  if (bad.length) {
    L.push('', '## Failures', '')
    for (const r of bad) {
      const d = r.error_detail || {}, f = r.failure || {}
      L.push(`### ❌ ${r.workflow || r.prompt_id} on ${r.pod_name || r.pod_id}`, '', `- Run \`${r.prompt_id}\`, started ${r.started_at || 'unknown'}, ${r.duration_s != null ? `ran ${mins(r.duration_s)}` : 'no duration'}`,
        `- Message: ${d.message || r.error || f.message || '(none)'}`, ...(d.node_type || d.node_id ? [`- Node: ${d.node_type || ''} ${d.node_id ? `(#${d.node_id})` : ''}`] : []), ...(d.exception_type ? [`- Exception: ${d.exception_type}`] : []),
        ...(f.missing_models?.length ? [`- Missing models: ${f.missing_models.join(', ')}`] : []), ...(f.recovery ? [`- What to do: ${f.recovery}`] : []), ...(f.retryable != null ? [`- Retryable: ${f.retryable ? 'yes' : 'no'}`] : []),
        ...(r.problems?.length ? ['- From the pod log:', ...r.problems.map((x) => `  - ${x}`)] : []), ...(d.traceback?.length ? ['', '```', ...d.traceback.slice(-12), '```'] : []), '')
    }
  }
  if (st.notes.length) L.push('', '## Notes', '', ...st.notes.slice(-30).map((n) => `- ${n}`))
  return L.join('\n') + '\n'
}

async function main() {
  const core = await import(new URL('../libs/core/dist/index.js', import.meta.url).href)
  if (!process.env.RUNPOD_API_KEY) { const k = core.settings.lookup('RUNPOD_API_KEY'); if (k) process.env.RUNPOD_API_KEY = k }
  if (!process.env.RUNPOD_API_KEY) { console.error('RUNPOD_API_KEY not set: export it or save it in the app\'s Settings'); process.exit(2) }
  const every = Math.max(15, Number(arg('every', 60))) * 1000, until = Date.now() + Number(arg('hours', 12)) * 3600_000, match = arg('match', '')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const out = arg('out', join(homedir(), '.config', 'runpod-pod-manager', 'run-reports', stamp)); mkdirSync(out, { recursive: true })
  const st = { started: new Date().toISOString(), match, pods: new Map(), runs: new Map(), notes: [] }
  const ev = (type, o) => appendFileSync(join(out, 'events.jsonl'), JSON.stringify({ at: new Date().toISOString(), type, ...o }) + '\n')
  const say = (s) => console.log(`${new Date().toTimeString().slice(0, 8)} ${s}`)
  const write = () => writeFileSync(join(out, 'report.md'), buildReport(st))
  const note = (s) => { st.notes.push(`${new Date().toISOString().slice(11, 19)} ${s}`) }
  say(`watching ${match ? `pods matching "${match}"` : 'every pod'}; report: ${join(out, 'report.md')}`)

  async function tick() {
    const l = await core.pods.list(), list = (Array.isArray(l) ? l : l.pods || []).filter((p) => !match || String(p.name).includes(match))
    const now = new Date().toISOString(), seen = new Set(list.map((p) => p.id))
    for (const p of list) {
      const was = st.pods.get(p.id)
      if (!was) { st.pods.set(p.id, { id: p.id, name: p.name, gpu: p.gpu, status: p.status, first_seen: now, last_seen: now }); ev('pod_new', { pod_id: p.id, name: p.name, gpu: p.gpu, status: p.status }); say(`new pod ${p.name} (${p.gpu}, ${p.status})`) }
      else { if (was.status !== p.status) { ev('pod_status', { pod_id: p.id, name: p.name, from: was.status, to: p.status, text: p.status_text }); say(`${p.name}: ${was.status} -> ${p.status}`) } Object.assign(was, { status: p.status, gpu: p.gpu, last_seen: now, gone_at: undefined }) }
    }
    for (const was of st.pods.values()) if (!seen.has(was.id) && !was.gone_at && (!match || String(was.name).includes(match))) { was.gone_at = now; ev('pod_gone', { pod_id: was.id, name: was.name }); say(`${was.name}: gone from the account`) }
    for (const p of list.filter((x) => x.status === 'running' && x.web_ui_url && x.comfy_ready !== false)) {
      let rs
      try { rs = await core.comfyruns.runs(p.id) } catch (e) { const k = `unreadable:${p.id}`; if (!st[k]) { st[k] = 1; note(`${p.name}: ComfyUI history not readable yet (${String(e.message).slice(0, 100)})`) } continue }
      for (const r of rs) {
        const key = `${p.id}:${r.prompt_id}`, was = st.runs.get(key)
        const rec = { ...r, pod_id: p.id, pod_name: p.name, first_seen: was?.first_seen || now, problems: was?.problems }
        st.runs.set(key, rec)
        if (!was) { ev('run_new', { pod_id: p.id, prompt_id: r.prompt_id, status: r.status, workflow: r.workflow }); say(`${p.name}: run ${r.workflow || r.prompt_id} ${r.status}`) }
        else if (was.status !== r.status) { ev('run_status', { pod_id: p.id, prompt_id: r.prompt_id, from: was.status, to: r.status, workflow: r.workflow, duration_s: r.duration_s, error: r.error }); say(`${p.name}: run ${r.workflow || r.prompt_id} ${was.status} -> ${r.status}${r.status === 'error' ? ` (${r.error_detail?.message || r.error || ''})` : ''}`) }
        if (r.status === 'error' && !rec.problems) { try { const lg = await core.comfyruns.logs(p.id, { level: 'errors', lines: 400 }); rec.problems = [...new Set((lg.problems?.lines || lg.problems || []).map(problemText))].slice(0, 8) } catch { rec.problems = [] } }
      }
    }
    write()
  }
  const finish = () => { write(); say(`report written: ${join(out, 'report.md')}`); process.exit(0) }
  process.on('SIGINT', finish); process.on('SIGTERM', finish)
  for (;;) {
    try { await tick() } catch (e) { note(`read failed: ${String(e.message).slice(0, 160)}`); say(`read failed: ${e.message}`); write() }
    if (flag('once') || Date.now() > until) return finish()
    await new Promise((r) => setTimeout(r, every))
  }
}
import { fileURLToPath } from 'node:url'
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
