<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  Search, Plus, Pencil, Trash2, Activity, ArrowRight, MoreHorizontal, RefreshCw, Boxes,
  ShieldCheck, Loader2, AlertTriangle, Lock, X, Server, HardDrive, Database, Globe2,
} from 'lucide-vue-next'
import { api } from '@/lib/api'
import { authState } from '@/lib/auth'
import { useToast, toastError } from '@/lib/toast'
import { formatRelative } from '@/lib/format'
import { TYPE_META, CHANNEL_META } from '@/lib/labels'
import type { ResourceDTO, ResourceType, Channel } from '@shared/types'
import ResourceGlyph from '@/components/ResourceGlyph.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import ProtocolBadge from '@/components/ProtocolBadge.vue'
import UiMenu from '@/components/ui/UiMenu.vue'
import UiModal from '@/components/ui/UiModal.vue'
import EmptyState from '@/components/EmptyState.vue'
import ResourceFormModal from '@/components/ResourceFormModal.vue'

const route = useRoute()
const router = useRouter()
const toast = useToast()

const isAdmin = computed(() => authState.user?.role === 'admin')
const all = ref<ResourceDTO[]>([])
const loading = ref(true)
const error = ref('')
const search = ref('')
const typeFilter = ref<'all' | ResourceType>('all')
const statusFilter = ref('all')
const formOpen = ref(false)
const editing = ref<ResourceDTO | null>(null)
const testingId = ref<string | null>(null)
const testResults = reactive<Record<string, { ok: boolean; message: string }>>({})
const deleting = ref<ResourceDTO | null>(null)
const deleteBusy = ref(false)

const typeTabs: { value: 'all' | ResourceType; label: string; icon: any }[] = [
  { value: 'all', label: '全部', icon: Boxes },
  { value: 'server', label: '服务器', icon: Server },
  { value: 'storage', label: '存储池', icon: HardDrive },
  { value: 'database', label: '数据库', icon: Database },
  { value: 'website', label: '网站', icon: Globe2 },
]

const visible = computed(() => (isAdmin.value ? all.value : all.value.filter((r) => r.access.channels.length > 0)))

const counts = computed(() => {
  const base: Record<string, number> = { all: visible.value.length, server: 0, storage: 0, database: 0, website: 0 }
  for (const r of visible.value) base[r.type] = (base[r.type] || 0) + 1
  return base
})

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  return visible.value.filter((r) => {
    if (typeFilter.value !== 'all' && r.type !== typeFilter.value) return false
    if (statusFilter.value !== 'all' && r.status !== statusFilter.value) return false
    if (!q) return true
    return [r.name, r.description, TYPE_META[r.type].label, r.tags.join(' '), r.sessions.map((s) => `${s.protocol} ${s.protocolLabel} ${s.title}`).join(' ')]
      .join(' ')
      .toLowerCase()
      .includes(q)
  })
})

async function load() {
  error.value = ''
  try {
    const data = await api.get<{ resources: ResourceDTO[] }>('/api/resources')
    all.value = data.resources
  } catch (err: any) {
    error.value = err instanceof Error ? err.message : '加载资源失败'
    toastError(err, '加载资源失败')
  } finally {
    loading.value = false
  }
}

function maybeOpenCreate() {
  if (route.query.new === '1' && isAdmin.value) {
    editing.value = null
    formOpen.value = true
    const q = { ...route.query }
    delete q.new
    router.replace({ path: route.path, query: q })
  }
}

onMounted(async () => {
  await load()
  maybeOpenCreate()
})
watch(() => route.query.new, maybeOpenCreate)

function openCreate() {
  editing.value = null
  formOpen.value = true
}
function openEdit(r: ResourceDTO) {
  editing.value = r
  formOpen.value = true
}
function onSaved(saved: ResourceDTO) {
  const i = all.value.findIndex((r) => r.id === saved.id)
  if (i >= 0) all.value[i] = saved
  else all.value.unshift(saved)
}

