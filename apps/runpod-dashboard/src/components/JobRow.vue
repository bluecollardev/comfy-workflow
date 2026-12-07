<template>
  <div class="job-row border rounded px-2 py-1 small d-flex align-items-center gap-2" :class="{ 'mb-1': !open }" data-testid="job-row" :data-key="row.key" :data-type="row.kind" :data-status="row.status">
    <button type="button" class="btn btn-sm btn-link p-0 text-body" :aria-expanded="open" :aria-label="$t('queue.list.details')" data-testid="job-row-toggle" @click="$emit('toggle')"><i class="fa-solid" :class="open ? 'fa-chevron-down' : 'fa-chevron-right'"></i></button>
    <span class="badge job-status" :class="CHIP[row.status]" data-testid="job-row-status">{{ $t(`queue.list.status.${row.status}`) }}</span>
    <span class="badge text-bg-secondary fw-normal job-type" data-testid="job-row-type">{{ $t(`queue.list.type.${row.kind}`) }}</span>
    <strong class="text-truncate job-element" :title="row.element" data-testid="job-row-element">{{ row.element }}</strong>
    <span class="text-truncate text-body-secondary job-pod" :title="row.pod" data-testid="job-row-pod">{{ row.pod }}</span>
    <span class="job-progress d-flex align-items-center gap-1" data-testid="job-row-progress">
      <template v-if="row.percent != null"><BProgress :value="row.percent" :max="100" height="6px" class="flex-grow-1" :animated="row.status === 'running'" :striped="row.status === 'running'" /><span class="job-percent">{{ row.percent }}%</span></template>
    </span>
    <span class="text-body-secondary text-nowrap job-when" :title="$t('queue.list.created', { when: whenText(row.created) })" data-testid="job-row-when">{{ whenText(row.updated) }}</span>
  </div>
</template>

<script setup>
/** JobRow: one generation on one line; the arrow opens its full card under it. */
import { whenText } from '../utils/when'
defineProps({ row: { type: Object, required: true }, open: { type: Boolean, default: false } })
defineEmits(['toggle'])
const CHIP = { running: 'text-bg-primary', done: 'text-bg-success', failed: 'text-bg-danger', cancelled: 'text-bg-dark' }
</script>

<style scoped>
.job-status { width: 5.5rem; }
.job-type { width: 4.5rem; }
.job-element { flex: 2 1 0; min-width: 0; }
.job-pod { flex: 1.5 1 0; min-width: 0; }
.job-progress { width: 9rem; }
.job-percent { width: 2.6rem; text-align: right; }
.job-when { width: 8.5rem; text-align: right; }
</style>
