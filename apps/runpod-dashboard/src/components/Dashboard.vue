<template>
  <div class="d-flex flex-column gap-4">
    <BAlert v-if="!settings.ready" :model-value="true" variant="warning" class="mb-0" data-testid="key-required">
      <i class="fa-solid fa-key me-2"></i>{{ $t('dashboard.keyRequired') }}
      <BButton size="sm" variant="warning" class="ms-2" data-testid="key-required-open" @click="ui.configOpen = true">{{ $t('dashboard.keyRequiredOpen') }}</BButton>
    </BAlert>
    <!-- Create pod: the card header is the collapse trigger -->
    <BCard v-if="settings.ready" no-body>
      <button
        type="button"
        class="card-header card-header-toggle d-flex align-items-center"
        :aria-expanded="showCreateForm"
        aria-controls="create-pod-form"
        data-testid="create-pod-toggle"
        @click="toggleCreateForm"
      >
        <span class="fw-semibold">{{ $t('dashboard.createPod') }}</span>
        <i class="fa-solid fa-chevron-right ms-auto"></i>
      </button>
      <BCollapse id="create-pod-form" v-model="showCreateForm">
        <BCardBody>
          <PodForm ref="podForm" @pod-created="handlePodCreated" />
        </BCardBody>
      </BCollapse>
    </BCard>

    <PodWatchList />

    <!-- Pods. Grouped by round (ADR-039: a round holds a series of pods; each round is a collapsible list, empty ones too) and/or by datacenter. -->
    <BCard no-body data-testid="pods-card">
      <BCardHeader>
        <div class="d-flex align-items-center">
        <span class="fw-semibold">{{ byRound ? $t('dashboard.rounds') : $t('dashboard.pods') }}</span>
        <BButton variant="success" size="sm" class="ms-3" :disabled="!settings.ready" :title="$t('app.importRoundTitle')" data-testid="open-import-round" @click="ui.importRoundOpen = true">
          <i class="fa-solid fa-cloud-arrow-down me-1"></i>{{ $t('app.importRound') }}
        </BButton>
        <BButton :variant="selecting ? 'secondary' : 'outline-danger'" size="sm" class="ms-2" :disabled="!selecting && !stoppedPods.length" :title="$t('dashboard.selectStoppedTitle')" data-testid="pods-select-toggle" @click="selecting ? endSelecting() : (selecting = true)">
          <i class="fa-regular fa-square-check me-1"></i>{{ selecting ? $t('dashboard.selectDone') : $t('dashboard.selectStopped') }}
        </BButton>
        <div class="input-group input-group-sm ms-3" style="max-width: 18rem">
          <input v-model="roundFilter" type="search" class="form-control" list="pods-round-options" :placeholder="$t('dashboard.filterRound')" :aria-label="$t('dashboard.filterRound')" data-testid="pods-round-filter" @keydown.esc="roundFilter = ''" />
          <button v-if="roundFilter" type="button" class="btn btn-outline-light" :title="$t('dashboard.filterClear')" :aria-label="$t('dashboard.filterClear')" data-testid="pods-round-filter-clear" @click="roundFilter = ''"><i class="fa-solid fa-xmark"></i></button>
          <datalist id="pods-round-options"><option v-for="r in roundNames" :key="r.round" :value="r.round">{{ r.label }}</option></datalist>
        </div>
        <button type="button" class="btn btn-sm btn-outline-light ms-auto me-3" :aria-expanded="viewOpen ? 'true' : 'false'" aria-controls="pods-view-row" data-testid="pods-view-toggle" @click="viewOpen = !viewOpen"><i class="fa-solid me-1" :class="viewOpen ? 'fa-chevron-up' : 'fa-chevron-down'"></i>{{ $t('dashboard.viewOptions') }}</button>
        <BBadge variant="secondary" pill data-testid="pods-count">{{ filtering ? $t('dashboard.filterCount', { n: shownPods.length, total: pods.pods.length }) : pods.pods.length }}</BBadge>
        </div>
        <div v-if="viewOpen" id="pods-view-row" class="d-flex align-items-center flex-wrap gap-4 mt-2 pt-2 border-top" data-testid="pods-view-row">
          <BFormCheckbox v-model="byRound" switch class="mb-0 small" data-testid="pods-round-toggle">{{ $t('dashboard.groupByRound') }}</BFormCheckbox>
          <BFormCheckbox v-if="byRound && emptyCount" v-model="showEmpty" switch class="mb-0 small" data-testid="pods-empty-toggle">{{ $t('dashboard.showEmpty', { n: emptyCount }) }}</BFormCheckbox>
          <BFormCheckbox v-model="grouped" switch class="mb-0 small" data-testid="pods-group-toggle">{{ $t('dashboard.groupByDatacenter') }}</BFormCheckbox>
          <BFormCheckbox v-model="stacked" switch class="mb-0 small" data-testid="pods-stack-toggle">{{ $t('dashboard.stackRuns') }}</BFormCheckbox>
        </div>
      </BCardHeader>
      <BCardBody>
        <div v-if="selecting" class="d-flex align-items-center flex-wrap gap-2 mb-3 py-2 bg-body select-bar" data-testid="pods-select-bar">
          <span class="small" data-testid="pods-select-count">{{ $t('dashboard.selectedCount', { n: picked.size, total: stoppedPods.length }) }}</span>
          <BButton size="sm" variant="outline-light" :disabled="!stoppedPods.length" data-testid="pods-select-all" @click="pickAllStopped">{{ $t('dashboard.selectAllStopped') }}</BButton>
          <BButton size="sm" variant="outline-light" :disabled="!picked.size" data-testid="pods-select-clear" @click="picked = new Set()">{{ $t('dashboard.selectClear') }}</BButton>
          <BButton size="sm" variant="outline-light" class="ms-auto" data-testid="pods-select-exit" @click="endSelecting"><i class="fa-solid fa-xmark me-1"></i>{{ $t('dashboard.selectExit') }}</BButton>
          <BButton size="sm" variant="danger" :disabled="!picked.size" data-testid="pods-delete-selected" @click="deletePicked"><i class="fa-solid fa-trash me-1"></i>{{ $t('dashboard.deleteSelected', { n: picked.size }) }}</BButton>
        </div>
        <BAlert :model-value="!!deleting.total" variant="warning" class="small py-2" data-testid="pods-deleting">
          <span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>{{ $t('dashboard.deletingPods', { done: deleting.done, total: deleting.total }) }}
        </BAlert>
        <div v-if="!sections.length" class="text-center text-body-secondary py-4" data-testid="pods-empty">
          {{ filtering && pods.pods.length ? $t('dashboard.filterNone', { q: roundFilter.trim() }) : $t('dashboard.noPods') }}
        </div>
        <div v-else data-testid="pod-list">
          <section v-for="sec in sections" :key="sec.key" class="round-section mb-3" :class="{ 'drop-over': dragId && overKey === sec.key }" data-testid="round-section" :data-round="sec.round ?? ''" @dragover="onDragOver($event, sec)" @dragleave="onDragLeave(sec)" @drop="onDrop($event, sec)">
            <div v-if="byRound" class="d-flex align-items-center gap-2 round-head" :class="{ 'mb-2': !isCollapsed(sec) }">
              <button type="button" class="btn btn-link p-0 text-body d-flex align-items-center gap-2 text-decoration-none" :aria-expanded="!isCollapsed(sec)" data-testid="round-toggle" @click="toggleRound(sec)">
                <i class="fa-solid fa-chevron-right fa-xs round-chevron" :class="{ open: !isCollapsed(sec) }"></i>
                <i class="fa-solid" :class="sec.round ? 'fa-film' : 'fa-circle-question'"></i>
                <span v-if="renamingRound !== sec.round" class="fw-semibold" data-testid="round-title" :title="sec.round && sec.label !== sec.round ? sec.round : ''">{{ sec.label }}</span>
              </button>
              <template v-if="sec.round && renamingRound !== sec.round">
                <div class="ms-auto d-flex align-items-center gap-2" data-testid="round-actions">
                  <button type="button" class="btn btn-sm btn-outline-light py-0 text-nowrap" :title="$t('dashboard.roundReimport')" :aria-label="$t('dashboard.roundReimport')" :disabled="!settings.ready" data-testid="round-reimport" @click="reimportRound(sec)"><i class="fa-solid fa-cloud-arrow-down me-1"></i>{{ $t('dashboard.roundReimportLabel') }}</button>
                  <button type="button" class="btn btn-sm btn-outline-success py-0 text-nowrap" :title="runningPod(sec) ? $t('dashboard.roundRunTitle', { name: runningPod(sec).name }) : $t('dashboard.roundRunNoPod')" :aria-label="$t('dashboard.roundRun')" data-testid="round-run-workflows" @click="runRound(sec)"><i class="fa-solid fa-play me-1"></i>{{ $t('dashboard.roundRun') }}</button>
                  <button type="button" class="btn btn-sm btn-outline-danger py-0" :title="$t('dashboard.roundDelete')" :aria-label="$t('dashboard.roundDelete')" data-testid="round-delete" @click="deleteRound(sec)"><i class="fa-solid fa-trash"></i></button>
                  <button type="button" class="btn btn-sm btn-outline-light py-0" :title="$t('dashboard.roundRename')" :aria-label="$t('dashboard.roundRename')" data-testid="round-rename" @click="startRenameRound(sec)"><i class="fa-solid fa-pencil"></i></button>
                </div>
              </template>
              <div v-else-if="sec.round" class="input-group input-group-sm" style="max-width: 24rem">
                <input v-model="roundDraft" type="text" class="form-control" maxlength="80" :placeholder="sec.round" :aria-label="$t('dashboard.roundRename')" data-testid="round-rename-input" @keydown.enter="saveRenameRound(sec)" @keydown.esc="renamingRound = ''" />
                <button type="button" class="btn btn-primary" :title="$t('dashboard.roundRenameSave')" :disabled="(roundDraft.trim() || sec.round) === sec.label" data-testid="round-rename-save" @click="saveRenameRound(sec)"><i class="fa-solid fa-check"></i></button>
                <button type="button" class="btn btn-outline-light" data-testid="round-rename-cancel" @click="renamingRound = ''"><i class="fa-solid fa-xmark"></i></button>
              </div>
              <BBadge variant="secondary" pill class="fw-normal" :class="{ 'ms-auto': !sec.round || renamingRound === sec.round }" data-testid="round-count">{{ $t('dashboard.roundPods', { n: sec.pods.length }) }}</BBadge>
            </div>
            <div v-show="!byRound || !isCollapsed(sec)" data-testid="round-body">
              <div v-if="!sec.pods.length && !sec.waiting.length" class="small text-body-secondary py-2" data-testid="round-empty">
                <template v-if="facts(sec.round).length"><span v-for="f in facts(sec.round)" :key="f" class="badge text-bg-secondary fw-normal me-2" data-testid="round-fact">{{ f }}</span></template>
                <template v-if="!facts(sec.round).length">{{ $t('dashboard.roundEmpty') }}</template>
              </div>
              <BRow v-else-if="!grouped" class="g-3" data-testid="round-pod-list">
                <BCol v-for="item in tiles(sec.pods)" :key="item.key" md="6" xl="4">
                  <PodStackCard v-if="item.stack" :name="item.stack" :pods="item.pods" @open="openStack = item.stack" @outputs="stackOutputs(item.pods)" @logs="stackLogs = { name: item.stack, ids: item.pods.map((x) => x.id) }" @delete="deleteStack(item.pods)" :handle="byRound" @dragstart="(e) => onStackDrag(e, item)" @dragend="dragId = ''; dragStack = null; overKey = null" />
                  <template v-for="pod in item.stack ? [] : [item.pod]" :key="pod.id"><div class="pod-drag" :class="{ dragging: dragId === pod.id, picked: selecting && picked.has(pod.id) }" data-testid="pod-drag" :data-pod="pod.id"><PodCard :pod="pod" :selectable="selecting && pod.status === 'stopped'" :picked="picked.has(pod.id)" @pick="togglePick(pod.id)" :busy="pods.busyPodId === pod.id" :rounds="roundNames" :handle="byRound" @dragstart="(e) => onDragStart(e, pod)" @dragend="dragId = ''; overKey = null" @stop="pods.stop(pod.id)" @resume="pods.resume(pod.id)" @delete="pods.remove(pod.id)" @rename="(name) => pods.rename(pod.id, name)" @round="(rd) => pods.setRound(pod.id, rd)" @shot="(sh) => pods.setShot(pod.id, sh)" /></div></template>
                </BCol>
              </BRow>
              <template v-else>
                <section v-for="g in dcGroups(sec.pods)" :key="g.dc" class="pod-group mb-3" data-testid="pod-group" :data-dc="g.dc">
                  <h6 class="d-flex align-items-center gap-2 text-body-secondary mb-2" data-testid="pod-group-title"><i class="fa-solid fa-location-dot"></i><span class="font-monospace">{{ g.dc || $t('dashboard.noDatacenter') }}</span><BBadge variant="secondary" pill class="fw-normal">{{ g.pods.length }}</BBadge></h6>
                  <BRow class="g-3">
                    <BCol v-for="item in tiles(g.pods)" :key="item.key" md="6" xl="4">
                      <PodStackCard v-if="item.stack" :name="item.stack" :pods="item.pods" @open="openStack = item.stack" @outputs="stackOutputs(item.pods)" @logs="stackLogs = { name: item.stack, ids: item.pods.map((x) => x.id) }" @delete="deleteStack(item.pods)" :handle="byRound" @dragstart="(e) => onStackDrag(e, item)" @dragend="dragId = ''; dragStack = null; overKey = null" />
                      <template v-for="pod in item.stack ? [] : [item.pod]" :key="pod.id"><div class="pod-drag" :class="{ dragging: dragId === pod.id, picked: selecting && picked.has(pod.id) }" data-testid="pod-drag" :data-pod="pod.id"><PodCard :pod="pod" :selectable="selecting && pod.status === 'stopped'" :picked="picked.has(pod.id)" @pick="togglePick(pod.id)" :busy="pods.busyPodId === pod.id" :rounds="roundNames" :handle="byRound" @dragstart="(e) => onDragStart(e, pod)" @dragend="dragId = ''; overKey = null" @stop="pods.stop(pod.id)" @resume="pods.resume(pod.id)" @delete="pods.remove(pod.id)" @rename="(name) => pods.rename(pod.id, name)" @round="(rd) => pods.setRound(pod.id, rd)" @shot="(sh) => pods.setShot(pod.id, sh)" /></div></template>
                    </BCol>
                  </BRow>
                </section>
              </template>
              <!-- after the pods: the running ones are the ones that cost money, and a long queue must not push them off the screen -->
              <template v-for="g in waitGroups(sec.waiting)" :key="g.round">
                <PodWaitGroup v-if="g.tasks.length > 3" :round="g.round" :tasks="g.tasks" class="mt-3" />
                <BRow v-else class="g-3 mt-0 mb-3" data-testid="pod-wait-list">
                  <BCol v-for="w in g.tasks" :key="w.id" md="6" xl="4"><PodWaitCard :task="w" /></BCol>
                </BRow>
              </template>
            </div>
          </section>
        </div>
      </BCardBody>
    </BCard>

    <BModal :model-value="!!stackedPods.length" size="xl" scrollable no-footer :title="$t('dashboard.stackTitle', { name: openStack, n: stackedPods.length })" data-testid="pod-stack-modal" @update:model-value="(v) => !v && (openStack = '')">
      <BRow class="g-3" data-testid="pod-stack-list">
        <BCol v-for="pod in stackedPods" :key="pod.id" lg="6"><div class="pod-drag" :class="{ dragging: dragId === pod.id, picked: selecting && picked.has(pod.id) }" data-testid="pod-drag" :data-pod="pod.id"><PodCard :pod="pod" :selectable="selecting && pod.status === 'stopped'" :picked="picked.has(pod.id)" @pick="togglePick(pod.id)" :busy="pods.busyPodId === pod.id" :rounds="roundNames" :handle="false" @dragstart="(e) => onDragStart(e, pod)" @dragend="dragId = ''; overKey = null" @stop="pods.stop(pod.id)" @resume="pods.resume(pod.id)" @delete="pods.remove(pod.id)" @rename="(name) => pods.rename(pod.id, name)" @round="(rd) => pods.setRound(pod.id, rd)" @shot="(sh) => pods.setShot(pod.id, sh)" /></div></BCol>
      </BRow>
    </BModal>

    <!-- a stacked pod has no card on the page: its Outputs and Run Workflows windows live on a card, so one is mounted out of sight for the pod asked about -->
    <div v-if="hostPods.length" class="d-none" data-testid="pod-stack-host">
      <template v-for="pod in hostPods" :key="pod.id"><div class="pod-drag" :class="{ dragging: dragId === pod.id, picked: selecting && picked.has(pod.id) }" ><PodCard :pod="pod" :selectable="selecting && pod.status === 'stopped'" :picked="picked.has(pod.id)" @pick="togglePick(pod.id)" :busy="pods.busyPodId === pod.id" :rounds="roundNames" :handle="false" @dragstart="(e) => onDragStart(e, pod)" @dragend="dragId = ''; overKey = null" @stop="pods.stop(pod.id)" @resume="pods.resume(pod.id)" @delete="pods.remove(pod.id)" @rename="(name) => pods.rename(pod.id, name)" @round="(rd) => pods.setRound(pod.id, rd)" @shot="(sh) => pods.setShot(pod.id, sh)" /></div></template>
    </div>
    <BModal :model-value="!!stackLogs" size="xl" scrollable no-footer lazy :title="$t('dashboard.stackLogsTitle', { name: stackLogs?.name })" data-testid="pod-stack-logs-modal" @update:model-value="(v) => !v && (stackLogs = null)">
      <ActivityPanel v-if="stackLogs" :only="stackLogs.ids" mode="live" />
    </BModal>

    <RunWorkflowsModal v-if="runFlows" :model-value="true" :pod="runFlows.pod" :round="runFlows.round" @update:model-value="(v) => !v && (runFlows = null)" />
  </div>
