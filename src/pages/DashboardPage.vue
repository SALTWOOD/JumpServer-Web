<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  Boxes, Radio, Timer, Users, ArrowRight, Plus, Activity, ShieldCheck, Layers, ScrollText,
  Server, CircleStop, Loader2, RefreshCw, TrendingUp, Monitor, Terminal, FolderOpen, HardDrive, Database, Globe2,
} from 'lucide-vue-next'
import { api } from '@/lib/api'
import { authState } from '@/lib/auth'
import { toastError, useToast } from '@/lib/toast'
import { formatRelative, formatDuration, greetingByHour, pct } from '@/lib/format'
import { TYPE_META, CHANNEL_META, actionLabel, AUDIT_CATEGORY, AUDIT_STATUS } from '@/lib/labels'
import type { Channel, DashboardData, ResourceType, SessionDTO } from '@shared/types'
import ResourceGlyph from '@/components/ResourceGlyph.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import ProtocolBadge from '@/components/ProtocolBadge.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'

const router = useRouter()
const toast = useToast()

const data = ref<DashboardData | null>(null)
const loading = ref(true)
const error = ref('')
const endingId = ref<string | null>(null)
const nowMs = ref(Date.now())
let timer: number | undefined

const isAdmin = computed(() => authState.user?.role === 'admin')
const greeting = computed(() => `${greetingByHour()}，${data.value?.greetingName?.split(/\s+/)[0] || authState.user?.name || ''}`)

async function load() {
  error.value = ''
  try {
    data.value = await api.get<DashboardData>('/api/dashboard')
  } catch (err: any) {
    error.value = err instanceof Error ? err.message : '工作台数据加载失败'
    toastError(err, '工作台数据加载失败')
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  load()
  timer = window.setInterval(() => (nowMs.value = Date.now()), 30000)
})
onBeforeUnmount(() => window.clearInterval(timer))

const trend = computed(() => data.value?.sessions.trend || [])
const trendMax = computed(() => Math.max(1, ...trend.value.map((t) => t.desktop + t.terminal + t.data)))
const trendTotal = computed(() => trend.value.reduce((a, t) => a + t.desktop + t.terminal + t.data, 0))
const hoverIdx = ref<number | null>(null)

const channelRows = computed(() => {
  const by = data.value?.sessions.byChannel || {}
  const total = Object.values(by).reduce((a, b) => a + b, 0)
  return (['desktop', 'shell', 'files', 'sql', 'web'] as Channel[]).map((c) => ({
    channel: c,
    label: CHANNEL_META[c].label,
    short: CHANNEL_META[c].short,
    count: by[c] || 0,
    pct: pct(by[c] || 0, total),
    color: `var(--${CHANNEL_META[c].tone === 'lime' ? 'accent' : CHANNEL_META[c].tone})`,
  }))
})

const typeRows = computed(() => {
  const by = data.value?.resources.byType || ({ server: 0, storage: 0, database: 0, website: 0 } as Record<ResourceType, number>)
  const total = Object.values(by).reduce((a, b) => a + b, 0)
  const icons: Record<ResourceType, any> = { server: Server, storage: HardDrive, database: Database, website: Globe2 }
  return (['server', 'storage', 'database', 'website'] as ResourceType[]).map((t) => ({
    type: t,
    label: TYPE_META[t].label,
    count: by[t] || 0,
    pct: pct(by[t] || 0, total),
    color: TYPE_META[t].color,
    icon: icons[t],
  }))
})

function elapsed(s: SessionDTO): number {
  return Math.max(0, Math.round((nowMs.value - new Date(s.startedAt).getTime()) / 1000))
}

async function endSession(s: SessionDTO) {
  if (endingId.value) return
  endingId.value = s.id
  try {
    await api.post(`/api/sessions/${s.id}/end`)
    toast.success('会话已结束')
    await load()
  } catch (err) {
    toastError(err, '结束会话失败')
  } finally {
    endingId.value = null
  }
}

function openSession(s: SessionDTO) {
  const modeMap: Record<string, string> = { shell: 'terminal', files: 'files', sql: 'sql', web: 'web' }
  if (s.channel === 'desktop') router.push(`/app/resources/${s.resourceId}`)
  else if (modeMap[s.channel]) router.push(`/workspace/${s.resourceId}/${modeMap[s.channel]}`)
}

