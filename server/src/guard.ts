/**
 * 管理员校验（v0.15）
 * ------------------------------------------------------------------
 * 之前备份/开关/用户管理这些"能改全机器状态"的接口，在多用户模式下只靠文档说"仅管理员"，
 * 代码层谁登录都能调。这版补上真正的门。
 *
 * 三个放行条件（任一）：
 *   1) 没开多用户（单机/单用户，机器的主人就是管理员，没必要再登录一次）；
 *   2) 关了 adminOnly 开关（明确知道自己在共享环境里放弃这层保护）；
 *   3) 当前会话的账号 role = 'admin'。
 */
import type { Context, Next } from 'hono'
import { getCookie } from 'hono/cookie'
import { SESSION_COOKIE, sessionUser } from './auth/accounts.js'
import { flagOn } from './config/flags.js'

export async function adminOnly(c: Context, next: Next) {
  if (!flagOn('multiUser')) return next()
  if (!flagOn('adminOnly')) return next()
  const me = sessionUser(getCookie(c, SESSION_COOKIE))
  if (!me) return c.json({ error: '未登录', code: 'UNAUTHENTICATED' }, 401)
  if (me.role !== 'admin') return c.json({ error: '只有管理员能做这个操作', code: 'FORBIDDEN' }, 403)
  return next()
}
