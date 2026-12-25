import { reactive } from 'vue'
import { api } from './api'

export interface MetaInfo {
  needsSetup: boolean
  demoMode?: boolean
  workspaceName?: string
  rpID: string
  secure: boolean
}

export const metaState = reactive<{ loaded: boolean; data: MetaInfo | null }>({
  loaded: false,
  data: null,
})

export async function loadMeta(force = false): Promise<MetaInfo | null> {
  if (metaState.loaded && !force) return metaState.data
  try {
    metaState.data = { ...(await api.get<MetaInfo>('/api/meta')), secure: window.isSecureContext, rpID: location.hostname }
  } catch {
    metaState.data = null
  }
  metaState.loaded = true
  return metaState.data
}
