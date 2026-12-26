/**
 * 插件对外路由挂载点
 * ------------------------------------------------------------------
 * 路径形如 /x/<pluginId>/<插件自己定义的子路径>
 *
 * 安全默认值：
 *   - 插件未启用 → 403
 *   - manifest 没有 public: true → 必须带 token（?token= 或 x-memopad-token 头）
 *   - token 每个插件独立，可在设置里查看与重置
 * 这是"插件能对外提供内容"的唯一入口：博客、RSS、webhook 都从这里出。
 */
import crypto from 'node:crypto'
import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import { findPlugin, getRouteToken, handlePluginRoute, isEnabled } from '../plugins/host.js'
import { SESSION_COOKIE, sessionUser } from '../auth/accounts.js'
import { getMainDb } from '../db.js'

const router = new Hono()

/**
 * 插件 token 比较走常量时间（2.3.9）
 * 原来是 `token !== getRouteToken(id)` —— 字符串短路比较，理论上能靠响应时间逐字节试出
 * token。token 只有 32 个 hex 字符，成本不低，但没有理由留这个侧信道。
 * 长度不等直接 false：token 长度固定，泄露长度不含信息。
 */
function tokenMatches(a: string, b: string): boolean {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb)
}

/**
 * 谁的数据（v2.3.2）
 * ------------------------------------------------------------------
 * 多用户下每人的便签各自一份库，但 /x/<插件> 是"没有会话作用域"的裸路径，
 * 插件 ctx.notes.list() 就落到主库 —— 于是用户自己发布的文章在博客整页里
 * 一篇都看不到（他人访问站点也只看到主库那点旧数据）。
 * 规则：带会话用自己；未登录（例如 RSS 阅读器抓取、朋友打开博客）用主管理员。
 * 单人模式下 users 表里只有 one 人，行为与从前一致。
 */
function ownerForRoute(cookie: string | undefined): string | null {
  const me = sessionUser(cookie)
  if (me) return me.id
  const admin = getMainDb()
    .prepare(`SELECT id FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1`)
    .get() as { id: string } | undefined
  return admin?.id ?? null
}

router.all('/:id/*', async (c) => {
  const id = c.req.param('id')
  const plugin = findPlugin(id)
  if (!plugin || !plugin.hasServer) return c.json({ error: 'not found' }, 404)
  if (!isEnabled(id)) return c.text('插件未启用', 403)

  const isPublic = plugin.manifest.public === true
  if (!isPublic) {
    const token = c.req.query('token') || c.req.header('x-memopad-token') || ''
    if (!token || !tokenMatches(token, getRouteToken(id))) {
      return c.text('需要访问令牌：在 MemoPad 设置里复制该插件的 token，附在 ?token= 或 x-memopad-token 请求头', 401)
    }
  }

  const method = c.req.method.toLowerCase()
  if (method !== 'get' && method !== 'post') return c.text('method not allowed', 405)

  // 取出 /x/<id> 之后的子路径
  const rest = c.req.path.slice(`/x/${id}`.length) || '/'
  const sub = rest.startsWith('/') ? rest : `/${rest}`

  const ct = c.req.header('content-type') || ''

  /**
   * 上传（v0.12）：multipart/form-data 交给插件自己的路由
   * ------------------------------------------------------------------
   * 导入插件的标准用法：用户把 zip / md 文件夹拖进插件页面 → 这里收下来 →
   * 插件自己解包、解析、必要时用 ctx.files.save 落图片。
   * 限制：单个文件 10MB、一次总共 25MB。超了直接 413，不交给插件去猜。
   */
  if (ct.includes('multipart/form-data')) {
    let form: Record<string, unknown>
    try {
      form = (await c.req.parseBody({ all: true })) as Record<string, unknown>
    } catch {
      return c.text('表单解析失败', 400)
    }
    const files: Array<{ field: string; filename: string; mime: string; size: number; base64: string }> = []
    const fields: Record<string, string> = {}
    let total = 0
    for (const [key, value] of Object.entries(form)) {
      const arr = Array.isArray(value) ? value : [value]
      for (const v of arr) {
        if (v && typeof v === 'object' && 'arrayBuffer' in v) {
          const f = v as unknown as { name?: string; type?: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> }
          if (f.size > 10 * 1024 * 1024) return c.text(`${f.name || key} 超过 10MB`, 413)
          total += f.size
          if (total > 25 * 1024 * 1024) return c.text('一次最多 25MB', 413)
          const buf = Buffer.from(await f.arrayBuffer())
          files.push({
            field: key,
            filename: f.name || key,
            mime: f.type || 'application/octet-stream',
            size: f.size,
            base64: buf.toString('base64'),
          })
        } else {
          fields[key] = String(v)
        }
      }
    }
    const out0 = await handlePluginRoute(id, method, sub, ownerForRoute(getCookie(c, SESSION_COOKIE)), {
      method: method.toUpperCase(),
      path: sub,
      query: c.req.query(),
      headers: { 'content-type': ct },
      body: { fields, files },
      raw: '',
    })
    if (!out0) return c.text('not found', 404)
    return new Response(out0.body, {
      status: out0.status,
      headers: { 'Content-Type': out0.contentType, ...out0.headers },
    })
  }

  const raw = await c.req.text().catch(() => '')
  let body: unknown = raw
  if (ct.includes('application/json') && raw) {
    try {
      body = JSON.parse(raw)
    } catch {
      /* 保留原始字符串，由插件自己判断 */
    }
  }

  const headers: Record<string, string> = {}
  c.req.raw.headers.forEach((v, k) => {
    headers[k] = v
  })

  const out = await handlePluginRoute(id, method, sub, ownerForRoute(getCookie(c, SESSION_COOKIE)), {
    method: method.toUpperCase(),
    path: sub,
    query: c.req.query(),
    headers,
    body,
    raw,
  })

  if (!out) return c.text('not found', 404)
  return new Response(out.body, {
    status: out.status,
    headers: { 'Content-Type': out.contentType, ...out.headers },
  })
})

export default router
