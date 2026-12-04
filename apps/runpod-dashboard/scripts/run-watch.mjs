#!/usr/bin/env node
// Watch the pods of a run and write down what happened on them, as a file: a thin CLI over core.runwatch (libs/core/src/runwatch.ts, ADR-080), in its OBSERVING mode.
// Which pods appear, start, stop or go, and for every ComfyUI run on a running pod: its workflow, whether it SUCCEEDED or FAILED, how long it took, what it wrote, and (for a
// failure) the node, the message, the missing models and what to do. Pods are logged whoever started them (the app, an MCP client or Binc's machine on the same RunPod account);
// --match narrows it to pods whose name contains a text. A stopped pod's ComfyUI history is gone, so the watch reads each running pod every tick and keeps what it saw.
// Read-only: it lists pods and reads ComfyUI's /history, /queue and log; it starts, stops and deletes nothing, and spends nothing. It writes NOTHING to the app's History, saved logs
// or run-watch.json (the app's own run watch does that), so it can run beside the app without recording a run twice.
//   node scripts/run-watch.mjs [--every 60] [--match nf-4k-v18] [--out DIR] [--hours 12] [--once]     (or ./start.sh run-watch ...)
// Writes, in --out (default ~/.config/runpod-pod-manager/run-reports/<start time>/):
//   report.md     the report, rewritten every tick: summary, pods, every run with its outcome, the failures in full
//   events.jsonl  one line per change, appended: pod_new, pod_status, pod_gone, run_new, run_status
// Ctrl-C writes the report one last time. The RunPod key is RUNPOD_API_KEY or the app's settings file.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The options of a command line, with their defaults (every seconds is at least 15). Pure. */
export function parseArgs(argv, now = new Date()) {
  const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d }
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return {
    every_s: Math.max(15, Number(arg('every', 60)) || 60), hours: Number(arg('hours', 12)) || 12, match: arg('match', ''), once: argv.includes('--once'),
    out: arg('out', join(homedir(), '.config', 'runpod-pod-manager', 'run-reports', stamp)),
  }
}

async function main() {
  const o = parseArgs(process.argv.slice(2))
  const core = await import(new URL('../libs/core/dist/index.js', import.meta.url).href)
  if (!process.env.RUNPOD_API_KEY) { const k = core.settings.lookup('RUNPOD_API_KEY'); if (k) process.env.RUNPOD_API_KEY = k }
  if (!process.env.RUNPOD_API_KEY) { console.error('RUNPOD_API_KEY not set: export it or save it in the app\'s Settings'); process.exit(2) }
  mkdirSync(o.out, { recursive: true })
  const say = (s) => console.log(`${new Date().toTimeString().slice(0, 8)} ${s}`)
  const SAY = {
    pod_new: (d) => `new pod ${d.name} (${d.status})`, pod_status: (d) => `${d.name}: ${d.from} -> ${d.to}`, pod_gone: (d) => `${d.name}: gone`,
    run_new: (d) => `run ${d.workflow || d.prompt_id} ${d.status}`, run_status: (d) => `run ${d.workflow || d.prompt_id} ${d.from} -> ${d.to}`,
  }
  core.runwatch.observe({
    match: o.match,
    onEvent: (type, d) => { appendFileSync(join(o.out, 'events.jsonl'), JSON.stringify({ at: new Date().toISOString(), type, ...d }) + '\n'); say(SAY[type]?.(d) ?? type) },
  })
  const write = () => writeFileSync(join(o.out, 'report.md'), core.runwatch.report())
  say(`watching ${o.match ? `pods matching "${o.match}"` : 'every pod'}; report: ${join(o.out, 'report.md')}`)
  const until = Date.now() + o.hours * 3600_000
  const finish = () => { write(); say(`report written: ${join(o.out, 'report.md')}`); process.exit(0) }
  process.on('SIGINT', finish); process.on('SIGTERM', finish)
  for (;;) {
    try { await core.runwatch.tick() } catch (e) { say(`read failed: ${e.message}`) }
    write()
    if (o.once || Date.now() > until) return finish()
    await new Promise((r) => setTimeout(r, o.every_s * 1000))
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
