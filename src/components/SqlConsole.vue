<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { EditorState, Compartment } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import { sql, MySQL } from '@codemirror/lang-sql'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import {
  Play, Loader2, Database, Table2, Columns3, RefreshCw, History, Trash2, CircleAlert, CheckCircle2,
  ChevronRight, ChevronDown, Search, Clock, Rows3, Eraser, KeyRound, BookOpen, Sparkles, CirclePlay, X, Terminal,
} from 'lucide-vue-next'
import UiMenu from '@/components/ui/UiMenu.vue'
import TableDataEditor from '@/components/TableDataEditor.vue'
import { api } from '@/lib/api'
import { toastError, useToast } from '@/lib/toast'
import { formatRelative } from '@/lib/format'
import type { DatabaseSchema, DatabaseTable, QueryResult } from '@shared/types'

const props = defineProps<{ resourceId: string }>()
const toast = useToast()

const schema = ref<DatabaseSchema | null>(null)
const schemaLoading = ref(true)
const schemaError = ref('')
const selectedDb = ref('')
const viewMode = ref<'sql' | 'table'>('sql')
const activeTable = ref('')
const tableSearch = ref('')
const expanded = ref<Record<string, boolean>>({})

const query = ref('SHOW TABLES;')
const running = ref(false)
const results = ref<QueryResult[]>([])
const activeResult = ref(0)
const errorMsg = ref('')
const hasRun = ref(false)
const totalMs = ref(0)

const editorEl = ref<HTMLElement | null>(null)
let view: EditorView | null = null
const langCompartment = new Compartment()
const historyKey = computed(() => `jump:sql-history:${props.resourceId}`)
const history = ref<{ sql: string; at: string; ok: boolean; ms: number }[]>([])

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: '#c8a2ff', fontWeight: '600' },
  { tag: [t.string, t.special(t.string)], color: '#9ae6b4' },
  { tag: [t.number, t.bool, t.null], color: '#f3b562' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#6f7b70', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.labelName], color: '#6fd6e8' },
  { tag: [t.propertyName, t.attributeName, t.variableName], color: '#eef1e8' },
  { tag: [t.typeName, t.className], color: '#7faaff' },
  { tag: t.operator, color: '#b8f24a' },
  { tag: t.punctuation, color: '#9da79c' },
])

function langExtension() {
  const ns: Record<string, string[]> = {}
  for (const tb of schema.value?.tables || []) ns[tb.name] = tb.columns.map((c) => c.name)
  return sql({ dialect: MySQL, schema: Object.keys(ns).length ? ns : undefined, upperCaseKeywords: true })
}

function loadHistory() {
  try {
    const raw = localStorage.getItem(historyKey.value)
    if (raw) history.value = JSON.parse(raw)
  } catch {
    history.value = []
  }
}
function saveHistory() {
  try {
    localStorage.setItem(historyKey.value, JSON.stringify(history.value.slice(0, 12)))
  } catch {
    /* ignore */
  }
}

async function loadSchema(db?: string) {
  schemaLoading.value = true
  schemaError.value = ''
  try {
    const url = `/api/db/${encodeURIComponent(props.resourceId)}/schema${db ? `?database=${encodeURIComponent(db)}` : ''}`
    const data = await api.get<DatabaseSchema>(url)
    schema.value = data
    if (view) view.dispatch({ effects: langCompartment.reconfigure(langExtension()) })
  } catch (err: any) {
    schemaError.value = err instanceof Error ? err.message : '读取数据库结构失败'
  } finally {
    schemaLoading.value = false
  }
}

function onDatabaseChange() {
  expanded.value = {}
  loadSchema(selectedDb.value || undefined)
}

function openTable(tb: DatabaseTable) {
  activeTable.value = tb.name
  viewMode.value = 'table'
}
function switchView(mode: 'sql' | 'table') {
  viewMode.value = mode
  if (mode === 'table' && !activeTable.value) {
    activeTable.value = tables.value[0]?.name || schema.value?.tables?.[0]?.name || ''
  }
  if (mode === 'sql' && view) window.setTimeout(() => view?.requestMeasure(), 0)
}
const tables = computed<DatabaseTable[]>(() => {
  const q = tableSearch.value.trim().toLowerCase()
  const list = schema.value?.tables || []
  if (!q) return list
  return list.filter((tb) => tb.name.toLowerCase().includes(q) || tb.columns.some((c) => c.name.toLowerCase().includes(q)))
})

