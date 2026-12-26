/**
 * 标签（v0.5）
 * - 标签是全局的，名字大小写不敏感唯一；颜色先留着，前端目前统一用中性色
 * - 便签与标签是多对多，挂在 note_tags 上
 * - 便签的 tags 字段由 notes 路由负责回填，这里的接口只管标签本身
 */
import { Hono } from 'hono'
import crypto from 'node:crypto'
import { getDb } from '../db.js'
import { flagOn } from '../config/flags.js'

const router = new Hono()

const iso = () => new Date().toISOString()

/** 标签名规范化：去首尾空白、折叠内部空格、最长 24 字、不允许逗号（前端按逗号分隔） */
export function normalizeTagName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.replace(/[,，]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 24)
  return name ? name : null
}

/** 取或建：名字按 NOCASE 匹配，避免大小写重复 */
export function ensureTag(name: string): { id: string; name: string } {
  const db = getDb()
  const hit = db.prepare('SELECT id, name FROM tags WHERE name = ? COLLATE NOCASE').get(name) as
    | { id: string; name: string }
    | undefined
  if (hit) return hit
  const id = crypto.randomUUID()
  db.prepare('INSERT INTO tags (id, name, color, created_at) VALUES (?, ?, ?, ?)').run(id, name, 'default', iso())
  return { id, name }
}

/** 批量把 note_id → 标签名[] 查出来，列表接口一次查完，避免 N+1 */
export function tagsByNote(noteIds: string[]): Map<string, string[]> {
  const map = new Map<string, string[]>()
  if (noteIds.length === 0) return map
  const db = getDb()
  const placeholders = noteIds.map(() => '?').join(',')
  const rows = db
    .prepare(
      `SELECT nt.note_id AS note_id, t.name AS name
         FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
        WHERE nt.note_id IN (${placeholders})
        ORDER BY t.name COLLATE NOCASE`,
    )
    .all(...noteIds) as Array<{ note_id: string; name: string }>
  for (const r of rows) {
    const list = map.get(r.note_id) || []
    list.push(r.name)
    map.set(r.note_id, list)
  }
  return map
}

/** 覆盖式设置某条便签的标签（前端传全量数组，语义最简单） */
export function setNoteTags(noteId: string, names: string[], ts = iso()): string[] {
  const db = getDb()
  const clean: string[] = []
  for (const raw of names) {
    const n = normalizeTagName(raw)
    if (n && !clean.some((x) => x.toLowerCase() === n.toLowerCase())) clean.push(n)
  }
  db.prepare('DELETE FROM note_tags WHERE note_id = ?').run(noteId)
  for (const name of clean) {
    const tag = ensureTag(name)
    db.prepare('INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)').run(noteId, tag.id)
  }
  // 标签变了，便签的 updated_at 也应该动一下，列表排序才合理
  if (clean.length || names.length) {
    db.prepare('UPDATE notes SET updated_at = ? WHERE id = ?').run(ts, noteId)
  }
  return clean
}

/** 标签列表 + 每个标签下的便签数（回收站里的不计） */
router.get('/', (c) => {
  // 手动排序开着 → 先按 sort_order（没排过的排最后），再按次数兜底
  // 关着 → 保持 v0.5 的"按使用频率"，用户不动开关就感觉不到变化
  const order = flagOn('tagSort')
    ? 't.sort_order IS NULL, t.sort_order ASC, count DESC, t.name COLLATE NOCASE'
    : 'count DESC, t.name COLLATE NOCASE'
  const rows = getDb()
    .prepare(
      `SELECT t.id, t.name, t.color, t.sort_order AS sortOrder,
              (SELECT COUNT(*) FROM note_tags nt JOIN notes n ON n.id = nt.note_id
                WHERE nt.tag_id = t.id AND n.deleted_at IS NULL) AS count
         FROM tags t
        ORDER BY ${order}`,
    )
    .all() as Array<{ id: string; name: string; color: string; sortOrder: number | null; count: number }>
  // 颜色开关关掉时，前端拿到的永远是 default，不用在界面上各自判断
  const colorsOff = !flagOn('tagColors')
  return c.json(colorsOff ? rows.map((r) => ({ ...r, color: 'default' })) : rows)
})

