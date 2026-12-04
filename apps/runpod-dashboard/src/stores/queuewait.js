import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { queueAPI } from '../api/queue'
import { errorText, useToastStore } from './toast'

const POLL_MS = 6000

/** The shots of an import that wait for a free card (docs/ADR-079): the queue asks RunPod for the card every minute (up to 12 hours), and each one shows as a placeholder pod
 *  card, like a Recreate that is waiting, until the pod exists. Read from the core's own queue file every 6 s: no request to RunPod is made for it. */
export const useQueueWaitStore = defineStore('queuewait', () => {
  const toast = useToastStore()
  const tasks = ref([])
  let timer = null

  /** A run that has no pod yet and is trying for a card (retry_at is set after the first "no card free"). */
  const cards = computed(() => tasks.value.filter((t) => t.kind === 'run' && t.state === 'waiting' && !t.pod_id && t.retry_at))
  const forRound = (round) => cards.value.filter((t) => t.round === round)

  async function refresh() {
    try { tasks.value = ((await queueAPI.list()) || {}).tasks || [] } catch { /* the cards stay as they were */ }
  }
  function watch() { if (!timer) { refresh(); timer = setInterval(refresh, POLL_MS) } }
  function stop() { if (timer) { clearInterval(timer); timer = null } }
  /** Stop waiting for this shot's card: the task is cancelled, nothing is made. */
  async function cancel(id) {
    try { await queueAPI.cancelTask(id) } catch (e) { toast.error(errorText(e)) }
    await refresh()
  }
  return { tasks, cards, forRound, refresh, watch, stop, cancel }
})
