<script setup lang="ts">
import { computed } from 'vue'
import type { ResourceStatus } from '@shared/types'
import { STATUS_META } from '@/lib/labels'

const props = defineProps<{ status: ResourceStatus; label?: string }>()
const meta = computed(() => STATUS_META[props.status] || STATUS_META.unknown)
</script>

<template>
  <span class="badge" :class="`badge-${meta.tone}`">
    <span class="dot" :class="status === 'online' ? 'pulse-dot' : ''" />
    {{ label || meta.label }}
  </span>
</template>

<style scoped>
.pulse-dot {
  box-shadow: 0 0 0 0 currentColor;
  animation: pulse 2.4s infinite;
}
@keyframes pulse {
  0% {
    box-shadow: 0 0 0 0 color-mix(in srgb, currentColor 55%, transparent);
  }
  70% {
    box-shadow: 0 0 0 5px transparent;
  }
  100% {
    box-shadow: 0 0 0 0 transparent;
  }
}
</style>
