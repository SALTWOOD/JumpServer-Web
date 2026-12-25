<script setup lang="ts">
import { computed } from 'vue'
import { Server, HardDrive, Database, Globe2 } from 'lucide-vue-next'
import type { ResourceType } from '@shared/types'
import { TYPE_META } from '@/lib/labels'

const props = withDefaults(defineProps<{ type: ResourceType; size?: number; iconSize?: number }>(), { size: 38 })
const icons: Record<ResourceType, any> = { server: Server, storage: HardDrive, database: Database, website: Globe2 }
const meta = computed(() => TYPE_META[props.type])
const icon = computed(() => icons[props.type] || Server)
</script>

<template>
  <span
    class="inline-flex shrink-0 items-center justify-center rounded-[11px] border"
    :style="{
      width: `${size}px`,
      height: `${size}px`,
      color: meta.color,
      background: `color-mix(in srgb, ${meta.color} 12%, transparent)`,
      borderColor: `color-mix(in srgb, ${meta.color} 20%, transparent)`,
    }"
  >
    <component :is="icon" :size="iconSize || Math.round(size * 0.46)" :stroke-width="1.9" />
  </span>
</template>
