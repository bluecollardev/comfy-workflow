import axios from 'axios';
import { core } from './bridge';

// Dev server (Vite on :5173) talks to the API cross-origin; a production build is served by the
// API itself (and by the Electron app), so it uses the same origin — no CORS, OAuth lands home.
export const API_BASE = import.meta.env.VITE_API_BASE ?? (import.meta.env.DEV ? 'http://localhost:8000/api' : '/api');

const toRequest = (podData) => ({
  name: podData.name,
  gpu: podData.gpu,
  gpu_count: podData.gpuCount || 1,
  data_center_id: podData.dataCenterId || null,   // a choice without a network volume; with one, the volume's datacenter wins
  instance_type: podData.instanceType || 'spot',
  volume_gb: podData.volumeGb ?? 0,
  disk_gb: podData.diskGb || 20,
  image: podData.image || 'configured',
  idle_stop_minutes: podData.idleStopMinutes ?? null,
  env_vars: podData.envVars || {},
  build_args: podData.buildArgs || {},
  pip_requirements: podData.pipRequirements || '',
  custom_nodes: podData.customNodes || [],
  start_ssh: podData.startSsh !== false,
  start_jupyter: podData.startJupyter === true,
  apply_mounts: podData.applyMounts !== false,
  round: podData.round || undefined,   // the round to put the new pod in (ADR-039)
  folders: podData.folders || undefined,   // this pod's own folder paths and ticks (ADR-095)
  config: podData.config || null,   // this pod's own configuration (the Default Configuration's shape), or the default
});

// Inside Electron every call goes to the core over IPC; in a browser, to the API over HTTP.
const ipc = core && {
  listPods: () => core.invoke('pods', 'list'),
  getPod: (id) => core.invoke('pods', 'get', [id]),
  createPod: (podData) => core.invoke('pods', 'create', [toRequest(podData)]),
  gpus: (dc) => core.invoke('pods', 'gpus', [dc || '']),
  volume: (id) => core.invoke('pods', 'volume', [id || '']),
  credits: () => core.invoke('pods', 'credits'),
  datacenters: (fresh) => core.invoke('pods', 'datacenters', [!!fresh]),
  setIdle: (id, minutes) => core.invoke('pods', 'setIdle', [id, minutes]),
  rename: (id, name) => core.invoke('pods', 'rename', [id, name]),
  setRound: (id, round) => core.invoke('pods', 'setRound', [id, round]),
  setShot: (podId, shot) => core.invoke('pods', 'setShot', [podId, shot]),
  renameRound: (round, name) => core.invoke('pods', 'renameRound', [round, name]),
  deleteRound: (round) => core.invoke('pods', 'deleteRound', [round]),
  stopPod: (id) => core.invoke('pods', 'stop', [id]),
  resumePod: (id) => core.invoke('pods', 'resume', [id]),
  deletePod: (id) => core.invoke('pods', 'remove', [id]),
  getDashboard: () => core.invoke('pods', 'dashboard'),
  details: (id) => core.invoke('pods', 'details', [id]),
  recreate: (id) => core.invoke('pods', 'recreate', [id]),
  resumeWhenFree: (id, opts) => core.invoke('pods', 'resumeWhenFree', [id, opts || {}]),
  createWhenFree: (podData, opts) => core.invoke('pods', 'createWhenFree', [toRequest(podData), opts || {}]),
  createLikeWhenFree: (id, gpu, opts) => core.invoke('pods', 'createLikeWhenFree', [id, gpu, opts || {}]),
  watches: () => core.invoke('pods', 'watches'),
  cancelWatch: (id) => core.invoke('pods', 'cancelWatch', [id]),
  config: (id) => core.invoke('pods', 'config', [id]),
  setConfig: (id, config) => core.invoke('pods', 'setConfig', [id, config]),
};

