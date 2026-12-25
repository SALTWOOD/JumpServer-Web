<script setup lang="ts">
const props = withDefaults(defineProps<{ modelValue: boolean; disabled?: boolean; label?: string }>(), { disabled: false })
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>()
function toggle() {
  if (props.disabled) return
  emit('update:modelValue', !props.modelValue)
}
</script>

<template>
  <button
    type="button"
    role="switch"
    :aria-checked="modelValue"
    :aria-label="label"
    :disabled="disabled"
    class="relative inline-flex h-[20px] w-[36px] shrink-0 items-center rounded-full border transition-colors disabled:opacity-45"
    :style="{
      background: modelValue ? 'var(--accent)' : 'var(--surface-3)',
      borderColor: modelValue ? 'transparent' : 'var(--border-strong)',
    }"
    @click="toggle"
  >
    <span
      class="inline-block h-[14px] w-[14px] rounded-full bg-white shadow-sm transition-transform"
      :style="{ transform: modelValue ? 'translateX(18px)' : 'translateX(2px)', background: modelValue ? 'var(--accent-ink)' : 'var(--text-3)' }"
    />
  </button>
</template>
