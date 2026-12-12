<template>
  <div class="mt-2 border rounded p-2" data-testid="local-folders">
    <div class="fw-semibold small">{{ $t('volumes.foldersTitle') }}</div>
    <div class="form-text mt-0 mb-2">{{ $t('volumes.foldersHelp2') }}</div>
    <div v-if="error" class="text-danger small mb-2" data-testid="local-folders-error">{{ error }}</div>
    <div v-if="!rows.length" class="small text-body-secondary" data-testid="local-folders-none">{{ $t('volumes.localNotMapped') }}</div>
    <template v-for="r in rows" :key="r.key">
      <div class="form-check form-switch ps-0 d-flex align-items-center gap-2 small mb-0 py-1" data-testid="local-folder" :data-key="r.key">
        <input :id="`lf-${r.key}`" type="checkbox" role="switch" class="form-check-input mt-0 ms-0 flex-shrink-0" :checked="on(r)" :disabled="busy || !r.local" data-testid="local-folder-switch" @change="setFolder(r, $event.target.checked)" />
        <label class="mb-0 fw-semibold" :for="`lf-${r.key}`">{{ label(r) }}</label>
        <code class="text-body-secondary text-break">{{ r.local || $t('volumes.localNotMapped') }}</code>
      </div>
      <div v-if="r.key === 'comfy-shared'" class="ms-4" data-testid="local-shared-folders">
        <div v-for="d in SHARED" :key="d" class="form-check form-switch ps-0 d-flex align-items-center gap-2 small mb-0 py-1" data-testid="local-shared-folder" :data-key="d">
          <input :id="`lfs-${d}`" type="checkbox" role="switch" class="form-check-input mt-0 ms-0 flex-shrink-0" :checked="sharedDraft.includes(d)" :disabled="busy || !on(r)" data-testid="local-shared-switch" @change="setShared(d, $event.target.checked)" />
          <label class="mb-0" :for="`lfs-${d}`">{{ d }}</label>
        </div>
        <!-- the sixth entry: the plates. In ComfyUI-Shared/plates unless a Plates folder is mapped (another drive or folder); its switch is the plates folder's own Sync switch (sync_folders.plates), not a ComfyUI-Shared one, and like every switch here it changes the draft the window's Save writes -->
        <div class="form-check form-switch ps-0 d-flex align-items-center gap-2 small mb-0 py-1 flex-wrap" data-testid="local-shared-folder" data-key="plates">
          <input :id="`lfs-${PLATES}`" type="checkbox" role="switch" class="form-check-input mt-0 ms-0 flex-shrink-0" :checked="on(platesRow)" :disabled="busy || !platesRow.local" data-testid="local-plates-switch" @change="setFolder(platesRow, $event.target.checked)" />
          <label class="mb-0" :for="`lfs-${PLATES}`">{{ PLATES }}</label>
          <code v-if="platesRow.local" class="text-body-secondary text-break" data-testid="local-plates-path">{{ platesRow.local }}</code>
          <span v-else class="text-body-secondary" data-testid="local-plates-notmapped">{{ $t('volumes.localNotMapped') }}</span>
          <span v-if="platesRow.local_from === 'mapped'" class="text-body-secondary" data-testid="local-plates-custom">({{ $t('volumes.platesCustomFolder') }})</span>
          <span v-if="platesRow.local && !platesRow.exists" class="text-body-secondary" data-testid="local-plates-absent">{{ $t('volumes.platesNotThere') }}</span>
          <span class="text-warning" data-testid="local-plates-yes">{{ $t('volumes.platesNeedYes') }}</span>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup>
/**
 * LocalFolders: the Local PC card's folders, each with a switch (Sync and Auto Sync); the switches are unsaved changes until the window's one Save is pressed. ComfyUI-Shared sits in the list with its own subfolders under it (input, models, node-packs, output, workflows: the
 * config's `sync_shared`) and the plates as the sixth entry of that group; every other mapped folder (project, custom ones) is `sync_folders[key]`, and so is the plates entry's switch (`sync_folders.plates`). A folder with no entry
 * keeps its default. The whole saved configuration is put back with the two changed blocks (a partial put would reset the blocks it leaves out).
 *
 * The plates are where the core says (mounts.platesFolder, read from the row's `local`): the Plates folder mapped in Default Configuration when there is one (shown as a custom folder),
 * else ComfyUI-Shared/plates; neither mapped = "Not mapped". There is no second Plates row.
 */
