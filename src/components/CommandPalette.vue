<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  Search, LayoutDashboard, Boxes, Radio, ShieldCheck, Users, UsersRound, ScrollText, Settings, Plus, SunMoon, KeyRound, CornerDownLeft, ArrowUp, ArrowDown, Server,
} from 'lucide-vue-next'
import ResourceGlyph from './ResourceGlyph.vue'
import type { ResourceDTO, ResourceType } from '@shared/types'
import { TYPE_META } from '@/lib/labels'
import { toggleTheme } from '@/lib/theme'
import { authState } from '@/lib/auth'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ (e: 'update:open', value: boolean): void; (e: 'security'): void }>()
const router = useRouter()

const query = ref('')
const activeIndex = ref(0)
const inputEl = ref<HTMLInputElement | null>(null)
const resources = ref<ResourceDTO[]>([])

interface Item {
  id: string
  group: string
  title: string
  subtitle?: string
  icon?: any
  resourceType?: ResourceType
  hint?: string
  run: () => void
}

function close() {
  emit('update:open', false)
}

const pages = computed(() => {
  const list = [
    { title: '工作台', subtitle: '概览、趋势与最近活动', path: '/app', icon: LayoutDashboard, kw: 'dashboard home 首页 概览' },
    { title: '资源', subtitle: '服务器与 RustDesk / SSH / SFTP 会话', path: '/app/resources', icon: Boxes, kw: 'resources 服务器 rustdesk ssh sftp' },
    { title: '会话', subtitle: '活跃会话与会话历史', path: '/app/sessions', icon: Radio, kw: 'sessions 活跃 历史' },
  ]
  if (authState.user?.role === 'admin') {
    list.push(
      { title: '访问控制', subtitle: '按资源为成员与分组开放会话权限', path: '/app/access', icon: ShieldCheck, kw: 'access 权限 授权 分组' },
      { title: '成员', subtitle: '成员、角色、邀请与 Passkey', path: '/app/members', icon: Users, kw: 'members users 用户 邀请' },
      { title: '分组', subtitle: '成员分组与资源授权范围', path: '/app/groups', icon: UsersRound, kw: 'groups 团队' },
      { title: '审计日志', subtitle: '登录、授权、会话与保险库操作记录', path: '/app/audit', icon: ScrollText, kw: 'audit logs 日志 审计' },
      { title: '系统设置', subtitle: '工作空间与桌面会话网关', path: '/app/settings', icon: Settings, kw: 'settings 设置 网关' },
    )
  }
  return list
})

const actions = computed<Item[]>(() => {
  const list: Item[] = []
  if (authState.user?.role === 'admin') {
    list.push({
      id: 'act-new',
      group: '快捷操作',
      title: '新建资源',
      subtitle: '添加一台服务器，按需启用 RustDesk / SSH / SFTP 通道',
      icon: Plus,
      run: () => router.push({ path: '/app/resources', query: { new: '1' } }),
    })
  }
  list.push({
    id: 'act-theme',
    group: '快捷操作',
    title: '切换浅色 / 深色主题',
    subtitle: '立即切换控制台外观',
    icon: SunMoon,
    run: () => toggleTheme(),
  })
  list.push({
    id: 'act-security',
    group: '快捷操作',
    title: '安全设置 · Passkey',
    subtitle: '查看、添加或移除你的 Passkey',
    icon: KeyRound,
    run: () => emit('security'),
  })
  return list
})

const groups = computed(() => {
  const q = query.value.trim().toLowerCase()
  const match = (...parts: (string | undefined)[]) => !q || parts.join(' ').toLowerCase().includes(q)
  const out: { label: string; items: Item[] }[] = []
  const pageItems = pages.value
    .filter((p) => match(p.title, p.subtitle, p.kw))
    .map((p) => ({ id: p.path, group: '页面', title: p.title, subtitle: p.subtitle, icon: p.icon, run: () => router.push(p.path) }))
  const actionItems = actions.value.filter((a) => match(a.title, a.subtitle))
  if (actionItems.length) out.push({ label: query.value.trim() ? '快捷操作' : '快捷操作', items: actionItems })
  if (pageItems.length) out.push({ label: '页面', items: pageItems })
  const resItems: Item[] = resources.value
    .filter((r) => r.access.channels.length > 0)
    .filter((r) => match(r.name, r.description, TYPE_META[r.type].label, r.tags.join(' '), r.sessions.map((s) => s.protocolLabel).join(' ')))
    .slice(0, q ? 8 : 4)
    .map((r) => ({
      id: r.id,
      group: '资源',
      title: r.name,
      subtitle: `${TYPE_META[r.type].label} · ${r.sessions.map((s) => s.protocolLabel).join(' / ')}`,
      resourceType: r.type,
      hint: r.tags.slice(0, 2).join(' · '),
      run: () => router.push(`/app/resources/${r.id}`),
    }))
  if (resItems.length) out.push({ label: '资源', items: resItems })
  return out
})

