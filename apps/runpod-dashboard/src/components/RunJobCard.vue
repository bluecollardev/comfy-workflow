<template>
  <div class="border rounded p-2 mb-2 small" data-testid="queue-runjob" :data-job="j.job_id" :data-state="j.state" :data-external="j.external ? 'true' : 'false'">
    <div class="d-flex align-items-center gap-2 flex-wrap mb-1">
      <strong data-testid="queue-runjob-element">{{ j.element }}</strong>
      <span class="text-body-secondary" data-testid="queue-runjob-pod" :title="j.pod_id">{{ podLabel(j) }}</span>
      <span v-if="cardOf(j)" class="badge text-bg-dark fw-normal" data-testid="queue-runjob-card">{{ cardOf(j) }}</span>
      <span v-if="j.external" class="badge text-bg-secondary fw-normal" :title="$t('queue.run.externalTip')" data-testid="queue-runjob-external">{{ j.client || $t('queue.run.external') }}</span>
      <span class="badge" :class="chip(j)" data-testid="queue-runjob-state" :data-partial="isPartial(j) ? 'true' : 'false'">{{ isPartial(j) ? $t('queue.run.partial', { failed: j.failed, total: j.total }) : j.state }}</span>
      <span class="ms-auto d-inline-flex align-items-center gap-2">
        <BButton v-if="j.pod_id && !j.external" size="sm" variant="outline-light" data-testid="queue-runjob-open" @click="openRun(j)">{{ $t('queue.run.viewLogs') }}</BButton>
        <BButton v-if="j.state === 'running'" size="sm" variant="outline-warning" data-testid="queue-runjob-cancel" @click="cancel(j)"><i class="fa-solid fa-stop me-1"></i>{{ $t('queue.cancel') }}</BButton>
        <BButton v-else size="sm" variant="outline-light" data-testid="queue-runjob-dismiss" @click="runjobs.dismiss([j.job_id])">{{ $t('queue.gen.dismiss') }}</BButton>
      </span>
    </div>
    <div class="text-body-secondary" :title="j.started_at">{{ $t('queue.gen.jobStarted', { when: when(j.started_at) }) }}</div>
    <BProgress v-if="percentOf(j) != null" :value="percentOf(j)" :max="100" height="8px" :animated="j.state === 'running'" :striped="j.state === 'running'" class="mt-1" :data-percent="percentOf(j)" data-testid="queue-runjob-bar" />
    <div class="text-body-secondary" data-testid="queue-runjob-progress">{{ framesText(j) }}<span v-if="framesText(j) && genLine(j)"> · </span>{{ genLine(j) }}</div>
    <div v-if="j.state === 'running'" class="text-body-secondary" data-testid="queue-runjob-rate">
      <span v-if="rateText(j)">{{ rateText(j) }}</span><span v-if="rateText(j) && etaText(j)"> · </span><span v-if="etaText(j)">{{ etaText(j) }}</span>
      <span v-if="liveState(j.live) === 'none'" class="ms-1" :title="j.live && j.live.reason ? j.live.reason : ''" data-testid="queue-runjob-nolive">{{ $t('queue.run.noLive') }}</span>
      <span v-else-if="liveState(j.live) === 'waiting'" class="ms-1" data-testid="queue-runjob-waiting">{{ $t('queue.run.waiting') }}</span>
    </div>
    <div v-else-if="j.error" class="text-danger" data-testid="queue-runjob-error">{{ j.error }}</div>
  </div>
</template>

<script setup>
/**
 * RunJobCard: one graph run in the Queue's Generations (Lucas, 2026-11-21: "in queue why don't i see these renderings happening"): the element, the pod and its card, the state,
 * `122 of 209 frames · chunk 5 of 8 · SeedVR2 sampling 3/12 · 41%`, the rate and the ETA, Open (the pod's Run Workflows window) and Cancel (asked first).
 */
import { useRunJobsStore } from '../stores/runjobs'
import { useUiStore } from '../stores/ui'
import { useConfirmStore } from '../stores/confirm'
import { usePodsStore } from '../stores/pods'
import { gpuLine } from '../utils/podcard'
import { podLabel, framesText, genLine, percentOf, rateText, etaText, liveState, isPartial } from '../utils/runjobs'
import { whenText } from '../utils/when'
import { t } from '../i18n'

defineProps({ j: { type: Object, required: true } })
const runjobs = useRunJobsStore(), ui = useUiStore(), confirm = useConfirmStore(), podsStore = usePodsStore()
/** The card the run's pod has, as the pod card says it: `RTX PRO 6000 x2 · 192 GB VRAM`; empty when the pod is not in the list (deleted, or someone else's). */
const cardOf = (j) => { const p = (podsStore.pods || []).find((x) => x.id === j.pod_id); if (!p?.gpu) return ''; const g = gpuLine(p); return `${g.name} · ${g.vram}` }
const when = (at) => whenText(at)
const chip = (j) => (j.state === 'running' ? 'text-bg-primary' : isPartial(j) ? 'text-bg-danger' : j.state === 'done' ? 'text-bg-success' : j.state === 'cancelled' ? 'text-bg-secondary' : 'text-bg-danger')
const openRun = (j) => { ui.podLogsFor = { pod_id: j.pod_id } }   // the pod's Logs window: RunPod's stream of ComfyUI's output, which answers while the pod is busy (the Run Workflows window reads ComfyUI's own log endpoint and times out then)
async function cancel(j) {
  if (!(await confirm.ask(t('queue.run.confirmCancel', { element: j.element, pod: podLabel(j) }), { okLabel: t('queue.cancel') }))) return
  await runjobs.cancel(j)
}
</script>
