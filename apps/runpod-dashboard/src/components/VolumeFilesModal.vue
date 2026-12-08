<template>
  <BModal :model-value="!!volume" :title="$t('volumes.browseTitle', { name: volume?.name || '' })" size="xl" scrollable lazy ok-only :ok-title="$t('panama.filesClose')" ok-variant="outline-light" data-testid="volume-files-modal" @update:model-value="(v) => !v && close()">
    <template v-if="!levelMode">
    <BAlert v-if="error" :model-value="true" variant="danger" data-testid="volume-files-error">{{ error }}
      <BButton variant="link" size="sm" class="p-0 ms-2 align-baseline" data-testid="volume-files-retry" @click="list(base)">{{ $t('volumes.retryList') }}</BButton>
    </BAlert>
    <div v-if="!entries.size && !working" data-testid="volume-files-intro">
      <p class="small mb-2">{{ $t('volumes.browseIntro') }}</p>
      <!-- This volume could be read through RunPod's S3 API, but there are no S3 keys: say so before a pod is started and paid for -->
      <BAlert v-if="plan && plan.s3_note === 'keys' && plan.route !== 's3'" :model-value="true" variant="warning" class="small py-2 mb-3" data-testid="volume-s3-keys-alert">
        <i class="fa-solid fa-triangle-exclamation me-1"></i>{{ $t('volumes.s3KeysPrompt', { dc: volume.datacenter }) }}
        <BButton variant="link" size="sm" class="p-0 ms-1 align-baseline" data-testid="volume-add-s3-keys" @click="addKeys">{{ $t('volumes.addS3Keys') }}</BButton>
      </BAlert>
      <div v-if="plan" class="small text-body-secondary mb-3" data-testid="volume-files-plan">{{ plan.route === 's3' ? $t('volumes.runsOnS3') : plan.route === 'active' ? $t('volumes.runsOnYours', { pod: plan.pod?.name }) : $t('volumes.runsOnTemp', { gpu: plan.gpu, price: plan.price_per_hour ?? '?' }) }}<span v-if="plan.s3_note && plan.s3_note !== 'keys'" class="d-block" data-testid="volume-s3-note">{{ $t(`volumes.s3Note.${plan.s3_note}`) }}</span><span v-else-if="plan.s3_note === 'keys' && !volume.s3" class="d-block" data-testid="volume-s3-note">{{ $t('volumes.s3Note.keys') }}</span></div>
      <BButton variant="primary" size="sm" data-testid="volume-files-start" @click="list('/workspace')"><i class="fa-solid fa-folder-tree me-1"></i>{{ plan && plan.route !== 's3' ? $t('volumes.browseStartPod') : $t('volumes.browseStart') }}</BButton>
    </div>
    <div v-else-if="!entries.size" class="small text-body-secondary" data-testid="volume-files-working"><BSpinner small class="me-2" />{{ $t('volumes.jobWorking', { state: job?.state || 'creating', pod: job?.pod_name || '' }) }}<span v-if="job?.files" class="ms-2" data-testid="volume-files-progress">{{ $t('volumes.listedSoFar', { n: job.files.toLocaleString() }) }}</span></div>
    <template v-else>
      <div class="d-flex align-items-center gap-2 mb-2 small flex-wrap" data-testid="volume-files-summary">
        <span class="text-body-secondary">{{ $t('volumes.browseSummary', { size: fmt(total), n: Math.max(0, entries.size - 1) }) }}</span>
        <span v-if="working" class="text-body-secondary" data-testid="volume-files-working"><BSpinner small class="me-2 flex-shrink-0" />{{ $t('volumes.jobWorking', { state: job?.state || 'creating', pod: job?.pod_name || '' }) }}<span v-if="job?.files" class="ms-2" data-testid="volume-files-progress">{{ $t('volumes.listedSoFar', { n: job.files.toLocaleString() }) }}</span></span>
        <BButton size="sm" variant="outline-light" class="py-0 ms-auto" data-testid="volume-files-expand" @click="expandAll"><i class="fa-solid fa-angles-down me-1"></i>{{ $t('volumes.expandAll') }}</BButton>
        <BButton size="sm" variant="outline-light" class="py-0" data-testid="volume-files-collapse" @click="collapsed = new Set(openable)"><i class="fa-solid fa-angles-up me-1"></i>{{ $t('volumes.collapseAll') }}</BButton>
      </div>
      <DownloadPanel v-if="dl" :key="dl.key" :items="dl.items" :label="dl.label" @close="dl = null" />
      <div class="explorer rounded p-2" data-testid="volume-files-tree">
        <div v-for="r in rows" :key="r.path" class="d-flex align-items-center gap-2 small row-line" :style="{ paddingLeft: `${r.depth * 1.25}rem` }" data-testid="volume-files-row" :data-path="r.path" :data-depth="r.depth">
          <button v-if="r.hasKids" type="button" class="caret" :aria-expanded="!collapsed.has(r.path)" data-testid="volume-files-toggle" @click="toggle(r.path)"><i class="fa-solid" :class="collapsed.has(r.path) ? 'fa-chevron-right' : 'fa-chevron-down'"></i></button>
          <span v-else class="caret"></span>
          <i class="fa-regular text-body-secondary" :class="r.hasKids && !collapsed.has(r.path) ? 'fa-folder-open' : 'fa-folder'"></i>
          <span class="font-monospace name" :title="r.path">{{ r.label }}</span>
          <BButton v-if="r.edge" size="sm" variant="outline-light" class="py-0 ms-1 text-nowrap" :disabled="working" :title="$t('volumes.listInsideTitle')" data-testid="volume-files-inside" @click="list(r.path)"><i class="fa-solid fa-magnifying-glass-plus me-1"></i>{{ $t('volumes.listInside') }}</BButton>
          <span class="ms-auto text-body-secondary">{{ fmt(r.bytes) }}</span>
          <span class="share"><span class="share-bar" :style="{ width: `${r.share}%` }"></span></span>
          <span class="act"><BButton v-if="savable(r.path)" size="sm" variant="link" class="p-0" :disabled="!volume?.s3" :title="volume?.s3 ? $t('volumes.saveShared') : $t('volumes.saveNeedsS3')" :aria-label="$t('volumes.saveShared')" data-testid="volume-files-save" @click="save(r.path)"><i class="fa-solid fa-download"></i></BButton></span>
        </div>
      </div>
    </template>
    </template>
    <template v-else>   <!-- RunPod's S3 API: one folder at a time, instant, no rolled-up sizes -->
      <nav class="d-flex align-items-center flex-wrap gap-1 mb-2 small" data-testid="volume-level-crumbs" aria-label="breadcrumb">
        <template v-for="(c, i) in crumbs" :key="c.path">
          <i v-if="i" class="fa-solid fa-chevron-right text-body-secondary" style="font-size: 0.65rem"></i>
          <BButton v-if="i < crumbs.length - 1" size="sm" variant="link" class="p-0" data-testid="volume-level-crumb" :data-path="c.path" @click="goLevel(c.path)">{{ c.label }}</BButton>
          <span v-else class="fw-semibold" data-testid="volume-level-current" :data-path="c.path">{{ c.label }}</span>
        </template>
      </nav>
      <BAlert v-if="lvError" :model-value="true" variant="danger" data-testid="volume-level-error">{{ lvError }}
        <BButton variant="link" size="sm" class="p-0 ms-2 align-baseline" data-testid="volume-level-retry" @click="goLevel(lvPath)">{{ $t('volumes.retryList') }}</BButton>
      </BAlert>
      <DownloadPanel v-if="dl" :key="dl.key" :items="dl.items" :label="dl.label" @close="dl = null" />
      <div class="d-flex align-items-center gap-2 mb-2">
        <BFormInput v-model="lvFilter" size="sm" :placeholder="$t('volumes.bhFilter')" :aria-label="$t('volumes.bhFilter')" data-testid="volume-level-filter" />
        <BButton v-if="dpxMissing.length" size="sm" variant="outline-light" class="text-nowrap" :disabled="loadingPreviews" :title="$t('volumes.loadPreviewsHint')" data-testid="volume-level-load-previews" @click="loadPreviews"><BSpinner v-if="loadingPreviews" small class="me-1" /><i v-else class="fa-regular fa-images me-1"></i>{{ $t('volumes.loadPreviews', { n: dpxMissing.length }) }}</BButton>
        <BButton v-if="loadingPreviews" size="sm" variant="outline-warning" class="text-nowrap" data-testid="volume-level-stop-previews" @click="stopPreviews">{{ $t('volumes.stopPreviews') }}</BButton>
      </div>
      <div v-if="lvLoading" class="small text-body-secondary" data-testid="volume-level-loading"><BSpinner small class="me-2" />{{ $t('volumes.levelLoading') }}</div>
      <template v-else-if="!lvError">
        <BAlert v-if="lv?.truncated" :model-value="true" variant="warning" class="small py-2" data-testid="volume-level-truncated">{{ $t('volumes.levelTruncated') }}</BAlert>
        <div class="explorer rounded p-2" data-testid="volume-level-list">
          <div class="d-flex align-items-center gap-2 small fw-semibold text-body-secondary" data-testid="volume-level-head">
            <span class="preview"></span><span class="name flex-grow-1">{{ $t('volumes.colName') }}</span>
            <span class="text-end" style="width: 6rem">{{ $t('volumes.colSize') }}</span>
            <span style="width: 8.5rem" :title="$t('volumes.colCreatedHint')">{{ $t('volumes.colCreated') }}</span>
            <span style="width: 8.5rem">{{ $t('volumes.colModified') }}</span>
            <span class="act"></span>
          </div>
          <div v-for="r in lvRows" :key="r.path" class="d-flex align-items-center gap-2 small row-line" data-testid="volume-level-row" :data-kind="r.dir ? 'folder' : 'file'" :data-name="r.name">
            <button v-if="!r.dir && thumb(r)" type="button" class="preview" :title="r.name" data-testid="volume-level-preview" :data-kind="thumb(r).kind" @click="openFile(r)">
              <LazyMedia :kind="thumb(r).kind" fit="height" :src="thumb(r).src" :bytes="r.bytes" :alt="r.name" />
            </button>
            <button v-else-if="!r.dir && isDpx(r.name) && dpxThumbs[r.name]" type="button" class="preview" :title="$t('volumes.viewDpx')" data-testid="volume-level-dpx-thumb" @click="openFile(r)"><img :src="dpxThumbs[r.name]" :alt="r.name" /></button>
            <button v-else-if="!r.dir && isDpx(r.name)" type="button" class="preview" :title="$t('volumes.viewDpx')" data-testid="volume-level-dpx" :data-state="dpxState[r.name] || ''" @click="openFile(r)"><BSpinner v-if="dpxState[r.name] === 'waiting'" small class="me-1" /><i v-else class="fa-regular fa-image me-1"></i>DPX</button>
            <span v-else class="preview"><i class="fa-regular" :class="r.dir ? 'fa-folder text-warning' : 'fa-file text-body-secondary'"></i></span>
            <BButton v-if="r.dir" variant="link" size="sm" class="p-0 font-monospace name text-start flex-grow-1" data-testid="volume-level-folder" @click="goLevel(r.path)">{{ r.name }}</BButton>
            <span v-else class="font-monospace name flex-grow-1" :title="r.path">{{ r.name }}</span>
            <span class="text-end text-body-secondary" style="width: 6rem">{{ sizeOf(r) }}</span>
            <span class="text-body-secondary" style="width: 8.5rem" :title="r.dir ? $t('volumes.folderDateHint') : ''" data-testid="volume-level-created">{{ madeOf(r) }}</span>
            <span class="text-body-secondary" style="width: 8.5rem" :title="r.dir ? $t('volumes.folderDateHint') : ''" data-testid="volume-level-modified">{{ whenOf(r) }}</span>
            <span class="act"><BButton v-if="r.dir && savable(r.path)" size="sm" variant="link" class="p-0" :title="$t('volumes.saveShared')" :aria-label="$t('volumes.saveShared')" data-testid="volume-files-save" @click="save(r.path)"><i class="fa-solid fa-download"></i></BButton></span>
          </div>
          <div v-if="lv && !lv.folders.length && !lv.files.length" class="small text-body-secondary p-2" data-testid="volume-level-empty">{{ $t('volumes.bhEmpty') }}</div>
          <div v-else-if="lv && !lvRows.length" class="small text-body-secondary p-2" data-testid="volume-level-nomatch">{{ $t('volumes.bhNoMatch') }}</div>
        </div>
      </template>
    </template>
  </BModal>
  <OutputViewerModal :file="viewing?.file || null" :base="s3Base" :index="0" :count="1" @close="viewing = null" />
  <DpxViewerModal :frames="dpx ? dpx.frames : []" :base="s3Base" :start-index="dpx ? dpx.start : 0" @close="dpx = null" />
