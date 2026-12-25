<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  ShieldCheck, Search, RefreshCw, Boxes, UsersRound, UserRound, Lock, ArrowRight, AlertTriangle,
  Layers, CircleDot, ShieldAlert, KeyRound, Info, ChevronRight,
} from 'lucide-vue-next'
import { api } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { formatRelative } from '@/lib/format'
import { TYPE_META } from '@/lib/labels'
import type { GrantDTO, ResourceDTO } from '@shared/types'
import ResourceGlyph from '@/components/ResourceGlyph.vue'
import ResourceGrantsPanel from '@/components/ResourceGrantsPanel.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import EmptyState from '@/components/EmptyState.vue'

const resources = ref<ResourceDTO[]>([])
const grants = ref<GrantDTO[]>([])
const loading = ref(true)
const error = ref('')
const search = ref('')
const selectedId = ref('')

async function load() {
  loading.value = true
  error.value = ''
  try {
    const [r, g] = await Promise.all([
      api.get<{ resources: ResourceDTO[] }>('/api/resources'),
      api.get<{ grants: GrantDTO[] }>('/api/access/grants'),
    ])
    resources.value = r.resources
    grants.value = g.grants
    if (!selectedId.value || !resources.value.some((x) => x.id === selectedId.value)) {
      selectedId.value = resources.value[0]?.id || ''
    }
  } catch (err: any) {
    error.value = err instanceof Error ? err.message : '加载访问控制数据失败'
    toastError(err, '加载访问控制数据失败')
  } finally {
    loading.value = false
  }
}

onMounted(load)

const filteredResources = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return resources.value
  return resources.value.filter((r) => [r.name, TYPE_META[r.type].label, r.tags.join(' ')].join(' ').toLowerCase().includes(q))
})

const grantCountByResource = computed(() => {
  const map: Record<string, { total: number; users: number; groups: number; channels: number }> = {}
  for (const g of grants.value) {
    if (!map[g.resourceId]) map[g.resourceId] = { total: 0, users: 0, groups: 0, channels: 0 }
    map[g.resourceId].total += 1
    if (g.subjectType === 'user') map[g.resourceId].users += 1
    else map[g.resourceId].groups += 1
    map[g.resourceId].channels += g.channels.length
  }
  return map
})

const selected = computed(() => resources.value.find((r) => r.id === selectedId.value) || null)

const stats = computed(() => {
  const userGrants = grants.value.filter((g) => g.subjectType === 'user').length
  const groupGrants = grants.value.filter((g) => g.subjectType === 'group').length
  const covered = new Set(grants.value.map((g) => g.resourceId)).size
  return {
    resources: resources.value.length,
    covered,
    grants: grants.value.length,
    userGrants,
    groupGrants,
    uncovered: resources.value.length - covered,
  }
})

async function refreshGrants() {
  try {
    const g = await api.get<{ grants: GrantDTO[] }>('/api/access/grants')
    grants.value = g.grants
  } catch {
    /* keep previous */
  }
}

function recentGrants(): GrantDTO[] {
  return [...grants.value].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 5)
}
</script>