async function runTest(r: ResourceDTO) {
  if (testingId.value) return
  testingId.value = r.id
  try {
    const res = await api.post<{ status: ResourceDTO['status']; latencyMs: number; message: string }>(`/api/resources/${r.id}/test`)
    testResults[r.id] = { ok: res.status !== 'offline', message: `${res.message} · ${res.latencyMs}ms` }
    const idx = all.value.findIndex((x) => x.id === r.id)
    if (idx >= 0) all.value[idx] = { ...all.value[idx], status: res.status, lastCheckedAt: new Date().toISOString() }
    if (res.status === 'offline') toast.warning(`健康检查未通过：${res.message}`)
    else toast.success(`健康检查通过 · ${res.latencyMs}ms`)
  } catch (err) {
    const msg = err instanceof Error ? err.message : '健康检查失败'
    testResults[r.id] = { ok: false, message: msg }
    toastError(err, '健康检查失败')
  } finally {
    testingId.value = null
  }
}

async function confirmDelete() {
  if (!deleting.value || deleteBusy.value) return
  deleteBusy.value = true
  try {
    await api.del(`/api/resources/${deleting.value.id}`)
    all.value = all.value.filter((r) => r.id !== deleting.value!.id)
    toast.success(`已删除资源「${deleting.value.name}」及其托管凭据与会话数据`)
    deleting.value = null
  } catch (err) {
    toastError(err, '删除资源失败')
  } finally {
    deleteBusy.value = false
  }
}

function open(r: ResourceDTO) {
  if (!r.access.channels.length) {
    toast.warning('你还没有该资源的访问权限，请联系管理员授权')
    return
  }
  router.push(`/app/resources/${r.id}`)
}

function channelSummary(r: ResourceDTO): Channel[] {
  return r.access.channels
}
const channelsOfType: Record<ResourceType, Channel[]> = { server: ['desktop', 'shell', 'files'], storage: ['files'], database: ['sql'], website: ['web'] }

function clearFilters() {
  search.value = ''
  typeFilter.value = 'all'
  statusFilter.value = 'all'
}
</script>

