/**
 * 服务端插件宿主（v0.2）
 * ------------------------------------------------------------------
 * 插件形态：plugins/<id>/manifest.json + server.js（可选）+ ui.js（可选）
 *
 * v0.2 相比 v0.1 增加的"对外能力"：
 *   ctx.http.bytes()      取二进制（图片/文件），落成附件
 *   ctx.crypto            sha256 / hmac / uuid / base64（沙箱里没有 crypto）
 *   ctx.routes            注册公开路由，插件才能对外提供博客、RSS、webhook
 *   ctx.events            监听便签生命周期事件
 *   ctx.cron              定时执行（不依赖沙箱里的 setTimeout）
 *   ctx.types             注册自定义便签类型（bookmark / article …）
 *   ctx.notes.create      现在会正确生成 content_text（v0.1 的坑已修）
 *
 * 生命周期：module.exports = { init(ctx), onCall(ctx, method, args), onEnable?, onDisable? }
 *   init       —— 编译后执行一次，是注册路由/事件/定时器的正确位置
 *   onCall     —— 前端 api.call() 的入口
 *   onEnable/onDisable —— 开关插件时触发（可选）
 *
 * 安全边界：node:vm 不是硬隔离，只防手滑不防恶意。定位是"可信插件"。
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import crypto from 'node:crypto'
import { matchCron, minuteKey, parseCron } from '../lib/cron.js'
import { ATTACH_DIR, DATA_DIR, getDb, runAsOwner } from '../db.js'
import { htmlToText, deriveTitle } from '../lib/text.js'
import { makeThumb } from '../lib/thumbs.js'
import { ensureTag as ensureTagFn, setNoteTags as setNoteTagsFn } from '../routes/tags.js'
import { flagOn } from '../config/flags.js'
import { listUsers } from '../auth/accounts.js'
import { prefixed } from '../lib/gateway.js'

/**
 * 插件目录支持多个（冒号分隔），前者优先：
 *   MEMOPAD_PLUGINS=/app/plugins:/data/plugins
 * 这样内置插件留在镜像里，用户自己加的插件丢 /data/plugins 就行，
 * 不会像 v0.1 那样被一个空目录挂载整个盖掉。
 */
export const PLUGINS_DIR = process.env.MEMOPAD_PLUGINS || path.resolve(process.cwd(), 'plugins')
export const PLUGINS_DIRS = PLUGINS_DIR.split(':').filter(Boolean)

export type PluginManifest = {
  id: string
  name: string
  version: string
  description?: string
  author?: string
  icon?: string
  main?: string
  server?: string
  permissions?: string[]
  httpAllowlist?: string[]
  i18n?: Record<string, string>
  /** 为 true 时插件路由不需要 token 即可访问（安装时会有醒目警告） */
  public?: boolean
  /** 插件设置项声明（v0.20）：设置面板据此自动渲染表单，插件自己不用写界面 */
  settings?: Array<{
    key: string
    label: string
    type: 'text' | 'number' | 'boolean' | 'select' | 'password'
    default?: string | number | boolean
    options?: Array<{ value: string; label: string }>
    hint?: string
  }>
}

export type LoadedPlugin = {
  dir: string
  manifest: PluginManifest
  hasServer: boolean
  hasUI: boolean
  /** 来自镜像内置目录（builtin-plugins）。这类插件卸载不掉，只能关开关停用 */
  builtin: boolean
}

/** 路由处理函数的入参与返回值 */
export type RouteRequest = {
  method: string
  path: string
  params: Record<string, string>
  query: Record<string, string>
  headers: Record<string, string>
  body: any
  raw: string
}
export type RouteResponse =
  | string
  | { status?: number; contentType?: string; headers?: Record<string, string>; body: string }

type RouteDef = { method: 'get' | 'post'; path: string; handler: (req: RouteRequest) => any }
type EventDef = { event: string; fn: (payload: any) => any }
type CronDef = {
  id: string
  every?: number
  daily?: string
  /** 标准 cron 表达式（v0.20）：分 时 日 月 周 */
  expr?: string
  parsed?: any
  fn: () => any
  lastRun: number
  /** 表达式模式下去重用：已经跑过的分钟号 */
  lastMin?: number
}
type NoteTypeDef = { name: string; label: string; icon?: string; pluginId?: string }

type Runtime = {
  plugin: LoadedPlugin
  ctx: any
  handler?: (ctx: any, method: string, args: any) => Promise<any>
  exportsObj?: any
  routes: RouteDef[]
  events: EventDef[]
  crons: CronDef[]
  types: NoteTypeDef[]
  /** 最近日志（v0.20）：排障时最想看的就是「插件到底说了什么」 */
  logs: Array<{ t: string; level: 'info' | 'warn' | 'error'; msg: string }>
}

const runtimes = new Map<string, Runtime>()
/** 插件注册的自定义便签类型：name -> 定义 */
const noteTypes = new Map<string, NoteTypeDef>()

/** 插件拿便签时统一把 meta 从 JSON 字符串还原成对象（v2.3.2） */
function withParsedMeta<T extends { meta?: unknown }>(row: T): T & { meta: Record<string, unknown> } {
  let meta: Record<string, unknown> = {}
  const raw = row.meta
  if (raw && typeof raw === 'object') meta = raw as Record<string, unknown>
  else if (typeof raw === 'string' && raw.trim()) {
    try {
      const v = JSON.parse(raw)
      if (v && typeof v === 'object' && !Array.isArray(v)) meta = v
    } catch { /* 坏 meta 当空对象 */ }
  }
  return { ...row, meta }
}

/* ------------------------------------------------------------------ */
/* 目录扫描与状态                                                       */
/* ------------------------------------------------------------------ */

/** 扫描插件目录，读 manifest；解析失败的插件跳过并记日志 */
/**
 * 扫描结果缓存（v2.3.0）。
 * 原来每个请求都要 readdir + 读 12 个 manifest，而 isEnabled 又被列表接口逐个调用，
 * 等于 O(n²) 读盘。3 秒 TTL 足够：插件装卸都会走 invalidatePluginScan()。
 */
let scanCache: { at: number; list: LoadedPlugin[] } | null = null

export function invalidatePluginScan() {
  scanCache = null
}

