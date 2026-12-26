/**
 * 便签 API
 * 设计原则：所有写操作都是幂等的 PATCH，前端可以放心自动保存
 *
 * v0.2 新增
 *   - type（便签类型，插件可扩展）与 meta（插件自定义字段，JSON）
 *   - 每次写操作广播插件事件：note.created / note.updated / note.deleted
 */
import { Hono } from 'hono'
import crypto from 'node:crypto'
import { getDb, type NoteRow } from '../db.js'
import { currentPrefix, prefixed, rewriteForClient, rewriteForStore } from '../lib/gateway.js'
import { htmlToText, deriveTitle } from '../lib/text.js'
import { emitEvent, registeredNoteTypes } from '../plugins/host.js'
import { normalizeTagName, setNoteTags, tagsByNote } from './tags.js'
import { getLinks, renameReferences, resyncInbound, syncLinks } from '../links.js'
import { rowsByIds, searchNoteIds, snippetOf, tokenizeQuery } from '../search.js'
import { deleteFilesOfNote } from '../lib/attachment-files.js'

// 兼容旧的导入路径：其他模块仍可 from './routes/notes' 拿到这两个函数
export { htmlToText, deriveTitle }

const router = new Hono()

const iso = () => new Date().toISOString()



/** meta 列是 JSON 字符串，对外统一返回对象；损坏时退回空对象 */
function safeMeta(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'string') return {}
  try {
    const v = JSON.parse(raw)
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}

const TYPE_RE = /^[a-z][a-z0-9-]{1,31}$/

/** 只允许内置 note 或插件注册过的类型，防止前端塞任意字符串 */
function resolveType(v: unknown): string | null {
  if (typeof v !== 'string' || !v) return 'note'
  if (!TYPE_RE.test(v)) return null
  if (v === 'note') return 'note'
  return registeredNoteTypes().some((t) => t.name === v) ? v : null
}

/** meta 体积上限，防止插件往里塞大对象把表撑爆 */
const META_MAX = 16 * 1024

function resolveMeta(v: unknown): string | null {
  if (v === undefined) return null
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const json = JSON.stringify(v)
  return json.length > META_MAX ? null : json
}

function toNote(row: NoteRow, tags: string[] = [], images: NoteImage[] = []) {
  return {
    id: row.id,
    title: row.title,
    /**
     * v2.2.0 网关：正文里存的图片是 /api/files/xxx 绝对路径，网关下会被解析到
     * 站点根从而 404。只在这一层套前缀，库里不动（写入时 rewriteForStore 还原）。
     * 前缀为空（端口直连）时原样返回。
     */
    content: rewriteForClient(row.content, currentPrefix()),
    contentText: row.content_text,
    color: row.color,
    pinned: !!row.pinned,
    archived: !!row.archived,
    /** v2.2.6：隐藏便签。列表接口永不返回，插件按 id 仍可读取/修改 */
    hidden: !!row.hidden,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    type: row.type || 'note',
    meta: safeMeta(row.meta),
    /** 标签名数组，按字母序；v0.5 起才有，老数据是空数组 */
    tags,
    /** v2.0：卡片墙上要显示的图（最多 4 张，按上传顺序） */
    images,
    /** v0.18.0：搜索结果里正文的摘要（对齐到第一个命中词），非搜索请求不带 */
    ...((row as any)._snippet !== undefined ? { snippet: (row as any)._snippet } : {}),
  }
}

export type NoteImage = { id: string; url: string; thumbUrl: string | null; mime: string }

/** 每条便签最多给 4 张图：卡片上超过 4 张就是"再多的确看不出来"，只会拖慢首屏 */
const IMAGES_PER_NOTE = 4

/**
 * 批量取图片摘要（v2.0）
 * ------------------------------------------------------------------
 * 为什么一次查完再分组，而不是每张卡片查一次：一页 60 条便签就是 60 次查询，
 * 手机上的首屏会被这 60 次往返拖成肉眼可见的慢。
 * 只取 image/*：附件里还可能有别的东西（后续会支持文件），卡片上不显示。
 */
