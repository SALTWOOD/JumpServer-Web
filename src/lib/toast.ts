import { reactive } from 'vue'

export interface ToastItem {
  id: number
  title?: string
  message: string
  tone: 'success' | 'error' | 'info' | 'warning'
}

export const toasts = reactive<ToastItem[]>([])
let seq = 0

export function pushToast(message: string, tone: ToastItem['tone'] = 'success', title?: string, duration = 3600): void {
  const id = ++seq
  toasts.push({ id, message, tone, title })
  window.setTimeout(() => dismissToast(id), duration)
}

export function dismissToast(id: number): void {
  const i = toasts.findIndex((t) => t.id === id)
  if (i >= 0) toasts.splice(i, 1)
}

export function toastError(err: unknown, fallback = '操作失败'): void {
  const message = err instanceof Error && err.message ? err.message : fallback
  pushToast(message, 'error')
}

export function useToast() {
  return {
    success: (message: string, title?: string) => pushToast(message, 'success', title),
    error: (message: string, title?: string) => pushToast(message, 'error', title),
    info: (message: string, title?: string) => pushToast(message, 'info', title),
    warning: (message: string, title?: string) => pushToast(message, 'warning', title),
  }
}
