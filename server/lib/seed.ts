import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DATA_DIR } from '../config.js'
import { get, nowIso, run, setSetting, tx, all } from './db.js'
import { encryptSecret, randomId, randomToken } from './crypto.js'

const HOUR = 3600 * 1000
const DAY = 24 * HOUR

function iso(msAgo: number): string {
  return new Date(Date.now() - msAgo).toISOString()
}

function seedUser(id: string, email: string, name: string, title: string, role: 'admin' | 'member', lastLoginMsAgo: number): void {
  run(
    'INSERT INTO users (id, email, name, title, role, status, is_demo, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)',
    id,
    email,
    name,
    title,
    role,
    'active',
    iso(60 * DAY),
    iso(lastLoginMsAgo),
  )
}

function putSecret(resourceId: string, slot: string, kind: string, payload: unknown): void {
  run(
    'INSERT INTO vault_secrets (resource_id, slot, kind, ciphertext, updated_at) VALUES (?, ?, ?, ?, ?)',
    resourceId,
    slot,
    kind,
    encryptSecret(JSON.stringify(payload)),
    iso(3 * DAY),
  )
}

function seedResource(input: {
  id: string
  type?: string
  name: string
  description: string
  tags: string[]
  status: string
  config: unknown
  createdDaysAgo: number
  secrets: { slot: string; kind: string; payload: unknown }[]
}): void {
  run(
    `INSERT INTO resources (id, type, name, description, tags, status, is_demo, config, created_by, created_at, updated_at, last_checked_at, last_error)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'usr_admin', ?, ?, ?, NULL)`,
    input.id,
    input.type || 'server',
    input.name,
    input.description,
    JSON.stringify(input.tags),
    input.status,
    JSON.stringify(input.config),
    iso(input.createdDaysAgo * DAY),
    iso(2 * HOUR),
    iso(4 * 60 * 1000),
  )
  for (const s of input.secrets) putSecret(input.id, s.slot, s.kind, s.payload)
}

function ensureParents(resourceId: string, filePath: string, mtime: string): void {
  const dir = filePath.slice(0, filePath.lastIndexOf('/')) || '/'
  const parts = dir.split('/').filter(Boolean)
  let cur = ''
  for (const part of parts) {
    cur += '/' + part
    run("INSERT OR IGNORE INTO demo_fs (resource_id, path, type, size, content, modified_at) VALUES (?, ?, 'dir', 0, NULL, ?)", resourceId, cur, mtime)
  }
}

