/**
 * 账号接口（v0.8）
 *   GET  /api/auth/me         → 当前身份 + 多用户开关状态（前端用来决定要不要显示登录页）
 *   POST /api/auth/bootstrap  → 首次创建管理员（只在库里一个用户都没有时可用）
 *   POST /api/auth/login      → 登录，发 Cookie
 *   POST /api/auth/logout     → 登出
 *   POST /api/auth/password   → 改自己的口令
 *
 * 注意：这个路由**不经过** authGuard（见 index.ts 的白名单），自己判断状态。
 */
import { Hono } from 'hono'
import type { Context } from 'hono'
import { getConnInfo } from '@hono/node-server/conninfo'
import { setCookie, deleteCookie, getCookie } from 'hono/cookie'
import {
  SESSION_COOKIE,
  createSession,
  createUser,
  findUserByName,
  sweepSessions,
  userCount,
  verifyPassword,
  checkPasswordStrength,
  destroySession,
  sessionUser,
  tooManyAttempts,
  noteFailedAttempt,
  clearAttempts,
  setPassword,
  touchLogin,
} from '../auth/accounts.js'
import { flagOn } from '../config/flags.js'
import { currentOwner } from '../db.js'
import { listUsers } from '../auth/accounts.js'
import { runAsOwner } from '../db.js'
import { seedUserFromMainDb } from '../auth/seed.js'

const router = new Hono()

/**
 * 限速用的客户端标识（2.3.9）
 * ------------------------------------------------------------------
 * 原来直接读 `X-Forwarded-For`：这个头客户端想写什么写什么，每换一个值就是一个新桶，
 * "5 次/分钟"的登录锁定等于没设。现在默认只认 TCP 对端地址：
 *   - 直连端口：就是对端真实 IP，伪造头无效
 *   - 走飞牛网关 / 本机反代：对端是回环或 unix socket，区分不出是谁 → 退化成只按用户名记
 *     （同一个人狂试仍会被锁，别人不受牵连，比"全局限流"可用）
 * 只有反代确实会清洗 XFF 时，才用 MEMOPAD_TRUST_PROXY=1 打开信任。
 */
function clientAddr(c: Context): string {
  if (process.env.MEMOPAD_TRUST_PROXY === '1') {
    const xff = (c.req.header('x-forwarded-for') || '').split(',')[0].trim()
    if (xff) return xff
    const real = c.req.header('x-real-ip')
    if (real) return real.trim()
  }
  try {
    return getConnInfo(c).remote.address || ''
  } catch {
    return ''
  }
}

/** 回环 / unix socket（网关、本机反代）都算"分不清人" */
function isLocalAddr(addr: string): boolean {
  if (!addr) return true
  return addr === '::1' || addr === '::' || /^127\./.test(addr) || addr.startsWith('::ffff:127.')
}

function rateKey(c: Context, name: string): string {
  const addr = clientAddr(c)
  return `${name}@${isLocalAddr(addr) ? 'local' : addr}`
}

/**
 * 会话 cookie 选项（2.3.9）
 * 加 Secure 的判断：走 https（含反代透传 x-forwarded-proto）才加。
 * 内网 http://NAS-IP:3000 直连时加 Secure 会让浏览器直接丢掉 cookie = 登不进去，
 * 所以不能无条件加。
 */
