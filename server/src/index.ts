/**
 * MemoPad 服务入口
 * - /api/*   业务接口
 * - 其余路径 交给前端静态资源（生产环境直接读 web/dist）
 */
import { serve, createAdaptorServer } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { ATTACH_DIR, DATA_DIR, getDb, SCHEMA_VERSION, closeAllDbs } from './db.js'
import { thumbReady } from './lib/thumbs.js'
import notes from './routes/notes.js'
import attachments from './routes/attachments.js'
import plugins from './routes/plugins.js'
import pluginRoutes from './routes/x.js'
import exportRoutes from './routes/export.js'
import tagRoutes from './routes/tags.js'
import batchRoutes from './routes/batch.js'
import settingsRoutes from './routes/settings.js'
import undoRoutes from './routes/undo.js'
import authRoutes from './routes/auth.js'
import shareRoutes from './routes/shares.js'
import backupRoutes from './routes/backup.js'
import restoreRoutes from './routes/restore.js'
import themeRoutes from './routes/themes.js'
import publicRoutes from './routes/public.js'
import { runAsOwner } from './db.js'
import { flagOn, getSetting, setSetting } from './config/flags.js'
import { seedPluginsFromStore, storeStatus } from './plugins/store.js'
import { packBackup } from './backup.js'
import { pruneRemote, pushBackup } from './remote.js'
import { adminOnly } from './guard.js'
import { startBackupScheduler } from './backup.js'
import { backfillThumbs } from './lib/thumbs.js'
import { SESSION_COOKIE, sessionUser } from './auth/accounts.js'
import { getCookie } from 'hono/cookie'
import { bootPlugins, listRuntimes, startScheduler } from './plugins/host.js'
import { GATEWAY_PREFIX, GATEWAY_SOCKET, withGatewayPrefix, prefixOf } from './lib/gateway.js'

/** v2.2.0 网关运行态，health 里上报，排查时不用 ssh 翻日志 */
let gatewayReady = false
let gatewayError: string | null = null

const app = new Hono()

/**
 * 安全响应头（2.3.9）
 * 原来一条都没有：Hono 默认不带 nosniff，浏览器会按嗅探猜 Content-Type，
 * 插件直出的 text/html、用户上传的文件都可能被当页面解析。
 * 这里只加三个"零副作用"的头，严格 CSP 另说（会把首屏注入脚本和插件
 * 动态 import 一起挡掉，要单独设计，不在本次范围）。
 */
app.use('*', async (c, next) => {
  await next()
  const h = c.res.headers
  if (!h.has('X-Content-Type-Options')) h.set('X-Content-Type-Options', 'nosniff')
  // 管理和分享页都不该被别人 iframe 套走（同源嵌套保留，插件整页容器是 iframe 实现）
  if (!h.has('X-Frame-Options')) h.set('X-Frame-Options', 'SAMEORIGIN')
  if (!h.has('Referrer-Policy')) h.set('Referrer-Policy', 'no-referrer')
})

/**
 * CORS 收紧（2.3.9）
 * 原来 `cors()` 无参 = 把请求的 Origin 原样回显，等于任何网站都能拿到 API 的
 * 跨源读权限（现在 cookie 是 SameSite=Lax，实际带不上凭证，但这层不该依赖别人）。
 * 本应用前后端同源（dev 走 vite proxy），默认只放同源；
 * 要接外部脚本时用 MEMOPAD_CORS_ORIGINS 列白名单（逗号分隔）。
 */
const CORS_ALLOW = (process.env.MEMOPAD_CORS_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)

app.use('/api/*', cors({
  origin: (origin: string, c) => {
    if (!origin) return origin
    if (CORS_ALLOW.includes(origin)) return origin
    try {
      return new URL(origin).host === new URL(c.req.url).host ? origin : ''
    } catch {
      return ''
    }
  },
}))

