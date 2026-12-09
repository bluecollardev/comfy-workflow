import axios from 'axios'
import { core } from './bridge'
import { API_BASE } from './pods'

// Network volumes: the account's volumes with their pods, cost and datacenter; create, resize, delete, use as default.
const ipc = core && {
  list: () => core.invoke('volumes', 'list'),
  create: (input) => core.invoke('volumes', 'create', [input]),
  resize: (id, size_gb) => core.invoke('volumes', 'resize', [id, size_gb]),
  remove: (id) => core.invoke('volumes', 'remove', [id]),
  useAsDefault: (id) => core.invoke('volumes', 'useAsDefault', [id]),
  setShared: (id) => core.invoke('volumes', 'setShared', [id || '']),
  setModelsOnly: (id, on) => core.invoke('volumes', 'setModelsOnly', [id, on === true]),
  plan: (id) => core.invoke('volumes', 'plan', [id]),
  browse: (id, path) => core.invoke('volumes', 'browse', [id, path || '']),
  level: (id, path) => core.invoke('volumes', 'level', [id, path || '']),
  erase: (id, keys, o) => core.invoke('volumes', 'erase', [id, keys, o]),
  clone: (id, o) => core.invoke('volumes', 'clone', [id, o]),
  job: (id) => core.invoke('volumes', 'job', [id]),
  jobs: () => core.invoke('volumes', 'jobs'),
  dropInterrupted: (name) => core.invoke('volumes', 'dropInterrupted', [name]),
  reattach: (name) => core.invoke('volumes', 'reattach', [name]),
  cancel: (id) => core.invoke('volumes', 'cancel', [id]),
  erasable: () => core.invoke('volumes', 'erasable'),
  getOrder: () => core.invoke('volumes', 'getOrder'),
  setOrder: (ids) => core.invoke('volumes', 'setOrder', [ids]),
}
const http = {
  async list() { const { data } = await axios.get(`${API_BASE}/volumes`); return data },
  async create(input) { const { data } = await axios.post(`${API_BASE}/volumes`, input); return data },
  async resize(id, size_gb) { const { data } = await axios.patch(`${API_BASE}/volumes/${encodeURIComponent(id)}`, { size_gb }); return data },
  async remove(id) { const { data } = await axios.delete(`${API_BASE}/volumes/${encodeURIComponent(id)}`); return data },
  async plan(id) { const { data } = await axios.get(`${API_BASE}/volumes/${encodeURIComponent(id)}/plan`); return data },
  async level(id, path) { const { data } = await axios.post(`${API_BASE}/volumes/${encodeURIComponent(id)}/level`, { path }); return data },
  async browse(id, path) { const { data } = await axios.post(`${API_BASE}/volumes/${encodeURIComponent(id)}/browse`, { path }); return data },
  async clone(id, o) { const { data } = await axios.post(`${API_BASE}/volumes/${encodeURIComponent(id)}/clone`, o); return data },
  async erase(id, keys, o) { const { data } = await axios.post(`${API_BASE}/volumes/${encodeURIComponent(id)}/erase`, { keys, ...o }); return data },
  async jobs() { const { data } = await axios.get(`${API_BASE}/volumes/jobs`); return data },
  async dropInterrupted(name) { const { data } = await axios.post(`${API_BASE}/volumes/jobs/drop`, { name }); return data },
  async reattach(name) { const { data } = await axios.post(`${API_BASE}/volumes/jobs/reattach`, { name }); return data },
  async job(id) { const { data } = await axios.get(`${API_BASE}/volumes/job`, { params: { id } }); return data },
  async cancel(id) { const { data } = await axios.post(`${API_BASE}/volumes/job/cancel`, { id }); return data },
  async erasable() { const { data } = await axios.get(`${API_BASE}/volumes/erasable`); return data },
  async setModelsOnly(id, on) { const { data } = await axios.post(`${API_BASE}/volumes/models-only`, { id, on: on === true }); return data },
  async setShared(id) { const { data } = await axios.post(`${API_BASE}/volumes/shared`, { id: id || '' }); return data },
  async useAsDefault(id) { const { data } = await axios.post(`${API_BASE}/volumes/${encodeURIComponent(id)}/default`); return data },
}
http.getOrder = async () => (await axios.get(`${API_BASE}/volumes/order`)).data
http.setOrder = async (ids) => (await axios.put(`${API_BASE}/volumes/order`, { order: ids })).data
const raw = ipc || http
// The display order of the volume rows (docs: stored in the configuration, so it travels with export and import). Assumed core: volumes.getOrder() -> string[], volumes.setOrder(ids) -> string[].
// A core that predates it answers "no core call volumes.getOrder": an empty order, and a drop only lasts this session.
const NO_CALL = /no core call/i
const missing = (e) => NO_CALL.test(String(e?.response?.data?.detail || e?.message || e))
export const volumesAPI = {
  ...raw,
  getOrder: async () => { try { const r = await raw.getOrder(); return Array.isArray(r) ? r : Array.isArray(r?.order) ? r.order : [] } catch (e) { if (missing(e)) return []; throw e } },
  setOrder: async (ids) => { try { const r = await raw.setOrder(ids); return Array.isArray(r) ? r : Array.isArray(r?.order) ? r.order : ids } catch (e) { if (missing(e)) return ids; throw e } },
}
