# Jump · Passkey 优先的 Web 跳板控制台

Jump 是一套可远程访问的 Web 跳板平台：成员只用 **Passkey（WebAuthn）** 登录，通过浏览器使用服务器的 **RustDesk 图形桌面、SSH / RustDesk 终端、SFTP / RustDesk 文件传输**，以及 **存储池（S3 / WebDAV）**、数据库与内网站点。所有主机地址、RustDesk ID、中继服务器、Public Key、访问密码与 SSH 私钥全部托管在跳板服务器上，浏览器只与 Jump 通信，**从不接触这些连接信息**。

- 前端：Vue 3 + TypeScript + Vite + Tailwind CSS v4（shadcn 风格自建设计系统，明/暗主题），图形会话使用 **WebCodecs + Canvas** 解码
- 后端：Fastify 5 + SQLite（Node 内置 `node:sqlite`）+ WebSocket + 原生连接器（`ssh2` 中继、内置 RustDesk 协议桥接）
- 登录：`@simplewebauthn/server` + `@simplewebauthn/browser`，**仅 Passkey**，不存在密码登录接口
- 加密：AES-256-GCM 保险库（`v1.<iv>.<tag>.<ciphertext>`），API 永不回传明文
- RustDesk 协议：后端纯 TypeScript 实现（protobuf 编解码、BytesCodec 分帧、sodium secretbox / X25519 KX、rendezvous 打洞、中继配对、端到端握手与登录）

---

## 1. 功能总览

| 模块 | 说明 |
| --- | --- |
| 登录 / 初始化 / 邀请 | `/setup` 首次初始化管理员 → `/login` 可发现凭据 Passkey 登录 → 管理员创建邀请链接 `/invite/:token`，受邀人设置姓名并绑定 Passkey |
| 工作台 | 资源在线状态、7 天会话趋势（图形 / 终端 / 文件）、活跃会话（可结束）、类型分布、最近审计 |
| 资源 | 服务器、存储池（S3 / WebDAV）、数据库（MySQL）与网站四种类型；每台服务器可**任意组合**图形会话（RustDesk）、命令行（SSH / RustDesk 终端）、文件管理（SFTP / RustDesk 文件传输），至少启用一种；存储池二选一；数据库同时支持可视化编辑数据表与 SQL 命令行；网站经后端代理并按可用域白名单访问；管理员可新建、编辑、健康检查、删除；配置 MAC 地址后支持 **WOL 远程唤醒**；成员只看到已授权通道 |
| 会话工作区 | `/workspace/:id/terminal`（xterm.js 终端）、`/workspace/:id/files`（文件管理器 / 存储池）、`/workspace/:id/sql`（可视化数据表编辑 + SQL 命令行）、`/workspace/:id/web`（内网站点会话 + Cookie/Storage 检查器）；图形会话在工作台或资源详情页通过弹层查看器打开，走 `/ws/desktop/:id` |
| 会话记录 | 全部活跃/历史会话、时长、通道、协议、客户端 IP；管理员可强制结束任意会话 |
| 访问控制 | 资源 ×（成员 / 分组）× 通道的授权矩阵，直接授权 ∪ 分组授权，支持逐通道细化 |
| 成员与分组 | 成员角色/状态/分组管理、强制下线、Passkey 数量；邀请链接创建/复制/撤销；分组颜色、成员管理 |
| 审计日志 | 分类/状态/操作者/关键词筛选、分页、导出当前页 CSV |
| 系统设置 | 工作空间名称、Passkey-only / 会话有效期 / 保险库状态、RustDesk 桥接状态 |

### 服务器资源与通道

| 通道 | 可用协议 | 说明 |
| --- | --- | --- |
| `desktop` 图形会话 | **RustDesk** | Jump 后端桥接 RustDesk 协议；视频流与输入事件经 `/ws/desktop/:id` 中继，浏览器仅看到编码视频帧 |
| `shell` 命令行会话 | **SSH**（Jump 经 `ssh2` 中继）· **RustDesk 终端**（`TerminalAction`/`TerminalResponse` 桥接） | RustDesk 终端默认复用图形会话的 RustDesk 配置，也可单独覆盖 |
| `files` 文件管理 | **SFTP**（Jump 经 `ssh2` 中继）· **RustDesk 文件传输**（`FileAction`/`FileResponse` 桥接） | RustDesk 文件传输默认复用图形会话的 RustDesk 配置，也可单独覆盖 |

三类通道彼此独立：一台主机可以只开图形会话，也可以只开 SSH 终端，或任意组合；未配置的通道不会出现在工作台与授权面板中。

### 存储池资源（S3 / WebDAV 二选一）

