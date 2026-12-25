const SITES: Record<string, { title: string; kicker: string; intro: string; cards: [string, string, string][]; note: string }> = {
  'ops-portal': {
    title: 'Nebula 运维门户',
    kicker: 'INTERNAL OPS PORTAL',
    intro: '内部 Runbook、发布窗口与值班信息集中入口（演示内网站点，仅通过 Jump 网站代理访问）。',
    cards: [
      ['发布窗口', '每日 02:00–04:00 为生产变更窗口，变更前需在工单中心登记。', 'Runbook'],
      ['告警分级', 'P0 15 分钟响应；P1 30 分钟响应；P2 当日处理。', '值班'],
      ['连接排障', '先确认 hbbs / 中继可达，再核对 Public Key 与目标主机在线状态。', 'RustDesk'],
    ],
    note: '该页面由 Jump 后端代理。Cookie 与 LocalStorage 均托管在服务端，换设备后会话仍在。',
  },
  'atlas-tickets': {
    title: 'Atlas 工单中心',
    kicker: 'IT SERVICE DESK',
    intro: '内部 IT 与运维工单、变更审批与资产申请入口（演示内网站点）。',
    cards: [
      ['OPS-2291', 'prod-web-01 间歇性 502 · 处理中 · 负责人 陈予安', 'P0'],
      ['OPS-2288', '申请开通 prod-core-01 只读日志目录访问 · 待处理', 'P2'],
      ['OPS-2279', 'analytics-mysql 例行维护窗口确认 · 12-26 02:00', 'P2'],
    ],
    note: '工单数据为演示内容，仅用于体验内网站点代理与会话托管。',
  },
}

const CSS = `*{box-sizing:border-box}html,body{margin:0;min-height:100%}
body{font-family:"Manrope","PingFang SC","Microsoft YaHei",system-ui,sans-serif;background:#f4f1ea;color:#141a0f;line-height:1.6}
a{color:#2b5e00}
header{display:flex;align-items:center;gap:14px;padding:18px 28px;background:#141a0f;color:#f4f1ea}
.brand{display:flex;align-items:center;gap:10px;font-weight:800;letter-spacing:-.02em}
.logo{width:28px;height:28px;border-radius:8px;background:#b8f24a;display:grid;place-items:center;color:#10160a;font-weight:900}
nav{margin-left:auto;display:flex;gap:14px;font-size:13px;font-weight:600}
nav a{color:#cfd8c5;text-decoration:none}nav a:hover{color:#b8f24a}
main{max-width:920px;margin:0 auto;padding:34px 24px 48px}
.kicker{font-size:11px;letter-spacing:.18em;color:#4f6b2e;font-weight:800}
h1{font-size:34px;letter-spacing:-.035em;line-height:1.15;margin:8px 0 10px}
.intro{color:#4a5542;max-width:680px;margin:0 0 26px}
.grid{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(230px,1fr))}
.card{background:#fff;border:1px solid #ded9cc;border-radius:16px;padding:18px;box-shadow:0 1px 0 rgba(20,26,15,.03)}
.card h2{font-size:15px;margin:10px 0 6px}.card p{font-size:13px;color:#4a5542;margin:0}
.tag{display:inline-block;font-size:10.5px;font-weight:800;letter-spacing:.05em;background:#e8f6d2;color:#2b5e00;border-radius:99px;padding:2px 8px}
.row{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-top:26px;padding:16px 18px;background:#fff;border:1px solid #ded9cc;border-radius:16px}
.row button{font:inherit;font-size:12.5px;font-weight:700;border:0;border-radius:9px;padding:8px 13px;background:#141a0f;color:#f4f1ea;cursor:pointer}
.row button.alt{background:#e8f6d2;color:#2b5e00}
.saved{margin-left:auto;font-size:12px;color:#4a5542}
footer{max-width:920px;margin:0 auto;padding:0 24px 40px;font-size:12px;color:#6a7562}
.guide{background:#fff;border:1px solid #ded9cc;border-radius:16px;padding:20px;margin-top:20px}
.guide h2{font-size:16px;margin:0 0 8px}.guide li{font-size:13.5px;margin:4px 0}
`

const JS = `(function(){
  try {
    var pref = localStorage.getItem('portal.pref');
    if (pref) document.documentElement.setAttribute('data-pref', pref);
    document.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('[data-set-pref]') : null;
      if (!btn) return;
      var p = btn.getAttribute('data-set-pref');
      localStorage.setItem('portal.pref', p);
      document.cookie = 'portal_pref=' + p + '; path=/';
      var out = document.getElementById('saved-state');
      if (out) out.textContent = '已保存偏好：' + p + '（由 Jump 托管）';
    });
  } catch (e) {}
})();`

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export interface DemoPage {
  status: number
  contentType: string
  body: string
  setCookies?: string[]
}

export function renderDemoSite(slug: string, subPath = '/'): DemoPage | null {
  const site = SITES[slug]
  if (!site) return null
  if (subPath === '/style.css') return { status: 200, contentType: 'text/css; charset=utf-8', body: CSS }
  if (subPath === '/app.js') return { status: 200, contentType: 'application/javascript; charset=utf-8', body: JS }
  if (subPath === '/api/status') {
    return {
      status: 200,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ ok: true, site: slug, via: 'Jump site proxy' }),
    }
  }
  const cards = site.cards
    .map(([title, desc, tag]) => `<article class="card"><span class="tag">${escapeHtml(tag)}</span><h2>${escapeHtml(title)}</h2><p>${escapeHtml(desc)}</p></article>`)
    .join('')
  const isGuide = subPath.startsWith('/guide')
  const guide = isGuide
    ? `<section class="guide"><h2>使用说明</h2><ul>
        <li>页面通过 Jump 后端代理加载，内部地址不会直接暴露给浏览器。</li>
        <li>Cookie 与 LocalStorage 同步保存在跳板服务器，换设备后仍可继续使用。</li>
        <li>可用域白名单默认拒绝未列出的目标域名。</li>
      </ul></section>`
    : ''
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(site.title)}</title>
<link rel="stylesheet" href="/style.css" />
</head>
<body>
<header>
  <div class="brand"><span class="logo">N</span>${escapeHtml(site.title)}</div>
  <nav>
    <a href="/">首页</a>
    <a href="/guide">使用说明</a>
    <a href="/api/status">接口状态</a>
  </nav>
</header>
<main>
  <div class="kicker">${escapeHtml(site.kicker)}</div>
  <h1>${escapeHtml(site.title)}</h1>
  <p class="intro">${escapeHtml(site.intro)}</p>
  <div class="grid">${cards}</div>
  <div class="row">
    <button type="button" data-set-pref="dark">偏好：深色</button>
    <button type="button" class="alt" data-set-pref="light">偏好：浅色</button>
    <span class="saved" id="saved-state">点击按钮写入 LocalStorage 与 Cookie</span>
  </div>
  ${guide}
</main>
<footer>${escapeHtml(site.note)}</footer>
<script src="/app.js" defer></script>
</body>
</html>`
  return { status: 200, contentType: 'text/html; charset=utf-8', body: html, setCookies: ['portal_seen=1; Path=/'] }
}
