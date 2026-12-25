<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Check, Copy, Eraser, Loader2, PlugZap, RefreshCw, TerminalSquare, WifiOff, TriangleAlert } from 'lucide-vue-next'

const props = defineProps<{ resourceId: string; resourceName: string }>()

type Status = 'connecting' | 'connected' | 'closed' | 'error'
const status = ref<Status>('connecting')
const statusText = ref('正在建立安全隧道…')
const errorMsg = ref('')
const sessionId = ref('')
const connectedLabel = ref('')
const containerEl = ref<HTMLElement | null>(null)
const wrapEl = ref<HTMLElement | null>(null)
const copied = ref(false)

let term: Terminal | null = null
let fit: FitAddon | null = null
let ws: WebSocket | null = null
let ro: ResizeObserver | null = null
let disposed = false
let resizeTimer: number | undefined

const theme = {
  background: '#0b0e13',
  foreground: '#dbe6d6',
  cursor: '#b8f24a',
  cursorAccent: '#0b0e13',
  selectionBackground: 'rgba(184, 242, 74, 0.24)',
  black: '#1b222c',
  red: '#ff7a70',
  green: '#5fe0a0',
  yellow: '#f3b562',
  blue: '#7faaff',
  magenta: '#b8a4ff',
  cyan: '#6fd6e8',
  white: '#eef1e8',
  brightBlack: '#687268',
  brightRed: '#ff9e96',
  brightGreen: '#8af0bf',
  brightYellow: '#ffd08a',
  brightBlue: '#a8c4ff',
  brightMagenta: '#d4c8ff',
  brightCyan: '#9ae6f2',
  brightWhite: '#ffffff',
}

function encodeBase64(input: string): string {
  const bytes = new TextEncoder().encode(input)
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin)
}

function decodeBase64(data: string): string {
  const bin = atob(data)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new TextDecoder('utf-8').decode(bytes)
}

function send(payload: Record<string, unknown>) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload))
    } catch {
      /* ignore */
    }
  }
}

function fitNow() {
  if (!fit || !term) return
  try {
    fit.fit()
  } catch {
    /* ignore */
  }
  send({ type: 'resize', cols: term.cols, rows: term.rows })
}

function scheduleFit() {
  if (resizeTimer) window.clearTimeout(resizeTimer)
  resizeTimer = window.setTimeout(() => {
    fitNow()
    term?.focus()
  }, 60)
}

function writeLine(text: string, color = '#8a9386') {
  term?.writeln(`\x1b[38;5;245m── ${text}\x1b[0m`)
}

function connect() {
  if (disposed) return
  status.value = 'connecting'
  statusText.value = '正在建立安全隧道…'
  errorMsg.value = ''
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const socket = new WebSocket(`${proto}//${location.host}/ws/terminal/${encodeURIComponent(props.resourceId)}`)
  ws = socket

  socket.onopen = () => {
    if (ws !== socket) return
    statusText.value = '等待会话就绪…'
  }

  socket.onmessage = (ev) => {
    if (ws !== socket) return
    let msg: any
    try {
      msg = JSON.parse(String(ev.data))
    } catch {
      return
    }
    if (msg.type === 'ready') {
      status.value = 'connected'
      sessionId.value = msg.sessionId || ''
      connectedLabel.value = `${msg.username ? msg.username + '@' : ''}${msg.hostLabel || props.resourceName} · ${String(msg.protocol || '').toUpperCase()}${msg.demo ? ' · 演示沙箱' : ''}`
      statusText.value = '已连接'
      fitNow()
      term?.focus()
    } else if (msg.type === 'data' && typeof msg.data === 'string') {
      try {
        term?.write(decodeBase64(msg.data))
      } catch {
        /* ignore malformed frame */
      }
    } else if (msg.type === 'error') {
      status.value = 'error'
      errorMsg.value = msg.message || '会话出错'
      statusText.value = '连接失败'
      term?.write(`\r\n\x1b[1;31m[${msg.message || '会话出错'}]\x1b[0m\r\n`)
    } else if (msg.type === 'exit') {
      status.value = 'closed'
      statusText.value = '会话已结束'
      term?.write(`\r\n\x1b[38;5;245m── ${msg.message || '会话已结束'} ──\x1b[0m\r\n`)
    }
  }

  socket.onerror = () => {
    if (ws !== socket) return
    if (status.value !== 'error') {
      status.value = 'error'
      errorMsg.value = '无法连接到跳板服务器的终端通道'
      statusText.value = '连接中断'
    }
  }

  socket.onclose = (ev) => {
    if (ws !== socket) return
    ws = null
    if (status.value === 'connected' && ev.code !== 1000) {
      status.value = 'closed'
      statusText.value = '连接已断开'
      term?.write('\r\n\x1b[38;5;245m── 与跳板服务器的连接已断开 ──\x1b[0m\r\n')
    } else if (status.value === 'connecting') {
      status.value = 'error'
      errorMsg.value = ev.code === 4401 ? '登录状态已失效，请重新登录后再试' : '会话在就绪前被关闭'
      statusText.value = '连接失败'
    }
  }
}

function reconnect() {
  if (ws) {
    const old = ws
    ws = null
    try {
      old.close()
    } catch {
      /* ignore */
    }
  }
  term?.write('\r\n\x1b[38;5;245m── 正在重新连接… ──\x1b[0m\r\n')
  connect()
}

function clearScreen() {
  term?.clear()
  term?.focus()
}

async function copySelection() {
  const sel = term?.getSelection()
  if (!sel) return
  try {
    await navigator.clipboard.writeText(sel)
    copied.value = true
    window.setTimeout(() => (copied.value = false), 1600)
  } catch {
    /* clipboard unavailable */
  }
}

