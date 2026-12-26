<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  Volume2, VolumeX, X, RotateCw, Maximize2, Minimize2, ShieldCheck, Loader2, AlertTriangle, Keyboard, Lock, Radio, CircleAlert,
} from 'lucide-vue-next'
import DemoDesktop from '@/components/DemoDesktop.vue'
import { api } from '@/lib/api'
import type { DesktopLaunchResult, RustDeskPeerInfo } from '@shared/types'

const props = defineProps<{
  open: boolean
  resourceId: string
  resourceName: string
  demo?: boolean
  demoLaunch?: DesktopLaunchResult | null
}>()
const emit = defineEmits<{ (e: 'close'): void }>()

type Phase = 'connecting' | 'streaming' | 'ended' | 'error'
const CODEC_LABEL: Record<string, string> = { vp9: 'VP9', vp8: 'VP8', av1: 'AV1', h264: 'H.264', h265: 'H.265' }

const phase = ref<Phase>('connecting')
const statusMsg = ref('正在连接跳板服务器…')
const errorMsg = ref('')
const errorCode = ref('')
const sessionId = ref('')
const startedAt = ref(0)
const elapsed = ref(0)
const firstFrame = ref(false)
const statsText = ref('')
const codecLabel = ref('')
const notice = ref('')
const peer = ref<RustDeskPeerInfo | null>(null)
const demoProfile = ref<'ubuntu' | 'windows' | 'design'>('ubuntu')
const isFullscreen = ref(false)
const focused = ref(false)

const stageRef = ref<HTMLDivElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)

const demoMode = computed(() => !!props.demo && !!props.demoLaunch)
const bridgeInfo = computed(() => {
  const platform = peer.value?.platform || ''
  const displayCount = peer.value?.displays?.length || 0
  if (platform || displayCount) return `${platform || '远端主机'}${displayCount ? ` · ${displayCount} 个显示器` : ''}`
  return 'RustDesk 端到端加密 · 跳板服务器桥接'
})

let ws: WebSocket | null = null
let intentionalClose = false
let terminalFrame = false
let decoder: VideoDecoder | null = null
let decoderCodec = ''
let decoderCodecString = ''
let needKeyframe = true
let timestampUs = 0
let byteWindow = 0
let frameWindow = 0
let lastKeyRequest = 0
let decodeErrors = 0
let lastDisplayIndex = 0
let videoW = 0
let videoH = 0
let tickTimer: number | undefined
let noticeTimer: number | undefined
let moveRaf = 0
let pendingMove: { x: number; y: number; mods: number[] } | null = null
let demoEnded = false
const textDecoder = new TextDecoder()

// ------------------------------------------------------------------ codec
function codecToWebCodecs(codec: string): string | null {
  switch (codec) {
    case 'vp9':
      return 'vp09.00.10.08'
    case 'vp8':
      return 'vp8'
    case 'av1':
      return 'av01.0.04M.08'
    case 'h264':
      return 'avc1.42E01E'
    case 'h265':
      return 'hvc1.1.6.L93.B0'
    default:
      return null
  }
}

function closeDecoder(): void {
  if (decoder) {
    try {
      if (decoder.state !== 'closed') decoder.close()
    } catch {
      /* ignore */
    }
  }
  decoder = null
  decoderCodec = ''
  decoderCodecString = ''
}

function failSession(code: string, message: string): void {
  if (phase.value === 'error') return
  phase.value = 'error'
  errorCode.value = code
  errorMsg.value = message
  terminalFrame = true
  if (ws) {
    intentionalClose = true
    try {
      ws.close()
    } catch {
      /* ignore */
    }
    ws = null
  }
}

function setupDecoder(codec: string): boolean {
  if (typeof VideoDecoder === 'undefined' || typeof EncodedVideoChunk === 'undefined') {
    failSession('decode_unsupported', '当前浏览器不支持 WebCodecs 视频解码')
    return false
  }
  const codecString = codecToWebCodecs(codec)
  if (!codecString) {
    failSession('codec_unsupported', `RustDesk 主机发送了不支持的视频编码 ${codec.toUpperCase()}`)
    return false
  }
  closeDecoder()
  const dec = new VideoDecoder({
    output: onDecodedFrame,
    error: onDecoderError,
  })
  try {
    dec.configure({ codec: codecString, optimizeForLatency: true })
  } catch {
    try {
      dec.configure({ codec: codecString })
    } catch {
      try {
        dec.close()
      } catch {
        /* ignore */
      }
      failSession('codec_unsupported', `浏览器无法解码 ${CODEC_LABEL[codec] || codec.toUpperCase()} 视频流`)
      return false
    }
  }
  decoder = dec
  decoderCodec = codec
  decoderCodecString = codecString
  needKeyframe = true
  codecLabel.value = CODEC_LABEL[codec] || codec.toUpperCase()
  return true
}

