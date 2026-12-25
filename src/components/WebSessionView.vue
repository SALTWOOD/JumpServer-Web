<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  Globe2, RefreshCw, ExternalLink, Cookie, HardDrive, Trash2, Loader2, ShieldCheck, Lock, AlertCircle,
  Info, Clock, KeyRound, Database, Timer, CircleCheck, RotateCcw,
} from 'lucide-vue-next'
import ProtocolBadge from '@/components/ProtocolBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import { api } from '@/lib/api'
import { toastError, useToast } from '@/lib/toast'
import { formatRelative, formatDateTime, formatBytes } from '@/lib/format'
import type { SiteSessionDTO } from '@shared/types'

const props = defineProps<{ resourceId: string }>()
const toast = useToast()

const session = ref<SiteSessionDTO | null>(null)
const sessionLoading = ref(true)
const sessionError = ref('')
const iframeLoading = ref(true)
const frameKey = ref(0)
const tab = ref<'cookies' | 'storage'>('cookies')
const resetting = ref(false)
const confirmReset = ref(false)
let confirmTimer: number | undefined
let pollTimer: number | undefined
let loadTimer: number | undefined

const frameUrl = computed(() => `/gateway/site/${encodeURIComponent(props.resourceId)}/`)
const isDemoSite = computed(() => !!session.value?.url?.startsWith('demo://'))
const siteDisplayUrl = computed(() => session.value?.url || frameUrl.value)

async function loadSession(silent = false) {
  if (!silent) sessionLoading.value = true
  sessionError.value = ''
  try {
    session.value = await api.get<SiteSessionDTO>(`/api/sites/${encodeURIComponent(props.resourceId)}/session`)
  } catch (err: any) {
    sessionError.value = err instanceof Error ? err.message : '读取网站会话数据失败'
  } finally {
    sessionLoading.value = false
  }
}

function reloadFrame() {
  iframeLoading.value = true
  frameKey.value += 1
}

function onFrameLoad() {
  iframeLoading.value = false
  if (loadTimer) window.clearTimeout(loadTimer)
  loadTimer = window.setTimeout(() => loadSession(true), 900)
}

function refreshAll() {
  reloadFrame()
  loadSession(true)
}

function onWindowFocus() {
  loadSession(true)
}

function askReset() {
  if (resetting.value) return
  if (!confirmReset.value) {
    confirmReset.value = true
    if (confirmTimer) window.clearTimeout(confirmTimer)
    confirmTimer = window.setTimeout(() => (confirmReset.value = false), 3600)
    return
  }
  confirmReset.value = false
  doReset()
}

async function doReset() {
  resetting.value = true
  try {
    await api.post(`/api/sites/${encodeURIComponent(props.resourceId)}/reset`)
    toast.success('已清空该站点在跳板服务器上的 Cookie 与 LocalStorage')
    session.value = { ...(session.value as SiteSessionDTO), resourceId: props.resourceId, url: session.value?.url || '', cookies: [], storage: [] }
    reloadFrame()
    await loadSession(true)
  } catch (err) {
    toastError(err, '清空会话数据失败')
  } finally {
    resetting.value = false
  }
}

onMounted(() => {
  loadSession()
  pollTimer = window.setInterval(() => loadSession(true), 9000)
  window.addEventListener('focus', onWindowFocus)
})
onBeforeUnmount(() => {
  if (pollTimer) window.clearInterval(pollTimer)
  if (loadTimer) window.clearTimeout(loadTimer)
  if (confirmTimer) window.clearTimeout(confirmTimer)
  window.removeEventListener('focus', onWindowFocus)
})
watch(() => props.resourceId, () => {
  session.value = null
  reloadFrame()
  loadSession()
})

function byteSize(value: string): number {
  return new TextEncoder().encode(String(value || '')).length
}

