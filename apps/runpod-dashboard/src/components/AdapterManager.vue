<template>
  <div data-testid="adapter-manager">
    <BAlert :model-value="true" variant="info" class="small py-2 mb-3"><i class="fa-solid fa-circle-info me-2"></i>{{ $t('adapters.hint') }}</BAlert>
    <BAlert v-if="error" :model-value="true" variant="danger" dismissible class="small py-2" data-testid="adapters-error" @update:model-value="error = null">{{ error }}</BAlert>

    <div class="d-flex align-items-center mb-2">
      <span class="small text-body-secondary" data-testid="adapters-count">{{ $t('adapters.count', { n: store.adapters.length }) }}</span>
      <div class="ms-auto d-flex gap-2 flex-wrap justify-content-end">
        <BButton v-if="modifiedCount" size="sm" variant="outline-warning" class="text-nowrap" :disabled="busy" :title="$t('adapters.resetAllHint')" data-testid="adapter-reset-all" @click="resetAll"><i class="fa-solid fa-rotate-left me-1"></i>{{ $t('adapters.resetAll') }}</BButton>
        <BButton size="sm" variant="outline-light" class="text-nowrap" :disabled="busy" :title="$t('adapters.importHint')" data-testid="adapter-import" @click="pickFile"><i class="fa-solid fa-file-import me-1"></i>{{ $t('adapters.import') }}</BButton>
        <BButton size="sm" variant="outline-light" class="text-nowrap" :disabled="busy" :title="$t('adapters.exportHint')" data-testid="adapter-export" @click="doExport"><i class="fa-solid fa-file-export me-1"></i>{{ $t('adapters.export') }}</BButton>
        <BButton size="sm" variant="outline-light" class="text-nowrap" data-testid="adapter-new" @click="studio.openNew({})"><i class="fa-solid fa-plus me-1"></i>{{ $t('adapters.new') }}</BButton>
      </div>
      <input ref="fileInput" type="file" accept=".json,application/json" class="d-none" data-testid="adapter-import-file" @change="onFile" />
    </div>

    <div v-for="a in store.adapters" :key="a.id" class="d-flex align-items-start gap-3 py-2 border-bottom flex-nowrap" data-testid="adapter-row" :data-id="a.id">
      <div class="flex-grow-1 lh-sm" style="min-width: 0">
        <div v-if="renaming === a.id" class="d-flex align-items-center gap-2 flex-wrap" data-testid="adapter-rename-row">
          <BFormInput v-model="draft" size="sm" style="max-width: 26rem" maxlength="80" data-testid="adapter-rename-input" @keyup.enter="saveName(a)" @keyup.esc="renaming = ''" />
          <BButton size="sm" variant="primary" :disabled="busy || !draft.trim() || draft.trim() === a.name" data-testid="adapter-rename-save" @click="saveName(a)">{{ $t('adapters.renameSave') }}</BButton>
          <BButton size="sm" variant="outline-light" data-testid="adapter-rename-cancel" @click="renaming = ''">{{ $t('adapters.renameCancel') }}</BButton>
        </div>
        <div v-else class="d-flex align-items-baseline gap-2" style="min-width: 0">
          <span class="fw-semibold text-truncate" :title="a.name" data-testid="adapter-name">{{ a.name }}</span>
          <code class="small text-body-secondary flex-shrink-0">{{ a.id }}</code>
        </div>
        <small v-if="a.layout" class="d-block text-body-secondary font-monospace text-truncate" :title="a.layout" data-testid="adapter-layout">{{ a.layout }}</small>
        <small class="d-block text-body-secondary font-monospace">{{ a.sha256.slice(0, 12) }}…</small>
        <small v-if="a.error" class="text-danger d-block">{{ a.error }}</small>
      </div>
      <div class="d-flex align-items-start gap-2 flex-nowrap flex-shrink-0">
        <div class="d-flex flex-column align-items-end gap-1" style="width: 9.5rem">
          <BBadge :variant="a.kind === 'round' ? 'primary' : a.kind === 'output' ? 'info' : 'success'" class="fw-normal" :title="$t(`adapters.${KIND_KEY[a.kind] || 'kindShotPack'}Hint`)" data-testid="adapter-kind" :data-kind="a.kind || 'shot-pack'">{{ $t(`adapters.${KIND_KEY[a.kind] || 'kindShotPack'}`) }}</BBadge>
          <BBadge v-if="a.builtin" :variant="a.modified ? 'warning' : 'secondary'" class="fw-normal" data-testid="adapter-builtin">{{ a.modified ? $t('studio.builtinModified') : $t('import.builtIn') }}</BBadge>
          <BBadge v-else variant="info" class="fw-normal" data-testid="adapter-yours">{{ $t('import.yours') }}</BBadge>
        </div>
        <div class="d-flex gap-1 flex-nowrap justify-content-end">   <!-- Rename, Edit and Duplicate keep the same place on every row; Delete (yours only) goes to their left -->
          <BButton v-if="!a.builtin" size="sm" variant="outline-danger" class="text-nowrap" data-testid="adapter-delete" @click="del(a)"><i class="fa-solid fa-trash me-1"></i>{{ $t('adapters.delete') }}</BButton>
          <BButton size="sm" variant="outline-light" class="text-nowrap" :title="$t('adapters.renameHint')" data-testid="adapter-rename" @click="startRename(a)"><i class="fa-solid fa-i-cursor me-1"></i>{{ $t('adapters.rename') }}</BButton>
          <BButton size="sm" variant="outline-light" class="text-nowrap" :title="$t('adapters.editHint')" data-testid="adapter-edit" @click="studio.openAdapter(a.id, {})"><i class="fa-solid fa-pen me-1"></i>{{ $t('adapters.edit') }}</BButton>
          <BButton size="sm" variant="outline-light" class="text-nowrap" :title="$t('adapters.duplicateHint')" data-testid="adapter-duplicate" @click="studio.openNew({ copyOf: a.id })"><i class="fa-regular fa-copy me-1"></i>{{ $t('adapters.duplicate') }}</BButton>
        </div>
      </div>
    </div>
    <div v-if="!store.adapters.some((a) => !a.builtin)" class="small text-body-secondary mt-2" data-testid="adapters-none">{{ $t('adapters.none') }}</div>
  </div>
