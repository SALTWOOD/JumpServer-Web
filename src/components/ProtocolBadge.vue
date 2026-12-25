<script setup lang="ts">
import { computed } from 'vue'
import { Monitor, Terminal, FolderOpen, Database, Globe2 } from 'lucide-vue-next'
import type { Channel } from '@shared/types'
import { protocolTone } from '@/lib/labels'

const props = withDefaults(
  defineProps<{ protocol: string; protocolLabel: string; channel?: Channel; size?: 'sm' | 'md'; subtle?: boolean }>(),
  { size: 'sm', subtle: false },
)
const icons: Record<string, any> = { desktop: Monitor, shell: Terminal, files: FolderOpen, sql: Database, web: Globe2 }
const icon = computed(() => {
  if (props.channel) return icons[props.channel]
  if (props.protocol === 'sftp') return FolderOpen
  if (props.protocol === 'ssh') return Terminal
  return Monitor
})
const tone = computed(() => protocolTone(props.protocol))
</script>

<template>
  <span
    class="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md font-semibold"
    :class="size === 'sm' ? 'h-[22px] px-2 text-[11px]' : 'h-[26px] px-2.5 text-[12px]'"
    :style="{
      color: subtle ? 'var(--text-2)' : `var(--${tone === 'neutral' ? 'text-2' : tone})`,
      background: subtle ? 'var(--surface-2)' : `var(--${tone === 'neutral' ? 'surface-3' : tone + '-soft'})`,
      border: `1px solid ${subtle ? 'var(--border)' : `color-mix(in srgb, var(--${tone === 'neutral' ? 'text-3' : tone}) 20%, transparent)`}`,
    }"
  >
    <component :is="icon" :size="size === 'sm' ? 12 : 13" :stroke-width="2.1" />
    {{ protocolLabel }}
  </span>
</template>
