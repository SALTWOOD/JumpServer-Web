import { ref } from 'vue'

export type ThemeMode = 'dark' | 'light'

export const theme = ref<ThemeMode>('dark')

function apply(mode: ThemeMode) {
  theme.value = mode
  const root = document.documentElement
  root.classList.toggle('dark', mode === 'dark')
  root.classList.toggle('light', mode === 'light')
  root.style.colorScheme = mode
  try {
    localStorage.setItem('jump-theme', mode)
  } catch {
    /* ignore */
  }
}

export function initTheme(): void {
  let mode: ThemeMode = 'dark'
  try {
    const saved = localStorage.getItem('jump-theme')
    mode = saved === 'light' ? 'light' : 'dark'
  } catch {
    mode = 'dark'
  }
  apply(mode)
}

export function toggleTheme(): void {
  apply(theme.value === 'dark' ? 'light' : 'dark')
}
