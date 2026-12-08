<template>
  <BModal :model-value="true" :title="$t('runReports.podTitle', { name: pod.name })" size="xl" scrollable ok-only :ok-title="$t('runReports.close')" ok-variant="outline-light" data-testid="pod-reports-modal" @update:model-value="(v) => !v && emit('close')">
    <div v-if="error" class="alert alert-danger small py-2" data-testid="pod-reports-error">{{ error }}</div>
    <div v-if="loading" class="text-body-secondary py-3 text-center"><BSpinner small /></div>
    <div v-else-if="!runs.length && !error" class="text-body-secondary" data-testid="pod-reports-empty">{{ $t('runReports.noPodRunsFor') }}</div>
    <template v-else-if="sel">
      <div class="d-flex align-items-center gap-2 mb-2 flex-wrap">
        <BFormSelect v-model="sel" size="sm" class="w-auto mw-100" :aria-label="$t('runReports.podRuns')" data-testid="pod-reports-run" :options="runs.map((r) => ({ value: r.job_id, text: `${when(r.finished_at)} · ${r.title} · ${r.counts}` }))" />
        <BButton v-if="chosen?.import_id && !round" size="sm" variant="outline-light" data-testid="pod-reports-round" @click="round = chosen.import_id">{{ $t('runReports.roundReport') }}</BButton>
        <BButton v-if="round" size="sm" variant="outline-light" data-testid="pod-reports-back" @click="round = ''">{{ $t('runReports.back') }}</BButton>
      </div>
      <RunReportView v-if="round" :key="`r:${round}`" kind="report" :id="round" />
      <RunReportView v-else :key="`a:${sel}`" kind="analysis" :id="sel" />
    </template>
  </BModal>
</template>

<script setup>
/** A pod card's Reports button (docs/ADR-092): the analyses of the runs on THIS pod, newest first, and the round report of a run the Queue made. */
import { computed, onMounted, ref, watch } from 'vue'
import RunReportView from './RunReportView.vue'
import { runReportsAPI } from '../api/runreports'
import { errorText } from '../stores/toast'

const props = defineProps({ pod: { type: Object, required: true } })
const emit = defineEmits(['close'])
const runs = ref([]), sel = ref(''), round = ref(''), loading = ref(true), error = ref('')
const chosen = computed(() => runs.value.find((r) => r.job_id === sel.value))
const when = (iso) => (iso ? new Date(iso).toLocaleString() : '')
watch(sel, () => { round.value = '' })
onMounted(async () => {
  try { runs.value = await runReportsAPI.podRuns(props.pod.id); sel.value = runs.value[0]?.job_id || '' } catch (e) { error.value = errorText(e) } finally { loading.value = false }
})
</script>