const flat = computed<Item[]>(() => groups.value.flatMap((g) => g.items))

watch(
  () => props.open,
  async (open) => {
    if (!open) return
    query.value = ''
    activeIndex.value = 0
    nextTick(() => inputEl.value?.focus())
    try {
      const data = await api.getResources()
      resources.value = data
    } catch {
      /* palette still works with pages */
    }
  },
)
watch(query, () => {
  activeIndex.value = 0
})

const api = {
  async getResources(): Promise<ResourceDTO[]> {
    const res = await fetch('/api/resources', { credentials: 'same-origin' })
    if (!res.ok) return resources.value
    const data = await res.json()
    return data.resources || []
  },
}

function move(delta: number) {
  const len = flat.value.length
  if (!len) return
  activeIndex.value = (activeIndex.value + delta + len) % len
  nextTick(() => document.getElementById('cmd-active')?.scrollIntoView({ block: 'nearest' }))
}
function choose(item?: Item) {
  const target = item || flat.value[activeIndex.value]
  if (!target) return
  close()
  target.run()
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    move(1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    move(-1)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    choose()
  } else if (e.key === 'Escape') {
    close()
  }
}
function indexOf(item: Item): number {
  return flat.value.findIndex((i) => i.id === item.id)
}
</script>

<template>
  <Teleport to="body">
    <Transition name="modal">
      <div
        v-if="open"
        class="fixed inset-0 z-[120] flex items-start justify-center p-4 pt-[11vh]"
        style="background: var(--overlay); backdrop-filter: blur(7px)"
        @mousedown.self="close"
      >
        <div
          class="modal-card w-full max-w-[600px] overflow-hidden rounded-2xl border"
          style="background: var(--surface); border-color: var(--border-strong); box-shadow: var(--shadow-lg)"
          role="dialog"
          aria-label="全局搜索"
        >
          <div class="flex items-center gap-3 border-b px-4" style="border-color: var(--border)">
            <Search :size="17" class="shrink-0 text-3" />
            <input
              ref="inputEl"
              v-model="query"
              class="h-[54px] flex-1 bg-transparent text-[14.5px] outline-none placeholder:text-[var(--text-3)]"
              placeholder="搜索资源、页面或操作…"
              autocomplete="off"
              spellcheck="false"
              @keydown="onKey"
            />
            <span class="kbd">ESC</span>
          </div>
          <div class="max-h-[52vh] overflow-y-auto p-2">
            <template v-if="flat.length">
              <template v-for="group in groups" :key="group.label">
                <div class="px-2.5 pb-1 pt-2 text-[10.5px] font-bold uppercase tracking-[0.1em] text-3">{{ group.label }}</div>
                <button
                  v-for="item in group.items"
                  :id="indexOf(item) === activeIndex ? 'cmd-active' : undefined"
                  :key="item.id"
                  class="flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition-colors"
                  :style="{ background: indexOf(item) === activeIndex ? 'var(--surface-2)' : 'transparent' }"
                  @mouseenter="activeIndex = indexOf(item)"
                  @click="choose(item)"
                >
                  <ResourceGlyph v-if="item.resourceType" :type="item.resourceType" :size="32" />
                  <span
                    v-else
                    class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border"
                    style="background: var(--surface-2); border-color: var(--border); color: var(--text-2)"
                  >
                    <component :is="item.icon || Server" :size="15" />
                  </span>
                  <span class="min-w-0 flex-1">
                    <span class="block truncate text-[13px] font-semibold">{{ item.title }}</span>
                    <span v-if="item.subtitle" class="mt-0.5 block truncate text-[11.5px] text-3">{{ item.subtitle }}</span>
                  </span>
                  <span v-if="item.hint" class="hidden shrink-0 text-[11px] text-3 sm:block">{{ item.hint }}</span>
                  <CornerDownLeft v-if="indexOf(item) === activeIndex" :size="14" class="shrink-0 text-3" />
                </button>
              </template>
            </template>
            <div v-else class="px-4 py-10 text-center">
              <div class="text-[13.5px] font-semibold">没有找到匹配结果</div>
              <div class="mt-1 text-[12px] text-2">试试搜索资源名称、协议或页面名称</div>
            </div>
          </div>
          <div class="flex items-center justify-between border-t px-4 py-2.5 text-[11px] text-3" style="border-color: var(--border); background: var(--surface-2)">
            <div class="flex items-center gap-3">
              <span class="inline-flex items-center gap-1"><ArrowUp :size="11" /><ArrowDown :size="11" /> 选择</span>
              <span class="inline-flex items-center gap-1"><CornerDownLeft :size="11" /> 打开</span>
            </div>
            <span class="inline-flex items-center gap-1.5"><span class="dot" style="background: var(--accent-text)" /> 仅显示你有权访问的资源</span>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
