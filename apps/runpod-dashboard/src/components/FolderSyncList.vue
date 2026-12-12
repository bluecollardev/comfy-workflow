<template>
  <div class="folder-sync-list" data-testid="folders-list">
    <div class="d-flex align-items-baseline gap-2 mb-1">
      <div class="form-text mt-0 flex-grow-1">{{ $t('folders.help') }}</div>
      <BButton v-if="isOverridden(modelValue)" size="sm" variant="link" class="p-0 text-nowrap" data-testid="folders-reset" @click="emit('update:modelValue', {})">{{ $t('folders.reset') }}</BButton>
    </div>
    <div class="folder-grid small border-bottom text-body-secondary pb-1">
      <span>{{ $t('folders.sync') }}</span><span>{{ $t('folders.folder') }}</span><span>{{ $t('config.colLocal') }}</span><span>{{ $t('folders.pod') }}</span>
    </div>
    <template v-for="r in rows" :key="r.key">
      <div class="folder-grid align-items-center py-1" data-testid="folders-row" :data-key="r.key">
        <input :id="`${uid}-${r.key}`" type="checkbox" class="form-check-input mt-0" :checked="tickOf(config, modelValue, r.key)" data-testid="folders-sync" @change="set('sync', r.key, $event.target.checked, savedTick(config, r.key))" />
        <label class="small fw-semibold mb-0 text-break" :for="`${uid}-${r.key}`">{{ label(r) }}</label>
        <input type="text" class="form-control form-control-sm font-monospace" :value="modelValue?.local?.[r.key] ?? mappedOf(r)" :placeholder="placeholderOf(r)" :aria-label="$t('folders.localOf', { folder: label(r) })" data-testid="folders-local" @change="set('local', r.key, $event.target.value.trim(), mappedOf(r))" />
        <input v-if="r.container_editable" type="text" class="form-control form-control-sm font-monospace" :value="modelValue?.container?.[r.key] ?? r.container" :aria-label="$t('folders.podOf', { folder: label(r) })" data-testid="folders-pod" @change="set('container', r.key, $event.target.value.trim() || r.container, r.container)" />
        <code v-else class="small text-body-secondary text-break" data-testid="folders-pod-fixed">{{ r.container }}</code>
      </div>
      <div v-if="r.key === 'comfy-shared'" class="folder-shared small pb-1" data-testid="folders-shared">
        <div v-for="s in SHARED_ROWS" :key="s.field" class="folder-shared-row" :data-testid="`folders-${s.field}`">
          <span class="text-body-secondary folder-shared-label">{{ $t(`folders.${s.label}`) }}</span>
          <div class="folder-shared-items">
          <label v-for="d in SHARED_CHOICES" :key="d" class="d-inline-flex align-items-center gap-1 mb-0">
            <input type="checkbox" class="form-check-input mt-0" :checked="sharedOf(config, modelValue, s.field).includes(d)" :disabled="!tickOf(config, modelValue, r.key) && s.field === 'sync_shared'" :data-testid="`folders-${s.id}-${d}`" @change="emit('update:modelValue', withShared(config, modelValue, s.field, d, $event.target.checked))" />
            {{ $t(`config.syncShared_${d}`) }}
          </label>
          </div>
        </div>
      </div>
    </template>
    <OutputFolderField class="border-top pt-2 mt-1" :model-value="modelValue?.output || ''" :fallback="config?.output_folder || savedOutput" :shared="sharedLocal" :hint="$t('outputFolder.hintHere')" @update:model-value="emit('update:modelValue', withOutput(modelValue, $event))" />
  </div>
</template>

<script setup>
/** The folder list of the new-pod form and Import Rounds (docs/ADR-095): filled from the Default Configuration; what is changed here is for this pod or this run only. */
import { computed, useId } from 'vue'
import { SHARED_CHOICES, isOverridden, savedTick, sharedOf, tickOf, withOutput, withShared, withValue } from '../utils/folderoverride'
import OutputFolderField from './OutputFolderField.vue'
import { useMountsStore } from '../stores/mounts'
import { t } from '../i18n'

const props = defineProps({
  modelValue: { type: Object, default: () => ({}) },
  folders: { type: Array, default: () => [] },
  config: { type: Object, default: null },
})
const emit = defineEmits(['update:modelValue'])
const uid = useId()
const SHARED_ROWS = [{ field: 'sync_shared', id: 'up', label: 'up' }, { field: 'pull_shared', id: 'down', label: 'down' }]
const rows = computed(() => props.folders.filter((r) => r.key !== 'workflows'))
const mounts = useMountsStore()
// a pod's own configuration without an Output Folder uses the Default Configuration's
const savedOutput = computed(() => mounts.config?.output_folder || '')
const sharedLocal = computed(() => props.modelValue?.local?.['comfy-shared'] ?? props.folders.find((r) => r.key === 'comfy-shared')?.local ?? '')
const label = (r) => (r.key === 'comfy-shared' ? 'ComfyUI-Shared' : r.key === 'project' ? t('volumes.folderProject') : r.key === 'plates' ? t('volumes.folderPlates') : r.key === 'custom-nodes' ? t('config.folder.custom-nodes') : r.key)
/** The folder as mapped for this row: the field shows what is set, not what the core resolved (the plates are found in ComfyUI-Shared/plates when no Plates folder is set: the empty field says so in its placeholder). */
const mappedOf = (r) => r.mapped ?? r.local
const placeholderOf = (r) => { const shared = String(sharedLocal.value || '').trim().replace(/\/+$/, ''); return r.key === 'plates' && shared ? t('config.platesDefault', { path: `${shared}/plates` }) : t('config.notMapped') }
const set = (map, key, value, saved) => emit('update:modelValue', withValue(props.modelValue, map, key, value, saved))
</script>

<style scoped>
.folder-grid { display: grid; grid-template-columns: 2.5rem minmax(6rem, 9rem) minmax(0, 1fr) minmax(0, 1fr); column-gap: .5rem; }
.folder-shared { margin-left: 3rem; }
.folder-shared-label { min-width: 5rem; }
/* the label holds the left column; the folders wrap inside the column to its right, never under the label */
.folder-shared-row { display: grid; grid-template-columns: 5rem minmax(0, 1fr); column-gap: .5rem; align-items: start; }
.folder-shared-items { display: flex; flex-wrap: wrap; gap: .25rem 1rem; }
</style>
