import { all, get } from '../lib/db.js'

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  lime: '\x1b[38;5;154m',
  sky: '\x1b[38;5;80m',
  gray: '\x1b[38;5;245m',
}

const HELP = `${C.bold}可用命令${C.reset}
  ls [路径]            列出当前目录内容（-l 查看详情）
  cd <路径>            切换目录
  pwd                  显示当前路径
  cat <文件>           查看文件内容
  tail [-n 行数] <文件> 查看文件末尾
  whoami / hostname    当前用户与主机名
  uptime / date        系统运行时间与时间
  df -h / free -h      磁盘与内存占用
  docker ps            查看运行中的容器
  systemctl status <服务>  查看服务状态
  kubectl get pods     查看集群 Pod
  echo <文本>          输出文本
  clear                清屏
  exit                 结束演示会话

${C.gray}这是受控的演示 Shell，不会在真实主机上执行任何命令。${C.reset}`

export interface DemoShellOptions {
  resourceId: string
  hostname: string
  os: string
  username: string
  rootPath: string
  write: (data: string) => void
  exit: () => void
}

export class DemoShell {
  private cwd: string
  private buf = ''
  private history: string[] = []
  private histIdx = -1
  private closed = false

  constructor(private opts: DemoShellOptions) {
    this.cwd = this.normalizePath(opts.rootPath || '/')
  }

  start(): void {
    const { hostname, os, username } = this.opts
    this.opts.write(
      `${C.lime}╭──────────────────────────────────────────────────────────╮${C.reset}\r\n` +
        `${C.lime}│${C.reset}  ${C.bold}Jump 受控演示终端${C.reset} ${C.gray}·${C.reset} ${hostname}\r\n` +
        `${C.lime}│${C.reset}  ${C.gray}${os} · ${username}@${hostname} · 会话已记录${C.reset}\r\n` +
        `${C.lime}╰──────────────────────────────────────────────────────────╯${C.reset}\r\n` +
        `${C.gray}输入 ${C.reset}help${C.gray} 查看可用命令。此会话为演示沙箱，不会连接或修改真实主机。${C.reset}\r\n\r\n`,
    )
    this.prompt()
  }

  private normalizePath(input: string): string {
    const base = input.startsWith('/') ? input : `${this.cwd}/${input}`
    const parts: string[] = []
    for (const seg of base.split('/')) {
      if (!seg || seg === '.') continue
      if (seg === '..') parts.pop()
      else parts.push(seg)
    }
    return '/' + parts.join('/')
  }

  private prompt(): void {
    if (this.closed) return
    const { username, hostname } = this.opts
    const short = this.cwd.length > 24 ? '…' + this.cwd.slice(-22) : this.cwd
    this.opts.write(`\r\n${C.lime}${username}@${hostname}${C.reset}:${C.sky}${short}${C.reset}$ `)
  }

  input(data: string): void {
    if (this.closed) return
    let i = 0
    while (i < data.length) {
      const ch = data[i]
      if (ch === '\x1b' && data[i + 1] === '[') {
        const code = data[i + 2]
        i += 3
        if (code === 'A') {
          if (this.history.length && this.histIdx > 0) {
            this.histIdx--
            this.replaceLine(this.history[this.histIdx])
          } else if (this.history.length && this.histIdx === -1) {
            this.histIdx = this.history.length - 1
            this.replaceLine(this.history[this.histIdx])
          }
        } else if (code === 'B') {
          if (this.histIdx >= 0 && this.histIdx < this.history.length - 1) {
            this.histIdx++
            this.replaceLine(this.history[this.histIdx])
          } else if (this.histIdx >= 0) {
            this.histIdx = -1
            this.replaceLine('')
          }
        }
        continue
      }
      if (ch === '\r' || ch === '\n') {
        i++
        this.opts.write('\r\n')
        const line = this.buf
        this.buf = ''
        this.histIdx = -1
        if (line.trim()) {
          this.history.push(line)
          if (this.history.length > 100) this.history.shift()
        }
        this.execute(line)
        if (!this.closed) this.prompt()
        continue
      }
      if (ch === '\x7f' || ch === '\b') {
        i++
        if (this.buf.length > 0) {
          this.buf = this.buf.slice(0, -1)
          this.opts.write('\b \b')
        }
        continue
      }
      if (ch === '\x03') {
        i++
        this.opts.write('^C')
        this.buf = ''
        this.histIdx = -1
        if (!this.closed) this.prompt()
        continue
      }
      if (ch === '\x0c') {
        i++
        this.buf = ''
        this.opts.write('\x1b[2J\x1b[H')
        this.start()
        return
      }
      if (ch === '\t') {
        i++
        continue
      }
      if (ch >= ' ') {
        i++
        this.buf += ch
        this.opts.write(ch)
      } else {
        i++
      }
    }
  }

