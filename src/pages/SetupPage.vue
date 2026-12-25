<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { startRegistration } from '@simplewebauthn/browser'
import { ArrowRight, Building2, Fingerprint, Loader2, Mail, UserRound, AlertCircle } from 'lucide-vue-next'
import AuthShell from '@/components/AuthShell.vue'
import { api } from '@/lib/api'
import { loadSession } from '@/lib/auth'
import { loadMeta, metaState } from '@/lib/meta'
import { useToast } from '@/lib/toast'

const router = useRouter()
const toast = useToast()

const workspaceName = ref('我的工作空间')
const name = ref('')
const email = ref('')
const busy = ref(false)
const error = ref('')

const meta = computed(() => metaState.data)
const canSubmit = computed(() => workspaceName.value.trim() && name.value.trim() && email.value.trim() && !busy.value)

onMounted(async () => {
  const m = await loadMeta(true)
  if (!m?.needsSetup) router.replace('/login')
})

async function submit() {
  if (!canSubmit.value) return
  error.value = ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) {
    error.value = '请输入有效的邮箱地址'
    return
  }
  if (!window.PublicKeyCredential) {
    error.value = '当前浏览器不支持 Passkey，请使用新版 Chrome、Edge、Safari 或 Firefox'
    return
  }
  busy.value = true
  try {
    const payload = {
      workspaceName: workspaceName.value.trim(),
      name: name.value.trim(),
      email: email.value.trim().toLowerCase(),
    }
    const { challengeId, options } = await api.post('/api/auth/setup/options', payload)
    const response = await startRegistration({ optionsJSON: options })
    await api.post('/api/auth/setup/verify', { challengeId, response })
    await loadMeta(true)
    await loadSession(true)
    toast.success('工作空间已创建，Passkey 已绑定到你的管理员账号')
    await router.replace('/app')
  } catch (err: any) {
    if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') {
      error.value = 'Passkey 创建已取消，请重试'
    } else if (err?.code === 'already_initialized') {
      await loadMeta(true)
      await router.replace('/login')
    } else {
      error.value = err instanceof Error ? err.message : '初始化失败，请稍后重试'
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AuthShell>
    <div class="mb-6">
      <div class="eyebrow mb-3 flex items-center gap-2"><span class="dot" style="background: var(--accent)" /> First-run Setup</div>
      <h2 class="text-[28px] font-[780] leading-tight tracking-[-0.035em]">初始化工作空间</h2>
      <p class="mt-2 text-[13.5px] leading-relaxed text-2">创建初始管理员账号并绑定 Passkey。</p>
    </div>

    <form class="grid gap-4" @submit.prevent="submit">
      <div>
        <label class="field-label" for="setup-ws">工作空间名称</label>
        <div class="input-group">
          <Building2 :size="15" />
          <input id="setup-ws" v-model="workspaceName" class="input" maxlength="40" placeholder="例如：栖川科技 · 基础设施" autocomplete="organization" />
        </div>
      </div>
      <div class="form-grid">
        <div>
          <label class="field-label" for="setup-name">管理员姓名</label>
          <div class="input-group">
            <UserRound :size="15" />
            <input id="setup-name" v-model="name" class="input" maxlength="30" placeholder="你的姓名" autocomplete="name" />
          </div>
        </div>
        <div>
          <label class="field-label" for="setup-email">管理员邮箱</label>
          <div class="input-group">
            <Mail :size="15" />
            <input id="setup-email" v-model="email" class="input" type="email" placeholder="name@example.com" autocomplete="email" />
          </div>
        </div>
      </div>

      <div v-if="error" class="flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[12.5px] leading-relaxed" style="background: var(--red-soft); border-color: color-mix(in srgb, var(--red) 26%, transparent); color: var(--red)">
        <AlertCircle :size="15" class="mt-0.5 shrink-0" />
        <span>{{ error }}</span>
      </div>

      <button type="submit" class="btn btn-primary btn-lg mt-1 w-full" :disabled="!canSubmit">
        <Loader2 v-if="busy" :size="17" class="animate-spin" />
        <Fingerprint v-else :size="17" />
        {{ busy ? '等待系统 Passkey 验证…' : '创建 Passkey 并进入控制台' }}
        <ArrowRight v-if="!busy" :size="16" />
      </button>
    </form>

    <p v-if="meta && !meta.secure" class="mt-4 text-center text-[11.5px] leading-relaxed text-3">
      当前通过 <span class="mono">{{ meta.rpID }}</span> 访问，Passkey 需要 HTTPS。
    </p>
  </AuthShell>
</template>
