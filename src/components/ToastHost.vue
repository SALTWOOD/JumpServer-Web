<script setup lang="ts">
import { CheckCircle2, Info, AlertTriangle, XCircle, X } from 'lucide-vue-next'
import { toasts, dismissToast } from '@/lib/toast'

const icons = { success: CheckCircle2, error: XCircle, info: Info, warning: AlertTriangle }
const colors: Record<string, string> = {
  success: 'var(--accent-text)',
  error: 'var(--red)',
  info: 'var(--blue)',
  warning: 'var(--amber)',
}
</script>

<template>
  <Teleport to="body">
    <div class="pointer-events-none fixed right-4 top-4 z-[200] flex w-[min(360px,calc(100vw-32px))] flex-col gap-2.5">
      <TransitionGroup name="toast">
        <div
          v-for="t in toasts"
          :key="t.id"
          class="pointer-events-auto flex items-start gap-3 rounded-xl border p-3.5 pr-3"
          :style="{ background: 'var(--surface)', borderColor: 'var(--border-strong)', boxShadow: 'var(--shadow-lg)' }"
          role="status"
        >
          <component :is="icons[t.tone]" :size="17" class="mt-0.5 shrink-0" :style="{ color: colors[t.tone] }" />
          <div class="min-w-0 flex-1">
            <div v-if="t.title" class="text-[12.5px] font-bold">{{ t.title }}</div>
            <div class="break-words text-[12.5px] leading-relaxed" :class="t.title ? 'mt-0.5 text-2' : ''">{{ t.message }}</div>
          </div>
          <button class="btn btn-ghost btn-icon btn-sm -mr-1 -mt-1 shrink-0" aria-label="关闭提示" @click="dismissToast(t.id)">
            <X :size="13" />
          </button>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<style scoped>
.toast-enter-active,
.toast-leave-active {
  transition: all 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
}
.toast-enter-from {
  opacity: 0;
  transform: translateX(16px) scale(0.98);
}
.toast-leave-to {
  opacity: 0;
  transform: translateX(8px);
}
.toast-move {
  transition: transform 0.2s ease;
}
</style>
