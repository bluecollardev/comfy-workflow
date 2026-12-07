<template>
  <div class="stack h-100" data-testid="pod-stack" :data-name="name">
    <BCard class="h-100 stack-face" body-class="d-flex flex-column">
      <div class="d-flex align-items-center gap-2 mb-3">
        <span class="pod-handle text-body-secondary" :draggable="handle" :role="handle ? 'button' : undefined" :title="handle ? $t('dashboard.stackDrag') : undefined" data-testid="pod-stack-handle" @dragstart="onDrag" @dragend="$emit('dragend')"><i class="fa-solid fa-layer-group"></i></span>
        <button type="button" class="stack-title fw-semibold fs-6 text-truncate flex-grow-1 text-start" data-testid="pod-stack-open" :aria-label="$t('dashboard.stackOpen', { name, n: pods.length })" @click="$emit('open')"><span data-testid="pod-stack-name">{{ name }}</span></button>
        <span class="badge text-bg-secondary" data-testid="pod-stack-count">{{ $t('dashboard.roundPods', { n: pods.length }) }}</span>
        <span class="status-dot" :class="running.length ? 'bg-success' : 'bg-danger'" role="img" :title="stateText" :aria-label="stateText"></span>
      </div>
      <dl class="row g-1 small mb-3 flex-grow-1 stack-body" @click="onBody">
        <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.gpu') }}</dt>
        <dd class="col-8 mb-0" data-testid="pod-stack-gpu">{{ cards }}</dd>
        <dt class="col-4 text-body-secondary fw-normal">{{ $t('dashboard.stackStatus') }}</dt>
        <dd class="col-8 mb-0 d-flex flex-wrap gap-1">
          <span v-for="s in states" :key="s.status" class="badge fw-normal" :class="s.status === 'running' ? 'text-bg-success' : 'text-bg-danger'" data-testid="pod-stack-state">{{ s.n }} {{ $t(`pod.statuses.${s.status}`) }}</span>
          <span v-if="rate" class="badge text-bg-info fw-normal">${{ rate.toFixed(2) }}/h</span>
        </dd>
        <template v-if="rounds">
          <dt class="col-4 text-body-secondary fw-normal">{{ $t('dashboard.stackRound') }}</dt>
          <dd class="col-8 mb-0" data-testid="pod-stack-round">{{ rounds }}</dd>
        </template>
        <template v-if="uptime">
          <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.uptime') }}</dt>
          <dd class="col-8 mb-0" data-testid="pod-stack-uptime">{{ uptime }}</dd>
        </template>
        <template v-if="volume">
          <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.volume') }}</dt>
          <dd class="col-8 mb-0" data-testid="pod-stack-volume"><a href="#" :title="$t('pod.volumeOpen')" @click.prevent.stop="ui.volumesOpen = true"><i class="fa-solid fa-hard-drive me-1"></i>{{ volume.name }}</a><div class="text-body-secondary">{{ volume.size_gb }} GB · {{ volume.datacenter }}</div></dd>
        </template>
        <template v-if="web">
          <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.comfyui') }}</dt>
          <dd class="col-8 mb-0"><a :href="web.web_ui_url" target="_blank" rel="noopener" data-testid="pod-stack-comfy" @click.stop>{{ $t('pod.open') }} <i class="fa-solid fa-arrow-up-right-from-square fa-xs"></i></a> <span class="text-body-secondary">{{ web.name }}</span></dd>
        </template>
        <template v-if="says">
          <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.statusText') }}</dt>
          <dd class="col-8 mb-0" data-testid="pod-stack-says">{{ says }}</dd>
        </template>
      </dl>
      <div class="d-flex gap-1 mb-2">
        <BButton variant="outline-light" size="sm" class="flex-fill text-nowrap" data-testid="pod-stack-outputs" @click="$emit('outputs')"><i class="fa-regular fa-images me-1"></i>{{ $t('outputs.button') }}</BButton>
        <BButton variant="outline-light" size="sm" class="flex-fill text-nowrap" data-testid="pod-stack-logs" @click="$emit('logs')"><i class="fa-solid fa-scroll me-1"></i>{{ $t('pod.logs') }}</BButton>
        <BButton variant="outline-danger" size="sm" class="flex-fill text-nowrap" :disabled="!stopped" :title="$t('dashboard.stackDeleteTitle', { n: stopped })" data-testid="pod-stack-delete" @click="$emit('delete')"><i class="fa-solid fa-trash me-1"></i>{{ $t('dashboard.stackDelete') }} ({{ stopped }})</BButton>
      </div>
    </BCard>
  </div>
