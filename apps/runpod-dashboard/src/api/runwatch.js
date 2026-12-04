import axios from 'axios'
import { core } from './bridge'
import { API_BASE } from './pods'

// The run watch (docs/ADR-080): finished runs on any running pod go into the History. The core over IPC in the app, the fake API in a browser.
const ipc = core && {
  status: () => core.invoke('runwatch', 'status'),
  start: (o) => core.invoke('runwatch', 'start', [o || {}]),
  stop: () => core.invoke('runwatch', 'stop'),
  report: () => core.invoke('runwatch', 'report'),
}
const http = {
  async status() { return (await axios.get(`${API_BASE}/runwatch`)).data },
  async start(o) { return (await axios.post(`${API_BASE}/runwatch/start`, o || {})).data },
  async stop() { return (await axios.post(`${API_BASE}/runwatch/stop`)).data },
  async report() { return (await axios.get(`${API_BASE}/runwatch/report`)).data },
}
const raw = ipc || http
const EMPTY = { enabled: false, every_s: 60, match: '', started_at: null, last_read: null, totals: { succeeded: 0, failed: 0, running: 0 }, pods: [], runs: [], notes: [] }
export const runwatchAPI = {
  status: async () => { try { return { ...EMPTY, ...((await raw.status()) || {}) } } catch { return EMPTY } },
  start: async (o) => raw.start(o),
  stop: async () => raw.stop(),
  report: async () => { const r = await raw.report(); return typeof r === 'string' ? r : r?.text || '' },
}