/** 重排序（v0.7）：前端把当前顺序的 id 数组整份发上来，覆盖式写入，最简单也最不容易错位 */
router.post('/reorder', async (c) => {
  const body = await c.req.json().catch(() => ({}))
  const ids: unknown = body.ids
  if (!Array.isArray(ids) || !ids.length) return c.json({ error: 'ids 不能为空' }, 400)
  const db = getDb()
  const stmt = db.prepare('UPDATE tags SET sort_order = ? WHERE id = ?')
  db.transaction(() => {
    ids.forEach((id, i) => { if (typeof id === 'string') stmt.run(i, id) })
  })()
  return c.json({ ok: true, count: ids.length })
})

/** 改名 / 改色（v0.7 起是部分更新：只传 color 也能用） */
router.patch('/:id', async (c) => {
  const body = await c.req.json().catch(() => ({}))
  const db = getDb()
  const id = c.req.param('id')
  const hasName = typeof body.name === 'string' && body.name.trim() !== ''
  const color = typeof body.color === 'string' ? body.color.trim() : ''

  if (!hasName && !color) return c.json({ error: 'name 和 color 至少要给一个' }, 400)

  if (hasName) {
    const name = normalizeTagName(body.name)
    if (!name) return c.json({ error: '标签名不能为空' }, 400)
    const clash = db
      .prepare('SELECT id FROM tags WHERE name = ? COLLATE NOCASE AND id <> ?')
      .get(name, id)
    if (clash) return c.json({ error: '已有同名标签' }, 409)
    db.prepare('UPDATE tags SET name = ? WHERE id = ?').run(name, id)
  }
  // 颜色开关关掉时静默忽略，不报错——开关是"功能不可见"，不是"接口报错"
  if (color && flagOn('tagColors')) {
    db.prepare('UPDATE tags SET color = ? WHERE id = ?').run(color, id)
  }
  const row = db.prepare('SELECT name, color FROM tags WHERE id = ?').get(id) as { name: string; color: string } | undefined
  if (!row) return c.json({ error: '标签不存在' }, 404)
  // 返回"生效后的值"：颜色开关关着时库里可能还留着旧颜色，但对外语义一律是 default，
  // 否则前端拿着 sky 去渲染、再去拉列表又变 default，前后自相矛盾
  return c.json({ ok: true, name: row.name, color: flagOn('tagColors') ? row.color : 'default' })
})

/** 合并标签（v0.6）：把 :id 下的便签全挪到目标标签，然后删掉自己 */
router.post('/:id/merge', async (c) => {
  const body = await c.req.json().catch(() => ({}))
  const targetId = typeof body.into === 'string' ? body.into : ''
  const sourceId = c.req.param('id')
  if (!targetId || targetId === sourceId) return c.json({ error: '合并目标不合法' }, 400)
  const db = getDb()
  const target = db.prepare('SELECT id FROM tags WHERE id = ?').get(targetId) as { id: string } | undefined
  if (!target) return c.json({ error: '目标标签不存在' }, 404)
  let moved = 0
  db.transaction(() => {
    // OR IGNORE：两边都打了这个标签的便签会撞主键，跳过即可
    moved = db
      .prepare('INSERT OR IGNORE INTO note_tags (note_id, tag_id) SELECT note_id, ? FROM note_tags WHERE tag_id = ?')
      .run(targetId, sourceId).changes
    db.prepare('DELETE FROM tags WHERE id = ?').run(sourceId)
  })()
  return c.json({ ok: true, moved })
})

/** 删除标签：只解绑，不动便签 */
router.delete('/:id', (c) => {
  getDb().prepare('DELETE FROM tags WHERE id = ?').run(c.req.param('id'))
  return c.json({ ok: true })
})

export default router
