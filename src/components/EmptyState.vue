<script setup lang="ts">
import type { Component } from 'vue'

defineProps<{ icon?: Component; title: string; description?: string; compact?: boolean }>()
</script>

<template>
  <div class="flex flex-col items-center justify-center px-6 text-center" :class="compact ? 'py-8' : 'py-14'">
    <div
      v-if="icon"
      class="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border"
      style="background: var(--surface-2); border-color: var(--border); color: var(--text-3)"
    >
      <component :is="icon" :size="21" :stroke-width="1.7" />
    </div>
    <div class="text-[14px] font-bold tracking-[-0.01em]">{{ title }}</div>
    <p v-if="description" class="mt-1.5 max-w-[360px] text-[12.5px] leading-relaxed text-2">{{ description }}</p>
    <div v-if="$slots.default" class="mt-4"><slot /></div>
  </div>
</template>
