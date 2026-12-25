<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  ArrowLeft, Plus, Pencil, Trash2, Loader2, AlertCircle, RefreshCw, Check, X, Rows3, KeyRound, ChevronLeft, ChevronRight, Table2,
} from 'lucide-vue-next'
import UiModal from '@/components/ui/UiModal.vue'
import EmptyState from '@/components/EmptyState.vue'
import { api } from '@/lib/api'
import { toastError, useToast } from '@/lib/toast'
import type { DatabaseColumn, TableRows } from '@shared/types'

const props = defineProps<{ readOnly?: boolean; resourceId: string; table: string; database?: string }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'changed'): void }>()
const toast = useToast()

const data = ref<TableRows | null>(null)
const loading = ref(true)
const error = ref('')
const limit = 25
const offset = ref(0)
const deletingKey = ref<string | null>(null)
const busyKey = ref<string | null>(null)

const formOpen = ref(false)
const formMode = ref<'add' | 'edit'>('add')
const formValues = ref<Record<string, string>>({})
const formTarget = ref<Record<string, string | number | null> | null>(null)
const formError = ref('')
const saving = ref(false)

const dbQuery = computed(() => (props.database ? `&database=${encodeURIComponent(props.database)}` : ''))
const primaryKey = computed(() => data.value?.primaryKey || [])
const columns = computed<DatabaseColumn[]>(() => data.value?.columns || [])
const canEdit = computed(() => !props.readOnly && primaryKey.value.length > 0 && columns.value.some((c) => c.key !== 'PRI'))
const total = computed(() => data.value?.total || 0)
const pageStart = computed(() => (total.value === 0 ? 0 : offset.value + 1))
const pageEnd = computed(() => Math.min(total.value, offset.value + limit))

function isAutoIncrement(col: DatabaseColumn): boolean {
  return (col.extra || '').toLowerCase().includes('auto_increment')
}
function isGenerated(col: DatabaseColumn): boolean {
  return (col.extra || '').toLowerCase().includes('generated')
}
function isPk(col: DatabaseColumn): boolean {
  return col.key === 'PRI'
}
function editableColumns(mode: 'add' | 'edit'): DatabaseColumn[] {
  return columns.value.filter((c) => {
    if (isGenerated(c)) return false
    if (mode === 'edit' && isPk(c)) return false
    return true
  })
}
function formatCell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return 'NULL'
  const s = String(v)
  return s.length > 160 ? `${s.slice(0, 160)}…` : s
}
function rowKey(row: (string | number | null)[]): string {
  return primaryKey.value.map((pk) => String(row[columns.value.findIndex((c) => c.name === pk)] ?? '')).join('\u0001')
}
function pkFromRow(row: (string | number | null)[]): Record<string, string | number | null> {
  const out: Record<string, string | number | null> = {}
  for (const pk of primaryKey.value) {
    const idx = columns.value.findIndex((c) => c.name === pk)
    out[pk] = idx >= 0 ? row[idx] : null
  }
  return out
}

async function load(keepOffset = true) {
  loading.value = true
  error.value = ''
  if (!keepOffset) offset.value = 0
  try {
    const url = `/api/db/${encodeURIComponent(props.resourceId)}/rows?table=${encodeURIComponent(props.table)}&limit=${limit}&offset=${offset.value}${dbQuery.value}`
    const res = await api.get<TableRows>(url)
    data.value = res
    if (offset.value > 0 && res.rows.length === 0 && res.total > 0) {
      offset.value = Math.max(0, offset.value - limit)
      await load(true)
    }
  } catch (err: any) {
    error.value = err instanceof Error ? err.message : '读取数据表失败'
    toastError(err, '读取数据表失败')
  } finally {
    loading.value = false
  }
}

watch(
  () => [props.resourceId, props.table, props.database],
  () => {
    offset.value = 0
    data.value = null
    void load(false)
  },
  { immediate: true },
)