- 存储池使用唯一的 `files` 通道，共享文件管理界面（上传 / 下载 / 新建目录 / 重命名 / 删除）。
- **S3**：`endpoint`（兼容 S3 的服务地址）、`region`、可选 `bucket`（配置后仅允许访问该 Bucket，留空为多桶模式）；访问凭据 `accessKeyId` + `secretAccessKey` 必填并加密存入 `storage` 槽位（云厂商临时凭证可加 `sessionToken`）。
- **WebDAV**：`endpoint`（根地址）、可选 `basePath` 根路径（所有操作限制在其内）与 `username`；密码以 Basic 凭据存入 `storage` 槽位（匿名 WebDAV 可留空）。
- 所有 S3 / WebDAV 请求由 Jump 后端发起，成员浏览器只与 Jump 通信；路径越界、认证失败与网络错误均返回脱敏错误码（`storage_not_found` / `storage_auth_failed` / `webdav_auth_failed` 等）。

### 数据库资源（MySQL）

- 数据库使用唯一的 `sql` 通道，密码托管在 `database` 槽位；连接（`host` / `port` / `username` / `database` / `ssl`）仅在服务端使用。
- **SQL 命令行**：`POST /api/db/:id/query` 在服务端执行，支持多语句结果集、影响行数、插入 ID 与耗时统计；CodeMirror 6 编辑器提供表名/字段自动补全与执行历史。
- **可视化编辑**：`GET /api/db/:id/rows` 分页读取数据表（含列类型、可空、主键元数据），`POST/PATCH /api/db/:id/rows`、`POST /api/db/:id/rows/delete` 按主键新增 / 更新 / 删除数据行；无主键的数据表在可视化界面中只读（返回 `no_primary_key`），可通过 SQL 命令行修改。
- 所有标识符均按 `` `name` `` 转义并使用参数占位符，数据库名 / 表名 / 字段名先经结构校验；审计记录 `db.query` / `db.row.insert` / `db.row.update` / `db.row.delete`（不记录密码与字段值）。
- 演示模式内置 `res_order_db`（shop）与 `res_analytics_db`（analytics）两个本地 SQLite 沙箱数据库（`data/demo-db-*.sqlite`），完整模拟 MySQL 表结构与数据。

### 网站资源（默认白名单代理）

- 网站资源使用唯一的 `web` 通道：入口 `url`（http/https）与 `allowedHosts`（**可用域白名单**，必填）。可用域每行一个主机名，支持精确匹配与 `*.suffix` 通配；**默认拒绝**：入口域名必须在白名单内，未列出的域名不会发起任何上游请求，可用于限制内网站点可触达的域名范围（SSRF 防护）。
- 浏览器只访问 `/gateway/site/:id/...`：Jump 后端按白名单抓取上游页面与静态资源，并重写 HTML / CSS 中的链接、表单、`srcset` 与绝对地址；其他白名单内主机通过 `/gateway/site/:id/__xh/<base64url(origin)>/...` 代理，白名单外的主机保持原样但不会被 Jump 请求。
- **重定向默认受控**：上游 `3xx Location` 解析后必须仍在白名单内，映射回网关路径；指向白名单外域名的重定向返回 `403 host_not_allowed` 并写入审计（`access.denied`）。
- **Cookie 与 LocalStorage 留在服务端**：注入的运行时代理 `localStorage` / `sessionStorage` / `document.cookie` / `fetch` / `XMLHttpRequest` / `history` / 链接点击；上游 `Set-Cookie` 与页面写入的 Cookie 以 AES-256-GCM 加密存入 `site_cookies`（`/__jump/cookie`），Storage 存入 `site_storage`（`/__jump/storage`），后续请求由后端按域名 / 路径注入。可选的 Basic 认证凭据托管在 `website` 槽位，仅在请求主域名时由后端注入 `Authorization`。
- 工作区内置「站点会话」页面（iframe 渲染 + Cookie / LocalStorage 检查器，值脱敏展示），支持一键清空服务端会话数据（`/api/sites/:id/reset`）。
- 演示模式内置 `demo://ops-portal` 与 `demo://atlas-tickets` 两个内网站点（服务端直接渲染，不经过真实网络）；管理员新建真实网站时填写 http/https URL 与可用域白名单即可。

### RustDesk 连接模式

`config.desktop.rustdesk.mode` 支持三种模式：

1. `public`：使用官方公共 rendezvous 服务器（`rs-ny.rustdesk.com:21116`，中继 `rs-ny.rustdesk.com:21117`，内置官方 Public Key）；
2. `self`：使用自建开源 `rustdesk-server`（hbbs / hbbr）。需填写 `server`（hbbs 地址，`host` 或 `host:port`），可选 `relay`（hbbr 地址，默认取 hbbs 下发的中继或 `server:21117`）与 `publicKey`（32 字节 Ed25519 公钥的 Base64）；
3. `direct`：**直连模式**。不走 rendezvous / 中继，Jump 后端直接连接目标主机 RustDesk 的「IP 直连 / Direct IP Access」监听端口（`directHost` + `directPort`，默认 `21118`）。传输为**明文 TCP（无 RustDesk 流加密）**，登录密码仍按主机 `Hash{salt, challenge}` 挑战做 SHA-256 哈希后发送。该模式不需要 RustDesk ID（可留空），目标主机需在 RustDesk 设置中开启「允许 IP 直连」并放行端口。