const FS_SEEDS: Record<string, Record<string, string>> = {
  res_web01: {
    '/srv/README.md': '# prod-web-01 · 订单网关\n\n- 服务：order-gateway v2.8.4\n- 部署目录：/srv/app/current\n- 发布方式：蓝绿（脚本 /srv/scripts/deploy.sh）\n- 日志：/srv/logs/app/order-service.log\n\n> 演示沙箱文件，仅用于体验网页版文件管理。\n',
    '/srv/app/current/docker-compose.yml': 'services:\n  gateway:\n    image: registry.internal/order-gateway:2.8.4\n    ports:\n      - "8443:8443"\n    restart: unless-stopped\n  redis:\n    image: redis:7.4-alpine\n    command: redis-server --appendonly yes\n',
    '/srv/app/current/.env': 'NODE_ENV=production\nLOG_LEVEL=info\nREDIS_URL=redis://redis:6379/0\nDB_POOL_SIZE=32\n',
    '/srv/scripts/deploy.sh': '#!/usr/bin/env bash\nset -euo pipefail\nVERSION="${1:?usage: deploy.sh <version>}"\ncd /srv/app/current\ndocker compose pull\ndocker compose up -d --remove-orphans\ncurl -fsS http://127.0.0.1:9001/healthz\n',
    '/srv/logs/app/order-service.log': '2026-12-25T09:41:02Z INFO  gateway listening on :8443 (p95=38ms)\n2026-12-25T09:42:18Z INFO  healthcheck ok db=orders-mysql pool=7/32\n2026-12-25T09:44:51Z WARN  slow query detected: 412ms\n',
  },
  res_core01: {
    '/opt/core/config.yml': 'service: core-ledger\nport: 9100\nenvironment: production\nreplicas: 3\n',
    '/opt/core/releases/2.14.0/manifest.json': '{\n  "name": "core-ledger",\n  "version": "2.14.0",\n  "builtAt": "2026-12-22T03:10:00Z"\n}\n',
    '/opt/core/logs/ledger.log': '2026-12-25T09:40:00Z INFO  batch 2026-12-25 settled 18422 entries\n',
  },
  res_gpu03: {
    '/data/renders/README.md': '# design-gpu-03 渲染输出目录\n\n演示文件系统。\n',
    '/data/renders/aurora/key-visual.png': 'demo-png-placeholder',
    '/data/presets/studio.json': '{ "preset": "studio", "samples": 128 }\n',
  },
  res_backup_s3: {
    '/jump-archive/README.txt': 'Jump 归档池 · 标准存储\n',
    '/jump-archive/prod-web-01/2026-12-24/db-2026-12-24.sql.gz': 'archive placeholder',
    '/jump-archive/prod-web-01/2026-12-24/manifest.json': '{\n  "host": "prod-web-01",\n  "snapshot": "2026-12-24T02:00:00Z",\n  "parts": 3\n}\n',
    '/jump-archive/prod-core-01/2026-12-24/ledger-snapshot.parquet': 'parquet placeholder',
    '/db-snapshots/orders/2026-12-25/orders-full.sql.gz': 'snapshot placeholder',
    '/db-snapshots/orders/latest.json': '{\n  "latest": "2026-12-25",\n  "size_gb": 18.4,\n  "retention_days": 35\n}\n',
    '/web-assets/brand/logo-kit-2026.zip': 'zip placeholder',
  },
  res_assets_dav: {
    '/assets/README.md': '# 设计素材库\n\n品牌与市场活动的原始素材，按项目归档。\n',
    '/assets/brand/logo-kit-2026.zip': 'zip placeholder',
    '/assets/brand/color-tokens.json': '{\n  "ink": "#0B0D12",\n  "paper": "#F4F1EA",\n  "signal": "#B8F24A"\n}\n',
    '/assets/campaigns/aurora/key-visual-v3.psd': 'psd placeholder',
    '/assets/campaigns/aurora/copy-deck.md': '# Aurora 品牌片文案\n\n让每一次连接，都像本地一样自然。\n',
  },
}

function seedDemoFs(): void {
  for (const [resourceId, files] of Object.entries(FS_SEEDS)) {
    for (const [filePath, content] of Object.entries(files)) {
      const mtime = iso(6 * HOUR + Math.random() * 5 * DAY)
      ensureParents(resourceId, filePath, mtime)
      run(
        "INSERT OR REPLACE INTO demo_fs (resource_id, path, type, size, content, modified_at) VALUES (?, ?, 'file', ?, ?, ?)",
        resourceId,
        filePath,
        Buffer.byteLength(content, 'utf8'),
        Buffer.from(content, 'utf8'),
        mtime,
      )
    }
    for (const root of ['/', ...Object.keys(files).map((p) => p.slice(0, p.lastIndexOf('/')) || '/')]) {
      const parts = root.split('/').filter(Boolean)
      let cur = ''
      run("INSERT OR IGNORE INTO demo_fs (resource_id, path, type, size, content, modified_at) VALUES (?, '/', 'dir', 0, NULL, ?)", resourceId, iso(30 * DAY))
      for (const part of parts) {
        cur += '/' + part
        run("INSERT OR IGNORE INTO demo_fs (resource_id, path, type, size, content, modified_at) VALUES (?, ?, 'dir', 0, NULL, ?)", resourceId, cur, iso(30 * DAY))
      }
    }
  }
}