const channelColor = (c: string) => `var(--${CHANNEL_META[c as Channel]?.tone === 'lime' ? 'accent' : CHANNEL_META[c as Channel]?.tone || 'text-2'})`
void Activity
void ShieldCheck
void Layers
void Monitor
void Terminal
void FolderOpen
</script>

<template>
  <div class="page page-narrow">
    <!-- Loading skeleton -->
    <div v-if="loading" class="grid gap-4">
      <div class="shimmer h-[138px]" />
      <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div v-for="i in 4" :key="i" class="shimmer h-[116px]" />
      </div>
      <div class="grid gap-4 lg:grid-cols-3">
        <div class="shimmer h-[300px] lg:col-span-2" />
        <div class="shimmer h-[300px]" />
      </div>
    </div>

    <EmptyState v-else-if="error && !data" :icon="RefreshCw" title="工作台数据加载失败" :description="error">
      <button class="btn btn-primary" @click="load"><RefreshCw :size="14" /> 重试</button>
    </EmptyState>

    <template v-else-if="data">
      <!-- Hero -->
      <section class="relative mb-5 overflow-hidden rounded-[20px] border p-6 sm:p-7" style="border-color: var(--border); background: var(--surface)">
        <div class="auth-grid pointer-events-none absolute inset-0 opacity-60" />
        <div class="pointer-events-none absolute -right-16 -top-24 h-[320px] w-[320px] rounded-full auth-glow-a" />
        <div class="relative flex flex-wrap items-end justify-between gap-6">
          <div class="min-w-0">
            <div class="mb-2.5 flex flex-wrap items-center gap-2">
              <span class="badge badge-lime"><ShieldCheck :size="12" /> Passkey 已验证</span>
              <span class="badge" style="background: var(--surface-2)">{{ data.workspaceName }}</span>
              <span v-if="isAdmin" class="badge badge-violet">管理员</span>
              <span v-else class="badge">成员</span>
            </div>
            <h1 class="text-[27px] font-[780] leading-tight tracking-[-0.035em] sm:text-[31px]">{{ greeting }}</h1>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button v-if="isAdmin" class="btn btn-primary" @click="router.push({ path: '/app/resources', query: { new: '1' } })">
              <Plus :size="15" /> 新建资源
            </button>
            <button class="btn" @click="router.push('/app/resources')"><Boxes :size="15" /> 浏览资源</button>
            <button class="btn" @click="router.push('/app/sessions')"><Radio :size="15" /> 全部会话</button>
          </div>
        </div>
      </section>

      <!-- KPI cards -->
      <section class="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div class="card card-hover p-5">
          <div class="flex items-center justify-between">
            <span class="eyebrow">我的资源</span>
            <span class="flex h-8 w-8 items-center justify-center rounded-lg" style="background: var(--accent-soft); color: var(--accent-text)"><Boxes :size="16" /></span>
          </div>
          <div class="mt-3 flex items-baseline gap-2">
            <span class="num text-[32px] font-[780] leading-none tracking-[-0.04em]">{{ data.resources.accessible }}</span>
            <span class="text-[12px] font-semibold text-3">/ {{ data.resources.total }} 个可见</span>
          </div>
          <div class="mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-2">
            <span class="inline-flex items-center gap-1.5"><span class="dot" style="background: var(--green)" /> 在线 {{ data.resources.online }}</span>
            <span class="inline-flex items-center gap-1.5"><span class="dot" style="background: var(--amber)" /> 维护 {{ data.resources.maintenance }}</span>
            <span class="inline-flex items-center gap-1.5"><span class="dot" style="background: var(--red)" /> 离线 {{ data.resources.offline }}</span>
          </div>
        </div>

        <div class="card card-hover p-5">
          <div class="flex items-center justify-between">
            <span class="eyebrow">近 7 天会话</span>
            <span class="flex h-8 w-8 items-center justify-center rounded-lg" style="background: var(--cyan-soft); color: var(--cyan)"><Radio :size="16" /></span>
          </div>
          <div class="mt-3 flex items-baseline gap-2">
            <span class="num text-[32px] font-[780] leading-none tracking-[-0.04em]">{{ data.sessions.last7Days }}</span>
            <span class="text-[12px] font-semibold text-3">次连接</span>
          </div>
          <div class="mt-3.5 flex items-center gap-2 text-[11.5px] text-2">
            <span class="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5" style="background: var(--accent-soft); color: var(--accent-text)">
              <span class="dot" /> 当前活跃 {{ data.sessions.active }}
            </span>
            <span>图形 / 终端 / 文件 / SQL</span>
          </div>
        </div>

        <div class="card card-hover p-5">
          <div class="flex items-center justify-between">
            <span class="eyebrow">平均会话时长</span>
            <span class="flex h-8 w-8 items-center justify-center rounded-lg" style="background: var(--violet-soft); color: var(--violet)"><Timer :size="16" /></span>
          </div>
          <div class="mt-3 flex items-baseline gap-2">
            <span class="num text-[32px] font-[780] leading-none tracking-[-0.04em]">{{ formatDuration(data.sessions.avgDurationSeconds) }}</span>
          </div>
          <div class="mt-3.5 text-[11.5px] leading-relaxed text-2">
            <span class="font-bold" style="color: var(--text)">{{ data.sessions.byChannel.desktop || 0 }}</span> 次图形 ·
            <span class="font-bold" style="color: var(--text)">{{ data.sessions.byChannel.shell || 0 }}</span> 次终端 ·
            <span class="font-bold" style="color: var(--text)">{{ data.sessions.byChannel.files || 0 }}</span> 次文件<span v-if="data.sessions.byChannel.sql"> · <span class="font-bold" style="color: var(--text)">{{ data.sessions.byChannel.sql }}</span> 次 SQL</span>
          </div>
        </div>

        <div class="card card-hover p-5">
          <div class="flex items-center justify-between">
            <span class="eyebrow">成员与 Passkey</span>
            <span class="flex h-8 w-8 items-center justify-center rounded-lg" style="background: var(--blue-soft); color: var(--blue)"><Users :size="16" /></span>
          </div>
          <template v-if="isAdmin">
            <div class="mt-3 flex items-baseline gap-2">
              <span class="num text-[32px] font-[780] leading-none tracking-[-0.04em]">{{ data.members.total }}</span>
              <span class="text-[12px] font-semibold text-3">位成员 · {{ data.members.admins }} 管理员</span>
            </div>
            <div class="mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-2">
              <span class="inline-flex items-center gap-1.5"><span class="dot" style="background: var(--accent)" /> {{ data.members.passkeys }} 个 Passkey</span>
              <span>{{ data.members.groups }} 个分组</span>
              <RouterLink to="/app/members" class="ml-auto font-semibold" style="color: var(--accent-text)">管理 →</RouterLink>
            </div>
          </template>
          <template v-else>
            <div class="mt-3 flex items-baseline gap-2">
              <span class="num text-[32px] font-[780] leading-none tracking-[-0.04em]">受限</span>
              <span class="text-[12px] font-semibold text-3">成员视图</span>
            </div>
            <div class="mt-3.5 text-[11.5px] leading-relaxed text-2">成员目录与 Passkey 统计仅管理员可见。</div>
          </template>
        </div>
      </section>

      <!-- Trend + active sessions -->
      <section class="mb-5 grid gap-4 lg:grid-cols-3">
        <div class="card p-5 lg:col-span-2">
          <div class="section-head">
            <div>
              <div class="panel-title flex items-center gap-2"><TrendingUp :size="15" style="color: var(--accent-text)" /> 会话趋势</div>
              <div class="mt-0.5 text-[11.5px] text-3">最近 7 天按会话类型统计，悬停查看当日明细</div>
            </div>
            <div class="flex flex-wrap items-center gap-3 text-[11px] font-semibold text-2">
              <span class="inline-flex items-center gap-1.5"><span class="h-2 w-2 rounded-[2px]" style="background: var(--violet)" /> 图形</span>
              <span class="inline-flex items-center gap-1.5"><span class="h-2 w-2 rounded-[2px]" style="background: var(--accent)" /> 终端</span>
              <span class="inline-flex items-center gap-1.5"><span class="h-2 w-2 rounded-[2px]" style="background: var(--cyan)" /> 数据</span>
            </div>
          </div>

          <div class="mt-3 flex items-end gap-3">
            <div class="min-w-0 flex-1">
              <div class="relative flex h-[180px] items-end justify-between gap-2 rounded-xl border px-3 pb-0 pt-4 sm:gap-4 sm:px-5" style="border-color: var(--border); background: var(--surface-2)">
                <!-- grid lines -->
                <div class="pointer-events-none absolute inset-x-3 top-4 bottom-0 flex flex-col justify-between sm:inset-x-5">
                  <div v-for="i in 4" :key="i" class="h-px w-full" style="background: var(--border)" />
                </div>
                <div
                  v-for="(day, idx) in trend"
                  :key="day.date"
                  class="group relative flex h-full min-w-0 flex-1 cursor-default flex-col items-center justify-end pb-0"
                  @mouseenter="hoverIdx = idx"
                  @mouseleave="hoverIdx = null"
                >
                  <!-- tooltip -->
                  <div
                    v-if="hoverIdx === idx"
                    class="pointer-events-none absolute bottom-[calc(100%-14px)] left-1/2 z-10 w-[148px] -translate-x-1/2 rounded-xl border p-2.5 text-[11px] shadow-lg"
                    style="background: var(--surface); border-color: var(--border-strong); box-shadow: var(--shadow-md)"
                  >
                    <div class="mb-1.5 font-bold">{{ day.label }} · 共 {{ day.desktop + day.terminal + day.data }} 次</div>
                    <div class="flex items-center justify-between text-2"><span class="inline-flex items-center gap-1.5"><span class="dot" style="background: var(--violet)" /> 图形</span><span class="num font-semibold">{{ day.desktop }}</span></div>
                    <div class="flex items-center justify-between text-2"><span class="inline-flex items-center gap-1.5"><span class="dot" style="background: var(--accent)" /> 终端</span><span class="num font-semibold">{{ day.terminal }}</span></div>
                    <div class="flex items-center justify-between text-2"><span class="inline-flex items-center gap-1.5"><span class="dot" style="background: var(--cyan)" /> 数据</span><span class="num font-semibold">{{ day.data }}</span></div>
                  </div>

                  <div class="relative flex w-full max-w-[42px] flex-col justify-end overflow-hidden rounded-t-[6px]" :style="{ height: `${Math.max(3, Math.round(((day.desktop + day.terminal + day.data) / trendMax) * 100))}%`, opacity: hoverIdx === null || hoverIdx === idx ? 1 : 0.5, transition: 'opacity .15s ease' }">
                    <template v-if="day.desktop + day.terminal + day.data > 0">
                      <div v-if="day.data" :style="{ height: `${(day.data / (day.desktop + day.terminal + day.data)) * 100}%`, background: 'var(--cyan)' }" />
                      <div v-if="day.terminal" :style="{ height: `${(day.terminal / (day.desktop + day.terminal + day.data)) * 100}%`, background: 'var(--accent)' }" />
                      <div v-if="day.desktop" :style="{ height: `${(day.desktop / (day.desktop + day.terminal + day.data)) * 100}%`, background: 'var(--violet)' }" />
                    </template>
                    <div v-else class="h-full w-full" style="background: var(--surface-3)" />
                  </div>
                </div>
                <div class="absolute inset-x-3 bottom-0 h-px sm:inset-x-5" style="background: var(--border-strong)" />
              </div>
              <div class="mt-2 flex justify-between gap-2 px-1 sm:gap-4">
                <span v-for="(day, idx) in trend" :key="day.date" class="flex-1 text-center text-[10.5px] font-semibold" :style="{ color: hoverIdx === idx ? 'var(--text)' : 'var(--text-3)' }">{{ day.label }}</span>
              </div>
            </div>

            <div class="hidden w-[150px] shrink-0 flex-col gap-2.5 sm:flex">
              <div class="rounded-xl border p-3" style="border-color: var(--border); background: var(--surface-2)">
                <div class="eyebrow">7 天合计</div>
                <div class="num mt-1 text-[24px] font-[780] leading-none">{{ trendTotal }}</div>
                <div class="mt-1 text-[11px] text-3">次会话</div>
              </div>
              <div v-for="row in channelRows" :key="row.channel" class="flex items-center gap-2 text-[11px]">
                <span class="h-1.5 w-1.5 shrink-0 rounded-full" :style="{ background: row.color }" />
                <span class="w-[52px] shrink-0 text-2">{{ row.short }}</span>
                <span class="h-1.5 flex-1 overflow-hidden rounded-full" style="background: var(--surface-3)">
                  <span class="block h-full rounded-full" :style="{ width: `${Math.max(row.count ? 6 : 0, row.pct)}%`, background: row.color }" />
                </span>
                <span class="num w-5 text-right font-semibold">{{ row.count }}</span>
              </div>
            </div>
          </div>
        </div>

        <div class="card flex flex-col p-5">
          <div class="section-head">
            <div>
              <div class="panel-title flex items-center gap-2">
                <span class="relative flex h-2 w-2"><span class="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60" style="background: var(--green)" /><span class="relative inline-flex h-2 w-2 rounded-full" style="background: var(--green)" /></span>
                活跃会话
              </div>
              <div class="mt-0.5 text-[11.5px] text-3">{{ isAdmin ? '全工作空间实时连接' : '我当前的实时连接' }}</div>
            </div>
            <RouterLink to="/app/sessions" class="inline-flex items-center gap-1 text-[11.5px] font-semibold" style="color: var(--accent-text)">全部 <ArrowRight :size="12" /></RouterLink>
          </div>

          <div v-if="!data.activeSessions.length" class="flex flex-1 flex-col items-center justify-center py-8 text-center">
            <div class="flex h-11 w-11 items-center justify-center rounded-2xl" style="background: var(--surface-2); color: var(--text-3)"><Radio :size="19" /></div>
            <div class="mt-3 text-[13px] font-bold">当前没有活跃会话</div>
            <p class="mt-1 text-[11.5px] text-2">打开会话后会显示在这里。</p>
          </div>

          <div v-else class="mt-1 grid flex-1 content-start gap-1">
            <div v-for="s in data.activeSessions" :key="s.id" class="hover-row -mx-1.5 flex items-center gap-2.5 rounded-xl px-1.5 py-2">
              <button class="flex min-w-0 flex-1 items-center gap-2.5 text-left" @click="openSession(s)">
                <UserAvatar :name="s.userName" :size="30" />
                <span class="min-w-0 flex-1">
                  <span class="flex items-center gap-1.5">
                    <span class="truncate text-[12.5px] font-bold">{{ s.userName }}</span>
                    <span v-if="s.demo" class="badge" style="height: 17px; font-size: 9.5px; padding: 0 5px">演示</span>
                  </span>
                  <span class="mt-0.5 flex items-center gap-1.5 text-[11px] text-3">
                    <span class="truncate">{{ s.resourceName }}</span>
                    <span class="shrink-0 font-semibold" :style="{ color: channelColor(s.channel) }">{{ CHANNEL_META[s.channel].short }}</span>
                  </span>
                </span>
              </button>
              <span class="num shrink-0 text-[11px] font-semibold text-2">{{ formatDuration(elapsed(s)) }}</span>
              <button class="btn btn-ghost btn-icon btn-sm shrink-0" title="结束会话" :disabled="endingId === s.id" @click="endSession(s)">
                <Loader2 v-if="endingId === s.id" :size="13" class="animate-spin" />
                <CircleStop v-else :size="15" />
              </button>
            </div>
          </div>
        </div>
      </section>

      <!-- Bottom row -->
      <section class="grid gap-4 lg:grid-cols-3">
        <!-- Resource types -->
        <div class="card p-5">
          <div class="section-head">
            <div>
              <div class="panel-title">资源类型分布</div>
              <div class="mt-0.5 text-[11.5px] text-3">你当前可访问的 {{ data.resources.accessible }} 项资源</div>
            </div>
            <Boxes :size="16" class="text-3" />
          </div>
          <div class="grid gap-3.5">
            <div v-for="row in typeRows" :key="row.type">
              <div class="mb-1.5 flex items-center gap-2">
                <span class="flex h-6 w-6 items-center justify-center rounded-md" :style="{ background: `color-mix(in srgb, ${row.color} 13%, transparent)`, color: row.color }">
                  <component :is="row.icon" :size="13" :stroke-width="2" />
                </span>
                <span class="text-[12.5px] font-semibold">{{ row.label }}</span>
                <span class="num ml-auto text-[12px] font-bold">{{ row.count }}</span>
                <span class="num w-9 text-right text-[11px] text-3">{{ row.pct }}%</span>
              </div>
              <div class="h-1.5 overflow-hidden rounded-full" style="background: var(--surface-3)">
                <div class="h-full rounded-full transition-all duration-500" :style="{ width: `${Math.max(row.count ? 4 : 0, row.pct)}%`, background: row.color }" />
              </div>
            </div>
          </div>
          <div class="mt-5 grid grid-cols-3 gap-2">
            <div class="rounded-xl border px-2.5 py-2 text-center" style="border-color: var(--border); background: var(--surface-2)">
              <div class="num text-[17px] font-bold leading-tight" style="color: var(--green)">{{ data.resources.online }}</div>
              <div class="mt-0.5 text-[10.5px] text-3">在线</div>
            </div>
            <div class="rounded-xl border px-2.5 py-2 text-center" style="border-color: var(--border); background: var(--surface-2)">
              <div class="num text-[17px] font-bold leading-tight" style="color: var(--amber)">{{ data.resources.maintenance }}</div>
              <div class="mt-0.5 text-[10.5px] text-3">维护中</div>
            </div>
            <div class="rounded-xl border px-2.5 py-2 text-center" style="border-color: var(--border); background: var(--surface-2)">
              <div class="num text-[17px] font-bold leading-tight" style="color: var(--red)">{{ data.resources.offline }}</div>
              <div class="mt-0.5 text-[10.5px] text-3">离线</div>
            </div>
          </div>
        </div>

        <!-- Quick access resources -->
        <div class="card p-5">
          <div class="section-head">
            <div>
              <div class="panel-title">最近资源</div>
              <div class="mt-0.5 text-[11.5px] text-3">按更新时间排序的快速入口</div>
            </div>
            <RouterLink to="/app/resources" class="inline-flex items-center gap-1 text-[11.5px] font-semibold" style="color: var(--accent-text)">全部 <ArrowRight :size="12" /></RouterLink>
          </div>
          <div v-if="!data.recentResources.length" class="py-8 text-center text-[12.5px] text-2">暂无可访问资源</div>
          <div v-else class="grid gap-1">
            <button
              v-for="r in data.recentResources"
              :key="r.id"
              class="hover-row -mx-1.5 flex items-center gap-3 rounded-xl px-1.5 py-2 text-left"
              @click="router.push(`/app/resources/${r.id}`)"
            >
              <ResourceGlyph :type="r.type" :size="34" />
              <span class="min-w-0 flex-1">
                <span class="flex items-center gap-2">
                  <span class="truncate text-[12.8px] font-bold">{{ r.name }}</span>
                  <span v-if="r.isDemo" class="badge shrink-0" style="height: 17px; font-size: 9.5px; padding: 0 5px">演示</span>
                </span>
                <span class="mt-0.5 flex items-center gap-1 text-[11px] text-3">
                  <span class="truncate">{{ r.sessions.map((s) => s.protocolLabel).join(' · ') || TYPE_META[r.type].label }}</span>
                </span>
              </span>
              <StatusBadge :status="r.status" />
              <ArrowRight :size="13" class="shrink-0 text-3" />
            </button>
          </div>
        </div>

        <!-- Recent audit -->
        <div class="card p-5">
          <div class="section-head">
            <div>
              <div class="panel-title flex items-center gap-2"><ScrollText :size="15" class="text-3" /> 最近活动</div>
              <div class="mt-0.5 text-[11.5px] text-3">{{ isAdmin ? '全工作空间审计动态' : '我的最近操作' }}</div>
            </div>
            <RouterLink v-if="isAdmin" to="/app/audit" class="inline-flex items-center gap-1 text-[11.5px] font-semibold" style="color: var(--accent-text)">日志 <ArrowRight :size="12" /></RouterLink>
          </div>
          <div v-if="!data.recentAudit.length" class="py-8 text-center text-[12.5px] text-2">暂无活动记录</div>
          <div v-else class="grid gap-0.5">
            <div v-for="a in data.recentAudit" :key="a.id" class="flex items-start gap-2.5 py-2">
              <span class="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full" :style="{ background: a.status === 'success' ? 'var(--green)' : a.status === 'failed' ? 'var(--red)' : 'var(--amber)' }" />
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2">
                  <span class="truncate text-[12px] font-bold">{{ actionLabel(a.action) }}</span>
                  <span class="badge shrink-0" :class="`badge-${AUDIT_CATEGORY[a.category]?.tone || 'neutral'}`" style="height: 17px; font-size: 9.5px; padding: 0 5px">{{ AUDIT_CATEGORY[a.category]?.label || a.category }}</span>
                </div>
                <div class="mt-0.5 line-clamp-1 text-[11.5px] text-2">{{ a.detail || a.targetName }}</div>
                <div class="mt-0.5 text-[10.5px] text-3">{{ a.actorName }} · {{ formatRelative(a.createdAt) }}</div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>