  private replaceLine(text: string): void {
    this.opts.write('\r\x1b[K')
    const { username, hostname } = this.opts
    const short = this.cwd.length > 24 ? '…' + this.cwd.slice(-22) : this.cwd
    this.opts.write(`${C.lime}${username}@${hostname}${C.reset}:${C.sky}${short}${C.reset}$ ${text}`)
    this.buf = text
  }

  private fsRow(path: string): any {
    return get<any>('SELECT * FROM demo_fs WHERE resource_id = ? AND path = ?', this.opts.resourceId, path)
  }

  private children(path: string): any[] {
    const prefix = path === '/' ? '/' : path + '/'
    const rows = all<any>('SELECT * FROM demo_fs WHERE resource_id = ? AND path LIKE ?', this.opts.resourceId, prefix + '%')
    return rows
      .filter((r) => r.path !== path && !r.path.slice(prefix.length).includes('/'))
      .sort((a, b) => (a.type === b.type ? a.path.localeCompare(b.path) : a.type === 'dir' ? -1 : 1))
  }

  private fmtSize(n: number): string {
    if (n < 1024) return `${n}B`
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}K`
    return `${(n / 1024 / 1024).toFixed(1)}M`
  }

  private out(text: string): void {
    this.opts.write(text.replace(/\n/g, '\r\n') + '\r\n')
  }

  private execute(raw: string): void {
    const line = raw.trim()
    if (!line) return
    const parts = line.split(/\s+/)
    const cmd = parts[0]
    const args = parts.slice(1)
    const { hostname, username, os } = this.opts
    switch (cmd) {
      case 'help':
      case '?':
        this.out(HELP)
        break
      case 'clear':
        this.opts.write('\x1b[2J\x1b[H')
        break
      case 'exit':
      case 'logout':
        this.out(`${C.gray}演示会话已结束，正在断开…${C.reset}`)
        this.closed = true
        this.opts.exit()
        break
      case 'whoami':
        this.out(username)
        break
      case 'hostname':
        this.out(hostname)
        break
      case 'pwd':
        this.out(this.cwd)
        break
      case 'echo':
        this.out(args.join(' '))
        break
      case 'date':
        this.out(new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) + ' CST')
        break
      case 'uptime':
        this.out(` ${new Date().toLocaleTimeString('en-GB', { hour12: false })} up 42 days,  7:16,  2 users,  load average: 0.42, 0.37, 0.35`)
        break
      case 'ls': {
        const long = args.includes('-l') || args.includes('-la') || args.includes('-al')
        const targetArg = args.find((a) => !a.startsWith('-'))
        const target = this.normalizePath(targetArg || '.')
        const row = this.fsRow(target)
        if (!row) {
          this.out(`ls: cannot access '${targetArg}': No such file or directory`)
          break
        }
        if (row.type === 'file') {
          this.out(targetArg || target)
          break
        }
        const kids = this.children(target)
        if (!kids.length) break
        if (long) {
          this.out(`total ${kids.length * 4}`)
          this.out(`drwxr-xr-x  2 ${username} ${username}  4096 Dec 20 10:12 .`)
          this.out(`drwxr-xr-x  3 root   root    4096 Nov 02 09:31 ..`)
          for (const k of kids) {
            const name = k.path.slice(k.path.lastIndexOf('/') + 1)
            const d = String(new Date(k.modified_at).getDate()).padStart(2, ' ')
            const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][new Date(k.modified_at).getMonth()]
            if (k.type === 'dir') this.out(`drwxr-xr-x  2 ${username} ${username}  4096 ${mon} ${d} 09:12 ${C.sky}${name}/${C.reset}`)
            else this.out(`-rw-r--r--  1 ${username} ${username} ${String(k.size).padStart(6)} ${mon} ${d} 09:12 ${name}`)
          }
        } else {
          this.out(kids.map((k) => (k.type === 'dir' ? `${C.sky}${k.path.slice(k.path.lastIndexOf('/') + 1)}/${C.reset}` : k.path.slice(k.path.lastIndexOf('/') + 1))).join('  '))
        }
        break
      }
      case 'cd': {
        const target = this.normalizePath(args[0] || this.opts.rootPath || '/')
        const row = this.fsRow(target)
        if (!row) this.out(`bash: cd: ${args[0]}: No such file or directory`)
        else if (row.type !== 'dir') this.out(`bash: cd: ${args[0]}: Not a directory`)
        else this.cwd = target
        break
      }
      case 'cat': {
        if (!args[0]) {
          this.out('cat: 缺少文件名')
          break
        }
        const target = this.normalizePath(args[0])
        const row = this.fsRow(target)
        if (!row) this.out(`cat: ${args[0]}: No such file or directory`)
        else if (row.type === 'dir') this.out(`cat: ${args[0]}: Is a directory`)
        else {
          const content = row.content ? Buffer.from(row.content).toString('utf8') : ''
          if (content.includes('\u0000') || content.endsWith('placeholder') || content.endsWith('placeholder file)')) this.out(`${C.gray}[二进制或占位文件，${this.fmtSize(row.size)}]${C.reset}`)
          else this.out(content)
        }
        break
      }
      case 'tail': {
        let n = 10
        let fileArg = ''
        for (let i = 0; i < args.length; i++) {
          if (args[i] === '-n') n = Number(args[++i]) || 10
          else if (!args[i].startsWith('-')) fileArg = args[i]
        }
        if (!fileArg) {
          this.out('tail: 缺少文件名')
          break
        }
        const row = this.fsRow(this.normalizePath(fileArg))
        if (!row || row.type !== 'file') {
          this.out(`tail: cannot open '${fileArg}' for reading: No such file or directory`)
          break
        }
        const lines = Buffer.from(row.content || '').toString('utf8').trimEnd().split('\n')
        this.out(lines.slice(-n).join('\n'))
        break
      }
      case 'df':
        this.out(`Filesystem      Size  Used Avail Use% Mounted on
/dev/nvme0n1p2  238G  121G  105G  54% /
/dev/nvme1n1    1.8T  1.1T  612G  65% /data
tmpfs            32G  1.2G   31G   4% /run`)
        break
      case 'free':
        this.out(`               total        used        free      shared  buff/cache   available
Mem:            64Gi        21Gi        18Gi       412Mi        24Gi        40Gi
Swap:          8.0Gi       1.1Gi       6.9Gi`)
        break
      case 'docker': {
        if (args[0] !== 'ps') {
          this.out(`${C.gray}演示 Shell 仅支持 docker ps${C.reset}`)
          break
        }
        if (hostname.includes('fin-win')) {
          this.out('CONTAINER ID   IMAGE     COMMAND   CREATED   STATUS    PORTS     NAMES')
        } else {
          this.out(`CONTAINER ID   IMAGE                                      STATUS          PORTS                    NAMES
8f2c1a7d3e4b   registry.internal/order-gateway:2.8.4      Up 6 days       0.0.0.0:8443->8443/tcp   gateway
b41e9c02aa17   redis:7.4-alpine                           Up 6 days       6379/tcp                 redis
c7d3f10e5b62   prom/node-exporter:v1.8.2                  Up 12 days      9100/tcp                 node-exporter`)
        }
        break
      }
      case 'systemctl': {
        const svc = args[1] || 'nginx'
        this.out(`${C.green}●${C.reset} ${svc}.service - ${svc === 'nginx' ? 'A high performance web server' : svc + ' service'}
     Loaded: loaded (/lib/systemd/system/${svc}.service; enabled; preset: enabled)
     Active: ${C.green}active (running)${C.reset} since Mon 2026-12-15 03:12:44 CST; 1 week 3 days ago
   Main PID: 1842 (${svc})
      Tasks: 9 (limit: 76892)
     Memory: 48.2M
        CPU: 1.204s
     CGroup: /system.slice/${svc}.service`)
        break
      }
      case 'kubectl': {
        this.out(`NAME                          READY   STATUS      RESTARTS   AGE
order-gateway-7c9f8d6b5-2xk4l  1/1     Running     0          6d
order-gateway-7c9f8d6b5-9vq2m  1/1     Running     0          6d
order-gateway-7c9f8d6b5-hs7n8  1/1     Running     0          2d
order-worker-6b4c7d9f8-q2w5r   1/1     Running     0          6d`)
        break
      }
      case 'uname':
        this.out(os.includes('Windows') ? 'MINGW64_NT-10.0-20348 3.5.4' : `Linux ${hostname} 6.8.0-51-generic #52-Ubuntu SMP PREEMPT_DYNAMIC x86_64 GNU/Linux`)
        break
      case 'ip': {
        if (args[0] === 'a' || args[0] === 'addr') {
          this.out(`1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536
    inet 127.0.0.1/8 scope host lo
2: eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500
    inet 10.24.8.11/24 brd 10.24.8.255 scope global eth0`)
        } else this.out(`${C.gray}用法：ip a${C.reset}`)
        break
      }
      case 'sudo':
        this.out(`${C.yellow}提示：演示终端不会执行真实命令。${C.reset}`)
        break
      case 'vim':
      case 'vi':
      case 'nano':
        this.out(`${C.gray}演示终端不支持交互式编辑器，请使用 cat 查看文件。${C.reset}`)
        break
      default:
        this.out(`${C.red}bash: ${cmd}: command not found${C.reset} ${C.gray}（演示沙箱仅支持 help 中列出的命令）${C.reset}`)
    }
  }
}
