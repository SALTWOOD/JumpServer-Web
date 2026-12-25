<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import {
  Settings, Save, RotateCcw, ShieldCheck, KeyRound, CircleAlert, Clock, Radio, Lock,
} from 'lucide-vue-next'
import { api } from '@/lib/api'
import { useToast, toastError } from '@/lib/toast'
import { refreshSession, authState } from '@/lib/auth'
import EmptyState from '@/components/EmptyState.vue'

const toast = useToast()

interface SettingsDTO {
  workspaceName: string
  demoMode: boolean
  version: string
  passkeyOnly: boolean
  sessionTtlDays: number
  vault: { secrets: number; encrypted: boolean; algorithm: string }
  rustdeskBridge: { transport: string; videoCodecs: string[]; note: string }
  adminName: string
}

const settings = ref<SettingsDTO | null>(null)
const loading = ref(true)
const error = ref('')
const saving = ref(false)
const formError = ref('')
const form = reactive({ workspaceName: '' })
const initial = reactive({ workspaceName: '' })

async function load() {
  loading.value = true
  error.value = ''
  try {
    const res = await api.get<SettingsDTO>('/api/settings')
    settings.value = res
    form.workspaceName = res.workspaceName
    initial.workspaceName = res.workspaceName
    formError.value = ''
  } catch (err: any) {
    error.value = err instanceof Error ? err.message : '加载系统设置失败'
    toastError(err, '加载系统设置失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

const nameError = computed(() => {
  const v = form.workspaceName.trim()
  if (!v) return '工作空间名称不能为空'
  if (v.length > 40) return '工作空间名称不能超过 40 个字符'
  return ''
})
const dirty = computed(() => form.workspaceName.trim() !== initial.workspaceName.trim())
const canSave = computed(() => dirty.value && !nameError.value && !saving.value)

function resetForm() {
  form.workspaceName = initial.workspaceName
  formError.value = ''
}

async function save() {
  if (!canSave.value) return
  saving.value = true
  formError.value = ''
  try {
    const payload: { workspaceName?: string } = {}
    if (form.workspaceName.trim() !== initial.workspaceName.trim()) payload.workspaceName = form.workspaceName.trim()
    await api.patch('/api/settings', payload)
    initial.workspaceName = form.workspaceName.trim()
    toast.success('系统设置已保存')
    await refreshSession()
    await load()
  } catch (err: any) {
    formError.value = err instanceof Error ? err.message : '保存失败'
    toastError(err, '保存系统设置失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="page page-narrow">
    <div class="page-header">
      <div>
        <div class="eyebrow">系统</div>
        <h1 class="page-title">系统设置</h1>
        <p class="page-desc">工作空间与运行状态</p>
      </div>
    </div>

    <div v-if="loading" class="grid gap-4 lg:grid-cols-[1.15fr_.85fr]">
      <div class="shimmer h-[260px]" />
      <div class="grid gap-4">
        <div class="shimmer h-[120px]" />
        <div class="shimmer h-[120px]" />
      </div>
    </div>

    <EmptyState v-else-if="error && !settings" :icon="CircleAlert" title="无法加载系统设置" :description="error">
      <button class="btn btn-primary" @click="load">重试</button>
    </EmptyState>

    <div v-else-if="settings" class="grid items-start gap-4 lg:grid-cols-[1.15fr_.85fr]">
      <!-- left: workspace settings -->
      <div class="card p-5">
        <div class="section-head">
          <div>
            <div class="panel-title flex items-center gap-2"><Settings :size="16" style="color: var(--accent-text)" /> 工作空间</div>
          </div>
          <span class="badge badge-lime"><ShieldCheck :size="11" /> Passkey-only</span>
        </div>

        <div v-if="formError" class="mb-3 flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[12px] leading-relaxed" style="border-color: color-mix(in srgb, var(--red) 30%, transparent); background: var(--red-soft)">
          <CircleAlert :size="14" class="mt-0.5 shrink-0" style="color: var(--red)" />
          <span>{{ formError }}</span>
        </div>

        <div>
          <label class="field-label" for="set-name">工作空间名称</label>
          <input id="set-name" v-model="form.workspaceName" class="input" maxlength="60" placeholder="例如 栖川科技" autocomplete="off" @keyup.enter="save" />
          <div v-if="form.workspaceName.trim() !== initial.workspaceName" class="mt-1.5 flex items-center gap-1.5 text-[11.5px]" :style="{ color: nameError ? 'var(--red)' : 'var(--text-3)' }">
            <CircleAlert v-if="nameError" :size="12" />
            <span>{{ nameError }}</span>
          </div>
        </div>

        <div class="mt-4 flex items-center justify-end gap-2">
          <button type="button" class="btn btn-sm" :disabled="!dirty || saving" @click="resetForm">
            <RotateCcw :size="13" /> 重置
          </button>
          <button type="button" class="btn btn-primary btn-sm" :disabled="!canSave" @click="save">
            <Save :size="13" /> {{ saving ? '保存中…' : '保存设置' }}
          </button>
        </div>

        <div class="mt-5 grid gap-2.5 border-t pt-4 text-[12px] sm:grid-cols-2" style="border-color: var(--border)">
          <div class="rounded-xl border px-3.5 py-3" style="border-color: var(--border); background: var(--surface-2)">
            <div class="flex items-center gap-1.5 text-[11px] font-semibold text-3"><KeyRound :size="12" /> 登录方式</div>
            <div class="mt-1 font-bold">仅 Passkey（WebAuthn）</div>
            <div class="mt-0.5 text-[11px] text-3">无密码登录入口</div>
          </div>
          <div class="rounded-xl border px-3.5 py-3" style="border-color: var(--border); background: var(--surface-2)">
            <div class="flex items-center gap-1.5 text-[11px] font-semibold text-3"><Clock :size="12" /> 会话有效期</div>
            <div class="mt-1 font-bold">{{ settings.sessionTtlDays }} 天</div>
            <div class="mt-0.5 text-[11px] text-3">HttpOnly Cookie 会话</div>
          </div>
        </div>
      </div>

      <!-- right: status -->
      <div class="grid gap-4">
        <div class="card p-5">
          <div class="panel-title flex items-center gap-2"><Lock :size="15" style="color: var(--accent-text)" /> 托管凭据保险库</div>
          <div class="mt-3 space-y-2 text-[12.5px]">
            <div class="row-between">
              <span class="text-2">加密算法</span>
              <span class="badge badge-lime">{{ settings.vault.algorithm }}</span>
            </div>
            <div class="row-between">
              <span class="text-2">已托管条目</span>
              <span class="num font-bold">{{ settings.vault.secrets }} 项</span>
            </div>
            <div class="row-between">
              <span class="text-2">密文格式</span>
              <span class="badge" :class="settings.vault.encrypted ? 'badge-lime' : 'badge-amber'">{{ settings.vault.encrypted ? 'v1 信封格式' : '尚无凭据' }}</span>
            </div>
          </div>
        </div>

        <div class="card p-5">
          <div class="panel-title flex items-center gap-2"><Radio :size="15" style="color: var(--violet)" /> RustDesk 桥接</div>
          <div class="mt-3 space-y-2 text-[12.5px]">
            <div class="row-between">
              <span class="text-2">运行模式</span>
              <span class="badge" :class="settings.demoMode ? 'badge-amber' : 'badge-lime'">{{ settings.demoMode ? '演示模式（含示例资源）' : '生产模式' }}</span>
            </div>
            <div class="row-between">
              <span class="text-2">桥接链路</span>
              <span class="mono text-[11.5px] font-semibold">JUMP → hbbs / hbbr → host</span>
            </div>
            <div class="row-between">
              <span class="text-2">视频编码</span>
              <span class="mono text-[11.5px] font-semibold">{{ settings.rustdeskBridge.videoCodecs.join(' / ') }}</span>
            </div>
            <div class="row-between">
              <span class="text-2">版本</span>
              <span class="mono text-[11.5px] font-semibold">v{{ settings.version }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
