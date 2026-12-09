import { defineStore } from 'pinia'
import { ref } from 'vue'
import { mcpAPI } from '../api/mcp'
import { errorText, useToastStore } from './toast'
import { t } from '../i18n'

/**
 * The Connect › MCP tab: the two endpoints as the core describes them (program path, command, one snippet
 * per client), the bridge's target menu, and Check per endpoint. The target is the bridge's ComfyUI URL:
 * changing it asks the core for the endpoints again, so every snippet carries it; '' means the bridge
 * picks the first running pod itself when a client launches it.
 */
export const useMcpStore = defineStore('mcp', () => {
  const toast = useToastStore()
  const endpoints = ref([])
  const targets = ref([])
  const target = ref('')
  const loading = ref(false)
  const error = ref(null)
  const probing = ref({})   // endpoint id -> true while Check runs
  const serveTicks = ref({})   // endpoint id -> times the switch was applied
  const serving = ref({})   // endpoint id -> true while the switch is being applied
  const results = ref({})   // endpoint id -> { ok, tools, definitions, error, ms }
  const blocks = ref(null)   // { file, damaged, error, endpoints: { id: { tools: [{ name, description, blocked }], error } } } (docs/ADR-096)
  const blocksError = ref(null)
  const blocking = ref(false)   // a block change is being saved: one at a time, so two cannot overwrite each other
  const blockTicks = ref(0)   // re-draws the switches from what is saved

  /** The tools and which are blocked, from the core: tools/list leaves blocked ones out, so the probe cannot say. */
  async function loadBlocks() {
    try { blocks.value = await mcpAPI.blocks(); blocksError.value = null } catch (e) { blocksError.value = errorText(e) }
  }

  /** How many of an endpoint's tools are enabled, for the badge on its MCP Tools button; null until they are listed. */
  function toolSummary(id) {
    const e = blocks.value?.endpoints?.[id]
    if (!e || e.error || !e.tools?.length) return null
    return { enabled: e.tools.filter((x) => !x.blocked).length, total: e.tools.length }
  }

  /** Block or allow these tools of one server in ONE write (the core's `set` takes the whole array); the probe is run again so the tool count follows.
   *  If the write fails, `blocks` stays what it was and blockTicks re-draws every switch from it. */
  async function setBlocked(id, tools, blocked) {
    if (blocking.value || !tools.length) return
    blocking.value = true; blocksError.value = null
    try {
      blocks.value = await mcpAPI.setBlocked(id, tools, blocked)
    } catch (e) {
      blocksError.value = errorText(e)
      toast.error(t('toast.failedWith', { label: t('toast.mcpBlocks'), error: errorText(e) }))
    } finally { blocking.value = false; blockTicks.value++ }
    delete inflight[id]   // a probe started before the change would answer with the old list
    probe(id)
  }

  async function load() {
    loading.value = true; error.value = null
    try {
      targets.value = (await mcpAPI.targets().catch(() => [])) || []
      if (!target.value && targets.value.length) target.value = targets.value[0].url
      endpoints.value = (await mcpAPI.endpoints(target.value)) || []
    } catch (e) { error.value = errorText(e) } finally { loading.value = false }
  }

  /** A new target for the bridge: the snippets change, so the last probe of the bridge is stale; probe it again. */
  async function setTarget(url) {
    target.value = (url || '').trim()
    delete results.value['comfy-bridge']
    delete inflight['comfy-bridge']; probing.value = { ...probing.value, 'comfy-bridge': false }
    error.value = null
    try { endpoints.value = (await mcpAPI.endpoints(target.value)) || [] } catch (e) { error.value = errorText(e) }
    probe('comfy-bridge')
  }

  const inflight = {}   // endpoint id -> the running probe, shared by Check, MCP Tools and the automatic probe

  /** The probe itself, no toast: the core spawns the server and lists its tools. Always resolves to a result. */
  function probe(id) {
    if (inflight[id]) return inflight[id]
    probing.value = { ...probing.value, [id]: true }
    const run = (async () => {
      let r
      try {
        const p = await mcpAPI.probe(id, target.value)
        r = p?.ok ? p : { tools: [], definitions: [], ms: 0, ...p, ok: false, error: p?.error || t('mcp.noAnswer') }
      } catch (e) { r = { ok: false, tools: [], definitions: [], error: errorText(e), ms: 0 } }
      if (inflight[id] === run) {   // a target change in between makes this answer stale
        delete inflight[id]
        probing.value = { ...probing.value, [id]: false }
        results.value = { ...results.value, [id]: r }
      }
      return r
    })()
    inflight[id] = run
    return run
  }

  /** Check: probe, and say how it went in a toast. */
  async function check(id) {
    const name = endpoints.value.find((e) => e.id === id)?.title || id
    const r = await probe(id)
    if (r.ok) toast.success(t('toast.mcpChecked', { name }))
    else toast.error(t('toast.failedWith', { label: t('toast.mcpCheck', { name }), error: r.error }))
    return r
  }

  /** The "Serve from the app" switch and the port: saved in the Default Configuration and applied by the app's host.
   *  Whatever happens, the endpoints are asked again (the snippets and the badge follow), and the card is probed again. */
  async function serve(id, enabled, port) {
    if (serving.value[id]) return   // one switch / port change at a time: a failing one must not stack toasts
    const ep = endpoints.value.find((e) => e.id === id)
    const name = ep?.title || id
    const was = !!ep?.http?.enabled
    serving.value = { ...serving.value, [id]: true }
    try {
      const r = await mcpAPI.serve(id, enabled, port)
      if (enabled) toast.success(t('toast.mcpServing', { name, url: r?.http?.url || ep?.http_url || '' }))
      else if (was) toast.info(t('toast.mcpServingOff', { name }))
    } catch (e) {
      toast.error(t('toast.failedWith', { label: t('toast.mcpServe', { name }), error: errorText(e) }))
    } finally {
      serving.value = { ...serving.value, [id]: false }
      serveTicks.value = { ...serveTicks.value, [id]: (serveTicks.value[id] || 0) + 1 }   // re-renders the switch from the saved state, also when the app refused it
    }
    try { endpoints.value = (await mcpAPI.endpoints(target.value)) || endpoints.value } catch (e) { error.value = errorText(e) }
    delete results.value[id]
    probe(id)
  }

  /** What the MCP Tools modal needs for its status badge: the last result, or a probe of its own. */
  const ensure = (id) => results.value[id] || probe(id)

  /** The automatic probe when the tab is shown: every endpoint with no result yet (the bridge only with a target). */
  function checkAll() {
    for (const ep of endpoints.value) {
      if (results.value[ep.id] || inflight[ep.id]) continue
      probe(ep.id)
    }
  }

  /** Copy a snippet; the toast names what went to the clipboard. */
  async function copy(text, what) {
    try { await navigator.clipboard.writeText(text); toast.info(t('mcp.copied', { what })) } catch (e) { toast.error(t('mcp.copyFailed', { error: errorText(e) })) }
  }

  return { endpoints, targets, target, loading, error, probing, serving, serveTicks, results, blocks, blocksError, blocking, blockTicks, toolSummary, load, loadBlocks, setBlocked, setTarget, serve, check, ensure, checkAll, copy }
})
