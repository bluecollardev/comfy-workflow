<template>
  <BModal :model-value="ui.historyOpen" :title="$t('history.title')" size="xl" lazy ok-only :ok-title="$t('history.done')" ok-variant="outline-light" data-testid="history-modal" @update:model-value="ui.historyOpen = $event" @show="load()">
    <p class="text-body-secondary small">{{ $t('history.intro') }}</p>
    <div class="d-flex justify-content-end mb-2">
      <BDropdown size="sm" variant="outline-light" right data-testid="history-export" :disabled="exporting">
        <template #button-content><i class="fa-solid fa-file-export me-1"></i>{{ $t('history.export') }}</template>
        <BDropdownItem data-testid="history-export-json" @click="doExport('json', undefined)">{{ $t('history.exportJson') }}</BDropdownItem>
        <BDropdownItem data-testid="history-export-csv-events" @click="doExport('csv', 'events')">{{ $t('history.exportCsvEvents') }}</BDropdownItem>
        <BDropdownItem data-testid="history-export-csv-spend" @click="doExport('csv', 'spend')">{{ $t('history.exportCsvSpend') }}</BDropdownItem>
        <BDropdownItem data-testid="history-export-log-csv" @click="exportLog('csv')">{{ $t('history.exportLogCsv') }}</BDropdownItem>
        <BDropdownItem data-testid="history-export-log-pdf" @click="exportLog('pdf')">{{ $t('history.exportLogPdf') }}</BDropdownItem>
      </BDropdown>
    </div>
    <BAlert v-if="error" :model-value="true" variant="danger" class="mb-3" data-testid="history-error">{{ $t('history.loadError', { error }) }}</BAlert>
    <BTabs v-model:index="tabIndex" content-class="pt-3">
      <BTab :title="$t('history.tabActivity')" active data-testid="history-tab-activity">
        <ActivityPanel :active="tabIndex === 0" mode="live" />
      </BTab>
      <BTab :title="$t('history.tabHistory')" data-testid="history-tab-history">
        <ActivityPanel :active="tabIndex === 1" mode="history" />
      </BTab>

      <BTab :title="$t('history.tabJobs')" data-testid="history-tab-jobs">
        <div v-if="!jobEvents.length" class="text-body-secondary" data-testid="history-jobs-empty">{{ $t('history.noJobs') }}</div>
        <template v-else>
        <div class="d-flex flex-wrap align-items-center gap-2 mb-2" data-testid="history-jobs-filters">
          <BFormSelect v-model="jobKind" size="sm" class="w-auto" :aria-label="$t('history.filterKind')" :options="jobKindOptions" data-testid="history-jobs-kind" />
          <BFormSelect v-model="jobState" size="sm" class="w-auto" :aria-label="$t('history.filterState')" :options="[{ value: '', text: $t('history.anyState') }, { value: 'done', text: $t('history.stateDone') }, { value: 'failed', text: $t('history.stateFailed') }, { value: 'cancelled', text: $t('history.stateCancelled') }]" data-testid="history-jobs-state" />
          <BFormSelect v-model="jobVia" size="sm" class="w-auto" :aria-label="$t('history.filterVia')" :options="[{ value: '', text: $t('history.anyVia') }, { value: 'app', text: $t('history.viaApp') }, { value: 'mcp', text: $t('history.viaMcp') }]" data-testid="history-jobs-via" />
          <div class="input-group input-group-sm w-auto">
            <input v-model="jobText" type="text" class="form-control" :placeholder="$t('history.filterText')" :aria-label="$t('history.filterText')" data-testid="history-jobs-text" @keydown.esc="jobText = ''" />
            <button v-if="jobText" type="button" class="btn btn-outline-secondary" :title="$t('history.filterClear')" :aria-label="$t('history.filterClear')" data-testid="history-jobs-text-clear" @click="jobText = ''"><i class="fa-solid fa-xmark"></i></button>
          </div>
          <BFormCheckbox v-model="showConfig" switch class="small mb-0" data-testid="history-jobs-show-config">{{ $t('history.showConfig', { n: configCount }) }}</BFormCheckbox>
          <BButton v-if="jobsFiltered" size="sm" variant="outline-secondary" data-testid="history-jobs-clear" @click="clearJobFilters">{{ $t('history.clearFilters') }}</BButton>
          <span class="small text-body-secondary ms-auto" data-testid="history-jobs-count">{{ $t('history.filterCount', { n: shownJobs.length, of: jobEvents.length - (showConfig ? 0 : configCount) }) }}</span>
        </div>
        <div v-if="!shownJobs.length" class="text-body-secondary" data-testid="history-jobs-nomatch">{{ $t('history.noMatch') }}</div>
        <table v-else class="table table-sm align-middle" data-testid="history-jobs">
          <thead><tr><th>{{ $t('history.time') }}</th><th>{{ $t('history.jobKind') }}</th><th>{{ $t('history.what') }}</th><th>{{ $t('history.pod') }}</th><th>{{ $t('history.state') }}</th><th>{{ $t('history.size') }}</th><th>{{ $t('history.error') }}</th><th>{{ $t('history.via') }}</th></tr></thead>
          <tbody>
            <tr v-for="(e, i) in pagedJobs" :key="i" :data-testid="e.kind === 'change' ? 'history-change-row' : 'history-job-row'">
              <td class="text-nowrap">{{ when(e.ts) }}</td>
              <td v-if="e.kind === 'change'"><BBadge variant="warning" data-testid="history-change-area">{{ $t(`history.area_${e.area}`) }}</BBadge></td>
              <td v-else>{{ e.job }}</td>
              <td v-if="e.kind === 'change'" class="history-wrap"><span data-testid="history-change-action">{{ e.action }}</span> {{ e.what }}<BButton v-if="e.run_report" size="sm" variant="outline-light" class="ms-2 py-0" data-testid="history-view-report" @click="showReport('report', e.run_report.import_id)">{{ $t('history.viewReport') }}</BButton><BButton v-if="e.pod_run" size="sm" variant="outline-light" class="ms-2 py-0" data-testid="history-view-analysis" @click="showReport('analysis', e.pod_run.job_id)">{{ $t('history.viewAnalysis') }}</BButton><BButton v-if="e.batch_summary" size="sm" variant="outline-light" class="ms-2 py-0" data-testid="history-view-summary" @click="showReport('batch', e.batch_summary.batch_id)">{{ $t('history.viewSummary') }}</BButton><div v-if="e.detail" class="small text-body-secondary">{{ e.detail }}</div></td>
              <td v-else class="history-wrap">{{ e.what }}<BBadge v-if="isAuto(e.trigger)" variant="info" class="ms-1" data-testid="history-auto">{{ $t('history.autoBadge') }}</BBadge><div v-if="detailText(e.detail)" class="small text-body-secondary" data-testid="history-job-detail">{{ detailText(e.detail) }}</div></td>
              <td class="history-wrap">{{ e.pod_name || '' }}</td>
              <td><BBadge :variant="STATE[e.state] || 'secondary'" data-testid="history-state">{{ e.state }}</BBadge></td>
              <td class="text-nowrap">{{ e.files != null ? $t('history.files', { n: e.files }) : '' }}<span v-if="e.bytes != null"> · {{ size(e.bytes) }}</span></td>
              <td class="text-danger-emphasis history-wrap">{{ e.error || '' }}</td>
              <td><BBadge v-if="e.source === 'mcp'" variant="info" :title="viaTitle(e)" data-testid="history-via-mcp">{{ $t('history.viaMcp') }}</BBadge><span v-else class="text-body-secondary small" data-testid="history-via-app">{{ $t('history.viaApp') }}</span></td>
            </tr>
          </tbody>
        </table>
        <div v-if="shownJobs.length" class="d-flex flex-wrap align-items-center gap-2" data-testid="history-jobs-paging">
          <BFormSelect v-model.number="jobPageSize" size="sm" class="w-auto" :aria-label="$t('history.pageSize')" :options="[10, 25, 50, 100].map((n) => ({ value: n, text: $t('history.perPage', { n }) }))" data-testid="history-jobs-page-size" />
          <span class="small text-body-secondary" data-testid="history-jobs-range">{{ $t('history.range', { from: jobFrom, to: jobTo, of: shownJobs.length }) }}</span>
          <div class="btn-group btn-group-sm ms-auto" role="group">
            <BButton variant="outline-secondary" :disabled="jobPage <= 1" :aria-label="$t('history.firstPage')" data-testid="history-jobs-first" @click="jobPage = 1"><i class="fa-solid fa-angles-left"></i></BButton>
            <BButton variant="outline-secondary" :disabled="jobPage <= 1" :aria-label="$t('history.prevPage')" data-testid="history-jobs-prev" @click="jobPage--"><i class="fa-solid fa-angle-left"></i></BButton>
            <span class="btn btn-outline-secondary disabled" data-testid="history-jobs-page">{{ $t('history.pageOf', { n: jobPage, of: jobPages }) }}</span>
            <BButton variant="outline-secondary" :disabled="jobPage >= jobPages" :aria-label="$t('history.nextPage')" data-testid="history-jobs-next" @click="jobPage++"><i class="fa-solid fa-angle-right"></i></BButton>
            <BButton variant="outline-secondary" :disabled="jobPage >= jobPages" :aria-label="$t('history.lastPage')" data-testid="history-jobs-last" @click="jobPage = jobPages"><i class="fa-solid fa-angles-right"></i></BButton>
          </div>
        </div>
        </template>
      </BTab>
      <BTab :title="$t('history.tabReports')" data-testid="history-tab-reports">
        <RunReportsPane :active="ui.historyOpen && tabIndex === 3" :pick="reportPick" />
      </BTab>
    </BTabs>
  </BModal>
