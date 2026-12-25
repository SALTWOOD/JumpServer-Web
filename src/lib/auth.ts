import { reactive } from 'vue'
import { api } from './api'
import type { SessionUser } from '@shared/types'

interface AuthState {
  user: SessionUser | null
  loaded: boolean
  workspaceName: string
  demoMode: boolean
}

export const authState = reactive<AuthState>({
  user: null,
  loaded: false,
  workspaceName: '',
  demoMode: false,
})

export async function loadSession(force = false): Promise<SessionUser | null> {
  if (authState.loaded && !force) return authState.user
  try {
    const data = await api.get('/api/auth/session')
    authState.user = data.user
    authState.workspaceName = data.workspaceName || ''
    authState.demoMode = !!data.demoMode
  } catch {
    authState.user = null
  }
  authState.loaded = true
  return authState.user
}

export async function refreshSession(): Promise<void> {
  await loadSession(true)
}

export async function logout(): Promise<void> {
  try {
    await api.post('/api/auth/logout')
  } catch {
    /* ignore */
  }
  authState.user = null
}

export function setSessionUser(user: SessionUser | null): void {
  authState.user = user
}

export function isAdmin(): boolean {
  return authState.user?.role === 'admin'
}
