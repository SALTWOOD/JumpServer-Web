<script setup lang="ts">
import { Fingerprint, Monitor, Terminal, FolderOpen } from 'lucide-vue-next'
import BrandMark from './BrandMark.vue'
import { computed } from 'vue'
import { metaState } from '@/lib/meta'

const rpDisplay = computed(() => metaState.data?.rpID || (typeof window !== 'undefined' ? window.location.hostname : 'localhost'))

const channels = [
  { icon: Monitor, label: 'RustDesk 图形会话' },
  { icon: Terminal, label: 'SSH / RustDesk 终端' },
  { icon: FolderOpen, label: 'SFTP / RustDesk 文件' },
  { icon: Fingerprint, label: 'Passkey 无密码登录' },
]
</script>

<template>
  <div class="relative min-h-screen overflow-hidden" style="background: var(--bg)">
    <div class="auth-grid pointer-events-none absolute inset-0 opacity-80" />
    <div class="pointer-events-none absolute -left-40 top-[-10%] h-[520px] w-[520px] rounded-full auth-glow-a" />
    <div class="pointer-events-none absolute bottom-[-20%] right-[-8%] h-[560px] w-[560px] rounded-full auth-glow-b" />

    <div class="relative mx-auto grid min-h-screen w-full max-w-[1400px] lg:grid-cols-[1.06fr_0.94fr]">
      <aside class="relative hidden flex-col justify-between border-r p-12 lg:flex xl:p-16" style="border-color: var(--border)">
        <RouterLink to="/" class="inline-flex w-fit items-center gap-3">
          <BrandMark :size="38" glow />
          <span class="leading-tight">
            <span class="block text-[19px] font-extrabold tracking-[-0.03em]">Jump</span>
            <span class="block text-[11px] font-semibold tracking-[0.14em] text-3">SECURE ACCESS PLANE</span>
          </span>
        </RouterLink>

        <div class="max-w-[420px]">
          <h1 class="text-[36px] font-[780] leading-[1.2] tracking-[-0.035em] xl:text-[42px]">
            浏览器直达主机，<br /><span style="color: var(--accent-text)">凭据不出后端。</span>
          </h1>
          <p class="mt-4 text-[13.5px] leading-relaxed text-2">
            RustDesk、SSH、SFTP 会话由 Jump 桥接，成员无需安装客户端。
          </p>

          <div class="mt-8 grid gap-2">
            <div v-for="c in channels" :key="c.label" class="flex items-center gap-3 rounded-xl border px-3.5 py-2.5 text-[12.5px] font-semibold" style="background: color-mix(in srgb, var(--surface) 68%, transparent); border-color: var(--border)">
              <component :is="c.icon" :size="15" style="color: var(--accent-text)" />
              {{ c.label }}
            </div>
          </div>
        </div>

        <div class="text-[11.5px] font-semibold text-3">{{ metaState.data?.workspaceName || 'Jump' }}</div>
      </aside>

      <main class="flex flex-col px-5 pb-10 pt-8 sm:px-10 lg:justify-center lg:py-12">
        <div class="mb-10 flex items-center justify-between lg:hidden">
          <RouterLink to="/" class="inline-flex items-center gap-2.5">
            <BrandMark :size="34" />
            <span class="text-[17px] font-extrabold tracking-[-0.03em]">Jump</span>
          </RouterLink>
        </div>

        <div class="mx-auto w-full max-w-[420px]">
          <slot />
        </div>

        <div class="mx-auto mt-10 flex w-full max-w-[420px] flex-wrap items-center justify-between gap-2 text-[11px] text-3">
          <span>{{ metaState.data?.workspaceName || 'Jump' }} · v{{ metaState.data?.version || '1.0.0' }}</span>
          <span class="mono">RP ID · {{ rpDisplay }}</span>
        </div>
      </main>
    </div>
  </div>
</template>