<template>
  <div class="page page-narrow">
    <div class="page-header">
      <div>
        <div class="eyebrow mb-1.5 flex items-center gap-2"><span class="dot" style="background: var(--accent)" /> Resource Catalog</div>
        <h1 class="page-title">资源</h1>
        <p class="page-sub">
          {{ isAdmin ? '管理服务器、存储池、数据库与会话通道' : '已授权给你的资源' }}
        </p>
      </div>
      <div class="flex items-center gap-2">
        <button class="btn" :disabled="loading" @click="load">
          <RefreshCw :size="14" :class="loading ? 'animate-spin' : ''" /> 刷新
        </button>
        <button v-if="isAdmin" class="btn btn-primary" @click="openCreate"><Plus :size="15" /> 新建资源</button>
      </div>
    </div>

    <!-- Toolbar -->
    <div class="mb-5 flex flex-wrap items-center gap-2.5">
      <div class="seg-tabs flex-wrap">
        <button v-for="t in typeTabs" :key="t.value" :class="typeFilter === t.value ? 'on' : ''" @click="typeFilter = t.value">
          <span class="inline-flex items-center gap-1.5">
            <component :is="t.icon" :size="12.5" />
            {{ t.label }}
            <span class="num ml-0.5 text-[10.5px] opacity-60">{{ counts[t.value] || 0 }}</span>
          </span>
        </button>
      </div>
      <div class="input-group min-w-[200px] flex-1 sm:max-w-[300px]">
        <Search :size="14" />
        <input v-model="search" class="input !h-[34px]" placeholder="搜索名称、协议、标签…" />
      </div>
      <select v-model="statusFilter" class="select !h-[34px] !w-[124px]">
        <option value="all">全部状态</option>
        <option value="online">在线</option>
        <option value="maintenance">维护中</option>
        <option value="offline">离线</option>
        <option value="unknown">待检测</option>
      </select>
      <span v-if="!isAdmin" class="badge badge-lime ml-auto"><Lock :size="11" /> 仅显示已授权资源</span>
      <span v-else class="ml-auto text-[11.5px] text-3">共 {{ visible.length }} 个资源 · 显示 {{ filtered.length }} 个</span>
    </div>

    <!-- Loading -->
    <div v-if="loading" class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <div v-for="i in 6" :key="i" class="shimmer h-[188px]" />
    </div>

    <!-- Error -->
    <EmptyState v-else-if="error && !all.length" :icon="AlertTriangle" title="无法加载资源列表" :description="error">
      <button class="btn btn-primary" @click="load"><RefreshCw :size="14" /> 重新加载</button>
    </EmptyState>

    <!-- Empty -->
    <EmptyState
      v-else-if="!filtered.length"
      :icon="Boxes"
      :title="visible.length ? '没有符合筛选条件的资源' : isAdmin ? '还没有任何资源' : '还没有可访问的资源'"
      :description="visible.length ? '请调整筛选条件。' : isAdmin ? '创建第一项资源。' : '请联系管理员授权。'"
    >
      <button v-if="visible.length" class="btn" @click="clearFilters"><X :size="14" /> 清空筛选</button>
      <button v-else-if="isAdmin" class="btn btn-primary" @click="openCreate"><Plus :size="15" /> 新建资源</button>
    </EmptyState>

    <!-- Grid -->
    <div v-else class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <article
        v-for="r in filtered"
        :key="r.id"
        class="card card-hover group relative flex cursor-pointer flex-col overflow-hidden p-4"
        @click="open(r)"
      >
        <!-- top -->
        <div class="flex items-start gap-3">
          <ResourceGlyph :type="r.type" :size="40" />
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <h2 class="truncate text-[14px] font-bold tracking-[-0.01em]">{{ r.name }}</h2>
              <span v-if="r.isDemo" class="badge shrink-0" style="height: 17px; font-size: 9.5px; padding: 0 5px">演示</span>
            </div>
            <div class="mt-0.5 flex items-center gap-1.5 text-[11px] text-3">
              <span>{{ TYPE_META[r.type].label }}</span>
              <span>·</span>
              <span>更新于 {{ formatRelative(r.updatedAt) }}</span>
            </div>
          </div>
          <StatusBadge :status="r.status" />
          <UiMenu v-if="isAdmin" :width="176" @click.stop>
            <template #trigger>
              <button class="btn btn-ghost btn-icon btn-sm -mr-1 -mt-0.5 opacity-60 transition-opacity group-hover:opacity-100" aria-label="资源操作">
                <MoreHorizontal :size="16" />
              </button>
            </template>
            <button class="menu-item" @click="openEdit(r)"><Pencil :size="14" /> 编辑配置</button>
            <button class="menu-item" :disabled="testingId === r.id" @click="runTest(r)">
              <Loader2 v-if="testingId === r.id" :size="14" class="animate-spin" />
              <Activity v-else :size="14" /> 健康检查
            </button>
            <div class="menu-sep" />
            <button class="menu-item danger" @click="deleting = r"><Trash2 :size="14" /> 删除资源</button>
          </UiMenu>
        </div>

        <!-- description -->
        <p class="mt-3 line-clamp-2 min-h-[36px] text-[12.2px] leading-relaxed text-2">
          {{ r.description || '暂无描述' }}
        </p>

        <!-- tags & protocols -->
        <div class="mt-3 flex flex-wrap items-center gap-1.5">
          <ProtocolBadge v-for="s in r.sessions" :key="s.channel + s.protocol" :protocol="s.protocol" :protocol-label="s.protocolLabel" :channel="s.channel" />
        </div>
        <div v-if="r.tags.length" class="mt-2.5 flex flex-wrap gap-1.5">
          <span v-for="t in r.tags.slice(0, 4)" :key="t" class="tag"># {{ t }}</span>
          <span v-if="r.tags.length > 4" class="tag">+{{ r.tags.length - 4 }}</span>
        </div>

        <!-- test result -->
        <div
          v-if="testResults[r.id]"
          class="mt-3 flex items-start gap-1.5 rounded-lg px-2.5 py-2 text-[11px] leading-snug"
          :style="testResults[r.id].ok ? { background: 'var(--green-soft)', color: 'var(--green)' } : { background: 'var(--red-soft)', color: 'var(--red)' }"
        >
          <span class="mt-1 h-1.5 w-1.5 shrink-0 rounded-full" style="background: currentColor" />
          <span class="line-clamp-2">{{ testResults[r.id].message }}</span>
        </div>

        <!-- footer -->
        <div class="mt-4 flex items-center justify-between gap-2 border-t pt-3" style="border-color: var(--border)">
          <div class="flex flex-wrap items-center gap-1.5">
            <template v-if="r.access.channels.length">
              <span
                v-for="c in channelsOfType[r.type]"
                :key="c"
                class="inline-flex h-[22px] items-center gap-1 rounded-md px-1.5 text-[10.5px] font-semibold"
                :style="channelSummary(r).includes(c)
                  ? { background: 'var(--accent-soft)', color: 'var(--accent-text)', border: '1px solid var(--accent-border)' }
                  : { background: 'var(--surface-2)', color: 'var(--text-3)', border: '1px solid var(--border)' }"
                :title="r.access.channels.includes(c) ? `已授权 ${CHANNEL_META[c].label}` : `未授权 ${CHANNEL_META[c].label}`"
              >
                <Lock v-if="!r.access.channels.includes(c)" :size="10" />
                {{ CHANNEL_META[c].short }}
              </span>
            </template>
            <span v-else class="badge" style="height: 22px"><Lock :size="11" /> 未授权</span>
          </div>
          <span class="inline-flex items-center gap-1 text-[11.5px] font-bold transition-transform group-hover:translate-x-0.5" :style="{ color: r.access.channels.length ? 'var(--accent-text)' : 'var(--text-3)' }">
            {{ isAdmin ? '管理' : '打开' }} <ArrowRight :size="13" />
          </span>
        </div>
      </article>
    </div>

    <!-- Create / Edit modal -->
    <ResourceFormModal v-model:open="formOpen" :resource="editing" @saved="onSaved" />

    <!-- Delete confirm -->
    <UiModal :open="!!deleting" title="删除资源" size="sm" :close-on-backdrop="!deleteBusy" @update:open="deleting = null">
      <template v-if="deleting">
        <div class="flex items-start gap-3 rounded-xl border p-3.5" style="border-color: color-mix(in srgb, var(--red) 26%, transparent); background: var(--red-soft)">
          <AlertTriangle :size="18" class="mt-0.5 shrink-0" style="color: var(--red)" />
          <div class="text-[12.5px] leading-relaxed" style="color: var(--text)">
            确定删除资源 <span class="font-bold">{{ deleting.name }}</span> 吗？此操作不可撤销，将同时清除：
          </div>
        </div>
        <ul class="mt-3 grid gap-1.5 pl-1 text-[12.2px] leading-relaxed text-2">
          <li class="flex items-start gap-2"><span class="mt-1.5 h-1 w-1 shrink-0 rounded-full" style="background: var(--text-3)" /> 保险库中托管的全部会话凭据（密码与私钥）</li>
          <li class="flex items-start gap-2"><span class="mt-1.5 h-1 w-1 shrink-0 rounded-full" style="background: var(--text-3)" /> 该资源的成员与分组授权记录</li>
          <li class="flex items-start gap-2"><span class="mt-1.5 h-1 w-1 shrink-0 rounded-full" style="background: var(--text-3)" /> 配置与连接信息，以及进行中的活跃会话</li>
          <li v-if="deleting.isDemo" class="flex items-start gap-2"><span class="mt-1.5 h-1 w-1 shrink-0 rounded-full" style="background: var(--text-3)" /> 演示文件系统中的示例文件</li>
        </ul>
      </template>
      <template #footer>
        <button class="btn" :disabled="deleteBusy" @click="deleting = null">取消</button>
        <button class="btn btn-danger" :disabled="deleteBusy" @click="confirmDelete">
          <Loader2 v-if="deleteBusy" :size="14" class="animate-spin" />
          <Trash2 v-else :size="14" /> {{ deleteBusy ? '正在删除…' : '确认删除' }}
        </button>
      </template>
    </UiModal>
  </div>
</template>
