<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ScrollText, Search, RefreshCw, Download, ChevronLeft, ChevronRight, AlertTriangle,
  ShieldAlert, CheckCircle2, XCircle, UserRound, Info, Filter, Clock3, RotateCw,
} from 'lucide-vue-next'
import { api, triggerBlobDownload } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { formatDateTime, formatRelative } from '@/lib/format'
import { AUDIT_CATEGORY, AUDIT_STATUS, actionLabel, type Tone } from '@/lib/labels'
import type { AuditDTO, UserDTO } from '@shared/types'
import UserAvatar from '@/components/UserAvatar.vue'
import EmptyState from '@/components/EmptyState.vue'

const items = ref<AuditDTO[]>([])
const total = ref(0)
const actors = ref<UserDTO[]>([])
const loading = ref(true)
const error = ref('')

const category = ref('')
const status = ref('')
const actor = ref('')
const search = ref('')
const limit = ref(60)
const offset = ref(0)

const CATEGORY_KEYS = ['auth', 'resource', 'access', 'session', 'vault', 'system'] as const
const STATUS_KEYS = ['success', 'failed', 'denied'] as const

let reqSeq = 0
let searchTimer: number | undefined

async function load(opts: { silent?: boolean } = {}) {
  if (!opts.silent) loading.value = true
  error.value = ''
  const seq = ++reqSeq
  try {
    const qs = new URLSearchParams()
    if (category.value) qs.set('category', category.value)
    if (status.value) qs.set('status', status.value)
    if (actor.value) qs.set('actor', actor.value)
    if (search.value.trim()) qs.set('search', search.value.trim())
    qs.set('limit', String(limit.value))
    qs.set('offset', String(offset.value))
    const res = await api.get<{ items: AuditDTO[]; total: number; limit: number; offset: number }>(`/api/audit?${qs.toString()}`)
    if (seq !== reqSeq) return
    items.value = res.items
    total.value = res.total
    // 若当前页越界（例如删除筛选后），回到最后一页
    if (!res.items.length && res.total > 0 && offset.value > 0) {
      offset.value = Math.max(0, Math.floor((res.total - 1) / limit.value) * limit.value)
    }
  } catch (err: any) {
    if (seq !== reqSeq) return
    error.value = err instanceof Error ? err.message : '加载审计日志失败'
    toastError(err, '加载审计日志失败')
  } finally {
    if (seq === reqSeq) loading.value = false
  }
}

async function loadActors() {
  try {
    const res = await api.get<{ users: UserDTO[] }>('/api/users')
    actors.value = res.users
  } catch {
    /* 操作者筛选为增强项，加载失败不影响日志查看 */
  }
}

onMounted(() => {
  load()
  loadActors()
})

onBeforeUnmount(() => {
  if (searchTimer) window.clearTimeout(searchTimer)
})

watch([category, status, actor, limit], () => {
  offset.value = 0
  load()
})

watch(search, () => {
  if (searchTimer) window.clearTimeout(searchTimer)
  searchTimer = window.setTimeout(() => {
    offset.value = 0
    load()
  }, 280)
})

const hasFilters = computed(() => !!(category.value || status.value || actor.value || search.value.trim()))

function resetFilters() {
  category.value = ''
  status.value = ''
  actor.value = ''
  search.value = ''
  offset.value = 0
  load()
}

function setCategory(c: string) {
  category.value = c
}

const pageStats = computed(() => {
  const success = items.value.filter((i) => i.status === 'success').length
  const failed = items.value.filter((i) => i.status === 'failed').length
  const denied = items.value.filter((i) => i.status === 'denied').length
  return { success, failed, denied }
})

const rangeStart = computed(() => (total.value === 0 ? 0 : offset.value + 1))
const rangeEnd = computed(() => Math.min(offset.value + items.value.length, total.value))
const totalPages = computed(() => Math.max(1, Math.ceil(total.value / limit.value)))
const currentPage = computed(() => Math.min(totalPages.value, Math.floor(offset.value / limit.value) + 1))

function goPage(p: number) {
  const clamped = Math.min(totalPages.value, Math.max(1, p))
  offset.value = (clamped - 1) * limit.value
  load()
}

function pageNumbers(): (number | '…')[] {
  const tp = totalPages.value
  const cur = currentPage.value
  if (tp <= 7) return Array.from({ length: tp }, (_, i) => i + 1)
  const out: (number | '…')[] = [1]
  const start = Math.max(2, cur - 1)
  const end = Math.min(tp - 1, cur + 1)
  if (start > 2) out.push('…')
  for (let i = start; i <= end; i++) out.push(i)
  if (end < tp - 1) out.push('…')
  out.push(tp)
  return out
}

function toneClass(tone: Tone | undefined): string {
  if (!tone || tone === 'neutral') return ''
  return `badge-${tone}`
}

function catMeta(c: string): { label: string; tone: Tone } {
  return AUDIT_CATEGORY[c] || { label: c || '其他', tone: 'neutral' }
}

