import * as cheerio from 'cheerio'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { all, get, nowIso, run } from '../lib/db.js'
import { decryptSecret, encryptSecret } from '../lib/crypto.js'
import { audit, safeError } from '../lib/audit.js'
import { badRequest, forbidden } from '../lib/http.js'
import { getEffectiveAccess, getResourceRow, parseResourceConfig, userCanAccessChannel } from '../lib/resources.js'
import { requireUser } from '../lib/auth.js'
import { getVaultSecret } from './vault.js'
import { renderDemoSite } from '../demo-sites/portal.js'
import { matchHost, urlHost } from './site-whitelist.js'
import type { SiteCookieInfo, SiteSessionDTO, WebsiteConfig } from '../../shared/types.js'
import type { ResourceRow } from '../lib/resources.js'

const recentWebAudit = new Map<string, number>()
const MAX_BODY_BYTES = 25 * 1024 * 1024

function b64urlEncode(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function b64urlDecode(token: string): string | null {
  try {
    const padded = token.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (token.length % 4)) % 4)
    return Buffer.from(padded, 'base64').toString('utf8')
  } catch {
    return null
  }
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function websiteConfig(row: ResourceRow): WebsiteConfig {
  const cfg = parseResourceConfig(row) as WebsiteConfig
  const allowedHosts = Array.isArray(cfg.allowedHosts) ? cfg.allowedHosts.slice() : []
  return { ...cfg, allowedHosts }
}

function primaryOrigin(row: ResourceRow, cfg: WebsiteConfig): string {
  if (cfg.url.startsWith('demo://')) {
    const slug = cfg.demoSlug || cfg.url.replace('demo://', '').replace(/^\/+/, '')
    return `https://${slug}.demo.local`
  }
  try {
    return new URL(cfg.url).origin
  } catch {
    return ''
  }
}

// ---------------------------------------------------------------------------
// Server-side cookie jar (per user + resource, encrypted at rest)
// ---------------------------------------------------------------------------
interface CookieRow {
  name: string
  domain: string
  path: string
  value_cipher: string
  expires_at: string | null
  http_only: number
  secure: number
  updated_at: string
}

function cookieJarRows(resourceId: string, userId: string): CookieRow[] {
  return all<CookieRow>(
    'SELECT * FROM site_cookies WHERE resource_id = ? AND user_id = ? AND (expires_at IS NULL OR expires_at > ?)',
    resourceId,
    userId,
    nowIso(),
  )
}

function cookieMatchesHost(domain: string, host: string): boolean {
  const d = domain.toLowerCase()
  const h = host.toLowerCase()
  if (d.startsWith('.')) return h === d.slice(1) || h.endsWith(d)
  return h === d
}

function cookiePathMatches(cookiePath: string, requestPath: string): boolean {
  if (!cookiePath || cookiePath === '/') return true
  return requestPath === cookiePath || requestPath.startsWith(cookiePath.endsWith('/') ? cookiePath : cookiePath + '/')
}

function cookieHeader(resourceId: string, userId: string, host: string, requestPath: string): string {
  return cookieJarRows(resourceId, userId)
    .filter((c) => cookieMatchesHost(c.domain, host) && cookiePathMatches(c.path || '/', requestPath))
    .sort((a, b) => (b.path || '/').length - (a.path || '/').length)
    .map((c) => {
      try {
        return `${c.name}=${decryptSecret(c.value_cipher)}`
      } catch {
        return ''
      }
    })
    .filter(Boolean)
    .join('; ')
}

function visibleCookieHeader(resourceId: string, userId: string, host: string, requestPath: string): string {
  return cookieJarRows(resourceId, userId)
    .filter((c) => !c.http_only && cookieMatchesHost(c.domain, host) && cookiePathMatches(c.path || '/', requestPath))
    .map((c) => {
      try {
        return `${c.name}=${decryptSecret(c.value_cipher)}`
      } catch {
        return ''
      }
    })
    .filter(Boolean)
    .join('; ')
}

interface ParsedSetCookie {
  name: string
  value: string
  domain: string | null
  path: string
  expiresAt: string | null
  httpOnly: boolean
  secure: boolean
  maxAge: number | null
}

