<template>
  <!-- Many waiting shots of one round are one block (Lucas, 2026-12-07: "can you group the waiting cards by round / shot"): a line per shot when opened, instead of a card each -->
  <BCard class="border-warning mb-3" body-class="py-2" data-testid="pod-wait-group" :data-round="round">
    <div class="d-flex align-items-center gap-2 flex-wrap">
      <button type="button" class="btn btn-sm btn-link text-reset text-decoration-none p-0 d-flex align-items-center gap-2" :aria-expanded="open" data-testid="pod-wait-group-toggle" @click="open = !open">
        <i class="fa-solid fa-fw" :class="open ? 'fa-chevron-down' : 'fa-chevron-right'"></i><span class="fw-semibold">{{ round }}</span>
      </button>
      <BBadge variant="warning" text-indicator data-testid="pod-wait-group-count">{{ $t('podWait.groupCount', { n: tasks.length, shots: shots.length }) }}</BBadge>
      <span class="small text-body-secondary flex-grow-1" data-testid="pod-wait-group-cards">{{ summary }}</span>
      <BSpinner small variant="warning" />
    </div>
    <div v-if="open" class="mt-2 small">
      <div v-for="s in shots" :key="s.name" class="d-flex align-items-center gap-2 border-top py-1" data-testid="pod-wait-shot" :data-shot="s.name">
        <span class="font-monospace fw-semibold">{{ s.name }}</span>
        <span v-if="s.tasks.length > 1" class="badge text-bg-secondary">{{ s.tasks.length }}x</span>
        <span class="text-body-secondary flex-grow-1">{{ cardsOf(s.tasks[0]) }} · {{ $t('podWait.tried', { tries: s.tasks[0].attempts || 1, at: at(s.tasks[0]) }) }}</span>
        <BButton size="sm" variant="outline-light" class="py-0" :title="$t('podWait.cancelTitle')" data-testid="pod-wait-shot-cancel" @click="cancel(s.tasks)">{{ $t('podWatch.cancel') }}</BButton>
      </div>
    </div>
  </BCard>
</template>

<script setup>
import { computed, ref } from 'vue'
import { useQueueWaitStore } from '../stores/queuewait'
import { cardsOf } from '../utils/podwait'

const props = defineProps({ round: { type: String, required: true }, tasks: { type: Array, required: true } })
const waits = useQueueWaitStore()
const open = ref(false)
const shots = computed(() => {
  const by = new Map()
  for (const x of props.tasks) { const k = x.shot || x.round; if (!by.has(k)) by.set(k, []); by.get(k).push(x) }
  return [...by].map(([name, tasks]) => ({ name, tasks })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
})
const summary = computed(() => [...new Set(props.tasks.map(cardsOf))].join('; '))
const at = (x) => (x.retry_at ? new Date(x.retry_at).toTimeString().slice(0, 5) : '')
const cancel = async (list) => { for (const x of list) await waits.cancel(x.id) }
</script>