</template>

<script setup>
/**
 * AdapterManager — Default Configuration > Import adapters (docs/ADR-008, docs/ADR-009): every adapter listed with its code hash. Edit opens the
 * Adapter Studio (the same modal as New adapter and Write an adapter with Claude), for built-ins too: editing a built-in makes an override that
 * Reset removes. Duplicate copies any adapter under a new id; Delete removes yours. There is no approval step.
 */
import { computed, onMounted, ref } from 'vue'
import { importsAPI } from '../api/imports'
import { openTextFile, saveTextFile } from '../api/configio'
import { useImportsStore } from '../stores/imports'
import { useStudioStore } from '../stores/studio'
import { useToastStore, errorText } from '../stores/toast'
import { t } from '../i18n'

const store = useImportsStore()
const studio = useStudioStore()
const toast = useToastStore()
const error = ref(null)
const busy = ref(false), fileInput = ref(null)
const modifiedCount = computed(() => store.adapters.filter((a) => a.builtin && a.modified).length)
/** Reset to Default: every built-in you changed (edited or renamed) goes back to the shipped one; adapters of your own are not touched. */
async function resetAll() {
  const ids = store.adapters.filter((a) => a.builtin && a.modified).map((a) => a.id)
  if (!ids.length || !window.confirm(t('adapters.confirmResetAll', { ids: ids.join(', ') }))) return
  busy.value = true; error.value = null
  try { for (const id of ids) await importsAPI.remove(id); toast.success(t('adapters.resetDone', { n: ids.length })); await store.loadAdapters() } catch (e) { error.value = errorText(e) } finally { busy.value = false }
}
const renaming = ref(''), draft = ref('')   // the adapter whose name is being edited in its row, and the text
const KIND_KEY = { 'shot-pack': 'kindShotPack', round: 'kindRound', output: 'kindOutput' }
function startRename(a) { renaming.value = a.id; draft.value = a.name }
async function saveName(a) {
  busy.value = true; error.value = null
  try { await importsAPI.rename(a.id, { name: draft.value.trim() }); renaming.value = ''; toast.success(t('adapters.renamed', { id: a.id })); await store.loadAdapters() } catch (e) { error.value = errorText(e) } finally { busy.value = false }
}
/** Export Adapters: your adapters and the built-ins you changed, with their prompts, as one file to give someone (Binc). */
async function doExport() {
  busy.value = true; error.value = null
  try {
    const bundle = await importsAPI.exportAdapters({})
    if (!bundle.adapters.length) { toast.success(t('adapters.exportNone')); return }
    const r = await saveTextFile(`runpod-manager-adapters-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(bundle, null, 2) + '\n')
    if (!r?.canceled) toast.success(t('adapters.exported', { n: bundle.adapters.length }))
  } catch (e) { error.value = errorText(e) } finally { busy.value = false }
}
/** Import Adapters: the native Open dialog in the app, a file input in a browser. */
async function pickFile() {
  const native = await openTextFile()
  if (native) { if (!native.canceled && native.text) await importText(native.text); return }
  fileInput.value?.click()
}
async function onFile(ev) {
  const f = ev.target.files?.[0]; ev.target.value = ''
  if (f) await importText(await f.text())
}
async function importText(text) {
  busy.value = true; error.value = null
  try {
    let bundle; try { bundle = JSON.parse(text) } catch { throw new Error(t('adapters.importNotJson')) }
    let r = await importsAPI.importAdapters(bundle, {})
    if (r.differs.length && window.confirm(t('adapters.importOverwrite', { ids: r.differs.join(', ') }))) {
      const again = await importsAPI.importAdapters(bundle, { overwrite: true })
      r = { imported: [...r.imported, ...again.imported], same: r.same, differs: [], errors: [...r.errors, ...again.errors] }
    }
    toast.success(t('adapters.imported', { n: r.imported.length, same: r.same.length, differs: r.differs.length }))
    if (r.errors.length) error.value = r.errors.map((x) => `${x.id}: ${x.why}`).join('\n')
    await store.loadAdapters()
  } catch (e) { error.value = errorText(e) } finally { busy.value = false }
}
onMounted(() => store.loadAdapters())

async function del(a) {
  if (!window.confirm(t(a.builtin ? 'studio.confirmReset' : 'adapters.confirmDelete', { id: a.id }))) return
  try { await importsAPI.remove(a.id); toast.success(t(a.builtin ? 'studio.wasReset' : 'adapters.deleted', { id: a.id })); await store.loadAdapters() } catch (e) { error.value = errorText(e) }
}
</script>
