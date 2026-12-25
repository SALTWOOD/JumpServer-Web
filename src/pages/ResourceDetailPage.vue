<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArrowLeft, ArrowUpRight, Monitor, Terminal, FolderOpen, Lock, ShieldCheck,
  KeyRound, Loader2, Pencil, Trash2, Activity, AlertTriangle, RefreshCw, Clock, Server, CircleDot, Power, HardDrive, Database, Globe2,
} from 'lucide-vue-next'
import { api } from '@/lib/api'
import { authState } from '@/lib/auth'
import { toastError, useToast } from '@/lib/toast'
import { formatRelative, formatDateTime } from '@/lib/format'
import { TYPE_META, CHANNEL_META, actionLabel, AUDIT_CATEGORY, AUDIT_STATUS } from '@/lib/labels'
import { CHANNEL_DESCRIPTION } from '@shared/types'
import type { AuditDTO, Channel, DesktopLaunchResult, ResourceDTO, ServerConfig, SessionDescriptor } from '@shared/types'
import ResourceGlyph from '@/components/ResourceGlyph.vue'
import StatusBadge from '@/components/StatusBadge.vue'
import ProtocolBadge from '@/components/ProtocolBadge.vue'
import EmptyState from '@/components/EmptyState.vue'
import UiModal from '@/components/ui/UiModal.vue'
import ResourceFormModal from '@/components/ResourceFormModal.vue'
import ResourceGrantsPanel from '@/components/ResourceGrantsPanel.vue'
import DesktopViewerModal from '@/components/DesktopViewerModal.vue'

const route = useRoute()
const router = useRouter()
const toast = useToast()

const id = computed(() => String(route.params.id))
const resource = ref<ResourceDTO | null>(null)
const activity = ref<AuditDTO[]>([])
const loading = ref(true)
const error = ref('')
const isAdmin = computed(() => authState.user?.role === 'admin')

const channelIcons: Record<Channel, any> = { desktop: Monitor, shell: Terminal, files: FolderOpen, sql: Database, web: Globe2 }

const formOpen = ref(false)
const testing = ref(false)
const deleteOpen = ref(false)
const deleting = ref(false)
const launching = ref<Channel | null>(null)
const waking = ref(false)
const desktopOpen = ref(false)
const desktopLaunch = ref<DesktopLaunchResult | null>(null)

async function load() {
  error.value = ''
  try {
    const data = await api.get<{ resource: ResourceDTO; activity: AuditDTO[] }>(`/api/resources/${encodeURIComponent(id.value)}`)
    resource.value = data.resource
    activity.value = data.activity
  } catch (err: any) {
    error.value = err instanceof Error ? err.message : '加载资源详情失败'
    toastError(err, '加载资源详情失败')
  } finally {
    loading.value = false
  }
}

watch(id, () => {
  loading.value = true
  load()
})
onMounted(() => {
  if (!resource.value) load()
})

function channelColor(c: Channel): string {
  const tone = CHANNEL_META[c].tone
  return `var(--${tone === 'lime' ? 'accent' : tone === 'neutral' ? 'text-2' : tone})`
}

function hasChannel(c: Channel): boolean {
  return !!resource.value?.access.channels.includes(c)
}

function viaText(): string {
  const via = resource.value?.access.via || []
  if (!via.length) return ''
  if (via.some((v) => v.type === 'admin')) return '管理员拥有全部通道'
  return `授权来源：${via.map((v) => (v.type === 'group' ? `分组 ${v.name}` : '直接授权')).join(' · ')}`
}

async function launch(s: SessionDescriptor) {
  if (launching.value || !resource.value) return
  launching.value = s.channel
  try {
    if (s.channel === 'desktop') {
      if (resource.value.isDemo && authState.demoMode) {
        const res = await api.post<DesktopLaunchResult>(`/api/connect/desktop/${encodeURIComponent(id.value)}`)
        desktopLaunch.value = res
      } else {
        desktopLaunch.value = null
      }
      desktopOpen.value = true
    } else {
      const mode = s.channel === 'shell' ? 'terminal' : s.channel === 'sql' ? 'sql' : s.channel === 'web' ? 'web' : 'files'
      await router.push(`/workspace/${id.value}/${mode}`)
    }
  } catch (err: any) {
    toastError(err, '无法打开会话')
  } finally {
    launching.value = null
  }
}

function onDesktopClose() {
  desktopOpen.value = false
  desktopLaunch.value = null
  load()
}

