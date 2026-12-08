<template>
  <div data-testid="run-view">
    <div v-if="error" class="alert alert-danger small py-2" data-testid="run-view-error">{{ error }}</div>
    <div v-if="loading" class="text-body-secondary py-3 text-center"><BSpinner small /></div>

    <!-- the analysis of a pod run: the document as it is written -->
    <template v-else-if="doc">
      <div class="d-flex align-items-center gap-2 mb-2 flex-wrap">
        <span v-if="doc.path" class="small text-body-secondary text-break me-auto" data-testid="run-view-path">{{ $t('runReports.path', { path: doc.path }) }}</span>
        <BButton size="sm" variant="outline-light" class="ms-auto" data-testid="run-view-export" @click="exportDoc"><i class="fa-solid fa-file-export me-1"></i>{{ $t('runReports.export') }}</BButton>
        <BButton v-if="kind === 'batch'" size="sm" variant="outline-light" :disabled="sending" data-testid="run-view-send" @click="send"><BSpinner v-if="sending" small class="me-1" /><i v-else class="fa-brands fa-slack me-1"></i>{{ $t('runReports.send') }}</BButton>
      </div>
      <div v-if="sent" class="small text-success mb-1" data-testid="run-view-sent">{{ $t('runReports.sent', { destination: sent }) }}</div>
      <div v-if="kind === 'batch'" class="mb-2" data-testid="run-view-batch-shots">
        <div v-for="s in doc.shots" :key="`${s.round}/${s.shot}`" class="d-flex align-items-center gap-2 small mb-1" data-testid="run-view-batch-shot" :data-outcome="s.outcome">
          <span class="font-monospace">{{ doc.rounds.length > 1 ? `${s.round} · ${s.shot}` : s.shot }}</span>
          <BBadge :variant="OUTCOME[s.outcome]">{{ $t(`runReports.outcomes.${s.outcome}`) }}</BBadge>
          <BButton v-if="s.job_id" size="sm" variant="outline-light" class="py-0" data-testid="run-view-pod-report" @click="pod = s.job_id">{{ $t('history.viewAnalysis') }}</BButton>
          <span v-else class="text-body-secondary">{{ $t('runReports.noPodReport') }}</span>
        </div>
        <div v-if="pod" class="border rounded p-2 mt-2" data-testid="run-view-pod-panel">
          <BButton size="sm" variant="outline-light" class="mb-2" data-testid="run-view-pod-close" @click="pod = ''">{{ $t('runReports.hidePodReport') }}</BButton>
          <RunReportView :key="pod" kind="analysis" :id="pod" />
        </div>
      </div>
      <pre class="run-doc small border rounded p-2 mb-0" data-testid="run-view-doc">{{ doc.text }}</pre>
    </template>

    <!-- the report of a round run -->
    <template v-else-if="report">
      <div class="d-flex align-items-baseline gap-2 flex-wrap mb-1">
        <strong class="font-monospace" data-testid="run-view-round">{{ report.round }}</strong>
        <BBadge :variant="report.state === 'finished' ? 'secondary' : report.state === 'cancelled' ? 'dark' : 'primary'">{{ $t(`runReports.state.${report.state}`) }}</BBadge>
        <span class="small text-body-secondary">{{ $t('runReports.approvedBy', { who: report.approved_by || $t('runReports.unknown') }) }}</span>
        <BButton size="sm" variant="outline-light" class="ms-auto" :disabled="sending" data-testid="run-view-send" @click="send"><BSpinner v-if="sending" small class="me-1" /><i v-else class="fa-brands fa-slack me-1"></i>{{ $t('runReports.send') }}</BButton>
      </div>
      <div v-if="sent" class="small text-success mb-1" data-testid="run-view-sent">{{ $t('runReports.sent', { destination: sent }) }}</div>
      <div class="small text-body-secondary" data-testid="run-view-facts">
        <div>{{ when(report.created_at) }} · {{ $t('runReports.took', { wall: report.minutes.wall, busy: report.minutes.busy }) }}</div>
        <div v-if="report.pull">{{ $t('runReports.pull', { state: [report.pull.state, report.pull.detail, report.pull.reason].filter(Boolean).join(', ') }) }}</div>
        <div data-testid="run-view-pods">{{ $t('runReports.pods', { names: report.pods.map((p) => (p.gpu ? `${p.name} (${p.gpu})` : p.name)).join(', ') || $t('runReports.none') }) }}</div>
        <div data-testid="run-view-cost">{{ $t('runReports.cost', { runs: money(report.cost.runs_usd), pods: money(report.cost.pods_usd), estimate: money(report.cost.estimate_usd) }) }}</div>
      </div>
      <div v-if="!report.shots.length" class="small mt-2">{{ $t('runReports.noShots') }}</div>
      <table v-else class="table table-sm align-middle mt-2 mb-0" data-testid="run-view-shots">
        <thead><tr><th>{{ $t('runReports.shot') }}</th><th>{{ $t('runReports.outcome') }}</th><th>{{ $t('runReports.reason') }}</th><th>{{ $t('runReports.files') }}</th><th>{{ $t('runReports.minutes') }}</th><th>{{ $t('runReports.pod') }}</th></tr></thead>
        <tbody>
          <tr v-for="s in report.shots" :key="s.shot" data-testid="run-view-shot" :data-outcome="s.outcome">
            <td class="font-monospace small">{{ s.shot }}</td>
            <td><BBadge :variant="OUTCOME[s.outcome]">{{ $t(`runReports.outcomes.${s.outcome}`) }}</BBadge></td>
            <td class="small run-wrap">{{ s.reason }}<div v-if="s.outputs" class="text-body-secondary">{{ s.outputs }}</div></td>
            <td class="small">{{ s.made || s.graphs }}</td>
            <td class="small">{{ s.minutes }}</td>
            <td class="small run-wrap">{{ s.pod }}</td>
          </tr>
        </tbody>
      </table>
    </template>
  </div>