- 当自建 hbbs 启用加密握手（发送 `KeyExchange`）时，必须填写正确的 `publicKey` 才能建立加密连接；不匹配会返回 `handshake_failed`。
- 在 `public` / `self` 模式下，如果对端主机没有接受中继而是返回 `PunchHoleResponse`（带对端打洞地址），Jump 后端会解码 RustDesk `AddrMangle` 地址并**尝试 TCP 直连打洞**（同样完成 sodium 端到端握手与登录）；直连失败时自动回退为新开连接发送 `RequestRelay` → `RelayResponse` → 中继连接。因此无论目标 RustDesk 版本选择直连打洞还是中继，都能建立会话。
- 资源详情与系统设置中的 Public Key、直连地址仅管理员可见，成员视图完全隐藏。
- RustDesk 终端 / 文件传输可在各自通道填写**可选覆盖**（ID、模式、服务器、中继、Public Key、直连地址/端口）；留空则继承图形会话的配置。各通道可单独托管密码，留空时回退使用图形会话槽位的密码。
- RustDesk 文件传输要求存在访问密码（目标主机处于「点击接受」免密模式时无法由后端自动完成）。

### RustDesk 协议桥接（Jump 后端转译）

Jump 后端不是简单转发 TCP，而是完整实现 RustDesk 线协议并与受控主机「对话」，再把结果转译成浏览器可用的形式：

```
浏览器                               Jump 后端                            RustDesk 主机
  │  ws://…/ws/desktop/:id              │                                      │
  │  JSON 鼠标/键盘/刷新/关闭  ────────▶ │                                      │
  │                                     │  TCP ─▶ hbbs（rendezvous）            │
  │                                     │    · KeyExchange 验签/加密（Public Key）│
  │                                     │    · PunchHoleRequest(force_relay)     │
  │                                     │  ◀─ RelayResponse{uuid, relay, pk}     │
  │                                     │  TCP ─▶ hbbr（中继配对 RequestRelay）  │
  │                                     │    · sodium 端到端握手（signed_id /    │
  │                                     │      public_key，KX v0/v1 方向分离密钥）│
  │                                     │    · Hash 挑战 → LoginRequest 哈希密码  │
  │                                     │    · TestDelay 回显保活                │
  │                                     │  ◀─ VideoFrame(VP9/VP8/AV1/H264/H265)  │
  │  ◀──── 二进制帧 [u32 头长][JSON 头][负载]  │                                      │
  │                                     │                                      │
  │  ws://…/ws/terminal/:id ───────────▶ │  SSH 中继 或 TerminalAction 桥接        │
  │  /api/files/:id/* ─────────────────▶ │  SFTP 中继 或 FileAction/FileResponse   │
```

