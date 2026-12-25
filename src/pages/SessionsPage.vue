<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  Radio, RefreshCw, Search, Square, ArrowUpRight, Monitor, Terminal, FolderOpen, Database, Globe2,
  Loader2, Clock, CircleStop, Users, Activity, ListFilter,
} from 'lucide-vue-next'
import { api } from '@/lib/api'
import { authState } from '@/lib/auth'
import { toastError, useToast } from '@/lib/toast'
import { formatDateTime, formatDuration, formatRelative } from '@/lib/format'
import { CHANNEL_META, TYPE_META, protocolTone } from '@/lib/labels'
import type { Channel, SessionDTO } from '@shared/types'
import UserAvatar from '@/components/UserAvatar.vue'
import ResourceGlyph from '@/components/ResourceGlyph.vue'
import EmptyState from '@/components/EmptyState.vue'

const router = useRouter()
const toast = useToast()
const isAdmin = computed(() => authState.user?.role === 'admin')

const sessions = ref<SessionDTO[]>([])
const loading = ref(true)
const error = ref('')
const statusFilter = ref<'all' | 'active' | 'ended'>('all')
const channelFilter = ref<'all' | Channel>('all')
const search = ref('')
const endingId = ref<string | null>(null)
const nowMs = ref(Date.now())
let tickTimer: number | undefined
let pollTimer: number | undefined

const channelIcons: Record<Channel, any> = { desktop: Monitor, shell: Terminal, files: FolderOpen, sql: Database, web: Globe2 }

async function load(silent = false) {
  if (!silent) loading.value = true
  error.value = ''
  try {
    const data = await api.get<{ sessions: SessionDTO[] }>('/api/sessions?limit=200')
    sessions.value = data.sessions
  } catch (err: any) {
    error.value = err instanceof Error ? err.message : '加载会话失败'
    if (!silent) toastError(err, '加载会话失败')
  } finally {
    loading.value = false
  }
}

function onTick() {
  nowMs.value = Date.now()
}

onMounted(() => {
  load()
  tickTimer = window.setInterval(onTick, 1000)
  pollTimer = window.setInterval(() => load(true), 12000)
})
onBeforeUnmount(() => {
  if (tickTimer) window.clearInterval(tickTimer)
  if (pollTimer) window.clearInterval(pollTimer)
})

function elapsed(s: SessionDTO): number {
  if (s.status === 'ended') {
    if (s.durationSeconds !== undefined && s.durationSeconds !== null) return s.durationSeconds
    if (s.endedAt) return Math.max(0, Math.round((new Date(s.endedAt).getTime() - new Date(s.startedAt).getTime()) / 1000))
    return 0
  }
  return Math.max(0, Math.round((nowMs.value - new Date(s.startedAt).getTime()) / 1000))
}

const stats = computed(() => {
  const active = sessions.value.filter((s) => s.status === 'active').length
  const ended = sessions.value.filter((s) => s.status === 'ended')
  const avg = ended.length ? Math.round(ended.reduce((a, s) => a + elapsed(s), 0) / ended.length) : 0
  const mine = sessions.value.filter((s) => s.userId === authState.user?.id && s.status === 'active').length
  return { active, ended: ended.length, avg, mine }
})

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  return sessions.value.filter((s) => {
    if (statusFilter.value !== 'all' && s.status !== statusFilter.value) return false
    if (channelFilter.value !== 'all' && s.channel !== channelFilter.value) return false
    if (!q) return true
    return [s.userName, s.resourceName, s.protocol, s.channel, CHANNEL_META[s.channel]?.label, TYPE_META[s.resourceType]?.label, s.clientIp || '']
      .join(' ')
      .toLowerCase()
      .includes(q)
  })
})

function channelColor(c: Channel): string {
  const tone = CHANNEL_META[c]?.tone
  return `var(--${tone === 'lime' ? 'accent' : tone === 'neutral' ? 'text-2' : tone})`
}

function channelBg(c: Channel): string {
  const tone = CHANNEL_META[c]?.tone
  return tone === 'lime' ? 'var(--accent-soft)' : `var(--${tone || 'text-2'}-soft)`
}

const channelFilters: { value: 'all' | Channel; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'desktop', label: '图形' },
  { value: 'shell', label: '终端' },
  { value: 'files', label: '文件' },
]

