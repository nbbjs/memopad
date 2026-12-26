/**
 * 插件 API
 * 前端只跟这里打交道：取清单、开关、调服务端方法、读插件静态资源
 */
import { Hono } from 'hono'
import fs from 'node:fs'
import path from 'node:path'
import {
  callPlugin, ensureAllEnabled, findPlugin, getPluginLogs, getRouteToken, getSettings,
  isEnabled, listRuntimes, readLogFile, rotateRouteToken, scanPlugins, setEnabled, setSettings,
} from '../plugins/host.js'
import { getDb } from '../db.js'
import { prefixed } from '../lib/gateway.js'
import { InstallError, installFromZip, uninstallPlugin } from '../plugins/installer.js'

const router = new Hono()

const MIME: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.html': 'text/html; charset=utf-8',
}

/** 插件清单：manifest + 启用状态 + 前端入口地址 */
router.get('/', async (c) => {
  // 有启用但还没建运行时的插件，这里补建一次，清单里的路由/类型才是真的
  await ensureAllEnabled()
  const live = new Map(listRuntimes().map((r) => [r.id, r]))
  const list = scanPlugins().map((p) => {
    const rt = live.get(p.manifest.id)
    return {
      ...p.manifest,
      enabled: isEnabled(p.manifest.id),
      builtin: p.builtin === true,
      hasServer: p.hasServer,
      hasUI: p.hasUI,
      // v2.2.4：必须过 prefixed —— 前端拿它动态 import()，漏了前缀在网关下就是 404，
      // 所有插件静默激活失败，顶栏那个「扩展」入口（按已注册 UI 数量决定显不显示）永远不出现。
      uiUrl: p.hasUI ? prefixed(`/api/plugins/${p.manifest.id}/assets/${p.manifest.main || 'ui.js'}`) : null,
      settings: getSettings(p.manifest.id),
      // 声明（表单长什么样）和值（用户填了什么）分开给前端，别混在一个键上
      settingsSchema: p.manifest.settings || [],
      // —— v0.2：对外能力 ——
      public: p.manifest.public === true,
      routeToken: p.hasServer ? getRouteToken(p.manifest.id) : null,
      routes: rt?.routes ?? [],
      events: rt?.events ?? [],
      crons: rt?.crons ?? [],
      types: rt?.types ?? [],
      // v0.3：插件占了多少存储，设置页直接显示，避免"谁在偷偷写库"
      usage: (() => {
        try {
          const db = getDb()
          const kv = (db.prepare('SELECT COUNT(*) c FROM plugin_kv WHERE plugin_id = ?').get(p.manifest.id) as any).c
          const files = (db.prepare('SELECT COUNT(*) c FROM plugin_files WHERE plugin_id = ?').get(p.manifest.id) as any).c
          const bytes = (db.prepare('SELECT COALESCE(SUM(size),0) s FROM plugin_files WHERE plugin_id = ?').get(p.manifest.id) as any).s
          return { kv, files, bytes }
        } catch {
          return { kv: 0, files: 0, bytes: 0 }
        }
      })(),
    }
  })
  return c.json(list)
})

/** 开关插件 / 保存插件设置 */
router.patch('/:id', async (c) => {
  const id = c.req.param('id')
  const plugin = findPlugin(id)
  if (!plugin) return c.json({ error: 'plugin not found' }, 404)
  const body = await c.req.json().catch(() => ({} as any))
  if (typeof body.enabled === 'boolean') setEnabled(id, body.enabled)
  if (body.settings && typeof body.settings === 'object') setSettings(id, body.settings)
  return c.json({ ok: true, enabled: isEnabled(id), settings: getSettings(id) })
})

/**
 * 安装 / 更新插件（v1.6.0）
 * ------------------------------------------------------------------
 * 前端用 multipart 传一个 .zip，不传 base64（20MB 的包 base64 之后 27MB，
 * 而且要在内存里多转一次）。
 *
 * 冲突语义：
 *   - 同 id 已存在且新版本更高 → 直接更新
 *   - 同 id 已存在但版本相同或更低 → 409，body 里带 { code:'conflict', installed, incoming }，
 *     前端据此提示"已装 x，要装的也是 x / 更低，确定覆盖？"，用户确认后带 force=1 重发
 */
