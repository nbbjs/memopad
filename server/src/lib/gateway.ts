/**
 * 飞牛统一网关（v2.2.0）
 * ==================================================================
 * 官方文档：developer.fnnas.com/docs/core-concepts/gateway-registration
 *
 * 关键事实（文档原文）：
 *   1) `app/ui/config` 里用 gatewayPrefix + gatewaySocket 声明入口，例如
 *        gatewayPrefix: "/app/memopad"，gatewaySocket: "app.sock"
 *      socket 文件放已安装应用的 target 目录下 → /var/apps/memopad/target/app.sock
 *   2) 网关先校验 NAS 登录态，再把请求转发到那个 socket，并带上
 *        X-Trim-Userid / X-Trim-Isadmin / X-Trim-Username
 *   3) **转发时路径不剥前缀**：`GET /app/myapp/list` 原样交给应用。
 *      这一点最容易踩：不做处理的话所有请求都会落到 SPA 兜底的 index.html，
 *      表现是"接口全返回 HTML"，报错却是 JSON 解析失败。
 *   4) Docker 应用同样适用：把 ${TRIM_APPDEST} 挂进容器，容器里的服务
 *      在那个目录下创建 socket 即可。
 *
 * 所以这里做三件事：
 *   - 剥前缀：socket 入口在交给 Hono 之前把 /app/memopad 去掉；
 *   - 记前缀：塞一个 x-memopad-prefix 头，下游生成 URL 时照着加；
 *   - 双向改写正文里的 /api/files/ 图片地址（见 rewrite*）。
 *
 * 端口入口（冒号 3080）不经过这一层，前缀为空，行为与 2.1.5 完全一致 ——
 * 这是刻意的：网关没起来、或者用户就爱用端口，两边都得能用。
 */

import { AsyncLocalStorage } from 'node:async_hooks'

/** 去掉结尾斜杠；空串表示"没有前缀"（端口直连） */
export function normalizePrefix(v: string): string {
  const s = String(v || '').trim()
  if (!s || s === '/') return ''
  return ('/' + s.replace(/^\/+/, '')).replace(/\/+$/, '')
}

/** 网关注册的公开路径。没设环境变量时按 /app/memopad 走（只在 socket 模式下用得到） */
export const GATEWAY_PREFIX = normalizePrefix(process.env.MEMOPAD_GATEWAY_PREFIX || '/app/memopad')

/**
 * 要监听的 Unix Socket 绝对路径。容器里通常是 /app/target/app.sock
 * （宿主 /var/apps/memopad/target/app.sock，由 compose 挂 TRIM_APPDEST 进来）。
 * 为空表示不启用网关，只跑端口。
 */
export const GATEWAY_SOCKET = String(process.env.MEMOPAD_GATEWAY_SOCKET || '').trim()

/**
 * 当前请求该用的前缀。
 * 只认我们自己注入的头，**不读客户端的 X-Forwarded-Prefix**：
 * 那个头谁都能伪造，拿它拼进页面会导致开放重定向。
 */
export function prefixOf(c: { req: { header: (k: string) => string | undefined } }): string {
  return normalizePrefix(c.req.header('x-memopad-prefix') || '')
}

/** 内部路径 → 浏览器可访问的路径。'' 前缀时原样返回，所以直连部署零改动 */
export function pub(c: { req: { header: (k: string) => string | undefined } }, p: string): string {
  const pre = prefixOf(c)
  if (!pre) return p
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) return p
  return pre + (p.startsWith('/') ? p : '/' + p)
}

/**
 * 正文里存的是 `/api/files/xxx` 这种**绝对路径**（历史数据也是）。
 * 在网关下浏览器会把它解析到站点根，丢掉 /app/memopad，结果图全裂。
 *
 * 处理办法：不动数据库，只在 API 边界做双向改写 ——
 *   出（发给浏览器）：/api/files/  →  /app/memopad/api/files/
 *   入（存进数据库）：/app/memopad/api/files/  →  /api/files/
 * 这样车上跑的、库里存的都是干净的老格式，换部署方式也不会污染数据。
 */
const FILE_SRC = /(src|href)="\/api\//g

export function rewriteForClient(html: string, prefix: string): string {
  if (!prefix || typeof html !== 'string') return html
  return html.replace(FILE_SRC, `$1="${prefix}/api/`)
}

export function rewriteForStore(html: string, prefix: string): string {
  if (!prefix || typeof html !== 'string') return html
  const esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return html.replace(new RegExp(`(src|href)="${esc}/api/`, 'g'), '$1="/api/')
}

type FetchLike = (req: Request) => Promise<Response> | Response

