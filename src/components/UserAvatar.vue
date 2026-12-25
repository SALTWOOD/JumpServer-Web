<script setup lang="ts">
import { computed } from 'vue'
import { initials } from '@/lib/format'

const props = withDefaults(defineProps<{ name?: string; size?: number; square?: boolean }>(), { size: 30, square: false })

const palettes = [
  ['#b8f24a', '#16220a'],
  ['#6fd6e8', '#062129'],
  ['#f3b562', '#2a1b06'],
  ['#b8a4ff', '#1a1236'],
  ['#7faaff', '#0a1a38'],
  ['#5fe0a0', '#06251a'],
  ['#ff9bb0', '#33101a'],
]
const palette = computed(() => {
  const s = props.name || '?'
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return palettes[h % palettes.length]
})
</script>

<template>
  <span
    class="inline-flex shrink-0 select-none items-center justify-center font-bold"
    :class="square ? 'rounded-[9px]' : 'rounded-full'"
    :style="{
      width: `${size}px`,
      height: `${size}px`,
      fontSize: `${Math.max(10, Math.round(size * 0.36))}px`,
      background: palette[0],
      color: palette[1],
      letterSpacing: '-0.02em',
    }"
    :title="name"
  >
    {{ initials(name) }}
  </span>
</template>