- **分帧与加密**：RustDesk `BytesCodec` 长度前缀帧；rendezvous / 中继 / 直连打洞链路上，握手完成后全部帧使用 XSalsa20-Poly1305 `secretbox` 加密（24 字节 nonce 为从 1 递增的 u64 计数器）；KX v1 使用 BLAKE2b 按方向（发起方/响应方）+ 协商转录派生收发分离子密钥，KX v0 兼容单向共享密钥。加密帧在协议读取时按当前密钥状态惰性解密，避免同包多帧在握手状态切换前被误处理。
- **路由协商**：`PunchHoleRequest(nat_type=SYMMETRIC, force_relay=true)` → 若 `RelayResponse` 直接建立中继；若收到 `PunchHoleResponse` 则解码 `AddrMangle` 对端地址尝试 TCP 直连打洞（4 秒超时），失败后用新连接 `RequestRelay` 回退中继（最多 3 次）。`direct` 模式直接 TCP 连接主机直连端口，无需 rendezvous 握手与 `signed_id`/`PublicKey` 交换，收到 `Hash` 后直接提交 `LoginRequest`（`username` 为直连 IP 或 `domain:port`）。
- **图形会话**：`/ws/desktop/:id` 文本消息为 JSON（`status` / `ready` / `streaming` / `peer` / `cursor` / `messagebox` / `closed` / `error`，以及客户端 `ping` / `mouse` / `key` / `refresh` / `close`）；视频帧为二进制 `[u32 LE 头长][JSON 头 {c,k,p,d}][原始编码帧]`，`c` 为 `vp9|vp8|av1|h264|h265`，`k` 是否关键帧，`p` PTS，`d` 显示器序号。浏览器用 WebCodecs `VideoDecoder` 解码并绘制到 Canvas，输入事件转换为 RustDesk `MouseEvent` / `KeyEvent`（Legacy 模式 + `ControlKey` 特殊键）。
- **终端**：后端发送 `TerminalAction.open/data/resize/close`，解析 `TerminalResponse.opened/data/closed/error`；`data.compressed` 时按 **zstd** 解压/压缩；WebSocket 协议与 SSH 终端一致（`ready` / `data` base64 / `input` base64 / `resize` / `exit` / `error`）。
- **文件传输**：`read_dir`、`send`（下载：`digest → send_confirm → block* → done`）、`receive`（上传：对端 `digest` 握手 → 64KB 分块 → `done`）、`create`（mkdir）、`rename`（同目录）、`remove_file`、`remove_dir`；`block/file_response.data.compressed` 支持 zstd。浏览器路径为以 `/` 为根的虚拟路径，Windows 主机盘符映射为 `/C:` 等节点；单次上传上限 50MB、下载上限 256MB。
- **信息隐藏**：RustDesk ID、hbbs/hbbr 地址与端口、Public Key、访问密码只存在于后端配置、保险库与后端到主机的连接中；成员 DTO、会话描述、WebSocket 文本消息、错误消息与审计日志中均不出现（错误统一映射为中文提示，如「RustDesk 访问密码错误…」）。排查问题时可在服务端设置 `JUMP_RUSTDESK_DEBUG=1` 打印桥接日志（仅服务端控制台，不进入浏览器）。

### WOL 远程唤醒

- 在资源的「编辑配置」中填写 **MAC 地址**（支持 `AA:BB:CC:DD:EE:FF`、`AA-BB-...`、`AABB.CCDD.EEFF` 或 12 位十六进制），保存时统一规范化为大写冒号格式；组播、全零地址会被拒绝。
- 拥有该资源任意会话通道授权（或管理员）的用户可在资源详情页点击「网络唤醒」，后端通过 UDP 广播发送 102 字节 WOL 魔术包（6 × `0xFF` + 16 × MAC）；无权限或未配置 MAC 分别返回 `403` / `400 mac_missing`。
- 成员 DTO 只返回 `wolEnabled`，不暴露 MAC 地址；唤醒操作写入审计（`resource.wol`，不记录 MAC）。
- 发送目标由 `JUMP_WOL_BROADCAST`（默认 `255.255.255.255`）与 `JUMP_WOL_PORT`（默认 `9`）控制；实际发送进程（原生 Jump 或 Compose 的 Relay）应与目标主机处于同一广播域，或把广播地址设为该网段定向广播地址（如 `192.168.0.255`）。目标主机需在 BIOS / 网卡设置中开启 Wake-on-LAN。

### 演示沙箱

演示资源（`is_demo=1` 且演示模式开启）不连接真实主机：

- 图形会话打开内置的演示桌面（`DemoDesktop`）并明确标注「演示 · 未连接真实主机」；不经过 `/ws/desktop` 桥接。
- 终端使用内置 `DemoShell` 命令沙箱；文件管理使用内置 `demo_fs` 沙箱（即使资源配置为 RustDesk 协议也同样走沙箱）。
- 演示资源在演示模式下请求 `/ws/desktop/:id` 会返回 `demo_resource` 错误。

---

## 2. 快速开始

要求：Node.js ≥ 22.5（内置 `node:sqlite`、`zlib.zstd*`）与 pnpm。图形会话需要浏览器支持 **WebCodecs**（Chrome / Edge 94+、Safari 16.4+、Firefox 130+ 等）。

```bash
pnpm install

# 开发模式（API :8787 + Vite :5173，默认开启演示模式）
pnpm dev
# 打开 http://localhost:5173

# 生产模式（构建静态资源后由 Fastify 单端口托管，默认 :3000，首次访问进入 /setup）
pnpm build
JUMP_TRUST_PROXY=1 pnpm start  # 仅限受隔离的 HTTPS 反代后端

# 生产构建 + 演示模式（仅预览/体验用）
pnpm start:demo
```

> 本项目脚本全部使用 `pnpm`，请勿使用 `npm install` 生成混杂的锁文件。

### 演示模式

`JUMP_DEMO_MODE=1` 时后端自动写入演示工作空间「栖川科技」：

- 演示账号：管理员 `林知远`、成员 `陈予安`（另有苏晚、周屿等），可在登录页一键进入；真实生产环境请使用 Passkey；
- 演示服务器 4 台：
  - `prod-web-01`：RustDesk（自建模式）+ SSH + SFTP（演示沙箱）；
  - `prod-core-01`：RustDesk（公共模式）+ SSH + **RustDesk 文件传输**（复用图形配置）；
  - `fin-win-07`：仅 RustDesk 图形会话（Windows 工作站）；
  - `design-gpu-03`：RustDesk 图形 + **RustDesk 终端** + **RustDesk 文件传输**（均复用图形配置）；