function statusMeta(s: string): { label: string; tone: Tone } {
  return AUDIT_STATUS[s] || { label: s || '未知', tone: 'neutral' }
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v)
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function exportCsv() {
  if (!items.value.length) return
  const header = ['时间', '操作者', '动作', '动作标识', '分类', '对象类型', '对象', '详情', '状态', '来源 IP']
  const rows = items.value.map((i) => [
    i.createdAt,
    i.actorName,
    actionLabel(i.action),
    i.action,
    catMeta(i.category).label,
    i.targetType,
    i.targetName,
    i.detail,
    statusMeta(i.status).label,
    i.ip,
  ])
  const csv = '\ufeff' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
  triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `jump-audit-${stamp}.csv`)
}
</script>

<template>
  <div class="page page-narrow">
    <div class="page-header">
      <div>
        <div class="eyebrow mb-1.5 flex items-center gap-2"><span class="dot" style="background: var(--accent)" /> Audit Trail</div>
        <h1 class="page-title">审计日志</h1>
        <p class="page-sub">登录、资源、授权、会话与凭据操作记录，只追加不修改。</p>
      </div>
      <div class="flex items-center gap-2">
        <button class="btn" :disabled="!items.length" title="导出当前页记录为 CSV" @click="exportCsv"><Download :size="14" /> 导出本页</button>
        <button class="btn" :disabled="loading" @click="load()"><RefreshCw :size="14" :class="loading ? 'animate-spin' : ''" /> 刷新</button>
      </div>
    </div>

    <!-- stats -->
    <div class="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <div class="card flex items-center gap-3 p-4">
        <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style="background: var(--accent-soft); color: var(--accent-text)"><ScrollText :size="18" /></span>
        <div class="min-w-0">
          <div class="num text-[22px] font-[780] leading-none">{{ total }}</div>
          <div class="mt-1 truncate text-[11.5px] text-2">匹配筛选条件的日志</div>
        </div>
      </div>
      <div class="card flex items-center gap-3 p-4">
        <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style="background: var(--green-soft); color: var(--green)"><CheckCircle2 :size="18" /></span>
        <div class="min-w-0">
          <div class="num text-[22px] font-[780] leading-none">{{ pageStats.success }}</div>
          <div class="mt-1 truncate text-[11.5px] text-2">本页成功操作</div>
        </div>
      </div>
      <div class="card flex items-center gap-3 p-4">
        <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style="background: var(--red-soft); color: var(--red)"><XCircle :size="18" /></span>
        <div class="min-w-0">
          <div class="num text-[22px] font-[780] leading-none">{{ pageStats.failed }}</div>
          <div class="mt-1 truncate text-[11.5px] text-2">本页失败操作</div>
        </div>
      </div>
      <div class="card flex items-center gap-3 p-4">
        <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style="background: var(--amber-soft); color: var(--amber)"><ShieldAlert :size="18" /></span>
        <div class="min-w-0">
          <div class="num text-[22px] font-[780] leading-none">{{ pageStats.denied }}</div>
          <div class="mt-1 truncate text-[11.5px] text-2">本页越权访问拦截</div>
        </div>
      </div>
    </div>

    <!-- toolbar -->
    <div class="mb-4 grid gap-2.5">
      <div class="flex flex-wrap items-center gap-2.5">
        <div class="seg-tabs flex-wrap">
          <button :class="category === '' ? 'on' : ''" @click="setCategory('')">全部分类</button>
          <button v-for="c in CATEGORY_KEYS" :key="c" :class="category === c ? 'on' : ''" @click="setCategory(c)">{{ catMeta(c).label }}</button>
        </div>
        <div class="seg-tabs">
          <button :class="status === '' ? 'on' : ''" @click="status = ''">全部状态</button>
          <button v-for="s in STATUS_KEYS" :key="s" :class="status === s ? 'on' : ''" @click="status = s">{{ statusMeta(s).label }}</button>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2.5">
        <div class="input-group min-w-[200px] flex-1 sm:max-w-[320px]">
          <Search :size="14" />
          <input v-model="search" class="input !h-[34px]" placeholder="搜索操作者、动作、对象或详情…" />
        </div>
        <div class="relative">
          <UserRound :size="13" class="pointer-events-none absolute left-3 top-1/2 z-[1] -translate-y-1/2 text-3" />
          <select v-model="actor" class="select !h-[34px] !pl-8 !text-[12px]" style="min-width: 168px" aria-label="按操作者筛选">
            <option value="">全部操作者</option>
            <option v-for="u in actors" :key="u.id" :value="u.id">{{ u.name }}</option>
          </select>
        </div>
        <div class="relative">
          <Filter :size="13" class="pointer-events-none absolute left-3 top-1/2 z-[1] -translate-y-1/2 text-3" />
          <select v-model.number="limit" class="select !h-[34px] !pl-8 !text-[12px]" aria-label="每页条数">
            <option :value="30">每页 30 条</option>
            <option :value="60">每页 60 条</option>
            <option :value="100">每页 100 条</option>
            <option :value="200">每页 200 条</option>
          </select>
        </div>
        <button v-if="hasFilters" class="btn btn-ghost btn-sm" @click="resetFilters"><RotateCw :size="12" /> 清除筛选</button>
        <span class="ml-auto hidden items-center gap-1.5 text-[11px] text-3 sm:inline-flex"><Clock3 :size="12" /> 实时查询 · 最新记录优先</span>
      </div>
    </div>

    <!-- loading -->
    <div v-if="loading && !items.length" class="card overflow-hidden p-4">
      <div class="grid gap-2">
        <div v-for="i in 8" :key="i" class="shimmer h-[48px]" />
      </div>
    </div>

    <div v-else-if="error && !items.length" class="card">
      <EmptyState :icon="AlertTriangle" title="无法加载审计日志" :description="error">
        <button class="btn btn-primary" @click="load()"><RefreshCw :size="14" /> 重试</button>
      </EmptyState>
    </div>

    <div v-else-if="!items.length" class="card">
      <EmptyState
        :icon="ScrollText"
        :title="hasFilters || total ? '没有符合筛选条件的日志' : '还没有审计记录'"
        :description="hasFilters ? '请调整筛选条件。' : '暂无审计记录。'"
      >
        <button v-if="hasFilters" class="btn btn-primary" @click="resetFilters"><RotateCw :size="14" /> 清除筛选条件</button>
        <button v-else class="btn btn-primary" @click="load()"><RefreshCw :size="14" /> 刷新</button>
      </EmptyState>
    </div>

    <!-- table -->
    <div v-else class="card overflow-hidden">
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>时间</th>
              <th>操作者</th>
              <th>操作</th>
              <th>分类</th>
              <th>对象</th>
              <th class="hidden xl:table-cell">详情</th>
              <th class="hidden lg:table-cell">来源 IP</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in items" :key="a.id">
              <td class="whitespace-nowrap">
                <div class="num text-[12px] font-semibold">{{ formatDateTime(a.createdAt) }}</div>
                <div class="text-[10.5px] text-3">{{ formatRelative(a.createdAt) }}</div>
              </td>
              <td>
                <div class="flex min-w-0 items-center gap-2">
                  <UserAvatar :name="a.actorName || '系统'" :size="26" />
                  <span class="max-w-[120px] truncate text-[12.5px] font-semibold">{{ a.actorName || '系统' }}</span>
                </div>
              </td>
              <td>
                <div class="text-[12.5px] font-semibold">{{ actionLabel(a.action) }}</div>
                <div class="mono max-w-[180px] truncate text-[10px] text-3" :title="a.action">{{ a.action }}</div>
              </td>
              <td>
                <span class="badge" :class="toneClass(catMeta(a.category).tone)" style="height: 20px; font-size: 10.5px">{{ catMeta(a.category).label }}</span>
              </td>
              <td>
                <div class="max-w-[180px] truncate text-[12px] font-semibold" :title="a.targetName">{{ a.targetName || '—' }}</div>
                <div class="text-[10.5px] text-3">{{ a.targetType || '—' }}</div>
              </td>
              <td class="hidden xl:table-cell">
                <div class="max-w-[300px] truncate text-[11.5px] text-2" :title="a.detail">{{ a.detail || '—' }}</div>
              </td>
              <td class="hidden lg:table-cell">
                <span class="mono text-[11px] text-2">{{ a.ip || '—' }}</span>
              </td>
              <td>
                <span class="badge" :class="toneClass(statusMeta(a.status).tone)" style="height: 20px; font-size: 10.5px">
                  <span class="dot" /> {{ statusMeta(a.status).label }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- pagination -->
      <div class="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3" style="border-color: var(--border); background: var(--surface-2)">
        <div class="text-[11.5px] text-3">
          显示第 <span class="num font-semibold" style="color: var(--text)">{{ rangeStart }}–{{ rangeEnd }}</span> 条，共
          <span class="num font-semibold" style="color: var(--text)">{{ total }}</span> 条
          <span v-if="loading" class="ml-1.5 inline-flex items-center gap-1"><RefreshCw :size="11" class="animate-spin" /> 加载中…</span>
        </div>
        <div class="flex items-center gap-1">
          <button class="btn btn-ghost btn-icon btn-sm" :disabled="currentPage <= 1 || loading" title="上一页" @click="goPage(currentPage - 1)">
            <ChevronLeft :size="14" />
          </button>
          <template v-for="(p, idx) in pageNumbers()" :key="`${p}-${idx}`">
            <span v-if="p === '…'" class="px-1.5 text-[12px] text-3">…</span>
            <button
              v-else
              class="btn btn-icon btn-sm num"
              :class="p === currentPage ? 'btn-primary' : 'btn-ghost'"
              :disabled="loading"
              @click="goPage(p as number)"
            >
              {{ p }}
            </button>
          </template>
          <button class="btn btn-ghost btn-icon btn-sm" :disabled="currentPage >= totalPages || loading" title="下一页" @click="goPage(currentPage + 1)">
            <ChevronRight :size="14" />
          </button>
        </div>
      </div>
    </div>

    <div class="mt-3 flex items-start gap-1.5 text-[10.5px] leading-relaxed text-3">
      <Info :size="12" class="mt-0.5 shrink-0" />
      <span>导出 CSV 仅包含当前页数据。</span>
    </div>
  </div>
</template>
