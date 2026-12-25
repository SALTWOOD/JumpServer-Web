<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowLeft, Terminal, FolderOpen, Lock, Loader2, AlertTriangle, RefreshCw, Database, Globe2,
  ShieldCheck, LayoutGrid, ExternalLink, Info,
} from 'lucide-vue-next'
import BrandMark from '@/components/BrandMark.vue'
import ResourceGlyph from '@/components/ResourceGlyph.vue'
import EmptyState from '@/components/EmptyState.vue'
import TerminalPane from '@/components/TerminalPane.vue'
import FileBrowser from '@/components/FileBrowser.vue'
import SqlConsole from '@/components/SqlConsole.vue'
import WebSessionView from '@/components/WebSessionView.vue'
import { api } from '@/lib/api'
import { toastError } from '@/lib/toast'
import type { Channel, ResourceDTO } from '@shared/types'

type Mode = 'terminal' | 'files' | 'sql' | 'web'

const route = useRoute()
const router = useRouter()

const resourceId = computed(() => String(route.params.id))
const rawMode = computed(() => String(route.params.mode))
const validMode = computed(() => rawMode.value === 'terminal' || rawMode.value === 'files' || rawMode.value === 'sql' || rawMode.value === 'web')
const mode = computed<Mode>(() => (rawMode.value === 'web' ? 'web' : rawMode.value === 'sql' ? 'sql' : rawMode.value === 'files' ? 'files' : 'terminal'))
const resource = ref<ResourceDTO | null>(null)
const loading = ref(true)
const error = ref('')

const MODE_META: Record<Mode, { channel: Channel; label: string; icon: any }> = {
  terminal: { channel: 'shell', label: '网页终端', icon: Terminal },
  files: { channel: 'files', label: '文件管理', icon: FolderOpen },
  sql: { channel: 'sql', label: 'SQL 控制台', icon: Database },
  web: { channel: 'web', label: '网站会话', icon: Globe2 },
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get<{ resource: ResourceDTO; activity: unknown[] }>(`/api/resources/${encodeURIComponent(resourceId.value)}`)
    resource.value = data.resource
  } catch (err: any) {
    error.value = err instanceof Error ? err.message : '加载资源失败'
    toastError(err, '加载资源失败')
  } finally {
    loading.value = false
  }
}

watch(resourceId, load, { immediate: true })

const meta = computed(() => MODE_META[mode.value])
const allowed = computed(() => !!resource.value && resource.value.access.channels.includes(meta.value.channel))
const descriptor = computed(() => resource.value?.sessions.find((s) => s.channel === meta.value.channel) || null)
const typeAllowed = computed(() => {
  const r = resource.value
  if (!r || !validMode.value) return false
  if (mode.value === 'web') return r.type === 'website'
  if (mode.value === 'sql') return r.type === 'database'
  if (mode.value === 'terminal') return r.type === 'server'
  return r.type === 'server' || r.type === 'storage'
})

const switchItems = computed(() => {
  const r = resource.value
  if (!r || r.type === 'storage') return []
  const out: { mode: Mode; label: string; icon: any; granted: boolean }[] = []
  for (const s of r.sessions) {
    if (s.channel === 'shell') out.push({ mode: 'terminal', label: '终端', icon: Terminal, granted: r.access.channels.includes('shell') })
    if (s.channel === 'files') out.push({ mode: 'files', label: '文件', icon: FolderOpen, granted: r.access.channels.includes('files') })
    if (s.channel === 'sql') out.push({ mode: 'sql', label: 'SQL', icon: Database, granted: r.access.channels.includes('sql') })
    if (s.channel === 'web') out.push({ mode: 'web', label: '网站', icon: Globe2, granted: r.access.channels.includes('web') })
  }
  return out
})

function goBack() {
  router.push(`/app/resources/${resourceId.value}`)
}
function switchMode(m: Mode) {
  if (m === mode.value) return
  router.push(`/workspace/${resourceId.value}/${m}`)
}
</script>