- 演示终端、文件管理器、桌面均为本地沙箱，不连接外网。

---

## 3. 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | 生产 `3000` / 其他 `8787` | HTTP 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `NODE_ENV` | — | `production` 时启用静态资源托管，并默认关闭演示模式 |
| `JUMP_DEMO_MODE` | 非生产默认开启 | `1` 开启演示模式（演示账号/演示资源/演示登录）；`0` 强制关闭 |
| `JUMP_DATA_DIR` | `./data` | SQLite 数据库（`jump.sqlite3`）、`master.key` 与演示数据所在目录 |
| `JUMP_MASTER_KEY` | 自动生成 `data/master.key` | 保险库主密钥，**32 字节的 base64 字符串**；生产环境强烈建议显式注入并做好备份 |
| `JUMP_SESSION_TTL_DAYS` | `14` | 登录会话（Cookie）有效期 |
| `JUMP_PUBLIC_ORIGIN` | — | 站点对外 Origin（如 `https://jump.example.com`），用于反向代理后的 CSRF 同源判断与邀请链接 |
| `JUMP_RUSTDESK_DEBUG` | — | 设为 `1` 时在服务端控制台输出 RustDesk 桥接诊断日志（不发送给浏览器） |
| `JUMP_COOKIE_SECURE` | — | 设为 `1` 强制会话 Cookie 带 `Secure`（HTTPS 反代已自动识别时可省略） |
| `JUMP_WOL_BROADCAST` | `255.255.255.255` | WOL 魔术包发送的广播地址（可设为目标网段定向广播，如 `192.168.0.255`） |
| `JUMP_WOL_SOCKET` | 未设置 | 留空时原生 UDP 直发。Compose 默认使用 `/run/jump-wol/relay.sock`，发送失败不会回退到直发 |
| `JUMP_WOL_PORT` | `9` | WOL 魔术包目标 UDP 端口 |
| `JUMP_TRUST_PROXY` | `0` | 仅在隔离的单层反代后设置为 `1`。默认仅信任回环地址，可用 `JUMP_PROXY_CIDR` 指定代理 IP 或 CIDR。代理必须覆盖所有 X-Forwarded-* 头，生产请求必须为 HTTPS |

服务不会自动读取 `.env` 文件：请通过 shell、systemd、Docker 或 PM2 注入环境变量（或 `set -a; source .env; set +a` 后再启动）。变量清单见 `.env.example`。

---

## 4. 生产部署与 Passkey 要求

1. **必须 HTTPS**：WebAuthn 只在安全上下文可用（`https://` 域名，或本机 `http://localhost`）。反向代理（Nginx / Caddy / Traefik）终止 TLS 后转发到 Jump 即可。
2. **RP ID 自动推导**：`rpID` 取请求的 Host（去掉端口），请确保对外域名稳定，且与反向代理传递的 `Host` 头一致。更换域名后旧 Passkey 将不再可用，需要管理员在成员管理中为账号重新绑定。
3. **主密钥**：设置 `JUMP_MASTER_KEY`（`openssl rand -base64 32`），否则使用自动生成的 `data/master.key`。丢失主密钥将无法解密已托管的凭据，需要重新录入。
4. **关闭演示模式**：生产强制关闭（`pnpm start` / `NODE_ENV=production`），也可显式设置 `JUMP_DEMO_MODE=0`。数据库为空时开放 `/setup` 创建首个管理员，初始化完成后自动跳转登录。
5. **反向代理**：需要转发 WebSocket（`/ws/desktop/:id`、`/ws/terminal/:id`），适当放宽代理读超时，并保留 `Host` 头。二进制视频帧可能较大，请关闭对 WebSocket 的响应缓冲。
6. **网络出口**：Jump 服务器需要能访问所配置的 RustDesk rendezvous（`public` 模式访问 `rs-ny.rustdesk.com:21116` 与中继 `21117`；`self` 模式访问自建 hbbs / hbbr 端口），以及 SSH / SFTP 目标主机端口。
7. **备份与权限**：定期备份 `data/jump.sqlite3`（及 `-wal`/`-shm`）与主密钥；`JUMP_MASTER_KEY` 建议通过密钥管理注入，不要与数据目录放在同一备份中。以低权限专用用户运行进程，限制 `data/` 权限为 `700`。
8. **就绪检查**：`GET /api/health` 返回 `{ "ok": true }`，可用于负载均衡健康检查；访问日志与异常堆栈输出到 stderr/stdout。

