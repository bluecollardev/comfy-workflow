<template>
  <div class="mt-2 border rounded p-2" data-testid="local-folders">
    <div class="fw-semibold small">{{ $t('volumes.foldersTitle') }}</div>
    <div class="form-text mt-0 mb-2">{{ $t('volumes.foldersHelp2') }}</div>
    <div v-if="error" class="text-danger small mb-2" data-testid="local-folders-error">{{ error }}</div>
    <div v-if="!rows.length" class="small text-body-secondary" data-testid="local-folders-none">{{ $t('volumes.localNotMapped') }}</div>
    <template v-for="r in rows" :key="r.key">
      <div class="form-check form-switch ps-0 d-flex align-items-center gap-2 small mb-0 py-1 flex-wrap" data-testid="local-folder" :data-key="r.key">
        <input :id="`lf-${r.key}`" type="checkbox" role="switch" class="form-check-input mt-0 ms-0 flex-shrink-0" :checked="on(r) && !!r.local" :disabled="busy || (!r.local && r.key !== PLATES)" data-testid="local-folder-switch" @change="onSwitch(r, $event)" />
        <label class="mb-0 fw-semibold" :for="`lf-${r.key}`">{{ label(r) }}</label>
        <code v-if="r.local" class="text-body-secondary text-break" :data-testid="r.key === PLATES ? 'local-plates-path' : undefined">{{ r.local }}</code>
        <span v-else class="text-body-secondary" :data-testid="r.key === PLATES ? 'local-plates-notmapped' : undefined">{{ $t('volumes.localNotMapped') }}</span>
        <BButton v-if="r.key === PLATES && !r.local" variant="outline-light" size="sm" class="py-0 text-nowrap" data-testid="local-plates-map" @click="mapPlates">{{ $t('volumes.platesMap') }}</BButton>
        <!-- the Plates folder mapped in Default Configuration (plates on another drive or folder): client material, so its own switch and the yes of the Sync window's Plates tick -->
        <template v-if="r.key === PLATES">
          <span v-if="r.local && !r.exists" class="text-body-secondary" data-testid="local-plates-absent">{{ $t('volumes.platesNotThere') }}</span>
          <span class="text-warning" data-testid="local-plates-yes">{{ $t('volumes.platesNeedYes') }}</span>
        </template>
      </div>
      <div v-if="r.key === 'comfy-shared'" class="ms-4" data-testid="local-shared-folders">
        <div v-for="d in SHARED" :key="d" class="form-check form-switch ps-0 d-flex align-items-center gap-2 small mb-0 py-1" data-testid="local-shared-folder" :data-key="d">
          <input :id="`lfs-${d}`" type="checkbox" role="switch" class="form-check-input mt-0 ms-0 flex-shrink-0" :checked="sharedDraft.includes(d)" :disabled="busy || !on(r)" data-testid="local-shared-switch" @change="setShared(d, $event.target.checked)" />
          <label class="mb-0" :for="`lfs-${d}`">{{ d }}</label>
        </div>
        <!-- the sixth entry: the plates INSIDE ComfyUI-Shared (its plates folder, and the plates folders of rounds and shots). They go with the sync of ComfyUI-Shared, to /workspace/plates; its switch is sync_folders['comfy-shared/plates'] (on unless turned off), a draft the window's one Save writes -->
        <div class="form-check form-switch ps-0 d-flex align-items-center gap-2 small mb-0 py-1 flex-wrap" data-testid="local-shared-folder" data-key="plates">
          <input :id="`lfs-${PLATES}`" type="checkbox" role="switch" class="form-check-input mt-0 ms-0 flex-shrink-0" :checked="on({ key: SHARED_PLATES })" :disabled="busy || !on(r) || !inShared.path" data-testid="local-shared-plates-switch" @change="setFolder({ key: SHARED_PLATES }, $event.target.checked)" />
          <label class="mb-0" :for="`lfs-${PLATES}`">{{ PLATES }}</label>
          <code v-if="inShared.path" class="text-body-secondary text-break" data-testid="local-shared-plates-path">{{ inShared.path }}</code>
          <span v-else class="text-body-secondary" data-testid="local-shared-plates-notmapped">{{ $t('volumes.localNotMapped') }}</span>
          <span v-if="inShared.path && !inShared.exists" class="text-body-secondary" data-testid="local-shared-plates-absent">{{ $t('volumes.platesNotThere') }}</span>
          <span v-if="inShared.in_rounds" class="text-body-secondary" data-testid="local-shared-plates-rounds">{{ $t('volumes.platesInRounds', { n: inShared.in_rounds }) }}</span>
        </div>
        <div class="form-text mt-0 mb-1 ms-4" data-testid="local-shared-plates-help">{{ $t('volumes.platesSharedHelp') }}</div>
      </div>
    </template>
  </div>
