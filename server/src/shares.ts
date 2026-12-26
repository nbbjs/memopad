/**
 * 分享链接（v0.9 起，v0.10 扩展）
 * ------------------------------------------------------------------
 * 形态：一条 slug → (主人, 类型, 目标)。slug 是不可猜的 12 位基32串。
 * 放在主库，因为公开访问时没有登录态，得先凭 slug 找到主人再进他的库取内容。
 *
 * v0.10 支持四种分享：
 *   note  单条便签
 *   tag   一个标签下的便签列表
 *   site  目录式小站点（多个标签 / 指定便签组成一页，点开进正文）
 *   file  单个附件（图片直接看，其它给下载）
 *
 * 安全取舍：
 *   - 只读：公开端没有任何写操作，连"点赞"都没有；
 *   - 可撤销：删一条记录就彻底失效，slug 不会被复用；
 *   - 口令（可选）：库中只存 scrypt 散列 + 盐，不存明文；验证通过后发一个 HMAC 签名的 cookie。
 *     撤销口令只能靠撤销整条分享——这符合"轻量"定位，别把它当网盘权限系统用。
 */
import crypto from 'node:crypto'
import { getMainDb, runAsOwner } from './db.js'

export type ShareKind = 'note' | 'tag' | 'site' | 'file'

export type ShareRow = {
  slug: string
  owner_id: string
  kind: ShareKind
  target_id: string
  /** 站点标题 / 便签标题缓存，公开页优先用它 */
  title: string | null
  /** site 专用：JSON { tags: string[], noteIds?: string[] } */
  payload: string | null
  pass_hash: string | null
  pass_salt: string | null
  created_at: string
  expires_at: string | null
  views: number
}

const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz' // 去掉了 0/1/i/l/o，抄写不易错

function newSlug(len = 12): string {
  const bytes = crypto.randomBytes(len)
  let out = ''
  for (let i = 0; i < len; i++) out += ALPHABET[bytes[i] % ALPHABET.length]
  return out
}

export type CreateShareOptions = {
  kind: ShareKind
  targetId: string
  title?: string | null
  payload?: unknown
  days?: number
  password?: string | null
}

