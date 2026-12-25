<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  Monitor, Terminal, FolderOpen, LockKeyhole, AlertCircle, Loader2, Server, HardDrive, Database, Globe2,
} from 'lucide-vue-next'
import UiModal from '@/components/ui/UiModal.vue'
import UiSwitch from '@/components/ui/UiSwitch.vue'
import SecretField from '@/components/SecretField.vue'
import { api } from '@/lib/api'
import { toastError, useToast } from '@/lib/toast'
import type {
  DatabaseConfig, ResourceConfig, ResourceDTO, ResourceType, SecretsPayload, ServerConfig, StorageConfig, WebsiteConfig, RustDeskMode, RustDeskOverride,
} from '@shared/types'

const props = defineProps<{ open: boolean; resource?: ResourceDTO | null }>()
const emit = defineEmits<{ (e: 'update:open', v: boolean): void; (e: 'saved', r: ResourceDTO): void }>()
const toast = useToast()

type OverrideMode = 'inherit' | 'public' | 'self' | 'direct'
interface OverrideForm {
  id: string
  mode: OverrideMode
  server: string
  relay: string
  publicKey: string
  directHost: string
  directPort: string
}

interface FormState {
  type: ResourceType
  name: string
  description: string
  tags: string
  os: string
  address: string
  mac: string
  storage: {
    protocol: 's3' | 'webdav'
    endpoint: string
    region: string
    bucket: string
    basePath: string
    username: string
  }
  store: {
    accessKeyId: string
    secretAccessKey: string
    davPassword: string
  }
  database: {
    host: string
    port: string
    username: string
    database: string
    ssl: boolean
    password: string
  }
  website: {
    url: string
    allowedHosts: string
    username: string
    password: string
  }
  desktop: {
    enabled: boolean
    id: string
    mode: RustDeskMode
    server: string
    relay: string
    publicKey: string
    directHost: string
    directPort: string
    password: string
  }
  shell: {
    enabled: boolean
    protocol: 'ssh' | 'rustdesk'
    host: string
    port: string
    username: string
    authType: 'password' | 'key'
    term: string
    password: string
    key: string
    passphrase: string
    ov: OverrideForm
    rdPassword: string
  }
  files: {
    enabled: boolean
    protocol: 'sftp' | 'rustdesk'
    host: string
    port: string
    username: string
    rootPath: string
    authType: 'password' | 'key'
    password: string
    key: string
    passphrase: string
    ov: OverrideForm
    rdPassword: string
  }
}

function emptyOverride(): OverrideForm {
  return { id: '', mode: 'inherit', server: '', relay: '', publicKey: '', directHost: '', directPort: '21118' }
}

function emptyState(): FormState {
  return {
    type: 'server',
    name: '',
    description: '',
    tags: '',
    os: '',
    address: '',
    mac: '',
    storage: { protocol: 's3', endpoint: '', region: 'us-east-1', bucket: '', basePath: '', username: '' },
    store: { accessKeyId: '', secretAccessKey: '', davPassword: '' },
    database: { host: '', port: '3306', username: '', database: '', ssl: false, password: '' },
    website: { url: '', allowedHosts: '', username: '', password: '' },
    desktop: { enabled: true, id: '', mode: 'public', server: '', relay: '', publicKey: '', directHost: '', directPort: '21118', password: '' },
    shell: {
      enabled: false,
      protocol: 'ssh',
      host: '',
      port: '22',
      username: '',
      authType: 'password',
      term: 'xterm-256color',
      password: '',
      key: '',
      passphrase: '',
      ov: emptyOverride(),
      rdPassword: '',
    },
    files: {
      enabled: false,
      protocol: 'sftp',
      host: '',
      port: '22',
      username: '',
      rootPath: '/',
      authType: 'password',
      password: '',
      key: '',
      passphrase: '',
      ov: emptyOverride(),
      rdPassword: '',
    },
  }
}

const state = reactive<FormState>(emptyState())
const saving = ref(false)
const formError = ref('')

const isEdit = computed(() => !!props.resource)
const configuredSlots = computed<Record<string, { slot: string; kind?: string }>>(() => {
  const out: Record<string, { slot: string; kind?: string }> = {}
  for (const s of props.resource?.secretSlots || []) out[s.slot] = s
  return out
})
const configured = (slot: 'desktop' | 'shell' | 'files' | 'storage' | 'database' | 'website') => !!configuredSlots.value[slot]

function overrideFrom(ov?: RustDeskOverride): OverrideForm {
  const o = emptyOverride()
  if (ov) {
    o.id = ov.id || ''
    o.mode = ov.mode === 'self' ? 'self' : ov.mode === 'public' ? 'public' : ov.mode === 'direct' ? 'direct' : 'inherit'
    o.server = ov.server || ''
    o.relay = ov.relay || ''
    o.publicKey = ov.publicKey || ''
    o.directHost = ov.directHost || ''
    o.directPort = String(ov.directPort || 21118)
  }
  return o
}

function loadFromResource(r: ResourceDTO | null | undefined): FormState {
  const s = emptyState()
  if (!r) return s
  s.type = r.type
  s.name = r.name
  s.description = r.description
  s.tags = (r.tags || []).join(', ')
  if (r.type === 'website') {
    const w = (r.config || {}) as WebsiteConfig
    s.website.url = w.url || ''
    s.website.allowedHosts = (w.allowedHosts || []).join('\n')
    return s
  }
  if (r.type === 'database') {
    const db = (r.config || {}) as DatabaseConfig
    s.database.host = db.host || ''
    s.database.port = String(db.port || 3306)
    s.database.username = db.username || ''
    s.database.database = db.database || ''
    s.database.ssl = !!db.ssl
    return s
  }
  if (r.type === 'storage') {
    const st = (r.config || {}) as StorageConfig
    s.storage.protocol = st.protocol === 'webdav' ? 'webdav' : 's3'
    s.storage.endpoint = st.endpoint || ''
    s.storage.region = st.region || 'us-east-1'
    s.storage.bucket = st.bucket || ''
    s.storage.basePath = st.basePath || ''
    s.storage.username = st.username || ''
    return s
  }
  const cfg = (r.config || {}) as ServerConfig
  s.os = cfg.os || ''
  s.address = cfg.address || ''
  s.mac = cfg.mac || ''
  if (cfg.desktop?.protocol === 'rustdesk') {
    const rd: any = cfg.desktop.rustdesk || {}
    s.desktop.enabled = true
    s.desktop.id = rd.id || ''
    s.desktop.mode = rd.mode === 'self' ? 'self' : rd.mode === 'direct' ? 'direct' : 'public'
    s.desktop.server = rd.server || ''
    s.desktop.relay = rd.relay || ''
    s.desktop.publicKey = rd.publicKey || rd.key || ''
    s.desktop.directHost = rd.directHost || ''
    s.desktop.directPort = String(rd.directPort || 21118)
  } else {
    s.desktop.enabled = false
  }
  if (cfg.shell) {
    s.shell.enabled = true
    s.shell.protocol = cfg.shell.protocol === 'rustdesk' ? 'rustdesk' : 'ssh'
    s.shell.host = cfg.shell.host || ''
    s.shell.port = String(cfg.shell.port || 22)
    s.shell.username = cfg.shell.username || ''
    s.shell.authType = cfg.shell.authType === 'key' ? 'key' : 'password'
    s.shell.term = cfg.shell.term || 'xterm-256color'
    s.shell.ov = overrideFrom(cfg.shell.rustdesk)
  }
  if (cfg.files) {
    s.files.enabled = true
    s.files.protocol = cfg.files.protocol === 'rustdesk' ? 'rustdesk' : 'sftp'
    s.files.host = cfg.files.host || ''
    s.files.port = String(cfg.files.port || 22)
    s.files.username = cfg.files.username || ''
    s.files.rootPath = cfg.files.rootPath || '/'
    s.files.authType = cfg.files.authType === 'key' ? 'key' : 'password'
    s.files.ov = overrideFrom(cfg.files.rustdesk)
  }
  return s
}

