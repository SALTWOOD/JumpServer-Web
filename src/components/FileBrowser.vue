<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  Folder, FolderOpen, File, FileText, FileImage, FileArchive, FileCode2, ArrowLeft, RefreshCw, Upload,
  FolderPlus, Download, Pencil, Trash2, Loader2, AlertCircle, X, Eye, ChevronRight,
  ArrowUp, Info, Check,
} from 'lucide-vue-next'
import UiModal from '@/components/ui/UiModal.vue'
import EmptyState from '@/components/EmptyState.vue'
import ProtocolBadge from '@/components/ProtocolBadge.vue'
import { api, fetchBlob, triggerBlobDownload } from '@/lib/api'
import { toastError, useToast } from '@/lib/toast'
import { formatBytes, formatRelative, formatDateTime } from '@/lib/format'
import type { FileListing, ResourceFileEntry } from '@shared/types'

const props = withDefaults(defineProps<{ resourceId: string; kind?: 'files' | 'storage' }>(), { kind: 'files' })
const toast = useToast()

const listing = ref<FileListing | null>(null)
const loading = ref(true)
const error = ref('')
const rootPath = ref('')
const navigated = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
const dragOver = ref(false)

const uploading = ref<{ done: number; total: number; name: string } | null>(null)
const downloadingId = ref<string | null>(null)
const deletingId = ref<string | null>(null)
const confirmDeleteId = ref<string | null>(null)
let confirmTimer: number | undefined

const base = computed(() =>
  props.kind === 'storage' ? `/api/storage/${encodeURIComponent(props.resourceId)}` : `/api/files/${encodeURIComponent(props.resourceId)}`,
)
const currentPath = computed(() => listing.value?.path || '/')
const protocol = computed(() => listing.value?.protocol || (props.kind === 'storage' ? 's3' : 'sftp'))
const isS3Root = computed(() => props.kind === 'storage' && protocol.value === 's3' && currentPath.value === '/' && !!listing.value?.buckets)
const driveList = computed(() => protocol.value === 'rustdesk' && currentPath.value === '/' &&
  listing.value?.entries.some(entry => entry.type === 'dir' && /^[a-z]:$/i.test(entry.name)))
const canWrite = computed(() => !isS3Root.value && !driveList.value)
const isDemo = computed(() => !!listing.value?.demo)
const buckets = computed(() => listing.value?.buckets || [])

function newView() {
  return crypto.getRandomValues(new Uint32Array(4)).join('-')
}

let view = newView()
function viewQuery() {
  return props.kind === 'files' ? '?view=' + view : ''
}

function disconnect(url = base.value) {
  if (!url.startsWith('/api/files/')) return
  const closing = view
  view = newView()
  void fetch(url + '/disconnect?view=' + closing, {
    method: 'POST', credentials: 'same-origin', keepalive: true,
  }).catch(() => {}) // The server also expires abandoned views.
}

function onPageHide(event: PageTransitionEvent) {
  if (!event.persisted) disconnect()
}
onMounted(() => window.addEventListener('pagehide', onPageHide))
onBeforeUnmount(() => {
  window.removeEventListener('pagehide', onPageHide)
  disconnect()
})

function pathQuery(path: string, extra = ''): string {
  const query = viewQuery()
  return `${query ? query + '&' : '?'}path=${encodeURIComponent(path)}${extra}`
}

const parent = computed<string | null>(() => {
  const p = currentPath.value
  const root = rootPath.value || '/'
  if (p === root || p === '/') return null
  const idx = p.lastIndexOf('/')
  const par = idx <= 0 ? '/' : p.slice(0, idx)
  if (root !== '/') {
    if (par !== root && !par.startsWith(root + '/')) return null
  }
  return par
})

