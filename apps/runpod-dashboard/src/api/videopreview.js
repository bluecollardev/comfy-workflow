import axios from 'axios'
import { core } from './bridge'
import { API_BASE } from './pods'

// docs/ADR-083: an H.264 preview copy of a video the player cannot play (ffmpeg on this PC). The core over IPC in the app; HTTP against the fake API in a browser.
const ipc = core && {
  make: (url, stamp) => core.invoke('videopreview', 'make', [url, { stamp }]),
  clear: () => core.invoke('videopreview', 'clear', []),
}
const http = {
  async make(url, stamp) { const { data } = await axios.post(`${API_BASE}/video-preview`, { url, stamp }); return data },
  async clear() { const { data } = await axios.delete(`${API_BASE}/video-preview`); return data },
}
export const videopreviewAPI = ipc || http