```bash
pnpm build
JUMP_DEMO_MODE=0 JUMP_MASTER_KEY="${JUMP_MASTER_KEY:?请先注入固定主密钥}" \
  JUMP_PUBLIC_ORIGIN="https://jump.example.com" \
  JUMP_TRUST_PROXY=1 JUMP_COOKIE_SECURE=1 \
  NODE_ENV=production PORT=3000 pnpm start
```

---

### Docker Compose 部署

将域名指向已有的 HTTPS 反向代理。模板不包含代理，也不发布 Jump 端口。将代理接入 Compose 默认网络，指定其固定地址为 `172.30.86.2`，或按实际代理地址调整 `JUMP_PROXY_CIDR`。代理转发至 `jump:3000`，覆盖 X-Forwarded-* 头并支持 WebSocket。首次初始化前只允许管理员访问。

```bash
# 仅首次新建部署时执行，已有 .env 时请合并变量
umask 077
cp -n .env.compose.example .env
openssl rand -base64 32
# 将生成的密钥填入 .env 的 JUMP_MASTER_KEY，并填写纯域名 JUMP_DOMAIN
mkdir -p data  # 新部署确保容器 node 用户（UID 1000）可写 ./data
docker compose config --quiet
docker compose up -d --build
docker compose ps
```

通过 `https://你的域名/setup` 注册首个管理员后再开放访问。使用单实例，SQLite 位于宿主机 `./data`。备份前停止 Jump 或使用 SQLite 在线备份。主密钥单独保管，升级和恢复时沿用原密钥。迁移旧实例时需同时迁移数据库及对应主密钥。避免执行会删除卷的 `docker compose down -v`。

模板使用 `172.30.86.0/24`。如与现有网络冲突，同步调整子网、代理固定地址和 `JUMP_PROXY_CIDR`。容器必须能路由到目标资源。

#### Compose 下的 WOL Relay

默认面向原生 Linux Docker Engine。Jump 保持桥接网络，只读挂载专用卷 `wol_socket`。独立的 `wol-relay` 容器使用宿主机网络，不监听 TCP 端口，不挂载数据库或主密钥。两者均以 UID 1000 运行。不要将 Socket 卷挂载给其他服务，能连接它的进程可以请求唤醒任意有效单播 MAC。

- 原生部署留空 `JUMP_WOL_SOCKET` 即沿用 UDP 直发，无需启动 Relay。
- Compose 已指定 Socket。Jump 校验资源授权后从后台读取 MAC，通过 Socket 请求 Relay。只有 Relay 读取广播地址及端口。多网卡宿主机建议在 `.env` 明确填写物理网段广播地址，例如 `192.168.1.0/24` 填 `JUMP_WOL_BROADCAST=192.168.1.255`，端口默认 9。修改后执行 `docker compose up -d --build`。
- `docker compose ps` 应显示两个服务健康。健康检查只验证进程和 Socket，不发送唤醒包。发送失败返回 `502 wol_send_failed`，检查 `docker compose logs wol-relay` 和卷权限。成功仅表示 UDP 已发送，仍需实机验证网卡、BIOS 和 VLAN。Docker Desktop 的虚拟网络不保证物理 LAN 广播可达。
- `pnpm test` 用独立 Relay 进程和本地 UDP 接收器验证魔术包、非法请求拒绝和断线不回退。Linux/macOS 使用 Unix Socket，Windows 使用命名管道。

## 5. 安全模型

- **无密码登录**：只有 Passkey 注册/认证端点，没有密码校验逻辑；登录使用可发现凭据（discoverable credentials）。
- **会话 Cookie**：`HttpOnly` + `SameSite=Lax`（HTTPS 下 `Secure`），数据库仅保存会话哈希；退出或撤销后立即失效。
- **CSRF / 跨站**：所有 `POST/PUT/PATCH/DELETE /api/*` 与 WebSocket 升级校验 `Origin` 与请求 Host / `JUMP_PUBLIC_ORIGIN` 一致，跨站请求被拒绝（`403 csrf_origin_mismatch` / WS 4403）。
- **响应头与错误**：统一发送 CSP、`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`、`Permissions-Policy`；`index.html` 不缓存、带哈希静态资源长期缓存；未预期异常只返回通用 500，不泄露堆栈或内部错误信息，详细错误仅写服务端日志。
- **凭据保险库**：访问密码、SSH 私钥、S3 密钥对 / WebDAV Basic 凭据、数据库密码、网站 Basic 凭据按资源 × 槽位（`desktop` / `shell` / `files` / `storage` / `database` / `website`）以 AES-256-GCM 加密存储；DTO 只返回 `secretSlots.configured` 与更新时间，任何接口都不回传明文。RustDesk 终端/文件传输未单独托管密码时回退使用 `desktop` 槽位。
- **最小权限**：成员看到的资源通道 = 直接授权 ∪ 所属分组授权；成员 DTO 中 `config` 为 `null`，会话描述已脱敏（不含 RustDesk ID、中继地址、Public Key、主机用户名等），`GET /api/resources/:id/sessions` 对成员同样隐藏配置；每个连接入口（REST / WebSocket）在建立任何上游连接前执行通道级校验（`channel_forbidden` / WebSocket 关闭码 4403）。
- **桥接隔离**：RustDesk 桥接在 Jump 进程内完成，浏览器只接收编码视频帧与脱敏状态消息；输入事件严格校验字段与范围后才转发；上游错误不会原样回显。
- **审计**：登录、资源变更、授权、会话发起/结束、文件操作、设置修改均写入只追加的 `audit_logs`；审计详情不包含任何连接密钥。
- **路径安全**：SFTP 限制在资源的 `rootPath` 内；RustDesk 文件传输使用虚拟根路径并拒绝 `..` 逃逸（`403`），跨目录移动返回 `files_move_unsupported`。

