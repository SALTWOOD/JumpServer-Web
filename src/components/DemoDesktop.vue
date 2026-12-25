<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  Folder, Globe2, Terminal, Settings, Trash2, Monitor, HardDrive, Server, ShieldCheck, Wifi,
  Volume2, BatteryMedium, Search, LayoutGrid, Layers, Type, Square, Circle, PenTool, Image as ImageIcon, Play, ChevronDown,
} from 'lucide-vue-next'

const props = defineProps<{ profile: 'ubuntu' | 'windows' | 'design'; resourceName: string; protocolLabel: string }>()

const now = ref(new Date())
let timer: number | undefined
onMounted(() => {
  timer = window.setInterval(() => (now.value = new Date()), 1000)
})
onBeforeUnmount(() => window.clearInterval(timer))

const clock = computed(() => `${String(now.value.getHours()).padStart(2, '0')}:${String(now.value.getMinutes()).padStart(2, '0')}`)
const dateShort = computed(() => now.value.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' }))
</script>

<template>
  <!-- ============================== UBUNTU ============================== -->
  <div v-if="profile === 'ubuntu'" class="relative aspect-video w-full select-none overflow-hidden rounded-xl border" style="border-color: var(--border); background: linear-gradient(135deg, #2a0f38 0%, #5b1a4a 38%, #b83a2c 72%, #f29b3a 100%)">
    <!-- subtle wallpaper shapes -->
    <div class="pointer-events-none absolute -left-24 top-10 h-[420px] w-[420px] rounded-full opacity-30 blur-3xl" style="background: #ff8a3c" />
    <div class="pointer-events-none absolute bottom-[-160px] right-[-80px] h-[460px] w-[460px] rounded-full opacity-25 blur-3xl" style="background: #7c2d8a" />

    <!-- top panel -->
    <div class="absolute inset-x-0 top-0 z-10 flex h-8 items-center justify-between bg-black/45 px-3 text-[11px] font-medium text-white/90 backdrop-blur-md">
      <div class="flex items-center gap-3">
        <span class="font-bold">Activities</span>
        <span class="inline-flex items-center gap-1.5 rounded-md bg-white/10 px-2 py-0.5"><Terminal :size="11" /> Terminal</span>
      </div>
      <span class="font-semibold">{{ dateShort }} {{ clock }}</span>
      <div class="flex items-center gap-2.5">
        <Wifi :size="12" /><Volume2 :size="12" /><BatteryMedium :size="13" /><span class="rounded px-1.5 py-0.5 text-[10px] font-bold">en</span>
      </div>
    </div>

    <!-- left dock -->
    <div class="absolute bottom-3 left-2 top-11 z-10 flex w-11 flex-col items-center gap-2 rounded-2xl bg-black/35 p-1.5 backdrop-blur-md">
      <span class="flex h-8 w-8 items-center justify-center rounded-xl text-[#f6a623]" style="background: rgba(255,255,255,.12)"><Folder :size="17" /></span>
      <span class="flex h-8 w-8 items-center justify-center rounded-xl text-[#6fd6e8]"><Globe2 :size="17" /></span>
      <span class="relative flex h-8 w-8 items-center justify-center rounded-xl text-white" style="background: rgba(255,255,255,.18)"><Terminal :size="17" /><span class="absolute -left-1.5 h-4 w-[3px] rounded-full bg-[#f6a623]" /></span>
      <span class="flex h-8 w-8 items-center justify-center rounded-xl text-white/80"><Settings :size="17" /></span>
      <div class="my-1 h-px w-6 bg-white/20" />
      <span class="flex h-8 w-8 items-center justify-center rounded-xl text-white/70"><Trash2 :size="16" /></span>
    </div>

    <!-- terminal window -->
    <div class="absolute bottom-[9%] left-[15%] right-[6%] top-[15%] overflow-hidden rounded-xl border border-white/15 shadow-2xl" style="background: #140e1c; box-shadow: 0 30px 80px rgba(0,0,0,.5)">
      <div class="flex h-9 items-center gap-2 border-b border-white/10 bg-white/[0.06] px-3">
        <span class="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" />
        <span class="h-2.5 w-2.5 rounded-full bg-[#febc2e]" />
        <span class="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
        <span class="flex-1 text-center text-[11px] font-medium text-white/70">ops@{{ resourceName }}: ~</span>
        <span class="text-[10px] text-white/40">{{ protocolLabel }} 隧道路由</span>
      </div>
      <div class="space-y-[5px] p-4 font-mono text-[11.5px] leading-[1.55] text-[#dbe6d6] sm:text-[12px]">
        <div>Welcome to <span class="text-[#b8f24a]">Ubuntu 22.04.4 LTS</span> (GNU/Linux 5.15.0-101-generic x86_64)</div>
        <div class="text-white/45"> * Documentation:  https://help.ubuntu.com</div>
        <div class="text-white/45"> * Management:     https://landscape.canonical.com</div>
        <div class="mt-1.5 text-white/55">Last login: from 10.20.0.5 (jump gateway) · 凭据由跳板机注入</div>
        <div class="mt-2"><span class="text-[#b8f24a]">ops@{{ resourceName }}</span><span class="text-white/50">:</span><span class="text-[#6fd6e8]">~</span>$ systemctl status nginx --no-pager</div>
        <div><span class="text-[#5fe0a0]">●</span> nginx.service - A high performance web server and a reverse proxy server</div>
        <div class="text-white/60">     Loaded: loaded (/lib/systemd/system/nginx.service; enabled; preset: enabled)</div>
        <div class="text-white/60">     Active: <span class="text-[#5fe0a0]">active (running)</span> since Thu 2026-12-24 08:12:44 CST; 1 day 6h ago</div>
        <div class="text-white/60">       Docs: man:nginx(8)</div>
        <div class="text-white/60">   Main PID: 1842 (nginx)</div>
        <div class="mt-1.5 text-white/60">      Tasks: 9 (limit: 38350)</div>
        <div class="mt-2"><span class="text-[#b8f24a]">ops@{{ resourceName }}</span><span class="text-white/50">:</span><span class="text-[#6fd6e8]">~</span>$ docker ps</div>
        <div class="text-white/50">NAMES                STATUS          PORTS</div>
        <div>orders-api           <span class="text-[#5fe0a0]">Up 12 days</span>      0.0.0.0:8080-&gt;8080/tcp</div>
        <div>orders-worker        <span class="text-[#5fe0a0]">Up 12 days</span></div>
        <div>redis-cache          <span class="text-[#5fe0a0]">Up 12 days</span>      6379/tcp</div>
        <div class="mt-2"><span class="text-[#b8f24a]">ops@{{ resourceName }}</span><span class="text-white/50">:</span><span class="text-[#6fd6e8]">~</span>$ <span class="ml-0.5 inline-block h-[14px] w-[7px] translate-y-[2px] bg-[#b8f24a]" /></div>
      </div>
    </div>

    <!-- bottom-left hint -->
    <div class="absolute bottom-3 left-16 z-10 rounded-lg bg-black/40 px-2.5 py-1 text-[10px] font-medium text-white/75 backdrop-blur">
      演示桌面 · Ubuntu 22.04 · 未连接真实主机
    </div>
  </div>

  <!-- ============================== WINDOWS ============================== -->
  <div v-else-if="profile === 'windows'" class="relative aspect-video w-full select-none overflow-hidden rounded-xl border" style="border-color: var(--border); background: linear-gradient(140deg, #071d3d 0%, #0b3b7a 42%, #1668c9 78%, #3e9dea 100%)">
    <div class="pointer-events-none absolute inset-0 opacity-[0.16]" style="background-image: radial-gradient(circle at 1px 1px, #fff 1px, transparent 0); background-size: 26px 26px" />
    <div class="pointer-events-none absolute right-[-60px] top-[-80px] h-[340px] w-[340px] rotate-45 rounded-[60px] opacity-20" style="background: linear-gradient(135deg, #7fd0ff, transparent)" />

    <!-- desktop icons -->
    <div class="absolute left-3 top-4 z-10 grid gap-4 text-center text-[10px] font-medium text-white/90">
      <div class="flex flex-col items-center gap-1"><span class="flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 backdrop-blur"><Trash2 :size="18" /></span>回收站</div>
      <div class="flex flex-col items-center gap-1"><span class="flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 backdrop-blur"><Monitor :size="18" /></span>此电脑</div>
      <div class="flex flex-col items-center gap-1"><span class="flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 backdrop-blur"><Server :size="18" /></span>服务器管理器</div>
    </div>

    <!-- Server Manager window -->
    <div class="absolute bottom-[11%] left-[14%] right-[5%] top-[9%] overflow-hidden rounded-lg border border-white/20 shadow-2xl" style="background: #f4f6fa; box-shadow: 0 30px 80px rgba(0,0,0,.5)">
      <div class="flex h-8 items-center gap-2 bg-[#0a2a52] px-3 text-[11px] font-semibold text-white">
        <Server :size="13" class="text-[#7fd0ff]" />
        <span>Server Manager — {{ resourceName }}</span>
        <div class="ml-auto flex items-center gap-4 text-white/70">
          <span class="text-[15px] leading-none">—</span><span class="text-[13px] leading-none">□</span><span class="text-[13px] leading-none">×</span>
        </div>
      </div>
      <div class="flex h-[28px] items-center gap-4 border-b border-[#dbe2ec] bg-[#eef2f8] px-3 text-[10.5px] font-medium text-[#40506a]">
        <span class="border-b-2 border-[#1668c9] pb-[5px] font-bold text-[#0a2a52]">仪表板</span>
        <span>本地服务器</span><span>所有服务器</span><span>文件服务器</span>
      </div>
      <div class="flex h-[calc(100%-64px)] gap-3 p-3">
        <!-- left nav -->
        <div class="hidden w-[128px] shrink-0 flex-col gap-1 rounded-md border border-[#dbe2ec] bg-white p-2 text-[10.5px] font-medium text-[#40506a] sm:flex">
          <span class="flex items-center gap-1.5 rounded bg-[#e8f1fc] px-1.5 py-1 font-bold text-[#1668c9]"><LayoutGrid :size="12" /> 仪表板</span>
          <span class="flex items-center gap-1.5 px-1.5 py-1"><Server :size="12" /> 本地服务器</span>
          <span class="flex items-center gap-1.5 px-1.5 py-1"><Globe2 :size="12" /> IIS</span>
          <span class="flex items-center gap-1.5 px-1.5 py-1"><ShieldCheck :size="12" /> 组策略</span>
          <div class="my-1 h-px bg-[#e6ebf2]" />
          <span class="px-1.5 text-[9.5px] font-bold uppercase tracking-wide text-[#8a97aa]">角色和组</span>
          <span class="flex items-center gap-1.5 px-1.5 py-1"><HardDrive :size="12" /> 文件服务</span>
          <span class="flex items-center gap-1.5 px-1.5 py-1"><ShieldCheck :size="12" /> AD DS</span>
        </div>
        <!-- main -->
        <div class="min-w-0 flex-1 overflow-hidden">
          <div class="mb-2 flex items-center gap-2">
            <div>
              <div class="text-[13px] font-bold text-[#0a2a52]">仪表板</div>
              <div class="text-[10px] text-[#7b889c]">快速查看服务器状态与事件</div>
            </div>
            <span class="ml-auto inline-flex items-center gap-1 rounded-full bg-[#e3f5ea] px-2 py-0.5 text-[10px] font-bold text-[#1d7a4a]"><span class="h-1.5 w-1.5 rounded-full bg-[#1d9a58]" /> 所有服务器正常</span>
          </div>
          <div class="grid grid-cols-3 gap-2">
            <div v-for="c in [{ label: '事件', value: '2,814', sub: '过去 24 小时', color: '#1668c9' }, { label: '服务', value: '148 / 150', sub: '运行中', color: '#1d9a58' }, { label: '性能', value: '23%', sub: 'CPU 平均使用率', color: '#c47a12' }]" :key="c.label" class="rounded-md border border-[#dbe2ec] bg-white p-2.5">
              <div class="text-[10px] font-semibold text-[#7b889c]">{{ c.label }}</div>
              <div class="mt-0.5 text-[16px] font-extrabold tracking-tight" :style="{ color: c.color }">{{ c.value }}</div>
              <div class="text-[9.5px] text-[#8a97aa]">{{ c.sub }}</div>
            </div>
          </div>
          <div class="mt-2.5 grid grid-cols-2 gap-2">
            <div class="rounded-md border border-[#dbe2ec] bg-white p-2.5">
              <div class="mb-1.5 text-[10.5px] font-bold text-[#0a2a52]">角色和服务器组</div>
              <div v-for="row in [{ n: 'AD DS', s: '正常', c: '#1d9a58' }, { n: 'DNS 服务器', s: '正常', c: '#1d9a58' }, { n: 'Web 服务器 (IIS)', s: '正常', c: '#1d9a58' }, { n: '文件和存储服务', s: '警告', c: '#c47a12' }]" :key="row.n" class="flex items-center justify-between border-b border-[#eef2f7] py-1 text-[10px] last:border-0">
                <span class="text-[#334155]">{{ row.n }}</span>
                <span class="font-bold" :style="{ color: row.c }">{{ row.s }}</span>
              </div>
            </div>
            <div class="rounded-md border border-[#dbe2ec] bg-white p-2.5">
              <div class="mb-1.5 text-[10.5px] font-bold text-[#0a2a52]">CPU / 内存 · 最近 60 秒</div>
              <div class="flex h-[56px] items-end gap-[3px]">
                <span v-for="(h, i) in [28, 34, 30, 42, 38, 52, 46, 60, 44, 40, 36, 48, 55, 62, 50, 42, 38, 45, 58, 49, 40, 34, 30, 42]" :key="i" class="flex-1 rounded-t-[2px]" :style="{ height: `${h}%`, background: i > 17 ? '#1668c9' : '#9cc4ee' }" />
              </div>
              <div class="mt-1.5 flex justify-between text-[9.5px] text-[#8a97aa]"><span>CPU 23%</span><span>内存 8.4 / 16 GB</span></div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- taskbar -->
    <div class="absolute inset-x-0 bottom-0 z-10 flex h-10 items-center justify-center bg-[#061a36]/85 backdrop-blur-md">
      <div class="mr-3 flex items-center gap-1">
        <span class="flex h-8 w-8 items-center justify-center rounded-md bg-white/10 text-[#7fd0ff]"><LayoutGrid :size="16" /></span>
        <span class="flex h-7 w-[150px] items-center gap-1.5 rounded-full bg-white/10 px-2.5 text-[10.5px] text-white/70"><Search :size="12" /> 搜索</span>
      </div>
      <div class="flex items-center gap-1.5">
        <span class="flex h-8 w-8 items-center justify-center rounded-md bg-white/10 text-white"><Folder :size="16" /></span>
        <span class="flex h-8 w-8 items-center justify-center rounded-md bg-white/10 text-[#7fd0ff]"><Globe2 :size="16" /></span>
        <span class="relative flex h-8 w-8 items-center justify-center rounded-md bg-white/10 text-[#8fd0ff]"><Server :size="16" /><span class="absolute bottom-0.5 h-[2px] w-3 rounded-full bg-[#8fd0ff]" /></span>
      </div>
      <div class="absolute right-3 flex items-center gap-2 text-[10px] font-medium text-white/85">
        <Wifi :size="12" /><Volume2 :size="12" />
        <div class="text-right leading-tight"><div>{{ clock }}</div><div class="text-[9px] text-white/60">2026/12/25</div></div>
      </div>
    </div>

    <div class="absolute bottom-[52px] left-3 z-10 rounded-lg bg-black/40 px-2.5 py-1 text-[10px] font-medium text-white/75 backdrop-blur sm:left-16">
      演示桌面 · Windows Server 2022 · 未连接真实主机
    </div>
  </div>

  <!-- 设计工作站 -->
  <div v-else class="relative aspect-video w-full select-none overflow-hidden rounded-xl border" style="border-color: var(--border); background: #e9e4db">
    <!-- subtle grid canvas -->
    <div class="pointer-events-none absolute inset-0 opacity-60" style="background-image: radial-gradient(circle at 1px 1px, rgba(40,36,30,.18) 1px, transparent 0); background-size: 22px 22px" />

    <!-- top toolbar -->
    <div class="absolute left-1/2 top-3 z-10 flex -translate-x-1/2 items-center gap-1 rounded-xl border px-2 py-1.5 shadow-lg" style="background: #1b1b1f; border-color: rgba(255,255,255,.12)">
      <span class="flex h-7 w-7 items-center justify-center rounded-lg bg-[#b8f24a] text-[#101804]"><PenTool :size="14" /></span>
      <span class="flex h-7 w-7 items-center justify-center rounded-lg text-white/70"><Square :size="14" /></span>
      <span class="flex h-7 w-7 items-center justify-center rounded-lg text-white/70"><Circle :size="14" /></span>
      <span class="flex h-7 w-7 items-center justify-center rounded-lg text-white/70"><Type :size="14" /></span>
      <span class="flex h-7 w-7 items-center justify-center rounded-lg text-white/70"><ImageIcon :size="14" /></span>
      <div class="mx-1 h-5 w-px bg-white/15" />
      <span class="flex items-center gap-1 rounded-md px-2 text-[10.5px] font-semibold text-white/80">100% <ChevronDown :size="11" /></span>
      <span class="ml-1 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-bold" style="background: rgba(184,242,74,.15); color: #b8f24a"><Play :size="10" /> 演示</span>
    </div>

    <!-- left layers -->
    <div class="absolute bottom-3 left-3 top-16 z-10 hidden w-[140px] flex-col overflow-hidden rounded-xl border shadow-lg sm:flex" style="background: #1b1b1f; border-color: rgba(255,255,255,.1)">
      <div class="border-b border-white/10 px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-white/50">图层</div>
      <div class="grid gap-0.5 p-1.5 text-[10.5px] text-white/75">
        <span class="flex items-center gap-1.5 rounded-md bg-white/10 px-2 py-1.5 font-semibold text-white"><Layers :size="11" /> 封面 / Cover</span>
        <span class="flex items-center gap-1.5 px-2 py-1.5"><Square :size="11" /> 色板 / Palette</span>
        <span class="flex items-center gap-1.5 px-2 py-1.5"><Type :size="11" /> 字体 / Type</span>
        <span class="flex items-center gap-1.5 px-2 py-1.5"><Circle :size="11" /> 图标 / Icons</span>
        <span class="flex items-center gap-1.5 px-2 py-1.5"><ImageIcon :size="11" /> 插画 / Visual</span>
        <span class="flex items-center gap-1.5 px-2 py-1.5"><Layers :size="11" /> 组件 / Components</span>
      </div>
      <div class="mt-auto border-t border-white/10 px-3 py-2 text-[10px] text-white/40">5 个画板 · 本页</div>
    </div>

    <!-- canvas artboards -->
    <div class="absolute bottom-8 left-[170px] right-[150px] top-16 flex items-center justify-center gap-4 sm:left-[178px]">
      <!-- main artboard -->
      <div class="relative flex h-full max-h-[300px] w-full max-w-[430px] flex-col justify-between overflow-hidden rounded-lg bg-[#faf8f4] p-5 shadow-2xl ring-2" style="box-shadow: 0 24px 60px rgba(30,24,16,.22); --tw-ring-color: #6b5cff">
        <span class="absolute -top-5 left-0 text-[9.5px] font-bold" style="color: #6b5cff">封面 · Design System 2026</span>
        <div class="flex items-center justify-between">
          <span class="inline-flex items-center gap-1.5 rounded-full bg-[#151a12] px-2.5 py-1 text-[9.5px] font-bold text-[#b8f24a]">NEBULA · OPS DESIGN</span>
          <span class="text-[9.5px] font-semibold text-[#7b756b]">v2.4</span>
        </div>
        <div>
          <div class="text-[24px] font-extrabold leading-[1.1] tracking-[-0.04em] text-[#151a12] sm:text-[30px]">安静、精确，<br />为夜间值守而设计。</div>
          <p class="mt-2 max-w-[300px] text-[10.5px] leading-relaxed text-[#6b655c]">以荧光绿作为强调色，突出告警与主要操作。</p>
        </div>
        <div class="flex items-end justify-between">
          <div class="flex items-center gap-1.5">
            <span v-for="c in ['#080a0d', '#0f1319', '#b8f24a', '#6fd6e8', '#f3b562', '#e9e4db']" :key="c" class="h-6 w-6 rounded-md border border-black/10" :style="{ background: c }" />
          </div>
          <span class="rounded-lg bg-[#b8f24a] px-3 py-1.5 text-[10px] font-bold text-[#101804]">主操作按钮</span>
        </div>
      </div>
      <!-- swatch column (hidden on narrow) -->
      <div class="hidden h-full max-h-[300px] w-[120px] shrink-0 flex-col gap-2 md:flex">
        <div class="flex-1 rounded-lg bg-[#b8f24a] p-2.5 shadow-lg"><div class="text-[9px] font-extrabold text-[#101804]">Accent</div><div class="mt-0.5 text-[8.5px] font-semibold text-[#101804]/60">#B8F24A</div></div>
        <div class="flex-1 rounded-lg bg-[#151a12] p-2.5 shadow-lg"><div class="text-[9px] font-extrabold text-[#f0f3ea]">Ink</div><div class="mt-0.5 text-[8.5px] font-semibold text-white/40">#151A12</div></div>
        <div class="flex-1 rounded-lg bg-[#f3b562] p-2.5 shadow-lg"><div class="text-[9px] font-extrabold text-[#2a1b06]">Amber</div><div class="mt-0.5 text-[8.5px] font-semibold text-[#2a1b06]/60">#F3B562</div></div>
      </div>
    </div>

    <!-- right inspector -->
    <div class="absolute bottom-3 right-3 top-16 z-10 hidden w-[132px] flex-col overflow-hidden rounded-xl border shadow-lg md:flex" style="background: #1b1b1f; border-color: rgba(255,255,255,.1)">
      <div class="border-b border-white/10 px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-white/50">设计</div>
      <div class="grid gap-2 p-2.5 text-[10px] text-white/75">
        <div class="flex justify-between"><span class="text-white/45">画板</span><span class="font-semibold text-white">1440 × 900</span></div>
        <div class="flex justify-between"><span class="text-white/45">布局</span><span class="font-semibold text-white">12 栅格</span></div>
        <div class="h-px bg-white/10" />
        <div class="text-[9.5px] font-bold uppercase tracking-wide text-white/40">填充</div>
        <div class="flex items-center gap-2 rounded-md bg-white/5 px-2 py-1.5"><span class="h-3.5 w-3.5 rounded border border-white/20" style="background: #faf8f4" /><span class="font-mono text-[9.5px]">#FAF8F4</span></div>
        <div class="flex items-center gap-2 rounded-md bg-white/5 px-2 py-1.5"><span class="h-3.5 w-3.5 rounded border border-white/20" style="background: #151a12" /><span class="font-mono text-[9.5px]">#151A12</span></div>
        <div class="text-[9.5px] font-bold uppercase tracking-wide text-white/40">字体</div>
        <div class="rounded-md bg-white/5 px-2 py-1.5">Manrope<br /><span class="text-white/45">Display 30 / 780</span></div>
      </div>
    </div>

    <div class="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-lg px-2.5 py-1 text-[10px] font-medium shadow" style="background: rgba(18,18,22,.78); color: rgba(255,255,255,.8); backdrop-filter: blur(8px)">
      演示桌面 · 设计工作站 · 未连接真实主机
    </div>
  </div>
</template>