async function endSession(s: SessionDTO) {
  if (endingId.value) return
  endingId.value = s.id
  try {
    await api.post(`/api/sessions/${s.id}/end`)
    toast.success(`已结束 ${s.userName} 在「${s.resourceName}」的会话`)
    await load(true)
  } catch (err) {
    toastError(err, '结束会话失败')
  } finally {
    endingId.value = null
  }
}

function canEnd(s: SessionDTO): boolean {
  return s.status === 'active' && (isAdmin.value || s.userId === authState.user?.id)
}

function openWorkspace(s: SessionDTO) {
  const map: Record<string, string> = { shell: 'terminal', files: 'files' }
  if (s.channel === 'desktop') router.push(`/app/resources/${s.resourceId}`)
  else if (map[s.channel]) router.push(`/workspace/${s.resourceId}/${map[s.channel]}`)
}
</script>

<template>
  <div class="page page-narrow">
    <div class="page-header">
      <div>
        <div class="eyebrow mb-1.5 flex items-center gap-2"><span class="dot" style="background: var(--accent)" /> Sessions</div>
        <h1 class="page-title">会话</h1>
        <p class="page-sub">{{ isAdmin ? '全部会话记录' : '你的会话记录' }}</p>
      </div>
      <div class="flex items-center gap-2">
        <button class="btn" :disabled="loading" @click="load()"><RefreshCw :size="14" :class="loading ? 'animate-spin' : ''" /> 刷新</button>
      </div>
    </div>

    <!-- stats -->
    <div class="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <div class="card p-4">
        <div class="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-3"><span class="relative flex h-2 w-2"><span class="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60" style="background: var(--green)" /><span class="relative inline-flex h-2 w-2 rounded-full" style="background: var(--green)" /></span> 活跃会话</div>
        <div class="num mt-2 text-[26px] font-[780] leading-none tracking-[-0.04em]">{{ stats.active }}</div>
        <div class="mt-1.5 text-[11px] text-3">{{ isAdmin ? '全工作空间实时连接' : '其中我发起的 ' + stats.mine + ' 个' }}</div>
      </div>
      <div class="card p-4">
        <div class="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-3"><Clock :size="12" /> 已结束会话</div>
        <div class="num mt-2 text-[26px] font-[780] leading-none tracking-[-0.04em]">{{ stats.ended }}</div>
        <div class="mt-1.5 text-[11px] text-3">最近 200 条记录中</div>
      </div>
      <div class="card p-4">
        <div class="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-3"><Activity :size="12" /> 平均会话时长</div>
        <div class="num mt-2 text-[22px] font-[780] leading-none tracking-[-0.03em]">{{ formatDuration(stats.avg) }}</div>
        <div class="mt-1.5 text-[11px] text-3">基于已结束会话统计</div>
      </div>
      <div class="card p-4">
        <div class="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-3"><ListFilter :size="12" /> 当前筛选结果</div>
        <div class="num mt-2 text-[26px] font-[780] leading-none tracking-[-0.04em]">{{ filtered.length }}</div>
        <div class="mt-1.5 text-[11px] text-3">共加载 {{ sessions.length }} 条会话记录</div>
      </div>
    </div>

    <!-- toolbar -->
    <div class="mb-4 flex flex-wrap items-center gap-2.5">
      <div class="seg-tabs">
        <button :class="statusFilter === 'all' ? 'on' : ''" @click="statusFilter = 'all'">全部</button>
        <button :class="statusFilter === 'active' ? 'on' : ''" @click="statusFilter = 'active'">活跃</button>
        <button :class="statusFilter === 'ended' ? 'on' : ''" @click="statusFilter = 'ended'">已结束</button>
      </div>
      <div class="seg-tabs flex-wrap">
        <button v-for="c in channelFilters" :key="c.value" :class="channelFilter === c.value ? 'on' : ''" @click="channelFilter = c.value">{{ c.label }}</button>
      </div>
      <div class="input-group min-w-[200px] flex-1 sm:max-w-[280px]">
        <Search :size="14" />
        <input v-model="search" class="input !h-[34px]" placeholder="搜索成员、资源或协议…" />
      </div>
      <span class="ml-auto text-[11px] text-3">每 12 秒自动刷新</span>
    </div>

    <!-- loading -->
    <div v-if="loading && !sessions.length" class="card overflow-hidden p-4">
      <div class="grid gap-2">
        <div v-for="i in 7" :key="i" class="shimmer h-[52px]" />
      </div>
    </div>

    <div v-else-if="error && !sessions.length" class="card">
      <EmptyState :icon="Radio" title="无法加载会话列表" :description="error">
        <button class="btn btn-primary" @click="load()"><RefreshCw :size="14" /> 重试</button>
      </EmptyState>
    </div>

    <div v-else-if="!filtered.length" class="card">
      <EmptyState :icon="Radio" :title="sessions.length ? '没有符合筛选条件的会话' : '还没有会话记录'" :description="sessions.length ? '请调整筛选条件。' : '暂无会话记录。'">
        <RouterLink to="/app/resources" class="btn btn-primary">浏览资源</RouterLink>
      </EmptyState>
    </div>

    <!-- table -->
    <div v-else class="card overflow-hidden">
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>成员</th>
              <th>资源</th>
              <th>通道 / 协议</th>
              <th>状态</th>
              <th>开始时间</th>
              <th>时长</th>
              <th class="hidden lg:table-cell">客户端 IP</th>
              <th class="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in filtered" :key="s.id">
              <td>
                <div class="flex min-w-0 items-center gap-2.5">
                  <UserAvatar :name="s.userName" :size="28" />
                  <div class="min-w-0">
                    <div class="truncate text-[12.5px] font-bold">{{ s.userName }}</div>
                    <div class="truncate text-[10.5px] text-3">{{ s.userId === authState.user?.id ? '我' : '成员' }}</div>
                  </div>
                </div>
              </td>
              <td>
                <button class="flex min-w-0 max-w-[220px] items-center gap-2 text-left" @click="router.push(`/app/resources/${s.resourceId}`)">
                  <ResourceGlyph :type="s.resourceType" :size="28" :icon-size="13" />
                  <span class="min-w-0">
                    <span class="block truncate text-[12.5px] font-semibold">{{ s.resourceName }}</span>
                    <span class="block truncate text-[10.5px] text-3">{{ TYPE_META[s.resourceType]?.label || s.resourceType }}</span>
                  </span>
                </button>
              </td>
              <td>
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="inline-flex h-[22px] items-center gap-1 rounded-md px-2 text-[11px] font-semibold" :style="{ background: channelBg(s.channel), color: channelColor(s.channel) }">
                    <component :is="channelIcons[s.channel]" :size="11" /> {{ CHANNEL_META[s.channel]?.short || s.channel }}
                  </span>
                  <span class="inline-flex h-[22px] items-center rounded-md px-2 text-[10.5px] font-semibold" :style="{ background: 'var(--surface-2)', color: 'var(--text-2)', border: '1px solid var(--border)' }">
                    {{ s.protocol.toUpperCase() }}
                  </span>
                  <span v-if="s.demo" class="badge badge-amber" style="height: 20px; font-size: 9.5px">演示</span>
                </div>
              </td>
              <td>
                <span v-if="s.status === 'active'" class="badge badge-green"><span class="dot" /> 活跃</span>
                <span v-else class="badge">已结束</span>
              </td>
              <td>
                <div class="text-[12px] font-semibold">{{ formatRelative(s.startedAt) }}</div>
                <div class="text-[10.5px] text-3">{{ formatDateTime(s.startedAt) }}</div>
              </td>
              <td>
                <span class="num text-[12px] font-semibold" :style="s.status === 'active' ? { color: 'var(--accent-text)' } : {}">{{ formatDuration(elapsed(s)) }}</span>
              </td>
              <td class="hidden lg:table-cell">
                <span class="mono text-[11px] text-2">{{ s.clientIp || '—' }}</span>
              </td>
              <td>
                <div class="flex items-center justify-end gap-1">
                  <button v-if="s.channel !== 'desktop'" class="btn btn-ghost btn-icon btn-sm" title="打开对应工作区" @click="openWorkspace(s)">
                    <ArrowUpRight :size="14" />
                  </button>
                  <button
                    v-if="canEnd(s)"
                    class="btn btn-sm"
                    :class="s.userId === authState.user?.id || isAdmin ? 'btn-danger' : 'btn-ghost'"
                    :disabled="endingId === s.id"
                    title="结束会话"
                    @click="endSession(s)"
                  >
                    <Loader2 v-if="endingId === s.id" :size="13" class="animate-spin" />
                    <CircleStop v-else :size="13" />
                    结束
                  </button>
                  <span v-else class="text-[11px] text-3">—</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>
