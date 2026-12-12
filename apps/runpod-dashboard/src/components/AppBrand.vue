<template>
  <span class="app-brand d-inline-flex align-items-center fw-semibold" data-testid="app-brand">
    <i class="fa-solid fa-microchip text-primary me-2"></i><span class="app-brand-name">{{ $t('app.title') }}</span>
    <small v-if="showVersion && version" class="app-brand-version ms-2 fw-normal text-body-secondary" data-testid="app-version" :title="$t('app.versionTitle', { v: version })">{{ $t('app.version', { v: version }) }}</small>
    <BBadge v-if="pods.dryRun" variant="warning" text-indicator class="ms-2 fw-normal" data-testid="no-spend-badge" :title="$t('app.noSpendTitle')">{{ $t('app.noSpend') }}</BBadge>
  </span>
</template>

<script setup>
/** AppBrand — the app's mark and name, and the no-spend badge: in the navbar, and first in the header of every full-screen modal (docs/ADR-010). The navbar passes show-version: the app's version (package.json, set by vite.config.js) sits to the right of the name. */
import { usePodsStore } from '../stores/pods'
defineProps({ showVersion: { type: Boolean, default: false } })
const pods = usePodsStore()
const version = typeof __APP_VERSION__ === 'undefined' ? '' : __APP_VERSION__
</script>

<style scoped>
@media (max-width: 575px) { .app-brand-name, .app-brand-version { display: none; } }
</style>