const availableDbs = computed(() => {
  const d = schema.value?.databases || []
  const current = schema.value?.database
  return d.filter((x) => x !== current)
})

function replaceQuery(text: string, focus = true) {
  query.value = text
  if (view) {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
    if (focus) view.focus()
  }
}

function insertText(text: string) {
  if (!view) {
    query.value += text
    return
  }
  view.dispatch(view.state.replaceSelection(text))
  view.focus()
}

function selectTable(tb: DatabaseTable) {
  const escaped = tb.name.replace(/`/g, '``')
  replaceQuery(`SELECT *\nFROM \`${escaped}\`\nLIMIT 100;`)
}

function toggleTable(name: string) {
  expanded.value[name] = !expanded.value[name]
}

async function runQuery() {
  if (running.value) return
  const sqlText = view ? view.state.doc.toString() : query.value
  if (!sqlText.trim()) {
    errorMsg.value = '请输入要执行的 SQL 语句'
    hasRun.value = true
    return
  }
  running.value = true
  errorMsg.value = ''
  const started = performance.now()
  try {
    const res = await api.post<{ results: QueryResult[]; database: string }>(`/api/db/${encodeURIComponent(props.resourceId)}/query`, {
      sql: sqlText,
      database: selectedDb.value || undefined,
    })
    results.value = res.results || []
    hasRun.value = true
    totalMs.value = Math.round((res.results || []).reduce((a, r) => a + (r.durationMs || 0), 0)) || Math.round(performance.now() - started)
    const firstWithRows = results.value.findIndex((r) => r.columns.length > 0)
    activeResult.value = firstWithRows >= 0 ? firstWithRows : Math.max(0, results.value.length - 1)
    errorMsg.value = ''
    history.value = [{ sql: sqlText, at: new Date().toISOString(), ok: true, ms: totalMs.value }, ...history.value.filter((h) => h.sql !== sqlText)].slice(0, 12)
    saveHistory()
    if (/^\s*(create|drop|alter|rename|truncate)\b/i.test(sqlText)) loadSchema(selectedDb.value || undefined)
  } catch (err: any) {
    errorMsg.value = err instanceof Error ? err.message : 'SQL 执行失败'
    results.value = []
    hasRun.value = true
    activeResult.value = 0
    history.value = [{ sql: sqlText, at: new Date().toISOString(), ok: false, ms: Math.round(performance.now() - started) }, ...history.value.filter((h) => h.sql !== sqlText)].slice(0, 12)
    saveHistory()
  } finally {
    running.value = false
  }
}

function clearEditor() {
  replaceQuery('')
  view?.focus()
}

const examples = computed(() => {
  const first = schema.value?.tables?.[0]
  const list = [
    { label: '查看数据库版本', sql: 'SELECT VERSION() AS version, NOW() AS server_time;' },
    { label: '列出数据表', sql: 'SHOW TABLES;' },
  ]
  if (first) list.push({ label: `预览 ${first.name}`, sql: `SELECT * FROM \`${first.name}\`\nLIMIT 100;` })
  return list
})

const currentResult = computed<QueryResult | null>(() => results.value[activeResult.value] || null)

function formatCell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return 'NULL'
  const s = typeof v === 'number' ? String(v) : String(v)
  return s.length > 240 ? `${s.slice(0, 240)}…` : s
}
function fullCell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return 'NULL'
  return String(v)
}

onMounted(() => {
  loadHistory()
  if (editorEl.value) {
    view = new EditorView({
      state: EditorState.create({
        doc: query.value,
        extensions: [
          basicSetup,
          langCompartment.of(langExtension()),
          syntaxHighlighting(highlight),
          EditorView.theme(
            {
              '&': { height: '100%', fontSize: '13px' },
              '.cm-scroller': { fontFamily: '"JetBrains Mono Variable", "JetBrains Mono", monospace', lineHeight: '1.65' },
              '.cm-content': { padding: '10px 0' },
              '.cm-gutters': { paddingLeft: '6px' },
            },
            { dark: true },
          ),
          keymap.of([{ key: 'Mod-Enter', run: () => { runQuery(); return true } }]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) query.value = u.state.doc.toString()
          }),
        ],
      }),
      parent: editorEl.value,
    })
  }
  loadSchema()
  window.addEventListener('keydown', onGlobalKey)
})