function onDecodedFrame(frame: VideoFrame): void {
  try {
    const canvas = canvasRef.value
    if (!canvas) return
    const w = frame.displayWidth || frame.codedWidth
    const h = frame.displayHeight || frame.codedHeight
    if (!w || !h) return
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    const ctx = canvas.getContext('2d', { alpha: false })
    if (ctx) ctx.drawImage(frame, 0, 0, w, h)
    videoW = w
    videoH = h
    decodeErrors = 0
    if (!firstFrame.value) {
      firstFrame.value = true
      phase.value = 'streaming'
      statusMsg.value = '视频流已建立'
      void nextTick(() => stageRef.value?.focus())
    } else if (phase.value !== 'streaming') {
      phase.value = 'streaming'
    }
  } finally {
    frame.close()
  }
}

function onDecoderError(): void {
  decodeErrors += 1
  closeDecoder()
  if (phase.value === 'streaming' && decodeErrors >= 5) {
    failSession('decode_failed', `视频解码失败（${CODEC_LABEL[decoderCodec] || 'VP9'}）`)
    return
  }
  if (decodeErrors >= 5) {
    failSession('decode_failed', '视频解码器初始化失败')
    return
  }
  requestKeyframe(true)
}

function requestKeyframe(force = false): void {
  const now = Date.now()
  if (!force && now - lastKeyRequest < 700) return
  lastKeyRequest = now
  if (ws && ws.readyState === 1) {
    try {
      ws.send(JSON.stringify({ type: 'refresh' }))
    } catch {
      /* ignore */
    }
  }
}

function decodeFrame(codec: string, key: boolean, display: number, data: Uint8Array): void {
  if (phase.value === 'error' || phase.value === 'ended') return
  lastDisplayIndex = display || 0
  if (!decoder || decoderCodec !== codec) {
    if (!setupDecoder(codec)) return
  }
  const current = decoder
  if (!current) return
  if (current.state === 'configured' && current.decodeQueueSize > 60) {
    if (!key) {
      requestKeyframe()
      return
    }
    // Queue is backed up: drop and wait for the next keyframe.
    closeDecoder()
    if (!setupDecoder(codec)) return
  }
  const active = decoder
  if (!active) return
  if (needKeyframe) {
    if (!key) {
      requestKeyframe()
      return
    }
    needKeyframe = false
  }
  timestampUs += 33333
  try {
    active.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: timestampUs, data }))
  } catch {
    closeDecoder()
    requestKeyframe(true)
    return
  }
  byteWindow += data.byteLength
  frameWindow += 1
}

// ------------------------------------------------------------------ websocket
function closeSocketSilently(): void {
  if (ws) {
    intentionalClose = true
    try {
      ws.close(1000)
    } catch {
      /* ignore */
    }
    ws = null
  }
}

const audioOn = ref(false)
let audioContext: AudioContext | undefined
let audioDecoder: AudioDecoder | undefined

function stopAudio() {
  if (audioOn.value && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'audio', enabled: false }))
  audioOn.value = false
  if (audioDecoder && audioDecoder.state !== 'closed') audioDecoder.close()
  audioDecoder = undefined
  void audioContext?.close()
  audioContext = undefined
}

async function toggleAudio() {
  if (audioContext) return stopAudio()
  if (!window.AudioDecoder || !window.AudioContext) return showNotice('浏览器不支持远程音频')
  const failed = () => {
    stopAudio()
    showNotice('音频不可用')
  }
  try {
    const ctx = new AudioContext({ latencyHint: 'interactive' })
    audioContext = ctx
    await ctx.resume()
    if (audioContext !== ctx) return
    let next = 0
    audioDecoder = new AudioDecoder({
      error: () => { if (audioContext === ctx) failed() },
      output(frame) {
        try {
          if (audioContext !== ctx || next > ctx.currentTime + 0.2) return
          const buffer = ctx.createBuffer(frame.numberOfChannels, frame.numberOfFrames, frame.sampleRate)
          for (let i = 0; i < frame.numberOfChannels; i++) {
            frame.copyTo(buffer.getChannelData(i), { planeIndex: i, format: 'f32-planar' })
          }
          const source = ctx.createBufferSource()
          source.buffer = buffer
          source.connect(ctx.destination)
          if (next < ctx.currentTime) next = ctx.currentTime + 0.04
          source.start(next)
          next += buffer.duration
        } finally {
          frame.close()
        }
      },
    })
    audioDecoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 })
    if (ws?.readyState !== WebSocket.OPEN) return stopAudio()
    ws.send(JSON.stringify({ type: 'audio', enabled: true }))
    audioOn.value = true
  } catch {
    failed()
  }
}

watch(phase, value => {
  if (value !== 'streaming') stopAudio()
})

