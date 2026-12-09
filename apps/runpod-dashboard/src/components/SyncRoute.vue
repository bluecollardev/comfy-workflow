<template>
  <div class="border rounded p-2 mb-3" data-testid="sync-route">
    <BAlert v-if="loadError" :model-value="true" variant="warning" class="small py-2" data-testid="sync-route-error"><i class="fa-solid fa-triangle-exclamation me-2"></i>{{ loadError }}</BAlert>
    <div class="mb-2">
      <label class="form-label small fw-semibold mb-1" for="sync-from">{{ $t('syncTargets.from') }}</label>
      <select id="sync-from" class="form-select form-select-sm" :value="fromKey" :disabled="locked" data-testid="sync-from" @change="pickFrom($event.target.value)">
        <option v-if="volumeId && !hereModelsOnly" value="pod" :disabled="!pods.length" data-testid="sync-from-option" data-kind="pod">{{ $t('syncTargets.fromPod') }}</option>
        <option v-if="volumeId && !hereModelsOnly" value="direct" data-testid="sync-from-option" data-kind="direct">{{ $t('syncTargets.fromDirect') }}</option>
        <option v-if="volumeId" :value="`volume:${volumeId}`" data-testid="sync-from-option" data-kind="volume" :data-id="volumeId">{{ $t('syncTargets.fromVolumeS3') }}</option>
        <optgroup v-if="otherVolumes.length" :label="$t('syncTargets.volumes')">
          <option v-for="v in otherVolumes" :key="v.id" :value="`volume:${v.id}`" data-testid="sync-from-option" data-kind="volume" :data-id="v.id">{{ volumeText(v) }}</option>
        </optgroup>
        <optgroup v-if="fromStorages.length" :label="$t('syncTargets.storages')">
          <option v-for="s in fromStorages" :key="s.id" :value="`storage:${s.id}`" data-testid="sync-from-option" data-kind="storage" :data-id="s.id">{{ s.kind === 'panama' ? $t('syncTargets.bhBucket') : s.name }}{{ s.default ? ` (${$t('storage.defaultBadge')})` : '' }}</option>
        </optgroup>
      </select>
      <div v-if="hereModelsOnly" class="form-text" data-testid="sync-models-only-note"><i class="fa-solid fa-cubes me-1"></i>{{ $t('syncTargets.modelsOnlyNote') }}</div>
      <div v-else-if="volumeId && !pods.length" class="form-text" data-testid="sync-from-pod-reason">{{ $t('syncTargets.noPodRunning') }}. {{ $t('syncTargets.pushNeedsPod') }}</div>
      <div v-if="from.type === 'pod' && !direct(from) && pods.length" class="d-flex align-items-center gap-2 mt-2">
        <label class="small mb-0" for="sync-from-pod">{{ $t('syncTargets.podPick') }}</label>
        <select id="sync-from-pod" class="form-select form-select-sm" style="max-width: 18rem" :value="from.id" :disabled="locked" data-testid="sync-from-pod" @change="emit('update:from', { type: 'pod', id: $event.target.value })">
          <option v-for="p in pods" :key="p.id" :value="p.id" data-testid="sync-from-pod-option">{{ p.name }}</option>
        </select>
      </div>
    </div>
    <div class="small fw-semibold mb-1">{{ $t('syncTargets.to') }}</div>
    <div data-testid="sync-to">
      <div class="form-check" data-testid="sync-to-item" data-kind="pc">
        <input id="sync-to-pc" type="checkbox" class="form-check-input" :checked="to.pc" :disabled="locked" data-testid="sync-to-check" @change="setPc($event.target.checked)" />
        <label class="form-check-label" for="sync-to-pc">{{ $t('syncTargets.toPc') }}</label>
      </div>
      <div v-if="toStorages.length" class="small text-body-secondary mt-2" data-testid="sync-to-storages-title">{{ $t('syncTargets.storages') }}</div>
      <div v-for="s in toStorages" :key="`s-${s.id}`" class="form-check d-flex align-items-center gap-2" data-testid="sync-to-item" data-kind="storage" :data-id="s.id" :data-disabled="reason('storage', s.id) ? 'true' : undefined">
        <input :id="`sync-to-s-${s.id}`" type="checkbox" class="form-check-input mt-0" :checked="to.storages.includes(s.id)" :disabled="locked || !!reason('storage', s.id)" data-testid="sync-to-check" @change="toggle('storages', s.id, $event.target.checked)" />
        <label class="form-check-label" :for="`sync-to-s-${s.id}`">{{ s.name }}</label>
        <BBadge v-if="s.default" variant="primary" class="fw-normal" data-testid="sync-to-default">{{ $t('storage.defaultBadge') }}</BBadge>
        <span v-if="reason('storage', s.id)" class="small text-body-secondary" data-testid="sync-to-reason">{{ reason('storage', s.id) }}</span>
      </div>
      <div v-if="from.type === 'storage' && from.id === BH" class="form-text" data-testid="sync-to-bh-note"><i class="fa-solid fa-lock me-1"></i>{{ $t('syncTargets.bhNote') }}</div>
      <div v-if="from.type === 'storage' && from.id === BH" class="form-check d-flex align-items-center gap-2" data-testid="sync-to-item" data-kind="bh" data-disabled="true">
        <input type="checkbox" class="form-check-input mt-0" disabled data-testid="sync-to-check" />
        <label class="form-check-label text-body-secondary">{{ $t('syncTargets.bhPublishOnly') }}</label>
      </div>
      <div v-if="targetVolumes.length" class="small text-body-secondary mt-2" data-testid="sync-to-volumes-title">{{ $t('syncTargets.volumes') }}</div>
      <div v-for="v in targetVolumes" :key="`v-${v.id}`" class="form-check d-flex align-items-center gap-2" data-testid="sync-to-item" data-kind="volume" :data-id="v.id" :data-disabled="reason('volume', v.id) ? 'true' : undefined">
        <input :id="`sync-to-v-${v.id}`" type="checkbox" class="form-check-input mt-0" :checked="volChecked(v.id)" :disabled="locked || !!reason('volume', v.id)" data-testid="sync-to-check" @change="toggle('volumes', v.id, $event.target.checked)" />
        <label class="form-check-label" :for="`sync-to-v-${v.id}`">{{ volumeText(v) }}</label>
        <span v-if="reason('volume', v.id)" class="small text-body-secondary" data-testid="sync-to-reason">{{ reason('volume', v.id) }}</span>
      </div>
    </div>
  </div>
