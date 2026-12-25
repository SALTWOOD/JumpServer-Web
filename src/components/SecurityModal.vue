<script setup lang="ts">
import { ref, watch } from 'vue'
import { startRegistration } from '@simplewebauthn/browser'
import { KeyRound, Plus, Trash2, Fingerprint, ShieldCheck, Laptop, RefreshCw } from 'lucide-vue-next'
import UiModal from './ui/UiModal.vue'
import { api } from '@/lib/api'
import { toastError, useToast } from '@/lib/toast'
import { formatDateTime, formatRelative } from '@/lib/format'
import { authState, loadSession } from '@/lib/auth'
import type { PasskeyDTO } from '@shared/types'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ (e: 'update:open', value: boolean): void }>()
const toast = useToast()

const passkeys = ref<PasskeyDTO[]>([])
const loading = ref(false)
const adding = ref(false)
const removingId = ref<string | null>(null)
const removeTimer = ref<number | null>(null)

async function load() {
  loading.value = true
  try {
    const data = await api.get('/api/auth/passkeys')
    passkeys.value = data.passkeys
  } catch (err) {
    toastError(err, '加载 Passkey 失败')
  } finally {
    loading.value = false
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) {
      removingId.value = null
      load()
    }
  },
)

async function addPasskey() {
  if (adding.value) return
  adding.value = true
  try {
    if (!window.PublicKeyCredential) throw new Error('当前浏览器不支持 WebAuthn / Passkey')
    const { challengeId, options } = await api.post('/api/auth/passkeys/options', {})
    const response = await startRegistration({ optionsJSON: options })
    await api.post('/api/auth/passkeys/verify', { challengeId, response })
    await loadSession(true)
    await load()
    toast.success('新的 Passkey 已绑定到你的账号')
  } catch (err: any) {
    if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') toast.info('已取消 Passkey 注册')
    else toastError(err, '添加 Passkey 失败')
  } finally {
    adding.value = false
  }
}

function askRemove(id: string) {
  if (removingId.value === id) {
    doRemove(id)
    return
  }
  removingId.value = id
  if (removeTimer.value) window.clearTimeout(removeTimer.value)
  removeTimer.value = window.setTimeout(() => {
    if (removingId.value === id) removingId.value = null
  }, 3200)
}

async function doRemove(id: string) {
  try {
    await api.del(`/api/auth/passkeys/${id}`)
    removingId.value = null
    await loadSession(true)
    await load()
    toast.success('Passkey 已移除')
  } catch (err) {
    toastError(err, '移除 Passkey 失败')
  }
}
</script>

<template>
  <UiModal :open="open" title="安全设置" description="账号仅通过 Passkey 验证" size="md" @update:open="emit('update:open', $event)">
    <div class="flex items-center gap-3 rounded-xl border p-3.5" style="background: var(--surface-2); border-color: var(--border)">
      <div class="flex h-10 w-10 items-center justify-center rounded-xl" style="background: var(--accent-soft); color: var(--accent-text)">
        <Fingerprint :size="20" />
      </div>
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2 text-[13px] font-bold">
          {{ authState.user?.name }}
          <span v-if="authState.user?.isDemo" class="badge badge-amber">演示账号</span>
        </div>
        <div class="truncate text-[12px] text-2">{{ authState.user?.email }} · {{ authState.user?.role === 'admin' ? '管理员' : '成员' }}</div>
      </div>
      <span class="badge" :class="passkeys.length ? 'badge-lime' : 'badge-amber'">
        <ShieldCheck :size="12" />{{ passkeys.length ? `${passkeys.length} 个 Passkey` : '尚未绑定' }}
      </span>
    </div>

    <div v-if="authState.user?.isDemo && !passkeys.length" class="mt-3 rounded-xl border px-3.5 py-3 text-[12px] leading-relaxed" style="background: var(--amber-soft); border-color: color-mix(in srgb, var(--amber) 22%, transparent); color: var(--text-2)">
      演示账号未预置 Passkey，可立即添加一个。
    </div>

    <div class="mt-4 flex items-center justify-between">
      <div class="eyebrow">已绑定的 Passkey</div>
      <button class="btn btn-primary btn-sm" :disabled="adding" @click="addPasskey">
        <RefreshCw v-if="adding" :size="13" class="animate-spin" />
        <Plus v-else :size="14" />
        {{ adding ? '等待验证…' : '添加 Passkey' }}
      </button>
    </div>

    <div class="mt-2.5 overflow-hidden rounded-xl border" style="border-color: var(--border)">
      <div v-if="loading" class="px-4 py-6 text-center text-[12.5px] text-3">正在读取 Passkey…</div>
      <div v-else-if="!passkeys.length" class="px-4 py-6 text-center text-[12.5px] text-2">
        尚未绑定 Passkey。
      </div>
      <div
        v-for="(pk, idx) in passkeys"
        :key="pk.id"
        class="flex items-center gap-3 px-3.5 py-3"
        :style="{ borderTop: idx ? '1px solid var(--border)' : 'none', background: 'var(--surface)' }"
      >
        <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg" style="background: var(--surface-2); color: var(--text-2)">
          <KeyRound :size="16" />
        </div>
        <div class="min-w-0 flex-1">
          <div class="truncate text-[12.8px] font-semibold">{{ pk.name }}</div>
          <div class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.3px] text-3">
            <span class="inline-flex items-center gap-1"><Laptop :size="11" />{{ pk.deviceType === 'multiDevice' ? '可同步 Passkey' : '单设备 Passkey' }}</span>
            <span>· 创建于 {{ formatDateTime(pk.createdAt) }}</span>
            <span v-if="pk.lastUsedAt">· 最近使用 {{ formatRelative(pk.lastUsedAt) }}</span>
          </div>
        </div>
        <button
          class="btn btn-sm"
          :class="removingId === pk.id ? 'btn-danger' : 'btn-ghost'"
          :title="'移除 Passkey'"
          @click="askRemove(pk.id)"
        >
          <Trash2 :size="13" />
          {{ removingId === pk.id ? '确认移除？' : '' }}
        </button>
      </div>
    </div>

    <div class="mt-4 flex items-start gap-2 text-[11.5px] leading-relaxed text-3">
      <ShieldCheck :size="14" class="mt-0.5 shrink-0" />
      <span>私钥保存在你的设备中，服务器仅保存公钥。</span>
    </div>
  </UiModal>
</template>