async function handleBinary(buf: ArrayBuffer): Promise<void> {
  if (buf.byteLength < 4) return
  const view = new DataView(buf)
  const headerLen = view.getUint32(0, true)
  if (headerLen <= 0 || 4 + headerLen > buf.byteLength) return
  let header: any
  try {
    header = JSON.parse(textDecoder.decode(new Uint8Array(buf, 4, headerLen)))
  } catch {
    return
  }
  const data = new Uint8Array(buf, 4 + headerLen)
  if (header.c === 'opus') {
    if (audioOn.value && audioDecoder?.state === 'configured' && audioDecoder.decodeQueueSize < 10) {
      audioDecoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(performance.now() * 1000), data }))
    }
    return
  }
  decodeFrame(String(header.c || ''), !!header.k, Number(header.d || 0), data)
}

async function onWsMessage(ev: MessageEvent): Promise<void> {
  if (typeof ev.data !== 'string') {
    try {
      const buf: ArrayBuffer = ev.data instanceof ArrayBuffer ? ev.data : await (ev.data as Blob).arrayBuffer()
      await handleBinary(buf)
    } catch {
      /* ignore malformed binary frame */
    }
    return
  }
  let msg: any
  try {
    msg = JSON.parse(ev.data)
  } catch {
    return
  }
  if (!msg || typeof msg !== 'object') return
  switch (msg.type) {
    case 'status':
      if (phase.value === 'connecting' && typeof msg.message === 'string') statusMsg.value = msg.message
      break
    case 'ready':
      if (typeof msg.sessionId === 'string') sessionId.value = msg.sessionId
      if (!startedAt.value) startedAt.value = Date.now()
      statusMsg.value = 'RustDesk 认证成功，等待视频流…'
      break
    case 'streaming':
      statusMsg.value = '已建立视频通道，等待首帧画面…'
      break
    case 'peer':
      if (msg.peer) peer.value = msg.peer as RustDeskPeerInfo
      break
    case 'messagebox':
      showNotice([msg.title, msg.text].filter(Boolean).join('：') || '远端主机发来一条提示')
      break
    case 'error':
      failSession(String(msg.code || 'bridge_error'), String(msg.message || 'RustDesk 会话建立失败'))
      break
    case 'closed':
      if (phase.value !== 'error') {
        phase.value = 'ended'
        errorMsg.value = String(msg.message || 'RustDesk 会话已结束')
        terminalFrame = true
        closeSocketSilently()
      }
      break
    case 'pong':
      break
  }
}

function connect(): void {
  teardownStream()
  phase.value = 'connecting'
  statusMsg.value = '正在连接跳板服务器…'
  errorMsg.value = ''
  errorCode.value = ''
  sessionId.value = ''
  startedAt.value = 0
  elapsed.value = 0
  firstFrame.value = false
  statsText.value = ''
  codecLabel.value = ''
  notice.value = ''
  peer.value = null
  videoW = 0
  videoH = 0
  byteWindow = 0
  frameWindow = 0
  decodeErrors = 0
  needKeyframe = true
  timestampUs = 0
  lastDisplayIndex = 0
  decoderCodec = ''
  terminalFrame = false
  intentionalClose = false
  demoEnded = false
  focused.value = false

  if (demoMode.value) {
    demoProfile.value = (props.demoLaunch?.demoProfile as any) || 'ubuntu'
    phase.value = 'streaming'
    startedAt.value = Date.now()
    return
  }

  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  const url = `${proto}://${location.host}/ws/desktop/${encodeURIComponent(props.resourceId)}`
  let socket: WebSocket
  try {
    socket = new WebSocket(url)
  } catch (err: any) {
    failSession('ws_error', '无法连接跳板服务器')
    return
  }
  ws = socket
  socket.binaryType = 'arraybuffer'
  socket.onmessage = onWsMessage
  socket.onerror = () => {
    if (ws === socket && !terminalFrame && phase.value === 'connecting') statusMsg.value = '连接跳板服务器时出现网络错误…'
  }
  socket.onclose = () => {
    if (ws !== socket) return // closed or replaced by us
    ws = null
    if (terminalFrame || phase.value === 'error' || phase.value === 'ended') return
    phase.value = 'ended'
    errorMsg.value = '与跳板服务器的连接已断开'
    closeDecoder()
  }
}

function teardownStream(): void {
  stopAudio()
  if (moveRaf) cancelAnimationFrame(moveRaf)
  moveRaf = 0
  pendingMove = null
  closeDecoder()
  closeSocketSilently()
  intentionalClose = false
}

function teardownDemoSession(): void {
  if (!demoMode.value || demoEnded) return
  demoEnded = true
  const sid = props.demoLaunch?.sessionId
  if (!sid) return
  api.post(`/api/sessions/${encodeURIComponent(sid)}/end`).catch(() => {})
}