</template>

<script setup>
/**
 * SyncRoute: the top of the Sync window (docs/ADR-067). One From (a pod on the volume, the volume over S3, another volume, a storage) and the To tick boxes (this PC, storages, volumes).
 * Volume to volume pairs are not built and not listed; a storage pair that needs a pod says so; the source itself can never be its own target. The default storage is first everywhere.
 */
import { computed, onMounted, ref } from 'vue'
import { storageAPI } from '../api/storage'
import { errorText } from '../stores/toast'
import { t } from '../i18n'

const props = defineProps({ from: { type: Object, required: true }, to: { type: Object, required: true }, locked: Boolean, volumeId: { type: String, default: '' }, volumes: { type: Array, default: () => [] }, pods: { type: Array, default: () => [] }, carryPods: { type: Array, default: () => [] } })
const emit = defineEmits(['update:from', 'update:to', 'loaded'])
const storages = ref([]), loadError = ref('')
const BH = 'panama-s3'   // the BH exchange bucket: a source only (docs/ADR-067 amendment)
const otherVolumes = computed(() => props.volumes.filter((v) => v.id !== props.volumeId))
// A Models Only volume (docs/ADR-097) can be read from, never copied to: it is left out of every To list, and when the window is about one, the pod and This-PC-to-volume routes are not offered
// Volume to volume copy is not built (v1.11.14): another volume is not listed as a To entry at all. Only the rows that mean something stay: this volume as the route's own target (This PC to the volume over S3) and the source itself ("This is the source").
const targetVolumes = computed(() => props.volumes.filter((v) => !v.models_only && volumeRow(v.id)))
const hereModelsOnly = computed(() => !!props.volumes.find((v) => v.id === props.volumeId)?.models_only)
const DIRECT = 'volume:'   // a pod id of this form is "this PC and this volume over S3, no pod" (core: syncrun.VOLUME_ONLY)
const direct = (f) => f.type === 'pod' && String(f.id || '').startsWith(DIRECT)
const fromKey = computed(() => (direct(props.from) ? 'direct' : props.from.type === 'pod' ? 'pod' : `${props.from.type}:${props.from.id}`))
// the built pairs (phase 1): a pod to a storage, a pod, a volume or a storage to this PC
const toStorages = computed(() => storages.value.filter((s) => s.kind !== 'publish' && s.kind !== 'panama'))   // the publish destination and the Panama exchange are never a target
// From: the ready storages (the default first) and the BH exchange bucket last, when it is on
const fromStorages = computed(() => [...storages.value.filter((s) => s.kind !== 'panama'), ...storages.value.filter((s) => s.kind === 'panama' && s.enabled !== false)])
const volumeText = (v) => t('syncTargets.volumeFacts', { name: v.name || v.id, size: v.size_gb ?? '?', dc: v.datacenter || '?' })
function reason(kind, id) {
  const f = props.from
  if (kind === 'storage' && direct(f)) return ''   // this PC straight to a storage over S3, no pod (docs/ADR-080)
  if (kind === 'volume' && direct(f) && id === props.volumeId) return ''   // this PC to this volume over S3: the route's own push
  if (kind === 'storage') return f.type === 'storage' && f.id === id ? t('syncTargets.sameSource') : (f.type === 'pod' && !direct(f)) || props.carryPods.length ? '' : t('syncTargets.needsPod')   // bucket to bucket needs a running pod to carry it
  return t('syncTargets.sameSource')   // a volume row that is listed and not the route's own target is the source itself (volumeRow)
}
/** Whether a volume is listed under To: this volume when it is the route's own target or the source, or the volume the source is; every other pairing is not built and not shown. */
const volumeRow = (id) => (direct(props.from) && id === props.volumeId) || (props.from.type === 'volume' && props.from.id === id) || (props.from.type === 'pod' && !direct(props.from) && id === props.volumeId)
const keep = (to, from) => ({ pc: to.pc, storages: direct(from) ? to.storages.slice(0, 1) : to.storages.filter((id) => !(from.type === 'storage' && from.id === id) && ((from.type === 'pod' && !direct(from)) || props.carryPods.length)), volumes: [] })
function pickFrom(v) {
  const from = v === 'direct' ? { type: 'pod', id: `${DIRECT}${props.volumeId}` } : v === 'pod' ? { type: 'pod', id: props.pods[0]?.id || '' } : { type: v.slice(0, v.indexOf(':')), id: v.slice(v.indexOf(':') + 1) }
  emit('update:from', from); emit('update:to', keep(props.to, from))
}
// From This PC: the volume (This PC's own push, with its Push and Pull) or ONE storage is the target; ticking one unticks the other (docs/ADR-080)
const setPc = (on) => emit('update:to', { ...props.to, pc: on, storages: on && direct(props.from) ? [] : props.to.storages })
const toggle = (k, id, on) => {
  if (direct(props.from) && k === 'storages') return emit('update:to', { ...props.to, pc: false, storages: on ? [id] : [], volumes: [] })
  if (direct(props.from) && k === 'volumes') return setPc(on)
  emit('update:to', { ...props.to, [k]: on ? [...props.to[k].filter((x) => x !== id), id] : props.to[k].filter((x) => x !== id) })
}
const volChecked = (id) => (direct(props.from) && id === props.volumeId ? props.to.pc : props.to.volumes.includes(id))

onMounted(async () => {
  try {
    // the default storage first (Lucas: "this bucket should be default bucket"), then the list's own order; only storages that are ready
    const r = await storageAPI.list()
    storages.value = r.adapters.filter((a) => a.ready && !a.problem).map((a, i) => ({ a, i })).sort((x, y) => (y.a.default ? 1 : 0) - (x.a.default ? 1 : 0) || x.i - y.i).map((x) => x.a)
  } catch (e) { loadError.value = errorText(e) }
  emit('loaded', { storages: storages.value })
})
</script>