const crumbs = computed<{ label: string; path: string }[]>(() => {
  const p = currentPath.value
  const root = rootPath.value || '/'
  const rootLabel = root === '/' ? (driveList.value || /^\/[a-z]:/i.test(p) ? '此电脑' : '根目录') : root
  if (p === root) return [{ label: rootLabel, path: root }]
  const rel = root === '/' ? p.replace(/^\//, '') : p.slice(root.length + 1)
  const out = [{ label: rootLabel, path: root }]
  let acc = root
  for (const part of rel.split('/').filter(Boolean)) {
    acc = acc === '/' ? `/${part}` : `${acc}/${part}`
    out.push({ label: part, path: acc })
  }
  return out
})

async function load(path?: string, opts: { silent?: boolean } = {}) {
  const requestedView = view
  if (!opts.silent) loading.value = true
  error.value = ''
  try {
    const url = path !== undefined && path !== '' ? `${base.value}/list${pathQuery(path)}` : `${base.value}/list${viewQuery()}`
    const data = await api.get<FileListing>(url)
    if (requestedView !== view) return
    listing.value = data
    if (!rootPath.value) rootPath.value = data.path || '/'
    if (data.path) navigated.value = true
  } catch (err: any) {
    if (requestedView !== view) return
    error.value = err instanceof Error ? err.message : '加载目录失败'
    if (!opts.silent) toastError(err, '加载目录失败')
  } finally {
    if (requestedView === view) loading.value = false
  }
}

onMounted(() => load())
watch(
  base,
  (_, oldBase) => {
    disconnect(oldBase)
    rootPath.value = ''
    navigated.value = false
    listing.value = null
    load()
  },
)

function openEntry(e: ResourceFileEntry) {
  if (e.type === 'dir') load(e.path)
  else preview(e)
}

function refresh() {
  load(currentPath.value || undefined)
}

function goParent() {
  if (parent.value) load(parent.value)
}

function goCrumb(path: string) {
  if (path === currentPath.value) return
  if (!path.startsWith(rootPath.value)) return
  load(path)
}

// ---------------- Upload ----------------
async function uploadFiles(files: FileList | File[]) {
  const list = Array.from(files || [])
  if (!list.length) return
  if (uploading.value) return
  uploading.value = { done: 0, total: list.length, name: list[0].name }
  let ok = 0
  const errors: string[] = []
  for (let i = 0; i < list.length; i++) {
    const f = list[i]
    uploading.value = { done: i, total: list.length, name: f.name }
    try {
      if (f.size > 50 * 1024 * 1024) throw new Error(`「${f.name}」超过单文件 50MB 限制`)
      const form = new FormData()
      form.append('file', f, f.name)
      await api.upload(`${base.value}/upload${pathQuery(currentPath.value)}`, form)
      ok += 1
    } catch (err: any) {
      errors.push(`${f.name}：${err instanceof Error ? err.message : '上传失败'}`)
    }
    uploading.value = { done: i + 1, total: list.length, name: f.name }
  }
  uploading.value = null
  if (ok > 0) toast.success(`已上传 ${ok} 个文件`)
  if (errors.length) toast.error(errors.slice(0, 2).join('；') + (errors.length > 2 ? ` 等 ${errors.length} 项失败` : ''))
  load(currentPath.value, { silent: true })
}

function pickFiles() {
  if (!canWrite.value) {
    toast.warning('当前目录不可写入')
    return
  }
  fileInput.value?.click()
}
function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement
  if (input.files?.length) uploadFiles(input.files)
  input.value = ''
}
function onDrop(e: DragEvent) {
  dragOver.value = false
  if (e.dataTransfer?.files?.length) uploadFiles(e.dataTransfer.files)
}

// ---------------- Download ----------------
async function download(e: ResourceFileEntry) {
  if (downloadingId.value) return
  downloadingId.value = e.path
  try {
    const { blob, filename } = await fetchBlob(`${base.value}/download${pathQuery(e.path)}`)
    triggerBlobDownload(blob, filename || e.name)
  } catch (err) {
    toastError(err, '下载失败')
  } finally {
    downloadingId.value = null
  }
}

// ---------------- Preview ----------------
const previewOpen = ref(false)
const previewName = ref('')
const previewKind = ref<'image' | 'text' | 'loading' | 'unsupported'>('loading')
const previewUrl = ref('')
const previewText = ref('')
const previewError = ref('')
const previewSize = ref(0)

function revokePreview() {
  if (previewUrl.value) {
    URL.revokeObjectURL(previewUrl.value)
    previewUrl.value = ''
  }
}