---

## 6. 项目结构

```
server/
  app.ts / index.ts / config.ts
  lib/        crypto（AES-GCM / 随机）· db（SQLite）· auth · audit · http · resources · seed
  routes/     auth · people · resources · workspace · connectors
  services/   vault · sessions · terminal（SSH 中继 / RustDesk 终端 / WebSocket）
              files（SFTP 中继 / RustDesk 文件传输路由）· rustdesk-files
              demo-fs · demo-shell
              rustdesk/  proto（protobuf 模式表编解码）· crypto（sodium 封装/KX 派生）
                         wire（BytesCodec 分帧 + 加密链路）· config（地址解析/继承/密码解析）
                         session（ rendezvous / 中继 / 握手 / 登录 / 会话）· desktop（/ws/desktop）
shared/types.ts        前后端共享 DTO 与常量
src/
  pages/      Login · Setup · Invite · Dashboard · Resources · ResourceDetail · Sessions
              Access · Members · Groups · Audit · Settings · Workspace
  components/ AppLayout 相关、ResourceFormModal、ResourceGrantsPanel、DesktopViewerModal、
              DemoDesktop、TerminalPane、FileBrowser、CommandPalette、SecurityModal、ToastHost 等
  lib/        api · auth · meta · labels · format · theme · toast
tests/
  api.test.ts          端到端 API + 协议桥接测试（隔离临时数据目录 + 真实本地端口）
  fake-rustdesk.ts     进程内伪 RustDesk 服务端（hbbs + hbbr + 受控对端）
```

---

## 7. 常用脚本

| 命令 | 作用 |
| --- | --- |
| `pnpm dev` | 同时启动 API（tsx watch）与 Vite 开发服务器 |
| `pnpm dev:api` / `pnpm dev:web` | 单独启动后端 / 前端 |
| `pnpm build` | `vite build` 生成 `dist/` |
| `pnpm start` | 生产模式（`NODE_ENV=production`，演示模式关闭，端口 3000） |
| `pnpm start:demo` | 生产构建 + 演示模式（预览用） |
| `pnpm typecheck` | `vue-tsc --noEmit`，覆盖前端、后端与测试 |
| `pnpm test` | 运行 373 项端到端检查（隔离临时目录，不污染 `data/`） |

### 测试覆盖

`tests/api.test.ts` 使用 Fastify `inject()` 处理 REST 请求，并在 `127.0.0.1` 临时端口上通过 `ws` 客户端测试真实的 WebSocket 桥接；`tests/fake-rustdesk.ts` 在进程内启动伪 hbbs / hbbr 与受控 RustDesk 对端（实现真实的分帧、加密、握手、终端与文件传输状态机）。覆盖：

