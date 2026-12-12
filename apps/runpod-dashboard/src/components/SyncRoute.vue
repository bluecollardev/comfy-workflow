<template>
  <div class="border rounded p-2 mb-3" data-testid="sync-route">
    <BAlert v-if="loadError" :model-value="true" variant="warning" class="small py-2" data-testid="sync-route-error"><i class="fa-solid fa-triangle-exclamation me-2"></i>{{ loadError }}</BAlert>
    <div class="d-flex align-items-end gap-2">
      <div style="flex: 1 1 0; min-width: 0">
        <label class="form-label small fw-semibold mb-1" for="sync-from">{{ $t('syncTargets.from') }}</label>
        <select id="sync-from" class="form-select form-select-sm" :value="placeKey(route.from)" :disabled="locked" data-testid="sync-from" @change="pick('from', $event.target.value)">
          <option value="pc" :disabled="!!why('from', PC)" data-testid="sync-from-option" data-kind="pc" :data-disabled="why('from', PC) ? 'true' : undefined">{{ label(PC, why('from', PC)) }}</option>
          <optgroup v-if="fromStorages.length" :label="$t('syncTargets.storagesGroup')">
            <option v-for="s in fromStorages" :key="s.id" :value="`storage:${s.id}`" :disabled="!!why('from', place('storage', s.id))" data-testid="sync-from-option" data-kind="storage" :data-id="s.id" :data-disabled="why('from', place('storage', s.id)) ? 'true' : undefined">{{ label(place('storage', s.id), why('from', place('storage', s.id))) }}</option>
          </optgroup>
          <optgroup v-if="volumeList.length" :label="$t('syncTargets.volumesGroup')">
            <option v-for="v in volumeList" :key="v.id" :value="`volume:${v.id}`" :disabled="!!why('from', place('volume', v.id))" data-testid="sync-from-option" data-kind="volume" :data-id="v.id" :data-disabled="why('from', place('volume', v.id)) ? 'true' : undefined">{{ label(place('volume', v.id), why('from', place('volume', v.id))) }}</option>
          </optgroup>
        </select>
      </div>
      <BButton size="sm" variant="outline-light" class="flex-shrink-0 mb-0" :disabled="locked || !!swapProblem" :title="swapProblem ? $t('syncTargets.swapOff', { reason: swapProblem }) : $t('syncTargets.swapTitle')" data-testid="sync-swap" @click="swap"><i class="fa-solid fa-arrow-right-arrow-left me-1"></i>{{ $t('syncTargets.swap') }}</BButton>
      <div style="flex: 1 1 0; min-width: 0">
        <label class="form-label small fw-semibold mb-1" for="sync-to">{{ $t('syncTargets.to') }}</label>
        <select id="sync-to" class="form-select form-select-sm" :value="placeKey(route.to)" :disabled="locked" data-testid="sync-to" @change="pick('to', $event.target.value)">
          <option value="pc" :disabled="!!why('to', PC)" data-testid="sync-to-option" data-kind="pc" :data-disabled="why('to', PC) ? 'true' : undefined">{{ label(PC, why('to', PC)) }}</option>
          <optgroup v-if="toStorages.length" :label="$t('syncTargets.storagesGroup')">
            <option v-for="s in toStorages" :key="s.id" :value="`storage:${s.id}`" :disabled="!!why('to', place('storage', s.id))" data-testid="sync-to-option" data-kind="storage" :data-id="s.id" :data-disabled="why('to', place('storage', s.id)) ? 'true' : undefined">{{ label(place('storage', s.id), why('to', place('storage', s.id))) }}</option>
          </optgroup>
          <optgroup v-if="volumeList.length" :label="$t('syncTargets.volumesGroup')">
            <option v-for="v in volumeList" :key="v.id" :value="`volume:${v.id}`" :disabled="!!why('to', place('volume', v.id))" data-testid="sync-to-option" data-kind="volume" :data-id="v.id" :data-disabled="why('to', place('volume', v.id)) ? 'true' : undefined">{{ label(place('volume', v.id), why('to', place('volume', v.id))) }}</option>
          </optgroup>
        </select>
      </div>
    </div>
    <div v-if="swapProblem" class="form-text" data-testid="sync-swap-reason">{{ $t('syncTargets.swapOff', { reason: swapProblem }) }}</div>
    <div v-if="route.from.kind === 'storage' && route.from.id === BH" class="form-text" data-testid="sync-to-bh-note"><i class="fa-solid fa-lock me-1"></i>{{ $t('syncTargets.bhNote') }}</div>
    <div v-if="fromModelsOnly" class="form-text" data-testid="sync-models-only-note"><i class="fa-solid fa-cubes me-1"></i>{{ $t('syncTargets.modelsOnlyNote') }}</div>
    <div class="form-text" data-testid="sync-route-hint">{{ hint }}</div>
    <div v-if="podChoices.length" class="d-flex align-items-center gap-2 mt-2">
      <label class="small mb-0" for="sync-from-pod">{{ $t('syncTargets.podPick') }}</label>
      <select id="sync-from-pod" class="form-select form-select-sm" style="max-width: 18rem" :value="via" :disabled="locked" data-testid="sync-from-pod" @change="pickVia($event.target.value)">
        <option v-for="p in podChoices" :key="p.id" :value="p.id" data-testid="sync-from-pod-option">{{ p.name }}</option>
        <option v-if="withoutPod" value="" data-testid="sync-from-pod-none">{{ $t('syncTargets.noPodOption') }}</option>
      </select>
    </div>
  </div>
