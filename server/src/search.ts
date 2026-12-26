/**
 * 搜索（v0.18.0）
 * ------------------------------------------------------------------
 * 0.17 及以前：整个查询串当一个短语匹配。搜"备份 恢复"永远空——因为正文里
 * 不会有这七个字符连续的组合，用户却以为"两个词里有任意一个就行"。
 *
 * 现在的语义：**按空格切词，词与词之间是 AND（都要命中）**，每个词可以在
 * 标题、正文、标签任意一处命中。这是所有笔记类产品的默认直觉：
 *   - 搜 "备份 恢复"  → 同时提到备份和恢复的便签
 *   - 搜 "账单"        → 正文提到账单，或打了"账单"标签
 *
 * 为什么按词逐个求交集，而不是拼一条大 SQL：
 *   1) trigram 分词器只认 ≥3 字符的 token，2 字中文（"备份"其实是 2 字）根本进不了 FTS。
 *      所以必然出现"长词走 FTS、短词走 LIKE"的混合，一条 SQL 表达不了。
 *   2) 标签命中是另一张表，也要并进"这个词命中了吗"的判断里。
 *   逐词算集合再求交，逻辑直白，出错也容易定位。词数通常 1~3 个，性能足够。
 *
 * 交集结果用 json_each 回表：避免 id 列表拼成几百个 ? 占位符撞上 SQLite 的参数上限。
 */

export type SearchScope = {
  /** 已拼好的 WHERE 片段（含 n. 前缀），例如 "n.deleted_at IS NULL AND n.archived = 0" */
  whereSql: string
  tagFilter: string
  tagParams: unknown[]
  limit: number
}

/** 切词：空白（含全角空格 \u3000）分隔，去空、去重、转小写 */
export function tokenizeQuery(q: string): string[] {
  const seen = new Set<string>()
  for (const raw of q.split(/[\s\u3000]+/)) {
    const t = raw.trim().toLowerCase()
    if (t) seen.add(t)
  }
  return [...seen]
}

/** 单个词命中哪些便签 id（标题 / 正文 / 标签 任一处命中即可） */
function idsForTerm(db: any, term: string, s: SearchScope): Set<string> {
  const ids = new Set<string>()

  // 1) 标签名：支持部分匹配，打标签的人一般记得标签本身
  try {
    const tagRows = db.prepare(`
      SELECT DISTINCT j.note_id AS id
      FROM note_tags j
      JOIN tags t ON t.id = j.tag_id
      JOIN notes n ON n.id = j.note_id
      WHERE t.name LIKE ? COLLATE NOCASE AND ${s.whereSql}
    `).all(`%${term}%`, ...s.tagParams) as { id: string }[]
    for (const r of tagRows) ids.add(r.id)
  } catch { /* 标签表异常不影响正文搜索 */ }

  // 2) 正文 / 标题
  if (term.length >= 3) {
    try {
      const phrase = `"${term.replace(/"/g, '""')}"`
      const rows = db.prepare(`
        SELECT n.id AS id FROM notes_fts f
        JOIN notes n ON n.rowid = f.rowid
        WHERE notes_fts MATCH ? AND ${s.whereSql}${s.tagFilter}
      `).all(phrase, ...s.tagParams) as { id: string }[]
      for (const r of rows) ids.add(r.id)
      return ids
    } catch {
      // FTS 表达式异常（特殊字符等）→ 退回 LIKE，不让搜索整个 500
    }
  }

  try {
    const like = `%${term}%`
    const rows = db.prepare(`
      SELECT n.id AS id FROM notes n
      WHERE (n.title LIKE ? OR n.content_text LIKE ?) AND ${s.whereSql}${s.tagFilter}
    `).all(like, like, ...s.tagParams) as { id: string }[]
    for (const r of rows) ids.add(r.id)
  } catch { /* ignore */ }

  return ids
}

/** 多词 AND：返回满足全部词的 id（顺序无关，排序交给回表 SQL） */
export function searchNoteIds(db: any, terms: string[], s: SearchScope): string[] {
  if (!terms.length) return []
  let acc: Set<string> | null = null
  for (const term of terms) {
    const set = idsForTerm(db, term, s)
    if (acc === null) {
      acc = set
    } else {
      // 交集：小集合优先，减少遍历
      const [small, big] = acc.size <= set.size ? [acc, set] : [set, acc]
      const next = new Set<string>()
      for (const id of small) if (big.has(id)) next.add(id)
      acc = next
    }
    if (acc.size === 0) return []      // 有一个词没人命中，整体就是空
  }
  return [...(acc || [])]
}

/** 按 id 取行并保持 pinned / updated 排序 */
export function rowsByIds(db: any, ids: string[], limit: number, offset = 0): any[] {
  if (!ids.length) return []
  // v0.24：分页只影响"取哪一段"，命中的 id 集合仍是一次算完的
  // （上万个 id 塞进 json_each 依然很快，比把打分逻辑下推到 SQL 简单得多）
  return db.prepare(`
    SELECT n.* FROM notes n, json_each(?) j
    WHERE n.id = j.value
    ORDER BY n.pinned DESC, n.updated_at DESC
    LIMIT ? OFFSET ?
  `).all(JSON.stringify(ids), limit, offset)
}

/** 给前端做高亮用：正文里第一个命中词的位置，用来把摘要窗口挪过去 */
export function snippetOf(text: string, terms: string[], width = 220): string {
  if (!text) return ''
  if (!terms.length) return text.slice(0, width)
  const lower = text.toLowerCase()
  let at = -1
  for (const t of terms) {
    const i = lower.indexOf(t)
    if (i >= 0 && (at < 0 || i < at)) at = i
  }
  if (at < 0) return text.slice(0, width)
  const start = Math.max(0, at - Math.floor(width / 3))
  const out = text.slice(start, start + width)
  return (start > 0 ? '…' : '') + out
}