- 健康检查与元信息、Passkey-only 登录面、CSRF、演示登录、登出与会话失效；
- 资源 CRUD 与校验（仅服务器类型；仅允许 RustDesk / SSH / SFTP；通道可任意组合；`self` 必须有 hbbs；Public Key 必须为 32 字节；旧协议 RDP/Telnet/WebDAV/website 被拒绝）、凭据轮换与零明文泄漏；
- **WOL 远程唤醒**：MAC 校验与规范化、组播/全零拒绝、无 MAC 与无权限拦截、成员视图隐藏 MAC、真实 UDP 魔术包内容校验、审计记录不含 MAC；
- **存储池（S3 / WebDAV）**：演示沙箱下的桶列表、前缀列目录、越界拦截、mkdir / 上传 / 下载 / 重命名 / 删除、成员未授权拦截、端点与协议校验、S3 密钥必填与零明文泄漏、存储池 PATCH 切换协议；
- **数据库（MySQL）**：未授权拦截、结构读取（表 / 列 / 主键）、SQL 命令行（聚合 / GROUP BY / 多语句 / INSERT / UPDATE / DELETE / 非法 SQL / 沙箱语句限制）、可视化编辑器（分页、新增、更新、删除、空值转换、未知字段与缺主键拦截、无主键表只读、表不存在）、资源校验与凭据轮换零明文泄漏；
- **网站（白名单代理）**：白名单校验（必填、格式、通配符、入口域名必须在白名单内）、未授权拦截、HTML/CSS 改写、多种子资源与表单代理、白名单内跨主机 `__xh` 代理、白名单外主机与重定向拦截、同域/跨域重定向改写、Cookie 罐与 Basic 认证注入、POST JSON 透传、会话检查器脱敏与重置、演示站点渲染与 Cookie/Storage 同步、iframe 可嵌入性（不下发 frame 禁用头）；
- 成员范围与逐通道授权、WebSocket 未授权拦截、成员视角配置脱敏（列表/详情/会话描述/WS 文本/错误/审计均不含 ID、地址、公钥、密码）；
- 演示 SFTP 沙箱上传/下载/重命名/删除、演示桌面启动、演示终端；
- **RustDesk 协议桥接**：hbbs 密钥交换与打洞/中继请求、hbbr 配对、sodium 端到端握手、登录密码哈希、TestDelay 回显、图形会话二进制 VP9 帧与鼠标/键盘/滚轮/刷新事件转发、错误密码与公钥不匹配的脱敏错误、RustDesk 终端（zstd 压缩输出、resize）、RustDesk 文件传输（列目录、下载、上传含多分块、同目录重命名、跨目录拒绝、删除文件/目录）；
- **直连模式 / 打洞直连 / 中继回退**：`direct` 模式明文 TCP 直连（桌面/终端/文件，无 rendezvous）、`PunchHoleResponse` 带对端地址时直连打洞成功、打洞地址不可达时自动 `RequestRelay` 中继回退；
- 成员/分组/邀请、系统设置与审计筛选分页、通知与清理。

---

## 8. 已知边界

- **图形会话仅支持 RustDesk**，且仅处理编码视频帧（VP9 / VP8 / AV1 / H.264 / H.265）；H.264/H.265 依赖浏览器硬件解码能力，默认协商 VP9。目标主机若发送原始 RGB/YUV 帧会返回 `unsupported_frame` 提示；音频、剪贴板暂未桥接。
- 未配置 Public Key 时，若自建 hbbs 启用了加密握手会直接报错；若服务器未发送 `KeyExchange`（旧版）则跳过服务器验签，但仍会与主机进行端到端加密。
- `direct` 直连模式为明文 TCP（RustDesk 直连协议本身不做流加密），仅应在可信网络或已通过 HTTPS 访问 Jump 的场景下使用；目标主机需开启 RustDesk「IP 直连」（默认端口 21118），且 Jump 服务器需能直接访问该端口。
- RustDesk 终端与文件传输无界面交互：终端仅转发 stdin/stdout 与窗口行列；文件重命名仅支持同目录；文件上传/下载受 50MB / 256MB 中继上限限制。
- 浏览器必须支持 WebCodecs；不支持时图形会话会给出明确错误提示，终端与文件管理不受影响。
- **网站代理**面向常规 HTML / CSS / JS / JSON 内网站点：响应体缓冲上限 25MB，上游 `3xx` 统一以 `302` 映射回网关；依赖 Service Worker、原生 WebSocket 或硬编码外部域名的复杂站点可能需要额外适配。白名单仅按主机名匹配（不区分端口与路径）。
- **存储池**的 S3 / WebDAV 请求由后端发起，需保证后端到存储端点的网络可达；S3 需具备对象读写与 List 权限（部分兼容服务不支持 ListBuckets 时会回退到配置的默认 Bucket）。
- **网站代理**面向常规 HTML / CSS / JS / JSON 内网站点：响应体缓冲上限 25MB，上游 `3xx` 统一以 `302` 映射回网关；依赖 Service Worker、原生 WebSocket 或硬编码外部域名的复杂站点可能需要额外适配。白名单仅按主机名匹配（不区分端口与路径）。
- **存储池**的 S3 / WebDAV 请求由后端发起，需保证后端到存储端点的网络可达；S3 需具备对象读写与 List 权限（部分兼容服务不支持 ListBuckets 时会回退到配置的默认 Bucket）。
- 演示资源与演示沙箱数据仅用于体验流程，不代表真实主机连通性。
- 测试套件会在 `127.0.0.1` 临时端口启动真实监听，并启动进程内伪 RustDesk 服务；测试结束自动关闭并清理临时数据目录。
- 进程内未实现登录/接口级速率限制，建议在反向代理或网关层对 `/api/auth/*`、`/api/invites/*` 配置合理的限流。
