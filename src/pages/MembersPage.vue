<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import {
  UserPlus, Search, RefreshCw, MoreHorizontal, Pencil, KeyRound, ShieldCheck, UserCheck, Ban,
  Copy, Check, Link2, Mail, UsersRound, Loader2, AlertCircle, Clock, RotateCcw, Plus, X, UserCog,
  CalendarClock, Trash2, Send, CircleCheck, Sparkles, Info, AlertTriangle, Fingerprint,
} from 'lucide-vue-next'
import UiModal from '@/components/ui/UiModal.vue'
import UiMenu from '@/components/ui/UiMenu.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import EmptyState from '@/components/EmptyState.vue'
import { api } from '@/lib/api'
import { authState } from '@/lib/auth'
import { toastError, useToast } from '@/lib/toast'
import { formatRelative, formatDateTime } from '@/lib/format'
import { GROUP_COLORS } from '@/lib/labels'
import type { GroupDTO, InviteDTO, UserDTO, UserRole } from '@shared/types'

const toast = useToast()

const users = ref<UserDTO[]>([])
const groups = ref<GroupDTO[]>([])
const invites = ref<InviteDTO[]>([])
const loading = ref(true)
const error = ref('')
const tab = ref<'members' | 'invites'>('members')
const search = ref('')
const refreshing = ref(false)

async function load(opts: { silent?: boolean } = {}) {
  if (!opts.silent) loading.value = true
  error.value = ''
  try {
    const [u, g, i] = await Promise.all([
      api.get<{ users: UserDTO[] }>('/api/users'),
      api.get<{ groups: GroupDTO[] }>('/api/groups'),
      api.get<{ invites: InviteDTO[] }>('/api/invites'),
    ])
    users.value = u.users
    groups.value = g.groups
    invites.value = i.invites
  } catch (err: any) {
    error.value = err instanceof Error ? err.message : '加载成员数据失败'
    if (!opts.silent) toastError(err, '加载成员数据失败')
  } finally {
    loading.value = false
    refreshing.value = false
  }
}

onMounted(load)

function refresh() {
  refreshing.value = true
  load({ silent: true })
}

const stats = computed(() => ({
  total: users.value.length,
  admins: users.value.filter((u) => u.role === 'admin').length,
  disabled: users.value.filter((u) => u.status === 'disabled').length,
  passkeys: users.value.reduce((a, u) => a + u.passkeyCount, 0),
  pendingInvites: invites.value.filter((i) => i.status === 'pending').length,
}))

const filteredUsers = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return users.value
  return users.value.filter((u) => [u.name, u.email, u.title, u.role, u.groups.map((g) => g.name).join(' ')].join(' ').toLowerCase().includes(q))
})

const filteredInvites = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return invites.value
  return invites.value.filter((i) => [i.email, i.name, i.role, i.status].join(' ').toLowerCase().includes(q))
})

function groupColor(color?: string): string {
  return GROUP_COLORS[color || ''] || 'var(--accent)'
}

function inviteUrl(token: string): string {
  return `${location.origin}/invite/${token}`
}

const copiedToken = ref<string | null>(null)
async function copyInvite(inv: { token: string }) {
  try {
    await navigator.clipboard.writeText(inviteUrl(inv.token))
    copiedToken.value = inv.token
    toast.success('邀请链接已复制到剪贴板')
    window.setTimeout(() => {
      if (copiedToken.value === inv.token) copiedToken.value = null
    }, 2000)
  } catch {
    toast.error('无法写入剪贴板，请手动选择并复制链接')
  }
}

// ---------------- Invite modal ----------------
const inviteOpen = ref(false)
const inviteBusy = ref(false)
const inviteError = ref('')
const inviteForm = reactive({
  email: '',
  name: '',
  title: '',
  role: 'member' as UserRole,
  groupIds: [] as string[],
  expiresInDays: 7,
})
const createdInvite = ref<{ token: string; email: string; name: string; url: string } | null>(null)