/**
 * 为什么用 AsyncLocalStorage 而不是到处传 Hono context：
 * 生成 URL 的代码散在 toNote()、插件运行时、分享页模板、附件上传返回值里，
 * 其中很多拿不到 c（比如插件的 ctx.notes.get）。ALS 能在剥前缀那一层
 * 埋一次，下游任何深度都能取到当前请求的前缀，且天然按请求隔离、不会串。
 * 端口入口不 run，读出来就是 '' —— 直连行为与 2.1.5 一模一样。
 */
const als = new AsyncLocalStorage<{ prefix: string }>()

export function currentPrefix(): string {
  return als.getStore()?.prefix || ''
}

export function runWithPrefix<T>(prefix: string, fn: () => T): T {
  return als.run({ prefix: normalizePrefix(prefix) }, fn)
}

/** 无 context 版本的 pub：给 toNote / 插件运行时 / 模板用 */
export function prefixed(p: string): string {
  const pre = currentPrefix()
  if (!pre) return p
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) return p
  return pre + (p.startsWith('/') ? p : '/' + p)
}

/**
 * 包一层：把网关转来的 /app/memopad/xxx 变成 /xxx 再交给 Hono，
 * 同时注入 x-memopad-prefix 供下游生成 URL。
 *
 * 两个细节：
 *   - `/app/memopad`（不带尾斜杠）要 302 到 `/app/memopad/`。页面里资源用的是
 *     相对路径，少了这个斜杠浏览器会把 assets 解析到 /app/ 下去，整页白屏。
 *   - 前缀之外的路径一律 404，别把网关当成能访问全站的后门。
 */
export function withGatewayPrefix(inner: FetchLike, prefix: string, socketPath: string): FetchLike {
  return async (req: Request) => {
    let url: URL
    try {
      url = new URL(req.url)
    } catch {
      return new Response('bad request', { status: 400 })
    }
    const p = url.pathname

    if (!prefix) return inner(req)

    if (p === prefix) {
      // 带斜杠跳一次，且保留 query
      return new Response(null, { status: 302, headers: { Location: prefix + '/' + url.search } })
    }
    if (!p.startsWith(prefix + '/')) {
      return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })
    }

    const rest = p.slice(prefix.length) || '/'
    const next = new URL(req.url)
    next.pathname = rest

    const headers = new Headers(req.headers)
    headers.set('x-memopad-prefix', prefix)
    // 网关自己会带这两个头；顺手把 socket 路径也报上去，排查时一眼能看出走的是哪条入口
    headers.set('x-memopad-via', 'gateway')
    if (socketPath) headers.set('x-memopad-socket', socketPath)

    const init: RequestInit & { duplex?: 'half' } = { method: req.method, headers }
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.body) {
      init.body = req.body
      init.duplex = 'half'
    }
    const innerReq = new Request(next.toString(), init as RequestInit)
    const res = await runWithPrefix(prefix, () => inner(innerReq))
    return prefixResponse(res, prefix)
  }
}

/**
 * 服务端直出的 HTML（分享页 /p/xxx、插件页、错误页）里写的是 `/p/xxx`、`/api/files/`
 * 这种站点根绝对路径。网关下浏览器会把它解析到站点根，前缀一丢就全 404。
 *
 * 统一在响应出口补一次，而不是去改几十处模板：
 *   - 只动 text/html，且必须是未压缩的（gzip 过的 body 改不了）
 *   - 已经带前缀的跳过，避免二次叠加
 *   - 内容变了要删 content-length / etag，否则浏览器拿到截断的页面
 * 前端 bundle 不靠这个：vite 用相对 base 生成的 ./assets/xx.js 天然带前缀。
 */
async function prefixResponse(res: Response, prefix: string): Promise<Response> {
  if (!prefix) return res

  // 3xx 的 Location 同理：`/p/xxx` 要变成 `/app/memopad/p/xxx`
  const loc = res.headers.get('location')
  if (res.status >= 300 && res.status < 400 && loc && loc.startsWith('/') && !loc.startsWith('//')) {
    if (loc.startsWith(prefix + '/')) return res
    const h = new Headers(res.headers)
    h.set('location', prefix + loc)
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h })
  }

  const ct = res.headers.get('content-type') || ''
  if (!/text\/html/i.test(ct)) return res
  if (res.headers.get('content-encoding')) return res

  const esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(\\s(?:href|src|action))="/(?!/)(?!${esc}/)`, 'g')

  const html = await res.text()
  const fixed = html.replace(re, `$1="${prefix}/`)
  const h = new Headers(res.headers)
  h.delete('content-length')
  if (fixed !== html) {
    // 内容变了，缓存标签必须作废
    h.delete('etag')
    h.delete('last-modified')
  }
  return new Response(fixed, { status: res.status, statusText: res.statusText, headers: h })
}
