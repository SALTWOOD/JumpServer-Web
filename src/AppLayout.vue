<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  LayoutDashboard, Boxes, Radio, ShieldCheck, Users, UsersRound, ScrollText, Settings,
  Search, Plus, Sun, Moon, Menu, X, LogOut, KeyRound, ChevronDown, PanelLeftClose, PanelLeftOpen, Sparkles, Vault,
} from 'lucide-vue-next'
import UiMenu from '@/components/ui/UiMenu.vue'
import CommandPalette from '@/components/CommandPalette.vue'
import SecurityModal from '@/components/SecurityModal.vue'
import BrandMark from '@/components/BrandMark.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import { authState, logout } from '@/lib/auth'
import { theme, toggleTheme } from '@/lib/theme'
import { useToast } from '@/lib/toast'
import { formatRelative } from '@/lib/format'

const route = useRoute()
const router = useRouter()
const toast = useToast()

const collapsed = ref(false)
const mobileOpen = ref(false)
const paletteOpen = ref(false)
const securityOpen = ref(false)

const isAdmin = computed(() => authState.user?.role === 'admin')

const navMain = [
  { to: '/app', label: '工作台', icon: LayoutDashboard, exact: true },
  { to: '/app/resources', label: '资源', icon: Boxes },
  { to: '/app/sessions', label: '会话', icon: Radio },
]
const navAdmin = [
  { to: '/app/access', label: '访问控制', icon: ShieldCheck },
  { to: '/app/members', label: '成员', icon: Users },
  { to: '/app/groups', label: '分组', icon: UsersRound },
  { to: '/app/audit', label: '审计日志', icon: ScrollText },
  { to: '/app/settings', label: '系统设置', icon: Settings },
]

const pageTitle = computed(() => (typeof route.meta.title === 'string' ? route.meta.title : '控制台'))

function isActive(item: { to: string; exact?: boolean }) {
  if (item.exact) return route.path === item.to
  return route.path === item.to || route.path.startsWith(item.to + '/')
}

function onKey(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    paletteOpen.value = !paletteOpen.value
  }
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

watch(
  () => route.fullPath,
  () => {
    mobileOpen.value = false
  },
)

async function doLogout() {
  await logout()
  toast.info('已安全退出登录')
  await router.replace('/login')
}

function openSecurity() {
  paletteOpen.value = false
  securityOpen.value = true
}

const collapsedKey = 'jump-sidebar-collapsed'
try {
  collapsed.value = localStorage.getItem(collapsedKey) === '1'
} catch {
  /* ignore */
}
watch(collapsed, (v) => {
  try {
    localStorage.setItem(collapsedKey, v ? '1' : '0')
  } catch {
    /* ignore */
  }
})
</script>