async function preview(e: ResourceFileEntry) {
  revokePreview()
  previewOpen.value = true
  previewName.value = e.name
  previewSize.value = e.size
  previewKind.value = 'loading'
  previewText.value = ''
  previewError.value = ''
  try {
    const { blob } = await fetchBlob(`${base.value}/download${pathQuery(e.path, '&inline=1')}`)
    const type = blob.type || ''
    if (type.startsWith('image/')) {
      previewUrl.value = URL.createObjectURL(blob)
      previewKind.value = 'image'
    } else if (type.startsWith('text/') || /\.(txt|md|json|ya?ml|log|conf|cfg|ini|sh|sql|js|ts|css|html|xml|csv|env)$/i.test(e.name)) {
      const text = await blob.text()
      previewText.value = text.length > 120000 ? `${text.slice(0, 120000)}\n\n… 内容过长，已截断预览（完整内容请下载查看）` : text
      previewKind.value = 'text'
    } else {
      previewKind.value = 'unsupported'
    }
  } catch (err: any) {
    previewKind.value = 'unsupported'
    previewError.value = err instanceof Error ? err.message : '无法预览该文件'
  }
}

function closePreview() {
  previewOpen.value = false
  revokePreview()
}
onBeforeUnmount(revokePreview)

// ---------------- Prompt modal (mkdir / rename) ----------------
const promptMode = ref<'mkdir' | 'rename' | null>(null)
const promptValue = ref('')
const promptTarget = ref<ResourceFileEntry | null>(null)
const promptBusy = ref(false)
const promptError = ref('')

function joinPath(dir: string, name: string): string {
  return dir === '/' ? `/${name}` : `${dir}/${name}`
}

function openMkdir() {
  if (!canWrite.value) {
    toast.warning(isS3Root.value ? '请先进入一个 Bucket' : '当前目录不可写入')
    return
  }
  promptMode.value = 'mkdir'
  promptValue.value = ''
  promptTarget.value = null
  promptError.value = ''
}
function openRename(e: ResourceFileEntry) {
  promptMode.value = 'rename'
  promptTarget.value = e
  promptValue.value = e.name
  promptError.value = ''
}

async function submitPrompt() {
  if (promptBusy.value || !promptMode.value) return
  const name = promptValue.value.trim()
  promptError.value = ''
  if (!name) {
    promptError.value = promptMode.value === 'mkdir' ? '请输入目录名称' : '请输入新的名称'
    return
  }
  if (name.includes('/') || name === '.' || name === '..') {
    promptError.value = '名称不能包含斜杠，也不能是 . 或 ..'
    return
  }
  promptBusy.value = true
  try {
    if (promptMode.value === 'mkdir') {
      await api.post(`${base.value}/mkdir${viewQuery()}`, { path: joinPath(currentPath.value, name) })
      toast.success(`已创建目录「${name}」`)
    } else if (promptTarget.value) {
      const e = promptTarget.value
      if (e.name === name) {
        promptMode.value = null
        return
      }
      const idx = e.path.lastIndexOf('/')
      const dir = idx <= 0 ? '/' : e.path.slice(0, idx)
      const to = joinPath(dir, name)
      await api.post(`${base.value}/rename${viewQuery()}`, props.kind === 'storage' ? { from: e.path, to, type: e.type } : { from: e.path, to })
      toast.success(`已重命名为「${name}」`)
    }
    promptMode.value = null
    await load(currentPath.value, { silent: true })
  } catch (err: any) {
    promptError.value = err instanceof Error ? err.message : '操作失败'
  } finally {
    promptBusy.value = false
  }
}

// ---------------- Delete ----------------
async function askDelete(e: ResourceFileEntry) {
  const key = e.path
  if (confirmDeleteId.value !== key) {
    confirmDeleteId.value = key
    if (confirmTimer) window.clearTimeout(confirmTimer)
    confirmTimer = window.setTimeout(() => {
      if (confirmDeleteId.value === key) confirmDeleteId.value = null
    }, 3200)
    return
  }
  confirmDeleteId.value = null
  deletingId.value = key
  try {
    const extra = props.kind === 'storage' && e.type === 'dir' ? '&type=dir' : ''
    await api.del(`${base.value}${pathQuery(e.path, extra)}`)
    toast.success(e.type === 'dir' ? `已删除目录「${e.name}」` : `已删除文件「${e.name}」`)
    await load(currentPath.value, { silent: true })
  } catch (err) {
    toastError(err, '删除失败')
  } finally {
    deletingId.value = null
  }
}