function sessionCookieOpts(c: Context) {
  const proto = (c.req.header('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase()
  let https = proto === 'https'
  if (!https) {
    try { https = new URL(c.req.url).protocol === 'https:' } catch { https = false }
  }
  return {
    httpOnly: true,
    sameSite: 'Lax' as const,
    path: '/',
    maxAge: 30 * 86400,
    ...(https ? { secure: true } : {}),
  }
}

router.get('/me', (c) => {
  const enabled = flagOn('multiUser')
  const token = getCookie(c, SESSION_COOKIE)
  const me = enabled ? sessionUser(token) : null
  return c.json({
    multiUser: enabled,
    needsBootstrap: enabled && userCount() === 0,
    /** 登录页要不要出现「注册」入口（v2.3.0） */
    allowRegister: enabled && flagOn('allowRegister'),
    // 单人模式下不暴露任何账号信息，行为与 v0.7 完全一致
    user: me ? { id: me.id, username: me.username, role: me.role } : null,
    owner: currentOwner(),
  })
})

router.post('/bootstrap', async (c) => {
  if (!flagOn('multiUser')) return c.json({ error: '多用户模式未开启' }, 400)
  if (userCount() > 0) return c.json({ error: '已经有账号了，请直接登录' }, 409)
  const body = await c.req.json().catch(() => ({}))
  const username = String(body.username || '').trim()
  if (!/^[a-zA-Z0-9_\u4e00-\u9fa5]{2,24}$/.test(username)) return c.json({ error: '用户名 2-24 位，字母数字下划线或中文' }, 400)
  const bad = checkPasswordStrength(body.password)
  if (bad) return c.json({ error: bad }, 400)
  const user = createUser(username, body.password, 'admin')
  // 单人模式里已经攒了便签的话，把它们搬进第一个管理员的库（详见 auth/seed.ts）
  try {
    runAsOwner(user.id, () => {
      const moved = seedUserFromMainDb()
      if (moved) console.log(`[auth] 已把单人模式的 ${moved} 条便签搬给 ${user.username}`)
    })
  } catch (err) {
    console.error('[auth] 单人数据搬迁失败（不影响使用）:', (err as Error).message)
  }
  const token = createSession(user.id)
  setCookie(c, SESSION_COOKIE, token, sessionCookieOpts(c))
  return c.json({ ok: true, user: { id: user.id, username: user.username, role: user.role } })
})

router.post('/login', async (c) => {
  if (!flagOn('multiUser')) return c.json({ error: '多用户模式未开启' }, 400)
  const body = await c.req.json().catch(() => ({}))
  const username = String(body.username || '').trim()
  const password = String(body.password || '')
  const key = rateKey(c, username)
  if (tooManyAttempts(key)) return c.json({ error: '尝试太频繁，请 1 分钟后再试' }, 429)

  const user = findUserByName(username)
  if (!user || !verifyPassword(password, user.pass_hash)) {
    noteFailedAttempt(key)
    return c.json({ error: '用户名或口令不对' }, 401)
  }
  clearAttempts(key)
  sweepSessions()
  const token = createSession(user.id)
  touchLogin(user.id)
  setCookie(c, SESSION_COOKIE, token, sessionCookieOpts(c))
  return c.json({ ok: true, user: { id: user.id, username: user.username, role: user.role } })
})

/**
 * 自助注册（v2.3.0）
 * ------------------------------------------------------------------
 * 场景：飞牛管理员把 MemoPad 的入口授权给某几个家里/同事账号之后，
 * 这些人第一次打开就是登录页，他们需要能自己注册，而不是找管理员开号。
 *
 * 三道约束：
 *   1) 只在 multiUser 开启时可用；
 *   2) 只有 allowRegister 开着才放行（管理员可在设置里关掉，改成"仅管理员添加"）；
 *   3) 注册成功直接发会话（体验上就是"注册完就进去了"），但口令强度与重名照旧拦。
 * 角色固定 user —— 提权只能由管理员在设置里改，注册接口不接受 role 参数。
 */
router.post('/register', async (c) => {
  if (!flagOn('multiUser')) return c.json({ error: '多用户模式未开启' }, 400)
  if (!flagOn('allowRegister')) return c.json({ error: '这台机器关闭了自助注册，请联系管理员开号' }, 403)
  const body = await c.req.json().catch(() => ({}))
  const username = String(body.username || '').trim()
  const password = String(body.password || '')
  if (!/^[a-zA-Z0-9_\u4e00-\u9fa5]{2,24}$/.test(username)) return c.json({ error: '用户名 2-24 位，字母数字下划线或中文' }, 400)
  const bad = checkPasswordStrength(password)
  if (bad) return c.json({ error: bad }, 400)
  if (findUserByName(username)) return c.json({ error: '用户名已存在，换一个或直接登录' }, 409)

  // 按来源限速，避免有人拿接口刷账号。
  // 2.3.9 修：原来这里 noteFailedAttempt 之后紧跟着 clearAttempts，计数永远归零 = 完全没限速。
  // 现在只在"注册成功"之后不额外加码，但计数保留：1 分钟内超过 5 次会被锁。
  const key = rateKey(c, 'register')
  if (tooManyAttempts(key)) return c.json({ error: '注册太频繁，请 1 分钟后再试' }, 429)
  noteFailedAttempt(key)

  const user = createUser(username, password, 'user')
  const token = createSession(user.id)
  touchLogin(user.id)
  setCookie(c, SESSION_COOKIE, token, sessionCookieOpts(c))
  console.log(`[auth] 新用户自助注册：${user.username}`)
  return c.json({ ok: true, user: { id: user.id, username: user.username, role: user.role } })
})

/** 用户列表 + 新建用户：只有 admin 能操作，多用户才有意义 */router.get('/users', (c) => {
  if (!flagOn('multiUser')) return c.json([])
  const me = sessionUser(getCookie(c, SESSION_COOKIE))
  if (!me || me.role !== 'admin') return c.json({ error: '需要管理员' }, 403)
  return c.json(listUsers())
})

router.post('/users', async (c) => {
  if (!flagOn('multiUser')) return c.json({ error: '多用户模式未开启' }, 400)
  const me = sessionUser(getCookie(c, SESSION_COOKIE))
  if (!me || me.role !== 'admin') return c.json({ error: '需要管理员' }, 403)
  const body = await c.req.json().catch(() => ({}))
  const username = String(body.username || '').trim()
  if (!/^[a-zA-Z0-9_\u4e00-\u9fa5]{2,24}$/.test(username)) return c.json({ error: '用户名 2-24 位，字母数字下划线或中文' }, 400)
  const bad = checkPasswordStrength(body.password)
  if (bad) return c.json({ error: bad }, 400)
  if (findUserByName(username)) return c.json({ error: '用户名已存在' }, 409)
  const user = createUser(username, body.password, body.role === 'admin' ? 'admin' : 'user')
  return c.json({ ok: true, user: { id: user.id, username: user.username, role: user.role } })
})

router.post('/logout', (c) => {
  destroySession(getCookie(c, SESSION_COOKIE))
  deleteCookie(c, SESSION_COOKIE, { path: '/' })
  return c.json({ ok: true })
})

router.post('/password', async (c) => {
  if (!flagOn('multiUser')) return c.json({ error: '多用户模式未开启' }, 400)
  const me = sessionUser(getCookie(c, SESSION_COOKIE))
  if (!me) return c.json({ error: '未登录' }, 401)
  const body = await c.req.json().catch(() => ({}))
  if (!verifyPassword(String(body.oldPassword || ''), me.pass_hash)) return c.json({ error: '原口令不对' }, 401)
  const bad = checkPasswordStrength(body.newPassword)
  if (bad) return c.json({ error: bad }, 400)
  setPassword(me.id, body.newPassword)
  return c.json({ ok: true })
})

export default router
