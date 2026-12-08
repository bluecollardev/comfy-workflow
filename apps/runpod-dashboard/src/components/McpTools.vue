<template>
  <div class="mt-3" data-testid="mcp-block" :data-id="id">
    <div class="d-flex align-items-center flex-wrap gap-2 mb-1">
      <h6 class="mb-0 small text-uppercase text-body-secondary">{{ $t('mcp.toolsTitle') }}</h6>
      <BBadge v-if="tools.length" :variant="blockedCount ? 'warning' : 'secondary'" class="fw-normal" data-testid="mcp-block-count">{{ $t('mcp.toolsCount', { blocked: blockedCount, n: tools.length }) }}</BBadge>
      <BSpinner v-if="store.blocking || (!store.blocks && !store.blocksError)" small />
      <div class="ms-auto d-flex gap-1">
        <BButton size="sm" variant="outline-danger" class="text-nowrap" :disabled="store.blocking || !tools.length || (blockedCount === tools.length && !damaged)" data-testid="mcp-block-all" @click="setAll(true)"><i class="fa-solid fa-ban me-1"></i>{{ $t('mcp.blockAll') }}</BButton>
        <BButton size="sm" variant="outline-light" class="text-nowrap" :disabled="store.blocking || !blockedCount" data-testid="mcp-allow-all" @click="setAll(false)"><i class="fa-solid fa-check me-1"></i>{{ $t('mcp.allowAll') }}</BButton>
      </div>
    </div>
    <div class="form-text mt-0 mb-1">{{ $t('mcp.toolsHelp') }}</div>
    <div v-if="!store.blocks" class="small text-body-secondary">{{ store.blocksError ? '' : $t('mcp.toolsLoading') }}</div>
    <div v-else-if="entry.error" class="small text-danger" data-testid="mcp-block-list-error">{{ $t('mcp.toolsFailed', { error: entry.error }) }}</div>
    <template v-else>
      <BFormInput v-model="query" type="search" size="sm" class="mb-1" :placeholder="$t('mcp.toolsFilter')" data-testid="mcp-block-filter" />
      <div class="border rounded px-2 py-1 overflow-auto" style="max-height: 14rem" data-testid="mcp-block-list">
        <div v-if="!shown.length" class="small text-body-secondary" data-testid="mcp-block-none">{{ $t('mcp.toolsNoMatch') }}</div>
        <div v-for="tool in shown" :key="tool.name" class="d-flex align-items-center gap-2" data-testid="mcp-block-row" :data-name="tool.name" :data-blocked="tool.blocked ? 'true' : 'false'">
          <BFormCheckbox :key="`${tool.name}-${store.blockTicks}`" :model-value="tool.blocked" switch :disabled="store.blocking" :aria-label="$t('mcp.toolSwitch', { name: tool.name })" :title="$t('mcp.toolSwitch', { name: tool.name })" data-testid="mcp-block-switch" @update:model-value="(v) => store.setBlocked(id, [tool.name], !!v)" />
          <code class="small flex-shrink-0" :class="{ 'text-decoration-line-through': tool.blocked }">{{ tool.name }}</code>
          <small class="text-body-secondary text-truncate min-w-0 flex-grow-1" :title="tool.description">{{ tool.description }}</small>
          <BBadge v-if="tool.blocked" variant="warning" class="fw-normal flex-shrink-0">{{ $t('mcp.toolBlocked') }}</BBadge>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup>
/**
 * McpTools: one endpoint's tools with a block switch each, a filter box, Block All and Allow All (docs/ADR-096). The list is the core's
 * full one (blocked tools too); only this window changes it. The switch is on when the tool is blocked.
 */
import { computed, ref } from 'vue'
import { useMcpStore } from '../stores/mcp'

const props = defineProps({ id: { type: String, required: true } })
const store = useMcpStore()
const query = ref('')

const entry = computed(() => store.blocks?.endpoints?.[props.id] || { tools: [], error: null })
const tools = computed(() => entry.value.tools || [])
const damaged = computed(() => !!store.blocks?.damaged)
const blockedCount = computed(() => tools.value.filter((x) => x.blocked).length)
const shown = computed(() => {
  const q = query.value.trim().toLowerCase()
  return q ? tools.value.filter((x) => x.name.toLowerCase().includes(q) || (x.description || '').toLowerCase().includes(q)) : tools.value
})
const setAll = (blocked) => store.setBlocked(props.id, tools.value.map((x) => x.name), blocked)
</script>
