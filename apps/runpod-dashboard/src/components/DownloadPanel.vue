<template>
  <div class="border rounded p-2 mb-2 small" data-testid="bucket-download-panel">
    <div class="fw-semibold mb-1 text-break">{{ $t('volumes.dlWhat', { what: label }) }}</div>
    <div v-if="items.length === 1" class="d-flex align-items-center gap-2 mb-1">
      <label class="mb-0 text-nowrap" for="dl-dest">{{ $t('volumes.dlTo') }}</label>
      <BFormInput id="dl-dest" v-model.trim="dest" size="sm" :disabled="state === 'running'" data-testid="bucket-download-dest" @change="plan" />
    </div>
    <div v-else class="text-body-secondary mb-1">{{ $t('volumes.dlToShared', { dir: items[0]?.root || 'ComfyUI-Shared/output' }) }}</div>
    <div v-if="state === 'planning'" data-testid="bucket-download-planning"><BSpinner small class="me-2" />{{ $t('volumes.dlListing', { n: seen }) }}</div>
    <div v-else-if="state === 'ready'" data-testid="bucket-download-plan">
      {{ $t('volumes.dlPlan', { n: sum.files, size: fmt(sum.bytes), there: sum.there }) }}
      <span v-if="sum.conflicts" class="text-warning">{{ $t('volumes.dlConflicts', { n: sum.conflicts }) }}</span>
      <span v-if="sum.weights" class="text-body-secondary">{{ $t('volumes.dlWeights', { n: sum.weights }) }}</span>
      <div v-if="sum.reason" class="text-warning">{{ sum.reason }}</div>
    </div>
    <div v-else-if="job" data-testid="bucket-download-job" :data-state="job.state">{{ $t(`volumes.dlState.${job.state}`, { done: job.done, total: job.total }) }}</div>
    <div v-if="error" class="text-danger" data-testid="bucket-download-error">{{ error }}</div>
    <div class="d-flex gap-2 mt-2">
      <BButton v-if="state === 'ready'" size="sm" variant="success" :disabled="!sum.ids.length" data-testid="bucket-download-start" @click="start">{{ $t('volumes.dlStart') }}</BButton>
      <BButton v-if="state === 'running'" size="sm" variant="outline-danger" data-testid="bucket-download-stop" @click="stopJobs">{{ $t('volumes.dlStop') }}</BButton>
      <BButton size="sm" variant="outline-light" data-testid="bucket-download-close" @click="$emit('close')">{{ $t('volumes.bhClose') }}</BButton>
    </div>
  </div>
</template>

<script setup>
/**
 * DownloadPanel: copy folders or files from a storage or a network volume to this PC (core sourcesync: planned first, nothing local is overwritten, weights never come).
 * `items` are { source, prefix, files?, dest, root? }; several are one confirmation and one progress line. Give it a new :key for a new request. Closing it leaves a running download in the Queue.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { sourcesyncAPI } from '../api/sourcesync'
import { errorText } from '../stores/toast'
import { fmtBytes as fmt } from '../utils/studioTree'

const props = defineProps({ items: { type: Array, required: true }, label: { type: String, default: '' } })
const emit = defineEmits(['close', 'done'])
const state = ref('planning'), seen = ref(0), plans = ref([]), job = ref(null), error = ref('')
const dest = ref(props.items.length === 1 ? props.items[0].dest : '')
let turn = 0, timer = null, listing = ''
const wait = () => new Promise((res) => { timer = setTimeout(res, 600) })
const halt = () => { clearTimeout(timer); turn++ }
const sum = computed(() => {
  const all = plans.value, n = (f) => all.reduce((a, p) => a + (f(p) || 0), 0)
  const ids = all.filter((p) => p.can_start).map((p) => p.plan_id)
  return { ids, files: n((p) => p.to_copy?.files), bytes: n((p) => p.to_copy?.bytes), there: n((p) => p.already_there?.files), conflicts: n((p) => p.conflicts?.files), weights: n((p) => p.excluded_weights), reason: ids.length ? '' : all.find((p) => p.reason)?.reason || '' }
})
async function plan() {
  halt(); const mine = turn
  state.value = 'planning'; seen.value = 0; plans.value = []; job.value = null; error.value = ''
  try {
    let before = 0
    for (const it of props.items) {
      const to = props.items.length === 1 ? dest.value : it.dest
      const { plan_id } = await sourcesyncAPI.plan({ source: it.source, prefix: it.prefix, ...(it.files ? { files: it.files } : {}), ...(to ? { dest_dir: to } : {}) })
      listing = plan_id
      for (;;) {
        const s = await sourcesyncAPI.planStatus(plan_id); if (mine !== turn) return
        seen.value = before + (s.files_so_far ?? 0)
        if (s.state === 'done') { plans.value = [...plans.value, { ...s.plan, plan_id }]; break }
        if (s.state !== 'listing') throw new Error(s.error || s.state)
        await wait(); if (mine !== turn) return
      }
      listing = ''; before = seen.value
    }
    state.value = 'ready'
  } catch (e) { if (mine === turn) { state.value = 'failed'; error.value = errorText(e) } }
}
let ids = []
async function start() {
  halt(); const mine = turn, todo = sum.value.ids
  state.value = 'running'; ids = []
  try {
    for (const plan_id of todo) ids.push((await sourcesyncAPI.start({ plan_id })).job_id)
    for (;;) {
      const jobs = []
      for (const id of ids) { const j = (await sourcesyncAPI.status(id)).jobs[0]; if (j) jobs.push(j) }
      if (mine !== turn) return
      if (jobs.length === ids.length) {
        const running = jobs.some((j) => j.state === 'downloading')
        const worst = ['failed', 'cancelled', 'done_with_warning'].find((s) => jobs.some((j) => j.state === s)) || 'done'
        job.value = { state: running ? 'downloading' : worst, done: jobs.reduce((a, j) => a + j.files_done + j.files_skipped, 0), total: jobs.reduce((a, j) => a + j.files_total, 0) }
        if (!running) { state.value = 'finished'; error.value = jobs.map((j) => j.error || j.warnings?.[0]).find(Boolean) || ''; emit('done'); return }
      }
      await wait(); if (mine !== turn) return
    }
  } catch (e) { if (mine === turn) { state.value = 'failed'; error.value = errorText(e) } }
}
async function stopJobs() { for (const id of ids) await sourcesyncAPI.cancel(id).catch((e) => { error.value = errorText(e) }) }
onMounted(plan)
onBeforeUnmount(() => { halt(); if (listing && state.value === 'planning') sourcesyncAPI.cancelPlan(listing).catch(() => undefined) })
</script>
