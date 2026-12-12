<template>
  <div ref="rootRef" data-testid="storage-adapters">
    <BAlert :model-value="true" variant="info" class="small py-2 mb-3"><i class="fa-solid fa-circle-info me-2"></i>{{ $t('storage.hint') }}</BAlert>
    <div v-if="old" class="alert alert-info small" data-testid="storage-restart">{{ restart }}</div>
    <BAlert v-if="error" :model-value="true" variant="danger" dismissible class="small py-2" data-testid="storage-error" @update:model-value="error = ''">{{ error }}</BAlert>
    <div class="d-flex align-items-center mb-2">
      <span class="small text-body-secondary" data-testid="storage-count">{{ $t('storage.count', { n: shown.length }) }}</span>
      <BButton size="sm" variant="outline-light" class="ms-auto text-nowrap" data-testid="storage-add" @click="startAdd"><i class="fa-solid fa-plus me-1"></i>{{ $t('storage.add') }}</BButton>
    </div>

    <!-- Add Storage -->
    <StorageAddForm v-if="adding" @saved="added" @cancel="adding = false" @error="(m) => { error = m }" />
    <div v-for="a in shown" :key="a.id" class="border rounded p-2 mb-2" :class="{ 'storage-over': overId === a.id && dragId && dragId !== a.id, 'opacity-50': dragId === a.id }" data-testid="storage-card" :data-id="a.id" :data-enabled="isOn(a) ? 'true' : 'false'" @dragover.prevent="overId = a.id" @drop.prevent="dropOn(a.id)">
      <div class="d-flex align-items-center gap-2 flex-wrap">
        <span class="text-body-secondary" style="cursor: grab" draggable="true" role="button" :title="$t('storage.dragHandle')" :aria-label="$t('storage.dragHandle')" data-testid="storage-handle" @dragstart="dragStart($event, a.id)" @dragend="fromId = ''; dragId = overId = ''"><i class="fa-solid fa-grip-vertical"></i></span>
        <BFormCheckbox v-if="a.kind !== 'publish'" :key="`${a.id}:${gen}`" :model-value="isOn(a)" switch class="mb-0" :aria-label="$t('storage.switch', { name: label(a) })" :disabled="!!busy" data-testid="storage-enabled" @update:model-value="(v) => flip(a, v)" />
        <template v-if="renaming === a.id">
          <BFormInput :model-value="nameOf(a)" size="sm" style="max-width: 18rem" maxlength="60" autofocus data-testid="storage-rename-input" @update:model-value="(v) => setName(a, v)" @keyup.enter="renaming = ''" @keyup.esc="cancelName(a)" />
          <BButton size="sm" variant="outline-light" data-testid="storage-rename-done" @click="renaming = ''">{{ $t('storage.renameDone') }}</BButton>
          <BButton size="sm" variant="outline-light" data-testid="storage-rename-cancel" @click="cancelName(a)">{{ $t('storage.cancel') }}</BButton>
        </template>
        <template v-else>
          <span class="fw-semibold" data-testid="storage-name">{{ label(a) }}</span>
          <BButton size="sm" variant="link" class="p-0 text-body-secondary" :title="$t('storage.rename')" :aria-label="$t('storage.rename')" data-testid="storage-rename" @click="startRename(a)"><i class="fa-solid fa-pen"></i></BButton>
        </template> <code class="small text-body-secondary">{{ a.id }}</code>
        <BBadge v-if="isDefault(a)" variant="primary" class="fw-normal" data-testid="storage-default-badge">{{ $t('storage.defaultBadge') }}</BBadge>
        <BBadge v-if="pending(a)" variant="warning" class="fw-normal" data-testid="storage-unsaved">{{ $t('storage.unsaved') }}</BBadge>
        <BBadge :variant="a.ready ? 'success' : 'secondary'" class="fw-normal" data-testid="storage-ready">{{ a.ready ? $t('storage.ready') : $t('storage.notReady') }}</BBadge>
        <BBadge :variant="a.builtin ? 'secondary' : 'info'" class="fw-normal">{{ a.builtin ? $t('storage.builtin') : $t('storage.yours') }}</BBadge>
        <span v-if="a.problem && !a.ready" class="small text-warning" data-testid="storage-problem">{{ a.problem }}</span>
        <span class="ms-auto small font-monospace text-body-secondary text-truncate" style="max-width: 24rem" data-testid="storage-dest">{{ dest(a) }}</span>
      </div>

      <div v-if="a.kind === 'wasabi' || a.kind === 'custom'" class="mt-2 d-flex align-items-center gap-2" data-testid="storage-default-row">
        <BFormCheckbox :key="`def:${a.id}:${gen}`" :model-value="isDefault(a)" switch class="mb-0" :disabled="!!busy" data-testid="storage-default" @update:model-value="(on) => setDef(a, on)">{{ $t('storage.defaultSwitch') }}</BFormCheckbox>
        <span class="small text-body-secondary">{{ $t('storage.defaultHelp') }}</span>
      </div>

      <!-- Publishing's destination: its form lives here now (the slot), the values stay where Publishing keeps them -->
      <!-- One Panama bucket, two roles (docs/ADR-065): the bucket, region and keys once, then Pull Rounds and Publish Returns each with its own switch -->
      <div v-if="a.kind === 'publish'" class="mt-2" data-testid="storage-publish-body">
        <div data-testid="storage-panama-body"><slot name="panama"></slot></div>
        <div v-if="pan" class="border rounded p-2 mt-3" data-testid="storage-role-pull">
          <BFormCheckbox :key="`pull:${pan.id}:${gen}`" :model-value="isOn(pan)" switch class="mb-1 fw-semibold" :disabled="!!busy" data-testid="storage-enabled-panama" @update:model-value="(v) => flip(pan, v)">{{ $t('storage.rolePull') }}</BFormCheckbox>
          <div class="small text-body-secondary mb-2">{{ $t('storage.rolePullHelp') }}</div>
          <slot name="panama-pull"></slot>
        </div>
        <div class="border rounded p-2 mt-3" data-testid="storage-role-publish">
          <BFormCheckbox :key="`pub:${a.id}:${gen}`" :model-value="isOn(a)" switch class="mb-1 fw-semibold" :disabled="!!busy" data-testid="storage-enabled-publish" @update:model-value="(v) => flip(a, v)">{{ $t('storage.rolePublish') }}</BFormCheckbox>
          <div class="small text-body-secondary mb-2">{{ $t('storage.rolePublishHelp') }}</div>
          <slot name="publish"></slot>
        </div>
      </div>
      <div v-else class="mt-2" :data-testid="`storage-body-${a.id}`">
        <div v-if="a.kind === 'wasabi'" class="small text-body-secondary mb-2">{{ $t('storage.wasabiHint') }}</div>
        <BRow class="g-2">
          <BCol md="6"><BFormGroup :label="$t('storage.bucket')"><BFormInput v-model.trim="forms[a.id].bucket" size="sm" class="font-monospace" data-testid="storage-bucket" /></BFormGroup></BCol>
          <BCol md="6"><BFormGroup :label="$t('storage.prefix')"><BFormInput v-model.trim="forms[a.id].prefix" size="sm" class="font-monospace" data-testid="storage-prefix" /></BFormGroup></BCol>
          <BCol md="4"><BFormGroup :label="$t('storage.region')"><BFormInput v-model.trim="forms[a.id].region" size="sm" class="font-monospace" data-testid="storage-region" /></BFormGroup></BCol>
          <BCol md="8"><BFormGroup :label="$t('storage.endpoint')" :description="$t('storage.endpointHelp')"><BFormInput v-model.trim="forms[a.id].endpoint" size="sm" class="font-monospace" :placeholder="a.endpoint || 'https://'" data-testid="storage-endpoint" /></BFormGroup></BCol>
          <BCol md="6"><BFormGroup :label="$t('storage.accessKey')"><BFormInput v-model.trim="forms[a.id].access_key_id" type="password" autocomplete="off" size="sm" class="font-monospace" :placeholder="hint(a)" data-testid="storage-access-key" /></BFormGroup></BCol>
          <BCol md="6"><BFormGroup :label="$t('storage.secretKey')"><BFormInput v-model.trim="forms[a.id].secret_access_key" type="password" autocomplete="off" size="sm" class="font-monospace" :placeholder="hint(a)" data-testid="storage-secret-key" /></BFormGroup></BCol>
        </BRow>
        <div class="d-flex align-items-center gap-2 mt-2 flex-wrap">
          <BButton size="sm" variant="outline-light" :disabled="testing === a.id || changed(a)" data-testid="storage-test" @click="runTest(a)"><BSpinner v-if="testing === a.id" small class="me-1" />{{ $t('storage.test') }}</BButton>
          <BButton v-if="!a.builtin" size="sm" variant="outline-danger" data-testid="storage-delete" @click="del(a)"><i class="fa-solid fa-trash me-1"></i>{{ $t('storage.delete') }}</BButton>
          <span v-if="results[a.id]" class="small" :class="results[a.id].ok ? 'text-success' : 'text-danger'" data-testid="storage-test-result">{{ results[a.id].ok ? $t('storage.testOk', { detail: results[a.id].detail }) : $t('storage.testFail', { detail: results[a.id].detail }) }}</span>
        </div>
      </div>
    </div>

    <div v-if="!adapters.some((a) => !a.builtin)" class="small text-body-secondary" data-testid="storage-none">{{ $t('storage.none') }}</div>
  </div>