<template>
  <div class="page page-narrow">
    <div class="page-header">
      <div>
        <div class="eyebrow mb-1.5 flex items-center gap-2"><span class="dot" style="background: var(--accent)" /> Access Control</div>
        <h1 class="page-title">访问控制</h1>
        <p class="page-sub">按成员或分组授权资源通道；权限为直接授权与分组授权的并集。</p>
      </div>
      <div class="flex items-center gap-2">
        <button class="btn" :disabled="loading" @click="load"><RefreshCw :size="14" :class="loading ? 'animate-spin' : ''" /> 刷新</button>
      </div>
    </div>

    <!-- summary -->
    <div class="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <div class="card flex items-center gap-3 p-4">
        <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style="background: var(--accent-soft); color: var(--accent-text)"><ShieldCheck :size="18" /></span>
        <div class="min-w-0">
          <div class="num text-[22px] font-[780] leading-none">{{ stats.covered }} <span class="text-[13px] font-semibold text-3">/ {{ stats.resources }}</span></div>
          <div class="mt-1 truncate text-[11.5px] text-2">已开放授权的资源</div>
        </div>
      </div>
      <div class="card flex items-center gap-3 p-4">
        <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style="background: var(--violet-soft); color: var(--violet)"><UsersRound :size="18" /></span>
        <div class="min-w-0">
          <div class="num text-[22px] font-[780] leading-none">{{ stats.groupGrants }}</div>
          <div class="mt-1 truncate text-[11.5px] text-2">分组授权条目</div>
        </div>
      </div>
      <div class="card flex items-center gap-3 p-4">
        <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style="background: var(--blue-soft); color: var(--blue)"><UserRound :size="18" /></span>
        <div class="min-w-0">
          <div class="num text-[22px] font-[780] leading-none">{{ stats.userGrants }}</div>
          <div class="mt-1 truncate text-[11.5px] text-2">成员直接授权条目</div>
        </div>
      </div>
      <div class="card flex items-center gap-3 p-4">
        <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" :style="stats.uncovered ? { background: 'var(--amber-soft)', color: 'var(--amber)' } : { background: 'var(--green-soft)', color: 'var(--green)' }"><Lock :size="18" /></span>
        <div class="min-w-0">
          <div class="num text-[22px] font-[780] leading-none">{{ stats.uncovered }}</div>
          <div class="mt-1 truncate text-[11.5px] text-2">仅管理员可访问的资源</div>
        </div>
      </div>
    </div>

    <div v-if="loading && !resources.length" class="grid gap-4 lg:grid-cols-[340px_1fr]">
      <div class="shimmer h-[420px]" />
      <div class="shimmer h-[420px]" />
    </div>

    <div v-else-if="error && !resources.length" class="card">
      <EmptyState :icon="AlertTriangle" title="无法加载访问控制数据" :description="error">
        <button class="btn btn-primary" @click="load"><RefreshCw :size="14" /> 重试</button>
      </EmptyState>
    </div>

    <div v-else class="grid items-start gap-4 lg:grid-cols-[330px_minmax(0,1fr)]">
      <!-- resource list -->
      <aside class="card overflow-hidden lg:sticky lg:top-4">
        <div class="border-b p-3.5" style="border-color: var(--border)">
          <div class="mb-2.5 flex items-center justify-between">
            <div class="panel-title flex items-center gap-2"><Boxes :size="15" style="color: var(--accent-text)" /> 资源</div>
            <span class="text-[11px] text-3">{{ filteredResources.length }} / {{ resources.length }}</span>
          </div>
          <div class="input-group">
            <Search :size="13" />
            <input v-model="search" class="input !h-[34px] !text-[12px]" placeholder="搜索资源名称或类型…" />
          </div>
        </div>
        <div class="max-h-[560px] overflow-y-auto p-2">
          <div v-if="!filteredResources.length" class="px-3 py-8 text-center text-[12px] text-2">没有匹配的资源</div>
          <button
            v-for="r in filteredResources"
            :key="r.id"
            class="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-left transition-colors"
            :style="selectedId === r.id ? { background: 'var(--accent-soft)' } : {}"
            @click="selectedId = r.id"
          >
            <ResourceGlyph :type="r.type" :size="32" />
            <span class="min-w-0 flex-1">
              <span class="flex items-center gap-1.5">
                <span class="truncate text-[12.8px] font-bold">{{ r.name }}</span>
              </span>
              <span class="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-3">
                <span>{{ TYPE_META[r.type].label }}</span>
                <span>·</span>
                <span v-if="grantCountByResource[r.id]" class="inline-flex items-center gap-1" :style="{ color: selectedId === r.id ? 'var(--accent-text)' : 'var(--text-3)' }">
                  <ShieldCheck :size="10" /> {{ grantCountByResource[r.id].total }} 条授权
                </span>
                <span v-else class="inline-flex items-center gap-1"><Lock :size="10" /> 仅管理员</span>
              </span>
            </span>
            <ChevronRight v-if="selectedId === r.id" :size="14" style="color: var(--accent-text)" />
          </button>
        </div>
        <div class="border-t px-3.5 py-3 text-[10.5px] leading-relaxed text-3" style="border-color: var(--border); background: var(--surface-2)">
          <span class="inline-flex items-start gap-1.5"><Info :size="12" class="mt-0.5 shrink-0" /> 授权可细化到单个会话通道。</span>
        </div>
      </aside>

      <!-- right detail -->
      <div class="grid min-w-0 gap-4">
        <template v-if="selected">
          <!-- selected resource header -->
          <div class="card flex flex-wrap items-center gap-3 p-4">
            <ResourceGlyph :type="selected.type" :size="40" />
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <h2 class="truncate text-[15px] font-bold tracking-[-0.015em]">{{ selected.name }}</h2>
                <StatusBadge :status="selected.status" />
                <span class="badge" :class="`badge-${TYPE_META[selected.type].tone}`">{{ TYPE_META[selected.type].label }}</span>
              </div>
              <div class="mt-0.5 line-clamp-1 text-[11.5px] text-2">{{ selected.description || '暂无描述' }}</div>
            </div>
            <div class="flex items-center gap-2">
              <span class="badge" style="background: var(--surface-2)"><Layers :size="11" /> 支持通道：{{ selected.sessions.map((s) => s.protocolLabel).join(' / ') }}</span>
              <RouterLink :to="`/app/resources/${selected.id}`" class="btn btn-sm">资源详情 <ArrowRight :size="12" /></RouterLink>
            </div>
          </div>

          <!-- grants editor -->
          <ResourceGrantsPanel :key="selected.id" :resource-id="selected.id" :resource-type="selected.type" @update="refreshGrants" />
        </template>

        <!-- recent grants across workspace -->
        <div class="card p-5">
          <div class="section-head">
            <div>
              <div class="panel-title flex items-center gap-2"><KeyRound :size="15" class="text-3" /> 最近授权动态</div>
              <div class="mt-0.5 text-[11.5px] text-3">全工作空间最新的 5 条授权记录</div>
            </div>
          </div>
          <div v-if="!grants.length" class="py-6 text-center text-[12.5px] text-2">还没有任何授权记录</div>
          <div v-else class="grid gap-1">
            <button
              v-for="g in recentGrants()"
              :key="g.id"
              class="hover-row -mx-2 flex flex-wrap items-center gap-2.5 rounded-xl px-2 py-2.5 text-left"
              @click="selectedId = g.resourceId"
            >
              <ResourceGlyph :type="g.resourceType" :size="30" />
              <span class="min-w-0 flex-1">
                <span class="flex flex-wrap items-center gap-1.5 text-[12.5px]">
                  <span class="font-bold">{{ g.subjectName }}</span>
                  <span class="badge" :class="g.subjectType === 'group' ? 'badge-violet' : 'badge-blue'" style="height: 18px; font-size: 9.5px">{{ g.subjectType === 'group' ? '分组' : '成员' }}</span>
                  <span class="text-3">→</span>
                  <span class="font-semibold">{{ g.resourceName }}</span>
                </span>
                <span class="mt-0.5 flex flex-wrap items-center gap-1 text-[10.5px] text-3">
                  <span v-for="c in g.channels" :key="c" class="rounded px-1.5 py-0.5" style="background: var(--surface-2); border: 1px solid var(--border)">{{ c }}</span>
                  <span class="ml-1">{{ formatRelative(g.createdAt) }} · 由 {{ g.createdByName }}</span>
                </span>
              </span>
              <ChevronRight :size="13" class="shrink-0 text-3" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