</template>

<script setup>
/** One run's report or analysis (docs/ADR-092). `kind`: 'report' (id = import), 'analysis' (id = pod run job), 'current' (the analysis of the run that ended last) or 'batch' (id = batch, its summary and each shot's pod report).
 *  Send To Slack shows exactly what will be posted and where, and posts only on a yes. */
import { ref, watch } from 'vue'
import { runReportsAPI } from '../api/runreports'
import { saveTextFile } from '../api/configio'
import { errorText } from '../stores/toast'
import { useConfirmStore } from '../stores/confirm'
import { t } from '../i18n'

const props = defineProps({ kind: { type: String, required: true }, id: { type: String, default: '' } })
const confirm = useConfirmStore()
const OUTCOME = { done: 'success', failed: 'danger', not_started: 'secondary', stopped: 'warning', running: 'primary' }
const doc = ref(null), report = ref(null), error = ref(''), loading = ref(false), sending = ref(false), sent = ref(''), pod = ref('')
const money = (n) => (n == null ? t('runReports.unknown') : `$${Number(n).toFixed(2)}`)
const when = (iso) => (iso ? new Date(iso).toLocaleString() : '')

let asked = 0
async function load() {
  const mine = ++asked
  doc.value = report.value = null; pod.value = ''; error.value = ''; sent.value = ''; loading.value = true
  try {
    const r = props.kind === 'report' ? await runReportsAPI.get(props.id) : props.kind === 'batch' ? await runReportsAPI.batch(props.id) : props.kind === 'current' ? await runReportsAPI.analysis() : await runReportsAPI.podRun(props.id)
    if (mine !== asked) return
    if (props.kind === 'report') report.value = r
    else if (r.exists === false) error.value = t('runReports.noPodRuns')
    else doc.value = r
  } catch (e) { if (mine === asked) error.value = errorText(e) } finally { if (mine === asked) loading.value = false }
}
watch(() => [props.kind, props.id], load, { immediate: true })

async function exportDoc() {
  try { await saveTextFile(doc.value.name, doc.value.text) } catch (e) { error.value = errorText(e) }
}
async function send() {
  error.value = ''; sent.value = ''; sending.value = true
  try {
    const batch = props.kind === 'batch'
    const p = batch ? await runReportsAPI.batchPreview(props.id) : await runReportsAPI.preview(report.value.import_id)
    if (!p.ready) { error.value = t('runReports.notReady', { problem: p.problem }); return }
    if (!(await confirm.ask(`${t('runReports.confirm', { destination: p.destination })}\n\n${p.text}`, { title: t('runReports.confirmTitle'), okLabel: t('runReports.send'), danger: false }))) return
    const yes = { confirmed: true, digest: p.digest }
    const r = batch ? await runReportsAPI.batchSend(props.id, yes) : await runReportsAPI.send(p.import_id, yes)
    sent.value = r.destination
  } catch (e) { error.value = errorText(e) } finally { sending.value = false }
}
</script>

<style scoped>
.run-doc { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 60vh; overflow: auto; }
.run-wrap { white-space: normal; overflow-wrap: anywhere; max-width: 22rem; }
</style>
