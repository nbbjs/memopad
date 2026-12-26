/**
 * 撤销栈（v0.7）
 * ------------------------------------------------------------------
 * 只解决一件事：批量操作点错了能一键回去。
 *
 * 为什么放内存而不是落库：
 *   撤销是"刚才那一下"的补救，60 秒后就该失效；写库要清表、要考虑重启后 token 还有效但
 *   数据早变了，反而更容易出错。进程重启撤销记录消失，是可接受且诚实的代价（文档里写明）。
 *
 * 为什么存"旧值"而不是"反向 SQL"：
 *   反向 SQL 只能覆盖"整体回退"，而这些字段是逐条不同的（有的原本就是归档状态）。
 *   存 id + 旧值，回退时逐条写回，语义最直白，也不怕操作中间有人手工改过别的字段。
 */
import { getDb } from './db.js'

export type UndoPayload =
  | { kind: 'note-fields'; rows: Array<{ id: string; archived: number; deleted_at: string | null; color: string }> }
  | { kind: 'tags'; rows: Array<{ note_id: string; tag_ids: string[] }> }

type Entry = { payload: UndoPayload; label: string; expires: number }

const TTL_MS = 60_000
const MAX_ENTRIES = 20
const store = new Map<string, Entry>()

/** 顺手清过期项：批量操作不频繁，这里做惰性清理就够了 */
function sweep(now = Date.now()) {
  for (const [k, v] of store) if (v.expires <= now) store.delete(k)
  while (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value as string
    store.delete(oldest)
  }
}

export function pushUndo(payload: UndoPayload, label: string): string {
  sweep()
  const token = Math.random().toString(36).slice(2, 10)
  store.set(token, { payload, label, expires: Date.now() + TTL_MS })
  return token
}

/** 消费式撤销：一个 token 只能用一次，防止连点把状态抖来抖去 */
export function consumeUndo(token: string): { label: string; restored: number } | null {
  sweep()
  const entry = store.get(token)
  if (!entry) return null
  store.delete(token)

  const db = getDb()
  let restored = 0

  // 先把 payload 提到闭包外面：放进 db.transaction 的回调里，TS 会丢掉联合类型的收窄
  const payload = entry.payload
  if (payload.kind === 'note-fields') {
    const rows = payload.rows
    const stmt = db.prepare('UPDATE notes SET archived = ?, deleted_at = ?, color = ? WHERE id = ?')
    db.transaction(() => {
      for (const r of rows) restored += stmt.run(r.archived, r.deleted_at, r.color, r.id).changes
    })()
  } else {
    const rows = payload.rows
    const clear = db.prepare('DELETE FROM note_tags WHERE note_id = ?')
    const ins = db.prepare('INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)')
    db.transaction(() => {
      for (const r of rows) {
        clear.run(r.note_id)
        for (const tagId of r.tag_ids) ins.run(r.note_id, tagId)
        restored++
      }
    })()
  }
  return { label: entry.label, restored }
}