function parseSetCookie(line: string): ParsedSetCookie | null {
  const parts = line.split(';').map((p) => p.trim()).filter(Boolean)
  if (!parts.length) return null
  const eq = parts[0].indexOf('=')
  if (eq <= 0) return null
  const name = parts[0].slice(0, eq).trim().slice(0, 120)
  let value = parts[0].slice(eq + 1).trim()
  if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
  if (!name) return null
  let domain: string | null = null
  let cookiePath = '/'
  let expiresAt: string | null = null
  let httpOnly = false
  let secure = false
  let maxAge: number | null = null
  for (const attr of parts.slice(1)) {
    const i = attr.indexOf('=')
    const key = (i >= 0 ? attr.slice(0, i) : attr).trim().toLowerCase()
    const val = i >= 0 ? attr.slice(i + 1).trim() : ''
    if (key === 'domain') domain = '.' + val.replace(/^\.+/, '').toLowerCase()
    else if (key === 'path') cookiePath = val || '/'
    else if (key === 'expires') {
      const d = new Date(val)
      if (!Number.isNaN(d.getTime())) expiresAt = d.toISOString()
    } else if (key === 'max-age') {
      const n = Number(val)
      if (Number.isFinite(n)) {
        maxAge = n
        expiresAt = n <= 0 ? new Date(0).toISOString() : new Date(Date.now() + n * 1000).toISOString()
      }
    } else if (key === 'httponly') httpOnly = true
    else if (key === 'secure') secure = true
  }
  return { name, value, domain, path: cookiePath, expiresAt, httpOnly, secure, maxAge }
}

function storeSetCookies(resourceId: string, userId: string, lines: string[], upstreamHost: string): void {
  for (const line of lines) {
    const c = parseSetCookie(line)
    if (!c) continue
    if (Buffer.byteLength(c.value, 'utf8') > 3800) continue
    const now = nowIso()
    // 无 Domain 属性为 host-only：存储为不含前导点的主机名；带 Domain 属性存为 `.example.com`。
    const domain = c.domain || upstreamHost.toLowerCase()
    const expired = c.maxAge !== null ? c.maxAge <= 0 : !!c.expiresAt && new Date(c.expiresAt).getTime() <= Date.now()
    if (expired) {
      run('DELETE FROM site_cookies WHERE resource_id = ? AND user_id = ? AND name = ? AND domain = ? AND path = ?', resourceId, userId, c.name, domain, c.path)
      continue
    }
    run(
      `INSERT INTO site_cookies (resource_id, user_id, name, domain, path, value_cipher, expires_at, http_only, secure, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(resource_id, user_id, name, domain, path) DO UPDATE SET
         value_cipher = excluded.value_cipher, expires_at = excluded.expires_at, http_only = excluded.http_only, secure = excluded.secure, updated_at = excluded.updated_at`,
      resourceId,
      userId,
      c.name,
      domain,
      c.path,
      encryptSecret(c.value),
      c.expiresAt,
      c.httpOnly ? 1 : 0,
      c.secure ? 1 : 0,
      now,
    )
  }
}

// ---------------------------------------------------------------------------
// URL rewriting
// ---------------------------------------------------------------------------
interface RewriteCtx {
  resourceId: string
  prefix: string
  primaryOrigin: string
  primaryBasePath: string
  currentOrigin: string
  currentTargetBase: string
  currentProxyPrefix: string
  pageUrl: string
  currentHost: string
  allowedHosts: string[]
}

function isPrimaryOrigin(ctx: RewriteCtx, origin: string): boolean {
  return origin === ctx.primaryOrigin
}

function proxyPathForUrl(ctx: RewriteCtx, u: URL): string {
  if (!matchHost(u.hostname, ctx.allowedHosts)) return u.href
  if (isPrimaryOrigin(ctx, u.origin)) {
    let p = u.pathname || '/'
    if (ctx.primaryBasePath && ctx.primaryBasePath !== '/' && (p === ctx.primaryBasePath || p.startsWith(ctx.primaryBasePath + '/'))) {
      p = p.slice(ctx.primaryBasePath.length) || '/'
    }
    return `${ctx.prefix}${p === '/' ? '/' : p}${u.search}${u.hash}`
  }
  return `${ctx.prefix}/__xh/${b64urlEncode(u.origin)}${u.pathname || '/'}${u.search}${u.hash}`
}