function closeModal(): void {
  if (demoMode.value) {
    teardownDemoSession()
  } else {
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify({ type: 'close' }))
      } catch {
        /* ignore */
      }
    }
    teardownStream()
  }
  emit('close')
}

function retry(): void {
  connect()
}

// ------------------------------------------------------------------ timers & display
function showNotice(text: string): void {
  notice.value = text
  if (noticeTimer) window.clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => {
    notice.value = ''
  }, 7000)
}

function tick(): void {
  if (props.open && startedAt.value) elapsed.value = Math.floor((Date.now() - startedAt.value) / 1000)
  if (phase.value === 'streaming' && !demoMode.value) {
    const kbps = Math.round((byteWindow * 8) / 1000)
    const rate = kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${kbps} kbps`
    statsText.value = `${frameWindow} fps · ${rate}`
    byteWindow = 0
    frameWindow = 0
  }
  if (demoMode.value && phase.value === 'streaming' && startedAt.value) {
    statsText.value = '演示桌面 · 未连接真实主机'
  }
}

function fmtElapsed(sec: number): string {
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function displayRect(): { x: number; y: number; w: number; h: number } | null {
  const p = peer.value
  if (p && p.displays && p.displays.length) {
    const d = p.displays[lastDisplayIndex] || p.displays[p.currentDisplay || 0] || p.displays[0]
    if (d && d.width > 0 && d.height > 0) return { x: d.x || 0, y: d.y || 0, w: d.width, h: d.height }
  }
  if (videoW > 0 && videoH > 0) return { x: 0, y: 0, w: videoW, h: videoH }
  return null
}

// ------------------------------------------------------------------ input
function modsFromEvent(e: { altKey: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }): number[] {
  const out: number[] = []
  if (e.altKey) out.push(1) // Alt
  if (e.shiftKey) out.push(29) // Shift
  if (e.ctrlKey) out.push(4) // Control
  if (e.metaKey) out.push(23) // Meta
  return out
}

function sendMouse(mask: number, x: number, y: number, mods: number[]): void {
  if (!ws || ws.readyState !== 1) return
  ws.send(JSON.stringify({ type: 'mouse', mask, x, y, modifiers: mods }))
}

function remotePoint(ev: { clientX: number; clientY: number }): { x: number; y: number } | null {
  const canvas = canvasRef.value
  if (!canvas) return null
  const rect = canvas.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  const d = displayRect()
  if (!d) return null
  const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height)
  const width = canvas.width * scale
  const height = canvas.height * scale
  const rx = Math.max(0, Math.min(1, (ev.clientX - rect.left - (rect.width - width) / 2) / width))
  const ry = Math.max(0, Math.min(1, (ev.clientY - rect.top - (rect.height - height) / 2) / height))
  return { x: Math.round(d.x + rx * d.w), y: Math.round(d.y + ry * d.h) }
}

function flushMove(): void {
  moveRaf = 0
  if (!pendingMove || !ws || ws.readyState !== 1) return
  sendMouse(0, pendingMove.x, pendingMove.y, pendingMove.mods)
}

function onPointerMove(e: PointerEvent): void {
  if (phase.value !== 'streaming') return
  const p = remotePoint(e)
  if (!p) return
  pendingMove = { x: p.x, y: p.y, mods: modsFromEvent(e) }
  if (!moveRaf) moveRaf = requestAnimationFrame(flushMove)
}

function pointerButtonBit(button: number): number {
  // PointerEvent.button: 0 left, 1 middle, 2 right, 3 back, 4 forward
  if (button === 0) return 1
  if (button === 1) return 4 // RustDesk MOUSE_BUTTON_WHEEL is the middle button bit
  if (button === 2) return 2
  if (button === 3) return 8
  if (button === 4) return 16
  return 0
}

function onPointerDown(e: PointerEvent): void {
  if (phase.value !== 'streaming') return
  e.preventDefault()
  stageRef.value?.focus()
  const bit = pointerButtonBit(e.button)
  if (!bit) return
  const p = remotePoint(e)
  if (!p) return
  sendMouse((bit << 3) | 1, p.x, p.y, modsFromEvent(e))
}

function onPointerUp(e: PointerEvent): void {
  if (phase.value !== 'streaming') return
  const bit = pointerButtonBit(e.button)
  if (!bit) return
  const p = remotePoint(e)
  if (!p) return
  sendMouse((bit << 3) | 2, p.x, p.y, modsFromEvent(e))
}

function onWheel(e: WheelEvent): void {
  if (phase.value !== 'streaming') return
  e.preventDefault()
  const unit = e.deltaMode === 1 ? 32 : 100
  const stepY = Math.sign(-e.deltaY) * Math.max(1, Math.min(10, Math.round(Math.abs(e.deltaY) / unit) || 1))
  const stepX = Math.sign(-e.deltaX) * Math.max(1, Math.min(10, Math.round(Math.abs(e.deltaX) / unit) || 1))
  const mods = modsFromEvent(e)
  if (e.deltaY) sendMouse(3, 0, stepY, mods)
  if (e.deltaX) sendMouse(3, stepX, 0, mods)
}

const MODIFIER_CODES: Record<string, number> = {
  ShiftLeft: 29,
  ShiftRight: 73,
  ControlLeft: 4,
  ControlRight: 74,
  AltLeft: 1,
  AltRight: 75,
  MetaLeft: 23,
  MetaRight: 64,
}

const SPECIAL_CODES: Record<string, number> = {
  Escape: 8,
  Tab: 31,
  CapsLock: 3,
  Backspace: 2,
  Enter: 27,
  NumpadEnter: 72,
  Space: 30,
  ArrowLeft: 22,
  ArrowUp: 32,
  ArrowRight: 28,
  ArrowDown: 6,
  Delete: 5,
  Insert: 58,
  Home: 21,
  End: 7,
  PageUp: 26,
  PageDown: 25,
  F1: 9,
  F2: 13,
  F3: 14,
  F4: 15,
  F5: 16,
  F6: 17,
  F7: 18,
  F8: 19,
  F9: 20,
  F10: 10,
  F11: 11,
  F12: 12,
  PrintScreen: 57,
  ScrollLock: 62,
  Pause: 46,
  ContextMenu: 45,
  Numpad0: 33,
  Numpad1: 34,
  Numpad2: 35,
  Numpad3: 36,
  Numpad4: 37,
  Numpad5: 38,
  Numpad6: 39,
  Numpad7: 40,
  Numpad8: 41,
  Numpad9: 42,
  NumpadAdd: 67,
  NumpadSubtract: 68,
  NumpadMultiply: 66,
  NumpadDivide: 70,
  NumpadDecimal: 69,
}

const PRINTABLE_CODES: Record<string, string> = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Comma: ',',
  Period: '.',
  Slash: '/',
}

/** Legacy 键盘模式的基础字符。 */
function charFromKeyEvent(e: KeyboardEvent): string | null {
  const code = e.code || ''
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase()
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (code in PRINTABLE_CODES) return PRINTABLE_CODES[code]
  if (e.key && [...e.key].length === 1) {
    const cp = e.key.codePointAt(0) || 0
    if (cp >= 32) return e.key
  }
  return null
}

function keyPayload(e: KeyboardEvent): Record<string, number> | null {
  if (MODIFIER_CODES[e.code] !== undefined) return { controlKey: MODIFIER_CODES[e.code] }
  if (SPECIAL_CODES[e.code] !== undefined) return { controlKey: SPECIAL_CODES[e.code] }
  const ch = charFromKeyEvent(e)
  if (ch) return { chr: ch.codePointAt(0) || 0 }
  return null
}

function sendKey(down: boolean, e: KeyboardEvent): void {
  if (!ws || ws.readyState !== 1) return
  const payload = keyPayload(e)
  if (!payload) return
  const isModifier = MODIFIER_CODES[e.code] !== undefined
  ws.send(JSON.stringify({ type: 'key', down, key: payload, modifiers: isModifier ? [] : modsFromEvent(e) }))
}

function onKeyDown(e: KeyboardEvent): void {
  if (phase.value !== 'streaming' || e.isComposing || e.key === 'Process') return
  e.preventDefault()
  e.stopPropagation()
  sendKey(true, e)
}

function onKeyUp(e: KeyboardEvent): void {
  if (e.isComposing || e.key === 'Process') return
  if (phase.value !== 'streaming') return
  e.preventDefault()
  e.stopPropagation()
  sendKey(false, e)
}

function onStageFocus(): void {
  focused.value = true
}

function onStageBlur(): void {
  focused.value = false
}

const viewer = ref<HTMLElement | null>(null)
const keysOpen = ref(false)
const shortcuts: [string, ...string[]][] = [
  ['Esc', 'Escape'], ['Tab', 'Tab'], ['回车', 'Enter'], ['退格', 'Backspace'], ['Del', 'Delete'],
  ['←', 'ArrowLeft'], ['↑', 'ArrowUp'], ['↓', 'ArrowDown'], ['→', 'ArrowRight'],
  ['Ctrl+C', 'ControlLeft', 'KeyC'], ['Ctrl+V', 'ControlLeft', 'KeyV'],
  ['Alt+Tab', 'AltLeft', 'Tab'], ['Ctrl+Alt+Del', 'ControlLeft', 'AltLeft', 'Delete'],
]

function tapShortcut([, ...codes]: string[]) {
  if (phase.value !== 'streaming') return
  const events = codes.map(code => new KeyboardEvent('keydown', {
    code, ctrlKey: codes.includes('ControlLeft'), altKey: codes.includes('AltLeft'),
  }))
  for (const event of events) sendKey(true, event)
  for (const event of events.reverse()) sendKey(false, event)
  stageRef.value?.focus()
}

let locked = false
function leaveFullscreen() {
  keysOpen.value = false
  isFullscreen.value = false
  if (locked) screen.orientation.unlock()
  locked = false
  if (viewer.value && document.fullscreenElement === viewer.value) {
    void document.exitFullscreen().catch(() => {})
  }
}

async function toggleFullscreen() {
  if (isFullscreen.value) return leaveFullscreen()
  const el = viewer.value
  if (!el) return
  isFullscreen.value = true
  stageRef.value?.focus()
  try {
    await el.requestFullscreen({ navigationUI: 'hide' })
  } catch {
    // Keep a viewport-sized viewer where native fullscreen is unavailable.
    return
  }
  if (matchMedia('(pointer: coarse)').matches && isFullscreen.value) {
    const orientation = screen.orientation as ScreenOrientation & { lock(mode: 'landscape'): Promise<void> }
    try {
      await orientation.lock('landscape')
      if (isFullscreen.value) locked = true
      else orientation.unlock()
    } catch {
      // Portrait CSS prompts for manual rotation.
    }
  }
}

function onFullscreenChange(): void {
  if (!document.fullscreenElement) leaveFullscreen()
}

function onVisibilityKey(e: KeyboardEvent): void {
  // While the session is open and focus is inside the viewer (or nothing else is focused),
  // keep keyboard focus on the remote stage.
  if (!props.open) return
  if (e.key === 'Escape' && isFullscreen.value) {
    e.stopPropagation()
    leaveFullscreen()
  }
  if (e.key === 'F11') {
    e.preventDefault()
    e.stopPropagation()
    if (!e.repeat) void toggleFullscreen()
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) {
      connect()
    } else {
      leaveFullscreen()
      teardownStream()
    }
  },
  { immediate: true },
)

onMounted(() => {
  document.addEventListener('fullscreenchange', onFullscreenChange)
  window.addEventListener('keydown', onVisibilityKey, true)
  tickTimer = window.setInterval(tick, 1000)
})

onBeforeUnmount(() => {
  leaveFullscreen()
  if (tickTimer) window.clearInterval(tickTimer)
  if (noticeTimer) window.clearTimeout(noticeTimer)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  window.removeEventListener('keydown', onVisibilityKey, true)
  teardownStream()
  if (props.open && demoMode.value && !demoEnded) teardownDemoSession()
})

const errorHint = computed(() => {
  switch (errorCode.value) {
    case 'auth':
      return '请管理员核对 RustDesk 访问密码。'
    case 'peer_offline':
    case 'timeout':
      return '请确认目标主机 RustDesk 在线。'
    case 'peer_not_connect':
    case 'config':
      return '资源配置不完整，请联系管理员。'
    case 'handshake_failed':
      return '握手失败，请检查 Public Key。'
    case 'network':
      return '无法连通 RustDesk 服务器或中继。'
    case 'codec_unsupported':
    case 'decode_unsupported':
    case 'decode_failed':
      return '请使用新版 Chrome / Edge，或切换主机编码偏好。'
    case 'demo_resource':
      return ''
    default:
      return ''
  }
})
</script>

<template>
  <Teleport to="body">
    <Transition name="modal">
      <div
        v-if="open"
        class="fixed inset-0 z-[95] flex items-center justify-center p-2 sm:p-4"
        style="background: var(--overlay); backdrop-filter: blur(8px)"
        @mousedown.self="closeModal"
      >
        <div
          ref="viewer"
          :class="{ expanded: isFullscreen }"
          class="rd-card flex w-full flex-col overflow-hidden rounded-2xl border shadow-2xl"
          :style="{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-lg)' }"
          role="dialog"
          aria-modal="true"
          :aria-label="`${resourceName} RustDesk 会话`"
        >
          <!-- header -->
          <div class="rd-head flex shrink-0 items-center gap-3 border-b px-4 py-3 sm:px-5" style="border-color: var(--border)">
            <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl" style="background: var(--violet-soft); color: var(--violet)">
              <ShieldCheck :size="16" />
            </span>
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <h3 class="truncate text-[14px] font-bold tracking-[-0.01em]">{{ resourceName }}</h3>
                <span class="badge badge-violet"><Radio :size="10" /> RustDesk 桥接</span>
                <span v-if="demoMode" class="badge">演示桌面</span>
                <span v-else-if="phase === 'streaming'" class="badge badge-lime"><Lock :size="10" /> 端到端加密</span>
              </div>
              <div class="mt-0.5 flex items-center gap-2 text-[11.5px] text-3">
                <span class="mono">{{ fmtElapsed(elapsed) }}</span>
                <template v-if="statsText"><span>·</span><span class="mono">{{ statsText }}</span></template>
                <template v-if="codecLabel && !demoMode"><span>·</span><span class="mono">{{ codecLabel }}</span></template>
                <template v-if="!demoMode"><span>·</span><span class="truncate">{{ bridgeInfo }}</span></template>
              </div>
            </div>
            <button v-if="!demoMode" class="btn btn-ghost btn-icon" :disabled="phase !== 'streaming'"
              :aria-pressed="audioOn" :title="audioOn ? '关闭声音' : '开启声音'" @click="toggleAudio">
              <Volume2 v-if="audioOn" :size="18" /><VolumeX v-else :size="18" />
            </button>
            <button v-if="!demoMode" class="btn btn-ghost btn-icon" title="控制键" aria-label="控制键"
              :aria-expanded="keysOpen" @click="keysOpen = !keysOpen">
              <Keyboard :size="18" />
            </button>
            <button
              type="button"
              class="btn btn-ghost"
              :title="isFullscreen ? '退出全屏' : '全屏'"
              @click="toggleFullscreen"
            >
              <Minimize2 v-if="isFullscreen" :size="15" />
              <Maximize2 v-else :size="15" />
              {{ isFullscreen ? '退出全屏' : '全屏' }}
            </button>
            <button type="button" class="btn btn-ghost btn-icon btn-sm" title="结束会话并关闭" @click="closeModal">
              <X :size="16" />
            </button>
          </div>

          <!-- stage -->
          <div v-if="isFullscreen" class="rotate-hint">请将手机旋转至横屏</div>
          <div
            ref="stageRef"
            tabindex="0"
            class="rd-stage relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black outline-none"
            @keydown="onKeyDown"
            @keyup="onKeyUp"
            @focus="onStageFocus"
            @blur="onStageBlur"
          >
            <!-- demo desktop -->
            <template v-if="demoMode">
              <div class="w-full max-w-[1100px] p-3 sm:p-5">
                <DemoDesktop :profile="demoProfile" :resource-name="resourceName" protocol-label="RustDesk" />
              </div>
            </template>

            <!-- real canvas -->
            <template v-else>
              <canvas
                v-show="phase === 'streaming'"
                ref="canvasRef"
                class="rd-canvas block select-none outline-none"
                @pointermove="onPointerMove"
                @pointerdown="onPointerDown"
                @pointerup="onPointerUp"
                @pointercancel="onPointerUp"
                @contextmenu.prevent
                @wheel="onWheel"
              />

              <!-- connecting overlay -->
              <div v-if="phase === 'connecting'" class="absolute inset-0 flex flex-col items-center justify-center gap-4 px-6 text-center">
                <div class="relative flex h-16 w-16 items-center justify-center">
                  <span class="absolute inset-0 animate-ping rounded-full opacity-20" style="background: var(--violet)" />
                  <span class="relative flex h-12 w-12 items-center justify-center rounded-2xl" style="background: var(--violet-soft); color: var(--violet)">
                    <Loader2 :size="22" class="animate-spin" />
                  </span>
                </div>
                <div>
                  <div class="text-[14px] font-bold" style="color: #e8ecf4">正在建立 RustDesk 安全桥接</div>
                  <div class="mt-1.5 text-[12px] leading-relaxed" style="color: #98a2b8">{{ statusMsg }}</div>
                </div>
                <div class="mt-1 flex flex-wrap items-center justify-center gap-1.5 text-[11px]" style="color: #7d879b">
                  <span class="rounded-full border px-2.5 py-1" style="border-color: rgba(255, 255, 255, 0.12)">1 · 连接后端中继</span>
                  <span class="rounded-full border px-2.5 py-1" style="border-color: rgba(255, 255, 255, 0.12)">2 · 端到端握手</span>
                  <span class="rounded-full border px-2.5 py-1" style="border-color: rgba(255, 255, 255, 0.12)">3 · 登录目标主机</span>
                  <span class="rounded-full border px-2.5 py-1" style="border-color: rgba(255, 255, 255, 0.12)">4 · 转译视频流</span>
                </div>
              </div>

              <!-- waiting first frame -->
              <div v-else-if="phase === 'streaming' && !firstFrame" class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-center">
                <Loader2 :size="22" class="animate-spin" style="color: var(--violet)" />
                <div class="text-[13px] font-semibold" style="color: #e8ecf4">{{ statusMsg }}</div>
              </div>

              <!-- error / ended overlay -->
              <div v-if="phase === 'error' || phase === 'ended'" class="absolute inset-0 flex items-center justify-center p-4" style="background: rgba(8, 10, 16, 0.88)">
                <div class="w-full max-w-[460px] rounded-2xl border p-5 text-center" style="border-color: rgba(255, 255, 255, 0.12); background: rgba(24, 27, 38, 0.92)">
                  <span
                    class="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl"
                    :style="phase === 'error' ? 'background: rgba(248,113,113,0.16); color: #f87171' : 'background: rgba(250,204,21,0.14); color: #facc15'"
                  >
                    <AlertTriangle v-if="phase === 'error'" :size="20" />
                    <CircleAlert v-else :size="20" />
                  </span>
                  <div class="mt-3 text-[14px] font-bold" style="color: #f1f4fa">{{ phase === 'error' ? '无法建立 RustDesk 会话' : '会话已结束' }}</div>
                  <div class="mt-1.5 break-words text-[12.5px] leading-relaxed" style="color: #a8b1c4">{{ errorMsg }}</div>
                  <div v-if="errorHint" class="mt-2 rounded-xl px-3 py-2 text-left text-[11.5px] leading-relaxed" style="background: rgba(255, 255, 255, 0.05); color: #98a2b8">
                    {{ errorHint }}
                  </div>
                  <div class="mt-4 flex items-center justify-center gap-2">
                    <button type="button" class="btn btn-primary btn-sm" @click="retry">
                      <RotateCw :size="13" /> 重新连接
                    </button>
                    <button type="button" class="btn btn-sm" @click="closeModal">关闭</button>
                  </div>
                </div>
              </div>

              <!-- focus hint -->
              <div
                v-if="phase === 'streaming' && firstFrame && !focused && !demoMode"
                class="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border px-3 py-1.5 text-[11px] font-medium shadow-lg"
                style="border-color: rgba(255, 255, 255, 0.14); background: rgba(15, 18, 28, 0.85); color: #cdd5e3"
              >
                <span class="inline-flex items-center gap-1.5"><Keyboard :size="12" /> 点击画面后即可操作</span>
              </div>
            </template>

            <!-- notice banner -->
            <div
              v-if="notice"
              class="pointer-events-none absolute left-1/2 top-3 max-w-[90%] -translate-x-1/2 rounded-xl border px-3.5 py-2 text-[12px] font-medium shadow-lg"
              style="border-color: rgba(255, 255, 255, 0.14); background: rgba(15, 18, 28, 0.92); color: #f1f4fa"
            >
              {{ notice }}
            </div>
          </div>

          <div v-if="keysOpen && !demoMode" class="rd-keys" role="group" aria-label="远程控制键">
            <button v-for="key in shortcuts" :key="key[0]" class="btn btn-sm"
              :disabled="phase !== 'streaming'" @click="tapShortcut(key)">{{ key[0] }}</button>
          </div>
          <!-- footer -->
          <div class="rd-footer flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-4 py-3 text-[11.5px] sm:px-5" style="border-color: var(--border); background: var(--surface-2)">
            <div class="flex min-w-0 items-center gap-2 text-3">
              <ShieldCheck :size="13" class="shrink-0" style="color: var(--accent-text)" />
              <span>{{ demoMode ? '演示桌面' : '连接信息与凭据仅保存在后端' }}</span>
            </div>
            <button type="button" class="btn btn-sm" @click="closeModal">
              {{ demoMode ? '关闭演示' : '结束会话' }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.rd-card {
  max-width: min(1440px, 97vw);
  height: min(92vh, 960px);
}
.rd-stage:focus {
  box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--accent) 55%, transparent);
}
.rd-card.expanded {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100dvh;
  max-width: none;
  border: 0;
  border-radius: 0;
  padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
}
.expanded .rd-footer, .rotate-hint { display: none; }
.expanded .rd-canvas { width: 100%; height: 100%; object-fit: contain; }
.rd-keys {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: center;
  padding: 6px;
  max-height: 36dvh;
  overflow: auto;
}
.rd-keys .btn, .rd-head button { min-height: 40px; min-width: 40px; }
.rd-head [aria-pressed=true], .rd-head [aria-expanded=true] { background: var(--accent-soft); color: var(--accent-text); }
@media (max-width: 700px), (max-height: 500px) {
  .rd-card:not(.expanded) { height: 94dvh; }
  .rd-head { gap: 4px; padding: 4px 8px; }
  .rd-head > span, .rd-head .badge, .rd-head .mono ~ *, .rd-footer { display: none; }
  .rd-head button { padding: 0 8px; }
  .rd-keys .btn { padding: 0 9px; }
}
@media (orientation: portrait) and (pointer: coarse), (orientation: portrait) and (max-width: 600px) {
  .rotate-hint { display: grid; place-items: center; flex: 1; }
  .expanded .rd-stage, .expanded .rd-keys { display: none; }
}
.rd-canvas {
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  cursor: default;
  touch-action: none;
  image-rendering: auto;
}
</style>
