/**
 * 账号与会话（v0.8）
 * ------------------------------------------------------------------
 * 定位：**只在"多用户"开关打开时才生效**。关着的时候这个文件几乎不参与请求。
 *
 * 安全上做了什么（诚实版，不吹）：
 *   - 口令用 scrypt（Node 内置，无需额外依赖）加盐存，比对用 timingSafeEqual；
 *   - 会话是随机 token 存库 + HttpOnly Cookie，30 天过期，登出即删；
 *   - 登录失败按"账号+IP"计数，5 次后锁 1 分钟，挡住最朴素的爆破。
 * 没做什么：
 *   - 没有 CSRF token（靠 SameSite=Lax + 全部写操作是 JSON，跨站表单发不出 application/json）；
 *   - 没有二次验证、没有密码找回（自托管，忘了就自己改库，文档里写清楚）。
 */
import crypto from 'node:crypto'
import { getMainDb } from '../db.js'

export type UserRow = {
  id: string
  username: string
  pass_hash: string
  role: string
  created_at: string
  last_login_at: string | null
}

export const SESSION_COOKIE = 'mp_session'
const SESSION_DAYS = 30

/** scrypt 参数：N=16384 是 Node 默认，够用且登录耗时 ~30ms */
function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(password, salt, 32).toString('hex')
  return `${salt}:${hash}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':')
  if (!salt || !hash) return false
  const calc = crypto.scryptSync(password, salt, 32)
  const want = Buffer.from(hash, 'hex')
  return calc.length === want.length && crypto.timingSafeEqual(calc, want)
}

export function userCount(): number {
  return (getMainDb().prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n
}

export function createUser(username: string, password: string, role = 'user'): UserRow {
  const db = getMainDb()
  const id = crypto.randomUUID()
  db.prepare('INSERT INTO users (id, username, pass_hash, role, created_at) VALUES (?, ?, ?, ?, ?)').run(
    id, username, hashPassword(password), role, new Date().toISOString(),
  )
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow
}

export function findUserByName(username: string): UserRow | undefined {
  return getMainDb()
    .prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE')
    .get(username) as UserRow | undefined
}

export function createSession(userId: string): string {
  const token = crypto.randomBytes(32).toString('hex')
  const now = Date.now()
  getMainDb()
    .prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(token, userId, new Date(now).toISOString(), new Date(now + SESSION_DAYS * 864e5).toISOString())
  return token
}

export function sessionUser(token: string | undefined | null): UserRow | null {
  if (!token) return null
  const db = getMainDb()
  const row = db
    .prepare(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token = ? AND s.expires_at > ?`,
    )
    .get(token, new Date().toISOString()) as UserRow | undefined
  return row ?? null
}

export function destroySession(token: string | undefined | null): void {
  if (!token) return
  getMainDb().prepare('DELETE FROM sessions WHERE token = ?').run(token)
}

/** 顺手清过期会话：登录时调一次就够，不需要定时任务 */
export function sweepSessions(): void {
  getMainDb().prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString())
}

/** 登录限速：内存计数，进程重启就清空（重启本身已经是更强的"锁"了） */
const attempts = new Map<string, { count: number; until: number }>()

export function tooManyAttempts(key: string): boolean {
  const rec = attempts.get(key)
  if (!rec) return false
  if (rec.until > Date.now()) return true
  if (rec.count >= 5) return false
  return false
}

export function noteFailedAttempt(key: string): void {
  const rec = attempts.get(key) || { count: 0, until: 0 }
  rec.count += 1
  if (rec.count >= 5) {
    rec.until = Date.now() + 60_000
    rec.count = 0
  }
  attempts.set(key, rec)
}

export function clearAttempts(key: string): void {
  attempts.delete(key)
}

/** 口令强度：只拦"太短"和"纯数字"，不搞一堆让人恼火的规则 */
export function checkPasswordStrength(pw: string): string | null {
  if (typeof pw !== 'string' || pw.length < 6) return '口令至少 6 位'
  if (pw.length > 128) return '口令太长'
  if (/^\d+$/.test(pw)) return '不要用纯数字'
  return null
}

/** 改口令：顺带清掉该用户所有会话，逼所有设备重新登录 */
export function setPassword(userId: string, password: string): void {
  const db = getMainDb()
  db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(hashPassword(password), userId)
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId)
}

export function touchLogin(userId: string): void {
  getMainDb().prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(new Date().toISOString(), userId)
}

/** 用户清单（不含口令哈希），只给管理员看 */
export function listUsers(): Array<{ id: string; username: string; role: string; createdAt: string; lastLoginAt: string | null }> {
  return (getMainDb().prepare('SELECT id, username, role, created_at, last_login_at FROM users ORDER BY created_at').all() as any[])
    .map((r) => ({ id: r.id, username: r.username, role: r.role, createdAt: r.created_at, lastLoginAt: r.last_login_at }))
}