</template>

<script setup>
/**
 * VolumeFilesModal: what is on a network volume, as folders you open and close, with sizes. A volume cannot be read without a pod or RunPod's S3 API, so a listing is a job (three levels
 * from the folder asked for); a folder at the edge of what was listed has "List inside", which lists that folder the same way and adds it to the tree. Read-only.
 */
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { volumesAPI } from '../api/volumes'
import { errorText } from '../stores/toast'
import { fmtBytes as fmt } from '../utils/studioTree'
import { useUiStore } from '../stores/ui'
import DownloadPanel from './DownloadPanel.vue'
import LazyMedia from './LazyMedia.vue'
import OutputViewerModal from './OutputViewerModal.vue'
import DpxViewerModal from './DpxViewerModal.vue'
import { kindOf, viewUrl } from '../utils/outputs'
import { sharedThumbs, thumbKey } from '../utils/thumbs'
import { usePreviewsStore } from '../stores/previews'
import { outputPlace, sharedDir } from '../utils/shareddir'

const props = defineProps({ volume: { type: Object, default: null } })
const ui = useUiStore()
/** Opens Default Configuration at the S3 key fields; this window stays, so the volume can be listed afterwards. */
const addKeys = () => { ui.configFocus = 's3'; ui.configOpen = true }
const emit = defineEmits(['close'])
const job = ref(null), plan = ref(null), error = ref(''), working = ref(false)
// One folder at a time (the S3 route): core volumes.level, `aws s3 ls` of that folder only. A volume with no S3 API still lists through a pod, as a tree with sizes (below).
const levelMode = ref(false), lv = ref(null), lvLoading = ref(false), lvError = ref(''), lvPath = ref('/workspace'), lvFilter = ref('')
let lvSeq = 0
const crumbs = computed(() => { const parts = lvPath.value.split('/').filter(Boolean).slice(1); return [{ label: '/workspace', path: '/workspace' }, ...parts.map((p, i) => ({ label: p, path: `/workspace/${parts.slice(0, i + 1).join('/')}` }))] })
const lvRows = computed(() => {
  if (!lv.value) return []
  const q = lvFilter.value.trim().toLowerCase()
  const rows = [...lv.value.folders.map((f) => ({ dir: true, ...f })), ...lv.value.files.map((f) => ({ dir: false, path: `${lv.value.path}/${f.name}`, ...f }))]
  return q ? rows.filter((r) => r.name.toLowerCase().includes(q)) : rows
})
// ----- previews: images and videos as thumbnails, a DPX frame in the DPX viewer (the folder's DPX files are its sequence); read over S3 by the main process, no pod -----
const s3Base = computed(() => `s3file://${props.volume?.id || ''}`)
const isDpx = (n) => /\.dpx$/i.test(n)
const fileOf = (r) => ({ filename: r.name, subfolder: lvPath.value.replace(/^\/workspace\/?/, ''), type: 'volume', kind: kindOf(r.name), bytes: r.bytes })
const thumb = (r) => { const k = kindOf(r.name); return k === 'image' || k === 'video' ? { kind: k, src: viewUrl(s3Base.value, fileOf(r)) } : null }
const viewing = ref(null), dpx = ref(null)
// DPX thumbnails: the app's thumbnail store (utils/thumbs.js) decodes a frame to a small JPEG and keeps it in IndexedDB. A frame is ~50 MB, so nothing loads by itself: a cached preview shows at
// once, and "Load Previews" starts the app's preview batch (stores/previews.js) for this folder: a job in the Queue (Generations) with Stop, History notes and Retry Failed, four frames at a time,
// that goes on when this window is closed. The key is the volume and the file, so a frame seen before is never read twice.
const previewsStore = usePreviewsStore()
const dpxThumbs = reactive({})
const dpxRows = computed(() => (lv.value?.files || []).filter((f) => isDpx(f.name)))
const dpxMissing = computed(() => dpxRows.value.filter((f) => !dpxThumbs[f.name]))
const tkey = (r) => thumbKey(`volume.${props.volume?.id || ''}`, fileOf(r))
const tjob = (r) => ({ url: viewUrl(s3Base.value, fileOf(r)), bytes: r.bytes })
const mineRunning = computed(() => previewsStore.running && previewsStore.batch?.label === (props.volume?.name || '') && previewsStore.batch?.scope === lvPath.value)
const loadingPreviews = computed(() => mineRunning.value)
const dpxState = computed(() => Object.fromEntries(dpxRows.value.map((r) => [r.name, previewsStore.results[tkey(r)]?.status === 'error' ? 'error' : (mineRunning.value && !dpxThumbs[r.name] ? 'waiting' : '')])))
let thumbRun = 0
function resetThumbs() { thumbRun++; for (const k of Object.keys(dpxThumbs)) delete dpxThumbs[k] }   // a running batch is the app's: it goes on
async function peekThumbs(mine) {   // what is already in the cache, nothing fetched
  for (const r of dpxRows.value.slice(0, 300)) {
    const hit = await sharedThumbs().peek(tkey(r), tjob(r)).catch(() => null)
    if (mine !== thumbRun) return
    if (hit?.status === 'ready' && hit.url) dpxThumbs[r.name] = hit.url
  }
}
watch(() => previewsStore.version, () => { if (levelMode.value && lv.value) peekThumbs(thumbRun) })   // a frame of the batch finished: look again
function loadPreviews() {
  if (previewsStore.running) return
  previewsStore.start(dpxMissing.value.map((r) => ({ key: tkey(r), job: tjob(r), name: r.name })), props.volume?.name || '', lvPath.value, false, '')
}
const stopPreviews = () => previewsStore.stop()
function openFile(r) {   // an image or a video opens the viewer; a DPX frame opens the DPX viewer on that frame, the folder's DPX files as its sequence
  if (!isDpx(r.name)) { viewing.value = { file: fileOf(r) }; return }
  const seq = (lv.value?.files || []).filter((f) => isDpx(f.name))
  dpx.value = { frames: seq.map(fileOf), start: Math.max(0, seq.findIndex((f) => f.name === r.name)) }
}
// A folder row's size and last modified: S3 gives none for a folder, so the files in it are listed (one folder at a time, three at once, at most 60 folders) and added up. A folder of folders is looked into two levels down, 8 each;
// what was not looked into marks the figure as a floor (≥) and the date as the newest file seen.
const folderInfo = ref({})
async function summarize(path, depth) {
  const r = await volumesAPI.level(props.volume.id, path)
  let bytes = 0, modified = '', created = '', partial = !!r.truncated
  for (const f of r.files || []) { bytes += f.bytes || 0; if ((f.modified || '') > modified) modified = f.modified; if (f.modified && (!created || f.modified < created)) created = f.modified }
  const subs = r.folders || []
  if (subs.length && depth > 0) {
    if (subs.length > 8) partial = true
    for (const sub of subs.slice(0, 8)) { const x = await summarize(sub.path, depth - 1); bytes += x.bytes; if (x.modified > modified) modified = x.modified; if (x.created && (!created || x.created < created)) created = x.created; partial = partial || x.partial }
  } else if (subs.length) partial = true
  return { bytes, modified, created, partial }
}
async function loadFolderInfo(folders, mine) {
  const todo = (folders || []).slice(0, 60); let next = 0
  await Promise.all(Array.from({ length: Math.min(3, todo.length) }, async () => {
    while (next < todo.length && mine === lvSeq) {
      const f = todo[next++]
      try { const x = await summarize(f.path, 2); if (mine === lvSeq) folderInfo.value = { ...folderInfo.value, [f.path]: x } } catch { if (mine === lvSeq) folderInfo.value = { ...folderInfo.value, [f.path]: { failed: true } } }
    }
  }))
}
const sizeOf = (r) => { if (!r.dir) return fmt(r.bytes); const x = folderInfo.value[r.path]; return !x ? '…' : x.failed ? '' : `${x.partial ? '≥ ' : ''}${fmt(x.bytes)}` }
const stamp = (m) => (m || '').replace('T', ' ').slice(0, 16)
const whenOf = (r) => stamp(r.dir ? folderInfo.value[r.path]?.modified : r.modified)
const madeOf = (r) => stamp(r.dir ? folderInfo.value[r.path]?.created : r.modified)   // S3 keeps no creation time: an object is written once, so its modified is when it was made; a folder's is its oldest file
async function goLevel(p) {
  const mine = ++lvSeq
  lvLoading.value = true; lvError.value = ''; lvFilter.value = ''; resetThumbs(); folderInfo.value = {}
  try { const r = await volumesAPI.level(props.volume.id, p); if (mine !== lvSeq) return; lv.value = r; lvPath.value = r.path; peekThumbs(thumbRun); void loadFolderInfo(r.folders, mine) } catch (e) { if (mine !== lvSeq) return; if (/no core call/i.test(String(e?.message || e))) { levelMode.value = false; return }   /* a core older than this window (a dev session not restarted): the pod-based tree below still works */ lvError.value = errorText(e) } finally { if (mine === lvSeq) lvLoading.value = false }
}
const entries = ref(new Map())       // absolute path -> bytes, merged across the listings
const edge = ref(new Set())          // folders whose insides were not listed (they sat at the edge of a listing)
const collapsed = ref(new Set())
let timer = null, base = '/workspace'
const root = '/workspace'
const total = computed(() => entries.value.get(root) ?? 0)
const kidsOf = (p) => [...entries.value.keys()].filter((k) => k !== root && k.slice(0, k.lastIndexOf('/')) === p)
const openable = computed(() => [...entries.value.keys()].filter((k) => kidsOf(k).length))
const rows = computed(() => {
  const out = []
  const walk = (p, depth) => {
    for (const k of kidsOf(p).sort((a, b) => (entries.value.get(b) - entries.value.get(a)) || a.localeCompare(b))) {
      const hasKids = kidsOf(k).length > 0
      out.push({ path: k, label: k.slice(k.lastIndexOf('/') + 1), depth, bytes: entries.value.get(k), hasKids, edge: edge.value.has(k) && !hasKids && entries.value.get(k) > 0, share: total.value ? Math.max(1, Math.round((entries.value.get(k) / total.value) * 100)) : 0 })
      if (hasKids && !collapsed.value.has(k)) walk(k, depth + 1)
    }
  }
  walk(root, 0)
  return out
})
const toggle = (p) => { const s = new Set(collapsed.value); s.has(p) ? s.delete(p) : s.add(p); collapsed.value = s }
const expandAll = () => { collapsed.value = new Set() }
// ----- save a folder of comfy-shared/ to the same place under ComfyUI-Shared (over the volume's S3 API) -----
const dl = ref(null)
let asked = 0
const savable = (p) => p.startsWith(`${root}/comfy-shared/`)
async function save(p) {
  dl.value = null
  const rel = p.slice(root.length + 1), sub = rel.slice('comfy-shared/'.length)
  // what is in output/ comes down into the Output Folder (docs/ADR-095); the rest to the same place under ComfyUI-Shared
  let dest = ''
  if (sub === 'output' || sub.startsWith('output/')) { const { dir } = await outputPlace(); dest = dir ? `${dir}${sub.slice('output'.length)}` : '' } else { const shared = await sharedDir(); dest = shared ? `${shared}/${sub}` : '' }
  dl.value = { key: ++asked, label: rel, items: [{ source: { type: 'volume', volume_id: props.volume.id }, prefix: `${rel}/`, dest }] }
}
function stop() { if (timer) { clearInterval(timer); timer = null } }
/** Add a finished listing: its entries, and the folders at its far edge (three levels below the folder listed) as ones whose insides are still unknown. New folders start closed; the folder just listed opens. */
const seen = new Set()
function merge(j) {
  const m = new Map(entries.value), e = new Set(edge.value)
  const baseDepth = base.split('/').length
  for (const x of j.listing || []) { m.set(x.path, x.bytes); if (x.path.split('/').length - baseDepth >= 3) e.add(x.path) }
  e.delete(base)
  const c = new Set(collapsed.value)
  for (const k of m.keys()) if (!seen.has(k)) { seen.add(k); c.add(k) }
  c.delete(base)
  entries.value = m; edge.value = e; collapsed.value = c
}
async function poll() {
  try {
    job.value = await volumesAPI.job(job.value.id)
    if (['done', 'failed', 'cancelled'].includes(job.value.state)) { stop(); working.value = false; if (job.value.state === 'done') merge(job.value); else error.value = job.value.error || job.value.state }
  } catch (e) { stop(); working.value = false; error.value = errorText(e) }
}
async function list(path) {
  error.value = ''; working.value = true; base = path
  try { job.value = await volumesAPI.browse(props.volume.id, path === '/workspace' ? '' : path); timer = setInterval(poll, 2000) } catch (e) { working.value = false; error.value = errorText(e) }
}
function close() { stop(); if (job.value && working.value) volumesAPI.cancel(job.value.id).catch(() => {}); emit('close') }
watch(() => props.volume?.id, async (id) => { stop(); dl.value = null; job.value = null; plan.value = null; error.value = ''; entries.value = new Map(); edge.value = new Set(); collapsed.value = new Set(); seen.clear(); working.value = false; levelMode.value = false; lv.value = null; lvError.value = ''; lvPath.value = '/workspace'; if (id) { try { plan.value = await volumesAPI.plan(id) } catch { /* the start says why */ } if (plan.value?.route === 's3') { levelMode.value = true; await goLevel('/workspace') } } }, { immediate: true })
onBeforeUnmount(stop)
</script>

<style scoped>
.preview { width: 5rem; height: 2.8rem; flex: none; display: flex; align-items: center; justify-content: center; overflow: hidden; padding: 0; border: 0; background: transparent; color: inherit; font-size: 0.75rem; }
.preview img { max-width: 100%; max-height: 100%; }
.preview :deep(.thumb) { height: 2.8rem; }
.preview :deep(.lm) { max-width: 100%; }
.explorer { background: #20232a; max-height: 60vh; overflow: auto; }
.row-line { padding-top: 0.15rem; padding-bottom: 0.15rem; border-bottom: 1px solid rgba(255, 255, 255, 0.04); }
.caret { width: 1rem; background: none; border: 0; padding: 0; color: var(--bs-secondary-color); font-size: 0.7rem; }
.name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.act { width: 1.5rem; flex: none; text-align: right; }
.share { width: 5rem; height: 0.35rem; background: rgba(255, 255, 255, 0.08); border-radius: 0.2rem; overflow: hidden; flex: none; }
.share-bar { display: block; height: 100%; background: #508cff; }
</style>
