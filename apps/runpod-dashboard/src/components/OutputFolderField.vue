<template>
  <div class="output-folder small" data-testid="output-folder">
    <label class="fw-semibold mb-1 d-block" :for="uid">{{ $t('outputFolder.label') }} <span class="text-body-secondary fw-normal">{{ $t('outputFolder.optional') }}</span></label>
    <div class="d-flex gap-2">
      <input :id="uid" type="text" class="form-control form-control-sm font-monospace" :value="modelValue || ''" :placeholder="effective || $t('config.notMapped')" data-testid="output-folder-input" @input="emit('update:modelValue', $event.target.value)" @change="emit('update:modelValue', $event.target.value.trim())" />
      <BButton size="sm" variant="outline-light" class="text-nowrap" data-testid="output-folder-browse" @click="open = true"><i class="fa-regular fa-folder-open me-1"></i>{{ $t('config.browse') }}</BButton>
      <BButton v-if="modelValue" size="sm" variant="link" class="p-0 text-nowrap" data-testid="output-folder-clear" @click="emit('update:modelValue', '')">{{ $t('outputFolder.clear') }}</BButton>
    </div>
    <div class="form-text mt-1">{{ hint }}</div>
    <div v-if="effective" class="text-body-secondary" data-testid="output-folder-where">
      {{ $t('outputFolder.where') }} <code class="text-break">{{ effective }}</code>
      <span v-if="info && info.free_bytes != null" class="text-nowrap" data-testid="output-folder-free"> · {{ $t('outputFolder.free', { size: fmtBytes(info.free_bytes) }) }}</span>
    </div>
    <div v-if="info?.problem && chosen" class="text-warning" role="alert" data-testid="output-folder-problem">{{ $t('outputFolder.problem', { reason: info.problem }) }}</div>
    <FolderPicker v-model="open" :title="$t('outputFolder.pick')" :start="chosen || effective" memory-key="output-folder" @choose="(p) => emit('update:modelValue', p)" />
  </div>
</template>

<script setup>
/** Where outputs come down on this PC (docs/ADR-095). Empty: `fallback` (a saved Output Folder), else ComfyUI-Shared/output. Nothing here saves. */
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import FolderPicker from './FolderPicker.vue'
import { mountsAPI } from '../api/mounts'
import { fmtBytes } from '../utils/autosync'

const props = defineProps({
  modelValue: { type: String, default: '' },
  fallback: { type: String, default: '' },
  shared: { type: String, default: '' },
  hint: { type: String, default: '' },
})
const emit = defineEmits(['update:modelValue'])
const uid = useId(), open = ref(false), info = ref(null)
const chosen = computed(() => props.modelValue || props.fallback)
const effective = computed(() => chosen.value || (props.shared ? `${props.shared.replace(/\/+$/, '')}/output` : ''))
let asked = 0, timer = null
const look = async () => {
  const my = ++asked
  info.value = null
  try { const r = await mountsAPI.outputInfo(chosen.value); if (my === asked) info.value = r } catch { /* an older app: no figure */ }
}
look()
watch([chosen, () => props.shared], () => { clearTimeout(timer); timer = setTimeout(look, 250) })   // the path changes as it is typed: ask once it rests
onBeforeUnmount(() => clearTimeout(timer))
</script>