<template>
  <div class="workspace-shell">
    <!-- top bar -->
    <header class="flex h-[54px] shrink-0 items-center gap-2.5 border-b px-3 sm:px-4" style="border-color: var(--border); background: var(--surface)">
      <button class="btn btn-ghost btn-icon btn-sm shrink-0" title="返回资源详情" @click="goBack">
        <ArrowLeft :size="17" />
      </button>
      <RouterLink to="/app" class="hidden items-center gap-1.5 sm:flex" title="返回控制台">
        <BrandMark :size="26" />
      </RouterLink>
      <span class="hidden h-5 w-px sm:block" style="background: var(--border)" />

      <template v-if="resource">
        <ResourceGlyph :type="resource.type" :size="32" />
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <span class="truncate text-[13px] font-bold tracking-[-0.01em]">{{ resource.name }}</span>
            <span v-if="resource.isDemo" class="badge hidden sm:inline-flex" style="height: 18px; font-size: 9.5px; background: var(--amber-soft); color: var(--amber)">演示</span>
          </div>
          <div class="flex items-center gap-1.5 text-[10.5px] text-3">
            <component :is="meta.icon" :size="11" />
            <span>{{ meta.label }}</span>
            <template v-if="descriptor">
              <span>·</span>
              <span class="mono">{{ descriptor.protocolLabel }}</span>
            </template>
            <template v-if="allowed">
              <span>·</span>
              <span class="inline-flex items-center gap-1" style="color: var(--green)"><ShieldCheck :size="10" /> 已授权</span>
            </template>
          </div>
        </div>
      </template>
      <template v-else>
        <div class="h-6 w-40 rounded-md shimmer" />
      </template>

      <!-- mode switcher -->
      <nav v-if="resource && switchItems.length > 1" class="mx-auto hidden items-center gap-1 rounded-xl border p-1 md:flex" style="border-color: var(--border); background: var(--surface-2)">
        <button
          v-for="item in switchItems"
          :key="item.mode"
          class="inline-flex h-[28px] items-center gap-1.5 rounded-lg px-3 text-[12px] font-semibold transition-colors"
          :style="mode === item.mode ? { background: 'var(--surface)', color: 'var(--text)', boxShadow: 'var(--shadow-sm)' } : { color: item.granted ? 'var(--text-2)' : 'var(--text-3)' }"
          :title="item.granted ? `切换到${item.label}` : `未授权${item.label}通道`"
          @click="item.granted ? switchMode(item.mode) : undefined"
        >
          <component :is="item.icon" :size="13" />
          {{ item.label }}
          <Lock v-if="!item.granted" :size="10" class="opacity-70" />
        </button>
      </nav>

      <div class="ml-auto flex items-center gap-1.5">
        <span v-if="resource?.isDemo" class="badge hidden lg:inline-flex" style="background: var(--surface-2)"><Info :size="11" /> 演示环境 · 本地沙箱</span>
        <RouterLink :to="`/app/resources/${resourceId}`" class="btn btn-sm">
          <LayoutGrid :size="13" /> <span class="hidden sm:inline">资源详情</span>
        </RouterLink>
      </div>
    </header>

    <!-- body -->
    <div class="min-h-0 flex-1 p-2.5 sm:p-3">
      <!-- loading -->
      <div v-if="loading" class="flex h-full flex-col items-center justify-center gap-3">
        <Loader2 :size="24" class="animate-spin" style="color: var(--accent-text)" />
        <div class="text-[12.5px] text-2">正在准备会话工作区…</div>
      </div>

      <!-- error / forbidden -->
      <div v-else-if="error || !resource" class="flex h-full items-center justify-center">
        <div class="card max-w-[460px] p-2">
          <EmptyState :icon="AlertTriangle" title="无法打开会话工作区" :description="error || '资源不存在或已被删除'">
            <button class="btn btn-primary" @click="load"><RefreshCw :size="14" /> 重试</button>
            <button class="btn" @click="goBack">返回资源</button>
          </EmptyState>
        </div>
      </div>

      <div v-else-if="!typeAllowed" class="flex h-full items-center justify-center">
        <div class="card max-w-[460px] p-2">
          <EmptyState :icon="AlertTriangle" title="不支持的会话类型" description="请从资源详情页打开。" />
          <div class="flex justify-center pb-4"><button class="btn btn-primary" @click="goBack">返回资源详情</button></div>
        </div>
      </div>

      <div v-else-if="!descriptor" class="flex h-full items-center justify-center">
        <div class="card max-w-[460px] p-2">
          <EmptyState :icon="AlertTriangle" title="该通道尚未配置" description="管理员未启用该会话方式。" />
          <div class="flex justify-center pb-4"><button class="btn btn-primary" @click="goBack">返回资源详情</button></div>
        </div>
      </div>

      <div v-else-if="!allowed" class="flex h-full items-center justify-center">
        <div class="card max-w-[480px] p-2">
          <EmptyState :icon="Lock" title="未授权" :description="`你没有「${meta.label}」通道的访问权限。`">
            <button class="btn btn-primary" @click="goBack">返回资源详情</button>
          </EmptyState>
        </div>
      </div>

      <!-- active session -->
      <template v-else>
        <TerminalPane v-if="mode === 'terminal'" :resource-id="resource.id" :resource-name="resource.name" />
        <SqlConsole v-else-if="mode === 'sql'" :resource-id="resource.id" />
        <WebSessionView v-else-if="mode === 'web'" :resource-id="resource.id" />
        <FileBrowser v-else :resource-id="resource.id" :kind="resource.type === 'storage' ? 'storage' : 'files'" />
      </template>
    </div>
  </div>
</template>
