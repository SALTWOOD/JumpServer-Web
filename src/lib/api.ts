export class ApiError extends Error {
  status: number
  code: string
  constructor(status: number, message: string, code = 'error') {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

async function parseResponse(res: Response): Promise<any> {
  const text = await res.text()
  let data: any = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }
  }
  if (!res.ok) {
    const message = (data && typeof data === 'object' && (data.error || data.message)) || `请求失败（HTTP ${res.status}）`
    throw new ApiError(res.status, message, (data && data.code) || 'error')
  }
  return data
}

async function request<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  let payload: BodyInit | undefined
  if (body instanceof FormData) {
    payload = body
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  let res: Response
  try {
    res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin' })
  } catch {
    throw new ApiError(0, '无法连接到跳板服务器，请检查网络或服务状态', 'network_error')
  }
  return parseResponse(res) as Promise<T>
}

export const api = {
  get: <T = any>(url: string) => request<T>('GET', url),
  post: <T = any>(url: string, body?: unknown) => request<T>('POST', url, body),
  put: <T = any>(url: string, body?: unknown) => request<T>('PUT', url, body),
  patch: <T = any>(url: string, body?: unknown) => request<T>('PATCH', url, body),
  del: <T = any>(url: string, body?: unknown) => request<T>('DELETE', url, body),
  upload: <T = any>(url: string, form: FormData) => request<T>('POST', url, form),
}

export async function fetchBlob(url: string): Promise<{ blob: Blob; filename?: string }> {
  let res: Response
  try {
    res = await fetch(url, { credentials: 'same-origin' })
  } catch {
    throw new ApiError(0, '下载失败：网络异常', 'network_error')
  }
  if (!res.ok) {
    let message = `下载失败（HTTP ${res.status}）`
    try {
      const data = await res.json()
      message = data.error || message
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, message)
  }
  const cd = res.headers.get('content-disposition') || ''
  let filename: string | undefined
  const m = cd.match(/filename\*=UTF-8''([^;]+)/i)
  if (m) {
    try {
      filename = decodeURIComponent(m[1])
    } catch {
      /* ignore */
    }
  }
  return { blob: await res.blob(), filename }
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
}