import { computed, onMounted, ref } from 'vue'
import { mountsAPI } from '../api/mounts'
import { errorText } from '../stores/toast'
import { t } from '../i18n'
import { useWindowSave } from '../utils/windowsave'

const SHARED = ['input', 'models', 'node-packs', 'output', 'workflows']
const PLATES = 'plates'
const DEFAULT_ON = new Set(['project', 'comfy-shared'])
const all = ref([]), cfg = ref({}), foldersDraft = ref({}), sharedDraft = ref([]), error = ref(''), busy = ref(false)
const NO_PLATES = { key: PLATES, local: '', mapped: '', local_from: '', exists: false }
const rows = computed(() => all.value.filter((r) => r.key !== 'workflows' && r.key !== PLATES && (r.local || r.key === 'project' || r.key === 'comfy-shared') && !(r.custom && !r.local)))
const platesRow = computed(() => all.value.find((r) => r.key === PLATES) || NO_PLATES)
const emit = defineEmits(['changed'])
const label = (r) => (r.key === 'comfy-shared' ? 'ComfyUI-Shared' : r.key === 'project' ? t('volumes.folderProject') : r.key)
const on = (r) => { const v = foldersDraft.value[r.key]; return v === undefined ? DEFAULT_ON.has(r.key) : v }

// The switches change a draft, not the file: the window's one Save (the footer) writes it, like every other section of the window (utils/windowsave.js).
const stored = () => ({ folders: cfg.value.sync_folders || {}, shared: cfg.value.sync_shared || [] })
const dirty = computed(() => {
  const { folders, shared } = stored(), keys = new Set([...Object.keys(folders), ...Object.keys(foldersDraft.value)])
  const eff = (k, v) => (v === undefined ? DEFAULT_ON.has(k) : v)   // a switch put back where it was is not a change, even when the file had no entry for it
  if ([...keys].some((k) => eff(k, folders[k]) !== eff(k, foldersDraft.value[k]))) return true
  return SHARED.some((d) => shared.includes(d) !== sharedDraft.value.includes(d))
})

async function load() {
  try {
    const res = await mountsAPI.get()
    cfg.value = res?.config || {}; foldersDraft.value = { ...(cfg.value.sync_folders || {}) }; sharedDraft.value = [...(cfg.value.sync_shared || [])]
    all.value = res?.folders || []
    error.value = ''
  } catch (e) { error.value = errorText(e) }
}
/** The window's Save: the whole saved configuration is read again and put back with only these two blocks changed (a partial put would reset the blocks it leaves out, and another section may have saved since this one loaded). Choices this list does not show (plates in sync_shared) stay as they are. */
async function saveDraft() {
  busy.value = true
  try {
    const cur = (await mountsAPI.get())?.config || {}
    const keep = (cur.sync_shared || []).filter((d) => !SHARED.includes(d))
    await mountsAPI.save({ ...cur, sync_folders: { ...(cur.sync_folders || {}), ...foldersDraft.value }, sync_shared: [...SHARED.filter((d) => sharedDraft.value.includes(d)), ...keep] })
    error.value = ''; await load(); emit('changed'); return true
  } catch (e) { error.value = errorText(e); return false } finally { busy.value = false }
}
const setFolder = (r, v) => { foldersDraft.value = { ...foldersDraft.value, [r.key]: v } }
const setShared = (d, v) => { sharedDraft.value = v ? [...new Set([...sharedDraft.value, d])] : sharedDraft.value.filter((x) => x !== d) }
useWindowSave(() => dirty.value, saveDraft)
onMounted(load)
defineExpose({ load })
</script>