async function runTest() {
  if (!resource.value || testing.value) return
  testing.value = true
  try {
    const res = await api.post<{ status: ResourceDTO['status']; latencyMs: number; message: string }>(`/api/resources/${resource.value.id}/test`)
    resource.value = { ...resource.value, status: res.status, lastCheckedAt: new Date().toISOString() }
    if (res.status === 'offline') toast.warning(`健康检查未通过：${res.message}`)
    else toast.success(`健康检查通过 · ${res.latencyMs}ms · ${res.message}`)
    load()
  } catch (err) {
    toastError(err, '健康检查失败')
  } finally {
    testing.value = false
  }
}

async function wake() {
  if (!resource.value || waking.value) return
  waking.value = true
  try {
    await api.post(`/api/resources/${encodeURIComponent(resource.value.id)}/wol`)
    toast.success('已发送 WOL 唤醒包')
  } catch (err) {
    toastError(err, 'WOL 唤醒失败')
  } finally {
    waking.value = false
  }
}

function onSaved(saved: ResourceDTO) {
  resource.value = saved
  load()
}

async function confirmDelete() {
  if (!resource.value || deleting.value) return
  deleting.value = true
  try {
    const name = resource.value.name
    await api.del(`/api/resources/${resource.value.id}`)
    toast.success(`已删除资源「${name}」`)
    deleteOpen.value = false
    await router.replace('/app/resources')
  } catch (err) {
    toastError(err, '删除资源失败')
  } finally {
    deleting.value = false
  }
}

// ---------------- Admin config summary ----------------
function maskKey(key?: string): string {
  if (!key) return '未配置'
  return `${key.slice(0, 8)}…${key.slice(-4)}（已配置）`
}