export function scanPlugins(): LoadedPlugin[] {
  if (scanCache && Date.now() - scanCache.at < 3000) return scanCache.list
  const list: LoadedPlugin[] = []
  const taken = new Set<string>()
  for (const root of PLUGINS_DIRS) {
    if (!fs.existsSync(root)) continue
    /**
     * 内置 vs 用户装的。
     * 镜像里 MEMOPAD_PLUGINS=/app/plugins:/data/plugins —— 前面是随程序发的，最后一个才是
     * 用户安装区（数据目录下）。开发时指到工程 plugins 目录，也算内置。
     * 原来只认目录名叫 builtin-plugins，结果镜像和开发环境都把自带插件标成第三方，
     * 顺带让"新用户库里内置插件默认开启"这条回落也失效。
     */
    const inBuiltinDir = path.resolve(root) !== path.resolve(DATA_DIR, 'plugins')
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      // 以 . 开头的是内部暂存区（v1.6 安装器的 .staging-* / .old-*），不是插件。
      // 不跳过的话，装到一半的目录也会被当成插件出现在列表里。
      if (entry.name.startsWith('.')) continue
      const dir = path.join(root, entry.name)
      const mf = path.join(dir, 'manifest.json')
      if (!fs.existsSync(mf)) continue
      try {
        const manifest = JSON.parse(fs.readFileSync(mf, 'utf-8')) as PluginManifest
        if (!manifest.id || !manifest.name) throw new Error('manifest 缺少 id 或 name')
        if (!/^[a-z0-9][a-z0-9-]*$/.test(manifest.id)) throw new Error('id 只能是小写字母、数字、连字符')
        // 同名插件前面目录优先，后面目录的不重复加载
        if (taken.has(manifest.id)) {
          console.warn(`[plugin] ${manifest.id} 重复，忽略 ${dir}`)
          continue
        }
        taken.add(manifest.id)
        list.push({
          dir,
          manifest,
          hasServer: fs.existsSync(path.join(dir, manifest.server || 'server.js')),
          hasUI: fs.existsSync(path.join(dir, manifest.main || 'ui.js')),
          builtin: inBuiltinDir,
        })
      } catch (err) {
        console.warn(`[plugin] 跳过 ${entry.name}:`, (err as Error).message)
      }
    }
  }
  list.sort((a, b) => a.manifest.id.localeCompare(b.manifest.id))
  scanCache = { at: Date.now(), list }
  return list
}

export function findPlugin(id: string): LoadedPlugin | undefined {
  return scanPlugins().find((p) => p.manifest.id === id)
}

export function isEnabled(id: string): boolean {
  const row = getDb().prepare('SELECT enabled FROM plugin_state WHERE id = ?').get(id) as
    | { enabled: number }
    | undefined
  if (row) return !!row.enabled
  // 多用户下每人一个库文件，新用户的库里 plugin_state 是空的。
  // 这时内置插件（跟着镜像发出去的）按默认开启处理，第三方装进来的按默认关闭。
  // 不回落的后果：开了多用户后新账号进去一个插件都没有，界面上连「扩展」按钮都不出现。
  return !!findPlugin(id)?.builtin
}

export function setEnabled(id: string, enabled: boolean) {
  getDb()
    .prepare(`
      INSERT INTO plugin_state (id, enabled) VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled
    `)
    .run(id, enabled ? 1 : 0)

  // 开关时给插件一个钩子，方便它清缓存/启动后台任务
  const rt = runtimes.get(id)
  if (rt?.exportsObj) {
    const hook = enabled ? rt.exportsObj.onEnable : rt.exportsObj.onDisable
    if (typeof hook === 'function') {
      Promise.resolve(hook.call(rt.exportsObj, rt.ctx)).catch((e: Error) =>
        console.warn(`[plugin:${id}] ${enabled ? 'onEnable' : 'onDisable'} 失败:`, e.message),
      )
    }
  }
  // 关掉时清掉运行时，避免定时器继续跑
  if (!enabled) stopRuntime(id)
  // 打开时立刻建运行时，插件注册的路由/类型/定时器要马上生效
  if (enabled) void ensureRuntimeFor(id)
}

/** 按 id 激活运行时（幂等）；失败只打日志，不往上抛 */
export async function ensureRuntimeFor(id: string) {
  const plugin = findPlugin(id)
  if (!plugin || !plugin.hasServer || !isEnabled(id)) return null
  try {
    const rt = await ensureRuntime(plugin)
    return rt
  } catch (err) {
    console.warn(`[plugin:${id}] 运行失败:`, (err as Error).message)
    return null
  }
}

/** 把所有"已启用且有服务端"的插件都拉起来（清单接口用，保证 routes/types 是最新的） */
export async function ensureAllEnabled() {
  for (const p of scanPlugins()) {
    if (p.hasServer && isEnabled(p.manifest.id) && !runtimes.has(p.manifest.id)) {
      await ensureRuntimeFor(p.manifest.id)
    }
  }
}

/**
 * 懒创建 plugin_state 行时该给的 enabled 默认值。
 * 坑：以前 setSettings / getRouteToken 插入行时没写 enabled，SQLite 用了表默认的 0，
 * 于是"只是打开过一次插件列表"就把内置插件标成了关闭状态，多用户下新账号直接看不到插件。
 */
function defaultEnabled(id: string): number {
  return findPlugin(id)?.builtin ? 1 : 0
}

export function getSettings(id: string): Record<string, unknown> {
  const row = getDb().prepare('SELECT settings FROM plugin_state WHERE id = ?').get(id) as
    | { settings: string }
    | undefined
  try {
    return row ? JSON.parse(row.settings) : {}
  } catch {
    return {}
  }
}

export function setSettings(id: string, settings: Record<string, unknown>) {
  getDb()
    .prepare(`
      INSERT INTO plugin_state (id, enabled, settings) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET settings = excluded.settings
    `)
    .run(id, defaultEnabled(id), JSON.stringify(settings))
}

/** 插件对外路由的访问令牌：没有就生成一个，随插件清单返回给前端展示 */
export function getRouteToken(id: string): string {
  const db = getDb()
  const row = db.prepare('SELECT token FROM plugin_state WHERE id = ?').get(id) as
    | { token: string | null }
    | undefined
  if (row?.token) return row.token

  const token = crypto.randomBytes(16).toString('hex')
  db.prepare(`
    INSERT INTO plugin_state (id, enabled, token) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET token = COALESCE(plugin_state.token, excluded.token)
  `).run(id, defaultEnabled(id), token)
  return token
}

/** 重置令牌（用户怀疑泄露时用） */
export function rotateRouteToken(id: string): string {
  const token = crypto.randomBytes(16).toString('hex')
  getDb()
    .prepare(`
      INSERT INTO plugin_state (id, token) VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET token = excluded.token
    `)
    .run(id, token)
  return token
}

/* ------------------------------------------------------------------ */
/* 运行时构建                                                          */
/* ------------------------------------------------------------------ */