export function createShare(ownerId: string, opts: CreateShareOptions): ShareRow {
  const db = getMainDb()
  let slug = newSlug()
  // 撞车概率极低，但既然能查就查一下，别留"理论上会覆盖"的坑
  while (db.prepare('SELECT 1 FROM shares WHERE slug = ?').get(slug)) slug = newSlug()

  const now = new Date()
  const days = Number(opts.days) || 0
  const expires = days > 0 ? new Date(now.getTime() + days * 864e5).toISOString() : null

  let passHash: string | null = null
  let passSalt: string | null = null
  if (opts.password) {
    passSalt = crypto.randomBytes(16).toString('hex')
    passHash = crypto.scryptSync(opts.password, passSalt, 32).toString('hex')
  }

  db.prepare(
    `INSERT INTO shares (slug, owner_id, kind, target_id, title, payload, pass_hash, pass_salt, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    slug,
    ownerId,
    opts.kind,
    opts.targetId,
    opts.title ?? null,
    opts.payload === undefined || opts.payload === null ? null : JSON.stringify(opts.payload),
    passHash,
    passSalt,
    now.toISOString(),
    expires,
  )
  return db.prepare('SELECT * FROM shares WHERE slug = ?').get(slug) as ShareRow
}

/** 取一条有效分享；过期就当没有（顺手删掉，避免表越攒越大） */
export function getShare(slug: string): ShareRow | null {
  const db = getMainDb()
  const row = db.prepare('SELECT * FROM shares WHERE slug = ?').get(slug) as ShareRow | undefined
  if (!row) return null
  if (row.expires_at && row.expires_at <= new Date().toISOString()) {
    db.prepare('DELETE FROM shares WHERE slug = ?').run(slug)
    return null
  }
  return row
}

export function listShares(ownerId: string): ShareRow[] {
  return getMainDb()
    .prepare('SELECT * FROM shares WHERE owner_id = ? ORDER BY created_at DESC')
    .all(ownerId) as ShareRow[]
}

export function revokeShare(ownerId: string, slug: string): boolean {
  const res = getMainDb().prepare('DELETE FROM shares WHERE slug = ? AND owner_id = ?').run(slug, ownerId)
  return res.changes > 0
}

export function bumpViews(slug: string): void {
  getMainDb().prepare('UPDATE shares SET views = views + 1 WHERE slug = ?').run(slug)
}

/**
 * 改口令（v0.11）：password 传空 = 去掉口令。
 * 为什么改完旧 cookie 就失效：解锁 cookie 的签名把 pass_hash 也算进去了，
 * 换了散列签名对不上，等于自动把老访客踢下线——这正好是我们想要的效果。
 */
export function setSharePassword(ownerId: string, slug: string, password: string | null): boolean {
  const db = getMainDb()
  const row = db.prepare('SELECT slug FROM shares WHERE slug = ? AND owner_id = ?').get(slug, ownerId)
  if (!row) return false
  if (!password) {
    db.prepare('UPDATE shares SET pass_hash = NULL, pass_salt = NULL WHERE slug = ?').run(slug)
    return true
  }
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(password, salt, 32).toString('hex')
  db.prepare('UPDATE shares SET pass_hash = ?, pass_salt = ? WHERE slug = ?').run(hash, salt, slug)
  return true
}

/** 在分享主人的身份下执行（公开页要用它去拿内容） */
export function asShareOwner<T>(share: ShareRow, fn: () => T): T {
  return runAsOwner(share.owner_id || null, fn)
}

/* ------------------------------------------------------------------ *
 * 口令
 * ------------------------------------------------------------------ */

export function hasPassword(share: ShareRow): boolean {
  return Boolean(share.pass_hash && share.pass_salt)
}

export function checkPassword(share: ShareRow, password: string): boolean {
  if (!hasPassword(share)) return true
  const calc = crypto.scryptSync(password, share.pass_salt!, 32)
  const expect = Buffer.from(share.pass_hash!, 'hex')
  if (calc.length !== expect.length) return false
  return crypto.timingSafeEqual(calc, expect)
}

/**
 * 解锁 cookie 的签名密钥：第一次用到时随机生成并落到主库 app_settings。
 * 这样重启不会把所有已解锁的访客踢掉，也不需要用户配置任何东西。
 */
function secret(): string {
  const db = getMainDb()
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'share_secret'").get() as
    | { value: string }
    | undefined
  if (row?.value) return row.value
  const value = crypto.randomBytes(32).toString('hex')
  db.prepare("INSERT INTO app_settings (key, value, updated_at) VALUES ('share_secret', ?, ?)").run(
    value,
    new Date().toISOString(),
  )
  return value
}

/** cookie 名带 slug，避免"解开 A 就等于解开 B" */
export function unlockCookieName(slug: string): string {
  return `mpu_${slug}`
}

export function unlockToken(share: ShareRow): string {
  // 把口令散列也算进签名：改口令（或换一条分享）后旧 cookie 自动失效
  return crypto.createHmac('sha256', secret()).update(`${share.slug}:${share.pass_hash}`).digest('hex').slice(0, 32)
}

export function isUnlocked(share: ShareRow, cookieValue: string | undefined): boolean {
  if (!hasPassword(share)) return true
  if (!cookieValue) return false
  const expect = unlockToken(share)
  if (cookieValue.length !== expect.length) return false
  return crypto.timingSafeEqual(Buffer.from(cookieValue), Buffer.from(expect))
}

/** 简单的失败计数：同一条分享 10 分钟内错 10 次就先锁 10 分钟（内存态，重启清零） */
const failures = new Map<string, { count: number; until: number }>()

export function passwordLocked(slug: string): boolean {
  const rec = failures.get(slug)
  if (!rec) return false
  if (Date.now() > rec.until) {
    failures.delete(slug)
    return false
  }
  return rec.count >= 10
}

export function notePasswordFailure(slug: string): void {
  const now = Date.now()
  const rec = failures.get(slug) ?? { count: 0, until: now + 600_000 }
  rec.count += 1
  rec.until = now + 600_000
  failures.set(slug, rec)
}
