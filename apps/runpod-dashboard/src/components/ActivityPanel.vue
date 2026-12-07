<template>
  <!-- One view of pods and their runs (docs/ADR-080): pick pods, one stream of their logs and the History's lines (pod events, runs that succeeded or failed), live or from what was saved, with a search. -->
  <div :data-testid="mode === 'live' ? 'activity-modal' : 'activity-history'">
    <div v-if="spend" class="d-flex flex-wrap align-items-baseline gap-3 mb-3" data-testid="activity-spend">
      <span class="text-body-secondary">{{ $t('history.total') }}</span>
      <span class="fs-4 fw-semibold" data-testid="activity-spend-total">{{ money(spend.total) }}</span>
      <span class="text-body-secondary small">{{ $t('activity.today') }} <strong data-testid="activity-spend-today">{{ money(todayCost) }}</strong></span>
      <BBadge :variant="spend.running_now ? 'success' : 'secondary'" data-testid="activity-spend-running">{{ spend.running_now ? $t('history.runningNow', { n: spend.running_now }) : $t('history.noneRunning') }}</BBadge>
      <details class="ms-auto small" data-testid="activity-spend-days"><summary class="text-body-secondary">{{ $t('history.byDay') }}</summary>
        <table class="table table-sm mb-1"><tbody><tr v-for="d in spend.by_day.slice(0, 14)" :key="d.day" data-testid="activity-spend-day"><td>{{ d.day }}</td><td class="text-end">{{ money(d.cost) }}</td></tr></tbody></table>
        <span class="text-body-secondary">{{ spend.note }}</span>
      </details>
    </div>
    <div class="d-flex flex-column flex-md-row activity-body">
      <aside class="activity-pods border-end p-3" data-testid="activity-pods">
        <div class="d-flex align-items-center gap-1 mb-2 flex-wrap">
          <strong class="me-auto">{{ $t('activity.pods') }}</strong>
          <BButton size="sm" variant="outline-light" class="py-0" data-testid="activity-pick-all" @click="pick(allIds)">{{ $t('activity.all') }}</BButton>
          <BButton size="sm" variant="outline-light" class="py-0" data-testid="activity-pick-running" @click="pick(runningIds)">{{ $t('activity.running') }}</BButton>
          <BButton size="sm" variant="outline-light" class="py-0" data-testid="activity-pick-none" @click="pick([])">{{ $t('activity.none') }}</BButton>
        </div>
        <label v-for="p in listed" :key="p.id" class="activity-pod d-flex align-items-start gap-2 py-1" :data-testid="`activity-pod`" :data-pod="p.id">
          <input type="checkbox" class="form-check-input mt-1 flex-shrink-0" :checked="selected.has(p.id)" data-testid="activity-pod-check" @change="toggle(p.id)" />
          <span class="chip-dot flex-shrink-0 mt-1" :style="{ background: colorOf(p.id) }"></span>
          <span class="min-w-0">
            <span class="d-block text-truncate" :title="p.name">{{ p.name }}</span>
            <span class="small text-body-secondary"><span class="status-dot-sm" :class="`bg-${p.status === 'running' ? 'success' : p.status === 'stopped' ? 'danger' : 'warning'}`"></span> {{ p.status }}<template v-if="p.gpu"> · {{ p.gpu }}</template></span>
            <span v-if="only" class="d-block small text-body-secondary font-monospace" data-testid="activity-pod-lines">{{ p.id }}<template v-if="linesOf(p.id) !== null"> · {{ $t('activity.podLines', { n: linesOf(p.id) }) }}</template></span>
            <span v-if="costOf(p.id)" class="d-block small text-body-secondary" data-testid="activity-pod-cost">{{ money(costOf(p.id)) }}</span>
            <span v-if="runsOf(p.id).ok || runsOf(p.id).bad" class="d-block small" data-testid="activity-pod-runs"><span class="text-success">✓ {{ runsOf(p.id).ok }}</span> <span :class="runsOf(p.id).bad ? 'text-danger fw-semibold' : 'text-body-secondary'">✗ {{ runsOf(p.id).bad }}</span></span>
          </span>
        </label>
        <div v-if="!listed.length" class="small text-body-secondary">{{ $t('dashboard.noPods') }}</div>
      </aside>
      <section class="activity-main flex-grow-1 p-3 min-w-0">
        <div class="d-flex flex-wrap align-items-center gap-2 mb-2" data-testid="activity-toolbar">
          <BFormCheckbox v-if="mode === 'history'" :model-value="watch.enabled" switch class="mb-0 me-2" :title="$t('activity.watchRunsTitle')" data-testid="activity-watch-runs" @update:model-value="setWatch">{{ $t('activity.watchRuns') }}</BFormCheckbox>
          <BFormSelect v-model="level" size="sm" class="w-auto" :aria-label="$t('activity.levelAll')" data-testid="activity-level" :options="[{ value: 'all', text: $t('activity.levelAll') }, { value: 'warnings', text: $t('activity.levelWarnings') }, { value: 'errors', text: $t('activity.levelErrors') }]" />
          <BFormSelect v-if="mode === 'history'" v-model="since" size="sm" class="w-auto" :aria-label="$t('activity.since')" data-testid="activity-since" :options="[{ value: '', text: $t('activity.sinceAny') }, { value: '1h', text: $t('activity.since1h') }, { value: '24h', text: $t('activity.since24h') }, { value: '7d', text: $t('activity.since7d') }]" />
          <div class="input-group input-group-sm w-auto flex-grow-1" style="max-width: 24rem">
            <span class="input-group-text"><i class="fa-solid fa-magnifying-glass"></i></span>
            <input v-model="text" type="text" class="form-control" :placeholder="$t('activity.search')" :aria-label="$t('activity.search')" data-testid="activity-search" @keydown.esc="text = ''" />
            <button v-if="text" type="button" class="btn btn-outline-secondary" :title="$t('activity.searchClear')" :aria-label="$t('activity.searchClear')" data-testid="activity-search-clear" @click="text = ''"><i class="fa-solid fa-xmark"></i></button>
          </div>
          <label class="d-inline-flex align-items-center gap-1 text-body-secondary mb-0 small" :title="$t('activity.keepLogsTitle')">
            <BFormSelect :model-value="watch.log_every_s ?? 180" size="sm" class="w-auto" data-testid="activity-keep-logs" :options="keepOptions" @update:model-value="setKeep" />
          </label>
          <BButton v-if="mode === 'history'" size="sm" variant="outline-light" class="ms-auto" data-testid="activity-refresh" @click="load"><i class="fa-solid fa-rotate me-1"></i>{{ $t('activity.refresh') }}</BButton>
          <BButton size="sm" variant="outline-light" :class="{ 'ms-auto': mode === 'live' }" :disabled="!entries.length" data-testid="activity-export" @click="exportText"><i class="fa-solid fa-file-export me-1"></i>{{ $t('activity.export') }}</BButton>
        </div>
        <div class="d-flex flex-wrap align-items-center gap-3 mb-2 small" data-testid="activity-watch">
          <template v-if="mode === 'live'">
            <BFormCheckbox v-model="follow" switch class="small mb-0" data-testid="activity-follow">{{ $t('activity.follow') }}</BFormCheckbox>
          </template>
          <BFormCheckbox v-if="mode === 'live'" :model-value="watch.enabled" switch class="mb-0" :title="$t('activity.watchRunsTitle')" data-testid="activity-watch-runs" @update:model-value="setWatch">{{ $t('activity.watchRuns') }}</BFormCheckbox>
          <BButton v-if="mode === 'live'" size="sm" :variant="paused ? 'warning' : 'outline-light'" class="ms-auto" data-testid="activity-pause" @click="paused = !paused"><i class="fa-solid me-1" :class="paused ? 'fa-play' : 'fa-pause'"></i>{{ paused ? $t('activity.resume') : $t('activity.pause') }}</BButton>
        </div>
        <div data-testid="activity-totals" class="d-flex flex-wrap align-items-baseline gap-2 mb-2 small">
          <span class="text-success" data-testid="activity-total-ok">{{ $t('activity.succeeded', { n: watch.totals.succeeded }) }}</span>
          <span :class="watch.totals.failed ? 'text-danger fw-semibold' : 'text-body-secondary'" data-testid="activity-total-failed">{{ $t('activity.failedN', { n: watch.totals.failed }) }}</span>
          <span class="text-body-secondary" data-testid="activity-count">· {{ $t('activity.count', { n: entries.length, total }) }}<template v-if="truncated"> · {{ $t('activity.truncated', { n: entries.length }) }}</template></span>
        </div>
        <div v-if="error" class="alert alert-danger small py-2" data-testid="activity-error">{{ error }}</div>
        <div v-if="noRuns" class="small text-body-secondary mb-1" data-testid="activity-no-runs">{{ $t('activity.noRuns') }}</div>
        <div v-for="p in notedPods" :key="p.id" class="small text-body-secondary" :title="$t('activity.noteTitle')" data-testid="activity-pod-note"><span class="chip-dot me-1" :style="{ background: colorOf(p.id) }"></span>{{ p.name }}: {{ p.note }}</div>
        <details v-if="summary.length" class="mb-2 small" open data-testid="activity-summary">
          <summary class="fw-semibold">{{ $t('activity.summary', { errors: summaryTotals.error, warnings: summaryTotals.warning }) }}</summary>
          <table class="table table-sm mb-1 align-middle"><tbody>
            <tr v-for="r in summary" :key="r.key" data-testid="activity-summary-row" :data-level="r.level" role="button" :title="$t('activity.summaryFind')" @click="text = r.find">
              <td class="text-nowrap"><span class="badge" :class="r.level === 'error' ? 'text-bg-danger' : 'text-bg-warning'">{{ r.n }}×</span></td>
              <td class="text-nowrap text-body-secondary">{{ $t('activity.onPods', { n: r.pods }, r.pods) }}</td>
              <td class="font-monospace activity-text">{{ r.text }}</td>
            </tr>
          </tbody></table>
        </details>
        <div v-if="loading && !entries.length && selected.size" class="text-body-secondary py-5 text-center" data-testid="activity-loading"><BSpinner class="me-2" />{{ $t('activity.loading') }}</div>
        <div v-else-if="!selected.size" class="text-body-secondary py-4 text-center" data-testid="activity-pick">{{ $t('activity.pickPods') }}</div>
        <div v-else-if="!entries.length" class="text-body-secondary py-4 text-center" data-testid="activity-empty">{{ text || level !== 'all' ? $t('activity.noMatch') : $t('activity.empty') }}</div>
        <div v-else ref="scroller" class="activity-stream font-monospace small" data-testid="activity-stream">
          <template v-for="(e, i) in rows" :key="e.roll ? e.key : i">
          <div v-if="e.roll" class="activity-line d-flex gap-2" data-testid="activity-layers">
            <span class="text-body-secondary text-nowrap">{{ when(e.items[0].ts) }}</span>
            <span class="chip text-nowrap" :style="{ borderColor: colorOf(e.pod), color: colorOf(e.pod) }" :title="e.pod">{{ e.items[0].pod_name }}</span>
            <button type="button" class="btn btn-link btn-sm p-0 text-start font-monospace" data-testid="activity-layers-toggle" :aria-expanded="openRolls.has(e.key)" @click="toggleRoll(e.key)"><i class="fa-solid me-1" :class="openRolls.has(e.key) ? 'fa-chevron-down' : 'fa-chevron-right'"></i>{{ $t('activity.layers', { layers: e.layers, done: e.done, n: e.items.length }) }}</button>
          </div>
          <div v-if="e.roll && openRolls.has(e.key)" class="ps-4 text-body-secondary" data-testid="activity-layers-lines"><div v-for="(x, k) in e.items" :key="k">{{ when(x.ts) }} {{ x.text }}</div></div>
          <div v-else-if="!e.roll" class="activity-line d-flex gap-2" :class="`lv-${e.level}`" data-testid="activity-line" :data-level="e.level" :data-source="e.source" :data-state="e.state || ''">
            <span class="text-body-secondary text-nowrap">{{ when(e.ts) }}</span>
            <span class="chip text-nowrap" :style="{ borderColor: colorOf(e.pod_id), color: colorOf(e.pod_id) }" :title="e.pod_id">{{ e.pod_name }}</span>
            <span v-if="e.source === 'event'" class="badge text-nowrap" :class="e.state === 'failed' ? 'text-bg-danger' : e.state === 'done' ? 'text-bg-success' : 'text-bg-secondary'" data-testid="activity-event">{{ e.state === 'done' ? '✓' : e.state === 'failed' ? '✗' : '•' }} {{ e.what }}</span>
            <span v-else class="text-body-secondary text-nowrap">{{ e.source }}</span>
            <span class="activity-text"><template v-for="(part, k) in highlight(e.text)" :key="k"><mark v-if="part.hit">{{ part.t }}</mark><template v-else>{{ part.t }}</template></template></span>
          </div>
          </template>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup>