app.get('/api/health', (c) => c.json({
  ok: true,
  version: '2.3.11',
  schemaVersion: SCHEMA_VERSION,
  dataDir: DATA_DIR,
  plugins: listRuntimes().map((r) => r.id),
  // 缩略图能力：镜像里 sharp 缺依赖时这里是 false，
  // 一眼就能看出"卡片没图"是功能降级还是根本没图（2.0.0 的教训）
  thumbs: thumbReady(),
  /**
   * v2.2.0 网关自检：这是排查"应用中心点开是 404/白屏"的第一现场
   *   enabled  = 配了 socket 路径
   *   ready    = socket 真的 listen 成功了
   *   prefix   = 注册的公开路径
   *   via      = 当前这个请求是从哪条入口进来的（gateway / port）
   */
  // v2.2.4：附带插件自检。装完插件列表空的时候，先看这里，别猜。
  store: storeStatus(),
  gateway: {
    enabled: !!GATEWAY_SOCKET,
    ready: gatewayReady,
    socket: GATEWAY_SOCKET || null,
    prefix: GATEWAY_PREFIX || null,
    via: c.req.header('x-memopad-via') === 'gateway' ? 'gateway' : 'port',
    requestPrefix: prefixOf(c) || null,
    error: gatewayError,
  },
  time: new Date().toISOString(),
}))

app.route('/api/auth', authRoutes)

/**
 * 鉴权 / 身份注入（v0.8）
 * 多用户开关关着 → 不查库、不拦人，和 v0.7 一模一样（只是多了一次 flag 读取）。
 * 开着 → 除白名单外一律要求登录；登录态决定"用哪个库"（一人一库，见 db.ts）。
 *
 * 为什么白名单这么写：/api/auth/* 自己判断登录态；/api/health 给探活用；
 * /files/p/* 和 /x/* 是插件对外出口，靠各自的随机 id / token 保护，不参与会话。
 */
