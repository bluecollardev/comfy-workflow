<template>
  <!-- A shot of an import that is waiting for a free card (docs/ADR-079): a placeholder where its pod will be, with the waiting row a Recreate shows -->
  <BCard class="h-100 border-warning pod-wait" body-class="d-flex flex-column" data-testid="pod-wait-card" :data-task="task.id" :data-shot="task.shot || ''">
    <div class="d-flex align-items-center gap-2 mb-3">
      <span class="fw-semibold fs-6 text-truncate flex-grow-1" style="min-width: 0" :title="task.shot || task.round" data-testid="pod-wait-name">{{ task.shot || task.round }}</span>
      <BBadge variant="warning" text-indicator data-testid="pod-wait-badge">{{ $t('podWait.badge') }}</BBadge>
    </div>
    <dl class="row g-1 small mb-3 flex-grow-1">
      <dt class="col-4 text-body-secondary fw-normal">{{ $t('podWait.card') }}</dt>
      <dd class="col-8 mb-0" data-testid="pod-wait-gpu">{{ cardText }}</dd>
      <dt class="col-4 text-body-secondary fw-normal">{{ $t('podWait.round') }}</dt>
      <dd class="col-8 mb-0 text-truncate" :title="task.round">{{ task.round }}</dd>
      <div class="col-12 small text-warning d-flex align-items-center gap-2 mt-1" data-testid="pod-wait-row">
        <BSpinner small /><span class="flex-grow-1" data-testid="pod-wait-text">{{ $t('podWait.waiting', { gpu: cardText, n: 1, at: at, tries: task.attempts || 1 }) }}</span>
        <BButton size="sm" variant="outline-light" :title="$t('podWait.cancelTitle')" data-testid="pod-wait-cancel" @click="waits.cancel(task.id)">{{ $t('podWatch.cancel') }}</BButton>
      </div>
    </dl>
  </BCard>
</template>

<script setup>
import { computed } from 'vue'
import { useQueueWaitStore } from '../stores/queuewait'
import { t } from '../i18n'

const props = defineProps({ task: { type: Object, required: true } })
const waits = useQueueWaitStore()
const cardText = computed(() => { const l = props.task.gpus?.length ? props.task.gpus : props.task.gpu ? [props.task.gpu] : []; return l.length ? l.join(' or ') : t('podWait.poolDefault') })
const at = computed(() => (props.task.retry_at ? new Date(props.task.retry_at).toTimeString().slice(0, 5) : ''))
</script>
