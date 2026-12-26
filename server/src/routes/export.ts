/**
 * 导出接口（v0.4）
 * 目的：把"数据在你自己手里"这件事做成可操作的功能，而不是一句口号。
 * - /api/export/notes.json  全量 JSON（含附件清单），可直接备份或迁移
 * - /api/export/notes.md    全量 Markdown，拿去 Obsidian / Typora 直接能读
 *
 * 只读，不改库；导出范围包含归档与回收站（备份要完整），并在字段里标明状态。
 */
import { Hono } from 'hono'
import crypto from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import { getDb, ATTACH_DIR } from '../db.js'
import { tagsByNote } from './tags.js'
import { tarGz, type TarFile } from '../lib/tar.js'

const r = new Hono()

type NoteRow = {
  id: string
  title: string
  content: string
  content_text: string
  color: string
  pinned: number
  archived: number
  deleted_at: string | null
  created_at: string
  updated_at: string
}

type AttRow = { id: string; note_id: string; filename: string; mime: string; size: number; created_at: string }

function allNotes(): NoteRow[] {
  return getDb()
    .prepare('SELECT * FROM notes ORDER BY updated_at DESC')
    .all() as NoteRow[]
}

function allAttachments(): AttRow[] {
  return getDb()
    .prepare('SELECT * FROM attachments ORDER BY created_at ASC')
    .all() as AttRow[]
}

// JSON：结构稳定，便于以后写导入器
r.get('/export/notes.json', (c) => {
  const notes = allNotes()
  const atts = allAttachments()
  const byNote = new Map<string, AttRow[]>()
  for (const a of atts) {
    const list = byNote.get(a.note_id) || []
    list.push(a)
    byNote.set(a.note_id, list)
  }
  const tagMap = tagsByNote(notes.map((n) => n.id))

  const payload = {
    app: 'MemoPad',
    version: '2.3.11',
    exportedAt: new Date().toISOString(),
    // 说明字段含义，别的 AI / 人接手续接时不用猜
    schema: {
      note: ['id', 'title', 'content(HTML)', 'content_text', 'color', 'pinned', 'archived', 'deleted_at', 'created_at', 'updated_at', 'tags'],
      attachment: ['id', 'filename', 'mime', 'size', 'created_at'],
    },
    notes: notes.map((n) => ({
      id: n.id,
      title: n.title,
      content: n.content,
      content_text: n.content_text,
      color: n.color,
      pinned: !!n.pinned,
      archived: !!n.archived,
      deleted_at: n.deleted_at,
      created_at: n.created_at,
      updated_at: n.updated_at,
      tags: tagMap.get(n.id) || [],
      attachments: (byNote.get(n.id) || []).map((a) => ({
        id: a.id,
        filename: a.filename,
        mime: a.mime,
        size: a.size,
        created_at: a.created_at,
        // v1.9：这里以前拼的是 a.id，而 /api/files/:filename 要的是盘上的文件名
        // （filename = `${id}.${ext}`）。导出的 JSON 里每张图都是死链，点开 404。
        url: `/api/files/${a.filename}`,
      })),
    })),
  }

  c.header('Content-Disposition', `attachment; filename="memopad-${Date.now()}.json"`)
  return c.json(payload)
})

// Markdown：一条笔记一个二级标题，正文用 content_text，避免把 HTML 塞进 Markdown
r.get('/export/notes.md', (c) => {
  const notes = allNotes()
  const atts = allAttachments()
  const byNote = new Map<string, AttRow[]>()
  for (const a of atts) {
    const list = byNote.get(a.note_id) || []
    list.push(a)
    byNote.set(a.note_id, list)
  }
  const tagMap = tagsByNote(notes.map((n) => n.id))

  const lines: string[] = []
  lines.push('# MemoPad 导出')
  lines.push('')
  lines.push(`> 导出时间：${new Date().toLocaleString('zh-CN')}　共 ${notes.length} 条笔记`)
  lines.push('')

  for (const n of notes) {
    const flags = [n.archived ? '已归档' : '', n.deleted_at ? '在回收站' : '', n.pinned ? '置顶' : '']
      .filter(Boolean)
      .join(' / ')
    lines.push(`## ${n.title || '（无标题）'}`)
    lines.push('')
    const tagLine = (tagMap.get(n.id) || []).map((x) => '#' + x).join(' ')
    const meta = [`更新 ${n.updated_at}`, `创建 ${n.created_at}`, flags, tagLine].filter(Boolean).join('　·　')
    lines.push(`<sub>${meta}</sub>`)
    lines.push('')
    if (n.content_text.trim()) {
      lines.push(n.content_text.trim())
      lines.push('')
    }
    const list = byNote.get(n.id) || []
    if (list.length) {
      lines.push('附件：')
      for (const a of list) {
        lines.push(`- ${a.filename}（${(a.size / 1024).toFixed(1)} KB）`)
      }
      lines.push('')
    }
    lines.push('---')
    lines.push('')
  }

  c.header('Content-Type', 'text/markdown; charset=utf-8')
  c.header('Content-Disposition', `attachment; filename="memopad-${Date.now()}.md"`)
  return c.body(lines.join('\n'))
})

