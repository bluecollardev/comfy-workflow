// Which eyes the DPX Frame Outputs section shows (Both, Left Eye, Right Eye): one choice for every element and window, remembered.
import { ref, watch } from 'vue'

const KEY = 'outputs.dpxEyes'
export const EYE_VIEWS = ['both', 'left', 'right']
const stored = () => { try { const v = localStorage.getItem(KEY); return EYE_VIEWS.includes(v) ? v : 'both' } catch { return 'both' } }
export const eyeView = ref(stored())
watch(eyeView, (v) => { try { localStorage.setItem(KEY, v) } catch { /* storage blocked */ } })