function seedDemoDatabases(): void {
  const orderFile = path.join(DATA_DIR, 'demo-db-res_order_db.sqlite')
  if (!fs.existsSync(orderFile)) {
    const d = new DatabaseSync(orderFile)
    d.exec(`
      CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, tier TEXT, city TEXT, created_at TEXT);
      CREATE TABLE products (id INTEGER PRIMARY KEY, sku TEXT UNIQUE, name TEXT, category TEXT, price REAL, stock INTEGER);
      CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, status TEXT, total REAL, channel TEXT, created_at TEXT);
      CREATE TABLE order_items (id INTEGER PRIMARY KEY, order_id INTEGER, product_id INTEGER, quantity INTEGER, unit_price REAL);
    `)
    const customers = [
      [1001, '顾清和', 'gu@example.com', 'gold', '上海', '2025-03-11'],
      [1002, '宋知微', 'song@example.com', 'silver', '杭州', '2025-05-02'],
      [1003, '陆星野', 'lu@example.com', 'gold', '北京', '2025-06-18'],
      [1004, '温以宁', 'wen@example.com', 'regular', '成都', '2025-08-09'],
      [1005, '江屿', 'jiang@example.com', 'silver', '深圳', '2025-09-21'],
      [1006, '许嘉树', 'xu@example.com', 'regular', '南京', '2026-01-07'],
      [1007, '沈听澜', 'shen@example.com', 'gold', '上海', '2026-02-14'],
      [1008, '周予', 'zhou@example.com', 'regular', '武汉', '2026-04-03'],
      [1009, '林晚', 'lin@example.com', 'silver', '广州', '2026-05-19'],
      [1010, '裴照', 'pei@example.com', 'regular', '苏州', '2026-06-28'],
      [1011, '叶初', 'ye@example.com', 'gold', '北京', '2026-08-12'],
      [1012, '秦川', 'qin@example.com', 'silver', '西安', '2026-10-01'],
    ]
    const products = [
      [2001, 'SKU-AX-001', 'Aurora 降噪耳机', '数码', 1299.0, 142],
      [2002, 'SKU-AX-002', 'Aurora 便携音箱', '数码', 599.0, 86],
      [2003, 'SKU-NB-010', 'Nebula 机械键盘', '数码', 749.0, 64],
      [2004, 'SKU-NB-011', 'Nebula 4K 显示器', '数码', 3299.0, 21],
      [2005, 'SKU-HM-020', '晨雾香薰机', '家居', 329.0, 230],
      [2006, 'SKU-HM-021', '晨雾亚麻四件套', '家居', 899.0, 78],
      [2007, 'SKU-HM-022', '极简台灯 Pro', '家居', 469.0, 95],
      [2008, 'SKU-LF-030', '城市通勤双肩包', '生活', 459.0, 180],
      [2009, 'SKU-LF-031', '温度显示保温杯', '生活', 189.0, 420],
      [2010, 'SKU-LF-032', '旅行收纳套装', '生活', 259.0, 155],
    ]
    const insC = d.prepare('INSERT INTO customers VALUES (?, ?, ?, ?, ?, ?)')
    customers.forEach((c) => insC.run(...c))
    const insP = d.prepare('INSERT INTO products VALUES (?, ?, ?, ?, ?, ?)')
    products.forEach((p) => insP.run(...p))
    const insO = d.prepare('INSERT INTO orders VALUES (?, ?, ?, ?, ?, ?)')
    const insI = d.prepare('INSERT INTO order_items VALUES (?, ?, ?, ?, ?)')
    const statuses = ['paid', 'shipped', 'completed', 'completed', 'completed', 'refunded', 'paid', 'pending']
    const channels = ['app', 'wechat', 'web', 'web', 'app']
    let itemId = 1
    for (let i = 0; i < 28; i++) {
      const orderId = 8801 + i
      const customer = customers[(i * 5 + 3) % customers.length][0] as number
      const status = statuses[i % statuses.length] as string
      const channel = channels[i % channels.length] as string
      const p1 = products[(i * 3) % products.length]
      const p2 = products[(i * 7 + 2) % products.length]
      const q1 = 1 + (i % 2)
      const q2 = i % 4 === 0 ? 1 : 0
      const total = Number(((p1[4] as number) * q1 + (q2 ? (p2[4] as number) * q2 : 0)).toFixed(2))
      const day = 26 - (i % 26)
      const createdAt = `2026-12-${String(day).padStart(2, '0')} ${String(9 + (i % 11)).padStart(2, '0')}:${String((i * 13) % 60).padStart(2, '0')}:00`
      insO.run(orderId, customer, status, total, channel, createdAt)
      insI.run(itemId++, orderId, p1[0], q1, p1[4])
      if (q2) insI.run(itemId++, orderId, p2[0], q2, p2[4])
    }
    d.close()
  }

  const analyticsFile = path.join(DATA_DIR, 'demo-db-res_analytics_db.sqlite')
  if (!fs.existsSync(analyticsFile)) {
    const d = new DatabaseSync(analyticsFile)
    d.exec(`
      CREATE TABLE campaigns (id INTEGER PRIMARY KEY, name TEXT, channel TEXT, budget REAL, spend REAL, impressions INTEGER, clicks INTEGER, conversions INTEGER, start_date TEXT);
      CREATE TABLE daily_metrics (day TEXT PRIMARY KEY, active_users INTEGER, new_users INTEGER, orders INTEGER, revenue REAL);
      CREATE TABLE channels (code TEXT PRIMARY KEY, name TEXT, owner TEXT);
    `)
    const insCamp = d.prepare('INSERT INTO campaigns VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    insCamp.run(1, 'Aurora 品牌片首发', '品牌广告', 480000, 389200, 12800000, 384000, 7420, '2026-11-20')
    insCamp.run(2, '冬季焕新季', '信息流', 260000, 248900, 8640000, 291300, 6980, '2026-12-01')
    insCamp.run(3, 'Nebula 新品预约', '搜索', 180000, 161400, 2180000, 142600, 5310, '2026-12-05')
    insCamp.run(4, '老客回流计划', '私域', 90000, 71400, 860000, 59400, 3120, '2026-12-10')
    insCamp.run(5, '年末礼赠企划', '内容种草', 220000, 183100, 5220000, 208800, 4260, '2026-12-12')
    const insCh = d.prepare('INSERT INTO channels VALUES (?, ?, ?)')
    insCh.run('app', '自有 App', '增长一组')
    insCh.run('wechat', '微信小程序', '增长一组')
    insCh.run('web', 'Web 商城', '增长二组')
    const insM = d.prepare('INSERT INTO daily_metrics VALUES (?, ?, ?, ?, ?)')
    const base = new Date(Date.parse('2026-12-25T00:00:00Z'))
    for (let ago = 29; ago >= 0; ago--) {
      const day = new Date(base.getTime() - ago * DAY).toISOString().slice(0, 10)
      const wave = Math.sin((29 - ago) / 3.1) * 1400 + (29 - ago) * 190
      const spike = ago === 3 ? 5200 : ago === 10 ? 2800 : 0
      const active = Math.round(28200 + wave + spike + ((ago * 379) % 1300))
      const neu = Math.round(1480 + Math.sin(ago / 2.2) * 260 + ((ago * 173) % 310))
      const orders = Math.round(active * 0.068 + ((ago * 53) % 130))
      const revenue = Number((orders * (428 + ((ago * 37) % 85))).toFixed(2))
      insM.run(day, active, neu, orders, revenue)
    }
    d.close()
  }
}

function seedHistory(): void {
  const names: Record<string, string> = {
    res_web01: 'prod-web-01',
    res_core01: 'prod-core-01',
    res_fin07: 'fin-win-07',
    res_gpu03: 'design-gpu-03',
  }
  const templates = [
    { resourceId: 'res_web01', channel: 'shell', protocol: 'ssh', actor: { id: 'usr_chen', name: '陈予安' }, detail: 'nginx reload · 配置热更新' },
    { resourceId: 'res_web01', channel: 'files', protocol: 'sftp', actor: { id: 'usr_chen', name: '陈予安' }, detail: '下载应用日志排查超时' },
    { resourceId: 'res_core01', channel: 'desktop', protocol: 'rustdesk', actor: { id: 'usr_admin', name: '林知远' }, detail: 'RustDesk 图形会话 · 通过跳板桥接' },
    { resourceId: 'res_core01', channel: 'files', protocol: 'rustdesk', actor: { id: 'usr_su', name: '苏晚' }, detail: '浏览对账文件并下载' },
    { resourceId: 'res_fin07', channel: 'desktop', protocol: 'rustdesk', actor: { id: 'usr_chen', name: '陈予安' }, detail: 'RustDesk 图形会话 · 对账客户端' },
    { resourceId: 'res_gpu03', channel: 'desktop', protocol: 'rustdesk', actor: { id: 'usr_zhou', name: '周屿' }, detail: '检查渲染队列与画面' },
    { resourceId: 'res_gpu03', channel: 'shell', protocol: 'rustdesk', actor: { id: 'usr_admin', name: '林知远' }, detail: 'RustDesk 终端 · 查看显存占用' },
  ]
  const rnd = (() => {
    let s = 20261225
    return () => {
      s = (s * 1664525 + 1013904223) % 4294967296
      return s / 4294967296
    }
  })()
  tx(() => {
    const now = Date.now()
    for (let day = 6; day >= 0; day--) {
      const count = 2 + Math.floor(rnd() * 3)
      for (let i = 0; i < count; i++) {
        const t = templates[Math.floor(rnd() * templates.length)]
        const started = now - day * DAY - Math.floor(rnd() * 10 * HOUR) - 20 * 60 * 1000
        const duration = (3 + Math.floor(rnd() * 40)) * 60 * 1000
        const startedIso = new Date(started).toISOString()
        const endedIso = new Date(started + duration).toISOString()
        const ip = `10.12.${Math.floor(rnd() * 6) + 1}.${Math.floor(rnd() * 200) + 20}`
        run(
          `INSERT INTO active_sessions (id, user_id, resource_id, channel, protocol, status, started_at, ended_at, client_ip, demo, metadata)
           VALUES (?, ?, ?, ?, ?, 'ended', ?, ?, ?, 1, ?)`,
          randomId('ses'),
          t.actor.id,
          t.resourceId,
          t.channel,
          t.protocol,
          startedIso,
          endedIso,
          ip,
          JSON.stringify({ note: t.detail, durationSeconds: Math.round(duration / 1000) }),
        )
        run(
          `INSERT INTO audit_logs (id, actor_id, actor_name, action, category, target_type, target_id, target_name, detail, status, ip, created_at)
           VALUES (?, ?, ?, ?, 'session', 'resource', ?, ?, ?, 'success', ?, ?)`,
          randomId('aud'),
          t.actor.id,
          t.actor.name,
          `session.${t.channel}.start`,
          t.resourceId,
          names[t.resourceId],
          t.detail,
          ip,
          startedIso,
        )
      }
    }
    for (const ev of [
      { action: 'resource.created', category: 'resource', targetId: 'res_gpu03', targetName: 'design-gpu-03', detail: '新增服务器资源（图形 / 命令行 / 文件）', ago: 12 * DAY },
      { action: 'vault.secret.updated', category: 'vault', targetId: 'res_web01', targetName: 'prod-web-01', detail: '轮换图形、命令行与文件管理凭据（密文已更新）', ago: 6 * DAY },
      { action: 'access.grant.created', category: 'access', targetId: 'res_fin07', targetName: 'fin-win-07', detail: '向分组「平台运维」开放图形会话', ago: 5 * DAY },
      { action: 'invite.created', category: 'access', targetId: null, targetName: '沈青', detail: '邀请外部协作成员加入「外部协作」分组', ago: 2 * DAY },
      { action: 'system.settings.updated', category: 'system', targetId: null, targetName: '系统设置', detail: '更新工作空间名称', ago: 3 * DAY },
    ]) {
      run(
        `INSERT INTO audit_logs (id, actor_id, actor_name, action, category, target_type, target_id, target_name, detail, status, ip, created_at)
         VALUES (?, 'usr_admin', '林知远', ?, ?, ?, ?, ?, ?, 'success', '10.12.1.8', ?)`,
        randomId('aud'),
        ev.action,
        ev.category,
        ev.targetId ? 'resource' : 'system',
        ev.targetId,
        ev.targetName,
        ev.detail,
        new Date(Date.now() - ev.ago).toISOString(),
      )
    }
  })
}

export function seedDemoWorkspace(): void {
  const count = Number(get<{ c: number }>('SELECT COUNT(*) AS c FROM users')?.c || 0)
  if (count > 0) return

  tx(() => {
    setSetting('workspace.name', '栖川科技')

    seedUser('usr_admin', 'admin@jump.local', '林知远', '基础设施负责人', 'admin', 42 * 60 * 1000)
    seedUser('usr_chen', 'chen@jump.local', '陈予安', 'SRE 工程师', 'member', 26 * 60 * 1000)
    seedUser('usr_su', 'su@jump.local', '苏晚', '数据分析师', 'member', 3 * HOUR)
    seedUser('usr_zhou', 'zhou@jump.local', '周屿', '外部协作设计师', 'member', 20 * HOUR)

    run("INSERT INTO groups (id, name, description, color, created_at) VALUES ('grp_ops', '平台运维', '生产服务器的图形、命令行与文件管理日常运维', 'lime', ?)", iso(60 * DAY))
    run("INSERT INTO groups (id, name, description, color, created_at) VALUES ('grp_data', '数据研发', '对账数据与渲染产物的文件访问', 'cyan', ?)", iso(48 * DAY))
    run("INSERT INTO groups (id, name, description, color, created_at) VALUES ('grp_ext', '外部协作', '仅开放设计工作站等最小必要资源', 'amber', ?)", iso(21 * DAY))
    run("INSERT INTO group_members (group_id, user_id) VALUES ('grp_ops', 'usr_chen')")
    run("INSERT INTO group_members (group_id, user_id) VALUES ('grp_ops', 'usr_admin')")
    run("INSERT INTO group_members (group_id, user_id) VALUES ('grp_data', 'usr_su')")
    run("INSERT INTO group_members (group_id, user_id) VALUES ('grp_ext', 'usr_zhou')")

    const demoKey = 'OeVuKk5nlHiXp+APNn0Y3pC1Iwpwn44JGqrQCsWqmBw='

    seedResource({
      id: 'res_web01',
      name: 'prod-web-01',
      description: '订单网关 · 华东一区 · Ubuntu 24.04（演示沙箱）',
      tags: ['生产', '华东', '订单'],
      status: 'online',
      createdDaysAgo: 64,
      config: {
        os: 'Ubuntu 24.04 LTS',
        address: '10.24.8.11',
        desktop: { protocol: 'rustdesk', rustdesk: { id: '948 271 635', mode: 'self', server: 'rd.qichuan.internal', relay: 'rd.qichuan.internal:21117', publicKey: demoKey } },
        shell: { protocol: 'ssh', host: '10.24.8.11', port: 22, username: 'ops', authType: 'password', term: 'xterm-256color' },
        files: { protocol: 'sftp', host: '10.24.8.11', port: 22, username: 'ops', rootPath: '/srv', authType: 'password' },
      },
      secrets: [
        { slot: 'desktop', kind: 'password', payload: { password: 'demo-rustdesk' } },
        { slot: 'shell', kind: 'password', payload: { password: 'demo-ssh-pass' } },
        { slot: 'files', kind: 'password', payload: { password: 'demo-sftp-pass' } },
      ],
    })

    seedResource({
      id: 'res_core01',
      name: 'prod-core-01',
      description: '核心账务主机 · RustDesk 终端与文件传输复用图形配置（演示沙箱）',
      tags: ['生产', '核心'],
      status: 'online',
      createdDaysAgo: 52,
      config: {
        os: 'Ubuntu 22.04 LTS',
        address: '10.24.8.21',
        desktop: { protocol: 'rustdesk', rustdesk: { id: '736 481 902', mode: 'public' } },
        shell: { protocol: 'ssh', host: '10.24.8.21', port: 22, username: 'ops', authType: 'password', term: 'xterm-256color' },
        files: { protocol: 'rustdesk', rootPath: '/opt/core', rustdesk: {} },
      },
      secrets: [
        { slot: 'desktop', kind: 'password', payload: { password: 'demo-core-rd-pass' } },
        { slot: 'shell', kind: 'password', payload: { password: 'demo-ssh-pass' } },
      ],
    })

    seedResource({
      id: 'res_fin07',
      name: 'fin-win-07',
      description: '财务对账工作站 · Windows 11 · 仅开放 RustDesk 图形会话',
      tags: ['财务', 'Windows'],
      status: 'online',
      createdDaysAgo: 33,
      config: {
        os: 'Windows 11',
        address: '10.24.10.77',
        desktop: { protocol: 'rustdesk', rustdesk: { id: '215 337 618', mode: 'public' } },
      },
      secrets: [{ slot: 'desktop', kind: 'password', payload: { password: 'demo-fin-rd-pass' } }],
    })

    seedResource({
      id: 'res_gpu03',
      name: 'design-gpu-03',
      description: '设计渲染工作站 · RustDesk 图形 / 终端 / 文件传输（演示沙箱）',
      tags: ['设计', 'GPU'],
      status: 'online',
      createdDaysAgo: 12,
      config: {
        os: 'Ubuntu 24.10',
        address: '10.24.12.33',
        desktop: { protocol: 'rustdesk', rustdesk: { id: '550 921 748', mode: 'public' } },
        shell: { protocol: 'rustdesk' },
        files: { protocol: 'rustdesk', rootPath: '/data' },
      },
      secrets: [{ slot: 'desktop', kind: 'password', payload: { password: 'demo-gpu-rd-pass' } }],
    })

    seedResource({
      id: 'res_wiki_site',
      type: 'website',
      name: 'Nebula 运维门户',
      description: '内网 Runbook、发布窗口与值班信息（演示内网站点）',
      tags: ['内网', '门户'],
      status: 'online',
      createdDaysAgo: 22,
      config: { url: 'demo://ops-portal', demoSlug: 'ops-portal', allowedHosts: ['*.demo.local'] },
      secrets: [],
    })

    seedResource({
      id: 'res_ticket_site',
      type: 'website',
      name: 'Atlas 工单中心',
      description: '内部 IT 与运维工单、变更审批（演示内网站点）',
      tags: ['内网', '工单'],
      status: 'online',
      createdDaysAgo: 22,
      config: { url: 'demo://atlas-tickets', demoSlug: 'atlas-tickets', allowedHosts: ['*.demo.local'] },
      secrets: [],
    })

    seedResource({
      id: 'res_order_db',
      type: 'database',
      name: 'orders-mysql',
      description: '订单主库 · MySQL 8.0 · 只读审计已开启',
      tags: ['数据库', 'MySQL', '订单'],
      status: 'online',
      createdDaysAgo: 52,
      config: { protocol: 'mysql', host: '10.24.9.31', port: 3306, username: 'jump_ops', database: 'shop', ssl: false },
      secrets: [{ slot: 'database', kind: 'password', payload: { password: 'demo-mysql' } }],
    })

    seedResource({
      id: 'res_analytics_db',
      type: 'database',
      name: 'analytics-mysql',
      description: '增长分析仓 · MySQL 8.0',
      tags: ['数据库', 'MySQL', '分析'],
      status: 'maintenance',
      createdDaysAgo: 16,
      config: { protocol: 'mysql', host: '10.24.9.42', port: 3306, username: 'jump_analyst', database: 'analytics', ssl: true },
      secrets: [{ slot: 'database', kind: 'password', payload: { password: 'demo-mysql' } }],
    })

    seedResource({
      id: 'res_backup_s3',
      type: 'storage',
      name: '备份归档池',
      description: '跨区域对象存储 · 主机快照与数据库归档',
      tags: ['存储', 'S3', '备份'],
      status: 'online',
      createdDaysAgo: 58,
      config: { protocol: 's3', endpoint: 'https://s3.qichuan.internal', region: 'cn-east-1', bucket: 'jump-archive', basePath: '' },
      secrets: [{ slot: 'storage', kind: 's3', payload: { accessKeyId: 'JDEMOACCESSKEY', secretAccessKey: 'demo-secret-key' } }],
    })

    seedResource({
      id: 'res_assets_dav',
      type: 'storage',
      name: '设计素材库',
      description: '品牌与市场活动原始素材 · WebDAV',
      tags: ['存储', 'WebDAV', '素材'],
      status: 'online',
      createdDaysAgo: 27,
      config: { protocol: 'webdav', endpoint: 'https://dav.qichuan.internal', basePath: '/assets', username: 'studio' },
      secrets: [{ slot: 'storage', kind: 'basic', payload: { username: 'studio', password: 'demo-webdav' } }],
    })

    const grant = (resourceId: string, subjectType: 'group' | 'user', subjectId: string, channels: string[]) => {
      run(
        'INSERT INTO grants (id, resource_id, subject_type, subject_id, channels, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        randomId('grt'),
        resourceId,
        subjectType,
        subjectId,
        JSON.stringify(channels),
        'usr_admin',
        iso(12 * DAY),
      )
    }
    grant('res_web01', 'group', 'grp_ops', ['desktop', 'shell', 'files'])
    grant('res_core01', 'group', 'grp_ops', ['desktop', 'shell', 'files'])
    grant('res_fin07', 'group', 'grp_ops', ['desktop'])
    grant('res_gpu03', 'group', 'grp_ops', ['desktop', 'shell', 'files'])
    grant('res_gpu03', 'group', 'grp_ext', ['desktop'])
    grant('res_core01', 'group', 'grp_data', ['files'])
    grant('res_gpu03', 'group', 'grp_data', ['files'])
    grant('res_gpu03', 'user', 'usr_chen', ['desktop'])
    grant('res_backup_s3', 'group', 'grp_ops', ['files'])
    grant('res_backup_s3', 'user', 'usr_chen', ['files'])
    grant('res_assets_dav', 'group', 'grp_data', ['files'])
    grant('res_assets_dav', 'group', 'grp_ext', ['files'])
    grant('res_order_db', 'group', 'grp_data', ['sql'])
    grant('res_analytics_db', 'group', 'grp_data', ['sql'])
    grant('res_wiki_site', 'group', 'grp_ops', ['web'])
    grant('res_ticket_site', 'group', 'grp_ops', ['web'])
    grant('res_wiki_site', 'group', 'grp_data', ['web'])
    grant('res_ticket_site', 'group', 'grp_ext', ['web'])

    seedDemoFs()
    seedDemoDatabases()
  })

  seedHistory()

  // Live-looking demo sessions.
  tx(() => {
    run(
      `INSERT INTO active_sessions (id, user_id, resource_id, channel, protocol, status, started_at, client_ip, demo, metadata)
       VALUES (?, 'usr_chen', 'res_web01', 'shell', 'ssh', 'active', ?, '10.12.3.24', 1, ?)`,
      randomId('ses'),
      iso(11 * 60 * 1000),
      JSON.stringify({ note: '巡检订单网关日志', durationSeconds: 0 }),
    )
    run(
      `INSERT INTO active_sessions (id, user_id, resource_id, channel, protocol, status, started_at, client_ip, demo, metadata)
       VALUES (?, 'usr_su', 'res_core01', 'files', 'rustdesk', 'active', ?, '10.12.5.18', 1, ?)`,
      randomId('ses'),
      iso(4 * 60 * 1000),
      JSON.stringify({ note: '浏览对账文件', durationSeconds: 0 }),
    )
    run(
      `INSERT INTO invites (id, token, email, name, title, role, group_ids, created_by, created_at, expires_at)
       VALUES (?, ?, 'shen@partner.example', '沈青', '外部协作设计师', 'member', ?, 'usr_admin', ?, ?)`,
      randomId('inv'),
      randomToken(24),
      JSON.stringify(['grp_ext']),
      iso(2 * DAY),
      new Date(Date.now() + 5 * DAY).toISOString(),
    )
  })
  void nowIso
}

export function workspaceIsEmpty(): boolean {
  const users = Number(get<{ c: number }>('SELECT COUNT(*) AS c FROM users')?.c || 0)
  return users === 0
}

export function listSeedSummary(): { users: number; resources: number; groups: number; audits: number } {
  return {
    users: Number(all('SELECT id FROM users').length),
    resources: Number(all('SELECT id FROM resources').length),
    groups: Number(all('SELECT id FROM groups').length),
    audits: Number(all('SELECT id FROM audit_logs').length),
  }
}
