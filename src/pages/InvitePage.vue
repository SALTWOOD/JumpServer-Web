<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { startRegistration } from '@simplewebauthn/browser'
import { AlertCircle, ArrowRight, CalendarClock, Fingerprint, Loader2, Mail, UserRound, ArrowLeft } from 'lucide-vue-next'
import AuthShell from '@/components/AuthShell.vue'
import { api } from '@/lib/api'
import { loadSession, authState } from '@/lib/auth'
import { loadMeta } from '@/lib/meta'
import { useToast } from '@/lib/toast'
import { formatDateTime } from '@/lib/format'

interface InviteInfo {
  name: string
  email: string
  title: string
  role: 'admin' | 'member'
  groups: string[]
  expiresAt: string
  workspaceName: string
}

const route = useRoute()
const router = useRouter()
const toast = useToast()
const token = computed(() => String(route.params.token || ''))

const loading = ref(true)
const invite = ref<InviteInfo | null>(null)
const loadError = ref('')
const name = ref('')
const busy = ref(false)
const error = ref('')

const canSubmit = computed(() => !!invite.value && name.value.trim().length > 0 && !busy.value)

onMounted(async () => {
  await loadMeta(true)
  await loadSession()
  try {
    const data = await api.get<InviteInfo>(`/api/invites/${encodeURIComponent(token.value)}`)
    invite.value = data
    name.value = data.name || ''
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : '邀请链接无效'
  } finally {
    loading.value = false
  }
})

async function accept() {
  if (!canSubmit.value) return
  error.value = ''
  if (!window.PublicKeyCredential) {
    error.value = '当前浏览器不支持 Passkey，请使用新版 Chrome、Edge、Safari 或 Firefox'
    return
  }
  busy.value = true
  try {
    const { challengeId, options } = await api.post(`/api/invites/${encodeURIComponent(token.value)}/register/options`, { name: name.value.trim() })
    const response = await startRegistration({ optionsJSON: options })
    await api.post(`/api/invites/${encodeURIComponent(token.value)}/register/verify`, { challengeId, response })
    await loadSession(true)
    await loadMeta(true)
    toast.success(`欢迎加入 ${invite.value?.workspaceName || '工作空间'}，Passkey 已绑定`)
    await router.replace('/app')
  } catch (err: any) {
    if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') {
      error.value = 'Passkey 创建已取消，请重试'
    } else if (err?.code === 'invite_used' || err?.code === 'invite_expired') {
      loadError.value = err.message || '邀请已失效'
      invite.value = null
    } else {
      error.value = err instanceof Error ? err.message : '加入失败，请稍后重试'
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AuthShell>
    <div v-if="loading" class="flex flex-col items-center justify-center rounded-2xl border px-6 py-14" style="border-color: var(--border); background: var(--surface)">
      <Loader2 :size="22" class="animate-spin" style="color: var(--accent-text)" />
      <div class="mt-3 text-[13px] font-semibold">正在校验邀请链接…</div>
    </div>

    <template v-else-if="invite">
      <div class="mb-6">
        <div class="eyebrow mb-3 flex items-center gap-2"><span class="dot" style="background: var(--accent)" /> Invitation</div>
        <h2 class="text-[28px] font-[780] leading-tight tracking-[-0.035em]">加入 {{ invite.workspaceName }}</h2>
        <p class="mt-2 text-[13.5px] leading-relaxed text-2">{{ invite.name }}，确认姓名并绑定 Passkey 即可加入。</p>
      </div>

      <div class="mb-5 overflow-hidden rounded-2xl border" style="border-color: var(--border); background: var(--surface)">
        <div class="flex items-center gap-2 border-b px-4 py-2.5" style="border-color: var(--border); background: var(--surface-2)">
          <Mail :size="13" class="text-3" />
          <span class="text-[11.5px] font-bold text-2">邀请详情</span>
          <span class="ml-auto badge" :class="invite.role === 'admin' ? 'badge-violet' : 'badge-lime'">{{ invite.role === 'admin' ? '管理员' : '成员' }}</span>
        </div>
        <dl class="grid gap-0 text-[12.5px]">
          <div class="flex items-center justify-between gap-3 px-4 py-2.5">
            <dt class="text-3">登录邮箱</dt>
            <dd class="mono truncate text-[12px] font-semibold">{{ invite.email }}</dd>
          </div>
          <div class="flex items-center justify-between gap-3 border-t px-4 py-2.5" style="border-color: var(--border)">
            <dt class="text-3">职位</dt>
            <dd class="font-semibold">{{ invite.title || '—' }}</dd>
          </div>
          <div class="flex items-center justify-between gap-3 border-t px-4 py-2.5" style="border-color: var(--border)">
            <dt class="text-3">加入分组</dt>
            <dd class="flex flex-wrap justify-end gap-1.5">
              <span v-for="g in invite.groups" :key="g" class="tag">{{ g }}</span>
              <span v-if="!invite.groups.length" class="text-3">暂无分组</span>
            </dd>
          </div>
          <div class="flex items-center justify-between gap-3 border-t px-4 py-2.5" style="border-color: var(--border)">
            <dt class="inline-flex items-center gap-1.5 text-3"><CalendarClock :size="12" /> 有效期至</dt>
            <dd class="font-semibold">{{ formatDateTime(invite.expiresAt) }}</dd>
          </div>
        </dl>
      </div>

      <form class="grid gap-4" @submit.prevent="accept">
        <div>
          <label class="field-label" for="invite-name">显示姓名</label>
          <div class="input-group">
            <UserRound :size="15" />
            <input id="invite-name" v-model="name" class="input" maxlength="30" placeholder="你的姓名" autocomplete="name" />
          </div>
        </div>

        <div v-if="error" class="flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[12.5px] leading-relaxed" style="background: var(--red-soft); border-color: color-mix(in srgb, var(--red) 26%, transparent); color: var(--red)">
          <AlertCircle :size="15" class="mt-0.5 shrink-0" />
          <span>{{ error }}</span>
        </div>

        <button type="submit" class="btn btn-primary btn-lg w-full" :disabled="!canSubmit">
          <Loader2 v-if="busy" :size="17" class="animate-spin" />
          <Fingerprint v-else :size="17" />
          {{ busy ? '等待系统 Passkey 验证…' : '绑定 Passkey 并加入' }}
          <ArrowRight v-if="!busy" :size="16" />
        </button>
      </form>

      <p class="mt-5 text-[11.5px] text-3">邀请链接仅可使用一次，绑定后仅支持 Passkey 登录。</p>
      <p v-if="authState.user" class="mt-3 text-[11.5px] text-3">
        当前已登录为 {{ authState.user.name }}，接受邀请后将切换到新账号。
      </p>
    </template>

    <div v-else class="rounded-2xl border p-6 text-center" style="border-color: var(--border); background: var(--surface)">
      <div class="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl" style="background: var(--red-soft); color: var(--red)">
        <AlertCircle :size="22" />
      </div>
      <h2 class="mt-4 text-[17px] font-bold tracking-[-0.02em]">邀请链接不可用</h2>
      <p class="mx-auto mt-2 max-w-[320px] text-[12.5px] leading-relaxed text-2">{{ loadError || '该邀请可能已被使用、已过期或已被管理员撤销。' }}</p>
      <RouterLink to="/login" class="btn mt-5"><ArrowLeft :size="14" /> 返回登录</RouterLink>
    </div>
  </AuthShell>
</template>