function compileModule(plugin: LoadedPlugin) {
  const file = path.join(plugin.dir, plugin.manifest.server || 'server.js')
  const source = fs.readFileSync(file, 'utf-8')
  // 极简 CommonJS 外壳：插件写 module.exports = { onCall, init }
  const wrapper = `(function(module, exports){ "use strict";\n${source}\n; return module.exports; })`
  const moduleObj = { exports: {} as any }
  const factory = vm.runInNewContext(wrapper, { console }, { filename: file, timeout: 3000 })
  const exportsObj = factory(moduleObj, moduleObj.exports)
  if (!exportsObj) throw new Error(`插件 ${plugin.manifest.id} 没有导出任何东西`)
  return exportsObj
}

async function ensureRuntime(plugin: LoadedPlugin): Promise<Runtime> {
  const cached = runtimes.get(plugin.manifest.id)
  if (cached) return cached

  const rt: Runtime = {
    plugin,
    ctx: null,
    routes: [],
    events: [],
    crons: [],
    types: [],
    logs: [],
  }

  rt.logs = warmLogs(plugin.manifest.id)
  rt.ctx = buildContext(plugin, rt)

  const exportsObj = compileModule(plugin)
  rt.exportsObj = exportsObj

  const handler = exportsObj.onCall || exportsObj.default
  if (typeof handler === 'function') {
    rt.handler = async (ctx, method, args) => handler.call(exportsObj, ctx, method, args)
  }

  // init 是注册路由/事件/定时器/自定义类型的地方
  if (typeof exportsObj.init === 'function') {
    try {
      await exportsObj.init(rt.ctx)
    } catch (err) {
      console.error(`[plugin:${plugin.manifest.id}] init 失败:`, (err as Error).message)
    }
  }

  runtimes.set(plugin.manifest.id, rt)
  return rt
}

/** 停止运行时：清定时器、注销类型与路由 */
function stopRuntime(id: string) {
  const rt = runtimes.get(id)
  if (!rt) return
  for (const t of rt.types) noteTypes.delete(t.name)
  runtimes.delete(id)
}

/**
 * 停掉某个插件的运行时（v1.6 安装器用）
 * 安装 / 卸载 / 换版本时，磁盘上的文件已经换了或没了，必须先把运行时拆掉，
 * 否则它还握着旧模块的 exportsObj、定时器和路由。
 */
export function stopRuntimeFor(id: string) {
  stopRuntime(id)
}

/**
 * 重建运行时（v1.6）
 * 只 stop 不 reload 的话，插件要等进程重启、或用户在设置里手动关再开才生效，
 * 那"装完立刻能用"就是空话。
 */
export function reloadPlugin(id: string, enabled: boolean) {
  stopRuntime(id)
  if (enabled) void ensureRuntimeFor(id)
}

/**
 * 恢复备份之后（v0.22）
 * ------------------------------------------------------------------
 * 恢复是在**进程不重启**的前提下换掉整个库，这会带来两个真实问题：
 *   1) 插件 ctx 里缓存的东西（便签 id 列表、计数器）全部过期；
 *   2) 插件的路由/定时器还挂在旧运行时上，它们不会因为库变了而失效，但语义已经不对。
 * 所以这里做两件事：先让插件知道"库换了"（onRestore），再整体重建运行时（重新 init）。
 * 顺序不能反：先回调再重建，插件才能在 onRestore 里做清理；
 * 反过来就是刚清理完又被 init 覆盖。
 */
export type RestoreInfo = {
  mode: 'replace' | 'merge'
  inserted: number
  skipped: number
  tagsAdded: number
  attachments: number
  preBackup: string
}

export async function notifyRestore(info: RestoreInfo) {
  // 1) 回调：给每个在线插件一次"库变了"的机会
  for (const [, rt] of [...runtimes]) {
    const fn = rt.exportsObj?.onRestore
    if (typeof fn !== 'function') continue
    try {
      await fn.call(rt.exportsObj, rt.ctx, info)
      pushLog(rt, 'info', `已处理恢复（${info.mode === 'replace' ? '覆盖' : '合并'}，写入 ${info.inserted} 条）`)
    } catch (err) {
      pushLog(rt, 'error', `onRestore 失败：${(err as Error).message}`)
    }
  }

  // 2) 重建：重新 init，让路由/定时器/自定义类型挂到新上下文上
  const ids = [...runtimes.keys()]
  for (const id of ids) stopRuntime(id)
  for (const id of ids) {
    if (!isEnabled(id)) continue
    await ensureRuntimeFor(id)
    const rt = runtimes.get(id)
    if (rt) pushLog(rt, 'info', '恢复后已重新加载')
  }

  // 3) 广播事件：新运行时挂上之后才发，否则监听器收不到
  emitEvent('restore.applied', info)
}

/** 启动时预热所有已启用插件：定时器和事件监听必须在这里挂上 */
export async function bootPlugins() {
  // 首次见到的插件默认启用：装完就能用，别让人对着空列表找开关
  const seen = new Set(
    (getDb().prepare('SELECT id FROM plugin_state').all() as { id: string }[]).map((r) => r.id),
  )
  for (const p of scanPlugins()) {
    if (!seen.has(p.manifest.id)) setEnabled(p.manifest.id, true)
  }

  const list = scanPlugins().filter((p) => p.hasServer && isEnabled(p.manifest.id))
  for (const p of list) {
    try {
      await ensureRuntimeFor(p.manifest.id)
      const rt = runtimes.get(p.manifest.id)
      console.log(
        `[plugin] 已载入 ${p.manifest.id}：路由 ${rt?.routes.length ?? 0}，` +
          `事件 ${rt?.events.length ?? 0}，定时 ${rt?.crons.length ?? 0}，类型 ${rt?.types.length ?? 0}`,
      )
    } catch (err) {
      console.warn(`[plugin] ${p.manifest.id} 载入失败:`, (err as Error).message)
    }
  }
}

/* ------------------------------------------------------------------ */
/* 上下文（能力注入）                                                   */
/* ------------------------------------------------------------------ */

const MAX_BYTES_SIZE = 8 * 1024 * 1024 // 单个二进制 8MB 上限