function openInvite() {
  inviteForm.email = ''
  inviteForm.name = ''
  inviteForm.title = ''
  inviteForm.role = 'member'
  inviteForm.groupIds = []
  inviteForm.expiresInDays = 7
  inviteError.value = ''
  createdInvite.value = null
  inviteOpen.value = true
}

function toggleInviteGroup(id: string) {
  if (inviteForm.groupIds.includes(id)) inviteForm.groupIds = inviteForm.groupIds.filter((x) => x !== id)
  else inviteForm.groupIds = [...inviteForm.groupIds, id]
}

async function createInvite() {
  if (inviteBusy.value) return
  inviteError.value = ''
  const email = inviteForm.email.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    inviteError.value = '请输入有效的邮箱地址'
    return
  }
  if (!inviteForm.name.trim()) {
    inviteError.value = '请输入受邀人姓名'
    return
  }
  inviteBusy.value = true
  try {
    const res = await api.post<{ invite: InviteDTO; url: string }>('/api/invites', {
      email,
      name: inviteForm.name.trim(),
      title: inviteForm.title.trim(),
      role: inviteForm.role,
      groupIds: inviteForm.groupIds,
      expiresInDays: inviteForm.expiresInDays,
    })
    invites.value.unshift(res.invite)
    createdInvite.value = { token: res.invite.token, email: res.invite.email, name: res.invite.name, url: inviteUrl(res.invite.token) }
    toast.success('邀请链接已生成，发送给成员即可')
  } catch (err: any) {
    inviteError.value = err instanceof Error ? err.message : '创建邀请失败'
  } finally {
    inviteBusy.value = false
  }
}

function inviteAgain() {
  createdInvite.value = null
  inviteError.value = ''
  inviteForm.email = ''
  inviteForm.name = ''
  inviteForm.title = ''
}
function closeInvite() {
  if (inviteBusy.value) return
  inviteOpen.value = false
}

function statusMeta(s: InviteDTO['status']) {
  if (s === 'pending') return { label: '待接受', cls: 'badge-amber' }
  if (s === 'accepted') return { label: '已接受', cls: 'badge-green' }
  return { label: '已过期', cls: 'badge-red' }
}

async function revokeInvite(inv: InviteDTO) {
  try {
    await api.del(`/api/invites/${inv.id}`)
    invites.value = invites.value.filter((x) => x.id !== inv.id)
    toast.success(`已撤销对 ${inv.email} 的邀请`)
  } catch (err) {
    toastError(err, '撤销邀请失败')
  }
}

// ---------------- Edit member modal ----------------
const editOpen = ref(false)
const editTarget = ref<UserDTO | null>(null)
const editBusy = ref(false)
const editError = ref('')
const editForm = reactive({
  name: '',
  title: '',
  role: 'member' as UserRole,
  status: 'active' as 'active' | 'disabled',
  groupIds: [] as string[],
})
const isSelf = computed(() => !!editTarget.value && editTarget.value.id === authState.user?.id)

function openEdit(u: UserDTO) {
  editTarget.value = u
  editForm.name = u.name
  editForm.title = u.title
  editForm.role = u.role
  editForm.status = u.status
  editForm.groupIds = u.groups.map((g) => g.id)
  editError.value = ''
  editOpen.value = true
}

function toggleEditGroup(id: string) {
  if (editForm.groupIds.includes(id)) editForm.groupIds = editForm.groupIds.filter((x) => x !== id)
  else editForm.groupIds = [...editForm.groupIds, id]
}

