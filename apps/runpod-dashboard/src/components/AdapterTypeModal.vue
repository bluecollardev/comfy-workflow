<template>
  <BModal :model-value="!!studio.choosing" :title="$t('adapters.typeTitle')" no-footer data-testid="adapter-type-modal" @update:model-value="(v) => { if (!v) studio.choosing = null }">
    <p class="small text-body-secondary">{{ $t('adapters.typeHint') }}</p>
    <button v-for="k in KINDS" :key="k" type="button" class="btn btn-outline-light d-block w-100 text-start mb-2" :data-testid="`adapter-type-${k}`" @click="pick(k)">
      <span class="fw-semibold d-block">{{ $t(`adapters.type_${k}`) }}</span>
      <small class="d-block text-body-secondary">{{ $t(`adapters.type_${k}Hint`) }}</small>
    </button>
  </BModal>
</template>

<script setup>
import { useStudioStore } from '../stores/studio'
const studio = useStudioStore()
const KINDS = ['shot-pack', 'round', 'output']
const pick = (kind) => studio.openNew({ folder: studio.choosing?.folder || '', kind })
</script>
