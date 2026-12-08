import axios from 'axios'
import { core } from './bridge'
import { API_BASE } from './pods'

// Run reports and the pod run analysis (docs/ADR-092). The core over IPC in the app; HTTP against the fake API in a browser.
const ipc = core && {
  list: () => core.invoke('runreports', 'list', []),
  get: (id) => core.invoke('runreports', 'get', [id]),
  preview: (id) => core.invoke('runreports', 'preview', [id]),
  send: (id, o) => core.invoke('runreports', 'send', [id, o]),
  analysis: () => core.invoke('runreports', 'analysis', []),
  podRuns: (podId) => core.invoke('runreports', 'podRuns', [podId ? { pod_id: podId } : {}]),
  podRun: (jobId) => core.invoke('runreports', 'podRun', [jobId]),
  batches: () => core.invoke('runreports', 'batches', []),
  batch: (id) => core.invoke('runreports', 'batch', [id]),
  batchPreview: (id) => core.invoke('runreports', 'batchPreview', [id]),
  batchSend: (id, o) => core.invoke('runreports', 'batchSend', [id, o]),
}
const http = {
  async list() { const { data } = await axios.get(`${API_BASE}/run-reports`); return data },
  async get(id) { const { data } = await axios.get(`${API_BASE}/run-reports/${encodeURIComponent(id)}`); return data },
  async preview(id) { const { data } = await axios.get(`${API_BASE}/run-reports/${encodeURIComponent(id)}/preview`); return data },
  async send(id, o) { const { data } = await axios.post(`${API_BASE}/run-reports/${encodeURIComponent(id)}/send`, o); return data },
  async analysis() { const { data } = await axios.get(`${API_BASE}/run-analysis`); return data },
  async podRuns(podId) { const { data } = await axios.get(`${API_BASE}/run-analysis/runs`, { params: { pod_id: podId } }); return data },
  async podRun(jobId) { const { data } = await axios.get(`${API_BASE}/run-analysis/runs/${encodeURIComponent(jobId)}`); return data },
  async batches() { const { data } = await axios.get(`${API_BASE}/run-batches`); return data },
  async batch(id) { const { data } = await axios.get(`${API_BASE}/run-batches/${encodeURIComponent(id)}`); return data },
  async batchPreview(id) { const { data } = await axios.get(`${API_BASE}/run-batches/${encodeURIComponent(id)}/preview`); return data },
  async batchSend(id, o) { const { data } = await axios.post(`${API_BASE}/run-batches/${encodeURIComponent(id)}/send`, o); return data },
}
export const runReportsAPI = ipc || http