</template>

<script setup>
/**
 * StorageAdapters — Default Configuration > Adapters > Storage (docs/ADR-063): every S3-compatible storage with its on/off switch. The publish destination's form is the
 * `publish` slot (it keeps saving with the window's one Save), Panama's form (the BH bucket keys, bucket, region, profile and pull on start) is the `panama` slot, Wasabi and the ones you add are edited here.
 * Nothing here is written when it is clicked (Lucas, 2026-12-12: "if form changes state we enable save button, period"): the switches, the default, the order the cards are dragged into, a new title
 * and each card's fields are a draft, and the window's one Save (utils/windowsave.js) writes them. Add Storage is the one exception: it makes a storage, with its own button.
 */
import { computed, nextTick, onMounted, reactive, ref } from 'vue'
import { storageAPI, RESTART } from '../api/storage'
import StorageAddForm from './StorageAddForm.vue'
import { useConfirmStore } from '../stores/confirm'
import { errorText } from '../stores/toast'
import { useWindowSave } from '../utils/windowsave'
import { t } from '../i18n'

const confirm = useConfirmStore()
const rootRef = ref(null)
const pan = computed(() => adapters.value.find((a) => a.kind === 'panama'))
const dragId = ref(''), overId = ref(''), renaming = ref('')
const adapters = ref([]), old = ref(false), error = ref(''), busy = ref(''), testing = ref(''), adding = ref(false)
const restart = RESTART, gen = ref(0)   // a refused switch re-draws the checkbox so it shows what is saved
const forms = reactive({}), results = reactive({})
// The drafts: a switch, the default, the order and a title are what the person chose and the core has not been told yet.
const enabledDraft = reactive({}), names = reactive({}), defaultDraft = ref(undefined), orderDraft = ref(null)   // defaultDraft: undefined = unchanged, '' = none, or an id; orderDraft: null = unchanged, or the ids in the order dragged
const FIELDS = ['bucket', 'prefix', 'region', 'endpoint']
const label = (a) => nameOf(a)
const isOn = (a) => (a.id in enabledDraft ? enabledDraft[a.id] : a.enabled)
const isDefault = (a) => (defaultDraft.value === undefined ? !!a.default : defaultDraft.value === a.id)
const nameOf = (a) => (a.id in names ? names[a.id] : a.name)
const ordered = computed(() => { const o = orderDraft.value; return o ? [...adapters.value].sort((x, y) => o.indexOf(x.id) - o.indexOf(y.id)) : adapters.value })
const shown = computed(() => ordered.value.filter((a) => a.kind !== 'panama'))   // the Panama exchange is a role of the publish card (docs/ADR-065)
const dest = (a) => (a.bucket ? `s3://${a.bucket}/${a.prefix || ''}${a.endpoint ? `  ·  ${a.endpoint}` : ''}` : '')
const hint = (a) => (a.key_hint ? t('storage.keysSaved', { hint: a.key_hint }) : '')
const blank = (a) => ({ ...Object.fromEntries(FIELDS.map((k) => [k, k === 'endpoint' ? (a.builtin ? '' : a.endpoint) : a[k] || ''])), access_key_id: '', secret_access_key: '' })
const isForm = (a) => a.kind === 'wasabi' || a.kind === 'custom'
const changed = (a) => { const f = forms[a.id]; return !!f && (!!f.access_key_id || !!f.secret_access_key || FIELDS.some((k) => f[k] !== (k === 'endpoint' ? (a.builtin ? '' : a.endpoint) : a[k] || ''))) }
/** Whether a card has anything unsaved: its fields, its switch (the publish card carries the Panama role's too), its title or the default. */
const pending = (a) => changed(a) || a.id in enabledDraft || (a.kind === 'publish' && !!pan.value && pan.value.id in enabledDraft) || a.id in names || (defaultDraft.value !== undefined && isDefault(a) !== !!a.default)
/** A list from the core replaces what is shown; a card's fields keep what was typed unless that card was just saved, and a draft that now equals what is saved (or belongs to a storage that is gone) is dropped. */
function fill(list, saved = []) {
  const keep = new Set(adapters.value.filter((a) => changed(a) && !saved.includes(a.id)).map((a) => a.id))
  adapters.value = list
  for (const a of list) if (isForm(a) && !keep.has(a.id)) forms[a.id] = blank(a)
  const by = new Map(list.map((a) => [a.id, a]))
  for (const id of Object.keys(enabledDraft)) if (!by.has(id) || by.get(id).enabled === enabledDraft[id]) delete enabledDraft[id]
  for (const id of Object.keys(names)) if (!by.has(id) || by.get(id).name === names[id].trim()) delete names[id]
  const def = list.find((a) => a.default)?.id || ''
  if (defaultDraft.value !== undefined && (defaultDraft.value === def || (defaultDraft.value && !by.has(defaultDraft.value)))) defaultDraft.value = undefined
  if (orderDraft.value) {   // a storage that was added is first (Add Storage puts it there); one that is gone is dropped
    const ids = list.map((a) => a.id), o = orderDraft.value.filter((id) => by.has(id))
    for (const id of ids) if (!o.includes(id)) o.unshift(id)
    orderDraft.value = sameShown(o, list) ? null : o
  }
}
const load = async () => { try { const r = await storageAPI.list(); old.value = r.old; fill(r.adapters) } catch (e) { error.value = errorText(e) } }
onMounted(load)
defineExpose({ load })
function startRename(a) { renaming.value = a.id }
function setName(a, v) { if (String(v).trim() === a.name) delete names[a.id]; else names[a.id] = String(v) }
function cancelName(a) { delete names[a.id]; renaming.value = '' }
/** The order on screen is the order of the cards shown (the Panama exchange rides with the publish card and is not a card): the same sequence of those as is saved is no change. */
const sameShown = (ids, list) => ids.filter((id) => list.find((a) => a.id === id)?.kind !== 'panama').join() === list.filter((a) => a.kind !== 'panama').map((a) => a.id).join()
let fromId = ''
function dragStart(e, id) { fromId = id; setTimeout(() => { dragId.value = id }, 0); try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); const card = e.target.closest('[data-testid="storage-card"]'); if (card && e.dataTransfer.setDragImage) e.dataTransfer.setDragImage(card, 12, 12) } catch { /* a browser without it */ } }
function dropOn(id) {
  const from = fromId; fromId = ''; dragId.value = overId.value = ''
  if (!from || from === id) return
  const ids = ordered.value.map((a) => a.id), i = ids.indexOf(from); ids.splice(i, 1); ids.splice(ids.indexOf(id) + (i < ids.indexOf(id) ? 1 : 0), 0, from)
  orderDraft.value = sameShown(ids, adapters.value) ? null : ids
}
function setDef(a, on) {
  const next = on ? a.id : '', saved = adapters.value.find((x) => x.default)?.id || ''
  defaultDraft.value = next === saved ? undefined : next
}
function flip(a, on) { if (on === a.enabled) delete enabledDraft[a.id]; else enabledDraft[a.id] = !!on }
/** The window's Save: titles, then each card's fields, then the switches, the default and the order; the first refusal stops it and its reason shows here (a refused switch goes back to what is saved). */
async function saveDrafts() {
  error.value = ''; busy.value = '*'
  try {
    for (const id of Object.keys(names)) if (id in names) fill((await storageAPI.save({ id, name: names[id].trim() })).adapters)
    for (const a of adapters.value.filter(changed)) {
      const f = forms[a.id]
      const r = await storageAPI.save({ id: a.id, ...Object.fromEntries(FIELDS.map((k) => [k, f[k]])), ...(f.access_key_id ? { access_key_id: f.access_key_id } : {}), ...(f.secret_access_key ? { secret_access_key: f.secret_access_key } : {}) })
      delete results[a.id]; fill(r.adapters, [a.id])
    }
    for (const id of Object.keys(enabledDraft)) {
      if (!(id in enabledDraft)) continue
      try { fill((await storageAPI.setEnabled(id, enabledDraft[id])).adapters) } catch (e) { delete enabledDraft[id]; gen.value++; throw e }
    }
    if (defaultDraft.value !== undefined) {
      try { fill((await storageAPI.setDefault(defaultDraft.value)).adapters) } catch (e) { defaultDraft.value = undefined; gen.value++; throw e }
    }
    if (orderDraft.value) { fill((await storageAPI.reorder(orderDraft.value)).adapters) }
    return true
  } catch (e) { error.value = errorText(e); return false } finally { busy.value = '' }
}
useWindowSave(() => adapters.value.some(changed) || Object.keys(enabledDraft).length > 0 || Object.keys(names).length > 0 || defaultDraft.value !== undefined || orderDraft.value !== null, saveDrafts)
async function runTest(a) {
  testing.value = a.id; delete results[a.id]
  try { results[a.id] = await storageAPI.test(a.id) } catch (e) { results[a.id] = { ok: false, detail: errorText(e) } } finally { testing.value = '' }
}
async function del(a) {
  if (!(await confirm.ask(t('storage.confirmDelete', { name: a.name }), { title: t('storage.delete') }))) return
  try { fill((await storageAPI.remove(a.id)).adapters) } catch (e) { error.value = errorText(e) }
}
const startAdd = () => { adding.value = true }
function added({ adapters: list, fresh }) {
  adding.value = false; error.value = ''; fill(list)
  if (fresh) nextTick(() => rootRef.value?.querySelector(`[data-testid="storage-card"][data-id="${fresh}"]`)?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }))
}
</script>
