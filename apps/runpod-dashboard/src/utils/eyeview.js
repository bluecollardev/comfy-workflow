// Which eyes the DPX Frame Outputs section shows (Both, Left Eye, Right Eye): one choice for every element. Every Outputs window opens on Both
// (Lucas, 2026-12-08), so the choice lasts while the window is open and is not stored.
import { ref } from 'vue'

export const EYE_VIEWS = ['both', 'left', 'right']
export const eyeView = ref('both')
