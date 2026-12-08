import axios from 'axios'
import { core } from './bridge'
import { API_BASE } from './pods'

// Default Configuration's "Clear Depth Working Passes After a Run" (docs/ADR-098): its own setting, outside the configuration that is saved whole.
const ipc = core && {
  get: () => core.invoke('depthCleanup', 'get'),
  set: (on) => core.invoke('depthCleanup', 'set', [on === true]),
}
const http = {
  async get() { const { data } = await axios.get(`${API_BASE}/depth-cleanup`); return data },
  async set(on) { const { data } = await axios.put(`${API_BASE}/depth-cleanup`, { enabled: on === true }); return data },
}
export const depthCleanupAPI = ipc || http