</template>

<script setup>
/**
 * LocalFolders: the Local PC card's folders, each with a switch (Sync and Auto Sync); the switches are unsaved changes until the window's one Save is pressed. The order is Project, Plates, ComfyUI-Shared (with its own subfolders under it: input, models,
 * node-packs, output, workflows, the config's `sync_shared`, and the plates inside it as the sixth entry), then the custom folders. Every mapped folder is `sync_folders[key]`. A folder with no entry keeps its default (the card and the core answer
 * the same, mounts.folderSwitch). The whole saved configuration is put back with the two changed blocks (a partial put would reset the blocks it leaves out).
 *
 * TWO plates items, never one hiding the other (docs/ADR-095 amendment 2026-12-13): the Plates folder mapped in Default Configuration (its own row after Project, always listed: plates on another drive or folder, client material, its switch is
 * `sync_folders.plates`, off until turned on, and the Sync window's Plates tick is the yes), and the plates inside ComfyUI-Shared (the sixth entry of the group: `<ComfyUI-Shared>/plates` and the plates folders of rounds and shots, they go with the sync of
 * ComfyUI-Shared; switch `sync_folders['comfy-shared/plates']`, on until turned off). Both are what the core says (mounts.platesSources, the payload's `plates_in_shared`).
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useUiStore } from '../stores/ui'
import { mountsAPI } from '../api/mounts'
import { errorText } from '../stores/toast'
import { t } from '../i18n'
import { useWindowSave } from '../utils/windowsave'

const SHARED = ['input', 'models', 'node-packs', 'output', 'workflows']
const PLATES = 'plates', SHARED_PLATES = 'comfy-shared/plates'
const DEFAULT_ON = new Set(['project', 'comfy-shared', SHARED_PLATES])   // what the core answers when a folder has no entry (mounts.FOLDER_DEFAULT_ON, and the plates inside ComfyUI-Shared which ride with it)
const all = ref([]), cfg = ref({}), foldersDraft = ref({}), sharedDraft = ref([]), error = ref(''), busy = ref(false)
const inShared = ref({ path: '', exists: false, in_rounds: 0 })
const ORDER = ['project', PLATES, 'comfy-shared']   // Project, the Plates folder, ComfyUI-Shared; then the rest as the core lists them
const rows = computed(() => {
  const list = all.value.filter((r) => r.key !== 'workflows' && (r.local || ORDER.includes(r.key)) && !(r.custom && !r.local))
  return [...ORDER.map((k) => list.find((r) => r.key === k) || (k === PLATES ? { key: PLATES, local: '', mapped: '', local_from: '', exists: false } : null)).filter(Boolean), ...list.filter((r) => !ORDER.includes(r.key))]
})
const emit = defineEmits(['changed'])
const label = (r) => (r.key === 'comfy-shared' ? 'ComfyUI-Shared' : r.key === 'project' ? t('volumes.folderProject') : r.key === PLATES ? t('volumes.folderPlates') : r.key)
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
    all.value = res?.folders || []; inShared.value = res?.plates_in_shared || { path: '', exists: false, in_rounds: 0 }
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
/** The Plates folder mapped in Default Configuration has no path until it is mapped, so its switch has nothing to turn on: pressing it (or Map It) opens Default Configuration on the Folders tab with the Plates path field focused, instead of a switch that does not move (Lucas, 2026-12-13: "can't click plates"). */
const ui = useUiStore()
const mapPlates = () => { ui.configFocus = PLATES; ui.configOpen = true }
const onSwitch = (r, e) => { if (r.key === PLATES && !r.local) { e.target.checked = false; mapPlates(); return } setFolder(r, e.target.checked) }
// The window stays mounted once it has been shown, so a folder mapped (or unmapped) in Default Configuration since the last time it was open was not seen until the app was restarted (Lucas, 2026-12-13: "i did configure folder with plates and it's still not clickable"): read it again each time the window opens (the window's own open() has just discarded its drafts).
watch(() => ui.volumesOpen, (open) => { if (open) load() })
// Default Configuration closed (it may have mapped a folder): read what the core says about the folders again. The ticks of this window are a draft, so they are only replaced when none is unsaved.
watch(() => ui.configOpen, async (open) => {
  if (open) return
  if (!dirty.value) return load()
  try { const res = await mountsAPI.get(); all.value = res?.folders || []; inShared.value = res?.plates_in_shared || inShared.value } catch { /* the list stays as it was */ }
})
const setFolder = (r, v) => { foldersDraft.value = { ...foldersDraft.value, [r.key]: v } }
const setShared = (d, v) => { sharedDraft.value = v ? [...new Set([...sharedDraft.value, d])] : sharedDraft.value.filter((x) => x !== d) }
useWindowSave(() => dirty.value, saveDraft)
onMounted(load)
defineExpose({ load })
</script>
