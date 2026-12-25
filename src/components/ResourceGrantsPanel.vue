<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  UserPlus, UserRound, UsersRound, Pencil, Trash2, Loader2, ShieldCheck, Lock, X, Check, AlertCircle, Monitor, Terminal, FolderOpen,
} from 'lucide-vue-next'
import UiModal from '@/components/ui/UiModal.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import { api } from '@/lib/api'
import { toastError, useToast } from '@/lib/toast'
import { CHANNEL_META } from '@/lib/labels'
import { CHANNEL_DESCRIPTION } from '@shared/types'
import { formatRelative } from '@/lib/format'
import type { Channel, GrantDTO, GroupDTO, ResourceType, UserDTO } from '@shared/types'

const props = defineProps<{ resourceId: string; resourceType: ResourceType }>()
const emit = defineEmits<{ (e: 'update'): void }>()
const toast = useToast()

const CHANNELS_BY_TYPE: Record<ResourceType, Channel[]> = {
  server: ['desktop', 'shell', 'files'],
}
const channelIcons: Record<Channel, any> = { desktop: Monitor, shell: Terminal, files: FolderOpen }

const grants = ref<GrantDTO[]>([])
const users = ref<UserDTO[]>([])
const groups = ref<GroupDTO[]>([])
const loading = ref(true)
const error = ref('')

const allowedChannels = computed(() => CHANNELS_BY_TYPE[props.resourceType])

async function load() {
  error.value = ''
  loading.value = true
  try {
    const [g, u, gr] = await Promise.all([
      api.get<{ grants: GrantDTO[] }>(`/api/access/grants?resourceId=${encodeURIComponent(props.resourceId)}`),
      api.get<{ users: UserDTO[] }>('/api/users'),
      api.get<{ groups: GroupDTO[] }>('/api/groups'),
    ])
    grants.value = g.grants
    users.value = u.users
    groups.value = gr.groups
  } catch (err) {
    error.value = err instanceof Error ? err.message : '加载授权失败'
    toastError(err, '加载授权失败')
  } finally {
    loading.value = false
  }
}

onMounted(load)
watch(() => props.resourceId, load)

// ---------------- Add / edit modal ----------------
const modalOpen = ref(false)
const editing = ref<GrantDTO | null>(null)
const subjectType = ref<'user' | 'group'>('group')
const subjectId = ref('')
const channels = ref<Channel[]>([])
const saving = ref(false)
const formError = ref('')

const subjectOptions = computed(() => {
  if (subjectType.value === 'group') return groups.value.map((g) => ({ id: g.id, label: g.name, meta: `${g.memberCount} 位成员 · ${g.description || '暂无描述'}` }))
  return users.value.map((u) => ({ id: u.id, label: u.name, meta: `${u.title || '成员'} · ${u.email}` }))
})

const existingForSubject = computed(() => grants.value.find((g) => g.subjectType === subjectType.value && g.subjectId === subjectId.value))

function openAdd() {
  editing.value = null
  formError.value = ''
  subjectType.value = 'group'
  subjectId.value = ''
  channels.value = [...allowedChannels.value]
  modalOpen.value = true
}

function openEdit(g: GrantDTO) {
  editing.value = g
  formError.value = ''
  subjectType.value = g.subjectType
  subjectId.value = g.subjectId
  channels.value = [...g.channels]
  modalOpen.value = true
}

function onSubjectTypeChange(t: 'user' | 'group') {
  subjectType.value = t
  subjectId.value = ''
  channels.value = [...allowedChannels.value]
}

watch(subjectId, () => {
  if (editing.value) return
  const ex = existingForSubject.value
  if (ex) channels.value = [...ex.channels]
})

function toggleChannel(c: Channel) {
  if (channels.value.includes(c)) channels.value = channels.value.filter((x) => x !== c)
  else channels.value = [...channels.value, c]
}

async function save() {
  if (saving.value) return
  formError.value = ''
  if (!subjectId.value) {
    formError.value = editing.value ? '授权对象无效' : '请选择要授权的成员或分组'
    return
  }
  if (!channels.value.length) {
    formError.value = '请至少选择一种会话通道'
    return
  }
  saving.value = true
  try {
    if (editing.value) {
      await api.patch(`/api/access/grants/${editing.value.id}`, { channels: channels.value })
      toast.success('授权通道已更新')
    } else {
      await api.post('/api/access/grants', { resourceId: props.resourceId, subjectType: subjectType.value, subjectId: subjectId.value, channels: channels.value })
      toast.success('已开放所选会话通道')
    }
    modalOpen.value = false
    await load()
    emit('update')
  } catch (err: any) {
    formError.value = err instanceof Error ? err.message : '保存授权失败'
  } finally {
    saving.value = false
  }
}

