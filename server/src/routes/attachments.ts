/**
 * 附件（图片为主）
 * 文件落盘在 /data/attachments，库里只存元信息
 * 这样可以随时用 rsync 备份，也不会把 SQLite 撑大
 */
import { prefixed } from '../lib/gateway.js'
import { Hono } from 'hono'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ATTACH_DIR, getDb } from '../db.js'
import {
  deleteAttachmentFiles,
  diskUsage,
  referencedFilenames,
  scanDisk,
} from '../lib/attachment-files.js'
import { backfillThumbs, makeThumb } from '../lib/thumbs.js'

const router = new Hono()

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
}

router.post('/:noteId/attachments', async (c) => {
  const noteId = c.req.param('noteId')
  const db = getDb()
  const note = db.prepare('SELECT id FROM notes WHERE id = ?').get(noteId)
  if (!note) return c.json({ error: 'note not found' }, 404)

  const body = await c.req.parseBody()
  const file = body['file']
  if (!(file instanceof File)) return c.json({ error: 'missing file' }, 400)

  const mime = file.type || 'application/octet-stream'
  const ext = MIME_EXT[mime] || path.extname(file.name).replace('.', '') || 'bin'
  const id = crypto.randomUUID()
  const filename = `${id}.${ext}`

  fs.writeFileSync(path.join(ATTACH_DIR, filename), Buffer.from(await file.arrayBuffer()))

  // v2.0：顺手出一张缩略图。失败不阻塞上传——图已经存好了，
  // 缩略图缺了只是卡片上多花点流量，不该让"用户以为图没传上去"。
  const thumb = await makeThumb(filename, mime)

  db.prepare(`
    INSERT INTO attachments (id, note_id, filename, mime, size, created_at, thumb)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, noteId, filename, mime, file.size, new Date().toISOString(), thumb)

  return c.json({ id, url: prefixed(`/api/files/${filename}`), thumbUrl: thumb ? prefixed(`/api/files/${thumb}`) : null, mime, size: file.size }, 201)
})

/**
 * 回填缩略图（v2.0）
 * 存量图片（v2.0 之前上传的）没有缩略图，用户点一次就补齐。
 * 分批：一次最多 50 张，返回 remaining，前端可以循环调到 0，避免一个请求跑几十秒超时。
 */
router.post('/attachments/thumbs/backfill', async (c) => {
  const limit = Math.min(Number(c.req.query('limit') || 30) || 30, 50)
  const r = await backfillThumbs(limit)
  return c.json(r)
})

/** 静态读取附件，带基础防穿越 */
router.get('/files/:filename', (c) => {
  const name = path.basename(c.req.param('filename'))
  const full = path.join(ATTACH_DIR, name)
  if (!fs.existsSync(full)) return c.json({ error: 'not found' }, 404)
  const buf = fs.readFileSync(full)
  const ext = path.extname(name).slice(1).toLowerCase()
  const mime = Object.entries(MIME_EXT).find(([, e]) => e === ext)?.[0] || 'application/octet-stream'
  return new Response(buf, { headers: { 'Content-Type': mime, 'Cache-Control': 'public, max-age=31536000' } })
})

/**
 * 存储概览（v1.7）
 * ------------------------------------------------------------------
 * 一次返回"用户想知道的全部空间信息"，避免前端连打四个接口：
 *   库里记录 / 盘上实际 / 孤儿（盘上有库无）/ 缺失（库有盘无）/ 按类型 / 按便签 / 回收站占用
 * 为什么回收站单独统计：软删的便签图片还在盘上，用户"清空回收站"才真正释放，
 * 不单独列出来就会出现"我删了怎么空间没变"的困惑。
 */
router.get('/attachments/stats', (c) => {
  const db = getDb()

  const dbTot = db
    .prepare('SELECT COUNT(*) AS c, COALESCE(SUM(size), 0) AS b FROM attachments')
    .get() as { c: number; b: number }

  const byMime = db
    .prepare('SELECT mime, COUNT(*) AS c, COALESCE(SUM(size), 0) AS b FROM attachments GROUP BY mime ORDER BY b DESC')
    .all() as Array<{ mime: string; c: number; b: number }>

  const topNotes = db
    .prepare(`
      SELECT a.note_id AS noteId, COUNT(*) AS count, SUM(a.size) AS bytes,
             n.title AS title, n.deleted_at AS deletedAt
        FROM attachments a
        LEFT JOIN notes n ON n.id = a.note_id
       GROUP BY a.note_id
       ORDER BY bytes DESC
       LIMIT 10
    `)
    .all() as Array<{ noteId: string; count: number; bytes: number; title: string | null; deletedAt: string | null }>

  const trash = db
    .prepare(`
      SELECT COUNT(*) AS c, COALESCE(SUM(a.size), 0) AS b
        FROM attachments a
        JOIN notes n ON n.id = a.note_id
       WHERE n.deleted_at IS NOT NULL
    `)
    .get() as { c: number; b: number }

  // 盘 vs 库 对齐：两边差集就是两类问题
  const disk = scanDisk()
  const refd = referencedFilenames()
  const onDisk = new Set(disk.map((f) => f.name))
  let orphanCount = 0
  let orphanBytes = 0
  for (const f of disk) {
    if (refd.has(f.name)) continue
    orphanCount++
    orphanBytes += f.size
  }
  const rows = db.prepare('SELECT filename FROM attachments').all() as Array<{ filename: string }>
  const missing = rows.filter((r) => !onDisk.has(r.filename)).length

  return c.json({
    db: { count: dbTot.c, bytes: dbTot.b },
    disk: diskUsage(),
    orphans: { count: orphanCount, bytes: orphanBytes },
    missing,
    trash: { count: trash.c, bytes: trash.b },
    byMime,
    topNotes,
  })
})

/** 孤儿文件清单：盘上有、任何库都没引用。按体积倒序，一次只给前 200 个免得回包太大 */
router.get('/attachments/orphans', (c) => {
  const limit = Math.min(Number(c.req.query('limit') || 200) || 200, 2000)
  const refd = referencedFilenames()
  const all = scanDisk().filter((f) => !refd.has(f.name))
  const items = all
    .sort((a, b) => b.size - a.size)
    .slice(0, limit)
    .map((f) => ({ name: f.name, size: f.size, mtime: new Date(f.mtimeMs).toISOString() }))
  return c.json({
    items,
    total: { count: all.length, bytes: all.reduce((s, f) => s + f.size, 0) },
  })
})

/**
 * 清理孤儿。
 * 安全设计（这里的"删文件"不可撤销，所以宁可少删）：
 *   1) 传 names 就只删这些，且**删前再核一次**是否仍无人引用（防止列表旧了误删刚上传的图）
 *   2) 传 all=true 才按全量孤儿删
 *   3) `?dryRun=1` 只报数字不动手（前端第一次点先 dryRun，确认框里显示"将释放 xx MB"）
 */
router.post('/attachments/orphans/clean', async (c) => {
  const dryRun = c.req.query('dryRun') === '1'
  const body = (await c.req.json().catch(() => ({}))) as { names?: unknown; all?: unknown }
  const all = body.all === true
  const names = Array.isArray(body.names)
    ? body.names.filter((n): n is string => typeof n === 'string').map((n) => path.basename(n))
    : []

  if (!all && !names.length) return c.json({ error: '要么给 names，要么 all=true' }, 400)

  const refd = referencedFilenames()
  const diskMap = new Map(scanDisk().map((f) => [f.name, f]))
  const candidates = (all ? [...diskMap.keys()] : names).filter((n) => diskMap.has(n) && !refd.has(n))

  const bytes = candidates.reduce((s, n) => s + (diskMap.get(n)?.size || 0), 0)
  if (dryRun) {
    return c.json({ dryRun: true, willDelete: { count: candidates.length, bytes } })
  }

  const { deleted, missing } = deleteAttachmentFiles(candidates)
  return c.json({ dryRun: false, deleted, missing, freed: bytes })
})

export default router
