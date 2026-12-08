import axios from 'axios'
import { core } from './bridge'
import { API_BASE } from './pods'

// The round-import queue (docs/ADR-038). The core over IPC in the app; HTTP against the fake API in a browser.
const ipc = core && {
  plan: (round, opts) => core.invoke('queue', 'plan', [round, opts]),
  import: (round, opts) => core.invoke('queue', 'import', [round, opts]),
  importMany: (items, opts) => core.invoke('queue', 'importMany', [items, opts]),
  list: () => core.invoke('queue', 'list'),
  cancelTask: (id) => core.invoke('queue', 'cancelTask', [id]),
  cancelImport: (id) => core.invoke('queue', 'cancelImport', [id]),
  retryTask: (id) => core.invoke('queue', 'retryTask', [id]),
  retryPush: (id) => core.invoke('queue', 'retryPush', [id]),
  approveOverwrite: (id, by) => core.invoke('queue', 'approveOverwrite', [id, by]),
  gpuOptions: (id) => core.invoke('queue', 'gpuOptions', [id]),
  retryGpus: (id, gpus) => core.invoke('queue', 'retryGpus', [id, gpus]),
  purge: (opts) => core.invoke('queue', 'purge', [opts]),
  setLimits: (id, limits) => core.invoke('queue', 'setLimits', [id, limits]),
  preflight: (volume, round, shots) => core.invoke('volumes', 'preflight', [volume, round, shots]),
  clearDepthCache: (volume, folder) => core.invoke('volumes', 'clearDepthCache', [volume, folder]),
  emptyFiles: () => core.invoke('volumes', 'emptyFiles', ['']),
  removeEmptyFiles: (volume, files) => core.invoke('volumes', 'removeEmptyFiles', [volume, files]),
}
const http = {
  async plan(round, opts) { const { data } = await axios.post(`${API_BASE}/queue/plan`, { round, ...opts }); return data },
  async importMany(items, opts) { const { data } = await axios.post(`${API_BASE}/queue/import-many`, { items, ...opts }); return data },
  async import(round, opts) { const { data } = await axios.post(`${API_BASE}/queue/import`, { round, ...opts }); return data },
  async list() { const { data } = await axios.get(`${API_BASE}/queue`); return data },
  async cancelTask(id) { const { data } = await axios.post(`${API_BASE}/queue/tasks/${id}/cancel`); return data },
  async cancelImport(id) { const { data } = await axios.post(`${API_BASE}/queue/imports/${id}/cancel`); return data },
  async purge(opts) { const { data } = await axios.post(`${API_BASE}/queue/purge`, opts); return data },
  async approveOverwrite(id, by) { const { data } = await axios.post(`${API_BASE}/queue/tasks/${id}/approve-overwrite`, { approved_by: by }); return data },
  async retryTask(id) { const { data } = await axios.post(`${API_BASE}/queue/tasks/${id}/retry`); return data },
  async retryPush(id) { const { data } = await axios.post(`${API_BASE}/queue/tasks/${id}/retry-push`); return data },
  async gpuOptions(id) { const { data } = await axios.get(`${API_BASE}/queue/tasks/${id}/gpus`); return data },
  async retryGpus(id, gpus) { const { data } = await axios.post(`${API_BASE}/queue/tasks/${id}/gpus`, { gpus }); return data },
  async setLimits(id, limits) { const { data } = await axios.post(`${API_BASE}/queue/imports/${id}/limits`, limits); return data },
  async preflight(volume, round, shots) { const { data } = await axios.post(`${API_BASE}/volumes/preflight`, { volume, round, shots }); return data },
  async clearDepthCache(volume, folder) { const { data } = await axios.post(`${API_BASE}/volumes/clear-depth-cache`, { volume, folder }); return data },
  async emptyFiles() { const { data } = await axios.get(`${API_BASE}/volumes/empty-files`); return data },
  async removeEmptyFiles(volume, files) { const { data } = await axios.post(`${API_BASE}/volumes/empty-files`, { volume, files }); return data },
}
export const queueAPI = ipc || http