function reset() {
  Object.assign(state, loadFromResource(props.resource))
  formError.value = ''
  saving.value = false
}

watch(
  () => [props.open, props.resource?.id] as const,
  ([open]) => {
    if (open) reset()
  },
  { immediate: true },
)

function secretPlaceholder(slot: 'desktop' | 'shell' | 'files' | 'storage' | 'database' | 'website', fallback: string): string {
  if (isEdit.value && configured(slot)) return '已由保险库托管，留空则保持不变'
  return fallback
}

function slotConfiguredLabel(slot: 'desktop' | 'shell' | 'files' | 'storage' | 'database' | 'website'): string {
  const s = configuredSlots.value[slot]
  if (!s) return ''
  return s.kind === 'key' ? '已托管私钥' : '已托管密码'
}

function stripId(v: string): string {
  return v.replace(/\s+/g, '')
}

function buildOverride(ov: OverrideForm): RustDeskOverride | undefined {
  const out: RustDeskOverride = {}
  const id = stripId(ov.id)
  if (id) out.id = id
  if (ov.mode === 'self' || ov.mode === 'public' || ov.mode === 'direct') out.mode = ov.mode
  if (ov.mode === 'direct') {
    if (ov.directHost.trim()) out.directHost = ov.directHost.trim()
    if (ov.directPort.trim()) out.directPort = Number(ov.directPort)
  } else {
    if (ov.server.trim()) out.server = ov.server.trim()
    if (ov.relay.trim()) out.relay = ov.relay.trim()
    if (ov.publicKey.trim()) out.publicKey = stripId(ov.publicKey)
  }
  return Object.keys(out).length ? out : undefined
}

function buildConfig(): ResourceConfig {
  if (state.type === 'website') {
    const w = state.website
    const out: WebsiteConfig = {
      url: w.url.trim(),
      allowedHosts: w.allowedHosts
        .split(/[\s,，;；]+/)
        .map((x) => x.trim())
        .filter(Boolean),
    }
    return out
  }
  if (state.type === 'database') {
    const d = state.database
    const out: DatabaseConfig = {
      protocol: 'mysql',
      host: d.host.trim(),
      port: Number(d.port) || 3306,
      username: d.username.trim(),
      ssl: d.ssl,
    }
    if (d.database.trim()) out.database = d.database.trim()
    return out
  }
  if (state.type === 'storage') {
    const st = state.storage
    const out: StorageConfig = { protocol: st.protocol, endpoint: st.endpoint.trim() }
    if (st.protocol === 's3') {
      out.region = st.region.trim() || 'us-east-1'
      if (st.bucket.trim()) out.bucket = st.bucket.trim()
    } else {
      out.basePath = st.basePath.trim() ? '/' + st.basePath.trim().replace(/^\/+|\/+$/g, '') : ''
      if (st.username.trim()) out.username = st.username.trim()
    }
    return out
  }
  const cfg: ServerConfig = {}
  if (state.os.trim()) cfg.os = state.os.trim()
  if (state.address.trim()) cfg.address = state.address.trim()
  if (state.mac.trim()) cfg.mac = state.mac.trim()

  if (state.desktop.enabled) {
    const d = state.desktop
    cfg.desktop = {
      protocol: 'rustdesk',
      rustdesk:
        d.mode === 'direct'
          ? {
              ...(stripId(d.id) ? { id: stripId(d.id) } : {}),
              mode: 'direct',
              directHost: d.directHost.trim(),
              directPort: Number(d.directPort) || 21118,
            }
          : {
              id: stripId(d.id),
              mode: d.mode,
              ...(d.mode === 'self' ? { server: d.server.trim() } : {}),
              ...(d.mode === 'self' && d.relay.trim() ? { relay: d.relay.trim() } : {}),
              ...(d.publicKey.trim() ? { publicKey: stripId(d.publicKey) } : {}),
            },
    }
  }

  if (state.shell.enabled) {
    const s = state.shell
    if (s.protocol === 'ssh') {
      cfg.shell = {
        protocol: 'ssh',
        host: s.host.trim(),
        port: Number(s.port) || 22,
        username: s.username.trim(),
        authType: s.authType,
        term: s.term.trim() || 'xterm-256color',
      }
    } else {
      const ov = buildOverride(s.ov)
      cfg.shell = { protocol: 'rustdesk', ...(ov ? { rustdesk: ov } : {}) }
    }
  }

  if (state.files.enabled) {
    const f = state.files
    const rootPath = f.rootPath.trim()
    if (f.protocol === 'sftp') {
      cfg.files = {
        protocol: 'sftp',
        host: f.host.trim(),
        port: Number(f.port) || 22,
        username: f.username.trim(),
        rootPath: rootPath || '/',
        authType: f.authType,
      }
    } else {
      const ov = buildOverride(f.ov)
      cfg.files = {
        protocol: 'rustdesk',
        ...(rootPath ? { rootPath } : {}),
        ...(ov ? { rustdesk: ov } : {}),
      }
    }
  }
  return cfg
}

