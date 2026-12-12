<template>
  <BModal v-model="open" lazy :title="$t('queue.title')" size="xl" scrollable no-footer data-testid="queue-modal" @hidden="open = false">
    <QueueLoadingBanner />
    <div class="d-flex justify-content-end mb-2">
      <BDropdown size="sm" variant="outline-light" right data-testid="queue-export" :disabled="exporting">
        <template #button-content><i class="fa-solid fa-file-export me-1"></i>{{ $t('queue.export') }}</template>
        <BDropdownItem data-testid="queue-export-csv" @click="exportLog('csv')">{{ $t('queue.exportCsv') }}</BDropdownItem>
        <BDropdownItem data-testid="queue-export-pdf" @click="exportLog('pdf')">{{ $t('queue.exportPdf') }}</BDropdownItem>
      </BDropdown>
    </div>
    <!-- one tab per section, each with the count of its working items; the last tab is remembered (an Open the Queue link names its own) -->
    <ul class="nav nav-tabs flex-wrap" role="tablist" data-testid="queue-tabs" @keydown="onTabKey">
      <li v-for="tb in TABS" :key="tb.id" class="nav-item" role="presentation">
        <button type="button" class="nav-link" :class="{ active: ui.queueTab === tb.id }" role="tab" :aria-selected="ui.queueTab === tb.id ? 'true' : 'false'" :tabindex="ui.queueTab === tb.id ? 0 : -1" :data-testid="`queue-tab-${tb.id}`" @click="goTab(tb.id)">{{ $t(`queue.tab.${tb.id}`) }}<BBadge :variant="tabVariant(tb.id)" class="ms-1" :class="{ 'queue-pulse': tabCounts[tb.id] && tabVariant(tb.id) === 'danger' }" :title="tb.id === 'publishing' && wouldCount ? $t('queue.wouldUploadTip', { n: wouldCount }) : undefined" :data-testid="`queue-tab-${tb.id}-count`" :data-active="tabCounts[tb.id] ? 'true' : 'false'" :data-dry="tb.id === 'publishing' && wouldCount ? 'true' : 'false'">{{ tabCounts[tb.id] || 0 }}</BBadge></button>
      </li>
    </ul>
    <div class="pt-3" role="tabpanel" :data-testid="`queue-pane-${ui.queueTab}`">
      <template v-if="ui.queueTab === 'overview'"><QueueOverview @go="(id) => (ui.queueTab = id)" /></template>
        <template v-else-if="ui.queueTab === 'imports'">
    <div v-if="finished.length || liveFailedTasks" class="d-flex justify-content-end gap-2 mb-2">
      <BButton v-if="finishedFailed.length || liveFailedTasks" size="sm" variant="outline-danger" data-testid="queue-purge-failed" @click="purge('failed')"><i class="fa-solid fa-broom me-1"></i>{{ $t('queue.purgeFailed') }}</BButton>
      <BButton v-if="finishedOk.length" size="sm" variant="outline-danger" data-testid="queue-purge" @click="purge('done')"><i class="fa-solid fa-broom me-1"></i>{{ $t('queue.purge') }}</BButton>
    </div>
    <div v-if="vjobs.jobs.length || vjobs.interrupted.length" class="mb-4" data-testid="queue-volume-jobs">
      <h6 class="mb-2">{{ $t('queue.volumeJobs') }}</h6>
      <div v-for="p in vjobs.interrupted" :key="p.name" class="border rounded p-2 mb-2 small d-flex align-items-center gap-2 flex-wrap" data-testid="queue-interrupted" :data-name="p.name">
        <i class="fa-solid fa-triangle-exclamation text-warning"></i>
        <strong>{{ $t('queue.interrupted') }}</strong>
        <span class="font-monospace text-body-secondary">{{ p.name }}</span>
        <span class="text-body-secondary">{{ $t('queue.interruptedNote') }}</span>
        <span class="ms-auto d-inline-flex gap-2">
          <BButton v-if="p.kind === 'fetch' && p.remote_id" size="sm" variant="outline-primary" data-testid="queue-interrupted-reattach" @click="reattachPod(p)"><i class="fa-solid fa-plug me-1"></i>{{ $t('queue.reattach') }}</BButton>
          <BButton size="sm" variant="outline-danger" data-testid="queue-interrupted-delete" @click="dropPod(p)"><i class="fa-solid fa-trash me-1"></i>{{ $t('queue.deletePod') }}</BButton>
        </span>
      </div>
      <div v-for="j in vjobs.jobs" :key="j.id" class="border rounded p-2 mb-2 small" data-testid="queue-volume-job" :data-state="j.state" :data-kind="j.kind">
        <div class="d-flex align-items-baseline gap-2 flex-wrap mb-1">
          <strong>{{ ucwords($t(`vjob.kind_${j.kind}`)) }}</strong>
          <span class="text-body-secondary">{{ $t('queue.volume') }} <span class="font-monospace">{{ j.volume_id }}</span> · {{ $t('queue.started', { at: clock(j.started_at) }) }}</span>
        </div>
        <VolumeJobView :job="j">
          <template #actions>
            <BButton v-if="!['done', 'failed', 'cancelled'].includes(j.state)" size="sm" variant="outline-light" data-testid="queue-volume-cancel" @click="vcancel(j)">{{ $t('queue.cancel') }}</BButton>
          </template>
        </VolumeJobView>
      </div>
    </div>
    <div v-if="error" class="alert alert-danger small py-2" data-testid="queue-error">{{ error }}</div>
    <div v-if="actionError" class="alert alert-danger small py-2 d-flex align-items-start gap-2" data-testid="queue-action-error"><span class="flex-grow-1">{{ actionError }}</span><button type="button" class="btn-close" :aria-label="$t('queue.dismissError')" @click="actionError = ''"></button></div>
    <div v-if="ui.queueStartError" class="alert alert-danger small py-2" data-testid="queue-start-error">{{ $t('queue.startFailed', { why: ui.queueStartError }) }}</div>
    <div v-if="ui.queueStarting.length" class="alert alert-info small py-2 d-flex align-items-center gap-2" data-testid="queue-starting"><BSpinner small />{{ $t('queue.starting', { rounds: ui.queueStarting.join(', ') }, ui.queueStarting.length) }}</div>
    <div v-if="!view.imports.length && !ui.queueStarting.length && !vjobs.jobs.length && !vjobs.interrupted.length" class="text-body-secondary small" data-testid="queue-empty">{{ $t('queue.empty') }}</div>
    <div v-if="picked.size" class="d-flex align-items-center gap-2 mb-3 p-2 border rounded" data-testid="queue-select-bar">
      <span class="small" data-testid="queue-select-count">{{ $t('queue.selectedCount', { n: picked.size }) }}</span>
      <BButton size="sm" variant="outline-light" data-testid="queue-select-clear" @click="picked = new Set()">{{ $t('queue.selectClear') }}</BButton>
      <BButton size="sm" variant="danger" class="ms-auto" data-testid="queue-cancel-selected" @click="cancelPicked"><i class="fa-solid fa-ban me-1"></i>{{ $t('queue.cancelSelected', { n: picked.size }) }}</BButton>
    </div>
    <div v-if="manyGpuWaiting.length > 1" class="d-flex justify-content-end mb-2">
      <BButton size="sm" variant="outline-light" data-testid="queue-use-one-all" @click="useOneForAll">{{ $t('queue.useOneAll', { n: manyGpuWaiting.length }) }}</BButton>
    </div>
    <div v-for="imp in newestFirst" :key="imp.id" class="mb-4" data-testid="queue-import" :data-import="imp.id">
      <div class="d-flex align-items-baseline gap-2 flex-wrap mb-1">
        <strong class="font-monospace">{{ imp.round }}</strong>
        <span class="badge" :class="imp.state === 'active' ? 'text-bg-primary' : 'text-bg-secondary'">{{ $t(`queue.import.${imp.state}`) }}</span>
        <span class="small text-body-secondary">{{ $t('queue.approvedBy', { who: imp.approved_by }) }} · {{ $t('queue.spent', { spent: imp.spent_usd, cap: imp.cap_enabled && imp.cost_cap_usd != null ? imp.cost_cap_usd : '∞' }) }} · {{ $t('queue.podLimit', { n: imp.max_pods ?? '∞' }) }}</span>
        <BButton size="sm" variant="outline-light" class="ms-auto" data-testid="queue-batch-summary" @click="summaryFor = imp.batch_id || imp.id">{{ $t('queue.batchSummary') }}</BButton>
        <BButton v-if="imp.state === 'active'" size="sm" variant="outline-danger" data-testid="queue-cancel-import" @click="cancelAll(imp)">{{ $t('queue.cancelAll') }}</BButton>
      </div>
      <div v-if="imp.generate_outputs" class="small text-body-secondary mb-1" data-testid="queue-import-outputs"><i class="fa-solid fa-film me-1"></i>{{ $t(imp.publish ? 'queue.outputsPublish' : 'queue.outputsGenerate', { who: imp.approved_by }) }}<span class="ms-2" data-testid="queue-import-rec709"><i class="fa-solid fa-circle-half-stroke me-1"></i>{{ $t(imp.convert_rec709 === false ? 'queue.tagOnly' : 'queue.convertRec709') }}</span></div>
      <div v-if="imp.sync_before || imp.folders" class="small text-body-secondary mb-1" data-testid="queue-import-folders"><i class="fa-solid fa-folder-tree me-1"></i>{{ [imp.sync_before && $t('queue.syncBefore'), imp.folders && $t('queue.foldersOwn')].filter(Boolean).join(' · ') }}</div>
      <div v-if="imp.push_to" class="small text-body-secondary mb-1" data-testid="queue-import-dest"><i class="fa-solid fa-hard-drive me-1"></i>{{ $t('queue.dest', { pc: $t(imp.sync_to_pc ? 'queue.destOn' : 'queue.destOff'), push: imp.push_to.join(', ') || $t('queue.destNone') }) }}</div>
      <div v-for="(n, i) in imp.output_notes || []" :key="i" class="small text-warning mb-1" data-testid="queue-import-output-note"><i class="fa-solid fa-circle-info me-1"></i>{{ n }}</div>
      <table class="table table-sm align-middle mb-0">
        <thead><tr><th style="width: 1.8rem"><input v-if="cancellableOf(imp).length" type="checkbox" class="form-check-input" :checked="allPicked(imp)" :indeterminate.prop="somePicked(imp) && !allPicked(imp)" :title="$t('queue.selectAll')" :aria-label="$t('queue.selectAll')" data-testid="queue-select-all" @change="togglePickAll(imp)" /></th><th>{{ $t('queue.task') }}</th><th>{{ $t('queue.state') }}</th><th>{{ $t('queue.pod') }}</th><th>{{ $t('queue.result') }}</th><th></th></tr></thead>
        <tbody>
          <template v-for="t in tasksOf(imp)" :key="t.id">
            <tr data-testid="queue-task" :data-state="t.state" :data-kind="t.kind">
              <td><input v-if="isCancellable(t)" type="checkbox" class="form-check-input" :checked="picked.has(t.id)" :aria-label="$t('queue.selectTask')" data-testid="queue-select" @change="togglePick(t.id)" /></td>
              <td class="font-monospace small">{{ t.kind }}<span v-if="t.shot"> · {{ t.shot }}</span></td>
              <td>
                <span class="badge" :class="badge(t.state)" data-testid="queue-task-state">{{ $t(`queue.state_${t.state}`) }}</span>
                <div v-if="t.stage" class="small text-body-secondary" data-testid="queue-task-stage">{{ t.stage }}</div>
                <div v-if="t.post" class="small" :class="t.post.state === 'failed' ? 'text-danger' : t.post.state === 'skipped' ? 'text-warning' : 'text-body-secondary'" data-testid="queue-task-post" :data-post="t.post.state">{{ $t({ rendering: 'queue.postRendering', publishing: 'queue.postPublishing', done: 'queue.postDone', failed: 'queue.postFailed', skipped: 'queue.postSkipped' }[t.post.state]) }}<template v-if="t.post.note">: {{ t.post.note }}</template></div>
                <div v-if="t.push" class="small" :class="t.push.state === 'failed' ? 'text-danger' : t.push.state === 'skipped' ? 'text-warning' : 'text-body-secondary'" data-testid="queue-task-push" :data-push="t.push.state">{{ $t(`queue.push_${t.push.state}`) }}<template v-if="t.push.note">: {{ t.push.note }}</template></div>
              </td>
              <td class="small">
                <template v-if="t.pod_id">{{ t.pod_name }}<div class="text-body-secondary font-monospace">{{ t.pod_id }}</div></template>
                <div v-else-if="t.pod_name" class="text-body-secondary">{{ $t('queue.podNotCreated') }}</div>
                <div v-if="t.card" class="text-body-secondary" data-testid="queue-task-card">{{ t.gpu_count > 1 ? `${t.gpu_count}x ` : '' }}{{ t.card }}</div>
                <div v-else-if="t.gpu || t.gpu_count > 1" class="text-body-secondary" data-testid="queue-task-card">{{ $t((t.gpus?.length || 0) > 1 ? 'queue.cardWantedMore' : 'queue.cardWanted', { card: `${t.gpu_count > 1 ? `${t.gpu_count}x ` : ''}${t.gpu || ''}`.trim(), n: (t.gpus?.length || 1) - 1 }) }}</div>
              </td>
              <td class="small" :class="t.error ? 'text-danger' : 'text-body-secondary'">{{ t.error || t.held_reason || t.detail || '' }}<div v-if="t.started_at" class="text-body-secondary">{{ $t('queue.started', { at: clock(t.started_at) }) }}<template v-if="t.finished_at"> · {{ $t('queue.took', { min: mins(t) }) }}</template></div></td>
              <td class="text-end text-nowrap">
                <div class="d-inline-flex gap-2 justify-content-end" data-testid="queue-actions">
                  <BButton v-if="t.events?.length" size="sm" variant="outline-light" :aria-expanded="open_.has(t.id)" data-testid="queue-details" @click="toggleDetails(t.id)"><i class="fa-solid" :class="open_.has(t.id) ? 'fa-chevron-up' : 'fa-list'"></i></BButton>
                  <BButton v-if="['waiting', 'running', 'held'].includes(t.state)" size="sm" variant="outline-light" data-testid="queue-cancel" @click="cancelTask(t)">{{ $t('queue.cancel') }}</BButton>
                  <BButton v-if="t.state === 'held' && t.needs_approval?.length" size="sm" variant="warning" data-testid="queue-approve-overwrite" @click="approveOverwrite(t)">{{ $t('queue.approveOverwrite') }}</BButton>
                  <BButton v-if="['failed', 'held', 'interrupted', 'cancelled'].includes(t.state)" size="sm" variant="outline-light" data-testid="queue-retry" @click="act(() => queueAPI.retryTask(t.id))">{{ $t('queue.retry') }}</BButton>
                  <BButton v-if="t.state === 'done' && t.push?.state === 'failed'" size="sm" variant="outline-warning" data-testid="queue-retry-push" @click="act(() => queueAPI.retryPush(t.id))">{{ $t('queue.retryPush') }}</BButton>
                  <BButton v-if="wroteNothing(t)" size="sm" variant="outline-warning" :title="$t('queue.emptyFilesTitle')" :disabled="finding" data-testid="queue-empty-files" @click="emptyFiles">{{ $t('queue.emptyFiles') }}</BButton>
                  <template v-if="t.kind === 'run' && ['failed', 'held', 'interrupted', 'cancelled'].includes(t.state)">
                    <BButton v-for="n in [2, 4].filter((x) => x > (t.gpu_count || 1))" :key="n" size="sm" :variant="t.oom ? 'outline-warning' : 'outline-light'" data-testid="queue-retry-gpus" :data-gpus="n" @click="withGpus(t, n)">{{ $t('queue.retryGpus', { n }) }}</BButton>
                  </template>
                  <template v-if="t.kind === 'run' && t.state === 'waiting' && t.gpu_count > 1">
                    <BButton size="sm" variant="outline-light" data-testid="queue-use-fewer" @click="withGpus(t, t.gpu_count / 2)">{{ $t('queue.useGpus', { n: t.gpu_count / 2 }) }}</BButton>
                  </template>
                </div>
              </td>
            </tr>
            <tr v-if="open_.has(t.id)" data-testid="queue-task-events">
              <td colspan="6" class="small font-monospace bg-body-tertiary">
                <div v-for="(e, i) in t.events" :key="i"><span class="text-body-secondary">{{ clock(e.at) }}</span> {{ e.text }}</div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
        </template>
        <template v-else-if="ui.queueTab === 'syncs'"><SyncExplorer /><div class="text-body-secondary small mt-2" data-testid="queue-empty-syncs">{{ $t('queue.emptyHint.syncs') }}</div></template>
        <template v-else-if="ui.queueTab === 'generations'"><GenerationsPane /><FailuresPane /><div class="text-body-secondary small" data-testid="queue-empty-generations">{{ $t('queue.emptyHint.generations') }}</div></template>
        <template v-else-if="ui.queueTab === 'publishing'"><AutoPublishPane ref="apPane" /><PublishingPane /></template>
    </div>
    <BModal v-if="summaryFor" :model-value="true" :title="$t('queue.batchSummary')" size="xl" scrollable ok-only :ok-title="$t('runReports.close')" ok-variant="outline-light" data-testid="batch-summary-modal" @update:model-value="(v) => !v && (summaryFor = '')">
      <RunReportView :key="summaryFor" kind="batch" :id="summaryFor" />
    </BModal>
  </BModal>
