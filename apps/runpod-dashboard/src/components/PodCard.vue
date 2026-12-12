<template>
  <BCard class="h-100" body-class="d-flex flex-column" data-testid="pod-card" :data-name="pod.name">
    <div class="d-flex align-items-center gap-2 mb-3">
      <input v-if="selectable" type="checkbox" class="form-check-input pod-pick flex-shrink-0 m-0" :checked="picked" :title="$t('dashboard.pickTitle')" :aria-label="$t('dashboard.pickTitle')" data-testid="pod-pick" @change="emit('pick')" />
      <span v-if="handle" class="pod-handle text-body-secondary" draggable="true" role="button" :title="$t('pod.dragHandle')" :aria-label="$t('pod.dragHandle')" data-testid="pod-drag-handle" @dragstart="onHandleDragStart" @dragend="emit('dragend')"><i class="fa-solid fa-grip-vertical"></i></span>
      <template v-if="!renaming">
        <span class="fw-semibold fs-6 text-truncate flex-grow-1" style="min-width: 0" :title="pod.runpod_name ? $t('pod.runpodName', { name: pod.runpod_name }) : pod.name" data-testid="pod-name">{{ pod.name }}</span>
      </template>
      <div v-else class="input-group input-group-sm flex-grow-1" style="min-width: 0">
        <input v-model="draft" type="text" class="form-control" maxlength="80" :placeholder="pod.runpod_name || pod.name" :aria-label="$t('pod.editTitle')" data-testid="pod-rename-input" @keydown.enter="saveRename" @keydown.esc="renaming = false" />
        <button type="button" class="btn btn-primary" :title="$t('pod.renameSave')" data-testid="pod-rename-save" :disabled="(draft.trim() || pod.runpod_name || pod.name) === pod.name" @click="saveRename"><i class="fa-solid fa-check"></i></button>
        <button type="button" class="btn btn-outline-light" :title="$t('pod.renameCancel')" data-testid="pod-rename-cancel" @click="renaming = false"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <div class="d-flex align-items-center gap-2 ms-auto flex-shrink-0" data-testid="pod-head-actions">
        <BBadge v-if="pod.custom_config" variant="warning" text-indicator :title="$t('pod.ownConfigTitle')" data-testid="pod-config-badge">{{ $t('pod.ownConfig') }}</BBadge>
        <button v-if="!renaming" type="button" class="edit-btn" :title="showDetails ? $t('pod.hideDetails') : $t('pod.showDetails')" :aria-label="showDetails ? $t('pod.hideDetails') : $t('pod.showDetails')" :aria-expanded="showDetails ? 'true' : 'false'" data-testid="pod-details-toggle" @click="toggleDetails"><i class="fa-solid" :class="showDetails ? 'fa-minus' : 'fa-plus'" aria-hidden="true"></i></button>
        <button v-if="!renaming" type="button" class="edit-btn" :title="$t('pod.rename')" :aria-label="$t('pod.editTitle')" data-testid="pod-rename" @click="startRename"><i class="fa-solid fa-pencil"></i></button>
        <span class="status-dot" :class="`bg-${STATUS_VARIANT[pod.status] ?? 'secondary'}`" role="img" :title="$t(`pod.statuses.${pod.status}`)" :aria-label="$t(`pod.statuses.${pod.status}`)" data-testid="pod-status-dot" :data-status="pod.status"></span>
      </div>
    </div>

    <dl class="row g-1 small mb-3 flex-grow-1">
      <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.id') }}</dt>
      <dd class="col-8 mb-0">
        <code data-testid="pod-id">{{ pod.id }}</code>
        <a :href="pod.console_url || `https://console.runpod.io/pods?id=${pod.id}`" target="_blank" rel="noopener" class="ms-2 small" :title="$t('pod.console')" data-testid="pod-console">
          <i class="fa-solid fa-arrow-up-right-from-square fa-xs"></i> RunPod
        </a>
        <button type="button" class="btn btn-link btn-sm p-0 ms-2 align-baseline" :title="$t('pod.copyId')" data-testid="pod-copy-id" @click="copyId"><i class="fa-regular fa-copy fa-xs"></i></button>
      </dd>

      <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.gpu') }}</dt>
      <dd class="col-8 mb-0" data-testid="pod-gpu">{{ gpuText.name }}<span v-if="gpuText.vram" class="text-body-secondary"> · {{ gpuText.vram }}</span></dd>

      <template v-if="ramText">   <!-- the container's own memory (cgroup), only when known -->
        <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.ram') }}</dt>
        <dd class="col-8 mb-0" data-testid="pod-ram" :data-warn="ramText.warn || null" :class="{ 'text-warning': ramText.warn }" :title="$t('pod.ramTitle')">
          {{ ramText.used != null && ramText.pct != null ? $t('pod.ramUsed', { used: ramText.used, limit: ramText.limit, pct: ramText.pct }) : $t('pod.ramLimit', { limit: ramText.limit }) }}
        </dd>
      </template>

      <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.statusLabel') }}</dt>
      <dd class="col-8 mb-0">
        <BBadge :variant="STATUS_VARIANT[pod.status] ?? 'secondary'" data-testid="pod-status" :data-status="pod.status">
          {{ $t(`pod.statuses.${pod.status}`) }}
        </BBadge>
        <span v-if="rate" class="badge text-bg-primary fw-semibold ms-1" :title="rate.estimated ? $t('pod.costEstimate') : ''" :data-estimate="rate.estimated || null" data-testid="pod-price">{{ (rate.estimated ? '≈ ' : '') + '$' + rate.perHr + $t('pod.perHour') }}</span>
      </dd>


      <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.round') }}</dt>
      <dd class="col-8 mb-0">
        <select class="form-select form-select-sm" :value="pod.round || ''" :disabled="busy" :aria-label="$t('pod.roundPick')" :title="$t('pod.roundTip')" data-testid="pod-round" @change="emit('round', $event.target.value)">
          <option value="">{{ $t('pod.roundNone') }}</option>
          <option v-for="r in roundOptions" :key="r.round" :value="r.round">{{ r.label }}</option>
        </select>
      </dd>

      <template v-if="pod.round">   <!-- with a round chosen: the shot this pod works on, typed or picked from the round's shots -->
        <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.shot') }}</dt>
        <dd class="col-8 mb-0 shot-wrap">
          <input v-model="shotDraft" type="text" class="form-control form-control-sm shot-input" maxlength="120" :list="`shots-${pod.id}`" :disabled="busy" :placeholder="$t('pod.shotPlaceholder')" :aria-label="$t('pod.shotPick')" autocomplete="off" data-testid="pod-shot" @focus="loadShots" @change="saveShot" @keydown.enter="$event.target.blur()" />
          <i class="fa-solid fa-chevron-down shot-chevron" data-testid="pod-shot-arrow" aria-hidden="true"></i>
          <datalist :id="`shots-${pod.id}`"><option v-for="s in shotOptions" :key="s" :value="s"></option></datalist>
        </dd>
      </template>

      <template v-if="pod.uptime_seconds">
        <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.uptime') }}</dt>
        <dd class="col-8 mb-0">{{ formatUptime(pod.uptime_seconds) }}</dd>
      </template>

      <template v-if="volume">   <!-- the network volume this pod is attached to (the Volumes list knows its pods, ADR-032) -->
        <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.volume') }}</dt>
        <dd class="col-8 mb-0" data-testid="pod-volume"><a href="#" :title="$t('pod.volumeOpen')" @click.prevent="ui.volumesOpen = true"><i class="fa-solid fa-hard-drive me-1"></i>{{ volume.name }}</a><div class="text-body-secondary" data-testid="pod-volume-facts">{{ volume.size_gb }} GB · {{ volume.datacenter }}</div></dd>
      </template>

      <template v-if="pod.models_volume_id">   <!-- docs/ADR-097: a pod made with a second network volume, the models volume -->
        <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.modelsVolume') }}</dt>
        <dd class="col-8 mb-0" data-testid="pod-models-volume"><i class="fa-solid fa-cubes me-1"></i><span class="font-monospace">{{ pod.models_volume_id }}</span><div class="text-body-secondary" data-testid="pod-models-volume-path">{{ $t('pod.modelsVolumeAt', { path: pod.models_volume_path || '/models-volume' }) }}</div></dd>
      </template>

      <template v-if="pod.web_ui_url">
        <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.comfyui') }}</dt>
        <dd class="col-8 mb-0">
          <a v-if="pod.comfy_ready !== false" :href="pod.web_ui_url" target="_blank" rel="noopener" data-testid="pod-open">
            {{ $t('pod.open') }} <i class="fa-solid fa-arrow-up-right-from-square fa-xs"></i>
          </a>
          <span v-else-if="pod.port_mismatch" class="text-danger" data-testid="pod-port-mismatch">{{ $t('pod.portMismatch') }}</span>
          <span v-else class="text-warning" data-testid="pod-comfy-starting"><BSpinner small class="me-2 flex-shrink-0" />{{ $t('pod.comfyStarting') }}</span>
        </dd>
      </template>


      <div v-if="loading" class="col-12 mt-1" :class="{ 'cursor-pointer': loading.sync }" :role="loading.sync ? 'button' : undefined" :title="loading.sync ? $t('pod.syncOpen') : undefined" data-testid="pod-progress" :data-step="loading.step" :data-indeterminate="loading.indeterminate ? 'true' : undefined" @click="loading.sync && openSyncForPod(pod.id)">
        <BProgress :value="loading.value" :max="100" height="6px" :variant="loading.sync ? 'warning' : 'info'" :striped="loading.indeterminate || !loading.sync || loading.value < 100" :animated="loading.indeterminate || !loading.sync || loading.value < 100" />
        <div class="small text-body-secondary mt-1" data-testid="pod-progress-label">{{ loading.sync ? '' : $t('pod.stepOf', { n: loading.step, of: 3 }) + ' · ' }}{{ loading.label }}</div>
      </div>
      <div v-if="pods.hostFull === pod.id && !waitWatch" class="col-12 small text-warning" data-testid="pod-host-full">
        {{ $t('pod.hostFull') }}
        <div class="mt-2 d-flex gap-2">
          <BButton size="sm" variant="warning" :disabled="busy" :title="$t('pod.retryLaterTitle')" data-testid="pod-retry-later" @click="showRetryLater = true"><i class="fa-solid fa-hourglass-half me-1"></i>{{ $t('pod.retryLater') }}</BButton>
          <BButton size="sm" variant="outline-light" data-testid="pod-host-full-dismiss" @click="pods.hostFull = null">{{ $t('podWatch.cancel') }}</BButton>
        </div>
      </div>
      <div v-for="lw in likeWatches" :key="lw.id" class="col-12 small text-warning d-flex align-items-center gap-2" data-testid="pod-like-waiting" :data-watch="lw.id">
        <BSpinner small /><span class="flex-grow-1">{{ $t('pod.waitingForNewPod', { label: lw.label, n: Math.round(lw.every_s / 60), at: new Date(lw.next_at).toTimeString().slice(0, 5), tries: lw.attempts }) }}</span>
        <BButton size="sm" variant="outline-light" data-testid="pod-like-waiting-cancel" @click="watches.cancel(lw.id)">{{ $t('podWatch.cancel') }}</BButton>
      </div>
      <div v-if="waitWatch" class="col-12 small text-warning d-flex align-items-center gap-2" data-testid="pod-waiting">
        <BSpinner small /><span class="flex-grow-1">{{ $t('pod.waitingForGpu', { gpu: pod.gpu, place: pod.datacenter ? ' in ' + pod.datacenter : '', n: Math.round(waitWatch.every_s / 60), at: new Date(waitWatch.next_at).toTimeString().slice(0, 5) }) }}</span>
        <BButton size="sm" variant="outline-light" data-testid="pod-waiting-cancel" @click="watches.cancel(waitWatch.id)">{{ $t('podWatch.cancel') }}</BButton>
      </div>

      <template v-if="pod.status_text">
        <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.statusText') }}</dt>
        <dd class="col-8 mb-0 small" data-testid="pod-status-text">{{ pod.status_text }}</dd>
      </template>

      <template v-if="pod.status !== 'stopped'">
        <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.idleStop') }}</dt>
        <dd class="col-8 mb-0" data-testid="pod-idle">
          <template v-if="!editingIdle">
            {{ pod.idle_stop_minutes ? $t('pod.idleAfter', { n: pod.idle_stop_minutes }) : $t('pod.notWatched') }}
            <button type="button" class="btn btn-link btn-sm p-0 ms-1 align-baseline" :title="$t('pod.idleEdit')" data-testid="pod-idle-edit" @click="startIdleEdit"><i class="fa-solid fa-pen fa-xs"></i></button>
          </template>
          <div v-else class="d-flex align-items-center gap-1">
            <BFormInput v-model.number="idleDraft" type="number" min="0" size="sm" style="width: 5rem" data-testid="pod-idle-input" @keydown.enter.prevent="saveIdle" @keydown.esc.prevent="editingIdle = false" />
            <span class="text-body-secondary">{{ $t('pod.idleMinutes') }}</span>
            <BButton size="sm" variant="primary" :disabled="(Number(idleDraft) || 0) === (pod.idle_stop_minutes || 0)" data-testid="pod-idle-save" @click="saveIdle">{{ $t('pod.idleSave') }}</BButton>
            <BButton size="sm" variant="outline-light" @click="editingIdle = false">{{ $t('picker.cancel') }}</BButton>
          </div>
        </dd>
      </template>
    </dl>

    <div class="d-flex gap-2 mb-2 flex-nowrap card-actions" data-testid="pod-card-actions">
      <BButton variant="outline-light" class="text-nowrap py-2" :title="$t('pod.config') + ': ' + $t('pod.configTitle')" :aria-label="$t('pod.config')" data-testid="pod-config" @click="openConfig">
        <i class="fa-solid fa-sliders me-1"></i>{{ $t('pod.config') }}
      </BButton>
      <BButton variant="outline-light" class="text-nowrap py-2" :title="$t('pod.reports') + ': ' + $t('pod.reportsTitle')" :aria-label="$t('pod.reports')" data-testid="pod-reports" @click="showReports = true">
        <i class="fa-solid fa-clipboard-list me-1"></i>{{ $t('pod.reports') }}
      </BButton>
      <BButton variant="outline-light" class="text-nowrap py-2" :title="$t('pod.logs') + ': ' + $t('pod.logsTitle2')" :aria-label="$t('pod.logs')" data-testid="pod-logs-toggle" @click="showLogs = true">
        <i class="fa-solid fa-scroll me-1"></i>{{ $t('pod.logs') }}
      </BButton>
    </div>
    <div class="mb-2 d-flex gap-1" data-testid="pod-work-row">   <!-- Import, Run, Outputs -->
      <BButton variant="primary" size="sm" class="flex-fill text-nowrap" :title="$t('pod.importShotPackTitle')" data-testid="pod-import" @click="openImport">
        <i class="fa-solid fa-file-import me-1"></i>{{ $t('pod.importShort') }}
      </BButton>
      <BButton variant="success" size="sm" class="flex-fill text-nowrap" :class="{ 'run-running': flowRunning }" :disabled="pod.status !== 'running'" :title="flowRunning ? $t('runflows.runningTitle', { done: flowDone, total: flowTotal }) : pod.status === 'running' ? $t('runflows.buttonTitle') : $t('runflows.needsRunning')" data-testid="pod-run-workflows" :data-running="flowRunning ? 'true' : 'false'" @click="showRunFlows = true">
        <BSpinner v-if="flowRunning" small class="me-1" /><i v-else class="fa-solid fa-play me-1"></i>{{ flowRunning ? $t('runflows.running') : $t('runflows.button') }}
      </BButton>
      <BButton variant="outline-light" size="sm" class="flex-fill text-nowrap" :disabled="!outputsAvailable" :title="outputsAvailable ? $t('outputs.buttonTitle') : $t('outputs.noRuns')" data-testid="pod-outputs" @click="outputsGroup = false; showOutputs = true">
        <i class="fa-regular fa-images me-1"></i>{{ $t('outputs.button') }}
      </BButton>
    </div>
    <div v-if="showDetails" class="small mb-2" data-testid="pod-details">
      <div v-if="detailsError" class="text-danger">{{ detailsError }}</div>
      <div v-else-if="!details" class="text-body-secondary">{{ $t('pod.loadingDetails') }}</div>
      <dl v-else class="row g-1 mb-0">
        <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.statusText') }}</dt><dd class="col-8 mb-0" data-testid="pod-details-status">{{ details.status }}<span v-if="details.status_text" class="text-body-secondary"> · {{ details.status_text }}</span></dd>
        <template v-if="details.cost_per_hr > 0">   <!-- RunPod reports 0 while a pod is stopped: the core then sends the listed price as an estimate; with none, no row, never $0 (ADR-031) -->
          <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.cost') }}</dt><dd class="col-8 mb-0" data-testid="pod-details-cost"><span :title="details.cost_estimated ? $t('pod.costEstimate') : ''" :data-estimate="details.cost_estimated || null">{{ (details.cost_estimated ? '≈ ' : '') + '$' + details.cost_per_hr + $t('pod.perHour') }}</span></dd>
        </template>
        <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.place') }}</dt><dd class="col-8 mb-0">{{ details.cloud }}<span v-if="details.datacenter"> · {{ details.datacenter }}</span></dd>
        <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.gpu') }}</dt><dd class="col-8 mb-0">{{ details.gpu }} ×{{ details.gpu_count }}</dd>
        <template v-if="pod.ssh_command">
          <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.ssh') }}</dt>
          <dd class="col-8 mb-0"><code class="text-break" data-testid="pod-ssh">{{ pod.ssh_command }}</code></dd>
        </template>
        <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.image') }}</dt>
        <dd class="col-8 mb-0 text-break">
          <a href="#" class="d-block text-break" :title="details.image || pod.image" data-testid="pod-dockerfile" @click.prevent="showDockerfile = true"><i class="fa-solid fa-file-code me-1"></i>{{ $t('dockerfile.button') }}</a>
          <code class="d-block small text-body-secondary text-break" data-testid="pod-image-ref">{{ shortImage(pod.image || details.image) }}</code>
          <DockerfileModal v-model="showDockerfile" :image="pod.image || details.image" this-pod />
        </dd>
        <dt class="col-4 text-body-secondary fw-normal">{{ $t('pod.disk') }}</dt><dd class="col-8 mb-0">{{ volume ? $t('pod.diskNetwork', { disk: details.disk_gb, name: volume.name, size: volume.size_gb }) : $t('pod.diskValue', { disk: details.disk_gb, volume: details.volume_gb }) }}</dd>
      </dl>
    </div>
    <ConfigModal v-if="configOpen" mode="pod" v-model="configOpen" :initial="ownConfig" :pod-name="pod.name" :pod-id="pod.id" :runpod-name="pod.runpod_name || ''" @apply="applyConfig" />
    <PodReportsModal v-if="showReports" :pod="pod" @close="showReports = false" />
    <RetryLaterModal v-model="showRetryLater" :pod="pod" :volume="volume" />
    <RunWorkflowsModal v-if="showRunFlows" v-model="showRunFlows" :pod="pod" @finished="loadOutputs" />
    <PodOutputsModal v-if="showOutputs" :pod="pod" :group="outputsGroup" :runs="outputRuns" :base="outputBase" :volume-name="outputVolumeName" :volume-id="outputVolumeId" @close="showOutputs = false" @refresh="loadOutputs" />
    <BModal v-model="showLogs" :title="$t('pod.logsTitle', { name: pod.name })" size="xl" scrollable ok-only :ok-title="$t('pod.close')" ok-variant="outline-light" body-class="p-0" @hidden="showLogs = false">
      <PodLogs v-if="showLogs" :pod-id="pod.id" modal />
    </BModal>

    <div class="d-flex gap-2 pt-3 border-top">
      <BButton
        v-if="pod.status !== 'stopped'"
        variant="outline-light"
        size="sm"
        class="flex-fill"
        :disabled="busy"
        :title="$t('pod.stopTitle')"
        data-testid="pod-stop"
        @click="$emit('stop')"
      >
        <i class="fa-solid fa-stop me-1"></i>{{ $t('pod.stop') }}
      </BButton>
      <BButton
        v-else
        variant="primary"
        size="sm"
        class="flex-fill"
        :disabled="busy"
        data-testid="pod-resume"
        @click="$emit('resume')"
      >
        <i class="fa-solid fa-play me-1"></i>{{ $t('pod.resume') }}
      </BButton>
      <BButton
        v-if="pod.status === 'stopped'"
        :variant="pods.hostFull === pod.id ? 'warning' : 'outline-light'"
        size="sm"
        class="flex-fill"
        :disabled="busy"
        :title="$t('pod.recreateTitle')"
        data-testid="pod-recreate"
        @click="confirmRecreate"
      >
        <i class="fa-solid fa-rotate me-1"></i>{{ $t('pod.recreate') }}
      </BButton>
      <BButton variant="outline-danger" size="sm" class="flex-fill" :disabled="busy" data-testid="pod-delete" @click="confirmDelete">
        <i class="fa-solid fa-trash me-1"></i>{{ $t('pod.delete') }}
      </BButton>
    </div>
  </BCard>