function rewriteUrl(raw: string, ctx: RewriteCtx): string {
  const s = String(raw || '').trim()
  if (!s || /^(#|data:|javascript:|mailto:|tel:|blob:|about:)/i.test(s)) return raw
  if (s === ctx.prefix || s.startsWith(ctx.prefix + '/')) return raw
  let u: URL
  try {
    if (s.startsWith('//') || s.startsWith('/')) u = new URL(s, ctx.currentOrigin)
    else u = new URL(s, ctx.pageUrl)
  } catch {
    return raw
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return raw
  if (!matchHost(u.hostname, ctx.allowedHosts)) return raw
  return proxyPathForUrl(ctx, u)
}

function rewriteCss(css: string, ctx: RewriteCtx): string {
  return css.replace(/url\(\s*(['"]?)([^)'"\s][^)'"]*)\1\s*\)/g, (m, q, u) => {
    if (/^(data:|#|blob:|about:)/i.test(u)) return m
    const mapped = rewriteUrl(u, ctx)
    return mapped === u ? m : `url(${q}${mapped}${q})`
  })
}

function rewriteSrcset(value: string, ctx: RewriteCtx): string {
  return value
    .split(',')
    .map((candidate) => {
      const trimmed = candidate.trim()
      if (!trimmed) return candidate
      const parts = trimmed.split(/\s+/)
      parts[0] = rewriteUrl(parts[0], ctx)
      return parts.join(' ')
    })
    .join(', ')
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

const RUNTIME_SCRIPT = `(function(){
var D=window.__JUMP_DATA__||{};
var prefix=D.prefix||'';
var mem=Object.create(null);
var initial=D.storage||{};
Object.keys(initial).forEach(function(k){mem[k]=String(initial[k]);});
function post(path,method,body,keepalive){
  try{return fetch(prefix+path,{method:method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body),keepalive:!!keepalive}).catch(function(){});}catch(e){return null;}
}
var storeApi={
  getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(mem,k)?mem[k]:null;},
  setItem:function(k,v){k=String(k);mem[k]=String(v);post('/__jump/storage','PUT',{op:'set',key:k,value:String(v)},true);},
  removeItem:function(k){k=String(k);delete mem[k];post('/__jump/storage','PUT',{op:'remove',key:k},true);},
  clear:function(){Object.keys(mem).forEach(function(k){delete mem[k];});post('/__jump/storage','PUT',{op:'clear'},true);},
  key:function(i){var ks=Object.keys(mem);return i>=0&&i<ks.length?ks[i]:null;}
};
Object.defineProperty(storeApi,'length',{get:function(){return Object.keys(mem).length;}});
try{
  Object.defineProperty(window,'localStorage',{configurable:true,value:storeApi});
  Object.defineProperty(window,'sessionStorage',{configurable:true,value:storeApi});
}catch(e){}
var cookies=Object.create(null);
(D.cookies||'').split(';').forEach(function(p){var s=p.trim();if(!s)return;var i=s.indexOf('=');if(i>0)cookies[s.slice(0,i).trim()]=s.slice(i+1).trim();});
try{
  Object.defineProperty(document,'cookie',{
    configurable:true,
    get:function(){return Object.keys(cookies).map(function(k){return k+'='+cookies[k];}).join('; ');},
    set:function(val){
      var s=String(val);var first=s.split(';')[0];var i=first.indexOf('=');if(i<=0)return;
      var n=first.slice(0,i).trim(),v=first.slice(i+1).trim();
      var low=s.toLowerCase().replace(/\\s+/g,' ');
      var del=/max-age\\s*=\\s*(0|-\\d+)/.test(low)||/expires\\s*=\\s*thu, 01 jan 1970/.test(low);
      if(del){delete cookies[n];}else{cookies[n]=v;}
      post('/__jump/cookie','POST',{cookie:first,expired:del,host:D.currentHost||''},true);
    }
  });
}catch(e){}
function hostAllowed(host){
  host=String(host||'').toLowerCase();
  var list=D.allowedHosts||[];
  for(var i=0;i<list.length;i++){
    var p=String(list[i]||'').toLowerCase();
    if(p===host)return true;
    if(p.indexOf('*.')===0 && host.length>p.length-1 && host.slice(-p.length+1)===p.slice(1))return true;
  }
  return false;
}
function b64url(s){
  return btoa(unescape(encodeURIComponent(s))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');
}
function proxyFor(u){
  if(u.origin===D.targetOrigin){
    var p=u.pathname||'/';
    if(D.primaryBase && D.primaryBase!=='/' && (p===D.primaryBase || p.indexOf(D.primaryBase+'/')===0)){p=p.slice(D.primaryBase.length)||'/';}
    return D.prefix + p + (u.search||'') + (u.hash||'');
  }
  return D.prefix + '/__xh/' + b64url(u.origin) + (u.pathname||'/') + (u.search||'') + (u.hash||'');
}
function map(url, base){
  if(typeof url!=='string')return url;
  var s=url.trim();
  if(!s||/^(#|data:|javascript:|mailto:|tel:|blob:|about:)/i.test(s))return url;
  if(s===D.prefix || s.indexOf(D.prefix+'/')===0)return url;
  var u;
  try{
    if(s.charAt(0)==='/' && s.charAt(1)!=='/'){u=new URL(D.currentOrigin+s);}
    else{u=new URL(s, D.pageUrl || base || location.href);}
  }catch(e){return url;}
  if(u.protocol!=='http:' && u.protocol!=='https:')return url;
  if(!hostAllowed(u.hostname))return url;
  return proxyFor(u);
}
var nativeFetch=window.fetch;
if(nativeFetch){
  window.fetch=function(input,init){
    try{
      if(typeof input==='string'){input=map(input,D.pageUrl);}
      else if(input && input.url){
        var m=map(input.url,D.pageUrl);
        if(m!==input.url)input=new Request(m,input);
      }
    }catch(e){}
    return nativeFetch.call(this,input,init);
  };
}
var xo=XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open=function(method,url){
  try{arguments[1]=map(String(url),D.pageUrl);}catch(e){}
  return xo.apply(this,arguments);
};
['pushState','replaceState'].forEach(function(fn){
  var orig=history[fn];
  if(!orig)return;
  history[fn]=function(state,title,url){
    try{
      if(typeof url==='string' && url){
        var u=new URL(url,D.pageUrl||location.href);
        if(hostAllowed(u.hostname)){D.pageUrl=u.origin+u.pathname+u.search+u.hash;url=proxyFor(u);}
      }
    }catch(e){}
    return orig.call(history,state,title,url);
  };
});
document.addEventListener('click',function(e){
  var a=e.target && e.target.closest ? e.target.closest('a[href]') : null;
  if(!a)return;
  if(a.target && a.target!=='_self')return;
  var raw=a.getAttribute('href');
  if(!raw)return;
  var mapped=map(raw,D.pageUrl);
  if(mapped!==raw){e.preventDefault();location.href=mapped;}
},true);
window.addEventListener('pagehide',function(){
  try{
    if(navigator.sendBeacon){
      var body=JSON.stringify({op:'sync',entries:mem});
      navigator.sendBeacon(prefix+'/__jump/storage', new Blob([body],{type:'application/json'}));
    }
  }catch(e){}
});
window.__JUMP_PROXY__={prefix:prefix,storage:storeApi,map:map};
})();`

function rewriteHtml(html: string, ctx: RewriteCtx, data: Record<string, unknown>): string {
  const $ = cheerio.load(html)
  $('base').remove()
  $('meta[http-equiv]').each((_, el) => {
    const eq = ($(el).attr('http-equiv') || '').toLowerCase()
    if (eq === 'content-security-policy' || eq === 'x-frame-options') $(el).remove()
  })
  const attrMap: [string, string][] = [
    ['a[href]', 'href'],
    ['area[href]', 'href'],
    ['link[href]', 'href'],
    ['img[src]', 'src'],
    ['script[src]', 'src'],
    ['iframe[src]', 'src'],
    ['frame[src]', 'src'],
    ['source[src]', 'src'],
    ['video[src]', 'src'],
    ['video[poster]', 'poster'],
    ['audio[src]', 'src'],
    ['embed[src]', 'src'],
    ['object[data]', 'data'],
    ['form[action]', 'action'],
    ['input[formaction]', 'formaction'],
    ['button[formaction]', 'formaction'],
    ['track[src]', 'src'],
  ]
  for (const [selector, attr] of attrMap) {
    $(selector).each((_, el) => {
      const v = $(el).attr(attr)
      if (v) $(el).attr(attr, rewriteUrl(v, ctx))
    })
  }
  $('[srcset]').each((_, el) => {
    const v = $(el).attr('srcset')
    if (v) $(el).attr('srcset', rewriteSrcset(v, ctx))
  })
  $('[style]').each((_, el) => {
    const v = $(el).attr('style')
    if (v && v.includes('url(')) $(el).attr('style', rewriteCss(v, ctx))
  })
  $('style').each((_, el) => {
    const v = $(el).html()
    if (v) $(el).text(rewriteCss(v, ctx))
  })
  const script = `<script>window.__JUMP_DATA__=${safeJsonForScript(data)};</script><script data-jump-runtime>${RUNTIME_SCRIPT}</script>`
  if ($('head').length) $('head').prepend(script)
  else $('html').prepend(`<head>${script}</head>`)
  return $.html()
}

function errorPage(title: string, message: string, detail?: string): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${title}</title><style>body{margin:0;font-family:"Manrope","PingFang SC","Microsoft YaHei",system-ui,sans-serif;background:#f4f1ea;color:#141a0f;display:grid;place-items:center;min-height:100vh}.box{max-width:480px;padding:32px;border:1px solid #ded9cc;border-radius:18px;background:#fff}.tag{display:inline-block;font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#2b5e00;border:1px solid rgba(43,94,0,.25);background:#e8f6d2;border-radius:99px;padding:4px 10px;margin-bottom:14px}h1{font-size:20px;margin:0 0 8px;letter-spacing:-.02em}p{color:#4a5542;line-height:1.7;font-size:13.5px;margin:0}pre{margin:14px 0 0;white-space:pre-wrap;word-break:break-word;font:11.5px/1.6 "JetBrains Mono",Consolas,monospace;color:#4a5542;background:#f4f1ea;border-radius:9px;padding:10px 12px}</style></head><body><div class="box"><div class="tag">Jump · 网站代理</div><h1>${title}</h1><p>${message}</p>${detail ? `<pre>${detail.replace(/</g, '&lt;')}</pre>` : ''}</div></body></html>`
}

// ---------------------------------------------------------------------------
// Internal session-data endpoints invoked by the injected runtime
// ---------------------------------------------------------------------------
async function handleInternal(req: FastifyRequest, reply: FastifyReply, row: ResourceRow, config: WebsiteConfig, sub: string, userId: string, primaryHost: string): Promise<void> {
  const method = req.method.toUpperCase()
  const body = (req.body || {}) as any
  const now = nowIso()
  if (sub === '/__jump/storage' && (method === 'PUT' || method === 'POST')) {
    const op = body.op
    if (op === 'set' && typeof body.key === 'string') {
      const key = body.key.slice(0, 200)
      const value = String(body.value ?? '').slice(0, 256 * 1024)
      run(
        `INSERT INTO site_storage (resource_id, user_id, key, value, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(resource_id, user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        row.id,
        userId,
        key,
        value,
        now,
      )
    } else if (op === 'remove' && typeof body.key === 'string') {
      run('DELETE FROM site_storage WHERE resource_id = ? AND user_id = ? AND key = ?', row.id, userId, String(body.key).slice(0, 200))
    } else if (op === 'clear') {
      run('DELETE FROM site_storage WHERE resource_id = ? AND user_id = ?', row.id, userId)
    } else if (op === 'sync' && body.entries && typeof body.entries === 'object') {
      run('DELETE FROM site_storage WHERE resource_id = ? AND user_id = ?', row.id, userId)
      for (const [k, v] of Object.entries(body.entries).slice(0, 200)) {
        if (typeof v !== 'string') continue
        run('INSERT OR REPLACE INTO site_storage (resource_id, user_id, key, value, updated_at) VALUES (?, ?, ?, ?, ?)', row.id, userId, String(k).slice(0, 200), v.slice(0, 256 * 1024), now)
      }
    }
    reply.code(204).send()
    return
  }
  if (sub === '/__jump/cookie' && method === 'POST') {
    const first = String(body.cookie || '').split(';')[0]
    const eq = first.indexOf('=')
    if (eq > 0) {
      const name = first.slice(0, eq).trim().slice(0, 120)
      const value = first.slice(eq + 1).trim()
      const hostRaw = String(body.host || '').toLowerCase()
      const host = hostRaw && matchHost(hostRaw, config.allowedHosts) ? hostRaw : primaryHost
      if (body.expired) {
        run('DELETE FROM site_cookies WHERE resource_id = ? AND user_id = ? AND name = ? AND domain = ?', row.id, userId, name, host)
        run('DELETE FROM site_cookies WHERE resource_id = ? AND user_id = ? AND name = ? AND domain = ?', row.id, userId, name, 'local')
      } else if (name && Buffer.byteLength(value, 'utf8') <= 3800) {
        run(
          `INSERT INTO site_cookies (resource_id, user_id, name, domain, path, value_cipher, expires_at, http_only, secure, updated_at)
           VALUES (?, ?, ?, ?, '/', ?, NULL, 0, 0, ?)
           ON CONFLICT(resource_id, user_id, name, domain, path) DO UPDATE SET value_cipher = excluded.value_cipher, updated_at = excluded.updated_at`,
          row.id,
          userId,
          name,
          host,
          encryptSecret(value),
          now,
        )
      }
    }
    reply.code(204).send()
    return
  }
  reply.code(404).send({ error: 'unknown internal endpoint' })
}

// ---------------------------------------------------------------------------
// Main gateway handler: /gateway/site/:resourceId[/...]
// ---------------------------------------------------------------------------
export async function handleSiteRequest(req: FastifyRequest, reply: FastifyReply, resourceId: string): Promise<void> {
  const prefix = `/gateway/site/${resourceId}`
  const rawUrl = req.raw.url || '/'
  const qIdx = rawUrl.indexOf('?')
  const search = qIdx >= 0 ? rawUrl.slice(qIdx) : ''
  let rawPath = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl
  const marker = prefix
  const mIdx = rawPath.indexOf(marker)
  rawPath = mIdx >= 0 ? rawPath.slice(mIdx + marker.length) : '/'
  if (!rawPath) rawPath = '/'
  if (!rawPath.startsWith('/')) rawPath = '/' + rawPath

  const wantsJson =
    rawPath.startsWith('/__jump/') ||
    rawPath.startsWith('/__xh/') ||
    String(req.headers.accept || '').includes('application/json') ||
    !!req.headers['x-requested-with']

  const user = req.user || null
  if (!user) {
    if (wantsJson) return reply.code(401).send({ error: '登录状态已失效', code: 'unauthorized' })
    return reply.redirect(`/login?next=${encodeURIComponent(req.raw.url || '/app')}`)
  }

  let row: ResourceRow
  try {
    row = getResourceRow(resourceId)
  } catch {
    return reply.code(404).type('text/html; charset=utf-8').send(errorPage('资源不存在', '该网站资源可能已被删除，请返回工作台。'))
  }
  if (row.type !== 'website') {
    return reply.code(400).type('text/html; charset=utf-8').send(errorPage('资源类型不匹配', '该地址仅用于访问网站类型的资源。'))
  }
  if (!userCanAccessChannel(user, row, 'web')) {
    audit(req, { action: 'access.denied', category: 'access', targetType: 'resource', targetId: row.id, targetName: row.name, detail: '尝试访问未授权的网站会话，已拦截', status: 'denied' })
    if (wantsJson) return reply.code(403).send({ error: '未授权访问该网站会话', code: 'forbidden' })
    return reply.code(403).type('text/html; charset=utf-8').send(errorPage('没有访问权限', '你当前的角色或分组未被授权访问该内网站点。请联系管理员在「访问控制」中开放网站会话权限。'))
  }

  const cfg = websiteConfig(row)
  const isDemoSite = cfg.url.startsWith('demo://')
  const demoSlug = isDemoSite ? cfg.demoSlug || cfg.url.replace('demo://', '').replace(/^\/+/, '') : ''
  const primary = primaryOrigin(row, cfg)
  if (!primary) {
    return reply.code(502).type('text/html; charset=utf-8').send(errorPage('网站地址配置有误', '管理员为该资源填写的 URL 无法解析，请检查资源配置。'))
  }
  const primaryBasePath = isDemoSite ? '' : (() => { try { return new URL(cfg.url).pathname.replace(/\/+$/, '') || '' } catch { return '' } })()
  const primaryHost = urlHost(primary)
  const allowedHosts = cfg.allowedHosts.length ? cfg.allowedHosts : [primaryHost]

  // Internal session-data endpoints (always served under the primary prefix)
  const decodedRawPath = safeDecode(rawPath)
  if (decodedRawPath.startsWith('/__jump/')) {
    await handleInternal(req, reply, row, { ...cfg, allowedHosts }, decodedRawPath, user.id, primaryHost)
    return
  }

  // Optional alternate allowed-origin prefix: /__xh/<base64url(origin)>/...
  let targetOrigin = primary
  let targetBasePath = primaryBasePath
  let restRawPath = rawPath
  let currentIsPrimary = true
  if (rawPath.startsWith('/__xh/')) {
    const m = rawPath.match(/^\/__xh\/([A-Za-z0-9_-]+)(\/.*)?$/)
    const decodedOrigin = m ? b64urlDecode(m[1]) : null
    let alt: URL | null = null
    try {
      alt = decodedOrigin ? new URL(decodedOrigin) : null
    } catch {
      alt = null
    }
    if (!m || !alt || (alt.protocol !== 'http:' && alt.protocol !== 'https:') || alt.username || alt.password) {
      if (wantsJson) return reply.code(400).send({ error: '无效的目标站点标识', code: 'bad_target' })
      return reply.code(400).type('text/html; charset=utf-8').send(errorPage('无效的目标站点', '无法解析该请求对应的目标站点。'))
    }
    if (!matchHost(alt.hostname, allowedHosts)) {
      audit(req, { action: 'access.denied', category: 'access', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `请求目标 ${alt.hostname} 不在可用域白名单内，已拦截`, status: 'denied' })
      if (wantsJson) return reply.code(403).send({ error: `目标域名 ${alt.hostname} 不在可用域白名单内`, code: 'host_not_allowed' })
      return reply.code(403).type('text/html; charset=utf-8').send(errorPage('目标域名不在白名单', `请求的目标域名 ${alt.hostname} 未在资源的「可用域白名单」中，已被跳板服务器拦截。`))
    }
    targetOrigin = alt.origin
    targetBasePath = ''
    restRawPath = m[2] || '/'
    currentIsPrimary = false
  }

  // Build normalized upstream URL (prevents ../ escape above configured base path)
  const restDecoded = safeDecode(restRawPath)
  const relSegs: string[] = []
  for (const seg of restDecoded.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      relSegs.pop()
      continue
    }
    relSegs.push(seg)
  }
  const baseSegs = targetBasePath.split('/').filter(Boolean)
  const pathname = '/' + [...baseSegs, ...relSegs].map((s) => encodeURIComponent(s)).join('/')
  const upstreamUrlObj = new URL(targetOrigin)
  upstreamUrlObj.pathname = pathname
  upstreamUrlObj.search = search
  const upstreamUrl = upstreamUrlObj.toString()
  const targetHost = upstreamUrlObj.hostname.toLowerCase()
  const currentProxyPrefix = currentIsPrimary ? prefix : `${prefix}/__xh/${b64urlEncode(targetOrigin)}`
  const requestPathForCookies = upstreamUrlObj.pathname

  const ctx: RewriteCtx = {
    resourceId,
    prefix,
    primaryOrigin: primary,
    primaryBasePath,
    currentOrigin: targetOrigin,
    currentTargetBase: `${targetOrigin}${targetBasePath}`,
    currentProxyPrefix,
    pageUrl: upstreamUrl,
    currentHost: targetHost,
    allowedHosts,
  }

  // Audit website open (throttled 30 min per user/resource)
  const auditKey = `${user.id}:${resourceId}`
  const last = recentWebAudit.get(auditKey) || 0
  if (Date.now() - last > 30 * 60 * 1000) {
    recentWebAudit.set(auditKey, Date.now())
    audit(req, { action: 'session.web.open', category: 'session', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `打开网站会话${isDemoSite ? '（演示内网站点）' : ''}` })
  }

  const method = req.method.toUpperCase()
  let upstream: Response | null = null
  let demoPayload: { status: number; contentType: string; body: string | Buffer; setCookies: string[] } | null = null

  if (isDemoSite) {
    const demoSub = restDecoded || '/'
    const demo = renderDemoSite(demoSlug, demoSub)
    if (!demo) {
      if (wantsJson) return reply.code(404).send({ error: '演示站点不存在', code: 'demo_site_missing' })
      return reply.code(404).type('text/html; charset=utf-8').send(errorPage('演示站点不存在', '该演示内网站点标识无效。'))
    }
    demoPayload = { status: demo.status, contentType: demo.contentType, body: demo.body, setCookies: demo.setCookies || [] }
  } else {
    const headers: Record<string, string> = {
      'User-Agent': 'Jump-SiteProxy/1.0',
      Accept: String(req.headers.accept || '*/*'),
    }
    if (req.headers['accept-language']) headers['Accept-Language'] = String(req.headers['accept-language'])
    if (req.headers['content-type']) headers['Content-Type'] = String(req.headers['content-type'])
    if (req.headers.range) headers['Range'] = String(req.headers.range)
    const cookie = cookieHeader(row.id, user.id, targetHost, requestPathForCookies)
    if (cookie) headers.Cookie = cookie
    if (targetHost === primaryHost) {
      const basic = getVaultSecret(row.id, 'website')
      if (basic?.kind === 'basic' && basic.payload.username) {
        headers.Authorization = 'Basic ' + Buffer.from(`${basic.payload.username}:${basic.payload.password || ''}`).toString('base64')
      }
    }

    let body: any = undefined
    if (!['GET', 'HEAD'].includes(method)) {
      const rawBody = req.body
      if (Buffer.isBuffer(rawBody)) body = rawBody
      else if (typeof rawBody === 'string') body = rawBody
      else if (rawBody !== undefined && rawBody !== null) {
        body = JSON.stringify(rawBody)
        if (!headers['Content-Type']) headers['Content-Type'] = 'application/json'
      }
    }

    try {
      upstream = await fetch(upstreamUrl, { method, headers, body: ['GET', 'HEAD'].includes(method) ? undefined : body, redirect: 'manual', signal: AbortSignal.timeout(20000) })
    } catch (err) {
      const message = err instanceof Error ? err.message : '网络错误'
      if (wantsJson) return reply.code(502).send({ error: `内网站点不可达：${message}`, code: 'site_unreachable' })
      return reply.code(502).type('text/html; charset=utf-8').send(errorPage('内网站点不可达', '跳板服务器无法连接到该内网站点，请稍后重试，或联系管理员检查站点与网络策略。', message))
    }
  }

  const upstreamStatus = upstream ? upstream.status : demoPayload!.status
  const upstreamType = upstream ? upstream.headers.get('content-type') || 'application/octet-stream' : demoPayload!.contentType
  const setCookies: string[] = upstream
    ? typeof (upstream.headers as any).getSetCookie === 'function'
      ? ((upstream.headers as any).getSetCookie() as string[])
      : []
    : demoPayload!.setCookies
  if (setCookies.length) storeSetCookies(row.id, user.id, setCookies, targetHost)

  if (upstream && [301, 302, 303, 307, 308].includes(upstreamStatus)) {
    const location = upstream.headers.get('location')
    if (location) {
      let abs: URL | null = null
      try {
        abs = new URL(location, upstreamUrlObj)
      } catch {
        abs = null
      }
      if (!abs || (abs.protocol !== 'http:' && abs.protocol !== 'https:')) {
        if (wantsJson) return reply.code(502).send({ error: '上游返回了无法跟随的重定向', code: 'bad_redirect' })
        return reply.code(502).type('text/html; charset=utf-8').send(errorPage('重定向无效', '上游返回了无法解析的重定向地址。'))
      }
      if (!matchHost(abs.hostname, allowedHosts)) {
        audit(req, { action: 'access.denied', category: 'access', targetType: 'resource', targetId: row.id, targetName: row.name, detail: `重定向目标 ${abs.hostname} 不在可用域白名单内，已拦截`, status: 'denied' })
        if (wantsJson) return reply.code(403).send({ error: `重定向目标 ${abs.hostname} 不在可用域白名单内`, code: 'host_not_allowed' })
        return reply.code(403).type('text/html; charset=utf-8').send(errorPage('重定向目标不在白名单', `站点试图跳转到未授权域名 ${abs.hostname}，已被跳板服务器拦截。`))
      }
      const mapped = proxyPathForUrl(ctx, abs)
      return reply.redirect(mapped, 302)
    }
  }

  const baseHeaders: Record<string, string> = {
    'Content-Type': upstreamType,
    'Cache-Control': 'no-store',
  }
  const disposition = upstream?.headers.get('content-disposition')
  if (disposition) baseHeaders['Content-Disposition'] = disposition

  if (upstreamStatus === 204 || upstreamStatus === 304 || method === 'HEAD') {
    return reply.code(upstreamStatus).headers(baseHeaders).send()
  }

  let buf: Buffer
  if (upstream) {
    const arr = Buffer.from(await upstream.arrayBuffer())
    if (arr.length > MAX_BODY_BYTES) {
      if (wantsJson) return reply.code(502).send({ error: '上游响应超过 25MB 限制', code: 'response_too_large' })
      return reply.code(502).type('text/html; charset=utf-8').send(errorPage('响应过大', '站点响应超过跳板代理允许的大小限制。'))
    }
    buf = arr
  } else {
    buf = Buffer.isBuffer(demoPayload!.body) ? demoPayload!.body : Buffer.from(demoPayload!.body, 'utf8')
  }

  const lowerType = upstreamType.toLowerCase()
  if (lowerType.includes('text/html')) {
    const storageRows = all<{ key: string; value: string }>('SELECT key, value FROM site_storage WHERE resource_id = ? AND user_id = ?', row.id, user.id)
    const storage: Record<string, string> = {}
    for (const sr of storageRows) storage[sr.key] = sr.value
    const visibleCookies = visibleCookieHeader(row.id, user.id, targetHost, requestPathForCookies)
    const data: Record<string, unknown> = {
      prefix,
      resourceId: row.id,
      targetOrigin: primary,
      primaryBase: primaryBasePath,
      currentOrigin: targetOrigin,
      currentHost: targetHost,
      allowedHosts,
      pageUrl: upstreamUrl,
      storage,
      cookies: visibleCookies,
    }
    buf = Buffer.from(rewriteHtml(buf.toString('utf8'), ctx, data), 'utf8')
  } else if (lowerType.includes('text/css')) {
    buf = Buffer.from(rewriteCss(buf.toString('utf8'), ctx), 'utf8')
  }
  return reply.code(upstreamStatus).headers(baseHeaders).send(buf)
}

// ---------------------------------------------------------------------------
// Site session inspector API
// ---------------------------------------------------------------------------
export async function siteProxyRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/sites/:id/session', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const row = getResourceRow(id)
      if (row.type !== 'website') throw badRequest('该资源不是网站')
      if (getEffectiveAccess(user, row).channels.length === 0) throw forbidden('未授权访问该网站会话', 'channel_forbidden')
      const cfg = websiteConfig(row)
      const cookies: SiteCookieInfo[] = cookieJarRows(id, user.id).map((c) => {
        let value = ''
        try {
          value = decryptSecret(c.value_cipher)
        } catch {
          value = ''
        }
        return {
          name: c.name,
          domain: c.domain,
          path: c.path,
          expiresAt: c.expires_at,
          httpOnly: !!c.http_only,
          secure: !!c.secure,
          size: Buffer.byteLength(value, 'utf8'),
          updatedAt: c.updated_at,
          valuePreview: c.http_only ? '••••••' : value.length <= 4 ? '••••' : value.slice(0, 2) + '••••' + value.slice(-2),
        }
      })
      const storage = all<{ key: string; value: string; updated_at: string }>(
        'SELECT key, value, updated_at FROM site_storage WHERE resource_id = ? AND user_id = ? ORDER BY updated_at DESC',
        id,
        user.id,
      ).map((s) => ({ key: s.key, value: s.value, updatedAt: s.updated_at }))
      const dto: SiteSessionDTO = { resourceId: id, url: cfg.url, allowedHosts: cfg.allowedHosts, cookies, storage }
      return reply.send(dto)
    } catch (err) {
      return replyErrorSafe(reply, err)
    }
  })

  app.post('/api/sites/:id/reset', async (req, reply) => {
    try {
      const user = requireUser(req)
      const { id } = req.params as { id: string }
      const row = getResourceRow(id)
      if (row.type !== 'website') throw badRequest('该资源不是网站')
      if (getEffectiveAccess(user, row).channels.length === 0) throw forbidden('未授权访问该网站会话', 'channel_forbidden')
      run('DELETE FROM site_cookies WHERE resource_id = ? AND user_id = ?', id, user.id)
      run('DELETE FROM site_storage WHERE resource_id = ? AND user_id = ?', id, user.id)
      audit(req, { action: 'session.web.reset', category: 'session', targetType: 'resource', targetId: id, targetName: row.name, detail: '清空该网站在跳板服务器上的 Cookie 与 LocalStorage' })
      return reply.send({ ok: true })
    } catch (err) {
      return replyErrorSafe(reply, err)
    }
  })
}

function replyErrorSafe(reply: FastifyReply, err: unknown): FastifyReply {
  const anyErr = err as any
  if (anyErr?.statusCode || anyErr?.status) {
    return reply.code(anyErr.statusCode || anyErr.status || 500).send({ error: anyErr.message || '请求失败', code: anyErr.code || 'error' })
  }
  console.error('[jump] site API failed:', err)
  return reply.code(500).send({ error: safeError(err) || '请求失败', code: 'internal_error' })
}