function openAdd() {
  if (!canEdit.value) {
    toast.warning(primaryKey.value.length ? '该表没有可编辑字段' : '该表没有主键，仅支持 SQL 命令行修改')
    return
  }
  formMode.value = 'add'
  formTarget.value = null
  formError.value = ''
  const vals: Record<string, string> = {}
  for (const col of columns.value) {
    if (isAutoIncrement(col) || isGenerated(col)) continue
    vals[col.name] = ''
  }
  formValues.value = vals
  formOpen.value = true
}

function openEdit(row: (string | number | null)[]) {
  if (!canEdit.value) {
    toast.warning('该表没有主键，仅支持 SQL 命令行修改')
    return
  }
  formMode.value = 'edit'
  formTarget.value = pkFromRow(row)
  formError.value = ''
  const vals: Record<string, string> = {}
  columns.value.forEach((col, idx) => {
    if (isPk(col) || isGenerated(col)) return
    const v = row[idx]
    vals[col.name] = v === null || v === undefined ? '' : String(v)
  })
  formValues.value = vals
  formOpen.value = true
}

function buildPayloadColumns(mode: 'add' | 'edit'): Record<string, string> {
  const out: Record<string, string> = {}
  for (const col of editableColumns(mode)) {
    if (!(col.name in formValues.value)) continue
    const raw = formValues.value[col.name]
    if (mode === 'add' && isAutoIncrement(col) && raw === '') continue
    out[col.name] = raw
  }
  return out
}

async function save() {
  if (saving.value) return
  formError.value = ''
  const values = buildPayloadColumns(formMode.value)
  if (!Object.keys(values).length) {
    formError.value = '请填写至少一个字段'
    return
  }
  saving.value = true
  try {
    const base = `/api/db/${encodeURIComponent(props.resourceId)}/rows`
    if (formMode.value === 'add') {
      await api.post(base, { table: props.table, database: props.database || undefined, values })
      toast.success('已新增数据行')
    } else {
      await api.patch(base, { table: props.table, database: props.database || undefined, pk: formTarget.value, values })
      toast.success('已更新数据行')
    }
    formOpen.value = false
    await load()
    emit('changed')
  } catch (err: any) {
    formError.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    saving.value = false
  }
}

async function removeRow(row: (string | number | null)[]) {
  const key = rowKey(row)
  if (!canEdit.value) {
    toast.warning('该表没有主键，仅支持 SQL 命令行修改')
    return
  }
  if (deletingKey.value !== key) {
    deletingKey.value = key
    window.setTimeout(() => {
      if (deletingKey.value === key) deletingKey.value = null
    }, 3200)
    return
  }
  deletingKey.value = null
  busyKey.value = key
  try {
    const res = await api.post<{ affectedRows: number }>(`/api/db/${encodeURIComponent(props.resourceId)}/rows/delete`, {
      table: props.table,
      database: props.database || undefined,
      pk: pkFromRow(row),
    })
    toast.success(`已删除 ${res.affectedRows} 行`)
    await load()
    emit('changed')
  } catch (err) {
    toastError(err, '删除数据行失败')
  } finally {
    busyKey.value = null
  }
}