</template>

<script setup>
/**
 * PodCard — one pod: name, status badge, details, and Stop/Resume + Delete.
 *
 * Props:
 *   pod   { id, name, status, gpu, vram?, uptime_seconds?, web_ui_url?, ssh_command? }
 *   busy  boolean — disables the buttons while the parent runs an action on this pod
 * Emits:
 *   stop, resume, delete  — delete only fires after the user confirms
 */
import { t } from '../i18n'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { runflowsAPI } from '../api/runflows'
import PodLogs from './PodLogs.vue'
import RunWorkflowsModal from './RunWorkflowsModal.vue'
import PodOutputsModal from './PodOutputsModal.vue'
import { useRendersStore } from '../stores/renders'
import { historyAPI } from '../api/history'
import { runsWithOutputs, mergeRuns } from '../utils/outputs'
import { withTimeout } from '../utils/thumbs'
import { openSyncForPod } from '../utils/syncfor'
import RetryLaterModal from './RetryLaterModal.vue'
import DockerfileModal from './DockerfileModal.vue'
import { roundShots } from '../utils/roundShots'
import ConfigModal from './ConfigModal.vue'
import PodReportsModal from './PodReportsModal.vue'
import { usePodsStore } from '../stores/pods'
import { useToastStore } from '../stores/toast'
import { useUiStore } from '../stores/ui'
import { useConfirmStore } from '../stores/confirm'
import { useVolumesStore } from '../stores/volumes'
import { usePodWatchStore } from '../stores/podwatch'
import { barValue, detailParts, fresh } from '../sync-progress'
import { gpuLine, ramLine } from '../utils/podcard'
const props = defineProps({
  pod: { type: Object, required: true },
  busy: { type: Boolean, default: false },
  handle: { type: Boolean, default: false },   // show the grip a card is dragged by, to move it to another round (ADR-039)
  selectable: { type: Boolean, default: false },   // Select Stopped mode: a checkbox left of the name (bulk delete)
  picked: { type: Boolean, default: false },
  rounds: { type: Array, default: () => [] },   // the rounds a pod can be dropped into (ADR-039)
})
const emit = defineEmits(['stop', 'resume', 'delete', 'rename', 'round', 'shot', 'dragstart', 'dragend', 'pick'])
const gpuText = computed(() => gpuLine(props.pod))
const ramText = computed(() => (props.pod.status === 'running' ? ramLine(props.pod) : null))
/** The grip starts the drag; the whole card is the picture that follows the pointer. */
const onHandleDragStart = (e) => { const card = e.target.closest('[data-testid="pod-card"]'); if (card && e.dataTransfer?.setDragImage) e.dataTransfer.setDragImage(card, 24, 24); emit('dragstart', e) }
/** The choices: the known rounds, plus the pod's own when it is not among them. */
/** The shot: free text, or one of the round's shots (read when the field is first focused). Saved when it changes. */
const shotDraft = ref(props.pod.shot || '')
watch(() => [props.pod.shot, props.pod.round], () => { shotDraft.value = props.pod.shot || '' })
const shotOptions = ref([t('pod.allShots')])   // "All Shots" first, then the round's own shots once they are read
async function loadShots() { if (props.pod.round) shotOptions.value = [t('pod.allShots'), ...(await roundShots(props.pod.round))] }
const saveShot = () => { const v = shotDraft.value.trim(); if (v !== (props.pod.shot || '')) emit('shot', v) }
const roundOptions = computed(() => (props.pod.round && !props.rounds.some((r) => r.round === props.pod.round) ? [{ round: props.pod.round, label: props.pod.round_label || props.pod.round }, ...props.rounds] : props.rounds))
/** The name is ours: a map on this app's side (RunPod keeps its own). Empty goes back to RunPod's name. */
const renaming = ref(false)
const draft = ref('')
const startRename = () => { draft.value = props.pod.name; renaming.value = true }
const saveRename = () => { const n = draft.value.trim(); renaming.value = false; if (n !== props.pod.name) emit('rename', n === (props.pod.runpod_name || '') ? '' : n) }

