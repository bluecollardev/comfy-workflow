<template>
  <Teleport to="body">
    <div v-if="row" class="pair-overlay" data-testid="eye-pair" @click.self="$emit('close')">
      <div class="pair-card" role="dialog" aria-modal="true" :aria-label="$t('outputs.eye.pairTitle', { n: row.no })">
        <div class="d-flex align-items-center gap-2 mb-2">
          <strong data-testid="eye-pair-title">{{ $t('outputs.eye.pairTitle', { n: row.no }) }}</strong>
          <BButton variant="outline-light" size="sm" class="ms-auto" :disabled="index <= 0" data-testid="eye-pair-prev" :title="$t('outputs.eye.prevFrame')" @click="step(-1)"><i class="fa-solid fa-chevron-left"></i></BButton>
          <span class="small text-body-secondary" data-testid="eye-pair-pos">{{ $t('outputs.dpx.frameOf', { n: index + 1, total: rows.length }) }}</span>
          <BButton variant="outline-light" size="sm" :disabled="index >= rows.length - 1" data-testid="eye-pair-next" :title="$t('outputs.eye.nextFrame')" @click="step(1)"><i class="fa-solid fa-chevron-right"></i></BButton>
          <button type="button" class="btn-close btn-close-white" :aria-label="$t('pod.close')" data-testid="eye-pair-close" @click="$emit('close')"></button>
        </div>
        <div class="eyes">
          <figure v-for="eye in EYES" :key="eye" class="mb-0" data-testid="eye-pair-side" :data-eye="eye" :data-state="state[eye]">
            <figcaption class="small fw-semibold mb-1">{{ $t(`outputs.eye.${eye}`) }}<span class="fw-normal text-body-secondary ms-2">{{ row[eye]?.file.filename }}</span></figcaption>
            <div class="stage">
              <canvas v-show="state[eye] === 'ready'" :ref="(el) => (canvases[eye] = el)"></canvas>
              <BSpinner v-if="state[eye] === 'loading'" small />
              <span v-else-if="state[eye] === 'missing'" class="small text-body-secondary">{{ $t('outputs.eye.noFrame') }}</span>
              <span v-else-if="state[eye] === 'failed'" class="small text-warning">{{ errors[eye] }}</span>
            </div>
          </figure>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
/** EyePairModal: one frame number of a stereo pair, left and right side by side (the same page-side DPX decode as the viewer; a preview, not colour-managed). Arrows step, Esc closes. */
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { core } from '../api/bridge'
import { viewUrl } from '../utils/outputs'
import { createFrameLoader, drawToCanvas, problemOfError } from '../utils/dpx'
import { appReader } from '../utils/thumbs'
import { errorText } from '../stores/toast'

const props = defineProps({ rows: { type: Array, default: () => [] }, start: { type: Number, default: 0 }, base: { type: String, default: '' } })
const emit = defineEmits(['close'])
const EYES = ['left', 'right']
const loader = createFrameLoader({ concurrency: 2, maxWidth: 1280, fallback: appReader(core) })
const index = ref(0), canvases = {}, state = reactive({}), errors = reactive({})
const row = computed(() => props.rows[index.value] || null)
let token = 0
async function show() {
  const mine = ++token, r = row.value
  loader.abortAll()
  if (!r) return
  await Promise.all(EYES.map(async (eye) => {
    if (!r[eye]) { state[eye] = 'missing'; return }
    state[eye] = 'loading'
    try {
      const fr = await loader.load(viewUrl(props.base, r[eye].file), { priority: 1 })
      await nextTick()
      if (mine !== token || !canvases[eye]) return
      drawToCanvas(canvases[eye], fr); state[eye] = 'ready'
    } catch (e) { if (mine === token && e?.name !== 'AbortError') { errors[eye] = problemOfError(e)?.kind || errorText(e); state[eye] = 'failed' } }
  }))
}
const step = (d) => { index.value = Math.min(props.rows.length - 1, Math.max(0, index.value + d)) }
watch(() => [props.rows, props.start], () => { index.value = props.start; show() }, { immediate: true })
watch(index, show)
const onKey = (e) => {
  if (!row.value) return
  if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); emit('close') }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1) }
  else if (e.key === 'ArrowRight') { e.preventDefault(); step(1) }
}
window.addEventListener('keydown', onKey, true)
onBeforeUnmount(() => { window.removeEventListener('keydown', onKey, true); token++; loader.abortAll() })
</script>

<style scoped>
.pair-overlay { position: fixed; inset: 0; z-index: 2500; background: rgba(0, 0, 0, 0.85); display: flex; align-items: center; justify-content: center; padding: 1rem; }
.pair-card { background: #20232a; border: 1px solid rgba(255, 255, 255, 0.15); border-radius: 0.5rem; padding: 1rem; width: 98vw; max-height: 96vh; overflow: auto; }
.eyes { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.5rem; }
figcaption { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.stage { background: #14161b; border-radius: 0.375rem; min-height: 8rem; display: flex; align-items: center; justify-content: center; }
canvas { max-width: 100%; max-height: 80vh; }
</style>