// ---------------- Presentation ----------------
function fileIcon(e: ResourceFileEntry) {
  if (e.type === 'dir') return Folder
  const n = e.name.toLowerCase()
  if (/\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/.test(n)) return FileImage
  if (/\.(zip|tar|gz|tgz|bz2|xz|7z|rar)$/.test(n)) return FileArchive
  if (/\.(js|ts|tsx|jsx|json|ya?ml|py|go|rs|java|c|cpp|h|sh|sql|css|html|vue)$/.test(n)) return FileCode2
  if (/\.(md|txt|log|conf|cfg|ini|env|csv)$/.test(n)) return FileText
  return File
}

function iconColor(e: ResourceFileEntry): string {
  if (e.type === 'dir') return 'var(--amber)'
  const n = e.name.toLowerCase()
  if (/\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/.test(n)) return 'var(--cyan)'
  if (/\.(zip|tar|gz|tgz|bz2|xz|7z|rar)$/.test(n)) return 'var(--violet)'
  if (/\.(js|ts|tsx|jsx|json|ya?ml|py|go|rs|java|c|cpp|h|sh|sql|css|html|vue)$/.test(n)) return 'var(--blue)'
  return 'var(--text-2)'
}

const entryKey = (e: ResourceFileEntry) => e.path
const folders = computed<ResourceFileEntry[]>(() => {
  if (isS3Root.value) return buckets.value.map((b) => ({ name: b.name, path: `/${b.name}`, type: 'dir' as const, size: 0 }))
  return (listing.value?.entries || []).filter((e) => e.type === 'dir')
})
const files = computed(() => (isS3Root.value ? [] : (listing.value?.entries || []).filter((e) => e.type === 'file')))

function onPageKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && previewOpen.value) closePreview()
}
onMounted(() => window.addEventListener('keydown', onPageKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onPageKey))
</script>