<template>
  <div class="flex h-screen overflow-hidden" style="background: var(--bg)">
    <!-- Mobile overlay -->
    <Transition name="fade">
      <div v-if="mobileOpen" class="fixed inset-0 z-40 lg:hidden" style="background: var(--overlay); backdrop-filter: blur(4px)" @click="mobileOpen = false" />
    </Transition>

    <!-- Sidebar -->
    <aside
      class="sidebar fixed inset-y-0 left-0 z-50 flex shrink-0 flex-col transition-transform duration-200 lg:static lg:translate-x-0"
      :class="[mobileOpen ? 'translate-x-0' : '-translate-x-full', collapsed ? 'lg:w-[76px]' : 'lg:w-[244px]']"
      style="width: 244px"
    >
      <!-- Brand -->
      <div class="flex h-[58px] shrink-0 items-center gap-2.5 px-4" :class="collapsed ? 'lg:justify-center lg:px-0' : ''">
        <RouterLink to="/app" class="flex items-center gap-2.5">
          <BrandMark :size="32" glow />
          <span v-if="!collapsed" class="leading-none">
            <span class="block text-[17px] font-extrabold tracking-[-0.035em]">Jump</span>
            <span class="mt-0.5 block text-[9.5px] font-bold tracking-[0.16em] text-3">ACCESS PLANE</span>
          </span>
        </RouterLink>
        <button class="btn btn-ghost btn-icon btn-sm ml-auto lg:hidden" aria-label="关闭菜单" @click="mobileOpen = false">
          <X :size="16" />
        </button>
      </div>

      <!-- Workspace card -->
      <div class="px-3 pb-2">
        <div
          v-if="!collapsed"
          class="flex items-center gap-2.5 rounded-xl border px-2.5 py-2.5"
          style="background: var(--surface); border-color: var(--border)"
        >
          <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[12px] font-extrabold" style="background: var(--accent-soft); color: var(--accent-text)">
            {{ (authState.workspaceName || 'J').slice(0, 1) }}
          </span>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-[12.5px] font-bold">{{ authState.workspaceName || '工作空间' }}</span>
            <span class="mt-0.5 flex items-center gap-1.5 text-[10.5px] font-semibold text-3">
              <span class="dot" style="background: var(--green)" />
              {{ isAdmin ? '管理员视角' : '成员视角' }}
            </span>
          </span>
          <span v-if="authState.demoMode" class="badge shrink-0" style="background: var(--amber-soft); color: var(--amber); height: 19px; font-size: 10px">演示</span>
        </div>
        <div v-else class="flex justify-center">
          <span class="flex h-9 w-9 items-center justify-center rounded-lg text-[13px] font-extrabold" style="background: var(--accent-soft); color: var(--accent-text)" :title="authState.workspaceName">
            {{ (authState.workspaceName || 'J').slice(0, 1) }}
          </span>
        </div>
      </div>

      <!-- Nav -->
      <nav class="flex-1 overflow-y-auto px-3 py-2">
        <div v-if="!collapsed" class="eyebrow mb-1.5 px-2.5">工作空间</div>
        <div class="grid gap-0.5">
          <RouterLink
            v-for="item in navMain"
            :key="item.to"
            :to="item.to"
            class="nav-item"
            :class="[isActive(item) ? 'active' : '', collapsed ? 'lg:justify-center lg:px-0' : '']"
            :title="collapsed ? item.label : undefined"
          >
            <component :is="item.icon" :size="16" :stroke-width="1.9" class="shrink-0" />
            <span v-if="!collapsed">{{ item.label }}</span>
          </RouterLink>
        </div>

        <template v-if="isAdmin">
          <div v-if="!collapsed" class="eyebrow mb-1.5 mt-5 px-2.5">管理</div>
          <div v-else class="mx-auto my-3 h-px w-8" style="background: var(--border)" />
          <div class="grid gap-0.5">
            <RouterLink
              v-for="item in navAdmin"
              :key="item.to"
              :to="item.to"
              class="nav-item"
              :class="[isActive(item) ? 'active' : '', collapsed ? 'lg:justify-center lg:px-0' : '']"
              :title="collapsed ? item.label : undefined"
            >
              <component :is="item.icon" :size="16" :stroke-width="1.9" class="shrink-0" />
              <span v-if="!collapsed">{{ item.label }}</span>
            </RouterLink>
          </div>
        </template>
      </nav>

      <!-- Vault + user footer -->
      <div class="shrink-0 border-t px-3 py-3" style="border-color: var(--border)">
        <div v-if="!collapsed" class="mb-3 rounded-xl border px-3 py-2.5" style="background: var(--surface); border-color: var(--border)">
          <div class="flex items-center gap-2">
            <Vault :size="14" style="color: var(--accent-text)" />
            <span class="text-[11.5px] font-bold">凭据保险库</span>
            <span class="ml-auto inline-flex items-center gap-1 text-[10px] font-semibold" style="color: var(--green)"><span class="dot" /> 已加密</span>
          </div>
          <p class="mt-1.5 text-[10.5px] leading-relaxed text-3">AES-256-GCM · 服务端注入，成员不可见</p>
        </div>

        <UiMenu :width="210">
          <template #trigger>
            <button
              class="flex w-full items-center gap-2.5 rounded-xl border px-2 py-2 text-left transition-colors"
              :class="collapsed ? 'lg:justify-center lg:border-transparent lg:bg-transparent lg:px-0' : ''"
              style="border-color: transparent"
              :title="collapsed ? authState.user?.name : undefined"
              @mouseenter="($event.currentTarget as HTMLElement).style.background = 'var(--surface-2)'"
              @mouseleave="($event.currentTarget as HTMLElement).style.background = 'transparent'"
            >
              <UserAvatar :name="authState.user?.name" :size="32" />
              <span v-if="!collapsed" class="min-w-0 flex-1">
                <span class="block truncate text-[12.5px] font-bold">{{ authState.user?.name }}</span>
                <span class="block truncate text-[11px] text-3">{{ isAdmin ? '管理员' : '成员' }} · {{ authState.user?.email }}</span>
              </span>
              <ChevronDown v-if="!collapsed" :size="14" class="shrink-0 text-3" />
            </button>
          </template>
          <div class="menu-label">账号</div>
          <div class="px-2.5 pb-2">
            <div class="text-[12.5px] font-bold">{{ authState.user?.name }}</div>
            <div class="truncate text-[11px] text-2">{{ authState.user?.email }}</div>
          </div>
          <div class="menu-sep" />
          <button class="menu-item" @click="securityOpen = true">
            <KeyRound :size="14" /> 安全设置 · Passkey
          </button>
          <button class="menu-item danger" @click="doLogout">
            <LogOut :size="14" /> 退出登录
          </button>
        </UiMenu>
      </div>

      <!-- Collapse toggle (desktop) -->
      <button
        class="absolute -right-3 top-[72px] hidden h-6 w-6 items-center justify-center rounded-full border shadow-sm transition-colors lg:flex"
        style="background: var(--surface); border-color: var(--border-strong); color: var(--text-2)"
        :title="collapsed ? '展开侧边栏' : '收起侧边栏'"
        @click="collapsed = !collapsed"
      >
        <PanelLeftOpen v-if="collapsed" :size="12" />
        <PanelLeftClose v-else :size="12" />
      </button>
    </aside>

    <!-- Main column -->
    <div class="flex min-w-0 flex-1 flex-col">
      <header class="topbar relative z-30 flex shrink-0 items-center gap-3 px-4 sm:px-6">
        <button class="btn btn-ghost btn-icon btn-sm lg:hidden" aria-label="打开菜单" @click="mobileOpen = true">
          <Menu :size="18" />
        </button>

        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <span class="hidden truncate text-[13.5px] font-bold tracking-[-0.01em] sm:block">{{ pageTitle }}</span>
            <span v-if="authState.demoMode" class="badge hidden sm:inline-flex" style="background: var(--amber-soft); color: var(--amber); border-color: color-mix(in srgb, var(--amber) 22%, transparent)">
              <Sparkles :size="11" /> 演示模式
            </span>
          </div>
          <div class="text-[10.5px] text-3 sm:hidden">Jump · {{ pageTitle }}</div>
        </div>

        <button class="search-trigger hidden w-[260px] md:flex" @click="paletteOpen = true">
          <Search :size="14" />
          <span class="flex-1 text-left">搜索资源、页面或操作…</span>
          <span class="flex items-center gap-0.5">
            <span class="kbd">Ctrl</span>
            <span class="kbd">K</span>
          </span>
        </button>
        <button class="btn btn-ghost btn-icon btn-sm md:hidden" aria-label="搜索" @click="paletteOpen = true">
          <Search :size="17" />
        </button>

        <button
          v-if="isAdmin"
          class="btn btn-primary btn-sm hidden sm:inline-flex"
          @click="router.push({ path: '/app/resources', query: { new: '1' } })"
        >
          <Plus :size="14" /> 新建资源
        </button>

        <button class="btn btn-ghost btn-icon btn-sm" :aria-label="theme === 'dark' ? '切换浅色主题' : '切换深色主题'" :title="theme === 'dark' ? '切换浅色主题' : '切换深色主题'" @click="toggleTheme">
          <Sun v-if="theme === 'dark'" :size="16" />
          <Moon v-else :size="16" />
        </button>
      </header>

      <main class="relative min-h-0 flex-1 overflow-y-auto" style="background: var(--bg)">
        <RouterView v-slot="{ Component, route: r }">
          <Transition name="page" mode="out-in">
            <component :is="Component" :key="r.fullPath" />
          </Transition>
        </RouterView>
      </main>
    </div>

    <CommandPalette v-model:open="paletteOpen" @security="openSecurity" />
    <SecurityModal v-model:open="securityOpen" />
  </div>
</template>
