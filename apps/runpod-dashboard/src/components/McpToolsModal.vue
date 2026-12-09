<template>
  <BModal :model-value="modelValue" size="xl" lazy scrollable ok-only :ok-title="$t('mcp.toolsClose')" ok-variant="outline-light" data-testid="mcp-tools-modal" @update:model-value="emit('update:modelValue', $event)" @show="onShow">
    <template #title>
      <span data-testid="mcp-tools-title">{{ $t('mcp.toolsModalTitle', { name: ep.title }) }}</span>
      <McpStatus :ep="ep" class="ms-2 fs-6 align-middle" /> <McpTarget :ep="ep" class="ms-1 fs-6 align-middle" />
    </template>

    <BAlert v-if="damaged" :model-value="true" variant="danger" class="mb-3" data-testid="mcp-tools-damaged"><i class="fa-solid fa-triangle-exclamation me-2"></i>{{ $t('mcp.blocksDamaged', { file: store.blocks.file, error: store.blocks.error }) }}</BAlert>
    <BAlert v-if="store.blocksError" :model-value="true" variant="danger" class="mb-3" data-testid="mcp-tools-write-error">{{ $t('mcp.blocksFailed', { error: store.blocksError }) }}</BAlert>

    <div v-if="!store.blocks" class="text-body-secondary py-3" data-testid="mcp-tools-loading"><template v-if="!store.blocksError"><BSpinner small class="me-2" />{{ $t('mcp.toolsLoading') }}</template></div>
    <BAlert v-else-if="entry.error" :model-value="true" variant="danger" class="mb-0" data-testid="mcp-tools-list-error"><i class="fa-solid fa-triangle-exclamation me-2"></i><span class="text-break" style="white-space: pre-wrap">{{ $t('mcp.toolsFailed', { error: entry.error }) }}</span></BAlert>
    <template v-else>
      <!-- Stays in view while the list scrolls: what disabled means, the endpoint-level switches, the search. -->
      <div class="position-sticky top-0 bg-body pb-2 mb-2 border-bottom" style="z-index: 2" data-testid="mcp-tools-toolbar">
        <p class="small text-body-secondary mb-2" data-testid="mcp-tools-help">{{ $t('mcp.toolsHelp') }}</p>
        <div class="d-flex align-items-center flex-wrap gap-2">
          <BBadge :variant="enabledCount === total ? 'secondary' : 'warning'" class="fw-normal" data-testid="mcp-tools-summary">{{ $t('mcp.toolsCount', { enabled: enabledCount, n: total }) }}</BBadge>
          <BSpinner v-if="store.blocking" small data-testid="mcp-tools-saving" />
          <div class="ms-auto d-flex gap-1">
            <BButton size="sm" variant="outline-light" class="text-nowrap" :disabled="store.blocking || !total || enabledCount === total" data-testid="mcp-tools-enable-all" @click="setMany(all, true)"><i class="fa-solid fa-check me-1"></i>{{ $t('mcp.enableAll') }}</BButton>
            <BButton size="sm" variant="outline-danger" class="text-nowrap" :disabled="store.blocking || !total || (!enabledCount && !damaged)" data-testid="mcp-tools-disable-all" @click="setMany(all, false)"><i class="fa-solid fa-ban me-1"></i>{{ $t('mcp.disableAll') }}</BButton>
          </div>
        </div>
        <BFormInput v-model="query" type="search" size="sm" :placeholder="$t('mcp.toolsSearch')" class="mt-2" data-testid="mcp-tools-search" />
      </div>
      <BAlert v-if="result && !result.ok" :model-value="true" variant="danger" class="mb-3" data-testid="mcp-tools-error"><i class="fa-solid fa-triangle-exclamation me-2"></i><span class="text-break" style="white-space: pre-wrap">{{ $t('mcp.toolsProbeFailed', { error: result.error || $t('mcp.noAnswer') }) }}</span></BAlert>

      <div v-if="!groups.length" class="text-body-secondary py-3" data-testid="mcp-tools-empty">{{ query ? $t('mcp.toolsNoMatch') : $t('mcp.noTools') }}</div>
      <section v-for="g in groups" :key="g.group" class="mb-3" data-testid="mcp-tools-group" :data-group="g.group" :data-state="groupState(g.group)">
        <div class="d-flex align-items-center gap-2">
          <input :key="`${g.group}-${store.blockTicks}`" type="checkbox" class="form-check-input form-switch-mixed flex-shrink-0 m-0" role="switch" :class="{ mixed: groupState(g.group) === 'mixed' }" :checked="groupState(g.group) === 'on'" :indeterminate="groupState(g.group) === 'mixed'" :disabled="store.blocking" :aria-label="$t('mcp.groupSwitch', { group: groupLabel(g.group) })" :title="$t('mcp.groupSwitch', { group: groupLabel(g.group) })" data-testid="mcp-tools-group-switch" @change="onGroup(g.group)" />
          <button type="button" class="btn btn-outline-light flex-grow-1 text-start d-flex align-items-center" :aria-expanded="isOpen(g.group)" data-testid="mcp-tools-group-toggle" @click="toggle(g.group)">
            <i class="fa-solid me-2" :class="isOpen(g.group) ? 'fa-chevron-down' : 'fa-chevron-right'"></i>
            <span class="fw-semibold">{{ groupLabel(g.group) }}</span>
            <BBadge :variant="groupState(g.group) === 'on' ? 'secondary' : 'warning'" class="ms-2 fw-normal" data-testid="mcp-tools-group-count">{{ groupEnabled(g.group) }}/{{ groupTotal(g.group) }}</BBadge>
          </button>
        </div>
        <div v-if="isOpen(g.group)" class="pt-2">
          <div v-for="tool in g.tools" :key="tool.name" class="card mb-2" :class="{ 'opacity-50': !enabled(tool.name) }" data-testid="mcp-tools-tool" :data-name="tool.name" :data-enabled="enabled(tool.name) ? 'true' : 'false'">
            <div class="card-body py-2">
              <div class="d-flex align-items-center gap-2 mb-1">
                <BFormCheckbox :key="`${tool.name}-${store.blockTicks}`" :model-value="enabled(tool.name)" switch :disabled="store.blocking" :aria-label="$t('mcp.toolSwitch', { name: tool.name })" :title="$t('mcp.toolSwitch', { name: tool.name })" class="flex-shrink-0" data-testid="mcp-tools-switch" @update:model-value="(v) => setMany([tool.name], !!v)">{{ $t('mcp.toolEnabled') }}</BFormCheckbox>
                <h6 class="mb-0"><code :class="{ 'text-decoration-line-through': !enabled(tool.name) }">{{ tool.name }}</code></h6>
                <BBadge v-if="!enabled(tool.name)" variant="warning" class="fw-normal" :title="$t('mcp.toolBlockedHint')" data-testid="mcp-tools-blocked">{{ $t('mcp.toolBlocked') }}</BBadge>
                <BBadge v-if="tool.needsConfirm" variant="warning" class="fw-normal" :title="$t('mcp.needsConfirmHint')" data-testid="mcp-tools-confirm"><i class="fa-solid fa-triangle-exclamation me-1"></i>{{ $t('mcp.needsConfirm') }}</BBadge>
              </div>
              <p v-if="tool.text" class="small mb-2" style="white-space: pre-wrap" data-testid="mcp-tools-text">{{ tool.text }}</p>
              <div v-for="(c, i) in tool.calls" :key="i" class="small mb-1" data-testid="mcp-tools-call">
                <span class="text-body-secondary me-2">{{ $t('mcp.comfyCall') }}</span>
                <BBadge v-if="c.method" :variant="METHOD_VARIANT[c.method] || 'secondary'" class="me-1" data-testid="mcp-tools-method">{{ c.method }}</BBadge>
                <code data-testid="mcp-tools-path">{{ c.path }}</code>
              </div>
              <div v-if="tool.params.length" class="mt-2"><McpParams :params="tool.params" /></div>
              <small v-else class="text-body-secondary" data-testid="mcp-tools-no-params">{{ $t('mcp.toolsNoParams') }}</small>
            </div>
          </div>
        </div>
      </section>
    </template>
  </BModal>