const cookieCount = computed(() => session.value?.cookies.length || 0)
const storageCount = computed(() => session.value?.storage.length || 0)
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <!-- toolbar -->
    <div class="flex min-h-[50px] shrink-0 flex-wrap items-center gap-2 border-b px-3.5 py-2" style="border-color: var(--border); background: var(--surface)">
      <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style="background: var(--amber-soft); color: var(--amber)"><Globe2 :size="16" /></span>
      <div class="min-w-0">
        <div class="flex items-center gap-2">
          <span class="text-[13px] font-bold">网站会话</span>
          <ProtocolBadge protocol="http-proxy" protocol-label="网站代理" channel="web" />
          <span v-if="isDemoSite" class="badge badge-amber" style="height: 20px">演示内网站点</span>
        </div>
        <div class="mono mt-0.5 max-w-[460px] truncate text-[10.5px] text-3" :title="siteDisplayUrl">{{ siteDisplayUrl }}</div>
      </div>

      <div class="ml-auto flex flex-wrap items-center gap-1.5">
        <span class="badge badge-lime hidden md:inline-flex"><ShieldCheck :size="11" /> 会话数据托管在服务端</span>
        <button class="btn btn-sm" :disabled="iframeLoading" title="重新加载页面" @click="refreshAll">
          <RefreshCw :size="13" :class="iframeLoading ? 'animate-spin' : ''" /> 刷新
        </button>
        <a :href="frameUrl" target="_blank" rel="noopener noreferrer" class="btn btn-sm" title="在新标签页打开同一网站会话">
          <ExternalLink :size="13" /> 新窗口
        </a>
      </div>
    </div>

    <!-- body -->
    <div class="flex min-h-0 flex-1 flex-col lg:flex-row">
      <!-- iframe -->
      <div class="relative min-h-[280px] flex-1 overflow-hidden" style="background: #ffffff">
        <iframe
          :key="frameKey"
          :src="frameUrl"
          class="h-full w-full border-0"
          title="网站会话"
          allow="clipboard-read; clipboard-write; fullscreen"
          @load="onFrameLoad"
        />
        <Transition name="fade">
          <div v-if="iframeLoading" class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3" style="background: var(--bg)">
            <div class="flex h-12 w-12 items-center justify-center rounded-2xl" style="background: var(--amber-soft); color: var(--amber)">
              <Loader2 :size="22" class="animate-spin" />
            </div>
            <div class="text-[13px] font-bold">正在加载站点…</div>
          </div>
        </Transition>
      </div>

      <!-- Inspector -->
      <aside class="flex max-h-[46%] w-full shrink-0 flex-col border-t lg:max-h-none lg:w-[330px] lg:border-l lg:border-t-0" style="border-color: var(--border); background: var(--surface)">
        <div class="flex shrink-0 items-center gap-2 border-b px-3.5 py-2.5" style="border-color: var(--border)">
          <span class="flex h-7 w-7 items-center justify-center rounded-lg" style="background: var(--accent-soft); color: var(--accent-text)"><Lock :size="14" /></span>
          <div class="min-w-0 flex-1">
            <div class="text-[12.5px] font-bold leading-tight">会话数据</div>
            <div class="text-[10.5px] text-3">服务端加密存储</div>
          </div>
          <button class="btn btn-ghost btn-icon btn-sm" title="立即刷新会话数据" :disabled="sessionLoading" @click="loadSession(true)">
            <RefreshCw :size="13" :class="sessionLoading ? 'animate-spin' : ''" />
          </button>
        </div>

        <!-- tabs -->
        <div class="flex shrink-0 gap-1 border-b px-3 py-2" style="border-color: var(--border)">
          <button
            class="flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] font-semibold transition-colors"
            :style="tab === 'cookies' ? { background: 'var(--accent-soft)', color: 'var(--accent-text)', border: '1px solid var(--accent-border)' } : { background: 'var(--surface-2)', color: 'var(--text-2)', border: '1px solid var(--border)' }"
            @click="tab = 'cookies'"
          >
            <Cookie :size="13" /> Cookie
            <span class="num rounded px-1 text-[10px]" style="background: color-mix(in srgb, currentColor 12%, transparent)">{{ cookieCount }}</span>
          </button>
          <button
            class="flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] font-semibold transition-colors"
            :style="tab === 'storage' ? { background: 'var(--accent-soft)', color: 'var(--accent-text)', border: '1px solid var(--accent-border)' } : { background: 'var(--surface-2)', color: 'var(--text-2)', border: '1px solid var(--border)' }"
            @click="tab = 'storage'"
          >
            <HardDrive :size="13" /> LocalStorage
            <span class="num rounded px-1 text-[10px]" style="background: color-mix(in srgb, currentColor 12%, transparent)">{{ storageCount }}</span>
          </button>
        </div>

        <!-- panel content -->
        <div class="min-h-0 flex-1 overflow-y-auto p-3">
          <div v-if="sessionError && !session" class="rounded-xl px-3 py-3 text-[11.5px] leading-relaxed" style="background: var(--red-soft); color: var(--red)">
            <AlertCircle :size="14" class="mb-1 inline" /> {{ sessionError }}
            <button class="btn btn-sm mt-2" @click="loadSession()">重试</button>
          </div>

          <template v-else-if="tab === 'cookies'">
            <div v-if="!session && sessionLoading" class="grid gap-2">
              <div v-for="i in 3" :key="i" class="shimmer h-[68px]" />
            </div>
            <div v-else-if="!cookieCount" class="rounded-xl border border-dashed px-3 py-7 text-center" style="border-color: var(--border-strong)">
              <Cookie :size="20" class="mx-auto text-3" />
              <div class="mt-2 text-[12px] font-bold">还没有捕获到 Cookie</div>
              <p class="mt-1 text-[11px] leading-relaxed text-2">站点返回的 Set-Cookie 会自动加密保存，并在后续请求中注入。</p>
            </div>
            <div v-else class="grid gap-2">
              <div v-for="c in session?.cookies || []" :key="c.name + c.domain + c.path" class="rounded-xl border px-3 py-2.5" style="border-color: var(--border); background: var(--surface-2)">
                <div class="flex items-center gap-1.5">
                  <span class="mono truncate text-[12px] font-bold" :title="c.name">{{ c.name }}</span>
                  <span v-if="c.httpOnly" class="badge shrink-0" style="height: 17px; font-size: 9px; padding: 0 5px">HttpOnly</span>
                  <span v-if="c.secure" class="badge badge-green shrink-0" style="height: 17px; font-size: 9px; padding: 0 5px">Secure</span>
                </div>
                <div class="mono mt-1 truncate text-[10.5px] text-3" :title="`${c.domain}${c.path}`">{{ c.domain }}{{ c.path }}</div>
                <div class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-3">
                  <span class="mono rounded px-1.5 py-0.5" style="background: var(--surface-3); color: var(--text-2)">{{ c.valuePreview || '••••' }}</span>
                  <span>{{ formatBytes(c.size) }}</span>
                  <span>· 更新于 {{ formatRelative(c.updatedAt) }}</span>
                </div>
                <div v-if="c.expiresAt" class="mt-1 inline-flex items-center gap-1 text-[10px] text-3"><Clock :size="10" /> 过期时间 {{ formatDateTime(c.expiresAt) }}</div>
              </div>
            </div>
          </template>

          <template v-else>
            <div v-if="!session && sessionLoading" class="grid gap-2">
              <div v-for="i in 3" :key="i" class="shimmer h-[62px]" />
            </div>
            <div v-else-if="!storageCount" class="rounded-xl border border-dashed px-3 py-7 text-center" style="border-color: var(--border-strong)">
              <HardDrive :size="20" class="mx-auto text-3" />
              <div class="mt-2 text-[12px] font-bold">还没有 LocalStorage 数据</div>
              <p class="mt-1 text-[11px] leading-relaxed text-2">localStorage / sessionStorage 会同步到服务端。</p>
            </div>
            <div v-else class="grid gap-2">
              <div v-for="s in session?.storage || []" :key="s.key" class="rounded-xl border px-3 py-2.5" style="border-color: var(--border); background: var(--surface-2)">
                <div class="flex items-center gap-1.5">
                  <KeyRound :size="11" class="shrink-0" style="color: var(--accent-text)" />
                  <span class="mono truncate text-[11.8px] font-bold" :title="s.key">{{ s.key }}</span>
                </div>
                <pre class="mono mt-1.5 max-h-[76px] overflow-hidden whitespace-pre-wrap break-all text-[10.8px] leading-relaxed text-2" :title="s.value">{{ s.value }}</pre>
                <div class="mt-1 text-[10px] text-3">更新于 {{ formatRelative(s.updatedAt) }} · {{ formatBytes(byteSize(s.value)) }}</div>
              </div>
            </div>
          </template>
        </div>

        <!-- footer info / reset -->
        <div class="shrink-0 border-t p-3" style="border-color: var(--border)">
          <div class="mb-2.5 flex items-center gap-2 rounded-xl px-3 py-2 text-[11px] text-2" style="background: var(--surface-2); border: 1px solid var(--border)">
            <Info :size="12" class="shrink-0 text-3" />
            <span>数据保存在跳板服务器，换设备后仍保持登录状态。</span>
          </div>
          <button
            class="btn btn-sm w-full"
            :class="confirmReset ? 'btn-danger' : ''"
            :disabled="resetting || (!cookieCount && !storageCount)"
            @click="askReset"
          >
            <Loader2 v-if="resetting" :size="13" class="animate-spin" />
            <RotateCcw v-else :size="13" />
            {{ resetting ? '正在清空…' : confirmReset ? '再次点击确认清空' : '清空会话数据' }}
          </button>
        </div>
      </aside>
    </div>
  </div>
</template>
