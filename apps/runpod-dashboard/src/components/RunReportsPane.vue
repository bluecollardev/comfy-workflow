<template>
  <div data-testid="run-reports">
    <div v-if="error" class="alert alert-danger small py-2" data-testid="run-reports-error">{{ error }}</div>
    <div class="d-flex flex-column flex-md-row gap-3">
      <aside class="run-list flex-shrink-0">
        <BButton size="sm" :variant="sel?.kind === 'current' ? 'primary' : 'outline-light'" class="w-100 mb-3" data-testid="run-reports-current" @click="sel = { kind: 'current', id: '' }">{{ $t('runReports.current') }}</BButton>
        <h6 class="mb-1">{{ $t('runReports.batches') }}</h6>
        <div v-if="!batches.length" class="small text-body-secondary mb-2" data-testid="run-reports-no-batches">{{ $t('runReports.noRounds') }}</div>
        <div class="list-group list-group-flush mb-3">
          <button v-for="b in batches" :key="b.batch_id" type="button" class="list-group-item list-group-item-action px-2 py-1" :class="{ active: sel?.kind === 'batch' && sel.id === b.batch_id }" data-testid="run-reports-batch" @click="sel = { kind: 'batch', id: b.batch_id }">
            <span class="d-block font-monospace small text-truncate">{{ b.rounds.join(', ') }}</span>
            <span class="d-block small">{{ when(b.created_at) }} · {{ $t(`runReports.batchState.${b.state}`) }} · {{ summary(b.counts) }}</span>
          </button>
        </div>
        <h6 class="mb-1">{{ $t('runReports.rounds') }}</h6>
        <div v-if="!rounds.length" class="small text-body-secondary mb-2" data-testid="run-reports-no-rounds">{{ $t('runReports.noRounds') }}</div>
        <div class="list-group list-group-flush mb-3">
          <button v-for="r in rounds" :key="r.import_id" type="button" class="list-group-item list-group-item-action px-2 py-1" :class="{ active: sel?.kind === 'report' && sel.id === r.import_id }" data-testid="run-reports-round" @click="sel = { kind: 'report', id: r.import_id }">
            <span class="d-block font-monospace small text-truncate">{{ r.round }}</span>
            <span class="d-block small">{{ when(r.created_at) }} · {{ summary(r.counts) }}</span>
          </button>
        </div>
        <h6 class="mb-1">{{ $t('runReports.podRuns') }}</h6>
        <div v-if="!podRuns.length" class="small text-body-secondary" data-testid="run-reports-no-pod-runs">{{ $t('runReports.noPodRuns') }}</div>
        <div class="list-group list-group-flush">
          <button v-for="r in podRuns" :key="r.job_id" type="button" class="list-group-item list-group-item-action px-2 py-1" :class="{ active: sel?.kind === 'analysis' && sel.id === r.job_id }" data-testid="run-reports-pod-run" @click="sel = { kind: 'analysis', id: r.job_id }">
            <span class="d-block small text-truncate">{{ r.title }}</span>
            <span class="d-block small">{{ when(r.finished_at) }} · {{ r.pod_name }} · {{ r.counts }}</span>
          </button>
        </div>
      </aside>
      <section class="flex-grow-1 min-w-0">
        <RunReportView v-if="sel" :key="`${sel.kind}:${sel.id}`" :kind="sel.kind" :id="sel.id" />
        <div v-else class="small text-body-secondary" data-testid="run-reports-pick">{{ $t('runReports.pick') }}</div>
      </section>
    </div>
  </div>
</template>

<script setup>
/** The Activity window's Run Reports tab (docs/ADR-092): every round run's report and every pod run's analysis. `pick`: a History row asked for one. */
import { ref, watch } from 'vue'
import RunReportView from './RunReportView.vue'
import { runReportsAPI } from '../api/runreports'
import { errorText } from '../stores/toast'
import { t } from '../i18n'

const props = defineProps({ active: { type: Boolean, default: false }, pick: { type: Object, default: null } })
const batches = ref([]), rounds = ref([]), podRuns = ref([]), sel = ref(null), error = ref('')
const when = (iso) => (iso ? new Date(iso).toLocaleString() : '')
const summary = (c) => ['done', 'failed', 'not_started', 'stopped', 'running'].filter((k, i) => i < 3 || c[k]).map((k) => `${c[k] || 0} ${t(`runReports.outcomes.${k}`)}`).join(', ')
async function load() {
  error.value = ''
  try { [batches.value, rounds.value, podRuns.value] = await Promise.all([runReportsAPI.batches(), runReportsAPI.list(), runReportsAPI.podRuns()]) } catch (e) { error.value = errorText(e) }
}
watch(() => props.active, (on) => { if (on) load() }, { immediate: true })
watch(() => props.pick, (p) => { if (p) sel.value = { ...p } }, { immediate: true })
</script>

<style scoped>
.run-list { width: 18rem; max-width: 100%; max-height: 70vh; overflow-y: auto; }
</style>