function buildContext(plugin: LoadedPlugin, rt: Runtime) {
  const perms = new Set(plugin.manifest.permissions || [])
  // 插件在启动时就构建上下文，但请求可能来自不同用户（v0.8 一人一库）。
  // 所以这里不能把库句柄焊死，改成每次属性访问都解析"当前身份"的库。
  // 方法要 bind 到真实的库对象上，否则 better-sqlite3 内部 this 会指向代理。
  const db: any = new Proxy({}, {
    get: (_t, prop) => {
      const real: any = getDb()
      const v = real[prop]
      return typeof v === 'function' ? v.bind(real) : v
    },
  })
  const pluginId = plugin.manifest.id

  const need = (p: string) => {
    if (!perms.has(p)) throw new Error(`插件 ${pluginId} 未声明 ${p} 权限`)
  }

  const assertAllowlist = (url: string) => {
    const allow = plugin.manifest.httpAllowlist || []
    if (allow.length === 0) throw new Error(`插件 ${pluginId} 未配置 httpAllowlist，拒绝出网`)
    if (!allow.some((prefix) => url.startsWith(prefix))) {
      throw new Error(`目标地址不在白名单: ${url}`)
    }
  }

  const ctx: any = {
    plugin: { id: pluginId, version: plugin.manifest.version },

    /**
     * v0.9：以某个用户的身份执行一段代码。
     * 定时任务没有"当前用户"，原来只能看主库；有了这个，就能在 cron 里按用户遍历：
     *   for (const u of ctx.users()) await ctx.asUser(u.id, () => ctx.notes.list())
     * 注意：跨用户读别人数据在内核里仍然没有入口，这里只是"换个人来当自己"。
     */
    asUser: (userId: string, fn: () => unknown) => runAsOwner(String(userId), fn),

    /** 用户清单（需要声明 "users" 权限）：定时任务按用户遍历时用来拿 id */
    users: {
      list: () => {
        need('users')
        return listUsers().map((u) => ({ id: u.id, username: u.username, role: u.role }))
      },
    },
    /**
     * 日志（v0.20）：同时写 stdout 和插件自己的环形缓冲。
     * 用法：ctx.log('导入完成 12 条') 或 ctx.log('远端超时', 'warn')
     * 为什么两处都写：stdout 给 `docker logs` 看，缓冲给设置页看（不需要 SSH）。
     */
    log: (msg: any, level: 'info' | 'warn' | 'error' = 'info') => {
      const text = typeof msg === 'string' ? msg : JSON.stringify(msg)
      if (level === 'error') console.error(`[plugin:${pluginId}]`, text)
      else if (level === 'warn') console.warn(`[plugin:${pluginId}]`, text)
      else console.log(`[plugin:${pluginId}]`, text)
      pushLog(rt, level, text)
      return true
    },

    // 设置动态读取，用户改完立刻生效，不用重建运行时
    get settings() {
      return getSettings(pluginId)
    },

    // —— 时间 ——
    now: () => new Date().toISOString(),
    time: {
      now: () => new Date().toISOString(),
      timestamp: () => Date.now(),
      timezone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
      format: (date: string | number | Date = new Date(), locale = 'zh-CN', options: Intl.DateTimeFormatOptions = {}) =>
        new Intl.DateTimeFormat(locale, options).format(new Date(date)),
    },

    // —— 存储：键值对，按插件隔离 ——
    storage: {
      get: (key: string, fallback: any = null) => {
        need('storage')
        const row = db
          .prepare('SELECT value FROM plugin_kv WHERE plugin_id = ? AND key = ?')
          .get(pluginId, String(key)) as { value: string } | undefined
        if (!row) return fallback
        try {
          return JSON.parse(row.value)
        } catch {
          return row.value // 手工写进库的脏数据也别炸
        }
      },
      set: (key: string, value: unknown) => {
        need('storage')
        db.prepare(`
          INSERT INTO plugin_kv (plugin_id, key, value) VALUES (?, ?, ?)
          ON CONFLICT(plugin_id, key) DO UPDATE SET value = excluded.value
        `).run(pluginId, key, JSON.stringify(value))
        return true
      },
      delete: (key: string) => {
        need('storage')
        db.prepare('DELETE FROM plugin_kv WHERE plugin_id = ? AND key = ?').run(pluginId, key)
        return true
      },
      /** 清空本插件的全部键（卸载前清理用） */
      clear: () => {
        need('storage')
        db.prepare('DELETE FROM plugin_kv WHERE plugin_id = ?').run(pluginId)
        return true
      },
      /** 列出本插件的所有键（调试与导出用） */
      keys: () => {
        need('storage')
        return db
          .prepare('SELECT key FROM plugin_kv WHERE plugin_id = ? ORDER BY key')
          .all(pluginId)
          .map((r: any) => r.key)
      },
    },

    // —— 网络：文本 + 二进制 ——
    http: {
      fetch: async (url: string, init: RequestInit = {}) => {
        need('http')
        assertAllowlist(url)
        const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) })
        const text = await res.text()
        return { ok: res.ok, status: res.status, headers: Object.fromEntries(res.headers), text }
      },
      json: async (url: string, init: RequestInit = {}) => {
        need('http')
        assertAllowlist(url)
        const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) })
        return { ok: res.ok, status: res.status, data: await res.json().catch(() => null) }
      },
      /**
       * 二进制下载：返回 base64 与可直接用于 <img src> 的 dataUrl。
       * 为什么要有：图片、favicon、PDF 这类东西用 text() 拿会全烂掉。
       */
      bytes: async (url: string, init: RequestInit = {}) => {
        need('http')
        assertAllowlist(url)
        const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) })
        if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`)
        const len = Number(res.headers.get('content-length') || 0)
        if (len > MAX_BYTES_SIZE) throw new Error(`文件过大（${len} 字节），上限 8MB`)
        const buf = Buffer.from(await res.arrayBuffer())
        if (buf.length > MAX_BYTES_SIZE) throw new Error('文件过大，上限 8MB')
        const contentType = res.headers.get('content-type') || 'application/octet-stream'
        const base64 = buf.toString('base64')
        return {
          ok: true,
          status: res.status,
          contentType,
          size: buf.length,
          base64,
          dataUrl: `data:${contentType};base64,${base64}`,
        }
      },
    },

    // —— 加密与编码：沙箱里没有 crypto，这是唯一入口 ——
    crypto: {
      sha256: (input: string, encoding: 'hex' | 'base64' = 'hex') =>
        crypto.createHash('sha256').update(input).digest(encoding),
      hmacSha256: (secret: string, input: string, encoding: 'hex' | 'base64' = 'hex') =>
        crypto.createHmac('sha256', secret).update(input).digest(encoding),
      randomUUID: () => crypto.randomUUID(),
      randomToken: (bytes = 16) => crypto.randomBytes(bytes).toString('hex'),
      base64: {
        encode: (s: string) => Buffer.from(s).toString('base64'),
        decode: (s: string) => Buffer.from(s, 'base64').toString('utf-8'),
      },
      /** 常量时间比较，做签名校验用 */
      timingSafeEqual: (a: string, b: string) => {
        const ba = Buffer.from(a)
        const bb = Buffer.from(b)
        return ba.length === bb.length && crypto.timingSafeEqual(ba, bb)
      },
    },

    // —— 插件文件：图片、备份、导出包 ——
    files: {
      /**
       * 保存文件。data 支持 base64 字符串 / dataURL / Buffer
       * 返回 { id, url, size, mime }
       */
      save: (input: { name: string; data: string | Buffer; mime?: string; noteId?: string | null }) => {
        need('files')
        let buf: Buffer
        const raw = input.data as any
        if (typeof raw === 'string') {
          const b64 = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw
          buf = Buffer.from(b64, 'base64')
        } else {
          buf = Buffer.from(raw)
        }
        if (buf.length > MAX_BYTES_SIZE) throw new Error('文件超过 8MB 上限')
        const id = crypto.randomUUID()
        const ext = path.extname(input.name || '').slice(1).toLowerCase() || 'bin'
        const stored = `${id}.${ext}`
        fs.writeFileSync(path.join(ATTACH_DIR, stored), buf)
        const mime = input.mime || 'application/octet-stream'
        db.prepare(`
          INSERT INTO plugin_files (id, plugin_id, note_id, filename, mime, size, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(id, pluginId, input.noteId ?? null, input.name || stored, mime, buf.length, new Date().toISOString())
        return { id, url: prefixed(`/files/p/${id}`), size: buf.length, mime, rawUrl: `/files/p/${id}` }
      },
      /**
       * 写进"便签附件"（v0.12）
       * ------------------------------------------------------------------
       * files.save 存的是插件自己的文件（plugin_files，只有插件能取）。
       * 但导入插件需要的是"便签正文里能显示的图"——那必须是 attachments 表里的记录，
       * 正文才认 /api/files/<filename> 这个地址。
       *
       *   const { url } = ctx.files.attach({ noteId, data: base64, mime: 'image/png' })
       *
       * 文件名由内核生成（uuid + 扩展名），插件不能指定路径。
       */
      attach: (input: { noteId: string; data: string | Buffer | Uint8Array; mime?: string; name?: string }) => {
        need('files')
        const exists = db.prepare('SELECT 1 FROM notes WHERE id = ?').get(input.noteId)
        if (!exists) throw new Error('noteId 不存在')
        const rawAny = input.data as any
        let buf: Buffer
        if (typeof rawAny === 'string') {
          const b64 = rawAny.startsWith('data:') ? rawAny.slice(rawAny.indexOf(',') + 1) : rawAny
          buf = Buffer.from(b64, 'base64')
        } else {
          buf = Buffer.from(rawAny)
        }
        if (buf.length === 0) throw new Error('空文件')
        if (buf.length > 20 * 1024 * 1024) throw new Error('文件超过 20MB')
        const mime = input.mime || 'application/octet-stream'
        const byMime: Record<string, string> = {
          'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
          'application/pdf': 'pdf', 'text/markdown': 'md', 'text/plain': 'txt',
        }
        const ext = byMime[mime] || path.extname(input.name || '').slice(1).toLowerCase() || 'bin'
        const id = crypto.randomUUID()
        const filename = `${id}.${ext}`
        fs.writeFileSync(path.join(ATTACH_DIR, filename), buf)
        db.prepare(
          'INSERT INTO attachments (id, note_id, filename, mime, size, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(id, input.noteId, filename, mime, buf.length, new Date().toISOString())
        // 顺手补缩略图（v2.1.2）：以前只有界面后台上传和启动回填会生成，
        // 插件批量导入的图只能等下次重启，期间卡片直接拉原图（一张几百 KB ~ 几 MB）。
        // 同步返回不变，异步补；失败/无 sharp 就沉默，卡片回落原图。
        void makeThumb(filename, mime)
          .then((thumb) => {
            if (thumb) db.prepare('UPDATE attachments SET thumb = ? WHERE id = ?').run(thumb, id)
          })
          .catch(() => {})
        return { filename, url: prefixed(`/api/files/${filename}`), mime, size: buf.length }
      },

      /** 读回文件：{ meta, base64, dataUrl } */
      get: (id: string) => {
        need('files')
        const row = db
          .prepare('SELECT * FROM plugin_files WHERE id = ? AND plugin_id = ?')
          .get(id, pluginId) as any
        if (!row) return null
        const stored = fs.readdirSync(ATTACH_DIR).find((f) => f.startsWith(row.id + '.'))
        if (!stored) return null
        const buf = fs.readFileSync(path.join(ATTACH_DIR, stored))
        return {
          meta: { id: row.id, name: row.filename, mime: row.mime, size: row.size, createdAt: row.created_at },
          base64: buf.toString('base64'),
          dataUrl: `data:${row.mime};base64,${buf.toString('base64')}`,
        }
      },
      list: (opts: { noteId?: string; limit?: number } = {}) => {
        need('files')
        const limit = Math.min(Number(opts.limit) || 200, 1000)
        const rows = opts.noteId
          ? db
              .prepare('SELECT * FROM plugin_files WHERE plugin_id = ? AND note_id = ? ORDER BY created_at DESC LIMIT ?')
              .all(pluginId, opts.noteId, limit)
          : db
              .prepare('SELECT * FROM plugin_files WHERE plugin_id = ? ORDER BY created_at DESC LIMIT ?')
              .all(pluginId, limit)
        return (rows as any[]).map((r) => ({
          id: r.id,
          name: r.filename,
          mime: r.mime,
          size: r.size,
          noteId: r.note_id,
          createdAt: r.created_at,
          url: `/files/p/${r.id}`,
        }))
      },
      remove: (id: string) => {
        need('files')
        const row = db
          .prepare('SELECT id FROM plugin_files WHERE id = ? AND plugin_id = ?')
          .get(id, pluginId)
        if (!row) return false
        for (const f of fs.readdirSync(ATTACH_DIR)) {
          if (f.startsWith(id + '.')) {
            try {
              fs.unlinkSync(path.join(ATTACH_DIR, f))
            } catch {
              /* 文件已不在就算了 */
            }
          }
        }
        db.prepare('DELETE FROM plugin_files WHERE id = ?').run(id)
        return true
      },
      url: (id: string) => `/files/p/${id}`,
    },

    // —— 全文检索：把内核的 FTS5 直接借给插件用 ——
    search: {
      /**
       * 全文检索。注意 trigram 分词器要求 >=3 个字符，
       * 所以两字词（"电费""文章"）走 FTS 会 0 结果，这里自动降级成 LIKE。
       */
      query: (q: string, opts: { limit?: number; type?: string } = {}) => {
        need('search')
        const limit = Math.min(Number(opts.limit) || 30, 200)
        const term = String(q || '').trim()
        if (!term) return []

        const byLike = () => {
          const like = `%${term.replace(/[%_]/g, '')}%`
          return opts.type
            ? db.prepare(`
                SELECT * FROM notes WHERE deleted_at IS NULL AND type = ?
                AND (title LIKE ? OR content_text LIKE ?) ORDER BY updated_at DESC LIMIT ?
              `).all(opts.type, like, like, limit)
            : db.prepare(`
                SELECT * FROM notes WHERE deleted_at IS NULL
                AND (title LIKE ? OR content_text LIKE ?) ORDER BY updated_at DESC LIMIT ?
              `).all(like, like, limit)
        }

        // 两字词直接走 LIKE，省一次必然落空的 FTS
        if ([...term].length < 3) return byLike()

        try {
          const rows = (opts.type
            ? db.prepare(`
                SELECT n.* FROM notes_fts f JOIN notes n ON n.rowid = f.rowid
                WHERE notes_fts MATCH ? AND n.deleted_at IS NULL AND n.type = ?
                ORDER BY rank LIMIT ?
              `).all(term, opts.type, limit)
            : db.prepare(`
                SELECT n.* FROM notes_fts f JOIN notes n ON n.rowid = f.rowid
                WHERE notes_fts MATCH ? AND n.deleted_at IS NULL
                ORDER BY rank LIMIT ?
              `).all(term, limit)) as any[]
          // FTS 没命中（可能是分词导致的）也别让插件拿空结果
          return rows.length ? rows : byLike()
        } catch {
          return byLike()
        }
      },
    },

    // —— 标签（v0.7）：v0.5 时就该透出来，压到现在是因为一直没有插件真需要 ——
    tags: {
      list: () => {
        need('notes')
        return db
          .prepare(
            `SELECT t.id, t.name, t.color,
                    (SELECT COUNT(*) FROM note_tags nt JOIN notes n ON n.id = nt.note_id
                      WHERE nt.tag_id = t.id AND n.deleted_at IS NULL) AS count
               FROM tags t
              ORDER BY count DESC, t.name COLLATE NOCASE`,
          )
          .all()
      },
      ensure: (name: string) => {
        need('notes')
        return ensureTagFn(String(name || '').trim().slice(0, 24))
      },
      /** 覆盖式设置某条便签的标签，返回最终生效的标签名数组 */
      set: (noteId: string, names: string[]) => {
        need('notes')
        return setNoteTagsFn(noteId, Array.isArray(names) ? names : [])
      },
      byNote: (noteId: string) => {
        need('notes')
        const rows = db
          .prepare('SELECT t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = ? ORDER BY t.name COLLATE NOCASE')
          .all(noteId) as Array<{ name: string }>
        return rows.map((r) => r.name)
      },
      merge: (fromId: string, intoId: string) => {
        need('notes')
        // 和 HTTP 接口走同一套逻辑：先搬绑定（OR IGNORE 去重），再删源标签
        let moved = 0
        db.transaction(() => {
          moved = db
            .prepare('INSERT OR IGNORE INTO note_tags (note_id, tag_id) SELECT note_id, ? FROM note_tags WHERE tag_id = ?')
            .run(intoId, fromId).changes
          db.prepare('DELETE FROM tags WHERE id = ?').run(fromId)
        })()
        return moved
      },
    },

    // —— 批量操作（v0.7，默认关闭的实验能力）——
    batch: {
      update: (opts: { ids?: string[]; tag?: string; action: string; color?: string }) => {
        need('notes')
        if (!flagOn('pluginBatch')) throw new Error('插件批量能力未开启（设置 → 高级功能 → 插件批量能力）')
        const ids = Array.isArray(opts.ids) ? opts.ids : []
        let targets = ids
        if (!targets.length && opts.tag) {
          targets = (db
            .prepare(
              `SELECT n.id FROM notes n WHERE n.deleted_at IS NULL
                 AND n.id IN (SELECT nt.note_id FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
                               WHERE t.name = ? COLLATE NOCASE)`,
            )
            .all(opts.tag) as Array<{ id: string }>).map((r) => r.id)
        }
        if (!targets.length) return 0
        const ts = new Date().toISOString()
        const action = opts.action
        const stmt =
          action === 'archive' ? db.prepare('UPDATE notes SET archived = 1, updated_at = ? WHERE id = ?') :
          action === 'unarchive' ? db.prepare('UPDATE notes SET archived = 0, updated_at = ? WHERE id = ?') :
          action === 'trash' ? db.prepare('UPDATE notes SET deleted_at = ?, updated_at = ? WHERE id = ?') :
          action === 'restore' ? db.prepare('UPDATE notes SET deleted_at = NULL, updated_at = ? WHERE id = ?') :
          action === 'color' ? db.prepare('UPDATE notes SET color = ?, updated_at = ? WHERE id = ?') :
          null
        if (!stmt) throw new Error(`未知批量动作: ${action}`)
        let affected = 0
        db.transaction(() => {
          for (const id of targets) {
            affected += (action === 'trash' ? stmt.run(ts, ts, id)
              : action === 'color' ? stmt.run(opts.color || 'default', ts, id)
              : stmt.run(ts, id)).changes
          }
        })()
        return affected
      },
    },

    // —— 便签 ——
    notes: {
      /**
       * v2.3.2：meta 一律给对象。
       * 库里 meta 是 JSON 字符串，原样吐出去坑过插件 —— 导航插件取 meta.url
       * 得到 undefined，卡片 href 成了空串，表现就是"书签点了毫无反应"。
       */
      list: (opts: { type?: string; limit?: number } = {}) => {
        need('notes')
        const limit = Math.min(Number(opts.limit) || 200, 2000)
        const rows = opts.type
          ? db
              .prepare(`SELECT * FROM notes WHERE deleted_at IS NULL AND type = ? ORDER BY updated_at DESC LIMIT ?`)
              .all(opts.type, limit)
          : db
              .prepare(`SELECT * FROM notes WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT ?`)
              .all(limit)
        return rows.map(withParsedMeta)
      },
      get: (id: string) => {
        need('notes')
        const row = db.prepare('SELECT * FROM notes WHERE id = ?').get(id)
        return row ? withParsedMeta(row) : null
      },
      /** v0.2 起会正确生成 content_text 与标题，不再出现"导入后搜不到" */
      create: (input: { title?: string; content?: string; color?: string; type?: string; meta?: any }) => {
        need('notes')
        const id = crypto.randomUUID()
        const ts = new Date().toISOString()
        const contentText = htmlToText(input.content || '')
        const title = deriveTitle(input.title || '', contentText)
        const type = input.type || 'note'
        if (!noteTypes.has(type) && type !== 'note') {
          throw new Error(`未知便签类型: ${type}（插件需先在 init 里 ctx.types.register）`)
        }
        db.prepare(`
          INSERT INTO notes (id, title, content, content_text, color, created_at, updated_at, type, meta)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, title, input.content || '', contentText, input.color || 'default', ts, ts, type, JSON.stringify(input.meta || {}))
        return id
      },
      update: (id: string, patch: { content?: string; title?: string; meta?: any }) => {
        need('notes')
        const row = db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as any
        if (!row) throw new Error('便签不存在')
        const content = patch.content ?? row.content
        const contentText = patch.content !== undefined ? htmlToText(content) : row.content_text
        const title = patch.title ?? deriveTitle(row.title, contentText)
        const meta = patch.meta !== undefined ? JSON.stringify(patch.meta) : row.meta
        db.prepare('UPDATE notes SET title = ?, content = ?, content_text = ?, meta = ?, updated_at = ? WHERE id = ?')
          .run(title, content, contentText, meta, new Date().toISOString(), id)
        emitEvent('note.updated', { id, pluginId })
        return true
      },
      /** 全文检索，返回 JS 级过滤后的结果（插件的"找相关内容"能力） */
      search: (q: string, limit = 50) => {
        need('notes')
        const like = `%${q.replace(/[%_]/g, '')}%`
        return db.prepare(`
          SELECT * FROM notes
          WHERE deleted_at IS NULL AND (title LIKE ? OR content_text LIKE ?)
          ORDER BY updated_at DESC LIMIT ?
        `).all(like, like, Math.min(limit, 200))
      },
    },

    // —— 自定义便签类型 ——
    types: {
      register: (def: { name: string; label: string; icon?: string }) => {
        if (!/^[a-z][a-z0-9-]{1,31}$/.test(def.name)) throw new Error('类型名只能用小写字母、数字、连字符')
        if (def.name === 'note') throw new Error('note 是内置类型，不能覆盖')
        noteTypes.set(def.name, { ...def, pluginId })
        rt.types.push({ ...def })
        return true
      },
      list: () => [...noteTypes.values()],
    },

    // —— 对外路由：博客、RSS、webhook 的入口 ——
    routes: {
      get: (routePath: string, handler: (req: RouteRequest) => any) => {
        need('routes')
        rt.routes.push({ method: 'get', path: normalizeRoute(routePath), handler })
        return true
      },
      post: (routePath: string, handler: (req: RouteRequest) => any) => {
        need('routes')
        rt.routes.push({ method: 'post', path: normalizeRoute(routePath), handler })
        return true
      },
      /** 插件自己拼出来的对外地址（相对当前站点） */
      url: (sub = '') => `/x/${pluginId}${sub.startsWith('/') ? sub : '/' + sub}`,
    },

    // —— 事件：监听便签变化 ——
    events: {
      on: (event: string, fn: (payload: any) => any) => {
        rt.events.push({ event, fn })
        return true
      },
    },

    // —— 定时任务 ——
    cron: {
      /** 每 n 秒执行一次（最小 5 秒，防止写错把 CPU 打满） */
      every: (seconds: number, fn: () => any, id = `every-${seconds}s`) => {
        rt.crons.push({ id, every: Math.max(5, Number(seconds) || 5), fn, lastRun: 0 })
        return true
      },
      /** 每天某个时刻执行，格式 "HH:MM"（按服务器时区） */
      daily: (hhmm: string, fn: () => any, id = `daily-${hhmm}`) => {
        if (!/^\d{1,2}:\d{2}$/.test(hhmm)) throw new Error('daily 格式必须是 HH:MM')
        rt.crons.push({ id, daily: hhmm, fn, lastRun: 0 })
        return true
      },
      /**
       * 标准 cron 表达式（v0.20）：分 时 日 月 周。
       * 比如 "0 9 * * 1" = 每周一 9:00。注册时就校验，写错了立刻抛错，
       * 而不是等到半夜发现任务没跑。
       */
      expr: (expression: string, fn: () => any, id = `cron-${expression}`) => {
        const parsed = parseCron(expression)
        rt.crons.push({ id, expr: expression, parsed, fn, lastRun: 0, lastMin: 0 })
        return true
      },
      list: () => rt.crons.map((c) => ({
        id: c.id, every: c.every, daily: c.daily, expr: c.expr,
      })),
    },
  }

  return ctx
}

/** 环形日志：每个插件留最近 200 条，内存占用可忽略 */
const LOG_MAX = 200
const LOG_DIR = path.join(DATA_DIR, 'plugin-logs')
/** 单个插件日志文件的上限；超了就从中间截断，保留后半（最近的更重要） */
const LOG_FILE_MAX = 512 * 1024

export function pushLog(rt: Runtime, level: 'info' | 'warn' | 'error', msg: string) {
  const line = { t: new Date().toISOString(), level, msg: String(msg).slice(0, 2000) }
  rt.logs.push(line)
  if (rt.logs.length > LOG_MAX) rt.logs.splice(0, rt.logs.length - LOG_MAX)

  // v0.22：落盘。为什么一定要落盘——重启后内存环形就空了，
  // 而"昨天半夜那个定时任务到底报了什么错"恰恰是最需要看的时候。
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    const file = path.join(LOG_DIR, `${rt.plugin.manifest.id}.log`)
    fs.appendFileSync(file, JSON.stringify(line) + '\n')
    const st = fs.statSync(file)
    if (st.size > LOG_FILE_MAX) {
      const buf = fs.readFileSync(file, 'utf-8')
      const half = buf.slice(Math.floor(buf.length / 2))
      // 从第一个换行之后开始，避免留下半行 JSON
      const cut = half.indexOf('\n')
      fs.writeFileSync(file, cut >= 0 ? half.slice(cut + 1) : half)
    }
  } catch {
    /* 日志落盘失败不能影响插件本身 */
  }
}

/** 启动时把日志文件的尾巴捞回内存，重启后"最近日志"不是空的 */
export function warmLogs(pluginId: string): Runtime['logs'] {
  const file = path.join(LOG_DIR, `${pluginId}.log`)
  if (!fs.existsSync(file)) return []
  try {
    const lines = fs.readFileSync(file, 'utf-8').trim().split('\n').slice(-LOG_MAX)
    const out: Runtime['logs'] = []
    for (const l of lines) {
      try {
        const o = JSON.parse(l)
        if (o && o.t && o.level) out.push({ t: String(o.t), level: o.level, msg: String(o.msg || '') })
      } catch {
        /* 半行/损坏行直接跳过 */
      }
    }
    return out
  } catch {
    return []
  }
}

/** 给下载日志用：直接读文件原文 */
export function readLogFile(pluginId: string): string {
  const file = path.join(LOG_DIR, `${pluginId}.log`)
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : ''
}

/** 读某插件日志（给 /api/plugins/:id/logs 用） */
export function getPluginLogs(id: string): Runtime['logs'] {
  return runtimes.get(id)?.logs || []
}

function normalizeRoute(p: string): string {
  const s = String(p || '/').trim()
  return s.startsWith('/') ? s : '/' + s
}

/* ------------------------------------------------------------------ */
/* 对外入口：onCall / 路由 / 事件 / 定时                                 */
/* ------------------------------------------------------------------ */

export async function callPlugin(id: string, method: string, args: unknown) {
  const plugin = findPlugin(id)
  if (!plugin) throw new Error(`插件不存在: ${id}`)
  if (!plugin.hasServer) throw new Error(`插件 ${id} 没有服务端逻辑`)
  const rt = await ensureRuntime(plugin)
  if (!rt.handler) throw new Error(`插件 ${id} 未导出 onCall`)
  return await rt.handler(rt.ctx, method, args)
}

/** 路由匹配：支持 /blog/:slug 形式的参数段 */
function matchRoute(defPath: string, reqPath: string) {
  const a = defPath.split('/').filter(Boolean)
  const b = reqPath.split('/').filter(Boolean)
  if (a.length !== b.length) return null
  const params: Record<string, string> = {}
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeURIComponent(b[i])
    else if (a[i] !== b[i]) return null
  }
  return params
}

export type PluginRouteResult = {
  status: number
  contentType: string
  headers: Record<string, string>
  body: string
}

/** 处理 /x/<pluginId>/<...> 请求；找不到返回 null */
export async function handlePluginRoute(
  id: string,
  method: 'get' | 'post',
  reqPath: string,
  /** 用谁的数据：调用方按会话解析（见 routes/x.ts）。null = 主库 */
  owner: string | null,
  req: Omit<RouteRequest, 'params'>,
): Promise<PluginRouteResult | null> {
  const plugin = findPlugin(id)
  if (!plugin || !plugin.hasServer) return null
  if (!isEnabled(id)) return { status: 403, contentType: 'text/plain; charset=utf-8', headers: {}, body: '插件未启用' }

  const rt = await ensureRuntime(plugin)
  for (const r of rt.routes) {
    if (r.method !== method) continue
    const params = matchRoute(r.path, reqPath)
    if (!params) continue
    try {
      // 插件路由没有请求级会话中间件，这里显式把身份套上，ctx.notes 才会落到正确的库
      const out = await runAsOwner(owner, () => r.handler({ ...req, params, method: method.toUpperCase() }))
      if (typeof out === 'string') {
        return { status: 200, contentType: 'text/html; charset=utf-8', headers: {}, body: out }
      }
      return {
        status: out?.status ?? 200,
        contentType: out?.contentType ?? 'application/json; charset=utf-8',
        headers: out?.headers ?? {},
        body: typeof out?.body === 'string' ? out.body : JSON.stringify(out?.body ?? ''),
      }
    } catch (err) {
      return {
        status: 500,
        contentType: 'text/plain; charset=utf-8',
        headers: {},
        body: `插件路由出错: ${(err as Error).message}`,
      }
    }
  }
  return null
}

/** 运行时列表（调试面板/health 用） */
export function listRuntimes() {
  return [...runtimes.values()].map((rt) => ({
    id: rt.plugin.manifest.id,
    routes: rt.routes.map((r) => `${r.method.toUpperCase()} /x/${rt.plugin.manifest.id}${r.path}`),
    events: rt.events.map((e) => e.event),
    crons: rt.crons.map((c) => c.id),
    types: rt.types.map((t) => t.name),
  }))
}

/** 广播事件：先给运行时，再落日志（保留最近 1000 条） */
export function emitEvent(event: string, payload: any) {
  for (const rt of runtimes.values()) {
    for (const def of rt.events) {
      if (def.event !== event && def.event !== '*') continue
      try {
        // 约定：handler(payload, event) —— 直接拿到业务数据，不用再套一层
        Promise.resolve((def.fn as any)(payload, event)).catch((e: Error) =>
          console.warn(`[plugin:${rt.plugin.manifest.id}] 事件 ${event} 处理失败:`, e.message),
        )
      } catch (err) {
        console.warn(`[plugin:${rt.plugin.manifest.id}] 事件 ${event} 同步出错:`, (err as Error).message)
      }
    }
  }
  try {
    const db = getDb()
    db.prepare('INSERT INTO plugin_event_log (plugin_id, event, payload, created_at) VALUES (?, ?, ?, ?)')
      .run('*', event, JSON.stringify(payload ?? {}).slice(0, 4000), new Date().toISOString())
    db.prepare(`DELETE FROM plugin_event_log WHERE id NOT IN (
      SELECT id FROM plugin_event_log ORDER BY id DESC LIMIT 1000
    )`).run()
  } catch {
    /* 日志失败不影响主流程 */
  }
}

/** 定时调度：单个 15 秒心跳，扫描所有运行时的 cron 定义 */
let cronTimer: NodeJS.Timeout | null = null

export function startScheduler() {
  if (cronTimer) return
  cronTimer = setInterval(() => {
    const nowMs = Date.now()
    const now = new Date(nowMs)
    const mk = minuteKey(now)
    for (const rt of runtimes.values()) {
      for (const c of rt.crons) {
        let due = false
        if (c.every) {
          due = nowMs - c.lastRun >= c.every * 1000
          if (due) c.lastRun = nowMs
        } else if (c.daily) {
          const [h, m] = c.daily.split(':').map(Number)
          if (now.getHours() === h && now.getMinutes() === m) {
            // 同一分钟内只跑一次
            const key = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m).getTime()
            due = c.lastRun < key
            if (due) c.lastRun = key
          }
        } else if (c.expr && c.parsed) {
          // v0.20：cron 表达式。lastMin 记住"这一分钟跑过了"，
          // 否则 15 秒一次的轮询会在同一分钟内触发 4 次。
          if (c.lastMin !== mk && matchCron(c.parsed, now)) {
            due = true
            c.lastMin = mk
          }
        }
        if (!due) continue
        try {
          Promise.resolve(c.fn()).catch((e: Error) => {
            pushLog(rt, 'error', `定时任务 ${c.id} 失败: ${e.message}`)
            console.warn(`[plugin:${rt.plugin.manifest.id}] 定时任务 ${c.id} 失败:`, e.message)
          })
        } catch (err) {
          pushLog(rt, 'error', `定时任务 ${c.id} 同步出错: ${(err as Error).message}`)
          console.warn(`[plugin:${rt.plugin.manifest.id}] 定时任务 ${c.id} 同步出错:`, (err as Error).message)
        }
      }
    }
  }, 15_000)
  cronTimer.unref?.()
}

/** 所有插件注册的便签类型，供 notes 接口校验 */
export function registeredNoteTypes(): NoteTypeDef[] {
  return [...noteTypes.values()]
}
