<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  UsersRound, Plus, Pencil, Trash2, UserCog, MoreHorizontal, RefreshCw, Search, Check, Loader2,
  AlertCircle, AlertTriangle, ShieldCheck, Layers, UserMinus, UserPlus, Info, UserCheck,
} from 'lucide-vue-next'
import UiModal from '@/components/ui/UiModal.vue'
import UiMenu from '@/components/ui/UiMenu.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import EmptyState from '@/components/EmptyState.vue'
import { api } from '@/lib/api'
import { toastError, useToast } from '@/lib/toast'
import { formatRelative } from '@/lib/format'
import { GROUP_COLORS } from '@/lib/labels'
import type { GroupDTO, UserDTO } from '@shared/types'

const router = useRouter()
const toast = useToast()

const groups = ref<GroupDTO[]>([])
const users = ref<UserDTO[]>([])
const loading = ref(true)
const error = ref('')
const search = ref('')

async function load(opts: { silent?: boolean } = {}) {
  if (!opts.silent) loading.value = true
  error.value = ''
  try {
    const [g, u] = await Promise.all([
      api.get<{ groups: GroupDTO[] }>('/api/groups'),
      api.get<{ users: UserDTO[] }>('/api/users'),
    ])
    groups.value = g.groups
    users.value = u.users
  } catch (err: any) {
    error.value = err instanceof Error ? err.message : '加载分组失败'
    if (!opts.silent) toastError(err, '加载分组失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

function groupColor(color?: string): string {
  return GROUP_COLORS[color || ''] || 'var(--accent)'
}

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return groups.value
  return groups.value.filter((g) => [g.name, g.description, g.members.map((m) => m.name).join(' ')].join(' ').toLowerCase().includes(q))
})

const colorKeys = Object.keys(GROUP_COLORS)
const colorNames: Record<string, string> = { lime: '青柠', cyan: '青蓝', amber: '琥珀', violet: '紫罗兰', rose: '玫瑰', blue: '靛蓝', orange: '橙', teal: '青绿' }

// ---------------- Create / edit group ----------------
const formOpen = ref(false)
const editing = ref<GroupDTO | null>(null)
const formBusy = ref(false)
const formError = ref('')
const form = reactive({ name: '', description: '', color: 'lime' })

function openCreate() {
  editing.value = null
  form.name = ''
  form.description = ''
  form.color = colorKeys[groups.value.length % colorKeys.length] || 'lime'
  formError.value = ''
  formOpen.value = true
}
function openEdit(g: GroupDTO) {
  editing.value = g
  form.name = g.name
  form.description = g.description
  form.color = g.color
  formError.value = ''
  formOpen.value = true
}

async function saveGroup() {
  if (formBusy.value) return
  formError.value = ''
  const name = form.name.trim()
  if (!name) {
    formError.value = '请输入分组名称'
    return
  }
  if (name.length > 30) {
    formError.value = '分组名称不能超过 30 个字符'
    return
  }
  formBusy.value = true
  try {
    const body = { name, description: form.description.trim(), color: form.color }
    if (editing.value) {
      const res = await api.patch<{ group: GroupDTO }>(`/api/groups/${editing.value.id}`, body)
      const i = groups.value.findIndex((g) => g.id === editing.value!.id)
      if (i >= 0) groups.value[i] = res.group
      toast.success('分组信息已更新')
    } else {
      const res = await api.post<{ group: GroupDTO }>('/api/groups', body)
      groups.value.push(res.group)
      toast.success(`已创建分组「${name}」`)
    }
    formOpen.value = false
    await load({ silent: true })
  } catch (err: any) {
    formError.value = err instanceof Error ? err.message : '保存分组失败'
  } finally {
    formBusy.value = false
  }
}

// ---------------- Members modal ----------------
const membersOpen = ref(false)
const membersTarget = ref<GroupDTO | null>(null)
const selectedIds = ref<string[]>([])
const memberSearch = ref('')
const membersBusy = ref(false)
const membersError = ref('')

function openMembers(g: GroupDTO) {
  membersTarget.value = g
  selectedIds.value = g.members.map((m) => m.id)
  memberSearch.value = ''
  membersError.value = ''
  membersOpen.value = true
}

const filteredUsers = computed(() => {
  const q = memberSearch.value.trim().toLowerCase()
  const list = [...users.value].sort((a, b) => Number(selectedIds.value.includes(b.id)) - Number(selectedIds.value.includes(a.id)) || a.name.localeCompare(b.name, 'zh-CN'))
  if (!q) return list
  return list.filter((u) => [u.name, u.email, u.title].join(' ').toLowerCase().includes(q))
})

function toggleMember(id: string) {
  if (selectedIds.value.includes(id)) selectedIds.value = selectedIds.value.filter((x) => x !== id)
  else selectedIds.value = [...selectedIds.value, id]
}

async function saveMembers() {
  if (!membersTarget.value || membersBusy.value) return
  membersBusy.value = true
  membersError.value = ''
  try {
    const res = await api.put<{ group: GroupDTO }>(`/api/groups/${membersTarget.value.id}/members`, { userIds: selectedIds.value })
    const i = groups.value.findIndex((g) => g.id === res.group.id)
    if (i >= 0) groups.value[i] = res.group
    membersOpen.value = false
    toast.success(`「${res.group.name}」的成员已更新`)
    await load({ silent: true })
  } catch (err: any) {
    membersError.value = err instanceof Error ? err.message : '保存成员失败'
  } finally {
    membersBusy.value = false
  }
}

// ---------------- Delete ----------------
const deleteTarget = ref<GroupDTO | null>(null)
const deleting = ref(false)

async function confirmDelete() {
  if (!deleteTarget.value || deleting.value) return
  deleting.value = true
  try {
    await api.del(`/api/groups/${deleteTarget.value.id}`)
    const name = deleteTarget.value.name
    groups.value = groups.value.filter((g) => g.id !== deleteTarget.value!.id)
    deleteTarget.value = null
    toast.success(`已删除分组「${name}」及其关联授权`)
    await load({ silent: true })
  } catch (err) {
    toastError(err, '删除分组失败')
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <div class="page page-narrow">
    <div class="page-header">
      <div>
        <div class="eyebrow mb-1.5 flex items-center gap-2"><span class="dot" style="background: var(--accent)" /> Groups</div>
        <h1 class="page-title">分组</h1>
        <p class="page-sub">按职责分组并授权资源。</p>
      </div>
      <div class="flex items-center gap-2">
        <button class="btn" :disabled="loading" @click="load()"><RefreshCw :size="14" :class="loading ? 'animate-spin' : ''" /> 刷新</button>
        <button class="btn btn-primary" @click="openCreate"><Plus :size="15" /> 新建分组</button>
      </div>
    </div>

    <div class="mb-5 flex flex-wrap items-center gap-2.5">
      <div class="input-group min-w-[220px] max-w-[320px] flex-1">
        <Search :size="14" />
        <input v-model="search" class="input !h-[34px]" placeholder="搜索分组名称、描述或成员…" />
      </div>
      <span class="text-[11.5px] text-3">共 {{ groups.length }} 个分组 · {{ users.length }} 位成员</span>
      <div class="ml-auto flex items-start gap-2 rounded-xl border px-3 py-2 text-[11.5px] leading-relaxed text-2" style="border-color: var(--border); background: var(--surface)">
        <Info :size="13" class="mt-0.5 shrink-0 text-3" />
        <span class="max-w-[420px]">分组授权对组内全部成员生效。</span>
      </div>
    </div>

    <div v-if="loading && !groups.length" class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <div v-for="i in 3" :key="i" class="shimmer h-[210px]" />
    </div>

    <div v-else-if="error && !groups.length" class="card">
      <EmptyState :icon="AlertTriangle" title="无法加载分组" :description="error">
        <button class="btn btn-primary" @click="load()"><RefreshCw :size="14" /> 重试</button>
      </EmptyState>
    </div>

    <div v-else-if="!filtered.length" class="card">
      <EmptyState :icon="UsersRound" :title="groups.length ? '没有匹配的分组' : '还没有任何分组'" :description="groups.length ? '请调整搜索关键词。' : '创建分组后可为分组授权资源。'">
        <button v-if="!groups.length" class="btn btn-primary" @click="openCreate"><Plus :size="15" /> 新建分组</button>
      </EmptyState>
    </div>

    <div v-else class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <article v-for="g in filtered" :key="g.id" class="card card-hover relative flex flex-col overflow-hidden p-5">
        <span class="absolute inset-x-0 top-0 h-[3px]" :style="{ background: `linear-gradient(90deg, ${groupColor(g.color)}, transparent)` }" />
        <div class="flex items-start gap-3">
          <span class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl" :style="{ background: `color-mix(in srgb, ${groupColor(g.color)} 14%, transparent)`, color: groupColor(g.color) }">
            <UsersRound :size="20" />
          </span>
          <div class="min-w-0 flex-1">
            <h2 class="truncate text-[14.5px] font-bold tracking-[-0.01em]">{{ g.name }}</h2>
            <div class="mt-0.5 text-[11px] text-3">创建于 {{ formatRelative(g.createdAt) }}</div>
          </div>
          <UiMenu :width="168">
            <template #trigger>
              <button class="btn btn-ghost btn-icon btn-sm -mr-1 -mt-1" aria-label="分组操作"><MoreHorizontal :size="16" /></button>
            </template>
            <button class="menu-item" @click="openMembers(g)"><UserCog :size="14" /> 管理成员</button>
            <button class="menu-item" @click="openEdit(g)"><Pencil :size="14" /> 编辑分组</button>
            <div class="menu-sep" />
            <button class="menu-item danger" @click="deleteTarget = g"><Trash2 :size="14" /> 删除分组</button>
          </UiMenu>
        </div>

        <p class="mt-3 line-clamp-2 min-h-[36px] text-[12.2px] leading-relaxed text-2">{{ g.description || '暂无描述' }}</p>

        <!-- members -->
        <div class="mt-4 flex items-center gap-2.5">
          <div v-if="g.members.length" class="flex items-center">
            <span v-for="(m, i) in g.members.slice(0, 5)" :key="m.id" :style="{ marginLeft: i ? '-7px' : '0', zIndex: 10 - i, borderRadius: '999px', boxShadow: '0 0 0 2px var(--surface)' }">
              <UserAvatar :name="m.name" :size="26" />
            </span>
            <span v-if="g.members.length > 5" class="ml-1 text-[11px] font-semibold text-3">+{{ g.members.length - 5 }}</span>
          </div>
          <span v-else class="text-[11.5px] text-3">暂无成员</span>
          <span class="ml-auto text-[11.5px] text-2"><span class="num font-bold" style="color: var(--text)">{{ g.memberCount }}</span> 位成员</span>
        </div>

        <!-- stats -->
        <div class="mt-4 grid grid-cols-2 gap-2">
          <div class="rounded-xl border px-3 py-2" style="border-color: var(--border); background: var(--surface-2)">
            <div class="flex items-center gap-1.5 text-[10.5px] text-3"><ShieldCheck :size="11" /> 资源授权</div>
            <div class="num mt-0.5 text-[16px] font-bold leading-tight">{{ g.grantCount }} <span class="text-[11px] font-medium text-3">条</span></div>
          </div>
          <div class="rounded-xl border px-3 py-2" style="border-color: var(--border); background: var(--surface-2)">
            <div class="flex items-center gap-1.5 text-[10.5px] text-3"><Layers :size="11" /> 通道并集</div>
            <div class="mt-0.5 text-[12px] font-bold leading-[20px]">{{ g.grantCount ? '按资源生效' : '尚未授权' }}</div>
          </div>
        </div>

        <!-- actions -->
        <div class="mt-4 flex items-center gap-2 border-t pt-3.5" style="border-color: var(--border)">
          <button class="btn btn-sm flex-1" @click="openMembers(g)"><UserCog :size="13" /> 管理成员</button>
          <button class="btn btn-sm" @click="openEdit(g)"><Pencil :size="13" /> 编辑</button>
          <button class="btn btn-ghost btn-icon btn-sm" title="前往访问控制查看授权" @click="router.push('/app/access')"><ShieldCheck :size="14" /></button>
        </div>
      </article>
    </div>

    <!-- Create / edit modal -->
    <UiModal
      :open="formOpen"
      :title="editing ? `编辑分组 · ${editing.name}` : '新建分组'"
      :description="editing ? '修改分组信息' : '创建分组'"
      size="md"
      :close-on-backdrop="!formBusy"
      @update:open="formOpen = $event"
    >
      <form class="grid gap-4" @submit.prevent="saveGroup">
        <div v-if="formError" class="flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[12.5px] leading-relaxed" style="background: var(--red-soft); border-color: color-mix(in srgb, var(--red) 26%, transparent); color: var(--red)">
          <AlertCircle :size="15" class="mt-0.5 shrink-0" /><span>{{ formError }}</span>
        </div>
        <div>
          <label class="field-label" for="grp-name">分组名称 <span style="color: var(--red)">*</span></label>
          <div class="input-group"><UsersRound :size="15" /><input id="grp-name" v-model="form.name" class="input" maxlength="30" placeholder="例如：运维 SRE" /></div>
        </div>
        <div>
          <label class="field-label" for="grp-desc">描述（可选）</label>
          <textarea id="grp-desc" v-model="form.description" class="textarea !min-h-[70px]" maxlength="200" rows="2" placeholder="这个分组负责什么、拥有哪些资源的访问权限…" />
        </div>
        <div>
          <div class="field-label">标识颜色</div>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="key in colorKeys"
              :key="key"
              type="button"
              class="flex items-center gap-2 rounded-xl border px-3 py-2 text-[12px] font-semibold transition-all"
              :style="form.color === key ? { borderColor: groupColor(key), background: `color-mix(in srgb, ${groupColor(key)} 12%, transparent)` } : { borderColor: 'var(--border)', background: 'var(--surface)' }"
              @click="form.color = key"
            >
              <span class="h-3.5 w-3.5 rounded-full" :style="{ background: groupColor(key) }" />
              {{ colorNames[key] || key }}
              <Check v-if="form.color === key" :size="12" />
            </button>
          </div>
        </div>
      </form>
      <template #footer>
        <button class="btn" :disabled="formBusy" @click="formOpen = false">取消</button>
        <button class="btn btn-primary" :disabled="formBusy" @click="saveGroup">
          <Loader2 v-if="formBusy" :size="14" class="animate-spin" />
          <Check v-else :size="14" />
          {{ formBusy ? '正在保存…' : editing ? '保存分组' : '创建分组' }}
        </button>
      </template>
    </UiModal>

    <!-- Members modal -->
    <UiModal
      :open="membersOpen"
      :title="`管理成员 · ${membersTarget?.name || ''}`"
      description="勾选加入该分组的成员"
      size="md"
      :close-on-backdrop="!membersBusy"
      @update:open="membersOpen = $event"
    >
      <div v-if="membersError" class="mb-3 flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[12.5px] leading-relaxed" style="background: var(--red-soft); border-color: color-mix(in srgb, var(--red) 26%, transparent); color: var(--red)">
        <AlertCircle :size="15" class="mt-0.5 shrink-0" /><span>{{ membersError }}</span>
      </div>
      <div class="mb-3 flex items-center gap-2">
        <div class="input-group flex-1">
          <Search :size="13" />
          <input v-model="memberSearch" class="input !h-[34px] !text-[12px]" placeholder="搜索成员姓名、邮箱或职位…" />
        </div>
        <span class="badge badge-lime shrink-0"><UserCheck :size="11" /> 已选 {{ selectedIds.length }} 人</span>
      </div>
      <div class="max-h-[46vh] overflow-y-auto rounded-xl border" style="border-color: var(--border)">
        <div v-if="!filteredUsers.length" class="px-4 py-8 text-center text-[12px] text-2">没有匹配的成员</div>
        <button
          v-for="(u, idx) in filteredUsers"
          :key="u.id"
          type="button"
          class="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--surface-2)]"
          :style="{ borderTop: idx ? '1px solid var(--border)' : 'none', background: selectedIds.includes(u.id) ? 'var(--accent-soft)' : 'var(--surface)' }"
          @click="toggleMember(u.id)"
        >
          <UserAvatar :name="u.name" :size="32" />
          <span class="min-w-0 flex-1">
            <span class="flex items-center gap-1.5">
              <span class="truncate text-[12.8px] font-bold">{{ u.name }}</span>
              <span v-if="u.role === 'admin'" class="badge badge-violet" style="height: 17px; font-size: 9px; padding: 0 5px">管理员</span>
              <span v-if="u.status === 'disabled'" class="badge badge-red" style="height: 17px; font-size: 9px; padding: 0 5px">已停用</span>
            </span>
            <span class="block truncate text-[11px] text-3">{{ u.title || '成员' }} · {{ u.email }}</span>
          </span>
          <span class="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border" :style="selectedIds.includes(u.id) ? { background: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-ink)' } : { borderColor: 'var(--border-strong)' }">
            <Check v-if="selectedIds.includes(u.id)" :size="12" :stroke-width="3" />
          </span>
        </button>
      </div>
      <div class="mt-2.5 flex items-center gap-3 text-[11px] text-3">
        <button class="inline-flex items-center gap-1 font-semibold hover:underline" @click="selectedIds = users.map((u) => u.id)"><UserPlus :size="12" /> 全选</button>
        <button class="inline-flex items-center gap-1 font-semibold hover:underline" @click="selectedIds = []"><UserMinus :size="12" /> 清空</button>
        <span class="ml-auto">共 {{ users.length }} 位成员可选</span>
      </div>
      <template #footer>
        <button class="btn" :disabled="membersBusy" @click="membersOpen = false">取消</button>
        <button class="btn btn-primary" :disabled="membersBusy" @click="saveMembers">
          <Loader2 v-if="membersBusy" :size="14" class="animate-spin" />
          <Check v-else :size="14" />
          {{ membersBusy ? '正在保存…' : `保存成员（${selectedIds.length}）` }}
        </button>
      </template>
    </UiModal>

    <!-- Delete modal -->
    <UiModal :open="!!deleteTarget" title="删除分组" size="sm" :close-on-backdrop="!deleting" @update:open="!$event && (deleteTarget = null)">
      <template v-if="deleteTarget">
        <div class="flex items-start gap-3 rounded-xl border p-3.5" style="border-color: color-mix(in srgb, var(--red) 26%, transparent); background: var(--red-soft)">
          <AlertTriangle :size="18" class="mt-0.5 shrink-0" style="color: var(--red)" />
          <div class="text-[12.5px] leading-relaxed">
            确定删除分组 <span class="font-bold">{{ deleteTarget.name }}</span> 吗？
          </div>
        </div>
        <ul class="mt-3 grid gap-1.5 pl-1 text-[12.2px] leading-relaxed text-2">
          <li class="flex items-start gap-2"><span class="mt-1.5 h-1 w-1 shrink-0 rounded-full" style="background: var(--text-3)" /> 该分组的 {{ deleteTarget.memberCount }} 位成员不会被删除，但会失去通过该分组继承的资源权限。</li>
          <li class="flex items-start gap-2"><span class="mt-1.5 h-1 w-1 shrink-0 rounded-full" style="background: var(--text-3)" /> 与该分组关联的 {{ deleteTarget.grantCount }} 条资源授权记录将一并移除，且不可恢复。</li>
        </ul>
      </template>
      <template #footer>
        <button class="btn" :disabled="deleting" @click="deleteTarget = null">取消</button>
        <button class="btn btn-danger" :disabled="deleting" @click="confirmDelete">
          <Loader2 v-if="deleting" :size="14" class="animate-spin" />
          <Trash2 v-else :size="14" /> {{ deleting ? '正在删除…' : '确认删除分组' }}
        </button>
      </template>
    </UiModal>
  </div>
</template>
