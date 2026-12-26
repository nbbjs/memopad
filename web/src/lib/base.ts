/**
 * 统一网关基址（v2.2.0）
 * ==================================================================
 * 飞牛网关把 MemoPad 挂在 `/app/memopad/` 下，而且**不剥前缀**。
 * 前端如果继续写死 `fetch('/api/notes')`，请求会打到站点根，那是飞牛自己的
 * 首页，拿回来一段 HTML —— 表现就是"所有接口都报 JSON 解析失败"。
 *
 * 所以所有出站路径都过一遍 here()：
 *   - 网关下：location.pathname = /app/memopad/  → /app/memopad/api/notes
 *   - 直连时：location.pathname = /             → /api/notes
 *
 * 用"从 location 推断"而不是靠构建期注入环境变量：同一份产物既能在
 * 应用中心点开，也能用 NAS-IP:3080 直连，不需要打两个包。
 * SPA 没有前端路由，文档地址永远是 / 或 /app/memopad/，所以推断是稳的。
 */
const m = window.location.pathname.match(/^(\/app\/[^/]+)(?:\/|$)/)

/** 站点根相对路径要加的前缀，直连时为空串 */
export const PREFIX = m ? m[1] : ''

/** 给站点根相对路径补上前缀。绝对地址（http://…、//cdn）和相对段（./、a/b）原样返回 */
export function here(p: string): string {
  if (!PREFIX) return p
  if (/^[a-z][a-z0-9+.-]*:/i.test(p) || p.startsWith('//')) return p
  if (!p.startsWith('/')) return p
  return PREFIX + p
}