async function saveEdit() {
  if (!editTarget.value || editBusy.value) return
  editError.value = ''
  if (!editForm.name.trim()) {
    editError.value = '姓名不能为空'
    return
  }
  editBusy.value = true
  const target = editTarget.value
  try {
    await api.patch(`/api/users/${target.id}`, {
      name: editForm.name.trim(),
      title: editForm.title.trim(),
      role: editForm.role,
      status: editForm.status,
    })

    // Sync group memberships (PUT replaces the member list of each group)
    const jobs: Promise<unknown>[] = []
    for (const g of groups.value) {
      const before = g.members.map((m) => m.id)
      const shouldBeIn = editForm.groupIds.includes(g.id)
      const isIn = before.includes(target.id)
      if (shouldBeIn === isIn) continue
      const nextIds = shouldBeIn ? [...before, target.id] : before.filter((id) => id !== target.id)
      jobs.push(api.put(`/api/groups/${g.id}/members`, { userIds: nextIds }))
    }
    if (jobs.length) await Promise.all(jobs)
    editOpen.value = false
    toast.success('成员资料与分组已更新')
    await load({ silent: true })
  } catch (err: any) {
    editError.value = err instanceof Error ? err.message : '保存成员失败'
  } finally {
    editBusy.value = false
  }
}

// ---------------- Revoke sessions (two-step) ----------------
const revokeConfirmId = ref<string | null>(null)
const revokingId = ref<string | null>(null)
let revokeTimer: number | undefined
onBeforeUnmount(() => {
  if (revokeTimer) window.clearTimeout(revokeTimer)
})

async function revokeSessions(u: UserDTO) {
  if (revokeConfirmId.value !== u.id) {
    revokeConfirmId.value = u.id
    if (revokeTimer) window.clearTimeout(revokeTimer)
    revokeTimer = window.setTimeout(() => {
      if (revokeConfirmId.value === u.id) revokeConfirmId.value = null
    }, 3400)
    return
  }
  revokeConfirmId.value = null
  revokingId.value = u.id
  try {
    await api.post(`/api/users/${u.id}/revoke-sessions`)
    toast.success(`已撤销 ${u.name} 的全部登录会话`)
    await load({ silent: true })
  } catch (err) {
    toastError(err, '撤销登录会话失败')
  } finally {
    revokingId.value = null
  }
}
</script>