function prevPage() {
  if (offset.value <= 0 || loading.value) return
  offset.value = Math.max(0, offset.value - limit)
  void load()
}
function nextPage() {
  if (offset.value + limit >= total.value || loading.value) return
  offset.value += limit
  void load()
}
function refresh() {
  void load()
  emit('changed')
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" style="background: var(--bg)">
    <div class="flex min-h-[46px] shrink-0 flex-wrap items-center gap-2 border-b px-3.5 py-2" style="border-color: var(--border); background: var(--surface)">
      <button v-if="!readOnly" class="btn btn-ghost btn-sm" @click="emit('close')"><ArrowLeft :size="13" /> 返回 SQL</button>
      <span class="flex h-7 w-7 items-center justify-center rounded-lg" style="background: var(--amber-soft); color: var(--amber)"><Table2 :size="14" /></span>
      <div class="min-w-0">
        <div class="mono truncate text-[12.5px] font-bold">{{ table }}</div>
        <div class="text-[10.5px] text-3">
          {{ database || '默认库' }} · 共 {{ total }} 行
          <template v-if="primaryKey.length">· 主键 {{ primaryKey.join(', ') }}</template>
          <template v-else>· 无主键（只读）</template>
        </div>
      </div>
      <div class="ml-auto flex flex-wrap items-center gap-1.5">
        <button class="btn btn-sm" :disabled="loading" @click="refresh">
          <RefreshCw :size="13" :class="loading ? 'animate-spin' : ''" /> 刷新
        </button>
        <button class="btn btn-primary btn-sm" :disabled="!canEdit || loading" title="新增数据行" @click="openAdd">
          <Plus :size="13" /> 新增行
        </button>
      </div>
    </div>

    <div class="min-h-0 flex-1 overflow-auto">
      <div v-if="loading && !data" class="p-4">
        <div class="grid gap-2">
          <div v-for="i in 8" :key="i" class="shimmer h-[38px]" />
        </div>
      </div>

      <div v-else-if="error && !data" class="p-5">
        <div class="rounded-2xl border p-6 text-center" style="border-color: color-mix(in srgb, var(--red) 24%, transparent); background: var(--red-soft)">
          <AlertCircle :size="22" class="mx-auto" style="color: var(--red)" />
          <div class="mt-2.5 text-[13.5px] font-bold">无法读取数据表</div>
          <p class="mx-auto mt-1 max-w-[420px] text-[12px] leading-relaxed text-2">{{ error }}</p>
          <button class="btn btn-sm mt-3.5" @click="load()"><RefreshCw :size="13" /> 重试</button>
        </div>
      </div>

      <div v-else-if="data" class="p-3.5">
        <div v-if="error" class="mb-3 flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-[12px]" style="background: var(--red-soft); color: var(--red)">
          <span>{{ error }}</span>
          <button class="btn btn-sm" @click="load()">重试</button>
        </div>

        <EmptyState v-if="!data.rows.length" :icon="Rows3" title="暂无数据" :description="readOnly ? '当前表暂无数据' : canEdit ? '点击「新增行」插入第一条数据。' : '该表没有主键，请使用 SQL 命令行写入。'">
          <button v-if="canEdit" class="btn btn-primary btn-sm" @click="openAdd"><Plus :size="13" /> 新增行</button>
        </EmptyState>

        <template v-else>
          <div class="table-wrap border" style="border-color: var(--border); background: var(--surface)">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width: 46px; text-align: right">#</th>
                  <th v-for="col in data.columns" :key="col.name" :style="col.key === 'PRI' ? 'min-width: 110px' : 'min-width: 110px'">
                    <span class="inline-flex items-center gap-1.5">
                      <KeyRound v-if="col.key === 'PRI'" :size="11" style="color: var(--amber)" />
                      <span>{{ col.name }}</span>
                      <span class="text-[10px] font-normal opacity-60 mono">{{ col.type }}</span>
                    </span>
                  </th>
                  <th style="width: 108px" class="text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(row, ri) in data.rows" :key="ri">
                  <td class="num text-right text-[11px] text-3">{{ offset + ri + 1 }}</td>
                  <td v-for="(cell, ci) in row" :key="ci" class="max-w-[260px]">
                    <span v-if="cell === null" class="mono text-[11px] italic text-3">NULL</span>
                    <span v-else class="mono block truncate text-[12px]" :title="String(cell)">{{ formatCell(cell) }}</span>
                  </td>
                  <td>
                    <div class="flex items-center justify-end gap-0.5">
                      <button class="btn btn-ghost btn-icon btn-sm" title="编辑数据行" :disabled="!canEdit" @click="openEdit(row)">
                        <Pencil :size="13" />
                      </button>
                      <button
                        class="btn btn-sm"
                        :class="deletingKey === rowKey(row) ? 'btn-danger' : 'btn-ghost btn-icon'"
                        :disabled="!canEdit || busyKey === rowKey(row)"
                        title="删除数据行"
                        @click="removeRow(row)"
                      >
                        <Loader2 v-if="busyKey === rowKey(row)" :size="13" class="animate-spin" />
                        <Trash2 v-else :size="13" />
                        <span v-if="deletingKey === rowKey(row)">确认删除？</span>
                      </button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div class="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-3">
            <span>显示第 {{ pageStart }}–{{ pageEnd }} 行，共 {{ total }} 行{{ loading ? ' · 刷新中…' : '' }}</span>
            <div class="flex items-center gap-1.5">
              <button class="btn btn-sm" :disabled="offset === 0 || loading" @click="prevPage"><ChevronLeft :size="13" /> 上一页</button>
              <span class="num px-1">{{ Math.floor(offset / limit) + 1 }} / {{ Math.max(1, Math.ceil(total / limit)) }}</span>
              <button class="btn btn-sm" :disabled="offset + limit >= total || loading" @click="nextPage">下一页 <ChevronRight :size="13" /></button>
            </div>
          </div>
        </template>
      </div>
    </div>

    <!-- add / edit row modal -->
    <UiModal
      :open="formOpen"
      :title="(formMode === 'add' ? '新增行 · ' : '编辑行 · ') + table"
      :description="formMode === 'add' ? '留空写入 NULL 或默认值' : `主键 ${primaryKey.join(', ')} 只读`"
      size="lg"
      :close-on-backdrop="!saving"
      @update:open="!$event && (formOpen = false)"
    >
      <form class="max-h-[60vh] space-y-3 overflow-y-auto pr-1" @submit.prevent="save">
        <div v-if="formError" class="flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[12.5px] leading-relaxed" style="border-color: color-mix(in srgb, var(--red) 30%, transparent); background: var(--red-soft); color: var(--text)">
          <AlertCircle :size="15" class="mt-0.5 shrink-0" style="color: var(--red)" />
          <span>{{ formError }}</span>
        </div>
        <div class="form-grid">
          <div v-for="col in editableColumns(formMode)" :key="col.name">
            <label class="field-label" :for="'td-' + col.name">
              <span class="mono">{{ col.name }}</span>
              <span class="ml-1.5 text-[10px] font-normal uppercase opacity-60">{{ col.type }}</span>
              <span v-if="col.key === 'PRI'" class="ml-1 badge badge-amber" style="height: 16px; font-size: 9px">PK</span>
            </label>
            <input
              :id="'td-' + col.name"
              v-model="formValues[col.name]"
              class="input mono"
              :placeholder="formMode === 'add' && isAutoIncrement(col) ? '自增（留空）' : col.nullable ? 'NULL' : col.defaultValue != null ? `默认 ${col.defaultValue}` : '必填'"
              autocomplete="off"
              spellcheck="false"
            />
          </div>
        </div>
        <div v-if="!editableColumns(formMode).length" class="rounded-xl border border-dashed px-4 py-6 text-center text-[12px] text-2" style="border-color: var(--border-strong)">
          该表没有可编辑的字段
        </div>
      </form>
      <template #footer>
        <button class="btn" :disabled="saving" @click="formOpen = false"><X :size="13" /> 取消</button>
        <button class="btn btn-primary" :disabled="saving" @click="save">
          <Loader2 v-if="saving" :size="14" class="animate-spin" />
          <Check v-else :size="14" />
          {{ saving ? '保存中…' : formMode === 'add' ? '插入数据行' : '保存修改' }}
        </button>
      </template>
    </UiModal>
  </div>
</template>