const STATUS_VARIANT = {
  running: 'success',
  stopped: 'danger',
  starting: 'warning',
  stopping: 'warning',
}

function formatUptime(seconds) {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return h ? `${h}h ${m}m` : `${m}m`
}

const pods = usePodsStore()
const watches = usePodWatchStore()
/** The watch that is waiting to resume this pod (Retry Later), if any. */
const waitWatch = computed(() => watches.forPod(props.pod.id))
/** The waits to make a new pod like this one with another GPU (Retry Later > Another GPU): the old pod stays as it is. */
const likeWatches = computed(() => watches.likeFor(props.pod))

/** Where a pod is on its way to a usable ComfyUI: requested, container up, ready. The image pull itself has no
 *  progress RunPod exposes, so the bar moves by step; the Logs modal shows the pull lines. */
const loading = computed(() => {
  const action = pods.pending[props.pod.id]
  if (action === 'sync') {
    const p = pods.sync[props.pod.id] || fresh()
    const value = barValue(p)   // null: nothing known yet (listing, or a folder with no total): the bar runs striped, full
    const label = p.listing || !p.step ? t('pod.syncListing', { folder: p.key || '…' }) : t('pod.syncProgress', { folder: p.key, step: p.step, steps: p.steps, detail: detailParts(p, t).join(' · ') })
    return { sync: true, step: p.step, value: value ?? 100, indeterminate: value == null, label }
  }
  if (action) return { step: 1, value: 50, label: t(`pod.action_${action}`) }
  if (props.pod.status === 'starting') return { step: 1, value: 15, label: t('pod.stepRequested') }
  if (props.pod.status === 'running' && props.pod.comfy_ready === false && !props.pod.port_mismatch) return { step: 2, value: 60, label: t('pod.stepBooting') }
  return null
})
const toast = useToastStore()
const showDetails = ref(false)
const showLogs = ref(false)
const showReports = ref(false)   // this pod's run analyses (docs/ADR-092)
const showRetryLater = ref(false)
const showRunFlows = ref(false), showOutputs = ref(false), outputsGroup = ref(false)   // outputsGroup: opened from a stack card, so it starts at the group's folder, not this pod's shot
// A run in progress on this pod shows in the Run button itself ("Running"); the button stays clickable and opens the window on that run's progress. The run lives in the core, so this asks it (in memory, no network) every few seconds while the pod runs.
const flow = ref(null)
const flowRunning = computed(() => props.pod.status === 'running' && flow.value?.state === 'running')
const flowTotal = computed(() => flow.value?.results?.length || 0)
const flowDone = computed(() => (flow.value?.results || []).filter((r) => ['done', 'failed', 'skipped'].includes(r.state)).length)
async function pollFlow() {
  if (props.pod.status !== 'running') { flow.value = null; return }
  try { const last = await runflowsAPI.latest(props.pod.id); flow.value = last && Array.isArray(last.results) ? last : null } catch { /* the button just keeps its last state */ }
}
let flowTimer = null
onMounted(() => { pollFlow(); flowTimer = setInterval(pollFlow, 2500) })
onBeforeUnmount(() => clearInterval(flowTimer))
watch(showRunFlows, pollFlow)   // closing the window refreshes the button at once
/** What the pod's finished runs produced (ComfyUI's history): the Outputs button is enabled when there is something. Read when the card shows and the pod's status changes, and after a Run. */
const outputRuns = ref([])
/** Live runs (the running pod's ComfyUI history) merged with the app's saved ones (by this pod or by its network volume), so the button survives a stop and an app restart (ADR-037, 2026-11-17). */
async function loadOutputs() {
  let live = [], saved = []
  if (props.pod.status === 'running') { try { live = runsWithOutputs(await withTimeout(historyAPI.runs(props.pod.id), 30_000, 'The pod')) } catch { live = [] } }
  try { saved = await withTimeout(historyAPI.saved(props.pod.id, outputVolumeId.value), 30_000, 'The saved record') } catch { saved = [] }   // a hung call never leaves the button waiting
  outputRuns.value = mergeRuns(live, saved)
}
const outputVolumeId = computed(() => volume.value?.id || props.pod.volume_id || '')
/** Never greyed out for a stopped pod (docs/ADR-045): the live and saved runs enable it, and so does a network volume, whose outputs the S3 source lists with no pod. */
const outputsAvailable = computed(() => !!outputRuns.value.length || !!outputVolumeId.value)
/** Where the files are served from: this pod when it runs, else another running pod on the same volume (the files live on the volume). '' = none: the gallery lists the runs and says to start a pod. */
const outputBase = computed(() => {
  if (props.pod.status === 'running' && props.pod.web_ui_url) return props.pod.web_ui_url
  const vid = outputVolumeId.value
  if (!vid) return ''
  const onVolume = new Set((volumes.volumes.find((v) => v.id === vid)?.pods || []).map((x) => x.id))
  return pods.pods.find((p) => p.id !== props.pod.id && p.status === 'running' && p.web_ui_url && (p.volume_id === vid || onVolume.has(p.id)))?.web_ui_url || ''
})
const outputVolumeName = computed(() => volumes.volumes.find((v) => v.id === outputVolumeId.value)?.name || outputVolumeId.value)
const ui = useUiStore()
// While this card's Outputs window is open the dashboard keeps its cards where they are (a card that moves or goes takes its window with it)
let holding = false
const holdDashboard = (on) => { if (on !== holding) { holding = on; ui.outputsHeld += on ? 1 : -1 } }
watch(showOutputs, holdDashboard)
onBeforeUnmount(() => holdDashboard(false))
const confirm = useConfirmStore()
/** Import Shot Pack: its own modal (a package folder into ComfyUI-Shared through an adapter; Sync then puts it on this pod, ADR-008). */
/** One button: the modal opens on the source picker (a folder or zip on this PC, or the Panama bucket). */
const openImport = () => { ui.importPod = { id: props.pod.id, name: props.pod.name }; ui.importOpen = true }
const showDockerfile = ref(false)
const shortImage = (ref) => ref.replace(/^registry\.gitlab\.com\/[^/]+\/[^/]+\//, '')
const details = ref(null)
const detailsError = ref(null)

const volumes = useVolumesStore()
const volume = computed(() => volumes.volumes.find((v) => v.pods?.some((x) => x.id === props.pod.id)) || null)
onMounted(() => { if (!volumes.volumes.length && !volumes.loading) volumes.load() })
/** The card's own price, asked once when it appears and again when the pod starts or stops; the details panel reads it fresh. Zero is never shown. */
const rate = ref(null)
async function loadRate() {
  try { const d = await pods.details(props.pod.id); rate.value = d.cost_per_hr > 0 ? { perHr: d.cost_per_hr, estimated: !!d.cost_estimated } : null } catch { rate.value = null }
}
onMounted(loadRate)
watch(() => props.pod.status, loadRate)
onMounted(loadOutputs)
watch(() => props.pod.status, loadOutputs)
// The Queue's Generations asks for this pod's Outputs window (and, for Play, the viewer on a sequence): the gallery that lists it opens it when the window has loaded.
watch(() => ui.outputsFor, (r) => {
  if (!r || r.pod_id !== props.pod.id) return
  outputsGroup.value = !!r.group
  showOutputs.value = true
  if (r.publish) ui.openPublish = true
  if (r.play) setTimeout(() => { useRendersStore().play = r.play }, 600)
  ui.outputsFor = null
})
// The Queue's Generations asks for this pod's Run Workflows window (the Open of a render run).
watch(() => ui.runFlowsFor, (r) => { if (!r || r.pod_id !== props.pod.id) return; showRunFlows.value = true; ui.runFlowsFor = null })
watch(() => ui.podLogsFor, (r) => { if (!r || r.pod_id !== props.pod.id) return; showLogs.value = true; ui.podLogsFor = null })
watch(outputVolumeId, loadOutputs)

async function toggleDetails() {
  showDetails.value = !showDetails.value
  if (!showDetails.value) return
  details.value = null; detailsError.value = null
  try { details.value = await pods.details(props.pod.id) } catch (e) { detailsError.value = e.response?.data?.detail || e.message }
}

async function copyId() {
  try { await navigator.clipboard.writeText(props.pod.id); toast.info(t('pod.copied')) } catch { /* clipboard blocked: the id is still on screen */ }
}

const editingIdle = ref(false)
const idleDraft = ref(0)
function startIdleEdit() { idleDraft.value = props.pod.idle_stop_minutes || 0; editingIdle.value = true }
async function saveIdle() {
  const r = await pods.setIdle(props.pod.id, Number(idleDraft.value) || 0)
  if (r.ok) editingIdle.value = false
}

// This pod's own configuration: shown from the registry, saved there; it applies when the pod is recreated.
const configOpen = ref(false)
const ownConfig = ref(null)
async function openConfig() {
  try { ownConfig.value = await pods.config(props.pod.id) } catch { ownConfig.value = null }
  configOpen.value = true
}
async function applyConfig(cfg) {
  const r = await pods.setConfig(props.pod.id, cfg)
  if (r.ok) ownConfig.value = cfg
}

async function confirmRecreate() {
  if (await confirm.ask(t('pod.confirmRecreate', { name: props.pod.name }), { okLabel: t('pod.recreate'), danger: false })) pods.recreate(props.pod.id)
}

async function confirmDelete() {
  if (await confirm.ask(t('pod.confirmDelete', { name: props.pod.name }), { okLabel: t('pod.delete') })) {
    emit('delete')
  }
}
</script>

<style scoped>
.pod-pick { width: 1.2rem; height: 1.2rem; cursor: pointer; }
/* A run in progress: the Run button keeps the success button's hue, mixed toward black (and reads Running) */
.run-running {
  --bs-btn-bg: color-mix(in srgb, var(--bs-success) 50%, #000);
  --bs-btn-border-color: color-mix(in srgb, var(--bs-success) 40%, #000);
  --bs-btn-hover-bg: color-mix(in srgb, var(--bs-success) 56%, #000);
  --bs-btn-hover-border-color: color-mix(in srgb, var(--bs-success) 46%, #000);
  --bs-btn-active-bg: color-mix(in srgb, var(--bs-success) 44%, #000);
  --bs-btn-active-border-color: color-mix(in srgb, var(--bs-success) 34%, #000);
  --bs-btn-color: #fff; --bs-btn-hover-color: #fff; --bs-btn-active-color: #fff;
}
.card-actions > * { flex: 1 1 0; min-width: 0; padding-left: 0.25rem !important; padding-right: 0.25rem !important; }   /* equal buttons with the same gap between them (no flex-fill: its !important would give each its own width) */
.shot-wrap { position: relative; }
.shot-input { padding-right: 2rem; }
.shot-input::-webkit-calendar-picker-indicator { opacity: 0; position: absolute; top: 0; bottom: 0; right: 0; width: 2rem; cursor: pointer; }   /* the browser's own arrow is a hit area over our always-visible chevron */
.shot-chevron { position: absolute; right: 0.75rem; top: 50%; transform: translateY(-50%); font-size: 0.7rem; pointer-events: none; color: var(--bs-secondary-color); }
.edit-btn { width: 2.2rem; height: 2.2rem; padding: 0; display: inline-flex; align-items: center; justify-content: center; font-size: 1rem; line-height: 1; background: none; border: 0; color: var(--bs-secondary-color); }   /* just the pencil: no outline, no hover style */
.status-dot { width: 0.8rem; height: 0.8rem; border-radius: 50%; display: inline-block; flex: none; }
.pod-handle { cursor: grab; padding: 2px 4px; align-self: center; }
.pod-handle:active { cursor: grabbing; }
</style>