</template>

<script setup>
/**
 * McpToolsModal: the MCP Tools of one endpoint (docs/ADR-096): every tool with an Enabled switch (on = allowed; the file keeps the
 * blocked list), a switch per group with a mixed state, Enable All and Disable All for the endpoint, a search, and each tool's docs
 * (parameters, ComfyUI calls). The list is the core's full catalog, not the probe's tools/list, because tools/list leaves disabled
 * tools out. The probe only says whether the server starts. Tools are grouped by the `[group]` tag of their description (untagged pod
 * manager tools by name, see mcpDocs.js) and searched by name and description. Group switches and Enable/Disable All change every tool
 * of the group or endpoint, whatever the search shows. Every change is one store.setBlocked call, so one write.
 */
import { computed, ref } from 'vue'
import { useMcpStore } from '../stores/mcp'
import { groupTools } from '../mcpDocs'
import { t, te } from '../i18n'
import McpParams from './McpParams.vue'
import McpStatus from './McpStatus.vue'
import McpTarget from './McpTarget.vue'

const props = defineProps({ modelValue: { type: Boolean, default: false }, ep: { type: Object, required: true } })
const emit = defineEmits(['update:modelValue'])
const store = useMcpStore()

const METHOD_VARIANT = { GET: 'success', POST: 'primary', PUT: 'warning', PATCH: 'warning', DELETE: 'danger' }
const query = ref('')
const opened = ref({})   // group -> true/false once the user toggled it

