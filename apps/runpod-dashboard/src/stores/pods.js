import { defineStore } from 'pinia'
import { ref } from 'vue'
import { podsAPI } from '../api/pods'
import { errorText, useToastStore } from './toast'
import { t } from '../i18n'
import { fold, fresh } from '../sync-progress'

/**
 * The pods and their stats, and every action on them. One source of truth for the dashboard:
 * App loads it and keeps it fresh, Stats and Dashboard read it, PodForm and the cards act
 * through it. Each action reports through the toast store and refreshes the list after a
 * success; `actionError` holds the last failure for an inline alert.
 */
export const REFRESH_MS = 30_000
export const STARTING_REFRESH_MS = 8_000   // while a pod is coming up, poll fast so the card follows it

export const usePodsStore = defineStore('pods', () => {
  const toast = useToastStore()
  const stats = ref({})
  const pods = ref([])
  const initialLoading = ref(true)
  const refreshing = ref(false)
  const loadError = ref(null)
  const actionError = ref(null)
  const busyPodId = ref(null)
  const pending = ref({})   // pod id -> 'stop' | 'resume' | 'delete' | 'recreate' while that action runs: the card shows a bar for it
  const dryRun = ref(false)
  let timer = null

  /** GET /api/dashboard: stats and the list. The first load shows the page spinner; later ones only spin the button. */
  async function load() {
    refreshing.value = true
    try {
      const d = await podsAPI.getDashboard()
      stats.value = d.stats || {}
      pods.value = d.pods || []
      dryRun.value = d.dry_run === true
      loadError.value = null
    } catch (e) {
      loadError.value = errorText(e) || 'Failed to load dashboard'
    } finally {
      refreshing.value = false
      initialLoading.value = false
    }
  }

  async function refreshList() {
    pods.value = await podsAPI.listPods()
  }

  function startAutoRefresh() {
    stopAutoRefresh()
    const tick = async () => {
      await load()
      timer = setTimeout(tick, pods.value.some((p) => p.status === 'starting' || (p.status === 'running' && p.comfy_ready === false)) ? STARTING_REFRESH_MS : REFRESH_MS)
    }
    timer = setTimeout(tick, REFRESH_MS)
  }
  function stopAutoRefresh() {
    if (timer) clearTimeout(timer)
    timer = null
  }

  /** Create a pod from the form's payload; returns the toast outcome plus `text` for the form's
   *  own inline alert (the form shows a create failure, the dashboard alert does not repeat it).
   *  The list refreshes on success. */
  async function create(payload) {
    let text = null
    const r = await toast.run(t('toast.createPod'), () => podsAPI.createPod(payload), { ok: t('toast.podCreated', { name: payload.name }), onError: (msg) => (text = msg) })
    if (r.ok) await load()   // the list and the stats
    return { ...r, text, noCard: !r.ok && (isNoCard(r.error) || NO_CARD.test(text || '')) }
  }

  const LABEL = { Stop: 'toast.stopPod', Resume: 'toast.resumePod', Delete: 'toast.deletePod' }
  const DONE = { Stop: 'toast.podStopped', Resume: 'toast.podResumed', Delete: 'toast.podDeleted' }
  async function act(podId, action, label, o = {}) {
    busyPodId.value = podId
    pending.value = { ...pending.value, [podId]: label.toLowerCase() }
    actionError.value = null
    const r = await toast.run(t(LABEL[label]), () => action(podId), { ok: t(DONE[label]), onError: (msg) => (actionError.value = msg) })
    if (r.ok && !o.noLoad) await load()   // the list and the stats (a batch loads once at the end)
    busyPodId.value = null
    const { [podId]: _done, ...rest } = pending.value; pending.value = rest
    return r
  }
  const stop = (id) => act(id, podsAPI.stopPod, 'Stop')

  /** Stop every running pod at once: the pause button. Nothing bills GPU time afterwards. */
  async function stopAll() {
    const running = pods.value.filter((p) => p.status === 'running' || p.status === 'starting')
    if (!running.length) { toast.info(t('toast.nothingRunning')); return { ok: true, value: 0 } }
    actionError.value = null
    pending.value = { ...pending.value, ...Object.fromEntries(running.map((p) => [p.id, 'stop'])) }
    const r = await toast.run(t('toast.pauseAll'), async () => { for (const p of running) await podsAPI.stopPod(p.id); return running.length }, { ok: t('toast.pausedAll', { n: running.length }), onError: (msg) => (actionError.value = msg) })
    await load()
    pending.value = Object.fromEntries(Object.entries(pending.value).filter(([id]) => !running.some((p) => p.id === id)))
    return r
  }
  const HOST_FULL = /not enough free GPUs on the host/i
  const NO_CARD = /No card available right now/i
  /** The core's own code when it came over IPC (host_full, no_card); the words RunPod uses when it did not (the browser). */
  const isHostFull = (e) => e?.code === 'host_full' || HOST_FULL.test(errorText(e))
  const isNoCard = (e) => e?.code === 'no_card' || NO_CARD.test(errorText(e))
  const resume = async (id) => {
    const r = await act(id, podsAPI.resumePod, 'Resume')
    if (r.ok) startAutoRefresh()
    else if (isHostFull(r.error)) { hostFull.value = id; toast.info(t('toast.hostFull')) }
    return r
  }
  /** A sync running for a pod (started from its card): the bar shows it like the other actions, filled by its progress
   *  (the state and its reading are in src/sync-progress.js). */
  const sync = ref({})   // pod id -> fresh()
  const syncStarted = (id, steps = 0) => { pending.value = { ...pending.value, [id]: 'sync' }; sync.value = { ...sync.value, [id]: fresh(steps) } }
  const syncEnded = (id) => { const { [id]: _done, ...rest } = pending.value; pending.value = rest; if (sync.value[id]) sync.value[id].done = true }
  /** One event from the app's sync job, as the main process pushes them. */
  function syncEvent(ev) {
    const id = ev.id
    if (ev.kind === 'plan' && (!sync.value[id] || sync.value[id].done)) syncStarted(id, ev.steps.length)
    const s = sync.value[id]; if (!s) return
    fold(s, ev)
    if (ev.kind === 'result' || ev.kind === 'error') syncEnded(id)   // error: the run itself died (no transport, nothing to copy); the card's bar goes
  }
  /** After a reload: a job already running for a pod shows as in flight again. */
  async function syncRecover(syncAPI) {
    if (!syncAPI.available) return
    for (const p of pods.value) {
      const st = await syncAPI.state(p.id)
      if (st.running) { syncStarted(p.id); for (const ev of st.events) syncEvent({ id: p.id, ...ev }) }
    }
  }
  const hostFull = ref(null)   // the stopped pod whose host has no free GPU: its card offers Recreate

  /** A fresh pod with the same settings on another host; the old one is terminated. */
  async function recreate(id) {
    busyPodId.value = id
    pending.value = { ...pending.value, [id]: 'recreate' }
    actionError.value = null
    const r = await toast.run(t('toast.recreatePod'), () => podsAPI.recreate(id), { ok: t('toast.podRecreated'), onError: (msg) => (actionError.value = msg) })
    if (r.ok) { hostFull.value = null; await load(); startAutoRefresh() }
    busyPodId.value = null
    const { [id]: _done, ...rest } = pending.value; pending.value = rest
    return r
  }

  /** Change a pod's idle stop after creation; 0 stops watching it. */
  async function setIdle(id, minutes) {
    const r = await toast.run(t('toast.setIdle'), () => podsAPI.setIdle(id, minutes), { ok: minutes > 0 ? t('toast.idleSet', { n: minutes }) : t('toast.idleOff'), onError: (msg) => (actionError.value = msg) })
    if (r.ok) { const p = pods.value.find((x) => x.id === id); if (p) p.idle_stop_minutes = Math.max(minutes, 0) }
    return r
  }

  /** Name a pod in this app (RunPod's own name is untouched); empty goes back to RunPod's. */
  async function rename(id, name) {
    const r = await toast.run(t('toast.rename'), () => podsAPI.rename(id, name), { ok: t('toast.renamed'), onError: (msg) => (actionError.value = msg) })
    if (r.ok) await load()
    return r
  }

  /** Put a pod in a round (ADR-039), or take it out with an empty round. A map on this app's side; the pod is not touched. */
  async function setRound(id, round) {
    const r = await toast.run(t('toast.round'), () => podsAPI.setRound(id, round), { ok: t('toast.rounded'), onError: (msg) => (actionError.value = msg) })
    if (r.ok) await load()
    return r
  }

  /** Say which shot a pod works on (free text or one of its round's shots). */
  async function setShot(podId, shot) {
    const r = await toast.run(t('toast.shot'), () => podsAPI.setShot(podId, shot), { ok: t('toast.shotSet'), onError: (msg) => (actionError.value = msg) })
    if (r.ok) await load()
    return r
  }

  /** Name a round in this app (the delivery round's own name is kept); empty goes back to it. */
  async function renameRound(round, name) {
    const r = await toast.run(t('toast.renameRound'), () => podsAPI.renameRound(round, name), { ok: t('toast.renamed'), onError: (msg) => (actionError.value = msg) })
    if (r.ok) await load()
    return r
  }

  /** Delete a round: its pods leave it, nothing on RunPod is touched. */
  async function deleteRound(round) {
    const r = await toast.run(t('toast.deleteRound'), () => podsAPI.deleteRound(round), { ok: t('toast.roundDeleted'), onError: (msg) => (actionError.value = msg) })
    if (r.ok) await load()
    return r
  }

  /** A pod's own configuration (null = the Default Configuration). */
  const config = (id) => podsAPI.config(id)
  /** Give a pod its own configuration, applied when it is recreated; null puts it back on the default. */
  async function setConfig(id, cfg) {
    const r = await toast.run(t('toast.setPodConfig'), () => podsAPI.setConfig(id, cfg), { ok: cfg ? t('toast.podConfigSet') : t('toast.podConfigDefault'), onError: (msg) => (actionError.value = msg) })
    if (r.ok) { const p = pods.value.find((x) => x.id === id); if (p) p.custom_config = !!cfg }
    return r
  }

  /** The pod as RunPod describes it, for the card's details panel. */
  const details = (id) => podsAPI.details(id)
  const remove = (id, o) => act(id, podsAPI.deletePod, 'Delete', o)

  return { sync, syncStarted, syncEnded, syncEvent, syncRecover, stats, pods, dryRun, initialLoading, refreshing, loadError, actionError, busyPodId, pending, load, rename, setRound, setShot, renameRound, deleteRound, refreshList, startAutoRefresh, stopAutoRefresh, create, stop, stopAll, resume, remove, details, recreate, hostFull, setIdle, config, setConfig }
})
