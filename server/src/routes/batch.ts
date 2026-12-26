/**
 * 批量操作（v0.6）
 * 场景：给某个标签下的所有便签"一起归档""一起改色"。
 * 为什么单独一个路由而不是在 PATCH /api/notes/:id 上加数组：
 *   批量操作要的是一个事务 + 一次返回影响条数，语义和单条更新不同，混在一起容易写出半成功。
 */
import { Hono } from 'hono'
import { getDb } from '../db.js'
import { emitEvent } from '../plugins/host.js'
import { flagOn } from '../config/flags.js'
import { pushUndo } from '../undo.js'

const router = new Hono()

const iso = () => new Date().toISOString()

/** 允许的动作白名单：不做万能 patch，避免前端一传就把整个表改了 */
const ACTIONS = ['archive', 'unarchive', 'trash', 'restore', 'color'] as const
type Action = (typeof ACTIONS)[number]

/** 按标签名解析出便签 id（多标签取交集，和列表接口同一套语义） */
function idsByTags(tags: string[]): string[] | null {
  const db = getDb()
  let sql = 'SELECT n.id FROM notes n WHERE n.deleted_at IS NULL'
  const params: unknown[] = []
  for (const name of tags) {
    const t = db.prepare('SELECT id FROM tags WHERE name = ? COLLATE NOCASE').get(name) as { id: string } | undefined
    if (!t) return null
    sql += ' AND n.id IN (SELECT note_id FROM note_tags WHERE tag_id = ?)'
    params.push(t.id)
  }
  return (db.prepare(sql).all(...params) as Array<{ id: string }>).map((r) => r.id)
}

router.post('/batch', async (c) => {
  const body = await c.req.json().catch(() => ({} as any))
  const action = String(body.action || '') as Action
  if (!ACTIONS.includes(action)) {
    return c.json({ error: `action 只能是 ${ACTIONS.join(' / ')}` }, 400)
  }

  const db = getDb()
  let ids: string[] | null = null
  if (Array.isArray(body.ids) && body.ids.length) {
    ids = body.ids.filter((x: unknown) => typeof x === 'string')
  } else {
    const tagList: string[] = Array.isArray(body.tags) && body.tags.length
      ? body.tags
      : typeof body.tag === 'string' && body.tag.trim() ? [body.tag.trim()] : []
    if (!tagList.length) return c.json({ error: '要么给 ids，要么给 tag/tags' }, 400)
    ids = idsByTags(tagList)
    if (ids === null) return c.json({ affected: 0, reason: '标签不存在' })
  }
  if (!ids || !ids.length) return c.json({ affected: 0 })

  // 撤销：动之前把旧值拍个快照。开关关掉就完全不记录，内存和性能都不欠账。
  const db2 = getDb()
  let undoToken: string | null = null
  if (flagOn('undo')) {
    const rows = (db2
      .prepare(
        `SELECT id, archived, deleted_at, color FROM notes WHERE id IN (${ids.map(() => '?').join(',')})`,
      )
      .all(...ids) as Array<{ id: string; archived: number; deleted_at: string | null; color: string }>)
      .map((r) => ({ ...r }))
    if (rows.length) {
      const labelMap: Record<string, string> = {
        archive: '归档', unarchive: '取消归档', trash: '删除', restore: '恢复', color: '改色',
      }
      undoToken = pushUndo({ kind: 'note-fields', rows }, `批量${labelMap[action] || action} ${rows.length} 条`)
    }
  }

  if (action === 'color') {
    const color = typeof body.color === 'string' ? body.color : 'default'
    const stmt = db.prepare('UPDATE notes SET color = ?, updated_at = ? WHERE id = ?')
    let affected = 0
    db.transaction(() => {
      for (const id of ids!) affected += stmt.run(color, iso(), id).changes
    })()
    emitEvent('note.updated', { batch: true, action, color, affected })
    return c.json({ affected, undoToken })
  }

  // 归档 / 取消归档 / 进回收站 / 恢复：都是单个字段
  const sql =
    action === 'archive' ? 'UPDATE notes SET archived = 1, updated_at = ? WHERE id = ? AND deleted_at IS NULL' :
    action === 'unarchive' ? 'UPDATE notes SET archived = 0, updated_at = ? WHERE id = ?' :
    action === 'trash' ? 'UPDATE notes SET deleted_at = ?, updated_at = ? WHERE id = ?' :
    'UPDATE notes SET deleted_at = NULL, updated_at = ? WHERE id = ?'
  const stmt = db.prepare(sql)
  let affected = 0
  const ts = iso()
  db.transaction(() => {
    for (const id of ids!) {
      affected += (action === 'trash' ? stmt.run(ts, ts, id) : stmt.run(ts, id)).changes
    }
  })()
  emitEvent('note.updated', { batch: true, action, affected })
  return c.json({ affected, undoToken })
})

export default router