const result = computed(() => store.results[props.ep.id])
const entry = computed(() => store.blocks?.endpoints?.[props.ep.id] || { tools: [], error: null })
const defs = computed(() => entry.value.tools || [])
const damaged = computed(() => !!store.blocks?.damaged)
const off = computed(() => new Set(defs.value.filter((x) => x.blocked).map((x) => x.name)))
const enabled = (name) => !off.value.has(name)
const all = computed(() => defs.value.map((x) => x.name))
const total = computed(() => defs.value.length)
const enabledCount = computed(() => total.value - off.value.size)

const everyGroup = computed(() => groupTools(defs.value, ''))   // unfiltered: the counts and the switches cover the whole group
const groupNames = computed(() => new Map(everyGroup.value.map((g) => [g.group, g.tools.map((x) => x.name)])))
const groupTotal = (g) => groupNames.value.get(g)?.length || 0
const groupEnabled = (g) => (groupNames.value.get(g) || []).filter(enabled).length
const groupState = (g) => { const n = groupEnabled(g); return n === groupTotal(g) ? 'on' : n === 0 ? 'off' : 'mixed' }
const groups = computed(() => groupTools(defs.value, query.value))

// Many groups start collapsed; a search, or a single group, shows the tools right away.
const isOpen = (g) => (g in opened.value ? opened.value[g] : !!query.value.trim() || groups.value.length === 1)
const toggle = (g) => { opened.value = { ...opened.value, [g]: !isOpen(g) } }
const groupLabel = (g) => (te(`mcp.group.${g}`) ? t(`mcp.group.${g}`) : g)

const setMany = (names, on) => store.setBlocked(props.ep.id, names, !on)
/** A click on a group switch: all on turns the group off; off or mixed turns it all on. */
const onGroup = (g) => setMany(groupNames.value.get(g) || [], groupState(g) !== 'on')

function onShow() { query.value = ''; opened.value = {}; store.loadBlocks(); store.ensure(props.ep.id) }
</script>

<style scoped>
/* A switch that is neither on nor off: the knob in the middle. */
.form-switch-mixed { width: 2em; height: 1em; border-radius: 2em; appearance: none; -webkit-appearance: none; cursor: pointer; background-color: var(--bs-secondary-bg); border: var(--bs-border-width) solid var(--bs-border-color); background-repeat: no-repeat; background-position: left center; background-size: contain; background-image: url("data:image/svg+xml,%3csvg xmlns='http://www.w3.org/2000/svg' viewBox='-4 -4 8 8'%3e%3ccircle r='3' fill='%23adb5bd'/%3e%3c/svg%3e"); transition: background-position 0.15s ease-in-out; }
.form-switch-mixed:checked { background-color: var(--bs-primary); border-color: var(--bs-primary); background-position: right center; background-image: url("data:image/svg+xml,%3csvg xmlns='http://www.w3.org/2000/svg' viewBox='-4 -4 8 8'%3e%3ccircle r='3' fill='%23fff'/%3e%3c/svg%3e"); }
.form-switch-mixed.mixed { background-color: var(--bs-warning); border-color: var(--bs-warning); background-position: center center; background-image: url("data:image/svg+xml,%3csvg xmlns='http://www.w3.org/2000/svg' viewBox='-4 -4 8 8'%3e%3ccircle r='3' fill='%23fff'/%3e%3c/svg%3e"); }
.form-switch-mixed:disabled { opacity: 0.5; cursor: default; }
</style>