const configRows = computed<{ label: string; value: string; mono?: boolean }[]>(() => {
  const r = resource.value
  if (!r || !r.config) return []
  const rows: { label: string; value: string; mono?: boolean }[] = []
  const c = r.config as ServerConfig
  if (r.type === 'website') {
    const w = r.config as any
    rows.push({ label: '入口地址', value: w.url?.startsWith('demo://') ? `演示站点 · ${w.demoSlug || w.url.replace('demo://', '')}` : w.url || '未配置', mono: true })
    rows.push({ label: '可用域白名单', value: (w.allowedHosts || []).join('、') || '未配置（拒绝全部）', mono: true })
    rows.push({ label: 'Basic 认证', value: r.secretSlots.some((s) => s.slot === 'website') ? '已托管（不展示凭据）' : '未配置' })
    rows.push({ label: '访问方式', value: '经 Jump 后端代理，Cookie 与 LocalStorage 托管在服务端，默认拒绝白名单外的域名' })
    return rows
  }
  if (r.type === 'database') {
    const db = r.config as any
    rows.push({ label: '数据库', value: 'MySQL', mono: true })
    rows.push({ label: '连接地址', value: `${db.username || ''}@${db.host || ''}:${db.port || 3306}`, mono: true })
    if (db.database) rows.push({ label: '默认库', value: db.database, mono: true })
    rows.push({ label: 'SSL', value: db.ssl ? '已启用' : '未启用' })
    rows.push({ label: '访问方式', value: '由跳板后端代理连接，支持可视化编辑与 SQL 命令行' })
    return rows
  }
  if (r.type === 'storage') {
    const st = r.config as any
    rows.push({ label: '存储协议', value: st.protocol === 's3' ? 'S3 对象存储' : 'WebDAV', mono: true })
    rows.push({ label: '服务端点', value: st.endpoint || '未配置', mono: true })
    if (st.protocol === 's3') {
      rows.push({ label: 'Region', value: st.region || 'us-east-1', mono: true })
      rows.push({ label: '默认 Bucket', value: st.bucket || '未限定（多桶模式）', mono: true })
    } else {
      rows.push({ label: '根路径', value: st.basePath || '/', mono: true })
      if (st.username) rows.push({ label: '登录用户名', value: st.username, mono: true })
    }
    rows.push({ label: '访问方式', value: '由跳板后端代理访问，凭据不出后端' })
    return rows
  }
  if (c.address) rows.push({ label: '主机地址', value: c.address, mono: true })
  if (c.os) rows.push({ label: '操作系统', value: c.os })
  if (c.mac) rows.push({ label: 'MAC 地址', value: c.mac, mono: true })
  if (c.desktop?.protocol === 'rustdesk') {
    const x = c.desktop.rustdesk
    if (x.mode === 'direct') {
      rows.push({ label: '图形会话', value: `RustDesk · 直连 ${x.directHost || '未填写'}:${x.directPort || 21118}${x.id ? ` · ID ${x.id}` : ''}`, mono: true })
      rows.push({ label: '桥接方式', value: 'Jump 后端直接连接主机直连端口（明文 TCP，无 rendezvous / 中继 / 流加密）' })
    } else {
      rows.push({ label: '图形会话', value: `RustDesk · ID ${x.id || '未配置'} · ${x.mode === 'self' ? '自建服务器' : '官方公共服务器'}`, mono: true })
      if (x.mode === 'self') {
        rows.push({ label: 'hbbs / 中继', value: `${x.server || '未填写'}${x.relay ? ` · ${x.relay}` : ' · 使用服务器返回的中继'}`, mono: true })
        rows.push({ label: 'Public Key', value: maskKey(x.publicKey), mono: true })
      }
      rows.push({ label: '桥接方式', value: 'Jump 后端完成 rendezvous / relay / 加密握手与视频流转译' })
    }
  }
  const s = c.shell
  if (s) {
    if (s.protocol === 'ssh') {
      rows.push({ label: '命令行会话', value: `SSH · ${s.username || ''}@${s.host || ''}:${s.port || 22} · ${s.authType === 'key' ? '公钥认证' : '密码认证'}`, mono: true })
    } else {
      const ov = s.rustdesk
      const custom = ov && Object.keys(ov).length ? `自定义覆盖：${[ov.id ? `ID ${ov.id}` : '', ov.mode ? `模式 ${ov.mode === 'self' ? '自建' : ov.mode === 'direct' ? '直连' : '官方'}` : '', ov.server ? `服务器 ${ov.server}` : '', ov.relay ? `中继 ${ov.relay}` : '', ov.directHost ? `地址 ${ov.directHost}${ov.directPort ? `:${ov.directPort}` : ''}` : ''].filter(Boolean).join(' / ')}` : '复用图形会话的 RustDesk 连接配置'
      rows.push({ label: '命令行会话', value: `RustDesk 终端 · ${custom}` })
    }
  }
  const f = c.files
  if (f) {
    if (f.protocol === 'sftp') {
      rows.push({ label: '文件管理', value: `SFTP · ${f.username || ''}@${f.host || ''}:${f.port || 22} · 根目录 ${f.rootPath || '/'}`, mono: true })
    } else {
      const ov = f.rustdesk
      const custom = ov && Object.keys(ov).length ? `自定义覆盖：${[ov.id ? `ID ${ov.id}` : '', ov.mode ? `模式 ${ov.mode === 'self' ? '自建' : ov.mode === 'direct' ? '直连' : '官方'}` : '', ov.server ? `服务器 ${ov.server}` : '', ov.relay ? `中继 ${ov.relay}` : '', ov.directHost ? `地址 ${ov.directHost}${ov.directPort ? `:${ov.directPort}` : ''}` : ''].filter(Boolean).join(' / ')}` : '复用图形会话的 RustDesk 连接配置'
      rows.push({ label: '文件管理', value: `RustDesk 文件传输 · 根目录 ${f.rootPath || '/'} · ${custom}` })
    }
  }
  return rows
})

const slotLabels: Record<string, string> = { desktop: '图形会话密码', shell: '命令行凭据', files: '文件管理凭据', storage: '存储池凭据', database: '数据库密码', website: '站点访问凭据' }
const kindLabels: Record<string, string> = { password: '密码', key: 'SSH 私钥', s3: 'S3 密钥对', basic: '用户名 + 密码' }

const allowedCount = computed(() => resource.value?.access.channels.length || 0)
const totalChannels = computed(() => resource.value?.sessions.length || 0)
</script>

