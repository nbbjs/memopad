/**
 * 双链（v0.14）
 * ------------------------------------------------------------------
 * 形态：正文里写 `[[另一条便签的标题]]`，保存时解析成一条边，存在 note_links。
 *
 * 为什么用"标题"而不是 id：写笔记的人不该被迫记住 uuid。代价是改标题会让旧链接失效——
 * 这是所有 wiki（包括 Obsidian）都要面对的取舍，业界做法是"改名时同步改所有引用"。
 * 我们这版先做**读取时容错**：边仍然存 dst_id，标题改了不影响已建立的边；
 * 链接失效只发生在"标题改了、指向的便签没被匹配上"的那次解析里。
 *
 * 一致性策略：每次保存都"删掉本条的出边，再按正文重建"。简单、幂等、不需要 diff。
 * 一条便签的出边通常个位数，重建成本可以忽略。
 */
import type Database from 'better-sqlite3'

/** 抓 [[标题]]：中英文括号都算（有人习惯用【【】】），标题里允许除 ] 之外的字符 */
const WIKI_RE = /\[\[([^\[\]\n]{1,120})\]\]/g

export function parseWikiTitles(text: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const m of text.matchAll(WIKI_RE)) {
    const t = m[1].trim()
    if (!t) continue
    const key = t.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(t)
  }
  return out.slice(0, 200) // 一条便签最多 200 个链接，防止恶意正文把库撑爆
}

/** 重建某一篇的出边（在同一事务里做，避免出现"半套链接"） */
export function syncLinks(db: Database.Database, noteId: string, contentText: string): void {
  const titles = parseWikiTitles(contentText)
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM note_links WHERE src_id = ?').run(noteId)
    if (!titles.length) return
    const find = db.prepare(
      'SELECT id FROM notes WHERE title = ? COLLATE NOCASE AND deleted_at IS NULL AND id != ? LIMIT 1',
    )
    const ins = db.prepare(
      'INSERT OR IGNORE INTO note_links (src_id, dst_id, created_at) VALUES (?, ?, ?)',
    )
    const ts = new Date().toISOString()
    for (const t of titles) {
      const row = find.get(t, noteId) as { id: string } | undefined
      if (row) ins.run(noteId, row.id, ts)
    }
  })
  tx()
}

export type LinkRef = { id: string; title: string; updatedAt: string }

/** 出链（我引用了谁）与反链（谁引用了我） */
export function getLinks(db: Database.Database, noteId: string): { out: LinkRef[]; back: LinkRef[] } {
  const out = db
    .prepare(
      `SELECT n.id, n.title, n.updated_at AS updatedAt
         FROM note_links l JOIN notes n ON n.id = l.dst_id
        WHERE l.src_id = ? AND n.deleted_at IS NULL
        ORDER BY n.updated_at DESC`,
    )
    .all(noteId) as LinkRef[]
  const back = db
    .prepare(
      `SELECT n.id, n.title, n.updated_at AS updatedAt
         FROM note_links l JOIN notes n ON n.id = l.src_id
        WHERE l.dst_id = ? AND n.deleted_at IS NULL
        ORDER BY n.updated_at DESC`,
    )
    .all(noteId) as LinkRef[]
  return { out, back }
}

/**
 * 标题变了，别人指向旧标题的 `[[旧名]]` 就断了。
 * v0.14 做一次"改标题顺带改引用"：把正文里的 [[旧标题]] 换成 [[新标题]]，再重建那些便签的边。
 * 这是 Obsidian 都在做的功能，但对"轻量便签"来说成本不高——一次 UPDATE 加几条重建。
 */
export function renameReferences(db: Database.Database, oldTitle: string, newTitle: string): number {
  if (!oldTitle || !newTitle || oldTitle === newTitle) return 0
  const rows = db
    .prepare(
      `SELECT id, content FROM notes
        WHERE deleted_at IS NULL AND content LIKE ?`,
    )
    .all(`%[[${oldTitle}]]%`) as Array<{ id: string; content: string }>
  if (!rows.length) return 0
  const upd = db.prepare('UPDATE notes SET content = ?, updated_at = ? WHERE id = ?')
  const ts = new Date().toISOString()
  let changed = 0
  for (const r of rows) {
    const next = r.content.split(`[[${oldTitle}]]`).join(`[[${newTitle}]]`)
    if (next === r.content) continue
    upd.run(next, ts, r.id)
    const text = next.replace(/<[^>]+>/g, ' ')
    syncLinks(db, r.id, text)
    changed += 1
  }
  return changed
}

/** 目标刚被创建/改回某个标题时，把已有正文里指向它的边补上 */
export function resyncInbound(db: Database.Database, title: string): number {
  if (!title) return 0
  const rows = db
    .prepare('SELECT id, content FROM notes WHERE deleted_at IS NULL AND content LIKE ?')
    .all(`%[[${title}]]%`) as Array<{ id: string; content: string }>
  for (const r of rows) syncLinks(db, r.id, r.content.replace(/<[^>]+>/g, ' '))
  return rows.length
}