<template>
  <div class="pane flex h-full min-h-0 flex-col">
    <!-- toolbar -->
    <div class="flex min-h-[54px] shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2.5" style="border-color: var(--border); background: var(--surface)">
      <button class="btn btn-ghost btn-icon btn-sm" :disabled="!parent || loading" title="返回上一级" @click="goParent">
        <ArrowUp :size="16" />
      </button>
      <div class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto no-scrollbar">
        <template v-for="(c, i) in crumbs" :key="c.path">
          <ChevronRight v-if="i" :size="12" class="shrink-0 text-3" />
          <button
            class="shrink-0 rounded-md px-2 py-1 text-[12px] font-semibold transition-colors"
            :style="i === crumbs.length - 1 ? { background: 'var(--surface-2)', color: 'var(--text)' } : { color: 'var(--text-2)' }"
            @click="goCrumb(c.path)"
          >
            {{ c.label }}
          </button>
        </template>
      </div>

      <ProtocolBadge class="max-sm:!hidden" :protocol="protocol" :protocol-label="protocol === 'sftp' ? 'SFTP' : protocol === 'rustdesk' ? 'RustDesk 文件' : protocol === 's3' ? 'S3' : protocol === 'webdav' ? 'WebDAV' : protocol.toUpperCase()" :channel="'files'" />
      <span v-if="isDemo" class="badge badge-amber" style="height: 22px">演示{{ props.kind === 'storage' ? '存储池' : '文件系统' }}</span>

      <div class="flex items-center gap-1.5">
        <button class="btn btn-sm" :disabled="!canWrite" title="新建目录" @click="openMkdir"><FolderPlus :size="13" /> 新建目录</button>
        <button class="btn btn-primary btn-sm" :disabled="!canWrite || !!uploading" title="上传文件（单文件最大 50MB）" @click="pickFiles">
          <Loader2 v-if="uploading" :size="13" class="animate-spin" />
          <Upload v-else :size="13" /> {{ uploading ? `上传中 ${uploading.done}/${uploading.total}` : '上传' }}
        </button>
        <button class="btn btn-ghost btn-icon btn-sm" :disabled="loading" title="刷新" @click="refresh">
          <RefreshCw :size="14" :class="loading ? 'animate-spin' : ''" />
        </button>
      </div>
      <input ref="fileInput" type="file" multiple class="hidden" @change="onFileChange" />
    </div>

    <!-- upload progress strip -->
    <div v-if="uploading" class="flex shrink-0 items-center gap-2.5 border-b px-4 py-2 text-[11.5px]" style="border-color: var(--border); background: var(--accent-soft); color: var(--accent-text)">
      <Loader2 :size="13" class="animate-spin" />
      <span class="truncate">正在上传「{{ uploading.name }}」…（{{ uploading.done }}/{{ uploading.total }}）</span>
      <div class="ml-auto h-1.5 w-28 overflow-hidden rounded-full" style="background: color-mix(in srgb, var(--accent) 20%, transparent)">
        <div class="h-full rounded-full transition-all" :style="{ width: `${Math.round((uploading.done / Math.max(1, uploading.total)) * 100)}%`, background: 'var(--accent)' }" />
      </div>
    </div>

    <!-- content -->
    <div
      class="relative min-h-0 flex-1 overflow-y-auto"
      :style="dragOver ? { boxShadow: 'inset 0 0 0 2px var(--accent)', background: 'var(--accent-soft)' } : {}"
      @dragover.prevent="canWrite && (dragOver = true)"
      @dragleave.prevent="dragOver = false"
      @drop.prevent="onDrop"
    >
      <!-- Drag overlay -->
      <div v-if="dragOver" class="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
        <div class="rounded-2xl border px-5 py-4 text-center shadow-xl" style="background: var(--surface); border-color: var(--accent)">
          <Upload :size="22" class="mx-auto" style="color: var(--accent-text)" />
          <div class="mt-2 text-[13px] font-bold">释放鼠标即可上传到「{{ currentPath }}」</div>
        </div>
      </div>

      <!-- loading first time -->
      <div v-if="loading && !listing" class="p-4">
        <div class="grid gap-2">
          <div v-for="i in 8" :key="i" class="shimmer h-[42px]" />
        </div>
      </div>

      <!-- error -->
      <div v-else-if="error && !listing" class="p-5">
        <div class="rounded-2xl border p-6 text-center" style="border-color: color-mix(in srgb, var(--red) 24%, transparent); background: var(--red-soft)">
          <AlertCircle :size="22" class="mx-auto" style="color: var(--red)" />
          <div class="mt-2.5 text-[13.5px] font-bold">无法打开目录</div>
          <p class="mx-auto mt-1 max-w-[420px] text-[12px] leading-relaxed text-2">{{ error }}</p>
          <button class="btn btn-sm mt-3.5" @click="refresh"><RefreshCw :size="13" /> 重试</button>
        </div>
      </div>

      <template v-else>
        <!-- inline error while navigating -->
        <div v-if="error" class="mx-4 mt-3 flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-[12px]" style="background: var(--red-soft); color: var(--red)">
          <span>{{ error }}</span>
          <button class="btn btn-sm" @click="refresh">重试</button>
        </div>

        <!-- Empty directory -->
        <EmptyState
          v-if="!listing?.entries.length && !buckets.length && !loading"
          :icon="FolderOpen"
          :title="'这个目录还是空的'"
          :description="canWrite ? '拖拽文件到此处，或点击「上传」。' : '当前目录不可写入。'"
        >
          <button v-if="canWrite" class="btn btn-primary btn-sm" @click="pickFiles"><Upload :size="13" /> 上传文件</button>
        </EmptyState>

        <!-- Entries table -->
        <div v-else class="px-4 pb-4 pt-3">
          <!-- directories first (cards/rows) -->
          <div class="overflow-hidden rounded-xl border" style="border-color: var(--border); background: var(--surface)">
            <table class="data-table">
              <thead>
                <tr>
                  <th>名称</th>
                  <th class="hidden sm:table-cell" style="width: 108px">大小</th>
                  <th class="hidden md:table-cell" style="width: 150px">修改时间</th>
                  <th style="width: 160px" class="text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="e in folders" :key="entryKey(e)" class="clickable" @dblclick="openEntry(e)">
                  <td @click="openEntry(e)">
                    <div class="flex min-w-0 items-center gap-2.5">
                      <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" :style="{ background: 'var(--amber-soft)', color: 'var(--amber)' }"><Folder :size="15" /></span>
                      <span class="truncate text-[12.8px] font-semibold">{{ e.name }}</span>
                    </div>
                  </td>
                  <td class="hidden text-[11.5px] text-3 sm:table-cell">—</td>
                  <td class="hidden text-[11.5px] text-3 md:table-cell">{{ e.modifiedAt ? formatRelative(e.modifiedAt) : '—' }}</td>
                  <td>
                    <div class="flex items-center justify-end gap-0.5" @click.stop>
                      <button class="btn btn-ghost btn-icon btn-sm" title="打开目录" @click="openEntry(e)"><FolderOpen :size="14" /></button>
                      <template v-if="canWrite">
                        <button class="btn btn-ghost btn-icon btn-sm" title="重命名" @click="openRename(e)"><Pencil :size="13" /></button>
                        <button
                          class="btn btn-sm"
                          :class="confirmDeleteId === entryKey(e) ? 'btn-danger' : 'btn-ghost btn-icon'"
                          :disabled="deletingId === entryKey(e)"
                          :title="'删除目录'"
                          @click="askDelete(e)"
                        >
                          <Loader2 v-if="deletingId === entryKey(e)" :size="13" class="animate-spin" />
                          <Trash2 v-else :size="13" />
                          <span v-if="confirmDeleteId === entryKey(e)">确认删除？</span>
                        </button>
                      </template>
                    </div>
                  </td>
                </tr>
                <tr v-for="e in files" :key="entryKey(e)" class="clickable" @dblclick="download(e)">
                  <td @click="preview(e)">
                    <div class="flex min-w-0 items-center gap-2.5">
                      <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" :style="{ background: `color-mix(in srgb, ${iconColor(e)} 12%, transparent)`, color: iconColor(e) }">
                        <component :is="fileIcon(e)" :size="15" />
                      </span>
                      <span class="min-w-0">
                        <span class="block truncate text-[12.8px] font-semibold">{{ e.name }}</span>
                        <span class="block truncate text-[10.5px] text-3 sm:hidden">{{ formatBytes(e.size) }} · {{ e.modifiedAt ? formatRelative(e.modifiedAt) : '—' }}</span>
                      </span>
                    </div>
                  </td>
                  <td class="hidden text-[11.8px] text-2 sm:table-cell num">{{ formatBytes(e.size) }}</td>
                  <td class="hidden text-[11.5px] text-3 md:table-cell">{{ e.modifiedAt ? formatRelative(e.modifiedAt) : '—' }}</td>
                  <td>
                    <div class="flex items-center justify-end gap-0.5" @click.stop>
                      <button class="btn btn-ghost btn-icon btn-sm" title="预览" @click="preview(e)"><Eye :size="14" /></button>
                      <button class="btn btn-ghost btn-icon btn-sm" title="下载" :disabled="downloadingId === entryKey(e)" @click="download(e)">
                        <Loader2 v-if="downloadingId === entryKey(e)" :size="13" class="animate-spin" />
                        <Download v-else :size="14" />
                      </button>
                      <button class="btn btn-ghost btn-icon btn-sm" title="重命名" @click="openRename(e)"><Pencil :size="13" /></button>
                      <button
                        class="btn btn-sm"
                        :class="confirmDeleteId === entryKey(e) ? 'btn-danger' : 'btn-ghost btn-icon'"
                        :disabled="deletingId === entryKey(e)"
                        :title="'删除文件'"
                        @click="askDelete(e)"
                      >
                        <Loader2 v-if="deletingId === entryKey(e)" :size="13" class="animate-spin" />
                        <Trash2 v-else :size="13" />
                        <span v-if="confirmDeleteId === entryKey(e)">确认删除？</span>
                      </button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div class="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-3">
            <span>共 {{ folders.length }} 个目录、{{ files.length }} 个文件{{ loading ? ' · 正在刷新…' : '' }}</span>
            <span>{{ isDemo ? '演示沙箱' : protocol === 'rustdesk' ? 'RustDesk 文件传输' : protocol === 's3' ? 'S3 对象存储' : protocol === 'webdav' ? 'WebDAV 存储池' : 'SFTP' }} · 双击下载</span>
          </div>
        </div>
      </template>
    </div>

    <!-- Preview modal -->
    <UiModal :open="previewOpen" :title="previewName" :description="formatBytes(previewSize)" size="lg" @update:open="!$event && closePreview()">
      <div v-if="previewKind === 'loading'" class="flex items-center justify-center gap-2 rounded-xl border py-14 text-[12.5px] text-2" style="border-color: var(--border); background: var(--surface-2)">
        <Loader2 :size="16" class="animate-spin" /> 正在读取文件内容…
      </div>
      <div v-else-if="previewKind === 'image'" class="flex items-center justify-center overflow-hidden rounded-xl border p-3" style="border-color: var(--border); background: var(--surface-2)">
        <img :src="previewUrl" :alt="previewName" class="max-h-[56vh] max-w-full rounded-lg object-contain" />
      </div>
      <div v-else-if="previewKind === 'text'" class="max-h-[56vh] overflow-auto rounded-xl border p-4" style="border-color: var(--border); background: #0b0e13">
        <pre class="mono whitespace-pre-wrap break-words text-[12px] leading-relaxed text-[#dbe6d6]">{{ previewText }}</pre>
      </div>
      <div v-else class="rounded-xl border px-4 py-10 text-center" style="border-color: var(--border); background: var(--surface-2)">
        <File :size="24" class="mx-auto text-3" />
        <div class="mt-2.5 text-[13px] font-bold">该文件类型不支持在线预览</div>
        <p class="mx-auto mt-1 max-w-[320px] text-[12px] leading-relaxed text-2">{{ previewError || '请下载到本地打开。' }}</p>
      </div>
      <template #footer>
        <button class="btn" @click="closePreview">关闭</button>
        <button v-if="previewKind === 'text' || previewKind === 'image'" class="btn btn-primary" @click="download({ name: previewName, path: listing?.entries.find((x) => x.name === previewName)?.path || joinPath(currentPath, previewName), type: 'file', size: previewSize } as ResourceFileEntry)">
          <Download :size="14" /> 下载原文件
        </button>
      </template>
    </UiModal>

    <!-- mkdir / rename modal -->
    <UiModal
      :open="!!promptMode"
      :title="promptMode === 'mkdir' ? '新建目录' : '重命名'"
      :description="promptMode === 'mkdir' ? `在当前目录 ${currentPath} 下创建子目录` : undefined"
      size="sm"
      :close-on-backdrop="!promptBusy"
      @update:open="!$event && (promptMode = null)"
    >
      <form @submit.prevent="submitPrompt">
        <label class="field-label" for="fb-prompt">{{ promptMode === 'mkdir' ? '目录名称' : '新名称' }}</label>
        <div class="input-group">
          <component :is="promptMode === 'mkdir' ? FolderPlus : Pencil" :size="15" />
          <input id="fb-prompt" v-model="promptValue" class="input" maxlength="200" autocomplete="off" spellcheck="false" :placeholder="promptMode === 'mkdir' ? '例如：reports' : '输入新的名称'" />
        </div>
        <div v-if="promptError" class="mt-2.5 flex items-start gap-2 rounded-lg px-3 py-2 text-[12px]" style="background: var(--red-soft); color: var(--red)">
          <AlertCircle :size="14" class="mt-0.5 shrink-0" /><span>{{ promptError }}</span>
        </div>
      </form>
      <template #footer>
        <button class="btn" :disabled="promptBusy" @click="promptMode = null">取消</button>
        <button class="btn btn-primary" :disabled="promptBusy" @click="submitPrompt">
          <Loader2 v-if="promptBusy" :size="14" class="animate-spin" />
          <Check v-else :size="14" />
          {{ promptBusy ? '处理中…' : promptMode === 'mkdir' ? '创建目录' : '保存名称' }}
        </button>
      </template>
    </UiModal>
  </div>
</template>