<template>
  <div class="page page-narrow">
    <RouterLink to="/app/resources" class="btn btn-ghost btn-sm -ml-2 mb-4"><ArrowLeft :size="14" /> 返回资源</RouterLink>

    <!-- Loading -->
    <div v-if="loading" class="grid gap-4">
      <div class="shimmer h-[148px]" />
      <div class="grid gap-4 md:grid-cols-3">
        <div v-for="i in 3" :key="i" class="shimmer h-[184px]" />
      </div>
      <div class="shimmer h-[200px]" />
    </div>

    <EmptyState v-else-if="error && !resource" :icon="AlertTriangle" title="无法打开资源" :description="error">
      <button class="btn btn-primary" @click="load"><RefreshCw :size="14" /> 重试</button>
      <RouterLink to="/app/resources" class="btn">返回资源列表</RouterLink>
    </EmptyState>

    <template v-else-if="resource">
      <!-- Header -->
      <section class="relative mb-5 overflow-hidden rounded-[20px] border p-6" style="border-color: var(--border); background: var(--surface)">
        <div class="auth-grid pointer-events-none absolute inset-0 opacity-50" />
        <div class="pointer-events-none absolute -right-10 -top-20 h-[260px] w-[260px] rounded-full" :style="{ background: `radial-gradient(closest-side, color-mix(in srgb, ${TYPE_META[resource.type].color} 22%, transparent), transparent)` }" />
        <div class="relative flex flex-wrap items-start justify-between gap-5">
          <div class="min-w-0 flex-1">
            <div class="flex items-start gap-4">
              <ResourceGlyph :type="resource.type" :size="52" :icon-size="24" />
              <div class="min-w-0">
                <div class="mb-2 flex flex-wrap items-center gap-2">
                  <span class="badge" :class="`badge-${TYPE_META[resource.type].tone}`">{{ TYPE_META[resource.type].label }}</span>
                  <StatusBadge :status="resource.status" />
                  <span v-if="resource.isDemo" class="badge badge-amber">演示资源</span>
                  <span class="badge" style="background: var(--surface-2)">ID · {{ resource.id }}</span>
                </div>
                <h1 class="text-[25px] font-[780] leading-tight tracking-[-0.03em]">{{ resource.name }}</h1>
                <p class="mt-2 max-w-[620px] text-[13px] leading-relaxed text-2">{{ resource.description || '暂无描述' }}</p>
                <div v-if="resource.tags.length" class="mt-3 flex flex-wrap gap-1.5">
                  <span v-for="t in resource.tags" :key="t" class="tag"># {{ t }}</span>
                </div>
              </div>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button v-if="resource.wolEnabled && allowedCount" class="btn btn-sm" :disabled="waking" @click="wake">
              <Loader2 v-if="waking" :size="13" class="animate-spin" />
              <Power v-else :size="14" /> {{ waking ? '发送中…' : '网络唤醒' }}
            </button>
            <template v-if="isAdmin">
              <button class="btn btn-sm" :disabled="testing" @click="runTest">
                <Loader2 v-if="testing" :size="13" class="animate-spin" />
                <Activity v-else :size="14" /> {{ testing ? '检测中…' : '健康检查' }}
              </button>
              <button class="btn btn-sm" @click="formOpen = true"><Pencil :size="13" /> 编辑配置</button>
              <button class="btn btn-sm btn-danger" @click="deleteOpen = true"><Trash2 :size="13" /> 删除</button>
            </template>
          </div>
        </div>
        <div class="relative mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t pt-3.5 text-[11.5px] text-3" style="border-color: var(--border)">
          <span class="inline-flex items-center gap-1.5"><Clock :size="12" /> 更新于 {{ formatRelative(resource.updatedAt) }}</span>
          <span v-if="resource.lastCheckedAt">· 最近检测 {{ formatDateTime(resource.lastCheckedAt) }}</span>
          <span>· 你拥有 {{ allowedCount }} / {{ totalChannels }} 个会话通道</span>
          <span v-if="viaText()" class="inline-flex items-center gap-1.5">· <ShieldCheck :size="12" /> {{ viaText() }}</span>
        </div>
      </section>

      <!-- No access -->
      <div v-if="!allowedCount" class="card">
        <EmptyState :icon="Lock" title="暂无访问权限" description="请联系管理员在「访问控制」中授权。" />
      </div>

      <template v-else>
        <!-- Sessions -->
        <section class="mb-5">
          <div class="section-head">
            <h2 class="text-[16px] font-bold tracking-[-0.02em]">会话通道</h2>
            <span class="badge badge-lime"><ShieldCheck :size="11" /> 已授权 {{ allowedCount }} 个通道</span>
          </div>

          <div class="grid gap-4" :class="resource.sessions.length >= 3 ? 'lg:grid-cols-3' : 'md:grid-cols-2'">
            <article
              v-for="s in resource.sessions"
              :key="s.channel"
              class="card card-hover relative flex flex-col p-5"
              :style="!hasChannel(s.channel) ? { opacity: 0.78 } : {}"
            >
              <div class="flex items-center gap-3">
                <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" :style="{ background: `color-mix(in srgb, ${channelColor(s.channel)} 12%, transparent)`, color: channelColor(s.channel) }">
                  <component :is="channelIcons[s.channel]" :size="19" :stroke-width="1.9" />
                </span>
                <div class="min-w-0 flex-1">
                  <div class="text-[13.5px] font-bold">{{ s.title }}</div>
                  <div class="text-[11px] text-3">{{ CHANNEL_META[s.channel].label }} · {{ s.protocolLabel }}</div>
                </div>
                <ProtocolBadge :protocol="s.protocol" :protocol-label="s.protocolLabel" :channel="s.channel" />
              </div>

              <div class="mt-3.5 rounded-xl border px-3 py-2.5" style="border-color: var(--border); background: var(--surface-2)">
                <div class="mono truncate text-[12px] font-semibold" :title="s.summary">{{ s.summary }}</div>
                <div v-if="s.detail" class="mt-1 line-clamp-2 text-[11px] leading-relaxed text-2">{{ s.detail }}</div>
              </div>

              <p class="mt-3 text-[11.5px] leading-relaxed text-2">{{ CHANNEL_DESCRIPTION[s.channel] }}</p>

              <div class="mt-4 flex items-center justify-between gap-2 border-t pt-3.5" style="border-color: var(--border)">
                <template v-if="hasChannel(s.channel)">
                  <span class="inline-flex items-center gap-1.5 text-[11px] font-semibold" style="color: var(--green)"><CircleDot :size="11" /> 已授权</span>
                  <button class="btn btn-primary btn-sm" :disabled="!!launching" @click="launch(s)">
                    <Loader2 v-if="launching === s.channel" :size="13" class="animate-spin" />
                    <ArrowUpRight v-else :size="14" />
                    {{ launching === s.channel ? '正在建立…' : s.channel === 'desktop' ? '打开图形会话' : s.channel === 'shell' ? '打开终端' : s.channel === 'sql' ? '打开 SQL 控制台' : s.channel === 'web' ? '打开网站会话' : '打开文件管理' }}
                  </button>
                </template>
                <template v-else>
                  <span class="inline-flex items-center gap-1.5 text-[11px] font-semibold text-3"><Lock :size="11" /> 未授权该通道</span>
                  <span class="text-[11px] text-3">联系管理员开放</span>
                </template>
              </div>
            </article>
          </div>
        </section>

        <!-- Admin sections -->
        <template v-if="isAdmin">
          <section class="mb-5 grid gap-4 lg:grid-cols-2">
            <!-- Config -->
            <div class="card p-5">
              <div class="section-head">
                <div>
                  <div class="panel-title flex items-center gap-2"><Server :size="15" style="color: var(--accent-text)" /> 连接配置</div>
                  <div class="mt-0.5 text-[11.5px] text-3">仅管理员可见</div>
                </div>
                <button class="btn btn-ghost btn-sm" @click="formOpen = true"><Pencil :size="12" /> 编辑</button>
              </div>
              <dl class="grid gap-0">
                <div v-for="(row, i) in configRows" :key="row.label" class="flex items-start justify-between gap-5 py-2.5" :style="{ borderTop: i ? '1px solid var(--border)' : 'none' }">
                  <dt class="w-[104px] shrink-0 text-[12px] text-3">{{ row.label }}</dt>
                  <dd class="min-w-0 break-all text-right text-[12.2px] font-semibold" :class="row.mono ? 'mono text-[11.8px]' : ''">{{ row.value }}</dd>
                </div>
              </dl>
              <div v-if="resource.lastError" class="mt-3 rounded-xl px-3 py-2.5 text-[11.5px] leading-relaxed" style="background: var(--red-soft); color: var(--red)">
                最近一次错误：{{ resource.lastError }}
              </div>
            </div>

            <!-- Vault slots -->
            <div class="card p-5">
              <div class="section-head">
                <div>
                  <div class="panel-title flex items-center gap-2"><KeyRound :size="15" style="color: var(--accent-text)" /> 托管凭据</div>
                  <div class="mt-0.5 text-[11.5px] text-3">AES-256-GCM 加密存储</div>
                </div>
                <span class="badge badge-lime"><Lock :size="11" /> 不可读取明文</span>
              </div>
              <div v-if="!resource.secretSlots.length" class="rounded-xl border border-dashed px-4 py-7 text-center text-[12px] text-2" style="border-color: var(--border-strong)">
                该资源没有托管凭据。
              </div>
              <div v-else class="grid gap-2">
                <div v-for="slot in resource.secretSlots" :key="slot.slot" class="flex items-center gap-3 rounded-xl border px-3.5 py-3" style="border-color: var(--border); background: var(--surface-2)">
                  <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg" style="background: var(--accent-soft); color: var(--accent-text)"><KeyRound :size="15" /></span>
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-2">
                      <span class="text-[12.8px] font-bold">{{ slotLabels[slot.slot] || slot.slot }}</span>
                      <span class="badge" style="height: 18px; font-size: 9.5px">{{ kindLabels[slot.kind || ''] || slot.kind || '凭据' }}</span>
                    </div>
                    <div class="mt-0.5 text-[11px] text-3">轮换于 {{ formatDateTime(slot.updatedAt) }} · 仅跳板服务进程可解密</div>
                  </div>
                  <ShieldCheck :size="16" class="shrink-0" style="color: var(--green)" />
                </div>
              </div>
            </div>
          </section>

          <!-- Grants -->
          <section class="mb-5">
            <ResourceGrantsPanel :resource-id="resource.id" :resource-type="resource.type" />
          </section>
        </template>

        <!-- Activity -->
        <section class="card p-5">
          <div class="section-head">
            <div>
              <div class="panel-title">最近活动</div>
              <div class="mt-0.5 text-[11.5px] text-3">最新记录</div>
            </div>
            <RouterLink v-if="isAdmin" to="/app/audit" class="text-[11.5px] font-semibold" style="color: var(--accent-text)">查看全部审计 →</RouterLink>
          </div>
          <div v-if="!activity.length" class="py-7 text-center text-[12.5px] text-2">暂无活动记录</div>
          <div v-else class="overflow-hidden rounded-xl border" style="border-color: var(--border)">
            <div
              v-for="(a, idx) in activity"
              :key="a.id"
              class="flex items-start gap-3 px-3.5 py-3"
              :style="{ borderTop: idx ? '1px solid var(--border)' : 'none', background: 'var(--surface)' }"
            >
              <span class="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full" :style="{ background: a.status === 'success' ? 'var(--green)' : a.status === 'failed' ? 'var(--red)' : 'var(--amber)' }" />
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-[12.5px] font-bold">{{ actionLabel(a.action) }}</span>
                  <span class="badge" :class="`badge-${AUDIT_CATEGORY[a.category]?.tone || 'neutral'}`" style="height: 18px; font-size: 9.5px">{{ AUDIT_CATEGORY[a.category]?.label || a.category }}</span>
                  <span class="badge" :class="`badge-${AUDIT_STATUS[a.status]?.tone || 'neutral'}`" style="height: 18px; font-size: 9.5px">{{ AUDIT_STATUS[a.status]?.label || a.status }}</span>
                </div>
                <div class="mt-1 text-[12px] leading-relaxed text-2">{{ a.detail || a.targetName }}</div>
                <div class="mt-1 text-[10.5px] text-3">{{ a.actorName }} · {{ formatDateTime(a.createdAt) }} · {{ a.ip || '—' }}</div>
              </div>
            </div>
          </div>
        </section>
      </template>

      <!-- Edit modal -->
      <ResourceFormModal v-model:open="formOpen" :resource="resource" @saved="onSaved" />

      <!-- Desktop viewer -->
      <DesktopViewerModal
        :open="desktopOpen"
        :resource-id="resource.id"
        :resource-name="resource.name"
        :demo="resource.isDemo && !!desktopLaunch"
        :demo-launch="desktopLaunch"
        @close="onDesktopClose"
      />

      <!-- Delete modal -->
      <UiModal :open="deleteOpen" title="删除资源" size="sm" :close-on-backdrop="!deleting" @update:open="deleteOpen = $event">
        <div class="flex items-start gap-3 rounded-xl border p-3.5" style="border-color: color-mix(in srgb, var(--red) 26%, transparent); background: var(--red-soft)">
          <AlertTriangle :size="18" class="mt-0.5 shrink-0" style="color: var(--red)" />
          <div class="text-[12.5px] leading-relaxed">
            确定删除资源 <span class="font-bold">{{ resource.name }}</span> 吗？此操作不可撤销。
          </div>
        </div>
        <template #footer>
          <button class="btn" :disabled="deleting" @click="deleteOpen = false">取消</button>
          <button class="btn btn-danger" :disabled="deleting" @click="confirmDelete">
            <Loader2 v-if="deleting" :size="14" class="animate-spin" />
            <Trash2 v-else :size="14" /> {{ deleting ? '正在删除…' : '确认删除' }}
          </button>
        </template>
      </UiModal>
    </template>
  </div>
</template>