<template>
  <div class="page page-narrow">
    <div class="page-header">
      <div>
        <div class="eyebrow mb-1.5 flex items-center gap-2"><span class="dot" style="background: var(--accent)" /> Members</div>
        <h1 class="page-title">成员</h1>
        <p class="page-sub">管理成员、分组与邀请链接。</p>
      </div>
      <div class="flex items-center gap-2">
        <button class="btn" :disabled="refreshing" @click="refresh"><RefreshCw :size="14" :class="refreshing ? 'animate-spin' : ''" /> 刷新</button>
        <button class="btn btn-primary" @click="openInvite"><UserPlus :size="15" /> 邀请成员</button>
      </div>
    </div>

    <!-- stats -->
    <div class="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <div class="card flex items-center gap-3 p-4">
        <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style="background: var(--accent-soft); color: var(--accent-text)"><UsersRound :size="18" /></span>
        <div><div class="num text-[22px] font-[780] leading-none">{{ stats.total }}</div><div class="mt-1 text-[11.5px] text-2">位成员 · {{ stats.admins }} 位管理员</div></div>
      </div>
      <div class="card flex items-center gap-3 p-4">
        <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style="background: var(--cyan-soft); color: var(--cyan)"><KeyRound :size="18" /></span>
        <div><div class="num text-[22px] font-[780] leading-none">{{ stats.passkeys }}</div><div class="mt-1 text-[11.5px] text-2">个已绑定 Passkey</div></div>
      </div>
      <div class="card flex items-center gap-3 p-4">
        <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style="background: var(--amber-soft); color: var(--amber)"><Send :size="18" /></span>
        <div><div class="num text-[22px] font-[780] leading-none">{{ stats.pendingInvites }}</div><div class="mt-1 text-[11.5px] text-2">个待接受的邀请</div></div>
      </div>
      <div class="card flex items-center gap-3 p-4">
        <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style="background: var(--red-soft); color: var(--red)"><Ban :size="18" /></span>
        <div><div class="num text-[22px] font-[780] leading-none">{{ stats.disabled }}</div><div class="mt-1 text-[11.5px] text-2">个已停用账号</div></div>
      </div>
    </div>

    <!-- toolbar -->
    <div class="mb-4 flex flex-wrap items-center gap-2.5">
      <div class="seg-tabs">
        <button :class="tab === 'members' ? 'on' : ''" @click="tab = 'members'; search = ''">成员 <span class="num ml-1 opacity-60">{{ users.length }}</span></button>
        <button :class="tab === 'invites' ? 'on' : ''" @click="tab = 'invites'; search = ''">邀请 <span class="num ml-1 opacity-60">{{ invites.length }}</span></button>
      </div>
      <div class="input-group min-w-[200px] flex-1 sm:max-w-[300px]">
        <Search :size="14" />
        <input v-model="search" class="input !h-[34px]" :placeholder="tab === 'members' ? '搜索姓名、邮箱、分组…' : '搜索邮箱、姓名或状态…'" />
      </div>
      <span class="ml-auto text-[11.5px] text-3">{{ tab === 'members' ? `共 ${users.length} 位成员` : '邀请链接仅可使用一次' }}</span>
    </div>

    <!-- loading -->
    <div v-if="loading" class="card p-4">
      <div class="grid gap-2"><div v-for="i in 6" :key="i" class="shimmer h-[52px]" /></div>
    </div>

    <div v-else-if="error && !users.length" class="card">
      <EmptyState :icon="AlertTriangle" title="无法加载成员" :description="error">
        <button class="btn btn-primary" @click="load()"><RefreshCw :size="14" /> 重试</button>
      </EmptyState>
    </div>

    <!-- Members -->
    <template v-else-if="tab === 'members'">
      <div v-if="!filteredUsers.length" class="card">
        <EmptyState :icon="UsersRound" title="没有匹配的成员" description="请调整搜索关键词或邀请新成员。">
          <button class="btn btn-primary" @click="openInvite"><UserPlus :size="14" /> 邀请成员</button>
        </EmptyState>
      </div>
      <div v-else class="card overflow-hidden">
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>成员</th>
                <th>职位</th>
                <th>分组</th>
                <th>角色</th>
                <th>状态</th>
                <th>Passkey</th>
                <th>最近登录</th>
                <th class="text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="u in filteredUsers" :key="u.id">
                <td>
                  <div class="flex min-w-0 items-center gap-2.5">
                    <UserAvatar :name="u.name" :size="34" />
                    <div class="min-w-0">
                      <div class="flex items-center gap-1.5">
                        <span class="truncate text-[12.8px] font-bold">{{ u.name }}</span>
                        <span v-if="u.isDemo" class="badge" style="height: 17px; font-size: 9px; padding: 0 5px">演示</span>
                        <span v-if="u.id === authState.user?.id" class="badge badge-lime" style="height: 17px; font-size: 9px; padding: 0 5px">我</span>
                      </div>
                      <div class="truncate text-[11px] text-3">{{ u.email }}</div>
                    </div>
                  </div>
                </td>
                <td><span class="text-[12px] text-2">{{ u.title || '—' }}</span></td>
                <td>
                  <div class="flex max-w-[200px] flex-wrap gap-1">
                    <span v-for="g in u.groups" :key="g.id" class="tag !gap-1.5"><span class="h-1.5 w-1.5 rounded-full" :style="{ background: groupColor(g.color) }" />{{ g.name }}</span>
                    <span v-if="!u.groups.length" class="text-[11px] text-3">未分组</span>
                  </div>
                </td>
                <td>
                  <span class="badge" :class="u.role === 'admin' ? 'badge-violet' : ''"><ShieldCheck v-if="u.role === 'admin'" :size="11" />{{ u.role === 'admin' ? '管理员' : '成员' }}</span>
                </td>
                <td>
                  <span class="badge" :class="u.status === 'active' ? 'badge-green' : 'badge-red'"><span class="dot" />{{ u.status === 'active' ? '正常' : '已停用' }}</span>
                </td>
                <td>
                  <span class="inline-flex items-center gap-1.5 text-[12px] font-semibold" :style="{ color: u.passkeyCount ? 'var(--text)' : 'var(--text-3)' }">
                    <KeyRound :size="12" /> {{ u.passkeyCount }}
                  </span>
                </td>
                <td>
                  <div class="text-[12px]">{{ u.lastLoginAt ? formatRelative(u.lastLoginAt) : '从未登录' }}</div>
                  <div v-if="u.lastLoginAt" class="text-[10.5px] text-3">{{ formatDateTime(u.lastLoginAt) }}</div>
                </td>
                <td>
                  <div class="flex items-center justify-end gap-1">
                    <button
                      class="btn btn-sm"
                      :class="revokeConfirmId === u.id ? 'btn-danger' : 'btn-ghost'"
                      :disabled="u.id === authState.user?.id || revokingId === u.id"
                      :title="u.id === authState.user?.id ? '不能在当前会话中撤销自己的登录' : '撤销该成员的全部登录会话'"
                      @click="revokeSessions(u)"
                    >
                      <Loader2 v-if="revokingId === u.id" :size="13" class="animate-spin" />
                      <RotateCcw v-else :size="13" />
                      <span v-if="revokeConfirmId === u.id">确认撤销？</span>
                    </button>
                    <UiMenu :width="184">
                      <template #trigger>
                        <button class="btn btn-ghost btn-icon btn-sm" aria-label="成员操作"><MoreHorizontal :size="16" /></button>
                      </template>
                      <button class="menu-item" @click="openEdit(u)"><Pencil :size="14" /> 编辑资料与分组</button>
                      <button class="menu-item" :disabled="u.id === authState.user?.id" @click="openEdit(u)">
                        <UserCog :size="14" /> 调整角色 / 状态
                      </button>
                      <div class="menu-sep" />
                      <button class="menu-item" :disabled="u.id === authState.user?.id || revokingId === u.id" @click="revokeSessions(u)">
                        <RotateCcw :size="14" /> 撤销全部登录会话
                      </button>
                    </UiMenu>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <!-- Invites -->
    <template v-else>
      <div v-if="!filteredInvites.length" class="card">
        <EmptyState :icon="Send" title="还没有邀请记录" description="邀请成员后会显示在这里。">
          <button class="btn btn-primary" @click="openInvite"><UserPlus :size="14" /> 邀请成员</button>
        </EmptyState>
      </div>
      <div v-else class="card overflow-hidden">
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>受邀人</th>
                <th>角色</th>
                <th>加入分组</th>
                <th>状态</th>
                <th>邀请人</th>
                <th>有效期</th>
                <th class="text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="inv in filteredInvites" :key="inv.id">
                <td>
                  <div class="min-w-0">
                    <div class="truncate text-[12.8px] font-bold">{{ inv.name }}</div>
                    <div class="truncate text-[11px] text-3">{{ inv.email }}</div>
                  </div>
                </td>
                <td><span class="badge" :class="inv.role === 'admin' ? 'badge-violet' : ''">{{ inv.role === 'admin' ? '管理员' : '成员' }}</span></td>
                <td>
                  <div class="flex max-w-[180px] flex-wrap gap-1">
                    <span v-for="gid in inv.groupIds" :key="gid" class="tag">{{ groups.find((g) => g.id === gid)?.name || gid }}</span>
                    <span v-if="!inv.groupIds.length" class="text-[11px] text-3">—</span>
                  </div>
                </td>
                <td><span class="badge" :class="statusMeta(inv.status).cls"><span class="dot" />{{ statusMeta(inv.status).label }}</span></td>
                <td><span class="text-[12px] text-2">{{ inv.createdByName }}</span></td>
                <td>
                  <div class="text-[12px]">{{ inv.usedAt ? `接受于 ${formatRelative(inv.usedAt)}` : formatDateTime(inv.expiresAt) }}</div>
                  <div class="text-[10.5px] text-3">{{ inv.usedAt ? formatDateTime(inv.usedAt) : '到期时间' }}</div>
                </td>
                <td>
                  <div class="flex items-center justify-end gap-1">
                    <template v-if="inv.status === 'pending'">
                      <button class="btn btn-sm" @click="copyInvite(inv)">
                        <Check v-if="copiedToken === inv.token" :size="13" style="color: var(--green)" />
                        <Link2 v-else :size="13" /> {{ copiedToken === inv.token ? '已复制' : '复制链接' }}
                      </button>
                      <button class="btn btn-ghost btn-icon btn-sm" title="撤销邀请" @click="revokeInvite(inv)"><Trash2 :size="13" /></button>
                    </template>
                    <span v-else class="text-[11px] text-3">{{ inv.status === 'accepted' ? '已完成' : '不可用' }}</span>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <!-- Invite modal -->
    <UiModal
      :open="inviteOpen"
      :title="createdInvite ? '邀请链接已生成' : '邀请成员'"
      :description="createdInvite ? '将链接发送给受邀人。' : '受邀人通过链接绑定 Passkey 完成注册。'"
      size="md"
      :close-on-backdrop="!inviteBusy"
      @update:open="!$event && closeInvite()"
    >
      <!-- success state -->
      <div v-if="createdInvite" class="grid gap-3.5">
        <div class="flex items-center gap-3 rounded-xl border px-4 py-3.5" style="border-color: color-mix(in srgb, var(--green) 26%, transparent); background: var(--green-soft)">
          <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style="background: var(--surface); color: var(--green)"><CircleCheck :size="20" /></span>
          <div class="min-w-0">
            <div class="text-[13px] font-bold">已为 {{ createdInvite.name }} 创建邀请</div>
            <div class="mt-0.5 truncate text-[11.5px] text-2">{{ createdInvite.email }} · {{ inviteForm.role === 'admin' ? '管理员' : '成员' }} · {{ inviteForm.expiresInDays }} 天内有效</div>
          </div>
        </div>
        <div>
          <label class="field-label" for="invite-url">一次性邀请链接</label>
          <div class="flex items-center gap-2">
            <input id="invite-url" :value="createdInvite.url" readonly class="input mono !text-[11.5px]" @focus="($event.target as HTMLInputElement).select()" />
            <button class="btn btn-primary shrink-0" @click="copyInvite(createdInvite)">
              <Check v-if="copiedToken === createdInvite.token" :size="14" />
              <Copy v-else :size="14" />
              {{ copiedToken === createdInvite.token ? '已复制' : '复制' }}
            </button>
          </div>
          <div class="field-hint">链接仅可使用一次。</div>
        </div>
        <div class="flex items-start gap-2 rounded-xl border px-3.5 py-3 text-[11.5px] leading-relaxed text-2" style="border-color: var(--border); background: var(--surface-2)">
          <Fingerprint :size="15" class="mt-0.5 shrink-0" style="color: var(--accent-text)" />
          <span>受邀人打开链接后绑定 Passkey 即可加入。</span>
        </div>
      </div>

      <!-- form state -->
      <form v-else class="grid gap-4" @submit.prevent="createInvite">
        <div v-if="inviteError" class="flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[12.5px] leading-relaxed" style="background: var(--red-soft); border-color: color-mix(in srgb, var(--red) 26%, transparent); color: var(--red)">
          <AlertCircle :size="15" class="mt-0.5 shrink-0" /><span>{{ inviteError }}</span>
        </div>
        <div class="form-grid">
          <div>
            <label class="field-label" for="inv-email">邮箱地址 <span style="color: var(--red)">*</span></label>
            <div class="input-group"><Mail :size="15" /><input id="inv-email" v-model="inviteForm.email" class="input" type="email" placeholder="name@example.com" autocomplete="off" /></div>
            <div class="field-hint">作为登录标识与 Passkey 的账号名。</div>
          </div>
          <div>
            <label class="field-label" for="inv-name">姓名 <span style="color: var(--red)">*</span></label>
            <div class="input-group"><UserPlus :size="15" /><input id="inv-name" v-model="inviteForm.name" class="input" maxlength="30" placeholder="受邀人姓名" autocomplete="off" /></div>
          </div>
          <div>
            <label class="field-label" for="inv-title">职位（可选）</label>
            <input id="inv-title" v-model="inviteForm.title" class="input" maxlength="60" placeholder="例如：SRE / 数据分析师" />
          </div>
          <div>
            <label class="field-label" for="inv-role">角色</label>
            <select id="inv-role" v-model="inviteForm.role" class="select">
              <option value="member">成员 — 仅访问被授权的资源</option>
              <option value="admin">管理员 — 管理全部资源、成员与设置</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="inv-exp">邀请有效期</label>
            <select id="inv-exp" v-model.number="inviteForm.expiresInDays" class="select">
              <option :value="1">1 天</option>
              <option :value="3">3 天</option>
              <option :value="7">7 天</option>
              <option :value="14">14 天</option>
            </select>
          </div>
          <div>
            <label class="field-label">初始分组</label>
            <div class="flex h-9 flex-wrap items-center gap-1.5 overflow-x-auto rounded-[10px] border px-2.5" style="border-color: var(--border); background: var(--surface-2)">
              <span v-if="!inviteForm.groupIds.length" class="text-[11.5px] text-3">未选择分组（可在下方勾选）</span>
              <span v-for="g in groups.filter((x) => inviteForm.groupIds.includes(x.id))" :key="g.id" class="tag !gap-1.5"><span class="h-1.5 w-1.5 rounded-full" :style="{ background: groupColor(g.color) }" />{{ g.name }}</span>
            </div>
          </div>
        </div>

        <div>
          <div class="field-label">加入分组（可多选）</div>
          <div v-if="!groups.length" class="rounded-xl border border-dashed px-3.5 py-3 text-[12px] text-2" style="border-color: var(--border-strong)">还没有创建分组。你可以先创建分组，或在成员加入后分配。</div>
          <div v-else class="grid gap-2 sm:grid-cols-2">
            <button
              v-for="g in groups"
              :key="g.id"
              type="button"
              class="flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-all"
              :style="inviteForm.groupIds.includes(g.id) ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' } : { borderColor: 'var(--border)', background: 'var(--surface)' }"
              @click="toggleInviteGroup(g.id)"
            >
              <span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" :style="{ background: `color-mix(in srgb, ${groupColor(g.color)} 15%, transparent)`, color: groupColor(g.color) }"><UsersRound :size="14" /></span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-[12.3px] font-bold">{{ g.name }}</span>
                <span class="block truncate text-[10.5px] text-3">{{ g.memberCount }} 位成员 · {{ g.grantCount }} 条授权</span>
              </span>
              <span class="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-md border" :style="inviteForm.groupIds.includes(g.id) ? { background: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-ink)' } : { borderColor: 'var(--border-strong)' }">
                <Check v-if="inviteForm.groupIds.includes(g.id)" :size="11" :stroke-width="3" />
              </span>
            </button>
          </div>
          <div class="field-hint">受邀人注册后自动加入所选分组。</div>
        </div>
      </form>

      <template #footer>
        <template v-if="createdInvite">
          <button class="btn" @click="inviteAgain"><Plus :size="14" /> 继续邀请</button>
          <button class="btn btn-primary" @click="inviteOpen = false">完成</button>
        </template>
        <template v-else>
          <button class="btn" :disabled="inviteBusy" @click="inviteOpen = false">取消</button>
          <button class="btn btn-primary" :disabled="inviteBusy" @click="createInvite">
            <Loader2 v-if="inviteBusy" :size="14" class="animate-spin" />
            <Send v-else :size="14" />
            {{ inviteBusy ? '正在生成…' : '生成邀请链接' }}
          </button>
        </template>
      </template>
    </UiModal>

    <!-- Edit member modal -->
    <UiModal
      :open="editOpen"
      :title="`编辑成员 · ${editTarget?.name || ''}`"
      description="修改成员信息与分组"
      size="md"
      :close-on-backdrop="!editBusy"
      @update:open="editOpen = $event"
    >
      <form v-if="editTarget" class="grid gap-4" @submit.prevent="saveEdit">
        <div v-if="editError" class="flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[12.5px] leading-relaxed" style="background: var(--red-soft); border-color: color-mix(in srgb, var(--red) 26%, transparent); color: var(--red)">
          <AlertCircle :size="15" class="mt-0.5 shrink-0" /><span>{{ editError }}</span>
        </div>
        <div class="flex items-center gap-3 rounded-xl border px-3.5 py-3" style="border-color: var(--border); background: var(--surface-2)">
          <UserAvatar :name="editTarget.name" :size="38" />
          <div class="min-w-0 flex-1">
            <div class="truncate text-[13px] font-bold">{{ editTarget.email }}</div>
            <div class="mt-0.5 text-[11px] text-3">{{ editTarget.passkeyCount }} 个 Passkey · {{ editTarget.directGrantCount }} 条直接授权</div>
          </div>
          <span v-if="editTarget.isDemo" class="badge badge-amber">演示账号</span>
        </div>
        <div class="form-grid">
          <div>
            <label class="field-label" for="edit-name">姓名 <span style="color: var(--red)">*</span></label>
            <input id="edit-name" v-model="editForm.name" class="input" maxlength="30" />
          </div>
          <div>
            <label class="field-label" for="edit-title">职位</label>
            <input id="edit-title" v-model="editForm.title" class="input" maxlength="60" placeholder="例如：SRE / 数据分析师" />
          </div>
          <div>
            <label class="field-label" for="edit-role">角色</label>
            <select id="edit-role" v-model="editForm.role" class="select" :disabled="isSelf">
              <option value="member">成员</option>
              <option value="admin">管理员</option>
            </select>
            <div v-if="isSelf" class="field-hint">不能移除自己的管理员角色，请让另一位管理员操作。</div>
          </div>
          <div>
            <label class="field-label" for="edit-status">账号状态</label>
            <select id="edit-status" v-model="editForm.status" class="select" :disabled="isSelf">
              <option value="active">正常</option>
              <option value="disabled">停用（将立即撤销全部登录会话）</option>
            </select>
            <div v-if="isSelf" class="field-hint">不能停用自己的账号。</div>
          </div>
        </div>
        <div>
          <div class="field-label">所属分组</div>
          <div v-if="!groups.length" class="rounded-xl border border-dashed px-3.5 py-3 text-[12px] text-2" style="border-color: var(--border-strong)">还没有创建分组。</div>
          <div v-else class="grid gap-2 sm:grid-cols-2">
            <button
              v-for="g in groups"
              :key="g.id"
              type="button"
              class="flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-all"
              :style="editForm.groupIds.includes(g.id) ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' } : { borderColor: 'var(--border)', background: 'var(--surface)' }"
              @click="toggleEditGroup(g.id)"
            >
              <span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" :style="{ background: `color-mix(in srgb, ${groupColor(g.color)} 15%, transparent)`, color: groupColor(g.color) }"><UsersRound :size="14" /></span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-[12.3px] font-bold">{{ g.name }}</span>
                <span class="block truncate text-[10.5px] text-3">{{ g.memberCount }} 位成员 · {{ g.grantCount }} 条授权</span>
              </span>
              <span class="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-md border" :style="editForm.groupIds.includes(g.id) ? { background: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-ink)' } : { borderColor: 'var(--border-strong)' }">
                <Check v-if="editForm.groupIds.includes(g.id)" :size="11" :stroke-width="3" />
              </span>
            </button>
          </div>
        </div>
      </form>
      <template #footer>
        <button class="btn" :disabled="editBusy" @click="editOpen = false">取消</button>
        <button class="btn btn-primary" :disabled="editBusy" @click="saveEdit">
          <Loader2 v-if="editBusy" :size="14" class="animate-spin" />
          <Check v-else :size="14" />
          {{ editBusy ? '正在保存…' : '保存修改' }}
        </button>
      </template>
    </UiModal>
  </div>
</template>