function imagesByNote(ids: string[]): Map<string, NoteImage[]> {
  const out = new Map<string, NoteImage[]>()
  if (!ids.length) return out
  const db = getDb()
  const ph = ids.map(() => '?').join(',')
  const rows = db.prepare(`
    SELECT id, note_id, filename, thumb, mime FROM attachments
     WHERE note_id IN (${ph}) AND mime LIKE 'image/%'
     ORDER BY created_at ASC
  `).all(...ids) as Array<{ id: string; note_id: string; filename: string; thumb: string | null; mime: string }>

  for (const r of rows) {
    const list = out.get(r.note_id) || []
    if (list.length >= IMAGES_PER_NOTE) continue
    // v2.2.4：这里必须过 prefixed —— 卡片墙的 <img> 直接吃这两个字段，
    // 漏了前缀在网关下就会被解析到飞牛站点根（/api/files/xxx）→ 404 → 破图。
    // 正文里的图走 rewriteForClient 早就是对的，唯独卡片这一层漏了。
    list.push({
      id: r.id,
      url: prefixed(`/api/files/${r.filename}`),
      // thumb 为空串表示"试过但没有"（GIF/SVG/生成失败），退回原图
      thumbUrl: r.thumb ? prefixed(`/api/files/${r.thumb}`) : null,
      mime: r.mime,
    })
    out.set(r.note_id, list)
  }
  return out
}

/** 列表 / 检索
 *  ?view=all|archived|trash  默认 all（不含归档、不含回收站）
 *  ?q=关键词                 v0.18.0 起：空格分多词，词间 AND，每词可命中标题/正文/标签
 */
router.get('/', (c) => {
  const db = getDb()
  const view = c.req.query('view') || 'all'
  const q = (c.req.query('q') || '').trim()
  const limit = Math.min(Number(c.req.query('limit') || 500), 2000)
  // v0.24：前端按需加载。offset 从 0 起，配合响应头 X-Total-Count / X-Has-More
  const offset = Math.max(Number(c.req.query('offset') || 0), 0)
  // ?tag=生活 单标签（兼容 v0.5）；?tags=生活,账单 多标签，语义是"同时具备"（AND）
  const tagsParam = (c.req.query('tags') || '').split(',').map((x) => x.trim()).filter(Boolean)
  const tagList = tagsParam.length ? tagsParam : (c.req.query('tag') || '').trim() ? [c.req.query('tag')!.trim()] : []

  const where: string[] = []
  // v2.2.6：隐藏便签在任何视图都不出现（含回收站、含搜索）。
  // 它们只有插件按 id 能碰到，主界面当它们不存在。
  where.push('hidden = 0')
  if (view === 'trash') where.push('deleted_at IS NOT NULL')
  else {
    where.push('deleted_at IS NULL')
    where.push(view === 'archived' ? 'archived = 1' : 'archived = 0')
  }

  // 按标签过滤：标签名大小写不敏感，先查出 tag_id 再 join
  let tagFilter = ''
  const tagParams: unknown[] = []
  if (tagList.length) {
    // 每个标签一个 IN 子查询，全部命中才算命中 —— 多标签就是 AND，直觉上说得通
    for (const name of tagList) {
      const t = db.prepare('SELECT id FROM tags WHERE name = ? COLLATE NOCASE').get(name) as { id: string } | undefined
      if (!t) return c.json([])        // 标签不存在 → 空列表，前端不用特殊处理
      tagFilter += ' AND n.id IN (SELECT note_id FROM note_tags WHERE tag_id = ?)'
      tagParams.push(t.id)
    }
  }

  const whereSql = where.map((w) => 'n.' + w).join(' AND ')

  // 总数：用于前端显示"共 N 条"和判断还有没有下一页。
  // offset=0 且 limit 覆盖全部时不查——省一次 COUNT
  let total = -1
  const countAll = () => {
    return (db.prepare(`SELECT COUNT(*) AS c FROM notes n WHERE ${whereSql}${tagFilter}`)
      .get(...tagParams) as { c: number }).c
  }

  let rows: NoteRow[]
  if (q) {
    // v0.18.0：多词 AND，逐词求命中集合再求交（详见 server/src/search.ts 顶部注释）
    const terms = tokenizeQuery(q)
    const ids = searchNoteIds(db, terms, { whereSql, tagFilter, tagParams, limit: limit + offset })
    total = ids.length
    rows = rowsByIds(db, ids, limit, offset) as NoteRow[]
    // 命中位置不在正文前 200 字时，卡片上只会看到无关的开头——把摘要窗口挪到命中处
    for (const r of rows as any[]) r._snippet = snippetOf(r.content_text || '', terms)
  } else {
    rows = db.prepare(`
      SELECT * FROM notes n WHERE ${whereSql}${tagFilter}
      ORDER BY n.pinned DESC, n.updated_at DESC LIMIT ? OFFSET ?
    `).all(...tagParams, limit, offset) as NoteRow[]
  }

  // 一万条 COUNT(*) 也就零点几毫秒（走 deleted_at/archived 索引），直接算准，不做估算
  if (total < 0) total = countAll()

  const tagMap = tagsByNote(rows.map((r) => r.id))
  // 响应头而不是改 body：老前端、插件、curl 脚本拿到的还是数组，零破坏
  c.header('X-Total-Count', String(total))
  c.header('X-Has-More', String(offset + rows.length < total))
  c.header('X-Offset', String(offset))
  const imgMap = imagesByNote(rows.map((r) => r.id))
  return c.json(rows.map((r) => toNote(r, tagMap.get(r.id) || [], imgMap.get(r.id) || [])))
})

