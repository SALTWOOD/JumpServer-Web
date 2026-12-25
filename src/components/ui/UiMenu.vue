<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'

const props = withDefaults(defineProps<{ align?: 'left' | 'right'; width?: number; offset?: number }>(), {
  align: 'right',
  width: 210,
  offset: 6,
})
const open = ref(false)
const triggerEl = ref<HTMLElement | null>(null)
const menuEl = ref<HTMLElement | null>(null)
const style = ref<Record<string, string>>({})

function position() {
  const el = triggerEl.value
  if (!el) return
  const r = el.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const menuH = menuEl.value?.offsetHeight || 200
  let top = r.bottom + props.offset
  if (top + menuH > vh - 8) top = Math.max(8, r.top - props.offset - menuH)
  let left = props.align === 'left' ? r.left : r.right - props.width
  left = Math.max(8, Math.min(left, vw - props.width - 8))
  style.value = { top: `${top}px`, left: `${left}px`, width: `${props.width}px` }
}

async function show() {
  open.value = true
  await nextTick()
  position()
  document.addEventListener('mousedown', onDocClick, true)
  window.addEventListener('resize', close)
  window.addEventListener('scroll', close, true)
}
function close() {
  open.value = false
  document.removeEventListener('mousedown', onDocClick, true)
  window.removeEventListener('resize', close)
  window.removeEventListener('scroll', close, true)
}
function toggle() {
  open.value ? close() : show()
}
function onDocClick(e: MouseEvent) {
  const target = e.target as Node
  if (triggerEl.value?.contains(target) || menuEl.value?.contains(target)) return
  close()
}
function onMenuClick(e: MouseEvent) {
  const target = e.target as HTMLElement
  if (target.closest('[data-keep-open]')) return
  close()
}
watch(
  () => props.width,
  () => open.value && nextTick(position),
)
onBeforeUnmount(close)
defineExpose({ close })
</script>

<template>
  <div ref="triggerEl" class="inline-flex" @click.stop="toggle">
    <slot name="trigger" :open="open" />
  </div>
  <Teleport to="body">
    <Transition name="fade">
      <div
        v-if="open"
        ref="menuEl"
        class="fixed z-[100] rounded-xl border p-1.5"
        :style="{ ...style, background: 'var(--surface)', borderColor: 'var(--border-strong)', boxShadow: 'var(--shadow-lg)' }"
        @click="onMenuClick"
      >
        <slot :close="close" />
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
:deep(.menu-item) {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 9px;
  border-radius: 8px;
  font-size: 12.5px;
  font-weight: 560;
  color: var(--text);
  text-align: left;
  background: transparent;
  border: 0;
  transition: background 0.12s ease;
  white-space: nowrap;
}
:deep(.menu-item:hover) {
  background: var(--surface-2);
}
:deep(.menu-item.danger) {
  color: var(--red);
}
:deep(.menu-item.danger:hover) {
  background: var(--red-soft);
}
:deep(.menu-item:disabled) {
  opacity: 0.45;
  pointer-events: none;
}
:deep(.menu-sep) {
  height: 1px;
  margin: 5px 4px;
  background: var(--border);
}
:deep(.menu-label) {
  padding: 6px 9px 4px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-3);
}
</style>