const http = {
  // List all pods
  async listPods() {
    const { data } = await axios.get(`${API_BASE}/pods`);
    return data;
  },

  // Get single pod
  async getPod(podId) {
    const { data } = await axios.get(`${API_BASE}/pods/${podId}`);
    return data;
  },

  // Create new pod
  async createPod(podData) {
    const { data } = await axios.post(`${API_BASE}/pods`, toRequest(podData));
    return data;
  },

  // The GPU menu the API allows (16-24 GB cards, cheapest first)
  async gpus(dc) {
    const { data } = await axios.get(`${API_BASE}/gpus`, { params: dc ? { dc } : {} });
    return data;
  },
  async credits() {
    const { data } = await axios.get(`${API_BASE}/credits`);
    return data;
  },
  async volume(id) {
    const { data } = await axios.get(`${API_BASE}/volumes/${encodeURIComponent(id)}`);
    return data;
  },
  async datacenters(fresh) {
    const { data } = await axios.get(`${API_BASE}/datacenters`, { params: fresh ? { fresh: 1 } : undefined });
    return data;
  },

  // The name this app shows for a pod (RunPod's own is untouched); empty goes back to RunPod's
  async rename(podId, name) {
    const { data } = await axios.put(`${API_BASE}/pods/${podId}/name`, { name });
    return data;
  },

  // Put a pod in a round (ADR-039), or take it out with an empty round
  async setRound(podId, round) {
    const { data } = await axios.put(`${API_BASE}/pods/${podId}/round`, { round });
    return data;
  },

  // Say which shot a pod works on (free text or one of its round's shots); empty clears it
  async setShot(podId, shot) {
    const { data } = await axios.put(`${API_BASE}/pods/${podId}/shot`, { shot });
    return data;
  },

  // Name a round in this app (the delivery round's own name is kept); empty goes back to it
  async renameRound(round, name) {
    const { data } = await axios.put(`${API_BASE}/rounds/name`, { round, name });
    return data;
  },

  // Delete a round on our side: its pods leave it, nothing on RunPod is touched
  async deleteRound(round) {
    const { data } = await axios.delete(`${API_BASE}/rounds`, { params: { round } });
    return data;
  },

  // Watch a pod for idleness (minutes > 0) or stop watching it (0)
  async setIdle(podId, minutes) {
    const { data } = await axios.put(`${API_BASE}/pods/${podId}/idle`, null, { params: { minutes } });
    return data;
  },

  // Stop a pod
  async stopPod(podId) {
    const { data } = await axios.post(`${API_BASE}/pods/${podId}/stop`);
    return data;
  },

  // Resume a pod
  async resumePod(podId) {
    const { data } = await axios.post(`${API_BASE}/pods/${podId}/resume`);
    return data;
  },

  // Delete a pod
  async deletePod(podId) {
    const { data } = await axios.delete(`${API_BASE}/pods/${podId}`);
    return data;
  },

  // Get dashboard stats
  async getDashboard() {
    const { data } = await axios.get(`${API_BASE}/dashboard`);
    return data;
  },

  // Same pod, new host: for a stopped pod whose host has no free GPU
  async recreate(id) {
    const { data } = await axios.post(`${API_BASE}/pods/${id}/recreate`);
    return data;
  },

  // Retry later: keep trying to resume (or create) until RunPod has a free card, and the watches that are doing it
  async resumeWhenFree(id, opts) {
    const { data } = await axios.post(`${API_BASE}/pods/${id}/resume-when-free`, opts || {});
    return data;
  },
  async createWhenFree(podData, opts) {
    const { data } = await axios.post(`${API_BASE}/pods/create-when-free`, { request: toRequest(podData), ...(opts || {}) });
    return data;
  },
  async createLikeWhenFree(id, gpu, opts) {
    const { data } = await axios.post(`${API_BASE}/pods/${id}/create-like-when-free`, { gpu, ...(opts || {}) });
    return data;
  },
  async watches() {
    const { data } = await axios.get(`${API_BASE}/pod-watches`);
    return data;
  },
  async cancelWatch(id) {
    const { data } = await axios.delete(`${API_BASE}/pod-watches/${id}`);
    return data;
  },

  // A pod's own configuration (null = the Default Configuration), and setting or clearing it
  async config(id) {
    const { data } = await axios.get(`${API_BASE}/pods/${id}/config`);
    return data;
  },
  async setConfig(id, config) {
    const { data } = await axios.put(`${API_BASE}/pods/${id}/config`, config);
    return data;
  },

  // The pod as RunPod describes it: status text, price, place, card, console link
  async details(id) {
    const { data } = await axios.get(`${API_BASE}/pods/${id}/details`);
    return data;
  },
};

export const podsAPI = ipc || http;