export default r

/* ------------------------------------------------------------------ *
 * 全量导出 zip（v0.21）
 * ------------------------------------------------------------------
 * 目标：换个工具也能接着用。所以不打自家专用格式——
 *   notes/*.md      一条便签一个 Markdown，带 front-matter，Obsidian/Typora 直接能读
 *   attachments/*   图片原样带上，md 里的相对路径已经改好
 *   manifest.json   条数、时间、版本，方便核对完整性
 *   README.md       说明目录结构与怎么导回去
 * 容器是 .tar.gz 而不是 .zip：镜像里没有 zip 命令，而 tar.gz 所有系统都能解。
 * HTML→Markdown 是"够用级"转换：标题、粗体、斜体、链接、图片、列表、引用、
 * 代码块、分隔线、表格都覆盖；复杂排版（嵌套表格、自定义样式）会有损失，
 * 要 100% 保真请用 tar.gz 备份包。
 * ------------------------------------------------------------------ */


/** 文件名里不能出现的字符，统一换成下划线；中文保留 */
function safeName(s: string, fallback: string): string {
  const t = s
    .replace(/[\\/:*?"<>|\n\r\t]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
  return t || fallback
}

function inlineMd(s: string): string {
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<(strong|b)>(.*?)<\/\1>/gis, '**$2**')
    .replace(/<(em|i)>(.*?)<\/\1>/gis, '*$2*')
    .replace(/<code>(.*?)<\/code>/gis, '`$1`')
    .replace(/<s>|<del>(.*?)<\/del>|<strike>(.*?)<\/strike>/gis, '~~$1$2~~')
    .replace(/<a[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gis, '[$2]($1)')
    .replace(/<img[^>]*alt="([^"]*)"[^>]*src="([^"]*)"[^>]*>/gis, '![$1](<ATT>$2)')
    .replace(/<img[^>]*src="([^"]*)"[^>]*>/gis, '![](<ATT>$1)')
    .replace(/<[^>]+>/g, '')
    .replace(/\u00a0/g, ' ')
}

/** HTML → Markdown（够用级） */
function htmlToMd(html: string, attName: (src: string) => string): string {
  if (!html) return ''
  let s = html
  // 表格先整块处理，避免内部 <p> 被二次处理
  s = s.replace(/<table[\s\S]*?<\/table>/gi, (tbl) => {
    const rows = [...tbl.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((m) =>
      [...m[0].matchAll(/<t[hc][\s\S]*?<\/t[hc]>/gi)].map((c) => inlineMd(c[0])),
    )
    if (!rows.length) return ''
    const head = rows[0]
    const line = (cells: string[]) => '| ' + cells.join(' | ') + ' |'
    const out = [line(head), '| ' + head.map(() => '---').join(' | ') + ' |']
    for (const r of rows.slice(1)) out.push(line(r))
    return '\n\n' + out.join('\n') + '\n\n'
  })
  s = s.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_m, body: string) => '\n\n```\n' + inlineMd(body).trim() + '\n```\n\n')
  s = s.replace(/<(h[1-6])[^>]*>([\s\S]*?)<\/\1>/gi, (_m, h: string, body: string) => {
    const n = Number(h[1])
    return '\n\n' + '#'.repeat(n) + ' ' + inlineMd(body).trim() + '\n\n'
  })
  s = s.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, body: string) =>
    '\n\n' + inlineMd(body).trim().split('\n').map((l) => '> ' + l).join('\n') + '\n\n',
  )
  s = s.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, body: string) => '\n- ' + inlineMd(body).trim())
  s = s.replace(/<hr\s*\/?>/gi, '\n\n---\n\n')
  s = s.replace(/<\/(p|div|li|ul|ol|h[1-6])>/gi, '\n\n')
  s = s.replace(/<p[^>]*>/gi, '')
  s = inlineMd(s)
  // 图片路径映射到包内相对目录
  s = s.replace(/!\[\]\(<ATT>([^)]*)\)/g, (_m, src: string) => `![](${attName(decodeURIComponent(src))})`)
  return s.replace(/\n{3,}/g, '\n\n').trim()
}