</template>

<script setup>
/**
 * HistoryModal — the Activity window: pods, runs, logs and spend (ActivityPanel) and the jobs and changes (the queue's history).
 * The first three come from the core's history store; the runs are read live from the chosen pod.
 */
import { t } from '../i18n'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import ActivityPanel from './ActivityPanel.vue'
import RunReportsPane from './RunReportsPane.vue'
import { useUiStore } from '../stores/ui'
import { historyAPI, onHistoryChange } from '../api/history'
import { saveTextFile, savePdfFile } from '../api/configio'
import { historyRows, toCsv, toHtml, stamp } from '../utils/logexport'
import { detailText, isAuto } from '../utils/syncs'
import { useToastStore } from '../stores/toast'

const ui = useUiStore()
const toast = useToastStore()
const STATE = { done: 'success', failed: 'danger', cancelled: 'secondary' }


const tabIndex = ref(0)
/** A History row's View Report / View Analysis: the Run Reports tab on that one. */
const reportPick = ref(null)
const showReport = (kind, id) => { reportPick.value = { kind, id }; tabIndex.value = 3 }
const events = ref([])
const spend = ref(null)
const loading = ref(false)
const error = ref('')
/** The filters of Jobs & Changes: kind (a job kind, a change area, or just jobs / changes), state (jobs only), where it came from, and a text found in what, pod, detail, error or tool. */
const jobKind = ref('')
const jobState = ref('')
const jobVia = ref('')
const jobText = ref('')
const jobKindOptions = computed(() => [{ value: '', text: t('history.anyKind') }, { value: 'jobs', text: t('history.kindJobs') }, { value: 'changes', text: t('history.kindChanges') }, ...['pull', 'sync', 'remove', 'run'].map((k) => ({ value: `job:${k}`, text: k })), ...['volume', 'configuration', 'import', 'adapter', 'mcp'].map((a) => ({ value: `area:${a}`, text: t(`history.area_${a}`) }))])
/** Configuration saves are frequent and rarely the point: hidden unless asked for (the switch, or the Configuration kind picked). Remembered. */
const showConfig = ref(localStorage.getItem('history.showConfig') === '1')
watch(showConfig, (v) => localStorage.setItem('history.showConfig', v ? '1' : '0'))
const configCount = computed(() => events.value.filter((e) => e.kind === 'change' && e.area === 'configuration').length)
const jobsFiltered = computed(() => !!(jobKind.value || jobState.value || jobVia.value || jobText.value.trim()))
const clearJobFilters = () => { jobKind.value = ''; jobState.value = ''; jobVia.value = ''; jobText.value = '' }
const shownJobs = computed(() => {
  const q = jobText.value.trim().toLowerCase()
  const k = jobKind.value
  return jobEvents.value.filter((e) => {
    if (e.kind === 'change' && e.area === 'configuration' && !showConfig.value && k !== 'area:configuration') return false
    if (k === 'jobs' && e.kind !== 'job') return false
    if (k === 'changes' && e.kind !== 'change') return false
    if (k.startsWith('job:') && !(e.kind === 'job' && e.job === k.slice(4))) return false
    if (k.startsWith('area:') && !(e.kind === 'change' && e.area === k.slice(5))) return false
    if (jobState.value && !(e.kind === 'job' && e.state === jobState.value)) return false   // a change has no state: a state filter is about jobs
    if (jobVia.value && (e.source || 'app') !== jobVia.value) return false
    return !q || [e.what, e.pod_name, e.detail, e.error, e.action, e.tool, e.job, e.area, e.approved_by].some((x) => x && String(x).toLowerCase().includes(q))
  })
})
const jobEvents = computed(() => events.value.filter((e) => e.kind === 'job' || e.kind === 'change').sort((a, b) => String(b.ts).localeCompare(String(a.ts))))
/** Paging of Jobs & Changes: the filtered list in pages (the size is remembered); a filter or a size change goes back to page 1, and a page past the end (the list shrank) comes back in range. */
const jobPageSize = ref([10, 25, 50, 100].includes(Number(localStorage.getItem('history.jobsPageSize'))) ? Number(localStorage.getItem('history.jobsPageSize')) : 100)
const jobPage = ref(1)
const jobPages = computed(() => Math.max(1, Math.ceil(shownJobs.value.length / jobPageSize.value)))
const pagedJobs = computed(() => shownJobs.value.slice((jobPage.value - 1) * jobPageSize.value, jobPage.value * jobPageSize.value))
const jobFrom = computed(() => (shownJobs.value.length ? (jobPage.value - 1) * jobPageSize.value + 1 : 0))
const jobTo = computed(() => Math.min(jobPage.value * jobPageSize.value, shownJobs.value.length))
watch([jobKind, jobState, jobVia, jobText, showConfig, jobPageSize], () => { jobPage.value = 1 })
watch(jobPageSize, (n) => localStorage.setItem('history.jobsPageSize', String(n)))
watch(jobPages, (n) => { if (jobPage.value > n) jobPage.value = n })