</template>

<script setup>
/** The Queue (ADR-038): every import's tasks with their state, pod and error; Cancel, Retry, Cancel all. Refreshes by itself while open. */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { queueAPI } from '../api/queue'
import { failuresAPI } from '../api/failures'
import { errorText, useToastStore } from '../stores/toast'
import { useUiStore } from '../stores/ui'
import { useI18n } from 'vue-i18n'
import { useConfirmStore } from '../stores/confirm'
import { useVolumeJobsStore } from '../stores/volumejobs'
import { useRendersStore } from '../stores/renders'
import { useRunJobsStore } from '../stores/runjobs'
import { usePreviewJobsStore } from '../stores/previewjobs'
import VolumeJobView from './VolumeJobView.vue'
import SyncExplorer from './SyncExplorer.vue'
import GenerationsPane from './GenerationsPane.vue'
import PublishingPane from './PublishingPane.vue'
import AutoPublishPane from './AutoPublishPane.vue'
import QueueOverview from './QueueOverview.vue'
import FailuresPane from './FailuresPane.vue'
import RunReportView from './RunReportView.vue'
import { useFailuresStore } from '../stores/failures'
import { whenText } from '../utils/when'
import QueueLoadingBanner from './QueueLoadingBanner.vue'
import { useSyncsStore } from '../stores/syncs'
import { usePublishStore } from '../stores/publish'
import { useAutopublishStore } from '../stores/autopublish'
import { usePreviewsStore } from '../stores/previews'
import { ucwords } from '../utils/ucwords'
import { queueRows, toCsv, toHtml, stamp } from '../utils/logexport'
import { saveTextFile, savePdfFile } from '../api/configio'