router.get('/:id', (c) => {
  const row = getDb().prepare('SELECT * FROM notes WHERE id = ?').get(c.req.param('id')) as NoteRow | undefined
  if (!row) return c.json({ error: 'not found' }, 404)
  return c.json(toNote(row, tagsByNote([row.id]).get(row.id) || [], imagesByNote([row.id]).get(row.id) || []))
})

router.post('/', async (c) => {
  const body = await c.req.json().catch(() => ({}))
  const id = crypto.randomUUID()
  const ts = iso()
  const content = typeof body.content === 'string' ? rewriteForStore(body.content, currentPrefix()) : ''
  const contentText = htmlToText(content)
  // v2.2.7：随手记（底部输入条）敲的是正文，不该被自动抬成标题。
  // 显式传 keepTitleEmpty 时保留空标题，并把"别自动填标题"记进 meta，
  // 之后编辑器保存正文也不会突然冒出一个标题。
  const keepTitleEmpty = body.keepTitleEmpty === true
  const title = keepTitleEmpty ? String(body.title || '').slice(0, 120) : deriveTitle(body.title || '', contentText)
  const color = body.color || 'default'

  const type = resolveType(body.type)
  if (type === null) return c.json({ error: `未知便签类型: ${body.type}` }, 400)
  let meta = resolveMeta(body.meta)
  if (meta === null && body.meta !== undefined) return c.json({ error: 'meta 必须是不超过 16KB 的对象' }, 400)
  if (keepTitleEmpty) {
    try {
      const obj = JSON.parse(meta || '{}') as Record<string, unknown>
      obj.autoTitleOff = true
      meta = JSON.stringify(obj)
    } catch { meta = JSON.stringify({ autoTitleOff: true }) }
  }

  getDb().prepare(`
    INSERT INTO notes (id, title, content, content_text, color, created_at, updated_at, type, meta)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, title, content, contentText, color, ts, ts, type, meta ?? '{}')

  // 标签：创建时就可以带，前端新建便签时通常还没有，先支持着
  const tagNames = Array.isArray(body.tags)
    ? (body.tags.map(normalizeTagName).filter(Boolean) as string[])
    : []
  if (tagNames.length) setNoteTags(id, tagNames, ts)

  // 双链（v0.14）：新建时也可能已经写了 [[...]]
  syncLinks(getDb(), id, contentText)
  // 反过来：别人可能早就写了 [[这个标题]]，那时目标还不存在。补建他们的边。
  resyncInbound(getDb(), title)

  const row = getDb().prepare('SELECT * FROM notes WHERE id = ?').get(id) as NoteRow
  emitEvent('note.created', { id, title, type })
  return c.json(toNote(row, tagsByNote([id]).get(id) || []), 201)
})

router.patch('/:id', async (c) => {
  const db = getDb()
  const id = c.req.param('id')
  const cur = db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as NoteRow | undefined
  if (!cur) return c.json({ error: 'not found' }, 404)

  const body = await c.req.json().catch(() => ({} as any))

  // ---- 冲突保护（v1.5.0）----
  // 问题：PATCH 是整条覆盖。两台设备（NAS 浏览器 + 手机 PWA）开着同一条，
  // 后保存的会把先保存的**静默**盖掉，双方都不知道自己丢了一段。
  //
  // 做法：前端保存时带上"我打开这条时看到的 updatedAt"（baseUpdatedAt）。
  // 服务端发现库里的 updatedAt 已经变了，就返回 409 + 当前服务端版本，
  // 由用户决定留谁。不传 baseUpdatedAt 视为"我知道我在覆盖"（导入/插件/批量用）。
  //
  // 边界：只有改**正文或标题**才校验。置顶、归档、颜色、标签这类字段级操作
  // 在另一台设备上点一下不该因为正文冲突而失败——那会让人莫名其妙。
  const touchesBody = typeof body.content === 'string' || typeof body.title === 'string'
  const base = typeof body.baseUpdatedAt === 'string' ? body.baseUpdatedAt : null
  if (touchesBody && base !== null && base !== cur.updated_at) {
    return c.json(
      {
        error: '这条便签在别处被改过了',
        conflict: true,
        // 服务端现在的样子，前端拿它做"用服务器版本"和差异对比
        server: toNote(cur as NoteRow, tagsByNote([id]).get(id) || []),
      },
      409,
    )
  }

  const next = {
    title: cur.title,
    content: cur.content,
    content_text: cur.content_text,
    color: cur.color,
    pinned: cur.pinned,
    archived: cur.archived,
    hidden: (cur as any).hidden || 0,
    deleted_at: cur.deleted_at,
    type: cur.type || 'note',
    meta: cur.meta || '{}',
  }

  if (typeof body.content === 'string') {
    // 前端在网关下传回来的是带前缀的地址，落库前还原成 /api/files/ 的干净形态
    next.content = rewriteForStore(body.content, currentPrefix())
    next.content_text = htmlToText(next.content)
  }
  if (typeof body.title === 'string') next.title = body.title
  // 标题留空时跟随首行，保持"便签"的直觉。
  // 例外（v2.2.7）：随手记创建、meta.autoTitleOff 的那类，标题就是留空的 ——
  // 只有用户自己往标题框里写了字才认（body.title 非空）。
  let autoTitleOff = false
  try { autoTitleOff = JSON.parse(next.meta || '{}').autoTitleOff === true } catch { /* 坏 meta 当没有 */ }
  const explicitTitle = typeof body.title === 'string' && body.title.trim() !== ''
  next.title = (autoTitleOff && !explicitTitle)
    ? ''
    : deriveTitle(next.title, next.content_text)
  if (typeof body.color === 'string') next.color = body.color
  if (typeof body.pinned === 'boolean') next.pinned = body.pinned ? 1 : 0
  if (typeof body.archived === 'boolean') next.archived = body.archived ? 1 : 0
  // v2.2.6：插件（如便签保险箱）用它把便签从主列表里摘出去/放回来
  if (typeof body.hidden === 'boolean') next.hidden = body.hidden ? 1 : 0
  if (body.restore === true) next.deleted_at = null

  if (body.type !== undefined) {
    const t = resolveType(body.type)
    if (t === null) return c.json({ error: `未知便签类型: ${body.type}` }, 400)
    next.type = t
  }
  if (body.meta !== undefined) {
    const m = resolveMeta(body.meta)
    if (m === null) return c.json({ error: 'meta 必须是不超过 16KB 的对象' }, 400)
    next.meta = m
  }

  db.prepare(`
    UPDATE notes SET title=?, content=?, content_text=?, color=?, pinned=?, archived=?, hidden=?, deleted_at=?,
                     type=?, meta=?, updated_at=?
    WHERE id=?
  `).run(next.title, next.content, next.content_text, next.color, next.pinned, next.archived, next.hidden, next.deleted_at,
        next.type, next.meta, iso(), id)

  // 双链：正文变了就重建出边（幂等，成本可忽略）
  if (typeof body.content === 'string') syncLinks(db, id, next.content_text)

  // 改标题必须放在 UPDATE 之后：renameReferences 内部会重建别人的边，
  // 那时库里得已经是新标题，否则 [[新标题]] 匹配不到自己这条（踩过一次）。
  if (next.title !== cur.title && body.title !== undefined) {
    renameReferences(db, cur.title, next.title)
  }

  // 标签：传了才动，前端编辑器每次保存都会带上全量数组
  if (Array.isArray(body.tags)) {
    setNoteTags(id, body.tags.map(normalizeTagName).filter(Boolean) as string[])
  }

  const patched = toNote(
    db.prepare('SELECT * FROM notes WHERE id=?').get(id) as NoteRow,
    tagsByNote([id]).get(id) || [],
    // 编辑器里刚插入的图，保存后卡片要立刻能看到，所以 PATCH 也带图
    imagesByNote([id]).get(id) || [],
  )
  emitEvent('note.updated', { id, title: patched.title, type: patched.type })
  return c.json(patched)
})

/** 双链（v0.14）：出链与反链 */
router.get('/:id/links', (c) => {
  const db = getDb()
  const row = db.prepare('SELECT id FROM notes WHERE id = ?').get(c.req.param('id'))
  if (!row) return c.json({ error: 'not found' }, 404)
  return c.json(getLinks(db, c.req.param('id')))
})

/**
 * 软删除：进回收站；?hard=1 时彻底删除（连带附件）
 * v1.7 修：之前 hard 删只 DELETE 表行、盘上文件永远留着 —— 这是孤儿文件的唯一来源。
 * 现在先删文件再删行（顺序反过来一旦删行成功、删文件失败就再也找不到文件名了）。
 */
router.delete('/:id', (c) => {
  const db = getDb()
  const id = c.req.param('id')
  if (c.req.query('hard') === '1') {
    const { deleted } = deleteFilesOfNote(id)
    db.prepare('DELETE FROM notes WHERE id = ?').run(id)
    db.prepare('DELETE FROM attachments WHERE note_id = ?').run(id)
    emitEvent('note.deleted', { id, hard: true })
    return c.json({ ok: true, hard: true, filesDeleted: deleted })
  }
  db.prepare('UPDATE notes SET deleted_at = ?, updated_at = ? WHERE id = ?').run(iso(), iso(), id)
  emitEvent('note.deleted', { id, hard: false })
  return c.json({ ok: true })
})

/**
 * 清空回收站（v1.7）
 * 必须先于 DELETE /:id 之外的路径注册顺序无所谓（方法不同），但语义要对：
 * 回收站里所有便签 → 连文件带行一起清。返回释放量，前端直接提示"已释放 xx MB"。
 */
router.post('/trash/empty', (c) => {
  const db = getDb()
  const rows = db.prepare('SELECT id FROM notes WHERE deleted_at IS NOT NULL').all() as Array<{ id: string }>
  let notes = 0
  let filesDeleted = 0
  db.transaction(() => {
    for (const { id } of rows) {
      filesDeleted += deleteFilesOfNote(id).deleted
      db.prepare('DELETE FROM notes WHERE id = ?').run(id)
      db.prepare('DELETE FROM attachments WHERE note_id = ?').run(id)
      notes++
    }
  })()
  if (notes) emitEvent('note.deleted', { ids: rows.map((r) => r.id), hard: true })
  return c.json({ ok: true, notes, filesDeleted })
})

/** 可用便签类型：内置 note + 插件注册的类型（前端据此渲染不同卡片） */
router.get('/meta/types', (c) => c.json([
  { name: 'note', label: '便签', icon: '📝' },
  // 插件注册的类型自带 label / icon，原样透出给前端
  ...registeredNoteTypes().map((t) => ({ name: t.name, label: t.label || t.name, icon: t.icon || '📄' })),
]))

/** 卡片颜色集合，前端与插件共用，改这里即可全局生效 */
router.get('/meta/colors', (c) => c.json([
  { id: 'default', label: '默认' },
  { id: 'yellow', label: '黄' },
  { id: 'green', label: '绿' },
  { id: 'blue', label: '蓝' },
  { id: 'pink', label: '粉' },
  { id: 'purple', label: '紫' },
  { id: 'orange', label: '橙' },
]))

export default router