</template>

<script setup>
/** PodStackCard: the numbered runs of one pod name as one card that looks and behaves like a pod card (Lucas, 2026-12-07); a click opens them; Outputs, Logs (all in one list), Delete (the stopped ones); the stack icon drags them all to another round. */
import { computed } from 'vue'
import { useVolumesStore } from '../stores/volumes'
import { useUiStore } from '../stores/ui'
import { t } from '../i18n'
const props = defineProps({ name: { type: String, required: true }, pods: { type: Array, required: true }, handle: { type: Boolean, default: false } })
const emit = defineEmits(['open', 'outputs', 'logs', 'delete', 'dragstart', 'dragend'])
const volumes = useVolumesStore(), ui = useUiStore()
const count = (list) => [...list.reduce((m, k) => m.set(k, (m.get(k) || 0) + 1), new Map())]
const running = computed(() => props.pods.filter((p) => p.status === 'running'))
const stopped = computed(() => props.pods.filter((p) => p.status === 'stopped').length)
const states = computed(() => count(props.pods.map((p) => p.status)).map(([status, n]) => ({ status, n })))
const stateText = computed(() => states.value.map((s) => `${s.n} ${t(`pod.statuses.${s.status}`)}`).join(', '))
const cards = computed(() => count(props.pods.map((p) => `${p.gpu_count > 1 ? `${p.gpu_count}x ` : ''}${p.gpu || ''}`).filter(Boolean)).map(([g, n]) => `${g} (${n})`).join(' · '))
const rate = computed(() => running.value.reduce((a, p) => a + (Number(p.cost_per_hr) || 0), 0))
const rounds = computed(() => [...new Set(props.pods.map((p) => p.round_label || p.round).filter(Boolean))].join(', '))
const uptime = computed(() => { const s = Math.max(0, ...running.value.map((p) => p.uptime_seconds || 0)); if (!s) return ''; const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h}h ${m}m` : `${m}m` })
const volume = computed(() => volumes.volumes.find((v) => v.pods?.some((x) => props.pods.some((p) => p.id === x.id))) || null)
const web = computed(() => running.value.find((p) => p.web_ui_url && p.comfy_ready !== false) || null)
const says = computed(() => (running.value[0] || props.pods[props.pods.length - 1])?.status_text || '')
const onBody = (e) => { if (!e.target.closest('a,button')) emit('open') }
const onDrag = (e) => emit('dragstart', e)
</script>

<style scoped>
.stack { padding: 0 0.6rem 0.6rem 0; position: relative; }
.stack::before, .stack::after { content: ''; position: absolute; inset: 0.3rem 0.3rem 0.3rem 0.3rem; border: 1px solid var(--bs-border-color); border-radius: 0.375rem; background: var(--bs-card-bg, var(--bs-body-bg)); }
.stack::after { inset: 0.6rem 0 0 0.6rem; z-index: 0; }
.stack::before { z-index: 1; }
.stack-face { position: relative; z-index: 2; }
.stack:hover .stack-face, .stack:focus-within .stack-face { border-color: var(--bs-primary); }
.stack-title { background: none; border: 0; padding: 0; color: inherit; min-width: 0; }
.stack-body { cursor: pointer; align-content: flex-start; }
.status-dot { width: 0.8rem; height: 0.8rem; border-radius: 50%; display: inline-block; flex: none; }
.pod-handle { padding: 2px 4px; }
.pod-handle[draggable='true'] { cursor: grab; }
</style>
