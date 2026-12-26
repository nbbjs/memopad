/**
 * 分享接口（v0.9 起，v0.10 扩展，需要登录）
 *   POST   /api/shares    { kind:'note'|'tag'|'site'|'file', id?, tags?, title?, days?, password? }
 *   GET    /api/shares    → 我创建的分享（含浏览量、是否有口令、有效期）
 *   DELETE /api/shares/:slug
 *
 * 公开访问不走这里，走 /p/:slug（见 public.ts）。
 */
import { Hono } from 'hono'
import { createShare, listShares, revokeShare, setSharePassword } from '../shares.js'
import { currentOwner, getDb } from '../db.js'
import { flagOn } from '../config/flags.js'

const router = new Hono()

/** 分享整体也受一个开关控制（默认开）：不想让这台机器对外暴露任何东西就关掉 */
function ensureEnabled(c: any) {
  if (!flagOn('share')) return c.json({ error: '分享功能未开启（设置 → 高级功能）' }, 403)
  return null
}

router.get('/', (c) => {
  const bad = ensureEnabled(c)
  if (bad) return bad
  const owner = currentOwner() || ''
  return c.json(
    listShares(owner).map((s) => ({
      slug: s.slug,
      kind: s.kind,
      targetId: s.target_id,
      title: s.title,
      hasPassword: Boolean(s.pass_hash),
      createdAt: s.created_at,
      expiresAt: s.expires_at,
      views: s.views,
      url: `/p/${s.slug}`,
    })),
  )
})

router.post('/', async (c) => {
  const bad = ensureEnabled(c)
  if (bad) return bad
  const body = await c.req.json().catch(() => ({}))
  const kind = ['note', 'tag', 'site', 'file'].includes(body.kind) ? (body.kind as 'note' | 'tag' | 'site' | 'file') : null
  if (!kind) return c.json({ error: 'kind 只能是 note / tag / site / file' }, 400)

  const db = getDb()
  const days = Math.max(0, Math.min(3650, Number(body.days) || 0))

  // 口令：开关没开就直接拒，而不是"悄悄忽略"——用户以为加了锁其实没加，比报错危险得多
  let password: string | null = null
  if (body.password) {
    if (!flagOn('sharePassword')) return c.json({ error: '分享口令未开启（设置 → 高级功能）' }, 403)
    password = String(body.password)
    if (password.length < 4 || password.length > 32) return c.json({ error: '口令长度 4–32 位' }, 400)
  }

  if (kind === 'note') {
    const id = String(body.id || '').trim()
    if (!id) return c.json({ error: '缺少 id' }, 400)
    const note = db.prepare('SELECT id, title FROM notes WHERE id = ? AND deleted_at IS NULL').get(id) as
      | { id: string; title: string }
      | undefined
    if (!note) return c.json({ error: '便签不存在' }, 404)
    const share = createShare(currentOwner() || '', { kind, targetId: id, title: note.title, days, password })
    return c.json({ slug: share.slug, url: `/p/${share.slug}`, expiresAt: share.expires_at, hasPassword: Boolean(password) }, 201)
  }

  if (kind === 'tag') {
    const id = String(body.id || '').trim()
    if (!id) return c.json({ error: '缺少标签名' }, 400)
    const hit = db.prepare('SELECT id, name FROM tags WHERE name = ? COLLATE NOCASE').get(id) as
      | { id: string; name: string }
      | undefined
    if (!hit) return c.json({ error: '标签不存在' }, 404)
    const share = createShare(currentOwner() || '', { kind, targetId: hit.name, title: `#${hit.name}`, days, password })
    return c.json({ slug: share.slug, url: `/p/${share.slug}`, expiresAt: share.expires_at, hasPassword: Boolean(password) }, 201)
  }

  if (kind === 'site') {
    if (!flagOn('shareSite')) return c.json({ error: '站点分享未开启（设置 → 高级功能）' }, 403)
    const tags = Array.isArray(body.tags)
      ? Array.from(new Set(body.tags.map((t: unknown) => String(t).trim()).filter(Boolean))).slice(0, 8)
      : []
    const noteIds = Array.isArray(body.noteIds)
      ? Array.from(new Set(body.noteIds.map((t: unknown) => String(t).trim()).filter(Boolean))).slice(0, 200)
      : []
    if (tags.length === 0 && noteIds.length === 0) return c.json({ error: '站点至少要选一个标签或一条便签' }, 400)

    // 只保留真实存在的标签名，避免分享页里出现"选了但查不到"的空标签
    const existing = tags.length
      ? (db
          .prepare(`SELECT name FROM tags WHERE name COLLATE NOCASE IN (${tags.map(() => '?').join(',')})`)
          .all(...tags) as Array<{ name: string }>).map((r) => r.name)
      : []

    const title = String(body.title || '').trim().slice(0, 60) || '我的备忘站点'
    const share = createShare(currentOwner() || '', {
      kind,
      targetId: existing.join(',') || 'notes',
      title,
      payload: { tags: existing, noteIds },
      days,
      password,
    })
    return c.json({ slug: share.slug, url: `/p/${share.slug}`, expiresAt: share.expires_at, hasPassword: Boolean(password) }, 201)
  }

  // kind === 'file'
  if (!flagOn('shareFile')) return c.json({ error: '附件分享未开启（设置 → 高级功能）' }, 403)
  const filename = String(body.id || '').trim()
  if (!filename) return c.json({ error: '缺少附件文件名' }, 400)
  const file = db.prepare('SELECT filename, mime, size FROM attachments WHERE filename = ?').get(filename) as
    | { filename: string; mime: string; size: number }
    | undefined
  if (!file) return c.json({ error: '附件不存在' }, 404)
  const share = createShare(currentOwner() || '', {
    kind,
    targetId: file.filename,
    title: file.filename,
    payload: { mime: file.mime, size: file.size },
    days,
    password,
  })
  return c.json({ slug: share.slug, url: `/p/${share.slug}`, expiresAt: share.expires_at, hasPassword: Boolean(password) }, 201)
})

/** 改口令（v0.11）：传空字符串 = 去掉口令；改完旧 cookie 自动失效 */
router.patch('/:slug/password', async (c) => {
  const bad = ensureEnabled(c)
  if (bad) return bad
  if (!flagOn('sharePassword')) return c.json({ error: '分享口令未开启（设置 → 高级功能）' }, 403)
  const body = await c.req.json().catch(() => ({}))
  const raw = body.password
  if (raw !== undefined && raw !== null && String(raw).length > 32) return c.json({ error: '口令最长 32 位' }, 400)
  const pwd = raw === undefined || raw === null || String(raw) === '' ? null : String(raw)
  if (pwd && pwd.length < 4) return c.json({ error: '口令至少 4 位' }, 400)
  const ok = setSharePassword(currentOwner() || '', c.req.param('slug'), pwd)
  return ok ? c.json({ ok: true, hasPassword: Boolean(pwd) }) : c.json({ error: '没有这条分享' }, 404)
})

router.delete('/:slug', (c) => {
  const bad = ensureEnabled(c)
  if (bad) return bad
  const ok = revokeShare(currentOwner() || '', c.req.param('slug'))
  return ok ? c.json({ ok: true }) : c.json({ error: '没有这条分享' }, 404)
})

export default router