const msg = (e) => e?.response?.data?.detail || e?.message || String(e)
const viaTitle = (e) => (e.approved_by ? t('history.viaMcpTitle', { tool: e.tool || '?', who: e.approved_by }) : t('history.viaMcpNoApprover', { tool: e.tool || '?' }))
const short = (d) => { const j = typeof d === 'string' ? d : JSON.stringify(d ?? {}); return j.length > 160 ? `${j.slice(0, 160)}…` : j }
const when = (ts) => (ts ? new Date(ts).toLocaleString() : '')
const money = (n) => `$${Number(n || 0).toFixed(2)}`
const size = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : b >= 1024 ? `${(b / 1024).toFixed(1)} KB` : `${b} B`)

/** Updates by itself while the window is open: the app pushes each change (a poll where it cannot). The ComfyUI runs live on the pod, so that tab asks again every 5 seconds. */
let stopWatch = null
const live = () => { if (!stopWatch) stopWatch = onHistoryChange(() => load(true)) }
const unlive = () => { stopWatch?.(); stopWatch = null }
watch(() => ui.historyOpen, (open) => { if (open) live(); else unlive() }, { immediate: true })
onBeforeUnmount(() => { unlive() })
async function load(quiet = false) {
  if (!quiet) loading.value = true
  error.value = ''
  try {
    const [ev, sp] = await Promise.all([historyAPI.list(undefined, 500), historyAPI.spend()])
    events.value = ev || []; spend.value = sp
  } catch (e) { error.value = msg(e) } finally { loading.value = false }
}
const exporting = ref(false)
async function doExport(format, what) {
  exporting.value = true; error.value = ''
  try { const f = await historyAPI.export(format, what); await saveTextFile(f.name, f.text) } catch (e) { error.value = msg(e) } finally { exporting.value = false }
}
/** The events shown, as one log table: CSV or PDF. */
async function exportLog(format) {
  exporting.value = true; error.value = ''
  try {
    const rows = historyRows(events.value), name = `history-log-${stamp()}.${format}`
    if (format === 'csv') await saveTextFile(name, toCsv(rows)); else await savePdfFile(name, toHtml('History log', rows))
  } catch (e) { error.value = msg(e) } finally { exporting.value = false }
}
</script>

<style scoped>
.history-mono { font-family: var(--bs-font-monospace); }
.history-run-row { cursor: pointer; }
/* Free text (names, what, errors, file names) wraps at any point instead of pushing the table wider than the window. */
.history-wrap { white-space: normal; overflow-wrap: anywhere; word-break: break-word; min-width: 7rem; max-width: 26rem; }
</style>