const ui = useUiStore()
const summaryFor = ref('')   // the batch whose summary is open (docs/ADR-092)
const TABS = [{ id: 'overview' }, { id: 'imports' }, { id: 'syncs' }, { id: 'generations' }, { id: 'publishing' }]
/** One source of truth for the active tab: ui.queueTab, written only by a click or the arrow keys and only when it changes. */
const goTab = (id) => { if (id && id !== ui.queueTab) ui.queueTab = id }
function onTabKey(e) {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
  const i = TABS.findIndex((x) => x.id === ui.queueTab), n = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]
  goTab(n.id); e.preventDefault()
}
const syncsStore = useSyncsStore(), publishStore = usePublishStore(), apStore = useAutopublishStore(), previewsStore = usePreviewsStore()
/** The working items of each tab (the badge on its label). */
/** Auto-publish entries in ANY non-final state belong to the Publishing tab: waiting, uploading, would upload (a dry run), capped. */
const apEntries = computed(() => apStore.pending.filter((e) => !['done', 'failed', 'cancelled'].includes(e.state)))
/** The same badge as the nav Queue button: danger above 0 (pulsing), like the nav badge, a legible secondary pill at 0 and for a dry run alone. */
const tabVariant = (id) => (!tabCounts.value[id] ? 'secondary' : id === 'publishing' && wouldCount.value && wouldCount.value === tabCounts.value.publishing ? 'secondary' : 'danger')
const wouldCount = computed(() => apEntries.value.filter((e) => e.state === 'would_upload').length)
const tabCounts = computed(() => {
  const w = apStore.status
  const imports = (view.value?.tasks || []).filter((t) => ['waiting', 'running', 'held'].includes(t.state)).length + vjobs.jobs.filter((j) => !['done', 'failed', 'cancelled'].includes(j.state)).length
  const gens = renders.activeCount + runjobs.activeCount + pjobs.activeCount + (previewsStore.running ? 1 : 0)
  const pubs = publishStore.queueJobs.filter((j) => ['queued', 'uploading', 'posting'].includes(j.state)).length + apEntries.value.length + (Array.isArray(w?.generate?.waiting_to_settle) ? w.generate.waiting_to_settle.length : 0)
  const sy = syncsStore.count
  const all = imports + gens + pubs + sy
  return { overview: all, imports, syncs: sy, generations: gens, publishing: pubs }
})
const { t } = useI18n()
const confirm = useConfirmStore()
const toasts = useToastStore()
// docs/ADR-088: a write to a full volume leaves empty files; they are found, shown, and removed only on a yes
const STORAGE_TROUBLE = /could not write to the volume|Failed to write pixel data|Failed OpenEXR write|Disk quota exceeded|No space left on device|ENOSPC|EDQUOT|Could not read header/i
const wroteNothing = (t) => ['failed', 'held'].includes(t.state) && STORAGE_TROUBLE.test(`${t.error || ''} ${t.held_reason || ''}`)
const finding = ref(false)
async function emptyFiles() {
  finding.value = true
  try {
    const found = await queueAPI.emptyFiles()
    if (!found.files.length) { toasts.success(t('queue.noEmptyFiles')); return }
    const shown = found.files.slice(0, 12).join('\n') + (found.files.length > 12 ? `\n${t('queue.moreFiles', { n: found.files.length - 12 })}` : '')
    if (!(await confirm.ask(`${t('queue.confirmEmptyFiles', { n: found.files.length })}\n\n${shown}`, { okLabel: t('queue.removeEmptyFiles', { n: found.files.length }) }))) return
    const r = await queueAPI.removeEmptyFiles(found.volume_id, found.files)
    toasts.success(t('queue.removedEmptyFiles', { n: r.removed }))
  } catch (e) { toasts.error(errorText(e)) } finally { finding.value = false }
}
const vjobs = useVolumeJobsStore()
const renders = useRendersStore()
const runjobs = useRunJobsStore()
const pjobs = usePreviewJobsStore()
const open = computed({ get: () => ui.queueOpen, set: (v) => { ui.queueOpen = v } })
const view = ref({ imports: [], tasks: [], active: 0 }), error = ref('')
let timer = null
/** The latest import at the top, the oldest at the bottom. */
const newestFirst = computed(() => [...view.value.imports].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))))
/** Imports with nothing left to run: the ones Purge removes. */
const finished = computed(() => view.value.imports.filter((i) => !view.value.tasks.some((t) => t.import_id === i.id && ['waiting', 'running', 'held'].includes(t.state))))
/** Finished imports with no failed task (Purge Finished) and with one (Purge Failed). */
const failedIn = (i) => view.value.tasks.some((t) => t.import_id === i.id && t.state === 'failed')
const finishedFailed = computed(() => finished.value.filter(failedIn))
/** Failed tasks of imports that are still going: Purge Failed clears them too. */
const liveFailedTasks = computed(() => view.value.tasks.filter((t) => t.state === 'failed' && !finished.value.some((i) => i.id === t.import_id)).length)
const finishedOk = computed(() => finished.value.filter((i) => !failedIn(i)))
async function purge(only) {
  const n = (only === 'failed' ? finishedFailed : finishedOk).value.length, m = only === 'failed' ? liveFailedTasks.value : 0
  const r = only === 'failed' ? view.value.tasks.filter((x) => x.state === 'failed' && finishedFailed.value.some((i) => i.id === x.import_id)).length : 0   // the red rows the person sees, not only the imports that hold them
  if (!(await confirm.ask(t(only === 'failed' ? 'queue.confirmPurgeFailed' : 'queue.confirmPurge', { n, m, r }), { okLabel: t(only === 'failed' ? 'queue.purgeFailed' : 'queue.purge') }))) return   // the user says yes first
  await act(() => queueAPI.purge({ confirmed: true, only }))
}
/** The whole Queue (tasks and their events, volume jobs, publish and render jobs, graph failures) as one log: CSV or PDF, through the Save dialog. */
const exporting = ref(false)
async function exportLog(format) {
  exporting.value = true; error.value = ''
  try {
    const everyFailure = failuresStore.dismissedCount ? await failuresAPI.list({ limit: 500, dismissed: 'all' }).then((r) => (r.old ? failuresStore.items : r.items)).catch(() => failuresStore.items) : failuresStore.items   // the export keeps the dismissed ones: dismissing only hides them from the Queue
    const rows = queueRows({ tasks: view.value.tasks, vjobs: vjobs.jobs, publish: publishStore.jobs, renders: renders.jobs, failures: everyFailure })
    const name = `queue-log-${stamp()}.${format}`
    if (format === 'csv') await saveTextFile(name, toCsv(rows)); else await savePdfFile(name, toHtml('Queue log', rows))
  } catch (e) { error.value = errorText(e) } finally { exporting.value = false }
}
const open_ = ref(new Set())
const toggleDetails = (id) => { const n = new Set(open_.value); n.has(id) ? n.delete(id) : n.add(id); open_.value = n }
const clock = (iso) => whenText(iso)
const mins = (t) => Math.max(1, Math.round((new Date(t.finished_at) - new Date(t.started_at)) / 60000))
const tasksOf = (imp) => view.value.tasks.filter((t) => t.import_id === imp.id)
// ADR-091: the run waits until a person says it may write over what it named
function approveOverwrite(task) {
  const by = view.value.imports.find((i) => i.id === task.import_id)?.approved_by || ''
  if (!window.confirm(`${task.held_reason}\n\n${t('queue.approveOverwriteAsk')}`)) return
  act(() => queueAPI.approveOverwrite(task.id, by))
}
const badge = (s) => ({ done: 'text-bg-success', failed: 'text-bg-danger', running: 'text-bg-primary', waiting: 'text-bg-secondary', held: 'text-bg-warning', cancelled: 'text-bg-dark', interrupted: 'text-bg-warning' }[s] || 'text-bg-secondary')
async function refresh() { try { view.value = await queueAPI.list(); error.value = ''; ui.queueListLoaded = true; ui.queueListError = '' } catch (e) { error.value = errorText(e); ui.queueListError = error.value } }
watch(() => ui.queueRetry, refresh)
/** Cancel all asks first: running pulls and runs stop and their pods are deleted. */
async function cancelAll(imp) {
  const n = tasksOf(imp).filter((x) => ['waiting', 'running', 'held'].includes(x.state)).length
  if (await confirm.ask(t('queue.confirmCancelAll', { n, round: imp.round }), { okLabel: t('queue.cancelAll') })) act(() => queueAPI.cancelImport(imp.id))
}
/** Select tasks to cancel together (Select All per import, then one Cancel Selected with one confirmation): only the tasks that can still be cancelled. */
const picked = ref(new Set())
const isCancellable = (t) => ['waiting', 'running', 'held'].includes(t.state)
const cancellableOf = (imp) => tasksOf(imp).filter(isCancellable)
const allPicked = (imp) => { const c = cancellableOf(imp); return c.length > 0 && c.every((x) => picked.value.has(x.id)) }
const somePicked = (imp) => cancellableOf(imp).some((x) => picked.value.has(x.id))
const togglePick = (id) => { const n = new Set(picked.value); n.has(id) ? n.delete(id) : n.add(id); picked.value = n }
const togglePickAll = (imp) => { const n = new Set(picked.value); const all = allPicked(imp); for (const x of cancellableOf(imp)) all ? n.delete(x.id) : n.add(x.id); picked.value = n }
async function cancelPicked() {
  const todo = view.value.tasks.filter((x) => picked.value.has(x.id) && isCancellable(x))   // one that finished meanwhile is left alone
  if (!todo.length) { picked.value = new Set(); return }
  const running = todo.filter((x) => x.state === 'running').length
  if (!(await confirm.ask(t('queue.confirmCancelSelected', { n: todo.length, running }), { okLabel: t('queue.cancelSelected', { n: todo.length }) }))) return
  actionError.value = ''; for (const x of todo) { try { await queueAPI.cancelTask(x.id) } catch (e) { actionError.value = errorText(e) } }
  picked.value = new Set(); await refresh()
}
/** Cancel on one task asks first too: a running one stops and its pod goes. */
async function cancelTask(task) {
  if (await confirm.ask(t('queue.confirmCancel', { what: `${task.kind}${task.shot ? ` ${task.shot}` : ''}`, round: task.round }), { okLabel: t('queue.cancel') })) act(() => queueAPI.cancelTask(task.id))
}
/** A volume job's Cancel asks first: a running download stops and its pod is deleted. */
async function vcancel(j) { if (await confirm.ask(t('queue.confirmCancel', { what: ucwords(t(`vjob.kind_${j.kind}`)), round: j.volume_id }), { okLabel: t('queue.cancel') })) { try { await vjobs.cancel(j.id) } catch (e) { error.value = errorText(e) } } }
/** An interrupted download's pod still has its script: follow it again (the bar and the file list are rebuilt from its log). */
async function reattachPod(p) { try { await vjobs.reattach(p.name) } catch (e) { error.value = errorText(e) } }
/** An interrupted job's pod (the app was restarted): deleted only on a click, after a confirm. */
async function dropPod(p) { if (await confirm.ask(t('queue.confirmDeletePod', { name: p.name }), { okLabel: t('queue.deletePod') })) { try { await vjobs.dropInterrupted(p.name) } catch (e) { error.value = errorText(e) } } }
/** Run a task with another GPU count (ADR-087): the price an hour is said first, and a failure that was not memory is named, as more GPUs would not fix it. */
async function withGpus(task, n) {
  let o
  try { o = await queueAPI.gpuOptions(task.id) } catch (e) { actionError.value = errorText(e); return }
  const usd = o.options.find((x) => x.gpus === n)?.usd_per_hour ?? '?'
  const warn = task.state === 'failed' && !o.oom ? `${t('queue.notMemory')} ` : ''
  const ask = t(task.state === 'waiting' ? 'queue.confirmUseGpus' : 'queue.confirmRetryGpus', { n, card: o.card || t('queue.poolCard'), usd, what: task.shot || task.round })
  if (await confirm.ask(`${warn}${ask}`, { okLabel: t(task.state === 'waiting' ? 'queue.useGpus' : 'queue.retryGpus', { n }) })) await act(() => queueAPI.retryGpus(task.id, n))
}
/** Every waiting run that asks several GPUs, except one moved there because it ran out of memory: those need them. Each keeps its card list. */
const manyGpuWaiting = computed(() => newestFirst.value.flatMap((i) => tasksOf(i)).filter((x) => x.kind === 'run' && x.state === 'waiting' && x.gpu_count > 1 && !x.oom && !x.escalations))
async function useOneForAll() {
  const list = [...manyGpuWaiting.value]
  if (!(await confirm.ask(t('queue.confirmUseOneAll', { n: list.length }), { okLabel: t('queue.useOneAll', { n: list.length }), danger: false }))) return
  actionError.value = ''; for (const x of list) { try { await queueAPI.retryGpus(x.id, 1) } catch (e) { actionError.value = errorText(e) } }   // one that started meanwhile says so; the others still change
  await refresh()
}
const actionError = ref('')   // why the last action was refused: the list's refresh (every few seconds) leaves it
async function act(fn) { actionError.value = ''; try { await fn() } catch (e) { actionError.value = errorText(e) } await refresh() }
watch(() => ui.queueVersion, refresh)   // an import was just queued: show it now, not at the next tick
// the stores behind every tab poll fast while the Queue is open, whichever tab is showing (the tab panes are only mounted when active)
const failuresStore = useFailuresStore()
watch(() => ui.queueOpen, (o) => { failuresStore.use(o); apStore.setFast(o); publishStore.setFast(o); renders.setFast(o); runjobs.setFast(o); pjobs.setFast(o) }, { immediate: true })
onMounted(() => { syncsStore.use(); ui.queueListLoaded = false; refresh(); timer = setInterval(refresh, 2500); vjobs.watch(); renders.watch(); runjobs.watch(); pjobs.watch() })
onBeforeUnmount(() => { syncsStore.release(); clearInterval(timer); vjobs.unwatch() })
</script>

<style scoped>
/* the list scrolls inside the window however many imports there are */
:deep(.modal-body) { overflow-y: auto; max-height: calc(100vh - 9rem); overscroll-behavior: contain; }
</style>