</template>

<script setup>
/**
 * Dashboard — the create-pod card and the pod list. The list, the busy state and every
 * action live in the pods store; this component only lays them out and collapses the
 * create form when a pod has been created.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import PodCard from './PodCard.vue'
import PodWaitGroup from './PodWaitGroup.vue'
import PodForm from './PodForm.vue'
import PodWatchList from './PodWatchList.vue'
import { useSettingsStore } from '../stores/settings'
import { useUiStore } from '../stores/ui'
import { usePodsStore } from '../stores/pods'
import { useConfirmStore } from '../stores/confirm'
import { useToastStore } from '../stores/toast'
import { useQueueWaitStore } from '../stores/queuewait'
import PodWaitCard from './PodWaitCard.vue'
import PodStackCard from './PodStackCard.vue'
import ActivityPanel from './ActivityPanel.vue'
import { stackPods, runNameOf, isRun } from '../utils/podstacks'
import { usePanamaStore } from '../stores/panama'
import { t } from '../i18n'
import { podlogsAPI } from '../api/podlogs'
import RunWorkflowsModal from './RunWorkflowsModal.vue'

const pods = usePodsStore()
const confirm = useConfirmStore()
const toast = useToastStore()
const panama = usePanamaStore()
/** The pods grouped by datacenter, in name order, the ones with no datacenter last; pods keep their order inside a group. */
const dcGroups = (list) => {
  const m = new Map()
  for (const p of list) { const k = p.datacenter || ''; if (!m.has(k)) m.set(k, []); m.get(k).push(p) }
  return [...m.entries()].sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b))).map(([dc, l]) => ({ dc, pods: l }))
}
/** Rounds (ADR-039): a round holds a series of pods. Grouping by round is a choice, remembered; each round is a collapsible list. */
const byRound = ref(localStorage.getItem('pods.groupByRound') !== '0')
watch(byRound, (v) => localStorage.setItem('pods.groupByRound', v ? '1' : '0'))
const collapsed = ref(new Set(JSON.parse(localStorage.getItem('pods.collapsedRounds') || '[]')))
const isCollapsed = (sec) => !filtering.value && collapsed.value.has(sec.key)
// Bulk delete of stopped pods (old runs): a Select mode, a checkbox on each stopped card, one confirmation that names them, then one delete after another
// (each its own toast and History line); a failed one stays selected.
const selecting = ref(false)
const picked = ref(new Set())
/** Filter by round name (or the name this app gives it): the exact name shows that round alone, so `canalv2-v020` leaves out `canalv2-v020-…-repair`; anything else matches as a part. Not remembered: a hidden pod still costs money. */
const roundFilter = ref('')
const filtering = computed(() => !!roundFilter.value.trim())
const roundMatches = computed(() => {
  const q = roundFilter.value.trim().toLowerCase()
  const named = [...pods.pods.map((p) => [p.round, p.round_label]), ...roundNames.value.map((r) => [r.round, r.label]), ...waits.cards.map((c) => [c.round])].map((names) => names.filter(Boolean).map((n) => n.toLowerCase()))
  const exact = named.some((names) => names.includes(q))
  return (round, label) => !q || [round, label].filter(Boolean).some((n) => (exact ? n.toLowerCase() === q : n.toLowerCase().includes(q)))
})
const labelOf = (round) => roundNames.value.find((r) => r.round === round)?.label
const shownPods = computed(() => (filtering.value ? pods.pods.filter((p) => p.round && roundMatches.value(p.round, p.round_label || labelOf(p.round))) : pods.pods))
const shownWaits = computed(() => (filtering.value ? waits.cards.filter((c) => c.round && roundMatches.value(c.round, labelOf(c.round))) : waits.cards))
// bulk select and delete only ever act on the pods on screen
const stoppedPods = computed(() => shownPods.value.filter((p) => p.status === 'stopped'))
watch(roundFilter, () => { picked.value = new Set([...picked.value].filter((id) => stoppedPods.value.some((p) => p.id === id))) })
const togglePick = (id) => { const n = new Set(picked.value); n.has(id) ? n.delete(id) : n.add(id); picked.value = n }
const pickAllStopped = () => { picked.value = new Set(stoppedPods.value.map((p) => p.id)) }
const endSelecting = () => { selecting.value = false; picked.value = new Set() }
// Esc leaves select mode; with a window open, Esc is that window's
const onEscape = (e) => { if (e.key === 'Escape' && selecting.value && !document.querySelector('.modal.show')) endSelecting() }
onMounted(() => window.addEventListener('keydown', onEscape))
onBeforeUnmount(() => window.removeEventListener('keydown', onEscape))
async function deletePicked() {
  const failed = await deletePods([...picked.value])
  if (!failed) return
  picked.value = new Set(failed)
  if (!failed.length) endSelecting()
}
/** The stopped pods named for a confirmation, with what is known of their saved logs. */
async function describeStopped(ids) {
  const nameOf = (id) => pods.pods.find((p) => p.id === id)?.name || id
  // The log of a stopped pod cannot be read from RunPod, so say which pods already have a saved log (the app saves one just before each delete too, but a stopped pod's is nearly empty).
  let saved = null
  try { saved = (await podlogsAPI.list()).logs || [] } catch { /* the confirmation then says nothing about logs */ }
  const hasLog = (id) => saved.some((l) => l.name.includes(`_${id}_`) && l.bytes > 1024)
  const missing = saved ? ids.filter((id) => !hasLog(id)).length : 0
  const SHOW = 10   // one pod per line; the rest as a count
  const lines = ids.slice(0, SHOW).map((id) => `• ${nameOf(id)}${saved && !hasLog(id) ? `  (${t('dashboard.noSavedLog')})` : ''}`)
  if (ids.length > SHOW) lines.push(t('dashboard.andMore', { n: ids.length - SHOW }))
  const logNote = !saved ? '' : missing ? t('dashboard.logsMissing', { n: missing, total: ids.length }) : t('dashboard.logsAllSaved')
  return { lines, notes: [t('dashboard.confirmDeleteManyNote'), ...(logNote ? [logNote] : [])] }
}
/** Each delete can take the better part of a minute (the log is saved first), so say how far a batch is: closing the app stops it. */
const deleting = ref({ total: 0, done: 0 })
/** Delete these pods, eight at a time, the list reloaded once at the end; returns the ids that failed and says which pods are left. */
async function runDeletes(ids) {
  const failed = [], names = []
  let next = 0
  deleting.value = { total: deleting.value.total + ids.length, done: deleting.value.done }
  await Promise.all(Array.from({ length: Math.min(8, ids.length) }, async () => {
    while (next < ids.length) {
      const id = ids[next++], name = pods.pods.find((p) => p.id === id)?.name || id
      const r = await pods.remove(id, { noLoad: true })
      if (!r?.ok) { failed.push(id); names.push(name) }
      deleting.value = { ...deleting.value, done: deleting.value.done + 1 }
    }
  }))
  if (deleting.value.done >= deleting.value.total) deleting.value = { total: 0, done: 0 }
  await pods.load()
  if (failed.length) toast.error(t('dashboard.deleteLeft', { n: failed.length, total: ids.length, names: names.slice(0, 10).join(', ') + (names.length > 10 ? ` ${t('dashboard.andMore', { n: names.length - 10 })}` : '') }))
  return failed
}
/** Delete stopped pods after one confirmation naming them; returns the ids that failed, or null when nothing was done. */
async function deletePods(wanted) {
  const ids = wanted.filter((id) => stoppedPods.value.some((p) => p.id === id))   // only those still stopped (one resumed meanwhile is left alone)
  if (!ids.length) return null
  const { lines, notes } = await describeStopped(ids)
  const message = [t('dashboard.confirmDeleteMany', { n: ids.length }), '', ...lines, '', ...notes].join('\n')
  if (!(await confirm.ask(message, { okLabel: t('dashboard.deleteManyOk', { n: ids.length }) }))) return null
  return runDeletes(ids)
}
const toggleRound = (sec) => { const n = new Set(collapsed.value); n.has(sec.key) ? n.delete(sec.key) : n.add(sec.key); collapsed.value = n; localStorage.setItem('pods.collapsedRounds', JSON.stringify([...n])) }
/** The rounds a pod can be dropped into: the bucket's rounds, as far as the exchange is set up, and any round that already has pods. Each with the name this app shows. */
/** A deleted round that is still in the bucket stays out of the list on this PC until it is imported again. */
const hiddenRounds = ref(new Set(JSON.parse(localStorage.getItem('pods.hiddenRounds') || '[]')))
const hideRound = (r, on) => { const n = new Set(hiddenRounds.value); on ? n.add(r) : n.delete(r); hiddenRounds.value = n; localStorage.setItem('pods.hiddenRounds', JSON.stringify([...n])) }
const roundNames = computed(() => {
  const m = new Map((panama.rounds || []).filter((r) => !hiddenRounds.value.has(r.name)).map((r) => [r.name, r.name]))
  for (const r of panama.podView?.rounds || []) if (r.state !== 'none' && !hiddenRounds.value.has(r.name)) m.set(r.name, r.name)   // what a pod pulled onto the volume
  for (const p of pods.pods) if (p.round) m.set(p.round, p.round_label || p.round)
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([round, label]) => ({ round, label }))
})
/** Rounds with no pod are out of the way until asked for ("Show rounds with no pods"), including the ones whose files are on the PC or the volume; then each says where its files are. */
const showEmpty = ref(localStorage.getItem('pods.showEmptyRounds') === '1')
watch(showEmpty, (v) => localStorage.setItem('pods.showEmptyRounds', v ? '1' : '0'))
const emptyCount = computed(() => roundNames.value.filter((r) => !pods.pods.some((p) => p.round === r.round)).length)
const facts = (round) => {
  const out = [], loc = (panama.rounds || []).find((r) => r.name === round), vol = (panama.podView?.rounds || []).find((r) => r.name === round)
  if (loc && loc.state !== 'none') out.push(t('dashboard.factLocal', { n: loc.present }))
  if (vol && vol.state !== 'none') out.push(t('dashboard.factVolume', { n: vol.present, name: panama.podView?.volume?.name || '' }))
  return out
}
/** What the list shows: with rounds on, every round (empty ones too) then the pods in no round; with rounds off, one list. */
const waits = useQueueWaitStore()
onMounted(() => waits.watch())
onBeforeUnmount(() => waits.stop())
const waitGroups = (list) => [...new Set(list.map((w) => w.round))].map((round) => ({ round, tasks: list.filter((w) => w.round === round) }))
const liveSections = computed(() => {
  if (!byRound.value) return shownPods.value.length || shownWaits.value.length ? [{ key: '*', round: null, label: '', pods: shownPods.value, waiting: shownWaits.value }] : []
  const named = filtering.value ? roundNames.value.filter((r) => roundMatches.value(r.round, r.label)) : roundNames.value
  const out = named.map((r) => ({ key: r.round, round: r.round, label: r.label, pods: pods.pods.filter((p) => p.round === r.round), waiting: waits.forRound(r.round) })).filter((s) => s.pods.length || s.waiting.length || showEmpty.value)
  for (const r of new Set(shownWaits.value.map((c) => c.round))) if (!out.some((s) => s.round === r)) out.push({ key: r, round: r, label: r, pods: [], waiting: waits.forRound(r) })   // a round whose pods are not made yet
  if (filtering.value) return out
  const rest = pods.pods.filter((p) => !p.round)
  if (rest.length || !out.length) out.push({ key: '', round: null, label: t('dashboard.unassigned'), pods: rest, waiting: [] })
  return out
})
/** Drag a pod card onto another round (or onto "No round") to move it there, after a confirmation (ADR-039). Only while grouped by round. */
const dragId = ref('')
const overKey = ref(null)
const onDragStart = (e, pod) => { if (!byRound.value) return; dragId.value = pod.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', pod.id) }
// A stack drags like a card; dropping it moves every pod in it
const dragStack = ref(null)
const onStackDrag = (e, item) => { if (!byRound.value) return; dragStack.value = item; onDragStart(e, item.pods[0]) }
const onDragOver = (e, sec) => { if (!dragId.value) return; const pod = pods.pods.find((p) => p.id === dragId.value); if ((pod?.round || '') === (sec.round || '')) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; overKey.value = sec.key }
const onDragLeave = (sec) => { if (overKey.value === sec.key) overKey.value = null }
const onDrop = async (e, sec) => {
  const id = dragId.value; dragId.value = ''; overKey.value = null
  const stack = dragStack.value; dragStack.value = null
  const pod = pods.pods.find((p) => p.id === id)
  if (!pod || (pod.round || '') === (sec.round || '')) return
  e.preventDefault()
  if (stack) {
    const move = stack.pods.filter((x) => (x.round || '') !== (sec.round || ''))
    const ask = sec.round ? t('dashboard.confirmMoveStack', { n: move.length, name: stack.stack, to: sec.label }) : t('dashboard.confirmMoveStackOut', { n: move.length, name: stack.stack })
    if (await confirm.ask(ask, { okLabel: t('dashboard.moveOk'), danger: false })) for (const x of move) await pods.setRound(x.id, sec.round || '')
    return
  }
  const msg = sec.round ? t('dashboard.confirmMove', { name: pod.name, to: sec.label }) : t('dashboard.confirmMoveOut', { name: pod.name })
  if (await confirm.ask(msg, { okLabel: t('dashboard.moveOk'), danger: false })) pods.setRound(pod.id, sec.round || '')
}
/** Re-import opens Import Round with this round chosen. Delete clears the round on our side (after a confirmation): its pods leave it and keep running. */
/** Run all workflows of a round: on a running pod of the round (Run Workflows opens with the round's graphs ticked); with none running, Import Round(s) opens on the round to pick pods and cards. */
const runFlows = ref(null)
const runningPod = (sec) => sec.pods.find((p) => p.status === 'running') || null
const runRound = (sec) => { const pod = runningPod(sec); if (pod) runFlows.value = { pod: { id: pod.id, name: pod.name }, round: sec.round }; else reimportRound(sec) }
const reimportRound = (sec) => { hideRound(sec.round, false); ui.importRoundPreset = sec.round; ui.importRoundOpen = true }
/** The round leaves the list: the pods still in it go to "No round"; it is kept out of the list on this PC until imported again. */
const removeRound = async (round) => { if ((await pods.deleteRound(round)).ok) hideRound(round, true) }
/** Delete a round (a group). With stopped pods in it, one confirmation offers the round with those pods, or the round alone. Running pods are never deleted here. */
const deleteRound = async (sec) => {
  const { round, label } = sec
  const stopped = sec.pods.filter((p) => p.status === 'stopped').map((p) => p.id)
  const kept = sec.pods.length - stopped.length
  const waiting = sec.waiting.length ? ['', t('dashboard.roundStillWaiting', { n: sec.waiting.length })] : []
  if (!stopped.length) {
    if (await confirm.ask([t('dashboard.confirmDeleteRound', { name: label, n: sec.pods.length }), ...waiting].join('\n'), { okLabel: t('dashboard.roundDeleteOk') })) await removeRound(round)
    return
  }
  const { lines, notes } = await describeStopped(stopped)
  const message = [t('dashboard.confirmDeleteRoundPods', { name: label, n: stopped.length }), '', ...lines, '', ...(kept ? [t('dashboard.roundKeepsRunning', { n: kept })] : []), t('dashboard.roundOnlyNote'), ...notes, ...waiting].join('\n')
  const answer = await confirm.ask(message, { okLabel: t('dashboard.roundDeleteAll', { n: stopped.length }), altLabel: t('dashboard.roundRemoveOnly') })
  if (!answer) return
  if (answer === true) {
    const still = stopped.filter((id) => pods.pods.some((p) => p.id === id && p.status === 'stopped'))   // one resumed meanwhile is left alone
    if ((await runDeletes(still)).length) return   // the round stays, with the pods that are left
  }
  await removeRound(round)
}
/** A round is renamable: the name is ours (the delivery round keeps its own); empty goes back to it. */
const renamingRound = ref('')
const roundDraft = ref('')
const startRenameRound = (r) => { roundDraft.value = r.label; renamingRound.value = r.round }
const saveRenameRound = (r) => { const n = roundDraft.value.trim(); renamingRound.value = ''; if (n !== r.label) pods.renameRound(r.round, n === r.round ? '' : n) }
onMounted(async () => { try { const st = await panama.loadStatus(); if (st?.configured) { await panama.loadRounds(); panama.loadPod() } } catch { /* no exchange: only rounds with pods are offered */ } })
/** The grouped view is a choice, off by default (the plain list); it is remembered. */
// The grouping switches sit on a second header row, closed unless the viewer opens it (remembered).
const viewOpen = ref(localStorage.getItem('pods.viewOptionsOpen') === '1')
watch(viewOpen, (v) => localStorage.setItem('pods.viewOptionsOpen', v ? '1' : '0'))
// Stack Pod Runs (on unless turned off): numbered runs of one name are one card; while selecting pods to delete every card shows.
const stacked = ref(localStorage.getItem('pods.stackRuns') !== '0')
watch(stacked, (v) => localStorage.setItem('pods.stackRuns', v ? '1' : '0'))
const openStack = ref('')
const tiles = (list) => (stacked.value && !selecting.value ? stackPods(list) : list.map((p) => ({ key: p.id, pod: p })))
const liveStackedPods = computed(() => (openStack.value ? shownPods.value.filter((p) => isRun(p.name) && runNameOf(p.name) === openStack.value).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })) : []))
const stackLogs = ref(null)
const hostId = ref('')
const liveHostPods = computed(() => pods.pods.filter((p) => p.id === hostId.value))
// What is on screen is held while a pod's Outputs window is open: a refresh that stacks, moves or drops a card would unmount it and close the window and its viewer
const heldView = shallowRef(null)
const sections = computed(() => heldView.value?.sections ?? liveSections.value)
const stackedPods = computed(() => heldView.value?.stackedPods ?? liveStackedPods.value)
const hostPods = computed(() => heldView.value?.hostPods ?? liveHostPods.value)
// Asked for a pod that sits inside a closed stack (the stack's Outputs, or the Queue's Play): mount its card out of sight, then ask again so the card hears it
const ui = useUiStore()
const hostFor = async (key) => {
  const r = ui[key]
  if (!r || hostId.value === r.pod_id) return
  const p = pods.pods.find((x) => x.id === r.pod_id)
  if (!p || !stacked.value || selecting.value || !isRun(p.name) || openStack.value === runNameOf(p.name) || pods.pods.filter((x) => isRun(x.name) && runNameOf(x.name) === runNameOf(p.name)).length < 2) return
  hostId.value = p.id
  await nextTick()
  ui[key] = { ...r }
}
watch(() => ui.outputsFor, () => hostFor('outputsFor'))
watch(() => ui.outputsHeld > 0, (on) => { heldView.value = on ? { sections: liveSections.value, stackedPods: liveStackedPods.value, hostPods: liveHostPods.value } : null })
watch(() => ui.runFlowsFor, () => hostFor('runFlowsFor'))
watch(() => ui.podLogsFor, () => hostFor('podLogsFor'))
/** The stack's Outputs: through a running pod of it, else its latest run. `group`: the window starts at the group's folder (the round), not in the shot that one pod happened to run (Lucas, 2026-12-13). */
const stackOutputs = (list) => { const p = list.find((x) => x.status === 'running') || list[list.length - 1]; ui.outputsFor = { pod_id: p.id, group: true } }
const deleteStack = (list) => deletePods(list.filter((p) => p.status === 'stopped').map((p) => p.id))
const grouped = ref(localStorage.getItem('pods.groupByDatacenter') === '1')
watch(grouped, (v) => localStorage.setItem('pods.groupByDatacenter', v ? '1' : '0'))
const settings = useSettingsStore()
const showCreateForm = ref(false)
const podForm = ref(null)

// Opening the form re-reads RunPod's stock so the card menu is current.
function toggleCreateForm() {
  showCreateForm.value = !showCreateForm.value
  if (showCreateForm.value) podForm.value?.loadGpus()
}

function handlePodCreated() {
  showCreateForm.value = false
}
</script>

<style scoped>
.select-bar { position: sticky; top: var(--app-top-height, 0px); z-index: 5; }
.pod-drag { position: relative; }
.pod-drag.picked :deep(.card) { outline: 2px solid var(--bs-danger); outline-offset: -2px; }
.pod-drag.dragging { opacity: 0.45; }
.round-section.drop-over { outline: 2px dashed #508cff; outline-offset: 4px; border-radius: 6px; background: rgba(80, 140, 255, 0.08); }
.round-head { padding: 6px 8px; border-radius: 6px; background: rgba(255, 255, 255, 0.05); }
.round-chevron { transition: transform 0.15s; }
.round-chevron.open { transform: rotate(90deg); }
</style>