onMounted(() => {
  if (!containerEl.value) return
  term = new Terminal({
    cursorBlink: true,
    cursorStyle: 'bar',
    fontSize: 13,
    lineHeight: 1.35,
    fontFamily: '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace',
    theme,
    allowTransparency: false,
    scrollback: 4000,
    convertEol: false,
  })
  fit = new FitAddon()
  term.loadAddon(fit)
  term.loadAddon(new WebLinksAddon())
  term.open(containerEl.value)
  fitNow()

  term.onData((data) => send({ type: 'input', data: encodeBase64(data) }))
  term.onResize(() => send({ type: 'resize', cols: term?.cols || 120, rows: term?.rows || 32 }))

  ro = new ResizeObserver(() => {
    if (status.value === 'connected') {
      fitNow()
    }
  })
  ro.observe(containerEl.value)

  connect()
})

watch(
  () => props.resourceId,
  () => {
    if (ws) {
      const old = ws
      ws = null
      try {
        old.close()
      } catch {
        /* ignore */
      }
    }
    term?.reset()
    connect()
  },
)

onBeforeUnmount(() => {
  disposed = true
  if (resizeTimer) window.clearTimeout(resizeTimer)
  ro?.disconnect()
  if (ws) {
    const old = ws
    ws = null
    try {
      old.close()
    } catch {
      /* ignore */
    }
  }
  term?.dispose()
  term = null
})
</script>

<template>
  <div ref="wrapEl" class="pane flex h-full min-h-0 flex-col" style="background: #0b0e13; border-color: rgba(255, 255, 255, 0.08)">
    <!-- toolbar -->
    <div class="flex h-[46px] shrink-0 items-center gap-2.5 border-b px-3.5" style="border-color: rgba(255, 255, 255, 0.07); background: #0f1319">
      <span class="flex h-7 w-7 items-center justify-center rounded-lg" style="background: rgba(184, 242, 74, 0.1); color: #b8f24a"><TerminalSquare :size="15" /></span>
      <div class="min-w-0">
        <div class="truncate text-[12.5px] font-bold text-[#eef1e8]">{{ resourceName }}</div>
        <div class="truncate text-[10.5px] text-[#8a9386]">
          {{ status === 'connected' ? connectedLabel : statusText }}
        </div>
      </div>

      <span
        class="badge ml-2"
        :style="status === 'connected'
          ? { background: 'rgba(95,224,160,.12)', color: '#5fe0a0', borderColor: 'rgba(95,224,160,.25)' }
          : status === 'connecting'
            ? { background: 'rgba(243,181,98,.12)', color: '#f3b562', borderColor: 'rgba(243,181,98,.25)' }
            : status === 'error'
              ? { background: 'rgba(255,122,112,.12)', color: '#ff7a70', borderColor: 'rgba(255,122,112,.25)' }
              : { background: 'rgba(255,255,255,.06)', color: '#9da79c', borderColor: 'rgba(255,255,255,.1)' }"
      >
        <Loader2 v-if="status === 'connecting'" :size="11" class="animate-spin" />
        <span v-else class="dot" />
        {{ status === 'connected' ? '已连接' : statusText }}
      </span>

      <div class="ml-auto flex items-center gap-1">
        <button class="ts-btn" title="复制选中内容" :disabled="status !== 'connected'" @click="copySelection">
          <Check v-if="copied" :size="14" style="color: #5fe0a0" />
          <Copy v-else :size="14" />
        </button>
        <button class="ts-btn" title="清屏" @click="clearScreen"><Eraser :size="14" /></button>
        <button class="ts-btn" title="重新连接" :disabled="status === 'connecting'" @click="reconnect">
          <RefreshCw :size="14" :class="status === 'connecting' ? 'animate-spin' : ''" />
        </button>
      </div>
    </div>

    <!-- terminal -->
    <div class="relative min-h-0 flex-1" style="background: #0b0e13">
      <div ref="containerEl" class="h-full w-full px-3 py-2" @click="term?.focus()" />

      <!-- error overlay -->
      <div v-if="status === 'error'" class="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center p-4">
        <div class="pointer-events-auto flex max-w-[520px] items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[12px] leading-relaxed shadow-xl" style="background: rgba(20, 12, 13, 0.95); border-color: rgba(255, 122, 112, 0.3); color: #ffb3ad">
          <TriangleAlert :size="16" class="mt-0.5 shrink-0" style="color: #ff7a70" />
          <div class="flex-1">
            <div class="font-bold text-[#ffd6d2]">终端连接失败</div>
            <div class="mt-0.5">{{ errorMsg }}</div>
            <button class="btn btn-sm mt-2.5" style="background: rgba(255,255,255,.08); border-color: rgba(255,255,255,.14); color: #eef1e8" @click="reconnect">
              <PlugZap :size="13" /> 重新连接
            </button>
          </div>
        </div>
      </div>

      <div v-if="status === 'closed'" class="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center p-4">
        <div class="pointer-events-auto flex items-center gap-3 rounded-xl border px-3.5 py-2.5 text-[12px] shadow-xl" style="background: rgba(15, 19, 25, 0.95); border-color: rgba(255, 255, 255, 0.12); color: #9da79c">
          <WifiOff :size="14" />
          <span>会话已结束。</span>
          <button class="btn btn-sm" style="background: rgba(255,255,255,.08); border-color: rgba(255,255,255,.14); color: #eef1e8" @click="reconnect">
            <RefreshCw :size="12" /> 新建会话
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ts-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: #9da79c;
  transition: background 0.12s ease, color 0.12s ease;
}
.ts-btn:hover {
  background: rgba(255, 255, 255, 0.07);
  color: #eef1e8;
}
.ts-btn:disabled {
  opacity: 0.4;
  pointer-events: none;
}
</style>