function onGlobalKey(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    const target = e.target as HTMLElement | null
    if (target && editorEl.value?.contains(target)) return
    e.preventDefault()
    runQuery()
  }
}

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKey)
  view?.destroy()
  view = null
})
</script>

<template>
  <div class="pane flex h-full min-h-0 flex-col">
    <div class="flex min-h-0 flex-1">
      <!-- Schema sidebar -->
      <aside class="hidden w-[272px] shrink-0 flex-col border-r lg:flex" style="border-color: var(--border); background: var(--surface)">
        <div class="shrink-0 border-b p-3" style="border-color: var(--border)">
          <div class="mb-2 flex items-center justify-between">
            <span class="eyebrow flex items-center gap-1.5"><Database :size="12" /> 数据库结构</span>
            <button class="btn btn-ghost btn-icon btn-sm" title="刷新结构" :disabled="schemaLoading" @click="loadSchema(selectedDb || undefined)">
              <RefreshCw :size="13" :class="schemaLoading ? 'animate-spin' : ''" />
            </button>
          </div>
          <select class="select !h-[32px] !text-[12px]" :value="selectedDb" :disabled="schemaLoading" @change="selectedDb = ($event.target as HTMLSelectElement).value; onDatabaseChange()">
            <option value="">默认库：{{ schema?.database || '加载中…' }}</option>
            <option v-for="d in availableDbs" :key="d" :value="d">{{ d }}</option>
          </select>
          <div class="input-group mt-2">
            <Search :size="13" />
            <input v-model="tableSearch" class="input !h-[32px] !text-[12px]" placeholder="筛选表或字段…" />
          </div>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto p-2">
          <div v-if="schemaLoading && !schema" class="grid gap-1.5 p-1">
            <div v-for="i in 6" :key="i" class="shimmer h-8" />
          </div>
          <div v-else-if="schemaError" class="p-2">
            <div class="rounded-xl px-3 py-3 text-[11.5px] leading-relaxed" style="background: var(--red-soft); color: var(--red)">
              {{ schemaError }}
              <button class="btn btn-sm mt-2" @click="loadSchema(selectedDb || undefined)">重试</button>
            </div>
          </div>
          <div v-else-if="!tables.length" class="px-2 py-6 text-center text-[12px] text-2">
            {{ tableSearch ? '没有匹配的表或字段' : '当前数据库中没有数据表' }}
          </div>
          <div v-else class="grid gap-0.5">
            <div v-for="tb in tables" :key="tb.name" class="overflow-hidden rounded-lg">
              <div
                class="group flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[12.2px] transition-colors"
                :style="expanded[tb.name] ? { background: 'var(--surface-2)' } : {}"
                @mouseenter="($event.currentTarget as HTMLElement).style.background = 'var(--surface-2)'"
                @mouseleave="($event.currentTarget as HTMLElement).style.background = expanded[tb.name] ? 'var(--surface-2)' : 'transparent'"
              >
                <button class="flex min-w-0 flex-1 items-center gap-1.5 text-left" @click="toggleTable(tb.name)">
                  <component :is="expanded[tb.name] ? ChevronDown : ChevronRight" :size="12" class="shrink-0 text-3" />
                  <Table2 :size="13" class="shrink-0" style="color: var(--amber)" />
                  <span class="truncate font-semibold">{{ tb.name }}</span>
                  <span v-if="tb.rowEstimate !== undefined" class="num ml-auto shrink-0 pl-1 text-[10px] text-3">{{ tb.rowEstimate }}</span>
                </button>
                <button class="btn btn-ghost btn-icon btn-sm shrink-0 opacity-0 transition-opacity group-hover:opacity-100" title="可视化编辑数据" @click.stop="openTable(tb)">
                  <Table2 :size="13" />
                </button>
                <button class="btn btn-ghost btn-icon btn-sm shrink-0 opacity-0 transition-opacity group-hover:opacity-100" title="生成查询语句" @click.stop="selectTable(tb)">
                  <CirclePlay :size="13" />
                </button>
              </div>
              <div v-if="expanded[tb.name]" class="ml-4 border-l pl-2" style="border-color: var(--border)">
                <button
                  v-for="col in tb.columns"
                  :key="col.name"
                  class="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11.5px] hover:bg-[var(--surface-2)]"
                  :title="`点击插入列名 ${col.name}`"
                  @click="insertText(col.name)"
                >
                  <KeyRound v-if="col.key === 'PRI'" :size="10" class="shrink-0" style="color: var(--amber)" />
                  <Columns3 v-else :size="10" class="shrink-0 text-3" />
                  <span class="truncate font-medium">{{ col.name }}</span>
                  <span class="ml-auto shrink-0 truncate pl-2 text-[10px] text-3 mono">{{ col.type }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="shrink-0 border-t px-3 py-2 text-[10.5px] text-3" style="border-color: var(--border)">
          <div class="flex items-center gap-1.5"><Sparkles :size="11" /> 点击表名展开 · 列名插入编辑器</div>
        </div>
      </aside>

      <!-- Main -->
      <div class="flex min-w-0 flex-1 flex-col">
        <!-- toolbar -->
        <div class="flex min-h-[48px] shrink-0 flex-wrap items-center gap-2 border-b px-3.5 py-2" style="border-color: var(--border); background: var(--surface)">
          <span class="flex h-7 w-7 items-center justify-center rounded-lg" style="background: var(--amber-soft); color: var(--amber)"><Database :size="14" /></span>
          <div class="min-w-0">
            <div class="text-[12.5px] font-bold leading-tight">SQL 控制台</div>
            <div class="text-[10.5px] text-3">{{ schema?.database || '数据库' }} · MySQL</div>
          </div>
          <span class="badge badge-amber ml-1"><span class="dot" /> {{ selectedDb || schema?.database || 'default' }}</span>

          <div class="seg-tabs ml-2">
            <button type="button" :class="viewMode === 'table' ? 'on' : ''" @click="switchView('table')"><Table2 :size="12" class="mr-1 inline" /> 可视化编辑</button>
            <button type="button" :class="viewMode === 'sql' ? 'on' : ''" @click="switchView('sql')"><Terminal :size="12" class="mr-1 inline" /> SQL 命令行</button>
          </div>

          <div class="ml-auto flex flex-wrap items-center gap-1.5">
            <!-- mobile table picker -->
            <UiMenu :width="220" class="lg:hidden">
              <template #trigger>
                <button class="btn btn-sm"><Table2 :size="13" /> 数据表</button>
              </template>
              <div class="menu-label">选择表并生成查询</div>
              <div class="max-h-[240px] overflow-y-auto">
                <button v-for="tb in tables.slice(0, 60)" :key="tb.name" class="menu-item" @click="selectTable(tb)">
                  <Table2 :size="13" /> <span class="truncate">{{ tb.name }}</span>
                </button>
                <div v-if="!tables.length" class="px-3 py-3 text-[11.5px] text-3">暂无数据表</div>
              </div>
            </UiMenu>

            <UiMenu :width="320">
              <template #trigger>
                <button class="btn btn-sm" :disabled="!history.length"><History :size="13" /> 历史</button>
              </template>
              <div class="menu-label">最近执行（当前资源）</div>
              <div class="max-h-[260px] overflow-y-auto">
                <button v-for="(h, i) in history" :key="i" class="menu-item !flex-col !items-start !gap-1 !py-2" @click="replaceQuery(h.sql)">
                  <span class="mono line-clamp-2 w-full text-left text-[11px] leading-snug" style="color: var(--text)">{{ h.sql }}</span>
                  <span class="flex items-center gap-2 text-[10px] text-3">
                    <Clock :size="10" /> {{ formatRelative(h.at) }}
                    <span :style="{ color: h.ok ? 'var(--green)' : 'var(--red)' }">{{ h.ok ? `${h.ms}ms` : '失败' }}</span>
                  </span>
                </button>
                <div v-if="!history.length" class="px-3 py-3 text-[11.5px] text-3">还没有执行记录</div>
              </div>
            </UiMenu>

            <button class="btn btn-ghost btn-icon btn-sm" title="清空编辑器" @click="clearEditor"><Eraser :size="14" /></button>
            <button class="btn btn-primary btn-sm" :disabled="running" @click="runQuery">
              <Loader2 v-if="running" :size="13" class="animate-spin" />
              <Play v-else :size="13" />
              {{ running ? '执行中…' : '运行' }}
              <span class="kbd ml-1 hidden sm:inline-flex" style="background: rgba(14, 21, 5, 0.12); border-color: rgba(14, 21, 5, 0.18); color: var(--accent-ink)">⌘↵</span>
            </button>
          </div>
        </div>

        <!-- visual table editor -->
        <TableDataEditor
          v-if="viewMode === 'table' && activeTable"
          :resource-id="resourceId"
          :table="activeTable"
          :database="selectedDb || undefined"
          @close="switchView('sql')"
          @changed="loadSchema(selectedDb || undefined)"
        />
        <div v-else-if="viewMode === 'table'" class="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <Table2 :size="22" style="color: var(--amber)" />
          <div class="text-[13px] font-bold">选择要编辑的数据表</div>
          <div class="flex max-w-[520px] flex-wrap justify-center gap-2">
            <button v-for="tb in schema?.tables || []" :key="tb.name" class="btn btn-sm" @click="openTable(tb)"><Table2 :size="12" /> {{ tb.name }}</button>
          </div>
        </div>

        <div v-show="viewMode === 'sql'" class="flex min-h-0 flex-1 flex-col">
        <!-- editor -->
        <div class="relative shrink-0 border-b" style="height: 196px; border-color: var(--border); background: var(--code-bg)">
          <div ref="editorEl" class="sql-editor h-full w-full" />
          <div v-if="running" class="pointer-events-none absolute inset-0 flex items-center justify-center" style="background: rgba(9, 12, 16, 0.35)">
            <span class="inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-[11.5px] font-semibold" style="background: rgba(15, 19, 25, 0.92); color: #eef1e8; border: 1px solid rgba(255,255,255,.1)"><Loader2 :size="13" class="animate-spin" /> 正在执行查询…</span>
          </div>
        </div>

        <!-- results -->
        <div class="flex min-h-0 flex-1 flex-col" style="background: var(--bg)">
          <!-- result tabs bar -->
          <div class="flex min-h-[42px] shrink-0 flex-wrap items-center gap-1.5 border-b px-3.5 py-1.5" style="border-color: var(--border); background: var(--surface)">
            <template v-if="results.length">
              <button
                v-for="(r, i) in results"
                :key="i"
                class="inline-flex h-[28px] items-center gap-1.5 rounded-lg px-2.5 text-[11.5px] font-semibold transition-colors"
                :style="activeResult === i ? { background: 'var(--accent-soft)', color: 'var(--accent-text)', border: '1px solid var(--accent-border)' } : { background: 'var(--surface-2)', color: 'var(--text-2)', border: '1px solid var(--border)' }"
                @click="activeResult = i"
              >
                <Rows3 :size="12" />
                结果 {{ i + 1 }}
                <span class="opacity-70">{{ r.columns.length ? `${r.rowCount} 行` : `影响 ${r.affectedRows || 0} 行` }}</span>
              </button>
            </template>
            <span v-else class="text-[11.5px] font-semibold text-3">查询结果</span>

            <div v-if="hasRun && !errorMsg && currentResult" class="ml-auto flex items-center gap-3 text-[11px] text-3">
              <span class="inline-flex items-center gap-1"><Clock :size="11" /> {{ currentResult.durationMs }}ms</span>
              <span class="inline-flex items-center gap-1"><Rows3 :size="11" /> {{ currentResult.rowCount }} 行</span>
              <span class="hidden sm:inline">{{ currentResult.command }}</span>
            </div>
          </div>

          <!-- body -->
          <div class="min-h-0 flex-1 overflow-auto">
            <!-- initial -->
            <div v-if="!hasRun" class="flex h-full flex-col items-center justify-center px-6 py-8 text-center">
              <div class="flex h-12 w-12 items-center justify-center rounded-2xl" style="background: var(--amber-soft); color: var(--amber)"><Database :size="22" /></div>
              <div class="mt-3.5 text-[14px] font-bold">输入 SQL 并运行查询</div>
              <p class="mt-1.5 max-w-[420px] text-[12px] leading-relaxed text-2">
                由跳板后端代理执行，按 <span class="kbd">Ctrl</span> + <span class="kbd">Enter</span> 运行。
              </p>
              <div class="mt-4 flex flex-wrap justify-center gap-2">
                <button v-for="ex in examples" :key="ex.label" class="btn btn-sm" @click="replaceQuery(ex.sql); runQuery()">
                  <Play :size="11" /> {{ ex.label }}
                </button>
              </div>
            </div>

            <!-- error -->
            <div v-else-if="errorMsg" class="p-4">
              <div class="mx-auto max-w-[720px] rounded-2xl border p-4" style="border-color: color-mix(in srgb, var(--red) 26%, transparent); background: var(--red-soft)">
                <div class="flex items-start gap-2.5">
                  <CircleAlert :size="18" class="mt-0.5 shrink-0" style="color: var(--red)" />
                  <div class="min-w-0">
                    <div class="text-[13px] font-bold" style="color: var(--red)">SQL 执行失败</div>
                    <pre class="mono mt-1.5 whitespace-pre-wrap break-words text-[12px] leading-relaxed" style="color: var(--text)">{{ errorMsg }}</pre>
                  </div>
                </div>
              </div>
            </div>

            <!-- empty results -->
            <div v-else-if="!results.length" class="flex h-full items-center justify-center p-8 text-center text-[12.5px] text-2">没有返回结果</div>

            <!-- affected rows -->
            <div v-else-if="currentResult && !currentResult.columns.length" class="p-4">
              <div class="mx-auto max-w-[720px] rounded-2xl border p-5" style="border-color: color-mix(in srgb, var(--green) 24%, transparent); background: var(--green-soft)">
                <div class="flex items-start gap-3">
                  <CheckCircle2 :size="20" class="mt-0.5 shrink-0" style="color: var(--green)" />
                  <div>
                    <div class="text-[13.5px] font-bold">{{ currentResult.message || '语句执行成功' }}</div>
                    <div class="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-2">
                      <span>影响行数：<span class="font-bold num" style="color: var(--text)">{{ currentResult.affectedRows ?? 0 }}</span></span>
                      <span v-if="currentResult.insertId">插入 ID：<span class="font-bold num" style="color: var(--text)">{{ currentResult.insertId }}</span></span>
                      <span>耗时：<span class="font-bold num" style="color: var(--text)">{{ currentResult.durationMs }}ms</span></span>
                      <span>命令：<span class="mono font-semibold">{{ currentResult.command }}</span></span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <!-- table -->
            <template v-else-if="currentResult">
              <div v-if="currentResult.rowCount === 0" class="px-4 pb-2 pt-4 text-[12px] text-2">
                <span class="inline-flex items-center gap-1.5 rounded-lg px-3 py-2" style="background: var(--surface); border: 1px solid var(--border)"><CircleAlert :size="13" /> 查询成功，但返回了 0 行。</span>
              </div>
              <div class="p-3.5">
                <div class="table-wrap border" style="border-color: var(--border); background: var(--surface)">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th style="width: 48px; text-align: right">#</th>
                        <th v-for="col in currentResult.columns" :key="col">
                          <span class="inline-flex items-center gap-1.5"><Columns3 :size="11" class="opacity-60" /> {{ col }}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="(row, ri) in currentResult.rows" :key="ri">
                        <td class="num text-right text-[11px] text-3">{{ ri + 1 }}</td>
                        <td v-for="(cell, ci) in row" :key="ci" class="max-w-[340px]" :title="fullCell(cell)">
                          <span v-if="cell === null" class="mono text-[11.5px] italic text-3">NULL</span>
                          <span v-else class="mono block truncate text-[12px]" :style="typeof cell === 'number' ? 'color: var(--amber)' : ''">{{ formatCell(cell) }}</span>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <div class="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-3">
                  <span>共 {{ currentResult.rowCount }} 行{{ currentResult.rowCount >= 1000 ? '（最多返回 1000 行）' : '' }}</span>
                  <span>总耗时 {{ totalMs }}ms · 数据库 {{ selectedDb || schema?.database || 'default' }} · 结果由跳板服务器代理返回</span>
                </div>
              </div>
            </template>
          </div>
        </div>
        </div>
      </div>
    </div>
  </div>
</template>