function buildSecrets(): SecretsPayload {
  const out: SecretsPayload = {}
  if (state.type === 'website') {
    const w = state.website
    if (w.username.trim() && w.password.trim()) out.website = { slot: 'website', kind: 'basic', username: w.username.trim(), password: w.password.trim() }
    return out
  }
  if (state.type === 'database') {
    if (state.database.password.trim()) out.database = { slot: 'database', value: state.database.password.trim() }
    return out
  }
  if (state.type === 'storage') {
    const st = state.storage
    if (st.protocol === 's3') {
      const accessKeyId = state.store.accessKeyId.trim()
      const secretAccessKey = state.store.secretAccessKey.trim()
      if (accessKeyId && secretAccessKey) out.storage = { slot: 'storage', kind: 's3', accessKeyId, secretAccessKey }
    } else {
      const password = state.store.davPassword.trim()
      if (password) out.storage = { slot: 'storage', kind: 'basic', username: st.username.trim(), password }
    }
    return out
  }
  if (state.desktop.enabled && state.desktop.password.trim()) {
    out.desktop = { slot: 'desktop', value: state.desktop.password.trim() }
  }
  if (state.shell.enabled) {
    const s = state.shell
    if (s.protocol === 'ssh') {
      if (s.authType === 'key' && s.key.trim()) {
        out.shell = { slot: 'shell', kind: 'key', value: s.key.trim(), passphrase: s.passphrase }
      } else if (s.authType === 'password' && s.password.trim()) {
        out.shell = { slot: 'shell', value: s.password.trim() }
      }
    } else if (s.rdPassword.trim()) {
      out.shell = { slot: 'shell', value: s.rdPassword.trim() }
    }
  }
  if (state.files.enabled) {
    const f = state.files
    if (f.protocol === 'sftp') {
      if (f.authType === 'key' && f.key.trim()) {
        out.files = { slot: 'files', kind: 'key', value: f.key.trim(), passphrase: f.passphrase }
      } else if (f.authType === 'password' && f.password.trim()) {
        out.files = { slot: 'files', value: f.password.trim() }
      }
    } else if (f.rdPassword.trim()) {
      out.files = { slot: 'files', value: f.rdPassword.trim() }
    }
  }
  return out
}