// ---------------- Remove (two-step confirm) ----------------
const confirmId = ref<string | null>(null)
let confirmTimer: number | undefined
const removingId = ref<string | null>(null)

async function askRemove(g: GrantDTO) {
  if (confirmId.value !== g.id) {
    confirmId.value = g.id
    if (confirmTimer) window.clearTimeout(confirmTimer)
    confirmTimer = window.setTimeout(() => {
      if (confirmId.value === g.id) confirmId.value = null
    }, 3400)
    return
  }
  confirmId.value = null
  removingId.value = g.id
  try {
    await api.del(`/api/access/grants/${g.id}`)
    grants.value = grants.value.filter((x) => x.id !== g.id)
    toast.success(`已收回「${g.subjectName}」的访问权限`)
    emit('update')
  } catch (err) {
    toastError(err, '收回授权失败')
  } finally {
    removingId.value = null
  }
}
</script>

<template>
  <div class="card p-5">
    <div class="section-head">
      <div>
        <div class="panel-title flex items-center gap-2"><ShieldCheck :size="15" style="color: var(--accent-text)" /> 访问授权</div>
        <div class="mt-0.5 text-[11.5px] text-3">按成员或分组授权会话通道</div>
      </div>
      <button class="btn btn-primary btn-sm" @click="openAdd"><UserPlus :size="13" /> 添加授权</button>
    </div>

    <div v-if="loading" class="flex items-center justify-center gap-2 py-8 text-[12.5px] text-2">
      <Loader2 :size="15" class="animate-spin" /> 正在加载授权…
    </div>
    <div v-else-if="error" class="flex items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-[12.5px]" style="background: var(--red-soft); color: var(--red)">
      <span>{{ error }}</span>
      <button class="btn btn-sm" @click="load">重试</button>
    </div>
    <div v-else-if="!grants.length" class="rounded-xl border border-dashed px-4 py-7 text-center" style="border-color: var(--border-strong)">
      <div class="mx-auto flex h-10 w-10 items-center justify-center rounded-xl" style="background: var(--surface-2); color: var(--text-3)"><Lock :size="17" /></div>
      <div class="mt-2.5 text-[12.8px] font-bold">尚未向任何成员或分组开放</div>
      <p class="mx-auto mt-1 text-[11.5px] text-2">尚未授权，仅管理员可访问。</p>
    </div>

    <div v-else class="overflow-hidden rounded-xl border" style="border-color: var(--border)">
      <div
        v-for="(g, idx) in grants"
        :key="g.id"
        class="flex flex-wrap items-center gap-3 px-3.5 py-3"
        :style="{ borderTop: idx ? '1px solid var(--border)' : 'none', background: 'var(--surface)' }"
      >
        <span v-if="g.subjectType === 'group'" class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl" style="background: var(--violet-soft); color: var(--violet)"><UsersRound :size="17" /></span>
        <UserAvatar v-else :name="g.subjectName" :size="34" />
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <span class="truncate text-[13px] font-bold">{{ g.subjectName }}</span>
            <span class="badge" :class="g.subjectType === 'group' ? 'badge-violet' : 'badge-blue'" style="height: 18px; font-size: 9.5px">{{ g.subjectType === 'group' ? '分组' : '成员' }}</span>
          </div>
          <div class="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-3">
            <span class="truncate">{{ g.subjectMeta || (g.subjectType === 'group' ? '成员分组' : '直接授权') }}</span>
            <span>· 更新于 {{ formatRelative(g.createdAt) }}</span>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <span
            v-for="c in allowedChannels"
            :key="c"
            class="inline-flex h-[24px] items-center gap-1 rounded-md px-2 text-[10.5px] font-semibold"
            :style="g.channels.includes(c)
              ? { background: 'var(--accent-soft)', color: 'var(--accent-text)', border: '1px solid var(--accent-border)' }
              : { background: 'var(--surface-2)', color: 'var(--text-3)', border: '1px solid var(--border)', textDecoration: 'line-through' }"
          >
            <component :is="channelIcons[c]" :size="11" /> {{ CHANNEL_META[c].short }}
          </span>
        </div>
        <div class="flex items-center gap-1">
          <button class="btn btn-ghost btn-icon btn-sm" title="调整通道" @click="openEdit(g)"><Pencil :size="13" /></button>
          <button
            class="btn btn-sm"
            :class="confirmId === g.id ? 'btn-danger' : 'btn-ghost btn-icon'"
            :disabled="removingId === g.id"
            :title="'收回授权'"
            @click="askRemove(g)"
          >
            <Loader2 v-if="removingId === g.id" :size="13" class="animate-spin" />
            <Trash2 v-else :size="13" />
            <span v-if="confirmId === g.id">确认收回？</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Add/Edit modal -->
    <UiModal
      :open="modalOpen"
      :title="editing ? `调整授权 · ${editing.subjectName}` : '添加资源授权'"
      :description="editing ? '修改可用通道' : '选择授权对象与通道'"
      size="md"
      :close-on-backdrop="!saving"
      @update:open="modalOpen = $event"
    >
      <div class="grid gap-4">
        <div v-if="formError" class="flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[12.5px] leading-relaxed" style="background: var(--red-soft); border-color: color-mix(in srgb, var(--red) 26%, transparent); color: var(--red)">
          <AlertCircle :size="15" class="mt-0.5 shrink-0" /><span>{{ formError }}</span>
        </div>

        <template v-if="!editing">
          <div>
            <div class="field-label">授权对象类型</div>
            <div class="seg-tabs w-full">
              <button type="button" class="flex-1" :class="subjectType === 'group' ? 'on' : ''" @click="onSubjectTypeChange('group')"><UsersRound :size="12" class="mr-1 inline" /> 分组</button>
              <button type="button" class="flex-1" :class="subjectType === 'user' ? 'on' : ''" @click="onSubjectTypeChange('user')"><UserRound :size="12" class="mr-1 inline" /> 成员</button>
            </div>
          </div>
          <div>
            <label class="field-label" for="grant-subject">选择{{ subjectType === 'group' ? '分组' : '成员' }}</label>
            <select id="grant-subject" v-model="subjectId" class="select">
              <option value="" disabled>请选择…</option>
              <option v-for="o in subjectOptions" :key="o.id" :value="o.id">{{ o.label }} — {{ o.meta }}</option>
            </select>
            <div v-if="existingForSubject" class="field-hint" style="color: var(--amber)">该对象已有授权，保存后将更新其会话通道。</div>
          </div>
        </template>

        <div class="flex items-center gap-2.5 rounded-xl border px-3.5 py-3" style="border-color: var(--border); background: var(--surface-2)">
          <span v-if="editing?.subjectType === 'group'" class="flex h-8 w-8 items-center justify-center rounded-lg" style="background: var(--violet-soft); color: var(--violet)"><UsersRound :size="15" /></span>
          <UserAvatar v-else-if="editing" :name="editing.subjectName" :size="30" />
          <div class="min-w-0">
            <div class="truncate text-[12.8px] font-bold">{{ editing ? editing.subjectName : subjectOptions.find((o) => o.id === subjectId)?.label || '尚未选择' }}</div>
            <div class="truncate text-[11px] text-3">{{ editing ? editing.subjectMeta : subjectOptions.find((o) => o.id === subjectId)?.meta || '选择后显示详细信息' }}</div>
          </div>
        </div>

        <div>
          <div class="field-label">允许的会话通道</div>
          <div class="grid gap-2">
            <button
              v-for="c in allowedChannels"
              :key="c"
              type="button"
              class="flex items-center gap-3 rounded-xl border px-3.5 py-3 text-left transition-all"
              :style="channels.includes(c)
                ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' }
                : { borderColor: 'var(--border)', background: 'var(--surface)' }"
              @click="toggleChannel(c)"
            >
              <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" :style="channels.includes(c) ? { background: 'var(--accent)', color: 'var(--accent-ink)' } : { background: 'var(--surface-2)', color: 'var(--text-3)' }">
                <component :is="channelIcons[c]" :size="15" />
              </span>
              <span class="min-w-0 flex-1">
                <span class="block text-[12.8px] font-bold">{{ CHANNEL_META[c].label }}</span>
                <span class="block text-[11px] text-2">{{ CHANNEL_DESCRIPTION[c] }}</span>
              </span>
              <span class="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border" :style="channels.includes(c) ? { background: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--accent-ink)' } : { borderColor: 'var(--border-strong)' }">
                <Check v-if="channels.includes(c)" :size="12" :stroke-width="3" />
              </span>
            </button>
          </div>
        </div>
      </div>

      <template #footer>
        <button class="btn" :disabled="saving" @click="modalOpen = false">取消</button>
        <button class="btn btn-primary" :disabled="saving" @click="save">
          <Loader2 v-if="saving" :size="14" class="animate-spin" />
          <ShieldCheck v-else :size="14" />
          {{ saving ? '正在保存…' : editing ? '保存通道' : '确认授权' }}
        </button>
      </template>
    </UiModal>
  </div>
</template>