r.get('/export/all.zip', (c) => {
  const notes = allNotes()
  const atts = allAttachments()
  const tagMap = tagsByNote(notes.map((n) => n.id))
  const byNote = new Map<string, AttRow[]>()
  for (const a of atts) {
    const list = byNote.get(a.note_id) || []
    list.push(a)
    byNote.set(a.note_id, list)
  }

  // 文件名去重：同名加序号
  const used = new Set<string>()
  const files: TarFile[] = []
  const now = Date.now()

  for (const a of atts) {
    const full = path.join(ATTACH_DIR, a.filename)
    if (!fs.existsSync(full)) continue
    files.push({ name: `attachments/${a.filename}`, data: fs.readFileSync(full) })
  }

  for (const n of notes) {
    const base = safeName(n.title, 'note-' + n.id.slice(0, 8))
    let file = `notes/${base}.md`
    let i = 2
    while (used.has(file)) file = `notes/${base}-${i++}.md`
    used.add(file)

    const list = byNote.get(n.id) || []
    const tagLine = (tagMap.get(n.id) || []).join(', ')
    const fm = [
      '---',
      `id: ${n.id}`,
      `title: ${JSON.stringify(n.title)}`,
      `created: ${n.created_at}`,
      `updated: ${n.updated_at}`,
      `color: ${n.color}`,
      `pinned: ${!!n.pinned}`,
      `archived: ${!!n.archived}`,
      `deleted: ${n.deleted_at ? 'true' : 'false'}`,
      `tags: [${tagLine}]`,
      '---',
      '',
    ].join('\n')

    const attName = (src: string) => {
      const base2 = path.basename(src.split('?')[0])
      return '../attachments/' + base2
    }
    let body = htmlToMd(n.content || '', attName)
    if (!body.trim() && n.content_text.trim()) body = n.content_text.trim()
    const attLines = list.length
      ? '\n\n---\n\n**附件**\n\n' + list.map((a) => `- [${a.filename}](../attachments/${a.filename})`).join('\n')
      : ''
    files.push({ name: file, data: Buffer.from(fm + '# ' + (n.title || '（无标题）') + '\n\n' + body + attLines + '\n', 'utf-8'), mtime: now })
  }

  const readme = `# MemoPad 全量导出

导出时间：${new Date().toLocaleString('zh-CN')}
便签：${notes.length} 条　附件：${atts.length} 个

## 目录

- \`notes/\`　一条便签一个 Markdown，开头是 front-matter（id、标签、创建/更新时间、是否归档）
- \`attachments/\`　图片与文件原件
- \`manifest.json\`　条数与版本，用来核对是否完整

## 怎么用

- **看**：整个目录丢进 Obsidian / Typora / VS Code，直接读
- **搜**：\`grep -r "关键词" notes/\`
- **导回 MemoPad**：用设置里的「从备份恢复」上传 .tar.gz 备份包（不是这个导出包）。
  这个包是给人看的，没有数据库结构，无法直接导回。

## 注意

Markdown 是够用级转换：标题、粗体、列表、引用、代码块、表格、链接、图片都保留，
但自定义样式、嵌套表格、复杂排版会有损失。要 100% 保真请用 .tar.gz 备份。
`
  files.push({ name: 'README.md', data: Buffer.from(readme, 'utf-8'), mtime: now })
  files.push({
    name: 'manifest.json',
    data: Buffer.from(
      JSON.stringify(
        { app: 'MemoPad', exportedAt: new Date().toISOString(), notes: notes.length, attachments: atts.length, files: files.length + 1 },
        null,
        2,
      ),
      'utf-8',
    ),
    mtime: now,
  })

  const buf = tarGz(files)
  c.header('Content-Type', 'application/gzip')
  c.header('Content-Disposition', `attachment; filename="memopad-export-${crypto.randomUUID().slice(0, 8)}.tar.gz"`)
  return c.body(new Uint8Array(buf))
})