</template>

<script setup>
/**
 * SyncRoute: the top of the Sync window (docs/ADR-067). Two dropdowns, From and To, each listing the places by name: Local PC, the storages and the network volumes that have S3.
 * A Swap button exchanges them. An option the core cannot carry with the other side as it is stays in the list, disabled, with its short reason; the two sides are never the same place
 * (the other side's place is disabled in the list, "This is the source" / "This is the destination"). When a pod runs on the volume a Pod picker chooses it, or no pod (S3). The rules are in utils/syncroute.js.
 */
import { computed, onMounted, ref } from 'vue'
import { storageAPI } from '../api/storage'
import { errorText } from '../stores/toast'
import { t } from '../i18n'
import { BH, PC, applyPick, canGoWithoutPod, effectiveVia, pairReason, placeKey, podVolume, samePlace, swapRoute } from '../utils/syncroute'

const props = defineProps({
  route: { type: Object, required: true }, locked: Boolean,
  volumes: { type: Array, default: () => [] },
  openVolumeId: { type: String, default: '' }, openVolumeName: { type: String, default: '' },
  podsOn: { type: Function, required: true }, carry: Boolean,
})
const emit = defineEmits(['update:route', 'loaded'])
const storages = ref([]), loadError = ref('')
const place = (kind, id) => ({ kind, id })
const volumeOf = (id) => props.volumes.find((v) => v.id === id)
const ctx = computed(() => ({ volumeOf, podsOn: props.podsOn, carry: props.carry }))
// The Models volume (docs/ADR-097) and volumes without S3 are not places to pick; the one this window was opened for always is, so the window never loses its own volume.
const volumeList = computed(() => {
  const l = props.volumes.filter((v) => v.id === props.openVolumeId || (v.s3 && !v.models_only))
  return props.openVolumeId && !l.some((v) => v.id === props.openVolumeId) ? [{ id: props.openVolumeId, name: props.openVolumeName || props.openVolumeId }, ...l] : l
})
// Storages: the default first (loaded that way). To never lists the publish destination or the BH exchange bucket; From lists the BH bucket when it is on.
const fromStorages = computed(() => [...storages.value.filter((s) => s.kind !== 'panama' && s.kind !== 'publish'), ...storages.value.filter((s) => s.kind === 'panama' && s.enabled !== false)])
const toStorages = computed(() => storages.value.filter((s) => s.kind !== 'publish' && s.kind !== 'panama'))
const storageName = (s) => (s.id === BH ? t('syncTargets.bhBucket') : s.name)
const nameOf = (p) => (p.kind === 'pc' ? t('syncTargets.localPc') : p.kind === 'volume' ? volumeList.value.find((v) => v.id === p.id)?.name || p.id : (() => { const s = storages.value.find((x) => x.id === p.id); return s ? storageName(s) : p.id === BH ? t('syncTargets.bhBucket') : p.id })())
const label = (p, reason) => (reason ? `${nameOf(p)} · ${reason}` : nameOf(p))

/** Why picking `p` in this dropdown is not possible with the other side as it is ('' when it is): the other side's own place ("This is the source" / "This is the destination"), else the core's pairs. */
function why(side, p) {
  const r = props.route
  if (side === 'from') return samePlace(p, r.to) ? t('syncTargets.reasonTarget') : pairReason(p, r.to, ctx.value)
  return samePlace(p, r.from) ? t('syncTargets.reasonSource') : pairReason(r.from, p, ctx.value)
}
const pick = (side, key) => emit('update:route', applyPick(props.route, side, key, ctx.value))
const swapProblem = computed(() => pairReason(props.route.to, props.route.from, ctx.value))
const swap = () => { if (!swapProblem.value) emit('update:route', swapRoute(props.route, ctx.value)) }

const via = computed(() => effectiveVia(props.route, ctx.value))
const podChoices = computed(() => { const v = podVolume(props.route.from, props.route.to); return v ? props.podsOn(v) : [] })
const withoutPod = computed(() => canGoWithoutPod(props.route.from, props.route.to))
const pickVia = (id) => emit('update:route', { ...props.route, via: id })
const fromModelsOnly = computed(() => props.route.from.kind === 'volume' && !!volumeOf(props.route.from.id)?.models_only)

// What the copy goes through, in one line: the label stays the plain name.
const hint = computed(() => {
  const { from, to } = props.route, f = nameOf(from), d = nameOf(to)
  if (from.kind === 'pc' && to.kind === 'volume') return via.value ? t('syncTargets.hintPushSsh', { volume: d }) : t('syncTargets.hintPushS3', { volume: d })
  if (from.kind === 'pc') return t('syncTargets.hintStorageS3', { to: d })
  if (to.kind === 'pc') return from.kind === 'volume' && via.value ? t('syncTargets.hintPullSsh', { volume: f }) : t('syncTargets.hintDownloadS3', { from: f })
  return t('syncTargets.hintCarry', { from: f, to: d })
})

onMounted(async () => {
  try {
    // the default storage first (Lucas: "this bucket should be default bucket"), then the list's own order; only storages that are ready
    const r = await storageAPI.list()
    storages.value = r.adapters.filter((a) => a.ready && !a.problem).map((a, i) => ({ a, i })).sort((x, y) => (y.a.default ? 1 : 0) - (x.a.default ? 1 : 0) || x.i - y.i).map((x) => x.a)
  } catch (e) { loadError.value = errorText(e) }
  emit('loaded', { storages: storages.value })
})
</script>
