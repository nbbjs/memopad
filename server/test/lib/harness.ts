/**
 * 测试脚手架：起一个**真的**服务进程
 * ------------------------------------------------------------------
 * 为什么不 in-process 直接 import app：
 *   1) index.ts 的顺序本身就是被测对象（adminOnly 必须注册在 app.route 之前），
 *      in-process 复刻一遍等于把被测逻辑重写一遍，测了个寂寞；
 *   2) 插件安装会写数据库、改目录、注册运行时，进程内互不隔离，一个用例能污染下一个；
 *   3) 真进程才能验"文件到底删没删、有没有留下 .staging-"。
 * 代价是每个文件起一次 tsx（约 1 秒），可以接受。
 *
 * 每个服务实例独占一个临时目录（数据 / 附件 / 插件），跑完连目录一起删。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const SERVER_DIR = path.resolve(HERE, '../..')

export type Server = {
  url: string
  /** 这个实例的数据根目录（数据、附件、插件都在下面） */
  root: string
  dataDir: string
  pluginsDir: string
  /** 发请求；cookie 会像浏览器一样自动带上 */
  api: (p: string, init?: RequestInit & { raw?: boolean }) => Promise<ApiRes>
  /** 清掉当前登录态 */
  logout: () => void
  stop: () => Promise<void>
  proc: ChildProcess
}

export type ApiRes = {
  status: number
  headers: Headers
  /** 解析后的 JSON；不是 JSON 就给 text */
  body: any
  text: string
  json: <T = any>() => T
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port
      srv.close(() => resolve(port))
    })
  })
}

export async function startServer(tag = 'test'): Promise<Server> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `memopad-${tag}-`))
  const dataDir = path.join(root, 'data')
  const pluginsDir = path.join(root, 'plugins')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(pluginsDir, { recursive: true })

  const port = await freePort()
  const logFile = path.join(root, 'server.log')
  const out = fs.openSync(logFile, 'a')

  const proc = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      MEMOPAD_DATA: dataDir,
      MEMOPAD_PLUGINS: pluginsDir,
      // 故意指向一个不存在的目录：不加载 web/dist，纯 API，未知路径就是 404
      MEMOPAD_WEB: path.join(root, 'no-web'),
      PORT: String(port),
      NODE_ENV: 'production',
      // 别让测试机上的真实代理/远端配置生效
      HTTP_PROXY: '',
      http_proxy: '',
    },
    stdio: ['ignore', out, out],
  })

  const url = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 30_000
  let ready = false
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) break
    try {
      const r = await fetch(`${url}/api/health`)
      if (r.ok) { ready = true; break }
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 120))
  }
  if (!ready) {
    const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(-3000) : '(无日志)'
    proc.kill('SIGKILL')
    throw new Error(`服务没起来（${url}）\n--- server.log ---\n${log}`)
  }

  // cookie 罐子：按名字存，别写死会话 cookie 的名字（服务端改过名，写死会静默丢登录态）
  const jar = new Map<string, string>()

  async function api(p: string, init: RequestInit & { raw?: boolean } = {}): Promise<ApiRes> {
    const headers = new Headers(init.headers)
    if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '))
    const res = await fetch(url + p, { ...init, headers, redirect: 'manual' })
    const setCookies = (res.headers as any).getSetCookie?.() ?? []
    for (const sc of setCookies as string[]) {
      const pair = sc.split(';')[0]
      const eq = pair.indexOf('=')
      if (eq <= 0) continue
      const name = pair.slice(0, eq).trim()
      const value = pair.slice(eq + 1).trim()
      // 服务端删 cookie 的时候会塞一个空值
      if (!value) jar.delete(name)
      else jar.set(name, value)
    }
    const text = await res.text()
    let body: any = text
    try { body = JSON.parse(text) } catch { /* 非 JSON 原样保留 */ }
    return {
      status: res.status,
      headers: res.headers,
      body,
      text,
      json: <T,>() => body as T,
    }
  }

  async function stop() {
    if (proc.exitCode !== null) return
    proc.kill('SIGTERM')
    const t0 = Date.now()
    while (proc.exitCode === null && Date.now() - t0 < 6000) {
      await new Promise((r) => setTimeout(r, 60))
    }
    if (proc.exitCode === null) proc.kill('SIGKILL')
    try { fs.closeSync(out) } catch { /* ignore */ }
  }

  return {
    url,
    root,
    dataDir,
    pluginsDir,
    api,
    logout: () => { jar.clear() },
    stop,
    proc,
  }
}

/** 便捷：建一条便签，返回对象 */
export async function createNote(s: Server, content = '测试正文', extra: Record<string, any> = {}) {
  const r = await s.api('/api/notes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content, ...extra }),
  })
  if (r.status !== 201) throw new Error(`建便签失败 ${r.status}: ${r.text}`)
  return r.body
}

/** 上传一个附件（Buffer），返回接口响应体 */
export async function uploadAttachment(s: Server, noteId: string, bytes: Buffer, name = 'a.png', type = 'image/png') {
  const fd = new FormData()
  fd.append('file', new Blob([new Uint8Array(bytes)], { type }), name)
  const r = await s.api(`/api/${noteId}/attachments`, { method: 'POST', body: fd })
  return r
}

/** 上传插件 zip（multipart 的 file 字段） */
export async function uploadPlugin(s: Server, zip: Buffer, force = false) {
  const fd = new FormData()
  fd.append('file', new Blob([new Uint8Array(zip)], { type: 'application/zip' }), 'plugin.zip')
  if (force) fd.append('force', '1')
  return s.api('/api/plugins/install', { method: 'POST', body: fd })
}

/** 读一个目录，返回文件名列表（不存在给空数组） */
export function lsDir(dir: string): string[] {
  try { return fs.readdirSync(dir) } catch { return [] }
}

/** 造一段指定长度的伪随机字节（不可压缩，用来测体积上限） */
export function junk(n: number): Buffer {
  const b = Buffer.alloc(n)
  for (let i = 0; i < n; i++) b[i] = (i * 2654435761) % 251
  return b
}