/** The Activity window: pods and runs in one view. Left: every pod with a checkbox (and its run counts while the run watch is on). Right: one stream, oldest first, of the chosen pods' lines
 *  (RunPod container and ComfyUI logs) and the History's lines for them (pod started or stopped, a run that succeeded or failed); Live follows the newest, History reads what was saved, both
 *  with a level filter and a search that marks what it finds. */
import { computed, nextTick, onBeforeUnmount, ref, watch as vwatch } from 'vue'
import { podlogsAPI } from '../api/podlogs'
import { runwatchAPI } from '../api/runwatch'
import { saveTextFile } from '../api/configio'
import { errorText } from '../stores/toast'
import { useUiStore } from '../stores/ui'
import { usePodsStore } from '../stores/pods'
import { t } from '../i18n'
import { historyAPI } from '../api/history'
import { rollLayers } from '../utils/rolllayers'

const props = defineProps({ active: { type: Boolean, default: true }, mode: { type: String, default: 'live' }, only: { type: Array, default: null } })   // one panel per tab: Live logs, or the History (saved logs and events)

const ui = useUiStore(), pods = usePodsStore()
const open = computed(() => (!!props.only || ui.historyOpen) && props.active)   // `only`: a group's own window (a stack's Logs), open whenever it is mounted
const listed = computed(() => (props.only ? pods.pods.filter((p) => props.only.includes(p.id)) : pods.pods))
const KEY = 'runpod-manager.activity-pods'
const selected = ref(new Set(props.only || (() => { try { return JSON.parse(localStorage.getItem(KEY) || '[]') } catch { return [] } })()))
const mode = computed(() => props.mode)
const level = ref('all'), text = ref(''), since = ref(''), paused = ref(false), follow = ref(true)
const loading = ref(false)
const spend = ref(null)
const money = (n) => `$${Number(n || 0).toFixed(2)}`
const costOf = (id) => Math.round((spend.value?.sessions || []).filter((x) => x.pod_id === id).reduce((a, x) => a + x.cost, 0) * 100) / 100
const todayCost = computed(() => (spend.value?.by_day || []).find((d) => d.day === new Date().toISOString().slice(0, 10))?.cost || 0)
/** What is shown follows the search and the level AT ONCE, from the lines already read; the exact answer (all the pods' lines, not only the newest 1000) arrives behind it and replaces it. */
const got = ref([]), gotKey = ref(''), base = ref(null)   // base: the last read with no filter
const filterKey = () => `${level.value}|${text.value.trim().toLowerCase()}`
const localFilter = (list) => {
  const q = text.value.trim().toLowerCase()
  return list.filter((e) => (level.value === 'errors' ? e.level === 'error' : level.value === 'warnings' ? e.level !== 'info' : true) && (!q || String(e.text).toLowerCase().includes(q) || String(e.pod_name).toLowerCase().includes(q)))
}
const entries = computed(() => (gotKey.value === `${level.value}|${text.value.trim().toLowerCase()}` ? got.value : base.value ? localFilter(base.value) : got.value))
const podNotes = ref([]), total = ref(0)
const truncated = ref(false), error = ref('')
const scroller = ref(null)
/** The screen's rows: the image pull's layer lines as one row each (all of them while searching or filtering, so a match is never hidden). */
const rows = computed(() => (text.value.trim() || level.value !== 'all' ? entries.value : rollLayers(entries.value, (e) => (e.source === 'event' ? '' : e.text), (e) => e.pod_id)))
const openRolls = ref(new Set())
const toggleRoll = (key) => { const n = new Set(openRolls.value); n.has(key) ? n.delete(key) : n.add(key); openRolls.value = n }
const watch = ref({ enabled: false, every_s: 60, totals: { succeeded: 0, failed: 0, running: 0 }, runs: [] })
const allIds = computed(() => listed.value.map((p) => p.id)), runningIds = computed(() => listed.value.filter((p) => p.status === 'running').map((p) => p.id))
const notedPods = computed(() => podNotes.value.filter((p) => p.note && selected.value.has(p.id) && !/is not running|could not be read/.test(p.note)))
const noRuns = computed(() => selected.value.size > 0 && !loading.value && !entries.value.some((e) => e.source === 'event' && e.what === 'run') && !watch.value.runs.some((r) => selected.value.has(r.pod_id)))
const PALETTE = ['#4dabf7', '#ffa94d', '#69db7c', '#f783ac', '#b197fc', '#ffd43b', '#3bc9db', '#ff8787']
const colorOf = (id) => PALETTE[Math.max(0, allIds.value.indexOf(id)) % PALETTE.length]
/** Warnings and errors grouped: the same message (numbers and ids ignored) on any number of pods is one row, most frequent first. A click searches for it. */
const clean = (x) => String(x).replace(/\x1b\[[0-9;]*m/g, '')
/** A traceback's frames, its caret lines and its linking sentences belong to the error above them: they are not rows of their own (the line that names the exception stays). */
/** The same line comes from the container log (`[container] [ERROR] …` once saved) and from ComfyUI's own log: one row, not two. */
const SOURCE_TAG = /^\[(container|stdout|stderr|system)\]\s*/
const TRACE = /^(\[(container|stdout|stderr|system)\]\s*)?(\[(ERROR|WARNING|INFO)\]\s*)?(Traceback \(most recent call last\)|\s*File ".*", line \d+|The above exception was|During handling of the above|\s*\^+\s*$|\s{2,}\S)/
const summary = computed(() => {
  const g = new Map()
  for (const e of entries.value) {
    if (e.source === 'event' || (e.level !== 'error' && e.level !== 'warning')) continue
    if (TRACE.test(clean(e.text))) continue
    const text = clean(e.text).replace(SOURCE_TAG, '').trim(), key = `${e.level}|${text.replace(/^\[(ERROR|WARNING|INFO)\]\s*/, '').replace(/[0-9a-f]{8,}|\d+/g, '#')}`
    const r = g.get(key) || { key, level: e.level, text, find: text.slice(0, 60), n: 0, ids: new Set() }
    r.n++; r.ids.add(e.pod_id); g.set(key, r)
  }
  return [...g.values()].map((r) => ({ ...r, pods: r.ids.size })).sort((a, b) => (a.level === b.level ? b.n - a.n : a.level === 'error' ? -1 : 1)).slice(0, 12)
})
const summaryTotals = computed(() => entries.value.reduce((a, e) => { if (e.source !== 'event' && (e.level === 'error' || e.level === 'warning') && !TRACE.test(clean(e.text))) a[e.level]++; return a }, { error: 0, warning: 0 }))
const linesOf = (id) => { const p = podNotes.value.find((x) => x.id === id); return p ? (p.live || 0) + (p.saved || 0) : null }
const runsOf = (id) => { const rs = watch.value.runs.filter((r) => r.pod_id === id); return { ok: rs.filter((r) => r.status === 'success').length, bad: rs.filter((r) => r.status === 'error').length } }
let stored = localStorage.getItem(KEY) !== null
const reread = () => { if (props.only) return; try { const v = localStorage.getItem(KEY); if (v !== null) selected.value = new Set(JSON.parse(v)) } catch { /* keep what is picked */ } }   // the Live and History tabs share the pick
const keep = () => { if (props.only) return; try { localStorage.setItem(KEY, JSON.stringify([...selected.value])) } catch { /* storage blocked */ } }
const pick = (ids) => { selected.value = new Set(ids); stored = true; keep() }
vwatch(() => pods.pods.length, () => { if (!props.only && !stored && runningIds.value.length) { selected.value = new Set(runningIds.value); stored = true } }, { immediate: true })
const toggle = (id) => { const n = new Set(selected.value); n.has(id) ? n.delete(id) : n.add(id); selected.value = n; stored = true; keep() }
const when = (ts) => { if (!ts) return ''; const d = new Date(ts); return Number.isNaN(+d) ? ts : mode.value === 'history' ? `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${d.toTimeString().slice(0, 8)}` : d.toTimeString().slice(0, 8) }
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function highlight(s) { const q = text.value.trim(); if (!q) return [{ t: s, hit: false }]; return s.split(new RegExp(`(${esc(q)})`, 'i')).filter((x) => x !== '').map((x) => ({ t: x, hit: x.toLowerCase() === q.toLowerCase() })) }
const sinceIso = () => (since.value ? new Date(Date.now() - { '1h': 3600e3, '24h': 86400e3, '7d': 7 * 86400e3 }[since.value]).toISOString() : undefined)

let busy = false, again = false
async function load() {
  const picked = [...selected.value].filter((id) => allIds.value.includes(id)), ids = picked.slice(0, 100)   // the core reads at most 100 pods at once (8 at a time)
  if (!ids.length) { got.value = []; base.value = null; gotKey.value = filterKey(); total.value = 0; podNotes.value = []; return }
  if (busy) { again = true; return }   // a change (the search cleared, a filter) made while a read is out is read again when it ends, never dropped
  busy = true; loading.value = true
  try {
    const key = filterKey()
    const r = await podlogsAPI.merged({ pod_ids: ids, level: level.value, text: text.value.trim() || undefined, mode: mode.value, ...(mode.value === 'history' ? { since: sinceIso() } : {}), lines: 1000 })
    got.value = r.entries || []; gotKey.value = key; if (key === 'all|') base.value = got.value; podNotes.value = r.pods || []; total.value = r.total ?? got.value.length; truncated.value = !!r.truncated; error.value = picked.length > ids.length ? t('activity.tooManyPods', { n: ids.length, all: picked.length }) : ''
    if (mode.value === 'live' && follow.value) { await nextTick(); if (scroller.value) scroller.value.scrollTop = scroller.value.scrollHeight }
  } catch (e) { error.value = t('activity.readFailed', { why: errorText(e) }) } finally { busy = false; loading.value = false; if (again) { again = false; void load() } }
}
async function loadWatch() { watch.value = await runwatchAPI.status(); try { spend.value = await historyAPI.spend() } catch { /* the lines still show */ } }
const keepOptions = computed(() => [{ value: 60, text: t('activity.every', { n: 1 }) }, { value: 180, text: t('activity.every', { n: 3 }) }, { value: 600, text: t('activity.every', { n: 10 }) }, { value: 1800, text: t('activity.every', { n: 30 }) }, { value: 0, text: t('activity.never') }])
async function setKeep(v) { try { watch.value = await runwatchAPI.start({ log_every_s: Number(v) }) } catch (e) { error.value = errorText(e) } }
async function setWatch(on) { try { watch.value = on ? await runwatchAPI.start({}) : await runwatchAPI.stop() } catch (e) { error.value = errorText(e) } }
async function exportText() {
  const lines = entries.value.map((e) => `${e.ts || ''}\t${e.pod_name}\t${e.source === 'event' ? e.what : e.source}\t${e.level}\t${e.text}`)
  try { await saveTextFile(`activity-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.log`, lines.join('\n') + '\n') } catch (e) { error.value = errorText(e) }
}
let timer = null, debounce = null
// the next read is asked 4 s after the last one ENDED (a slow read never piles up behind itself)
const tickLive = async () => { if (open.value && mode.value === 'live' && !paused.value) await load(); if (open.value) { loadWatch(); timer = setTimeout(tickLive, 4000) } }
vwatch(open, (o) => { clearTimeout(timer); if (o) { reread(); loadWatch(); timer = setTimeout(tickLive, 0) } }, { immediate: true })
vwatch([selected, mode, since], () => { base.value = null; if (open.value) load() })
vwatch(level, () => { if (open.value) load() })
vwatch(text, (v) => { clearTimeout(debounce); debounce = setTimeout(() => { if (open.value) load() }, v ? 300 : 0) })   // clearing is read at once
onBeforeUnmount(() => { clearTimeout(timer); clearTimeout(debounce) })
</script>

<style scoped>
.activity-body { min-height: 60vh; }
.activity-pods { flex: 0 0 18rem; max-height: 75vh; overflow-y: auto; }
.activity-pod { cursor: pointer; margin: 0; }
.chip-dot { width: 0.7rem; height: 0.7rem; border-radius: 50%; display: inline-block; }
.status-dot-sm { width: 0.5rem; height: 0.5rem; border-radius: 50%; display: inline-block; }
.activity-stream { max-height: 62vh; overflow: auto; background: var(--bs-body-bg); border: 1px solid var(--bs-border-color); border-radius: 0.4rem; padding: 0.4rem 0.6rem; }
.activity-line { padding: 0.05rem 0; align-items: baseline; }
.activity-text { white-space: pre-wrap; word-break: break-word; min-width: 0; }
.lv-error .activity-text { color: var(--bs-danger-text-emphasis, #ea868f); }
.lv-warning .activity-text { color: var(--bs-warning-text-emphasis, #ffda6a); }
.chip { border: 1px solid; border-radius: 0.6rem; padding: 0 0.4rem; max-width: 12rem; overflow: hidden; text-overflow: ellipsis; }
mark { background: #ffd43b; color: #000; padding: 0 0.1rem; border-radius: 0.15rem; }
</style>