function validate(): string | null {
  if (!state.name.trim()) return '请填写资源名称'
  if (state.name.trim().length > 60) return '资源名称不能超过 60 个字符'
  if (state.mac.trim() && !/^[0-9a-fA-F]{12}$/.test(state.mac.trim().replace(/[-:.\s]/g, ''))) {
    return 'MAC 地址格式无效（例如 AA:BB:CC:DD:EE:FF）'
  }
  if (state.type === 'website') {
    const w = state.website
    const url = w.url.trim()
    if (!url) return '请填写网站入口地址'
    if (url.startsWith('demo://')) {
      if (!/^[a-z0-9-]{1,40}$/i.test(url.slice('demo://'.length))) return '演示站点地址格式无效'
    } else if (!/^https?:\/\/[^\s]+$/i.test(url)) {
      return '网站入口地址需要以 http:// 或 https:// 开头'
    }
    const hosts = w.allowedHosts.split(/[\s,，;；]+/).map((x) => x.trim()).filter(Boolean)
    if (!hosts.length) return '请至少填写一个可用域（默认白名单，未列出的域名一律拒绝）'
    if (w.password.trim() && !w.username.trim()) return '填写 Basic 密码时请同时填写用户名'
    if (w.username.trim() && !w.password.trim() && !(isEdit.value && configured('website'))) return '请填写网站 Basic 密码'
    return null
  }
  if (state.type === 'database') {
    const d = state.database
    if (!d.host.trim()) return '请填写数据库主机地址'
    if (/\s/.test(d.host.trim()) || d.host.includes('://')) return '数据库主机地址仅填写主机 IP 或域名'
    if (!d.username.trim()) return '请填写数据库用户名'
    const p = Number(d.port)
    if (!Number.isInteger(p) || p < 1 || p > 65535) return '数据库端口无效（1–65535）'
    if (!d.password.trim() && !(isEdit.value && configured('database'))) return 'MySQL 数据库需要填写密码'
    return null
  }
  if (state.type === 'storage') {
    const st = state.storage
    if (!/^https?:\/\/[^\s]+$/.test(st.endpoint.trim())) return '存储池端点需要是以 http:// 或 https:// 开头的完整地址'
    if (st.protocol === 's3') {
      const ak = state.store.accessKeyId.trim()
      const sk = state.store.secretAccessKey.trim()
      if ((ak && !sk) || (!ak && sk)) return 'S3 Access Key ID 与 Secret Access Key 需要同时填写'
      const hasExisting = isEdit.value && configuredSlots.value.storage?.kind === 's3'
      if (!hasExisting && (!ak || !sk)) return 'S3 存储池需要填写 Access Key ID 与 Secret Access Key'
    } else if (state.store.davPassword.trim() && !st.username.trim()) {
      return '填写 WebDAV 密码时请同时填写登录用户名'
    }
    return null
  }
  if (!state.desktop.enabled && !state.shell.enabled && !state.files.enabled) {
    return '请至少启用一种会话方式（图形会话 / 命令行 / 文件管理）'
  }
  const validPort = (v: string) => {
    const n = Number(v)
    return Number.isInteger(n) && n >= 1 && n <= 65535
  }
  const validDirectPort = (v: string) => {
    if (!v.trim()) return true
    const n = Number(v)
    return Number.isInteger(n) && n >= 1 && n <= 65535
  }
  if (state.desktop.enabled) {
    const d = state.desktop
    if (d.mode === 'direct') {
      if (!d.directHost.trim()) return 'RustDesk 直连模式需要填写主机地址（IP 或域名）'
      if (d.directHost.includes('://') || /[\s/?#@]/.test(d.directHost.trim())) return 'RustDesk 直连地址仅填写主机 IP 或域名（不含协议、路径）'
      if (!validDirectPort(d.directPort)) return 'RustDesk 直连端口无效（1–65535）'
    } else {
      if (!stripId(d.id)) return '图形会话需要填写 RustDesk ID'
      if (d.mode === 'self' && !d.server.trim()) return '自建 RustDesk 服务器模式需要填写 hbbs 服务器地址（host 或 host:port）'
      if (d.publicKey.trim()) {
        const bytes = atobBytes(stripId(d.publicKey))
        if (bytes !== 32) return 'RustDesk Public Key 应为 32 字节公钥的 Base64 字符串（通常为 id_ed25519.pub 内容）'
      }
    }
  }
  if (state.shell.enabled) {
    const s = state.shell
    if (s.protocol === 'ssh') {
      if (!s.host.trim()) return 'SSH 会话需要填写主机地址'
      if (!s.username.trim()) return 'SSH 会话需要填写登录用户名'
      if (!validPort(s.port)) return 'SSH 端口无效'
      if (!(isEdit.value && configured('shell'))) {
        if (s.authType === 'password' && !s.password.trim()) return '请填写 SSH 密码（或切换为公钥认证）'
        if (s.authType === 'key' && !s.key.trim()) return '请粘贴 SSH 私钥（或切换为密码认证）'
      }
    } else if (s.ov.mode === 'direct') {
      if (!validDirectPort(s.ov.directPort)) return 'RustDesk 终端直连端口无效（1–65535）'
      if (!s.ov.directHost.trim() && !(state.desktop.enabled && state.desktop.mode === 'direct')) {
        return 'RustDesk 终端直连模式需要填写地址或复用图形会话配置'
      }
    }
  }
  if (state.files.enabled) {
    const f = state.files
    if (f.protocol === 'sftp') {
      if (!f.host.trim()) return 'SFTP 会话需要填写主机地址'
      if (!f.username.trim()) return 'SFTP 会话需要填写登录用户名'
      if (!validPort(f.port)) return 'SFTP 端口无效'
      if (!(isEdit.value && configured('files'))) {
        if (f.authType === 'password' && !f.password.trim()) return '请填写 SFTP 密码（或切换为公钥认证）'
        if (f.authType === 'key' && !f.key.trim()) return '请粘贴 SFTP 私钥（或切换为密码认证）'
      }
    } else {
      if (f.ov.mode === 'direct') {
        if (!validDirectPort(f.ov.directPort)) return 'RustDesk 文件传输直连端口无效（1–65535）'
        if (!f.ov.directHost.trim() && !(state.desktop.enabled && state.desktop.mode === 'direct')) {
          return 'RustDesk 文件传输直连模式需要填写地址或复用图形会话配置'
        }
      }
      const hasDesktopPw = state.desktop.enabled && !!state.desktop.password.trim()
      const inherit = state.desktop.enabled || isEdit.value
      if (!hasDesktopPw && !f.rdPassword.trim() && !(isEdit.value && (configured('files') || configured('desktop'))) && !inherit) {
        return 'RustDesk 文件传输需要填写访问密码（或启用图形会话以复用其密码）'
      }
    }
  }
  return null
}

function atobBytes(b64: string): number {
  try {
    return atob(b64).length
  } catch {
    return -1
  }
}

async function submit() {
  if (saving.value) return
  formError.value = validate() || ''
  if (formError.value) return
  saving.value = true
  try {
    const config = buildConfig()
    const secrets = buildSecrets()
    const payload = {
      type: state.type,
      name: state.name.trim(),
      description: state.description.trim(),
      tags: state.tags,
      config,
      ...(Object.keys(secrets).length ? { secrets } : {}),
    }
    let res: { resource: ResourceDTO }
    if (props.resource) {
      res = await api.patch<{ resource: ResourceDTO }>(`/api/resources/${encodeURIComponent(props.resource.id)}`, payload)
      toast.success('资源已更新')
    } else {
      res = await api.post<{ resource: ResourceDTO }>('/api/resources', payload)
      toast.success('资源已创建')
    }
    emit('saved', res.resource)
    emit('update:open', false)
  } catch (err: any) {
    formError.value = err?.message || '保存失败，请稍后重试'
    toastError(err, '保存资源失败')
  } finally {
    saving.value = false
  }
}

function close() {
  if (saving.value) return
  emit('update:open', false)
}
</script>

<template>
  <UiModal
    :open="open"
    size="xl"
    :title="isEdit ? `编辑资源 · ${resource?.name || ''}` : state.type === 'website' ? '新建网站' : state.type === 'database' ? '新建数据库' : state.type === 'storage' ? '新建存储池' : '新建服务器资源'"
    :description="isEdit ? '凭据留空保持不变' : state.type === 'website' ? '内网站点代理 · 默认白名单' : state.type === 'database' ? 'MySQL 数据库' : state.type === 'storage' ? 'S3 / WebDAV 二选一' : '按需启用会话方式'"
    :close-on-backdrop="!saving"
    @update:open="(v) => { if (!v) close() }"
  >
    <form class="max-h-[68vh] space-y-4 overflow-y-auto px-0.5 pb-1 pr-1.5" @submit.prevent="submit">
      <!-- error -->
      <div
        v-if="formError"
        class="flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[12.5px] leading-relaxed"
        style="border-color: color-mix(in srgb, var(--red) 30%, transparent); background: var(--red-soft); color: var(--text)"
      >
        <AlertCircle :size="16" class="mt-0.5 shrink-0" style="color: var(--red)" />
        <span>{{ formError }}</span>
      </div>

      <!-- resource type -->
      <div v-if="!isEdit">
        <div class="field-label">资源类型</div>
        <div class="seg-tabs">
          <button type="button" :class="state.type === 'server' ? 'on' : ''" @click="state.type = 'server'"><Server :size="12" class="mr-1 inline" /> 服务器</button>
          <button type="button" :class="state.type === 'storage' ? 'on' : ''" @click="state.type = 'storage'"><HardDrive :size="12" class="mr-1 inline" /> 存储池</button>
          <button type="button" :class="state.type === 'database' ? 'on' : ''" @click="state.type = 'database'"><Database :size="12" class="mr-1 inline" /> 数据库</button>
          <button type="button" :class="state.type === 'website' ? 'on' : ''" @click="state.type = 'website'"><Globe2 :size="12" class="mr-1 inline" /> 网站</button>
        </div>
      </div>

      <!-- basic info -->
      <section class="space-y-3">
        <div class="form-grid">
          <div>
            <label class="field-label" for="rf-name">资源名称</label>
            <input id="rf-name" v-model="state.name" class="input" placeholder="例如 prod-web-01" maxlength="60" autocomplete="off" />
          </div>
          <div>
            <label class="field-label" for="rf-tags">标签（逗号分隔）</label>
            <input id="rf-tags" v-model="state.tags" class="input" placeholder="生产, 华东, 订单" autocomplete="off" />
          </div>
        </div>
        <div>
          <label class="field-label" for="rf-desc">描述</label>
          <input id="rf-desc" v-model="state.description" class="input" placeholder="用途、位置等说明（可选）" maxlength="200" autocomplete="off" />
        </div>
        <template v-if="state.type === 'server'">
        <div class="form-grid">
          <div>
            <label class="field-label" for="rf-os">操作系统</label>
            <input id="rf-os" v-model="state.os" class="input" placeholder="Ubuntu 24.04 LTS / Windows 11" autocomplete="off" />
          </div>
          <div>
            <label class="field-label" for="rf-addr">主机地址 / 备注地址</label>
            <input id="rf-addr" v-model="state.address" class="input mono" placeholder="10.24.8.11（仅记录用，成员不可见）" autocomplete="off" />
          </div>
        </div>
        <div>
          <label class="field-label" for="rf-mac">MAC 地址（用于远程 WOL 唤醒）</label>
          <input id="rf-mac" v-model="state.mac" class="input mono" placeholder="AA:BB:CC:DD:EE:FF" maxlength="23" autocomplete="off" spellcheck="false" />
          <div class="field-hint">配置后可在资源详情页发送 WOL 魔术包唤醒主机。</div>
        </div>
        </template>
      </section>

      <!-- ============================== storage ============================== -->
      <section v-if="state.type === 'storage'" class="overflow-hidden rounded-2xl border" style="border-color: var(--border); background: var(--surface-2)">
        <header class="flex items-center gap-3 border-b px-4 py-3" style="border-color: var(--border)">
          <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl" style="background: var(--amber-soft); color: var(--amber)"><HardDrive :size="15" /></span>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2 text-[13px] font-bold">
              <span>存储池</span>
              <span class="badge badge-amber">S3 / WebDAV</span>
            </div>
          </div>
          <div class="seg-tabs">
            <button type="button" :class="state.storage.protocol === 's3' ? 'on' : ''" @click="state.storage.protocol = 's3'">S3</button>
            <button type="button" :class="state.storage.protocol === 'webdav' ? 'on' : ''" @click="state.storage.protocol = 'webdav'">WebDAV</button>
          </div>
        </header>
        <div class="space-y-3.5 p-4">
          <div>
            <label class="field-label" for="st-endpoint">服务端点</label>
            <input id="st-endpoint" v-model="state.storage.endpoint" class="input mono" :placeholder="state.storage.protocol === 's3' ? 'https://s3.us-east-1.amazonaws.com 或 https://minio.internal:9000' : 'https://dav.example.com/remote.php/dav/files/team'" autocomplete="off" spellcheck="false" />
          </div>
          <template v-if="state.storage.protocol === 's3'">
            <div class="form-grid">
              <div>
                <label class="field-label" for="st-region">Region</label>
                <input id="st-region" v-model="state.storage.region" class="input mono" placeholder="us-east-1" autocomplete="off" spellcheck="false" />
              </div>
              <div>
                <label class="field-label" for="st-bucket">默认 Bucket（可选）</label>
                <input id="st-bucket" v-model="state.storage.bucket" class="input mono" placeholder="留空 = 多桶模式" autocomplete="off" spellcheck="false" />
              </div>
            </div>
            <div class="form-grid">
              <div>
                <label class="field-label" for="st-ak">Access Key ID</label>
                <SecretField v-model="state.store.accessKeyId" :placeholder="isEdit && configured('storage') ? '已由保险库托管，留空则保持不变' : 'Access Key ID'" />
              </div>
              <div>
                <label class="field-label" for="st-sk">Secret Access Key</label>
                <SecretField v-model="state.store.secretAccessKey" :placeholder="isEdit && configured('storage') ? '已由保险库托管，留空则保持不变' : 'Secret Access Key'" />
              </div>
            </div>
            <div v-if="configured('storage')" class="field-hint flex items-center gap-1 font-semibold" style="color: var(--green)">
              <LockKeyhole :size="11" /> {{ slotConfiguredLabel('storage') }}
            </div>
          </template>
          <template v-else>
            <div class="form-grid">
              <div>
                <label class="field-label" for="st-base">根路径（可选）</label>
                <input id="st-base" v-model="state.storage.basePath" class="input mono" placeholder="/team" autocomplete="off" spellcheck="false" />
              </div>
              <div>
                <label class="field-label" for="st-user">登录用户名（可选）</label>
                <input id="st-user" v-model="state.storage.username" class="input mono" placeholder="dav-user" autocomplete="off" />
              </div>
            </div>
            <div>
              <label class="field-label" for="st-dp">登录密码（可选）</label>
              <SecretField v-model="state.store.davPassword" :placeholder="isEdit && configured('storage') ? '已由保险库托管，留空则保持不变' : 'WebDAV 密码或应用专用密码'" />
              <div v-if="configured('storage')" class="field-hint flex items-center gap-1 font-semibold" style="color: var(--green)">
                <LockKeyhole :size="11" /> {{ slotConfiguredLabel('storage') }}
              </div>
            </div>
          </template>
        </div>
      </section>

      <!-- ============================== website ============================== -->
      <section v-if="state.type === 'website'" class="overflow-hidden rounded-2xl border" style="border-color: var(--border); background: var(--surface-2)">
        <header class="flex items-center gap-3 border-b px-4 py-3" style="border-color: var(--border)">
          <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl" style="background: var(--cyan-soft); color: var(--cyan)"><Globe2 :size="15" /></span>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2 text-[13px] font-bold">
              <span>网站代理</span>
              <span class="badge badge-cyan">默认白名单</span>
            </div>
          </div>
        </header>
        <div class="space-y-3.5 p-4">
          <div>
            <label class="field-label" for="web-url">入口地址</label>
            <input id="web-url" v-model="state.website.url" class="input mono" placeholder="http://wiki.internal:8080 或 https://oa.corp.example" autocomplete="off" spellcheck="false" />
            <div class="field-hint">演示站点可填写 demo://ops-portal 或 demo://atlas-tickets。</div>
          </div>
          <div>
            <label class="field-label" for="web-hosts">可用域白名单</label>
            <textarea id="web-hosts" v-model="state.website.allowedHosts" class="textarea mono !text-[12px]" rows="3" placeholder="*.corp.internal&#10;10.24.0.10" spellcheck="false" />
            <div class="field-hint">每行一个主机名，支持 *.suffix 通配；入口域名必须在列表内，未列出的域名一律拒绝（含重定向与子资源）。</div>
          </div>
          <div class="form-grid">
            <div>
              <label class="field-label" for="web-user">Basic 用户名（可选）</label>
              <input id="web-user" v-model="state.website.username" class="input mono" placeholder="内网 HTTP 认证用户名" autocomplete="off" />
            </div>
            <div>
              <label class="field-label" for="web-pass">Basic 密码（可选）</label>
              <SecretField v-model="state.website.password" :placeholder="isEdit && configured('website') ? '已由保险库托管，留空则保持不变' : '内网 HTTP 认证密码'" />
            </div>
          </div>
          <div v-if="configured('website')" class="field-hint flex items-center gap-1 font-semibold" style="color: var(--green)">
            <LockKeyhole :size="11" /> {{ slotConfiguredLabel('website') }}
          </div>
        </div>
      </section>

      <!-- ============================== database ============================== -->
      <section v-if="state.type === 'database'" class="overflow-hidden rounded-2xl border" style="border-color: var(--border); background: var(--surface-2)">
        <header class="flex items-center gap-3 border-b px-4 py-3" style="border-color: var(--border)">
          <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl" style="background: var(--blue-soft); color: var(--blue)"><Database :size="15" /></span>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2 text-[13px] font-bold">
              <span>数据库</span>
              <span class="badge badge-blue">MySQL</span>
            </div>
          </div>
        </header>
        <div class="space-y-3.5 p-4">
          <div class="form-grid">
            <div>
              <label class="field-label" for="db-host">主机地址</label>
              <input id="db-host" v-model="state.database.host" class="input mono" placeholder="mysql.internal 或 10.24.9.31" autocomplete="off" spellcheck="false" />
            </div>
            <div class="grid grid-cols-[1fr_110px] gap-2">
              <div>
                <label class="field-label" for="db-user">用户名</label>
                <input id="db-user" v-model="state.database.username" class="input mono" placeholder="jump_reader" autocomplete="off" />
              </div>
              <div>
                <label class="field-label" for="db-port">端口</label>
                <input id="db-port" v-model="state.database.port" class="input mono" placeholder="3306" inputmode="numeric" autocomplete="off" />
              </div>
            </div>
          </div>
          <div class="form-grid">
            <div>
              <label class="field-label" for="db-name">默认数据库（可选）</label>
              <input id="db-name" v-model="state.database.database" class="input mono" placeholder="orders" autocomplete="off" />
            </div>
            <div class="flex items-end pb-1.5">
              <UiSwitch v-model="state.database.ssl" label="启用 SSL" />
            </div>
          </div>
          <div>
            <label class="field-label" for="db-pass">MySQL 密码</label>
            <SecretField v-model="state.database.password" :placeholder="isEdit && configured('database') ? '已由保险库托管，留空则保持不变' : 'MySQL 登录密码'" allow-generate />
            <div v-if="configured('database')" class="field-hint flex items-center gap-1 font-semibold" style="color: var(--green)">
              <LockKeyhole :size="11" /> {{ slotConfiguredLabel('database') }}
            </div>
          </div>
        </div>
      </section>

      <template v-if="state.type === 'server'">
      <!-- ============================== desktop ============================== -->
      <section class="overflow-hidden rounded-2xl border" style="border-color: var(--border); background: var(--surface-2)">
        <header class="flex items-center gap-3 border-b px-4 py-3" style="border-color: var(--border)">
          <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl" style="background: var(--violet-soft); color: var(--violet)">
            <Monitor :size="15" />
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2 text-[13px] font-bold">
              <span>图形会话</span>
              <span class="badge badge-violet">RustDesk</span>
            </div>
          </div>
          <UiSwitch v-model="state.desktop.enabled" label="启用图形会话" />
        </header>
        <div v-if="state.desktop.enabled" class="space-y-3.5 p-4">
          <div class="form-grid">
            <div v-if="state.desktop.mode !== 'direct'">
              <label class="field-label" for="rd-id">RustDesk ID</label>
              <input id="rd-id" v-model="state.desktop.id" class="input mono" placeholder="例如 948 271 635" autocomplete="off" spellcheck="false" />
            </div>
            <div v-else>
              <label class="field-label" for="rd-direct-host">直连地址</label>
              <input id="rd-direct-host" v-model="state.desktop.directHost" class="input mono" placeholder="192.168.0.242 或 rd.example.com" autocomplete="off" spellcheck="false" />
            </div>
            <div>
              <label class="field-label">接入模式</label>
              <div class="seg-tabs">
                <button type="button" :class="state.desktop.mode === 'public' ? 'on' : ''" @click="state.desktop.mode = 'public'">官方公共服务器</button>
                <button type="button" :class="state.desktop.mode === 'self' ? 'on' : ''" @click="state.desktop.mode = 'self'">自建服务器</button>
                <button type="button" :class="state.desktop.mode === 'direct' ? 'on' : ''" @click="state.desktop.mode = 'direct'">直连</button>
              </div>
            </div>
          </div>
          <template v-if="state.desktop.mode === 'direct'">
            <div class="form-grid">
              <div>
                <label class="field-label" for="rd-direct-port">直连端口</label>
                <input id="rd-direct-port" v-model="state.desktop.directPort" class="input mono" placeholder="21118" inputmode="numeric" autocomplete="off" />
                <div class="field-hint">默认 21118，需在目标主机开启「IP 直连」。</div>
              </div>
              <div>
                <label class="field-label" for="rd-direct-id">RustDesk ID（可选）</label>
                <input id="rd-direct-id" v-model="state.desktop.id" class="input mono" placeholder="直连模式可留空" autocomplete="off" spellcheck="false" />
              </div>
            </div>
          </template>
          <template v-if="state.desktop.mode === 'self'">
            <div class="form-grid">
              <div>
                <label class="field-label" for="rd-server">hbbs 服务器地址</label>
                <input id="rd-server" v-model="state.desktop.server" class="input mono" placeholder="rd.example.com 或 rd.example.com:21116" autocomplete="off" spellcheck="false" />
                <div class="field-hint">默认端口 21116。</div>
              </div>
              <div>
                <label class="field-label" for="rd-relay">中继服务器 hbbr（可选）</label>
                <input id="rd-relay" v-model="state.desktop.relay" class="input mono" placeholder="留空使用服务器返回的中继" autocomplete="off" spellcheck="false" />
              </div>
            </div>
            <div>
              <label class="field-label" for="rd-key">Public Key（id_ed25519.pub）</label>
              <input id="rd-key" v-model="state.desktop.publicKey" class="input mono" placeholder="32 字节 Ed25519 公钥（Base64）" autocomplete="off" spellcheck="false" />
              <div class="field-hint">开启加密握手的 hbbs 必填。</div>
            </div>
          </template>
          <div>
            <label class="field-label" for="rd-pass">RustDesk 访问密码</label>
            <SecretField v-model="state.desktop.password" :placeholder="secretPlaceholder('desktop', '目标主机 RustDesk 访问密码')" allow-generate />
            <div class="field-hint flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>仅在后端建立会话时解密使用。</span>
              <span v-if="configured('desktop')" class="inline-flex items-center gap-1 font-semibold" style="color: var(--green)"><LockKeyhole :size="11" /> {{ slotConfiguredLabel('desktop') }}</span>
            </div>
          </div>
        </div>
      </section>

      <!-- ============================== shell ============================== -->
      <section class="overflow-hidden rounded-2xl border" style="border-color: var(--border); background: var(--surface-2)">
        <header class="flex items-center gap-3 border-b px-4 py-3" style="border-color: var(--border)">
          <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl" style="background: var(--accent-soft); color: var(--accent-text)">
            <Terminal :size="15" />
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2 text-[13px] font-bold">
              <span>命令行</span>
              <span class="badge">SSH / RustDesk 终端</span>
            </div>
          </div>
          <UiSwitch v-model="state.shell.enabled" label="启用命令行会话" />
        </header>
        <div v-if="state.shell.enabled" class="space-y-3.5 p-4">
          <div class="row-between">
            <span class="field-label !mb-0">终端方式</span>
            <div class="seg-tabs">
              <button type="button" :class="state.shell.protocol === 'ssh' ? 'on' : ''" @click="state.shell.protocol = 'ssh'">SSH</button>
              <button type="button" :class="state.shell.protocol === 'rustdesk' ? 'on' : ''" @click="state.shell.protocol = 'rustdesk'">RustDesk 终端</button>
            </div>
          </div>

          <template v-if="state.shell.protocol === 'ssh'">
            <div class="form-grid">
              <div>
                <label class="field-label" for="sh-host">主机地址</label>
                <input id="sh-host" v-model="state.shell.host" class="input mono" placeholder="10.24.8.11 或主机名" autocomplete="off" spellcheck="false" />
              </div>
              <div class="grid grid-cols-[1fr_110px] gap-2">
                <div>
                  <label class="field-label" for="sh-user">用户名</label>
                  <input id="sh-user" v-model="state.shell.username" class="input mono" placeholder="ops" autocomplete="off" spellcheck="false" />
                </div>
                <div>
                  <label class="field-label" for="sh-port">端口</label>
                  <input id="sh-port" v-model="state.shell.port" class="input mono" placeholder="22" inputmode="numeric" autocomplete="off" />
                </div>
              </div>
            </div>
            <div class="row-between">
              <span class="field-label !mb-0">认证方式</span>
              <div class="seg-tabs">
                <button type="button" :class="state.shell.authType === 'password' ? 'on' : ''" @click="state.shell.authType = 'password'">密码</button>
                <button type="button" :class="state.shell.authType === 'key' ? 'on' : ''" @click="state.shell.authType = 'key'">私钥</button>
              </div>
            </div>
            <div v-if="state.shell.authType === 'password'">
              <label class="field-label" for="sh-pass">SSH 密码</label>
              <SecretField v-model="state.shell.password" :placeholder="secretPlaceholder('shell', '输入 SSH 登录密码')" />
              <div v-if="configured('shell')" class="field-hint flex items-center gap-1 font-semibold" style="color: var(--green)"><LockKeyhole :size="11" /> {{ slotConfiguredLabel('shell') }}</div>
            </div>
            <div v-else class="space-y-2">
              <div>
                <label class="field-label" for="sh-key">SSH 私钥</label>
                <textarea id="sh-key" v-model="state.shell.key" class="textarea mono !text-[12px]" rows="4" spellcheck="false" :placeholder="isEdit && configured('shell') ? '已由保险库托管，留空则保持不变' : '-----BEGIN OPENSSH PRIVATE KEY-----\n…'" />
              </div>
              <div>
                <label class="field-label" for="sh-passphrase">私钥口令（可选）</label>
                <input id="sh-passphrase" v-model="state.shell.passphrase" class="input" type="password" placeholder="私钥如未加密可留空" autocomplete="new-password" />
              </div>
            </div>
          </template>

          <template v-else>
            <details class="rounded-xl border px-3.5 py-2.5" style="border-color: var(--border); background: var(--surface)">
              <summary class="cursor-pointer select-none text-[12px] font-semibold text-2">自定义连接信息（可选）</summary>
              <div class="mt-3 space-y-3">
                <div class="form-grid">
                  <div>
                    <label class="field-label" for="sh-rd-id">RustDesk ID（可选）</label>
                    <input id="sh-rd-id" v-model="state.shell.ov.id" class="input mono" placeholder="复用图形会话" autocomplete="off" spellcheck="false" />
                  </div>
                  <div>
                    <label class="field-label">接入模式</label>
                    <div class="seg-tabs">
                      <button type="button" :class="state.shell.ov.mode === 'inherit' ? 'on' : ''" @click="state.shell.ov.mode = 'inherit'">复用</button>
                      <button type="button" :class="state.shell.ov.mode === 'public' ? 'on' : ''" @click="state.shell.ov.mode = 'public'">官方</button>
                      <button type="button" :class="state.shell.ov.mode === 'self' ? 'on' : ''" @click="state.shell.ov.mode = 'self'">自建</button>
                      <button type="button" :class="state.shell.ov.mode === 'direct' ? 'on' : ''" @click="state.shell.ov.mode = 'direct'">直连</button>
                    </div>
                  </div>
                </div>
                <template v-if="state.shell.ov.mode === 'self'">
                  <div class="form-grid">
                    <div>
                      <label class="field-label" for="sh-rd-server">hbbs 服务器地址</label>
                      <input id="sh-rd-server" v-model="state.shell.ov.server" class="input mono" placeholder="复用图形会话" autocomplete="off" spellcheck="false" />
                    </div>
                    <div>
                      <label class="field-label" for="sh-rd-relay">中继服务器（可选）</label>
                      <input id="sh-rd-relay" v-model="state.shell.ov.relay" class="input mono" placeholder="复用图形会话" autocomplete="off" spellcheck="false" />
                    </div>
                  </div>
                  <div>
                    <label class="field-label" for="sh-rd-key">Public Key（可选）</label>
                    <input id="sh-rd-key" v-model="state.shell.ov.publicKey" class="input mono" placeholder="复用图形会话" autocomplete="off" spellcheck="false" />
                  </div>
                </template>
                <template v-else-if="state.shell.ov.mode === 'direct'">
                  <div class="form-grid">
                    <div>
                      <label class="field-label" for="sh-rd-dhost">直连地址（可选）</label>
                      <input id="sh-rd-dhost" v-model="state.shell.ov.directHost" class="input mono" placeholder="复用图形会话" autocomplete="off" spellcheck="false" />
                    </div>
                    <div>
                      <label class="field-label" for="sh-rd-dport">直连端口</label>
                      <input id="sh-rd-dport" v-model="state.shell.ov.directPort" class="input mono" placeholder="21118" inputmode="numeric" autocomplete="off" />
                    </div>
                  </div>
                </template>
                <div>
                  <label class="field-label" for="sh-rd-pass">RustDesk 终端密码（可选）</label>
                  <SecretField v-model="state.shell.rdPassword" :placeholder="configured('shell') ? '已托管，留空复用图形会话' : '留空复用图形会话密码'" />
                </div>
              </div>
            </details>
          </template>
        </div>
      </section>

      <!-- ============================== files ============================== -->
      <section class="overflow-hidden rounded-2xl border" style="border-color: var(--border); background: var(--surface-2)">
        <header class="flex items-center gap-3 border-b px-4 py-3" style="border-color: var(--border)">
          <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl" style="background: var(--cyan-soft); color: var(--cyan)">
            <FolderOpen :size="15" />
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2 text-[13px] font-bold">
              <span>文件管理</span>
              <span class="badge">SFTP / RustDesk 文件传输</span>
            </div>
          </div>
          <UiSwitch v-model="state.files.enabled" label="启用文件管理会话" />
        </header>
        <div v-if="state.files.enabled" class="space-y-3.5 p-4">
          <div class="row-between">
            <span class="field-label !mb-0">文件传输方式</span>
            <div class="seg-tabs">
              <button type="button" :class="state.files.protocol === 'sftp' ? 'on' : ''" @click="state.files.protocol = 'sftp'">SFTP</button>
              <button type="button" :class="state.files.protocol === 'rustdesk' ? 'on' : ''" @click="state.files.protocol = 'rustdesk'">RustDesk 文件传输</button>
            </div>
          </div>

          <template v-if="state.files.protocol === 'sftp'">
            <div class="form-grid">
              <div>
                <label class="field-label" for="fs-host">主机地址</label>
                <input id="fs-host" v-model="state.files.host" class="input mono" placeholder="10.24.8.11 或主机名" autocomplete="off" spellcheck="false" />
              </div>
              <div class="grid grid-cols-[1fr_110px] gap-2">
                <div>
                  <label class="field-label" for="fs-user">用户名</label>
                  <input id="fs-user" v-model="state.files.username" class="input mono" placeholder="ops" autocomplete="off" spellcheck="false" />
                </div>
                <div>
                  <label class="field-label" for="fs-port">端口</label>
                  <input id="fs-port" v-model="state.files.port" class="input mono" placeholder="22" inputmode="numeric" autocomplete="off" />
                </div>
              </div>
            </div>
            <div>
              <label class="field-label" for="fs-root">根目录限制</label>
              <input id="fs-root" v-model="state.files.rootPath" class="input mono" placeholder="/srv（留空为 /）" autocomplete="off" spellcheck="false" />
              <div class="field-hint">限制成员可访问的目录范围。</div>
            </div>
            <div class="row-between">
              <span class="field-label !mb-0">认证方式</span>
              <div class="seg-tabs">
                <button type="button" :class="state.files.authType === 'password' ? 'on' : ''" @click="state.files.authType = 'password'">密码</button>
                <button type="button" :class="state.files.authType === 'key' ? 'on' : ''" @click="state.files.authType = 'key'">私钥</button>
              </div>
            </div>
            <div v-if="state.files.authType === 'password'">
              <label class="field-label" for="fs-pass">SFTP 密码</label>
              <SecretField v-model="state.files.password" :placeholder="secretPlaceholder('files', '输入 SFTP 登录密码')" />
              <div v-if="configured('files')" class="field-hint flex items-center gap-1 font-semibold" style="color: var(--green)"><LockKeyhole :size="11" /> {{ slotConfiguredLabel('files') }}</div>
            </div>
            <div v-else class="space-y-2">
              <div>
                <label class="field-label" for="fs-key">SFTP 私钥</label>
                <textarea id="fs-key" v-model="state.files.key" class="textarea mono !text-[12px]" rows="4" spellcheck="false" :placeholder="isEdit && configured('files') ? '已由保险库托管，留空则保持不变' : '-----BEGIN OPENSSH PRIVATE KEY-----\n…'" />
              </div>
              <div>
                <label class="field-label" for="fs-passphrase">私钥口令（可选）</label>
                <input id="fs-passphrase" v-model="state.files.passphrase" class="input" type="password" placeholder="私钥如未加密可留空" autocomplete="new-password" />
              </div>
            </div>
          </template>

          <template v-else>
            <div>
              <label class="field-label" for="fs-rd-root">远端根目录（可选）</label>
              <input id="fs-rd-root" v-model="state.files.rootPath" class="input mono" placeholder="默认 /，如 /data 或 C:/Users" autocomplete="off" spellcheck="false" />
              <div class="field-hint">限制成员可访问的目录范围。</div>
            </div>
            <details class="rounded-xl border px-3.5 py-2.5" style="border-color: var(--border); background: var(--surface)">
              <summary class="cursor-pointer select-none text-[12px] font-semibold text-2">自定义连接信息（可选）</summary>
              <div class="mt-3 space-y-3">
                <div class="form-grid">
                  <div>
                    <label class="field-label" for="fs-rd-id">RustDesk ID（可选）</label>
                    <input id="fs-rd-id" v-model="state.files.ov.id" class="input mono" placeholder="复用图形会话" autocomplete="off" spellcheck="false" />
                  </div>
                  <div>
                    <label class="field-label">接入模式</label>
                    <div class="seg-tabs">
                      <button type="button" :class="state.files.ov.mode === 'inherit' ? 'on' : ''" @click="state.files.ov.mode = 'inherit'">复用</button>
                      <button type="button" :class="state.files.ov.mode === 'public' ? 'on' : ''" @click="state.files.ov.mode = 'public'">官方</button>
                      <button type="button" :class="state.files.ov.mode === 'self' ? 'on' : ''" @click="state.files.ov.mode = 'self'">自建</button>
                      <button type="button" :class="state.files.ov.mode === 'direct' ? 'on' : ''" @click="state.files.ov.mode = 'direct'">直连</button>
                    </div>
                  </div>
                </div>
                <template v-if="state.files.ov.mode === 'self'">
                  <div class="form-grid">
                    <div>
                      <label class="field-label" for="fs-rd-server">hbbs 服务器地址</label>
                      <input id="fs-rd-server" v-model="state.files.ov.server" class="input mono" placeholder="复用图形会话" autocomplete="off" spellcheck="false" />
                    </div>
                    <div>
                      <label class="field-label" for="fs-rd-relay">中继服务器（可选）</label>
                      <input id="fs-rd-relay" v-model="state.files.ov.relay" class="input mono" placeholder="复用图形会话" autocomplete="off" spellcheck="false" />
                    </div>
                  </div>
                  <div>
                    <label class="field-label" for="fs-rd-key">Public Key（可选）</label>
                    <input id="fs-rd-key" v-model="state.files.ov.publicKey" class="input mono" placeholder="复用图形会话" autocomplete="off" spellcheck="false" />
                  </div>
                </template>
                <template v-else-if="state.files.ov.mode === 'direct'">
                  <div class="form-grid">
                    <div>
                      <label class="field-label" for="fs-rd-dhost">直连地址（可选）</label>
                      <input id="fs-rd-dhost" v-model="state.files.ov.directHost" class="input mono" placeholder="复用图形会话" autocomplete="off" spellcheck="false" />
                    </div>
                    <div>
                      <label class="field-label" for="fs-rd-dport">直连端口</label>
                      <input id="fs-rd-dport" v-model="state.files.ov.directPort" class="input mono" placeholder="21118" inputmode="numeric" autocomplete="off" />
                    </div>
                  </div>
                </template>
                <div>
                  <label class="field-label" for="fs-rd-pass">RustDesk 文件传输密码（可选）</label>
                  <SecretField v-model="state.files.rdPassword" :placeholder="configured('files') ? '已托管，留空复用图形会话' : '留空复用图形会话密码'" />
                </div>
              </div>
            </details>
          </template>
        </div>
      </section>
      </template>
    </form>

    <template #footer>
      <div class="mr-auto flex items-center gap-1.5 text-[11.5px] text-3">
        <LockKeyhole :size="12" />
        <span>{{ isEdit ? '凭据留空保持不变' : '凭据加密存入保险库' }}</span>
      </div>
      <button type="button" class="btn btn-sm" :disabled="saving" @click="close">取消</button>
      <button type="button" class="btn btn-primary btn-sm" :disabled="saving" @click="submit">
        <Loader2 v-if="saving" :size="13" class="animate-spin" />
        {{ saving ? '保存中…' : isEdit ? '保存修改' : '创建资源' }}
      </button>
    </template>
  </UiModal>
</template>
