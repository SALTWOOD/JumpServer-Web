<script setup lang="ts">
withDefaults(defineProps<{ size?: number; glow?: boolean }>(), { size: 32, glow: false })
</script>

<template>
  <span class="relative inline-flex shrink-0" :style="{ width: `${size}px`, height: `${size}px` }">
    <span v-if="glow" class="glow-lime pointer-events-none absolute -inset-3 rounded-full opacity-70" />
    <svg :width="size" :height="size" viewBox="0 0 32 32" fill="none" class="relative">
      <rect width="32" height="32" rx="9" fill="#0c1015" />
      <rect x="0.5" y="0.5" width="31" height="31" rx="8.5" stroke="rgba(255,255,255,.14)" />
      <path d="M8.5 7h5.2v12.6c0 2.2-.6 3.8-1.8 4.8-1.1.9-2.7 1.4-4.8 1.4H5.5V21.4h1.2c1.2 0 1.8-.6 1.8-2V7Z" fill="#b8f24a" />
      <path d="M18.3 7h8.2v4.6h-3.2v2.8h2.9v4.5h-2.9v3.2h3.6V26h-8.6V7Z" fill="#f0f3ea" />
    </svg>
  </span>
</template>
