<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { startAuthentication } from '@simplewebauthn/browser'
import { Fingerprint, Loader2, UserCog, UserRound, Sparkles, ArrowRight } from 'lucide-vue-next'
import AuthShell from '@/components/AuthShell.vue'
import { api } from '@/lib/api'
import { loadSession, setSessionUser, authState } from '@/lib/auth'
import { loadMeta, metaState } from '@/lib/meta'
import { toastError, useToast } from '@/lib/toast'

const router = useRouter()
const route = useRoute()
const toast = useToast()

const busy = ref<'passkey' | 'admin' | 'member' | null>(null)
const meta = computed(() => metaState.data)

const nextPath = computed(() => {
  const n = route.query.next
  return typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/app'
})

onMounted(async () => {
  const m = await loadMeta(true)
  if (m?.needsSetup) router.replace('/setup')
})

async function loginWithPasskey() {
  if (busy.value) return
  busy.value = 'passkey'
  try {
    if (!window.PublicKeyCredential) {
      throw new Error('当前浏览器不支持 Passkey（WebAuthn），请使用最新版 Chrome、Edge、Safari 或 Firefox')
    }
    const { challengeId, options } = await api.post('/api/auth/login/options', {})
    const assertion = await startAuthentication({ optionsJSON: options })
    const res = await api.post('/api/auth/login/verify', { challengeId, response: assertion })
    if (res.user) setSessionUser(res.user)
    await loadSession(true)
    toast.success(`欢迎回来，${res.user?.name || authState.user?.name || ''}`)
    await router.replace(nextPath.value)
  } catch (err: any) {
    if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') {
      toast.info('Passkey 验证已取消')
    } else if (err?.name === 'InvalidStateError') {
      toast.error('未找到可用 Passkey，请联系管理员获取邀请链接')
    } else {
      toastError(err, 'Passkey 登录失败，请重试')
    }
  } finally {
    busy.value = null
  }
}

async function demoLogin(role: 'admin' | 'member') {
  if (busy.value) return
  busy.value = role
  try {
    const res = await api.post('/api/demo/login', { role })
    if (res.user) setSessionUser(res.user)
    await loadSession(true)
    toast.success(role === 'admin' ? '已进入管理员演示模式' : '已进入成员演示模式')
    await router.replace('/app')
  } catch (err) {
    toastError(err, '演示登录失败')
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <AuthShell>
    <div class="mb-7">
      <div class="eyebrow mb-3 flex items-center gap-2"><span class="dot" style="background: var(--accent)" /> Passkey</div>
      <h2 class="text-[28px] font-[780] leading-tight tracking-[-0.035em]">登录 {{ meta?.workspaceName || 'Jump' }}</h2>
      <p class="mt-2 text-[13.5px] leading-relaxed text-2">使用本机 Windows Hello、Touch ID 或安全密钥验证身份。</p>
    </div>

    <button class="btn btn-primary btn-lg group w-full !justify-between !px-4" :disabled="!!busy" @click="loginWithPasskey">
      <span class="flex items-center gap-3">
        <span class="flex h-8 w-8 items-center justify-center rounded-lg" style="background: rgba(14, 21, 5, 0.12)">
          <Loader2 v-if="busy === 'passkey'" :size="18" class="animate-spin" />
          <Fingerprint v-else :size="19" />
        </span>
        <span class="text-[14.5px] font-bold">{{ busy === 'passkey' ? '等待 Passkey 验证…' : '使用 Passkey 登录' }}</span>
      </span>
      <ArrowRight :size="17" class="transition-transform group-hover:translate-x-0.5" />
    </button>

    <div v-if="meta?.demoMode" class="mt-8 overflow-hidden rounded-2xl border" style="border-color: var(--amber-border, color-mix(in srgb, var(--amber) 26%, transparent)); background: var(--amber-soft)">
      <div class="flex items-center gap-2 border-b px-4 py-2.5" style="border-color: color-mix(in srgb, var(--amber) 18%, transparent)">
        <Sparkles :size="14" style="color: var(--amber)" />
        <span class="text-[12px] font-bold" style="color: var(--amber)">演示模式</span>
      </div>
      <div class="p-4">
        <div class="grid gap-2 sm:grid-cols-2">
          <button class="btn !h-[42px] !justify-start !bg-[var(--surface)] !px-3 text-left" :disabled="!!busy" @click="demoLogin('admin')">
            <Loader2 v-if="busy === 'admin'" :size="16" class="shrink-0 animate-spin" />
            <UserCog v-else :size="16" class="shrink-0" style="color: var(--accent-text)" />
            <span class="min-w-0">
              <span class="block text-[12.5px] font-bold leading-tight">管理员预览</span>
              <span class="block truncate text-[10.5px] font-medium text-3">全部权限</span>
            </span>
          </button>
          <button class="btn !h-[42px] !justify-start !bg-[var(--surface)] !px-3 text-left" :disabled="!!busy" @click="demoLogin('member')">
            <Loader2 v-if="busy === 'member'" :size="16" class="shrink-0 animate-spin" />
            <UserRound v-else :size="16" class="shrink-0" style="color: var(--cyan)" />
            <span class="min-w-0">
              <span class="block text-[12.5px] font-bold leading-tight">成员预览</span>
              <span class="block truncate text-[10.5px] font-medium text-3">受限视图</span>
            </span>
          </button>
        </div>
      </div>
    </div>

    <p class="mt-8 text-center text-[12px] leading-relaxed text-3">
      首次使用？<span style="color: var(--text-2)">打开管理员发送的邀请链接即可绑定 Passkey。</span>
    </p>

    <p v-if="meta && !meta.secure" class="mt-4 text-center text-[11.5px] leading-relaxed text-3">
      当前通过 <span class="mono">{{ meta.rpID }}</span> 访问，Passkey 需要 HTTPS。
    </p>
  </AuthShell>
</template>
