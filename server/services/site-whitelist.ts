const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/

function validHostname(host: string): boolean {
  if (!host || host.length > 253) return false
  if (IPV4.test(host)) {
    return host.split('.').every((p) => Number(p) >= 0 && Number(p) <= 255)
  }
  const labels = host.split('.')
  return labels.every((l) => LABEL.test(l))
}

/** 规范化为小写主机名或 `*.domain`；非法返回 null。仅匹配主机名，不含协议、端口与路径。 */
export function normalizeHostPattern(input: unknown): string | null {
  const raw = String(input ?? '').trim().toLowerCase().replace(/\.$/, '')
  if (!raw || raw.length > 253) return null
  if (raw.startsWith('*.')) {
    const base = raw.slice(2)
    if (!base.includes('.') || !validHostname(base)) return null
    return `*.${base}`
  }
  if (!validHostname(raw)) return null
  return raw
}

export function normalizeAllowedHosts(input: unknown): { hosts: string[]; invalid: string[] } {
  let items: unknown[]
  if (Array.isArray(input)) items = input
  else if (typeof input === 'string') items = input.split(/[\s,，;；]+/)
  else items = []
  const hosts: string[] = []
  const invalid: string[] = []
  for (const item of items) {
    const raw = String(item ?? '').trim()
    if (!raw) continue
    const normalized = normalizeHostPattern(raw)
    if (!normalized) {
      invalid.push(raw)
      continue
    }
    if (!hosts.includes(normalized)) hosts.push(normalized)
  }
  return { hosts: hosts.slice(0, 50), invalid }
}

/** 默认拒绝：只有精确匹配或通配符匹配的主机才被允许。 */
export function matchHost(host: string, patterns: string[]): boolean {
  const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!h) return false
  for (const p of patterns || []) {
    if (p === h) return true
    if (p.startsWith('*.') && h.length > p.length - 1 && h.endsWith(p.slice(1))) return true
  }
  return false
}

/** 从 URL 中安全取出主机名（不含端口）。 */
export function urlHost(input: string): string {
  try {
    return new URL(input).hostname.toLowerCase()
  } catch {
    return ''
  }
}