const AUTH_WHITELIST = [/^\/api\/auth\//, /^\/api\/health$/]

app.use('/api/*', async (c, next) => {
  if (!flagOn('multiUser')) return next()
  if (AUTH_WHITELIST.some((re) => re.test(c.req.path))) return next()

  const me = sessionUser(getCookie(c, SESSION_COOKIE))
  if (!me) return c.json({ error: '未登录', code: 'UNAUTHENTICATED' }, 401)
  // 整个请求在"这个用户"的身份下执行：getDb() 会返回他/她自己的库
  return runAsOwner(me.id, next)
})

app.route('/api/notes', notes)
app.route('/api', attachments)      // /api/:noteId/attachments、/api/files/:filename
// v1.6：装/卸插件 = 往这台机器上装代码，必须管理员（单人模式下 adminOnly 自动放行）
// 注册顺序很重要：Hono 的 use 只对**之后**注册的路由生效
app.use('/api/plugins/install', adminOnly)
app.use('/api/plugins/*', async (c, next) => {
  if (c.req.method === 'DELETE') return adminOnly(c, next)
  return next()
})
app.route('/api/plugins', plugins)
app.route('/api/tags', tagRoutes)
app.route('/api/notes', batchRoutes)   // POST /api/notes/batch
// v0.15：管理类接口支持"仅管理员"（开关 adminOnly；单人模式下自动放行）
app.use('/api/settings/*', adminOnly)
app.use('/api/settings', adminOnly)
app.route('/api/settings', settingsRoutes)
app.route('/api/shares', shareRoutes)
app.use('/api/backup', adminOnly)
app.use('/api/backup/*', adminOnly)
app.use('/api/restore', adminOnly)
app.use('/api/restore/*', adminOnly)
app.route('/api/restore', restoreRoutes)
app.route('/api/backup', backupRoutes)
app.route('/api/themes', themeRoutes)
app.route('/api/undo', undoRoutes)
app.route('/api', exportRoutes)      // /api/export/notes.json、/api/export/notes.md

/**
 * 插件文件（v0.3）
 * /files/p/<id>：id 是随机 UUID，库里能查到才返回，防止遍历
 * 放在根路径而不是 /api 下，是为了插件渲染的 <img src> / 下载链接能直接用
 */
/** 只读打开某个库文件（v2.3.2，给跨用户的文件元信息查找用）。ESM 里没有 require，走 createRequire */
function openReadonly(file: string) {
  // 注意：不能只写 createRequire(import.meta.url)。
  // 源码用 tsx 跑时它没问题，但出厂镜像是 esbuild 打成 CJS 的 —— CJS 里 import.meta 是空对象，
  // createRequire(undefined) 直接抛 TypeError，表现就是"点文件柜里的文件打开，服务端 500"。
  // 所以先看 require 在不在（CJS 一定有，且以 /app/server/index.cjs 为基准，正好能解析同目录 node_modules），
  // 只有真 ESM 环境才退回 createRequire。
  const nodeRequire: NodeRequire =
    typeof require === 'function' ? require : createRequire(import.meta.url)
  const Database = nodeRequire('better-sqlite3') as typeof import('better-sqlite3')
  return new Database(file, { readonly: true })
}

app.get('/files/p/:id', (c) => {
  const id = c.req.param('id')
  /**
   * v2.3.2：多用户下这份元信息在"用户自己的库"里，而这条路由没有会话作用域
   * （它放在根路径上让 <img src> 能直接用），原来只查主库 —— 于是文件柜里
   * 每个文件点「打开」都是 404。现在主库查不到就按目录遍历用户库。
   * 代价是每个请求最多多开几次只读连接，而文件 id 是 UUID，量很小。
   */
  const sql = 'SELECT * FROM plugin_files WHERE id = ?'
  let row = getDb().prepare(sql).get(id) as { id: string; filename: string; mime: string } | undefined
  if (!row) {
    const usersRoot = path.join(DATA_DIR, 'users')
    if (fs.existsSync(usersRoot)) {
      for (const uid of fs.readdirSync(usersRoot)) {
        const file = path.join(usersRoot, uid, 'memopad.db')
        if (!fs.existsSync(file)) continue
        try {
          const uDb = openReadonly(file)
          const hit = uDb.prepare(sql).get(id) as { id: string; filename: string; mime: string } | undefined
          uDb.close()
          if (hit) { row = hit; break }
        } catch { /* 坏库/被锁住的用户库跳过，不影响别的用户 */ }
      }
    }
  }
  if (!row) return c.json({ error: 'not found' }, 404)
  const dir = ATTACH_DIR
  const stored = fs.readdirSync(dir).find((f) => f.startsWith(id + '.'))
  if (!stored) return c.json({ error: 'not found' }, 404)
  const buf = fs.readFileSync(path.join(dir, stored))
  return new Response(buf, {
    headers: {
      'Content-Type': row.mime || 'application/octet-stream',
      'Content-Length': String(buf.length),
      // 内容不可变（id 唯一），可以长缓存；但不写成 public ——
      // 这可能是别人库里的文件，别让中间层/公共缓存替我们决定谁能看（2.3.9）
      'Cache-Control': 'private, max-age=31536000, immutable',
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
    },
  })
})
// 插件对外路由：/x/<pluginId>/<子路径>，博客、RSS、webhook 都从这里出
app.route('/x', pluginRoutes)

// 公开只读页（v0.9）：/p/<slug> 是服务端直出的 HTML，不经过前端 bundle；
// /p/<slug>.json 是同一份数据的 JSON 形态
app.route('/p', publicRoutes)

// 生产环境静态资源：web/dist
const WEB_DIST = process.env.MEMOPAD_WEB || path.resolve(process.cwd(), '../web/dist')
const hasWeb = fs.existsSync(WEB_DIST)

if (hasWeb) {
  /**
   * 首页 HTML 必须 no-cache（v0.16）
   * 真实事故：换了前端产物后 hash 变了，浏览器还在用缓存里的旧 index.html，
   * 去请求一个已经不存在的 /assets/index-<old>.js → 整页白屏，用户以为升级把应用弄坏了。
   * 带 hash 的静态资源可以长缓存，index.html 一秒都不能缓存。
   */
  app.get('/', (c) => {
    try {
      const html = fs.readFileSync(path.join(WEB_DIST, 'index.html'), 'utf8')
      return c.html(html, 200, { 'Cache-Control': 'no-cache, must-revalidate' })
    } catch {
      return c.text('web/dist/index.html 缺失', 500)
    }
  })
  app.use('/*', serveStatic({ root: WEB_DIST }))
  // SPA 兜底：非 /api 的未知路径一律回 index.html
  app.get('*', (c) => {
    if (c.req.path.startsWith('/api')) return c.json({ error: 'not found' }, 404)
    return c.html(fs.readFileSync(path.join(WEB_DIST, 'index.html'), 'utf-8'))
  })
}

const port = Number(process.env.PORT || 3000)
getDb() // 启动即建表 + 跑迁移，避免首次请求报错

// 预热已启用插件：注册路由/事件/定时器必须发生在启动阶段
bootPlugins()
  .then(() => startScheduler())
  .catch((err) => console.error('[plugin] 启动失败', err))

// v0.13：每天自动备份（开关关着时它什么都不做，只是每小时看一眼开关）
startBackupScheduler(
  flagOn,
  () => (getSetting('last_backup') || '').slice(0, 10),
  (d) => setSetting('last_backup', d),
  // v0.15：开了"备份推送远端"就顺手推一份，失败只记日志，不影响本地备份
  (name) => {
    if (!flagOn('remoteBackup')) return
    const buf = packBackup(name)
    if (!buf) return
    void pushBackup(name, buf).then((r) => {
      if (r.ok) {
        console.log(`[remote] 已推送 ${r.filename}（${((r.bytes || 0) / 1024 / 1024).toFixed(1)} MB）`)
        void pruneRemote(7)
      } else {
        console.error('[remote] 推送失败：', r.error)
      }
    })
  },
)

/**
 * v2.1.4：安装包附带的插件，首次启动装成普通插件。
 * 放这里而不是 serve 回调里：第一个 /api/plugins 请求就会扫目录，
 * 异步补装会出现"首屏看不到插件、刷一下才出现"。
 * 失败不阻塞启动——插件没有，便签本身照常能用。
 */
try {
  const seeded = seedPluginsFromStore()
  if (seeded.installed.length) {
    console.log(`[store] 已装好 ${seeded.installed.length} 个附带插件：${seeded.installed.join(', ')}`)
  }
  if (seeded.updated.length) {
    console.log(`[store] 已升级 ${seeded.updated.length} 个内置插件：${seeded.updated.join(', ')}`)
  }
  if (seeded.failed.length) {
    console.warn(`[store] 装失败的：${seeded.failed.join(', ')}（可在设置里重装）`)
  }
  if (seeded.reason === 'no-writable-dir') {
    console.warn('[store] 插件目录不可写，跳过补装（下次启动会再试）')
  }
} catch (err) {
  console.error('[store] 补装出错（不影响启动）：', (err as Error).message)
}

serve({ fetch: app.fetch, port, hostname: '0.0.0.0' }, (info) => {
  console.log(`MemoPad 已启动 → http://0.0.0.0:${info.port}`)
  console.log(`数据目录: ${DATA_DIR}`)
  if (!hasWeb) console.log('提示: 未找到 web/dist，当前仅提供 API（开发时请用 vite dev）')

  /**
   * v2.0：启动后补缩略图。
   * 为什么延迟 3 秒：先把首屏请求服务完，再干这种"没人等着"的活。
   * 一次 20 张、跑完看还剩多少再要下一批，直到补完或连续两批都没进展
   * （有 GIF/SVG 会被标记成"试过但没有"，不会卡在这里死循环）。
   */
  const tickThumbs = async (round = 0) => {
    if (round > 40) return
    try {
      const r = await backfillThumbs(20)
      if (r.remaining > 0 && (r.done > 0 || r.failed > 0)) {
        setTimeout(() => void tickThumbs(round + 1), 1500)
      } else if (r.done > 0 || r.failed > 0) {
        console.log(`[thumb] 回填完成：新生成 ${r.done} 张`)
      }
    } catch (err) {
      console.warn('[thumb] 回填中断', (err as Error).message)
    }
  }
  setTimeout(() => void tickThumbs(), 3000)
})

/**
 * 飞牛统一网关（v2.2.0）
 * ==================================================================
 * 端口 3080 照旧监听，这一层是**额外的**入口：在 ${TRIM_APPDEST} 下建一个
 * Unix Socket（容器里 /app/target/app.sock），由飞牛网关转发进来。
 *
 * 为什么不直接给 serve() 加参数：@hono/node-server 的 serve() 只认端口，
 * 要监听 socket 得自己 createAdaptorServer 再 listen(path)。fetch 是标准
 * 处理函数，两边共用同一个 app。
 *
 * 三层兜底，任一处失败都不影响端口入口：
 *   - 没设 MEMOPAD_GATEWAY_SOCKET → 完全不启用（独立 docker 部署就是这样）
 *   - 目录建不出来 / 无权限 → 打日志跳过
 *   - 启动后 socket 不可用还会在 /api/health 的 gateway 字段里反映出来
 */
if (GATEWAY_SOCKET) {
  try {
    fs.mkdirSync(path.dirname(GATEWAY_SOCKET), { recursive: true })
    // 上次没退干净的残留 socket 会让 listen 报 EADDRINUSE，先清掉
    try {
      const st = fs.statSync(GATEWAY_SOCKET)
      if (st.isSocket()) fs.unlinkSync(GATEWAY_SOCKET)
    } catch { /* 不存在正好 */ }

    const gwFetch = withGatewayPrefix(app.fetch, GATEWAY_PREFIX, GATEWAY_SOCKET)
    const gwServer = createAdaptorServer({ fetch: gwFetch as never })
    gwServer.on('error', (err: Error) => {
      gatewayError = err.message
      console.error('[gateway] socket 服务出错：', err.message)
    })
    ;(gwServer as unknown as { listen: (p: string, cb: () => void) => void }).listen(GATEWAY_SOCKET, () => {
      gatewayReady = true
      // 网关进程（trim_http_cgi）跑在别的用户下，不给 666 会 EACCES
      try { fs.chmodSync(GATEWAY_SOCKET, 0o666) } catch { /* 尽力而为 */ }
      console.log(`[gateway] 已监听 ${GATEWAY_SOCKET} → ${GATEWAY_PREFIX}/`)
    })
  } catch (err) {
    gatewayError = (err as Error).message
    console.error('[gateway] 启动失败（端口入口不受影响）：', gatewayError)
  }
} else {
  console.log('[gateway] 未配置 MEMOPAD_GATEWAY_SOCKET，仅使用端口入口')
}

/**
 * v1.0：优雅关闭。docker stop 会先发 SIGTERM，等 10 秒再 SIGKILL。
 * 在这里把库关掉（顺带把 WAL 合回主库），比让内核直接杀掉进程稳。
 */
let closing = false
function shutdown(sig: string) {
  if (closing) return
  closing = true
  console.log(`[exit] 收到 ${sig}，开始关闭…`)
  try {
    const r = closeAllDbs()
    console.log(`[exit] 已关闭 ${r.closed} 个数据库文件`)
  } catch (err) {
    console.error('[exit] 关闭数据库出错', err)
  }
  // 给 stdout 一点时间刷出去；容器里日志丢了比退出慢一点更烦
  setTimeout(() => process.exit(0), 80)
}
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
