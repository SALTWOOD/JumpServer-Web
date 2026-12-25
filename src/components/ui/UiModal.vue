<script setup lang="ts">
import { onBeforeUnmount, watch } from 'vue'
import { X } from 'lucide-vue-next'

const props = withDefaults(
  defineProps<{
    open: boolean
    title?: string
    description?: string
    size?: 'sm' | 'md' | 'lg' | 'xl'
    closeOnBackdrop?: boolean
  }>(),
  { size: 'md', closeOnBackdrop: true },
)
const emit = defineEmits<{ (e: 'update:open', value: boolean): void; (e: 'close'): void }>()

const widths: Record<string, string> = { sm: '430px', md: '540px', lg: '700px', xl: '900px' }

function close() {
  emit('update:open', false)
  emit('close')
}
function onBackdrop() {
  if (props.closeOnBackdrop) close()
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') close()
}

watch(
  () => props.open,
  (open) => {
    if (typeof document === 'undefined') return
    if (open) {
      document.addEventListener('keydown', onKey)
      document.body.style.overflow = 'hidden'
    } else {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
    }
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey)
  document.body.style.overflow = ''
})
</script>

<template>
  <Teleport to="body">
    <Transition name="modal">
      <div
        v-if="open"
        class="fixed inset-0 z-[90] flex items-start justify-center overflow-y-auto p-4 sm:p-6"
        style="background: var(--overlay); backdrop-filter: blur(6px)"
        @mousedown.self="onBackdrop"
      >
        <div
          class="modal-card my-auto w-full rounded-2xl border shadow-2xl"
          :style="{ maxWidth: widths[size], background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-lg)' }"
          role="dialog"
          aria-modal="true"
        >
          <div v-if="title || $slots.header" class="flex items-start gap-4 px-5 pb-3 pt-5 sm:px-6 sm:pt-5">
            <slot name="header">
              <div class="min-w-0 flex-1">
                <h3 class="text-[16px] font-bold tracking-[-0.015em]">{{ title }}</h3>
                <p v-if="description" class="mt-1 text-[12.5px] leading-relaxed text-2">{{ description }}</p>
              </div>
            </slot>
            <button class="btn btn-ghost btn-icon btn-sm -mr-1 -mt-1 shrink-0" aria-label="关闭" @click="close">
              <X :size="15" />
            </button>
          </div>
          <div class="px-5 pb-5 sm:px-6" :class="title || $slots.header ? 'pt-1' : 'pt-5'">
            <slot />
          </div>
          <div
            v-if="$slots.footer"
            class="flex flex-wrap items-center justify-end gap-2 rounded-b-2xl border-t px-5 py-3.5 sm:px-6"
            style="border-color: var(--border); background: var(--surface-2)"
          >
            <slot name="footer" />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