router.post('/install', async (c) => {
  let form: Record<string, any>
  try {
    form = await c.req.parseBody()
  } catch {
    return c.json({ error: '请求体不是 multipart/form-data' }, 400)
  }
  const file = form.file
  if (!file || typeof file === 'string') return c.json({ error: '缺少 file 字段' }, 400)

  let buf: Buffer
  try {
    buf = Buffer.from(await (file as File).arrayBuffer())
  } catch {
    return c.json({ error: '读取上传内容失败' }, 400)
  }

  const force = String(form.force || '') === '1' || String(form.force || '') === 'true'
  try {
    const result = installFromZip(buf, { force })
    return c.json({ ok: true, ...result })
  } catch (err) {
    if (err instanceof InstallError) {
      const status = err.code === 'conflict' ? 409 : err.code === 'unsafe' ? 422 : 400
      return c.json({ error: err.message, code: err.code, detail: err.detail }, status)
    }
    return c.json({ error: (err as Error).message }, 500)
  }
})

/**
 * 卸载插件（v1.6.0）
 * ?purge=1 才会连数据一起删（plugin_kv / plugin_files / 事件日志）。
 * 默认只删代码：卸载不等于要清空用户数据。
 */
router.delete('/:id', (c) => {
  const id = c.req.param('id')
  try {
    const result = uninstallPlugin(id, c.req.query('purge') === '1')
    return c.json({ ok: true, ...result })
  } catch (err) {
    if (err instanceof InstallError) return c.json({ error: err.message, code: err.code }, 400)
    return c.json({ error: (err as Error).message }, 500)
  }
})

/** 插件最近日志（v0.20）：设置页排障用，不需要 SSH 进容器翻日志 */
router.get('/:id/logs', (c) => {
  const id = c.req.param('id')
  if (!findPlugin(id)) return c.json({ error: 'plugin not found' }, 404)
  // v0.22：?download=1 直接给日志原文（排障时贴给别人看，比截图强）
  if (c.req.query('download')) {
    const text = readLogFile(id)
    return new Response(text || '（这个插件还没有落盘日志）', {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="${id}.log"`,
        'Cache-Control': 'no-store',
      },
    })
  }
  const limit = Math.min(Number(c.req.query('limit') || 100), 200)
  const logs = getPluginLogs(id)
  return c.json(logs.slice(-limit))
})

/** 重置对外路由令牌（怀疑泄露时用） */
router.post('/:id/rotate-token', (c) => {
  const id = c.req.param('id')
  if (!findPlugin(id)) return c.json({ error: 'plugin not found' }, 404)
  return c.json({ ok: true, token: rotateRouteToken(id) })
})

/** 调服务端插件方法：插件的能力出口全在这里，主程序不写死任何业务 */
router.post('/:id/call', async (c) => {
  const id = c.req.param('id')
  if (!isEnabled(id)) return c.json({ error: 'plugin disabled' }, 403)
  const { method, args } = await c.req.json().catch(() => ({} as any))
  if (!method) return c.json({ error: 'missing method' }, 400)
  try {
    const data = await callPlugin(id, method, args)
    return c.json({ ok: true, data })
  } catch (err) {
    return c.json({ ok: false, error: (err as Error).message }, 500)
  }
})

/** 插件静态资源（ui.js / i18n 文件 / 图标），带路径穿越防护 */
router.get('/:id/assets/*', (c) => {
  const id = c.req.param('id')
  const plugin = findPlugin(id)
  if (!plugin) return c.json({ error: 'plugin not found' }, 404)

  const raw = c.req.path.split('/assets/')[1] || ''
  const rel = decodeURIComponent(raw)
  const full = path.resolve(plugin.dir, rel)
  if (!full.startsWith(path.resolve(plugin.dir) + path.sep) || !fs.existsSync(full)) {
    return c.json({ error: 'not found' }, 404)
  }
  const ext = path.extname(full).toLowerCase()
  return new Response(fs.readFileSync(full), {
    headers: { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' },
  })
})

export default router
