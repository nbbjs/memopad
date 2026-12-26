/**
 * 恢复（v0.21）
 * ------------------------------------------------------------------
 * 备份做了一年，最怕的是"备份有用，但没人验证过能不能恢复"。
 * 这一版把恢复做成一条能走通的路：
 *
 *   1) 上传 .tar.gz 备份包（或直接用 data/backups 里的某一份）
 *   2) **先体检**：解开、找库、跑 PRAGMA integrity_check、比对 schemaVersion、数条数
 *   3) **再确认**：显示"这份包里有什么"，用户选 覆盖 / 合并
 *   4) **自动留存**：真正写入前先给当前数据做一份备份（可回滚）
 *   5) 事务里写库，失败整体回滚，不留下半个库
 *
 * 几个关键决定：
 *   - 不替换 .db 文件，而是把备份里的行读出来 INSERT 进当前库。
 *     换文件要重启进程、要处理 WAL/附属文件、多用户还要处理每人一库；
 *     INSERT 走同一条代码路径，事务能保证原子性，且天然支持合并模式。
 *   - tar 自己解。Alpine 镜像里不一定有 tar 命令，而 ustar 格式解析只有几十行，
 *     比引一个依赖或 fork 子进程更可控（也能防路径穿越）。
 *   - 附件按文件名存在即跳过：附件 id 是 uuid，不会撞；真撞了也不能覆盖对方数据。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import Database from 'better-sqlite3'
import { DATA_DIR, ATTACH_DIR, getDb, currentOwner } from './db.js'
import { createBackup } from './backup.js'
import { notifyRestore } from './plugins/host.js'

/* ------------------------------------------------------------------ *
 * tar.gz 解析
 * ------------------------------------------------------------------ */

export type TEntry = { name: string; data: Buffer }

function octal(buf: Buffer, off: number, len: number): number {
  const s = buf.toString('ascii', off, off + len).replace(/\0[\s\S]*$/, '').trim()
  if (!s) return 0
  const n = parseInt(s, 8)
  return Number.isNaN(n) ? 0 : n
}

/** 解 .tar.gz 成 { 名字 → 内容 }。只认普通文件，目录与 PAX/GNU 扩展做兼容跳过。 */
export function untar(buf: Buffer): TEntry[] {
  let raw: Buffer
  try {
    raw = zlib.gunzipSync(buf)
  } catch {
    throw new Error('不是有效的 gzip 包，请上传 .tar.gz 格式的备份')
  }
  const out: TEntry[] = []
  let p = 0
  let longName: string | null = null
  let paxPath: string | null = null
  while (p + 512 <= raw.length) {
    const head = raw.subarray(p, p + 512)
    if (head.every((b) => b === 0)) break
    const size = octal(head, 124, 12)
    const type = head[156] === 0 ? '0' : String.fromCharCode(head[156])
    const nameRaw = head.toString('utf-8', 0, 100).replace(/\0[\s\S]*$/, '')
    const prefix = head.toString('utf-8', 345, 500).replace(/\0[\s\S]*$/, '')
    let name = prefix ? `${prefix}/${nameRaw}` : nameRaw
    p += 512
    if (p + size > raw.length) throw new Error('包被截断（文件内容不完整）')
    const data = raw.subarray(p, p + size)
    p += size + ((512 - (size % 512)) % 512)

    if (type === 'L') {
      longName = data.toString('utf-8').replace(/\0[\s\S]*$/, '')
      continue
    }
    if (type === 'x' || type === 'g') {
      const m = data.toString('utf-8').match(/(?:^|\n)\d+ path=([^\n]*)\n/)
      if (m) paxPath = m[1]
      continue
    }
    if (longName) {
      name = longName
      longName = null
    }
    if (paxPath) {
      name = paxPath
      paxPath = null
    }
    if (type === '5') continue // 目录
    if (type !== '0') continue // 符号链接、设备等一律不收
    name = name.replace(/^\.\//, '')
    // 防穿越：绝对路径、.. 段一律拒绝
    if (name.startsWith('/') || name.split('/').includes('..')) {
      throw new Error(`包里含有不安全的路径：${name}`)
    }
    out.push({ name, data: Buffer.from(data) })
  }
  return out
}

/* ------------------------------------------------------------------ *
 * 落盘与体检
 * ------------------------------------------------------------------ */

const STAGE_ROOT = path.join(DATA_DIR, '.restore')
/** token → 到期时间。一次恢复流程 10 分钟内有效，过后自动清理 */
const staged = new Map<string, { dir: string; expires: number }>()

function cleanupStaged(): void {
  const now = Date.now()
  for (const [k, v] of staged) {
    if (v.expires < now) {
      fs.rmSync(v.dir, { recursive: true, force: true })
      staged.delete(k)
    }
  }
}

export type PackFile = { name: string; size: number }

export type Inspect = {
  token: string
  manifest: Record<string, unknown> | null
  /** 包里找到的数据库（相对路径 → 统计） */
  dbs: Array<{ file: string; schemaVersion: number; notes: number; tags: number; integrity: string }>
  currentSchema: number
  /** ok=可直接恢复；newer=备份来自更高版本，拒绝 */
  compat: 'ok' | 'newer' | 'bad'
  attachments: number
  totalBytes: number
  files: PackFile[]
  warnings: string[]
}

/**
 * 路径里是否按顺序出现这些段。
 * 为什么不用 `name.includes('/users/')`：条目名有两种来源——
 * 上传的 tar.gz 带顶层目录（`<备份名>/users/x/memopad.db`），
 * 本地备份是 fs 遍历出来的（`users/x/memopad.db`，**没有前导斜杠**）。
 * 用 includes('/users/') 判断，本地备份永远匹配不到：附件数显示 0，
 * 多用户时还会挑错库（该恢复自己的，结果恢复了主库）。
 */
function hasSegs(name: string, ...segs: string[]): boolean {
  const parts = name.split('/').filter(Boolean)
  for (let i = 0; i + segs.length <= parts.length; i++) {
    if (segs.every((s, k) => parts[i + k] === s)) return true
  }
  return false
}

/** 从一堆条目里挑出"当前身份该用的那个库" */
function classify(entries: TEntry[], owner: string | null) {
  const dbs = entries.filter((e) => e.name.endsWith('.db'))
  const ownerDb = owner ? dbs.find((e) => hasSegs(e.name, 'users', owner)) : undefined
  const single = dbs.find((e) => !hasSegs(e.name, 'users') && e.name.endsWith('memopad.db'))
  const chosen = ownerDb || single
  const attachments = entries.filter((e) => hasSegs(e.name, 'attachments') && !e.name.endsWith('/'))
  const manifestEntry = entries.find((e) => e.name.endsWith('manifest.json'))
  return { dbs, chosen, attachments, manifestEntry }
}

function inspectDb(file: string): { schemaVersion: number; notes: number; tags: number; integrity: string } {
  const d = new Database(file, { readonly: true, fileMustExist: true })
  try {
    const integrity = String(d.pragma('integrity_check', { simple: true }))
    const schemaVersion = Number(d.pragma('user_version', { simple: true }) || 0)
    let notes = 0
    let tags = 0
    try {
      notes = Number((d.prepare('SELECT COUNT(*) AS c FROM notes').get() as { c: number }).c)
    } catch {
      /* 老包可能没有 notes 表 */
    }
    try {
      tags = Number((d.prepare('SELECT COUNT(*) AS c FROM tags').get() as { c: number }).c)
    } catch {
      /* schema<5 */
    }
    return { schemaVersion, notes, tags, integrity }
  } finally {
    d.close()
  }
}

/** 解包 → 落到临时目录 → 体检，返回 token 供 apply 使用 */
export function stagePackage(buf: Buffer): Inspect {
  cleanupStaged()
  const entries = untar(buf)
  const token = crypto.randomUUID()
  const dir = path.join(STAGE_ROOT, token)
  fs.mkdirSync(dir, { recursive: true })

  let totalBytes = 0
  for (const e of entries) {
    const full = path.join(dir, e.name)
    // 再查一次穿越（untar 已查，这里防拼接后越界）
    if (!path.resolve(full).startsWith(path.resolve(dir) + path.sep)) continue
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, e.data)
    totalBytes += e.data.length
  }

  return inspectStaged(dir, entries, token, totalBytes)
}

/** 直接用 data/backups/<name> 这份备份（不经过上传） */
export function stageLocalBackup(name: string): Inspect {
  if (!/^[0-9]{8}-[0-9]{6}$/.test(name)) throw new Error('备份名不合法')
  const src = path.join(DATA_DIR, 'backups', name)
  if (!fs.existsSync(src)) throw new Error('没有这份备份')
  cleanupStaged()
  const token = crypto.randomUUID()
  const dir = path.join(STAGE_ROOT, token)
  fs.mkdirSync(dir, { recursive: true })
  fs.cpSync(src, dir, { recursive: true })

  const entries: TEntry[] = []
  let totalBytes = 0
  const walk = (d: string, prefix: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name)
      if (e.isDirectory()) walk(full, `${prefix}${e.name}/`)
      else {
        const data = fs.readFileSync(full)
        entries.push({ name: `${prefix}${e.name}`, data })
        totalBytes += data.length
      }
    }
  }
  walk(dir, '')
  return inspectStaged(dir, entries, token, totalBytes)
}

function inspectStaged(dir: string, entries: TEntry[], token: string, totalBytes: number): Inspect {
  const owner = currentOwner()
  const { dbs, chosen, attachments, manifestEntry } = classify(entries, owner)
  const currentSchema = Number(getDb().pragma('user_version', { simple: true }) || 0)

  const warnings: string[] = []
  if (!chosen) warnings.push('包里没找到 memopad.db，这份备份可能不是 MemoPad 的')
  if (entries.some((e) => e.name.includes('/users/'))) {
    warnings.push('这份备份含多用户数据，本次只会恢复当前账号的那一份')
  }

  let manifest: Record<string, unknown> | null = null
  if (manifestEntry) {
    try {
      manifest = JSON.parse(manifestEntry.data.toString('utf-8'))
    } catch {
      warnings.push('manifest.json 解析失败（不影响数据本身）')
    }
  }

  const dbStats: Inspect['dbs'] = []
  for (const e of dbs) {
    try {
      const s = inspectDb(path.join(dir, e.name))
      dbStats.push({ file: e.name, ...s })
    } catch (err) {
      warnings.push(`${e.name} 打不开：${(err as Error).message}`)
    }
  }

  const mine = dbStats.find((d) => chosen && d.file === chosen.name)
  let compat: Inspect['compat'] = 'bad'
  if (mine) {
    if (mine.integrity !== 'ok') compat = 'bad'
    else compat = mine.schemaVersion > currentSchema ? 'newer' : 'ok'
  }

  staged.set(token, { dir, expires: Date.now() + 10 * 60_000 })

  return {
    token,
    manifest,
    dbs: dbStats,
    currentSchema,
    compat,
    attachments: attachments.length,
    totalBytes,
    files: entries.filter((e) => !e.name.endsWith('/')).map((e) => ({ name: e.name, size: e.data.length })),
    warnings,
  }
}

/* ------------------------------------------------------------------ *
 * 写入
 * ------------------------------------------------------------------ */

export type ApplyResult = {
  ok: boolean
  mode: 'replace' | 'merge'
  inserted: number
  skipped: number
  tagsAdded: number
  attachments: number
  preBackup: string
}

const NOTE_DEFAULT: Record<string, unknown> = {
  title: '',
  content: '',
  content_text: '',
  color: 'default',
  pinned: 0,
  archived: 0,
  deleted_at: null,
  type: 'note',
  meta: '{}',
}

function columnsOf(d: Database.Database, table: string): string[] {
  return (d.pragma(`table_info(${table})`) as Array<{ name: string }>).map((c) => c.name)
}

function rowsOf(d: Database.Database, table: string): Array<Record<string, unknown>> {
  try {
    return d.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>
  } catch {
    return [] // 老备份没有这张表
  }
}

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/* ---- 恢复日志（v0.22）----
   一次恢复要留下的东西：什么时候、谁的模式、写进去多少、备份留在哪。
   为什么单独一个文件而不是塞进数据库：库本身刚被覆盖过，
   日志要是也在库里，跟被恢复掉的数据一起没了才是笑话。 */
export const RESTORE_LOG = path.join(DATA_DIR, 'restore.log')

export type RestoreLogLine = {
  t: string
  mode: 'replace' | 'merge'
  source: 'upload' | 'local'
  inserted: number
  skipped: number
  tagsAdded: number
  attachments: number
  preBackup: string
  notesBefore: number
  ms: number
  ok: boolean
  error?: string
}

function appendRestoreLog(line: RestoreLogLine): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    fs.appendFileSync(RESTORE_LOG, JSON.stringify(line) + '\n')
    // 只留最近 200 行，避免长期使用把文件撑成几十 MB
    const buf = fs.readFileSync(RESTORE_LOG, 'utf-8')
    if (buf.length > 200 * 512) {
      const lines = buf.trim().split('\n').slice(-200)
      fs.writeFileSync(RESTORE_LOG, lines.join('\n') + '\n')
    }
  } catch {
    /* 日志失败不能影响恢复本身 */
  }
}

/** 读恢复日志（新的在前） */
export function readRestoreLog(limit = 20): RestoreLogLine[] {
  if (!fs.existsSync(RESTORE_LOG)) return []
  try {
    const lines = fs.readFileSync(RESTORE_LOG, 'utf-8').trim().split('\n').slice(-200)
    const out: RestoreLogLine[] = []
    for (const l of lines) {
      try {
        out.push(JSON.parse(l) as RestoreLogLine)
      } catch {
        /* 跳过坏行 */
      }
    }
    return out.reverse().slice(0, limit)
  } catch {
    return []
  }
}

/** 把体检过的临时目录真正写进当前库 */
export async function applyStaged(token: string, mode: 'replace' | 'merge', source: 'upload' | 'local' = 'upload'): Promise<ApplyResult> {
  const rec = staged.get(token)
  if (!rec || rec.expires < Date.now()) throw new Error('这次恢复已过期，请重新上传备份')
  const dir = rec.dir

  const owner = currentOwner()
  const all: TEntry[] = []
  const walk = (d: string, prefix: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name)
      if (e.isDirectory()) walk(full, `${prefix}${e.name}/`)
      else all.push({ name: `${prefix}${e.name}`, data: fs.readFileSync(full) })
    }
  }
  walk(dir, '')
  const { chosen } = classify(all, owner)
  if (!chosen) throw new Error('包里没找到可恢复的数据库')
  const srcFile = path.join(dir, chosen.name)

  const db = getDb()
  const currentSchema = Number(db.pragma('user_version', { simple: true }) || 0)
  const src = new Database(srcFile, { readonly: true, fileMustExist: true })
  let result: ApplyResult
  try {
    const integrity = String(src.pragma('integrity_check', { simple: true }))
    if (integrity !== 'ok') throw new Error(`源库完整性检查未通过：${integrity}`)
    const srcSchema = Number(src.pragma('user_version', { simple: true }) || 0)
    if (srcSchema > currentSchema) {
      throw new Error(`备份来自更高版本（schema ${srcSchema} > 当前 ${currentSchema}），请先升级 MemoPad 再恢复`)
    }

    // 恢复前留存：万一选错模式，还能从这里回退
    const pre = createBackup()
    const notesBefore = Number((db.prepare('SELECT COUNT(*) AS c FROM notes').get() as { c: number }).c)
    const startedAt = Date.now()

    const srcNotes = rowsOf(src, 'notes')
    const srcTags = rowsOf(src, 'tags')
    const srcNoteTags = rowsOf(src, 'note_tags')
    const srcAtts = rowsOf(src, 'attachments')

    const notesCols = columnsOf(db, 'notes')
    const tagsCols = columnsOf(db, 'tags')

    let inserted = 0
    let skipped = 0
    let tagsAdded = 0

    const tx = db.transaction(() => {
      if (mode === 'replace') {
        db.prepare('DELETE FROM note_tags').run()
        db.prepare('DELETE FROM tags').run()
        db.prepare('DELETE FROM attachments').run()
        db.prepare('DELETE FROM notes').run()
      }

      const noteIds = new Set(
        (db.prepare('SELECT id FROM notes').all() as Array<{ id: string }>).map((r) => r.id),
      )

      // 1) 便签
      const insNote = (cols: string[]) =>
        db.prepare(`INSERT INTO notes (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
      for (const row of srcNotes) {
        const id = String(row.id || '')
        if (!id) {
          skipped++
          continue
        }
        if (mode === 'merge' && noteIds.has(id)) {
          skipped++
          continue
        }
        const use = notesCols.filter((c) => c in row)
        const vals = use.map((c) => row[c])
        // 源里缺失但当前库要求非空的列，补默认值
        for (const c of notesCols) {
          if (use.includes(c)) continue
          if (c === 'id') continue
          if (c in NOTE_DEFAULT) {
            use.push(c)
            vals.push(c === 'content_text' ? stripHtml(String(row.content || '')) : NOTE_DEFAULT[c])
          }
        }
        const now = new Date().toISOString()
        for (const c of ['created_at', 'updated_at']) {
          if (notesCols.includes(c) && !use.includes(c)) {
            use.push(c)
            vals.push(now)
          }
        }
        insNote(use).run(...vals)
        noteIds.add(id)
        inserted++
      }

      // 2) 标签（按名字复用，避免"MemoPad"和"memopad"变成两个）
      const tagByName = new Map<string, string>()
      for (const r of db.prepare('SELECT id, name FROM tags').all() as Array<{ id: string; name: string }>) {
        tagByName.set(r.name.toLowerCase(), r.id)
      }
      const tagIdMap = new Map<string, string>()
      for (const row of srcTags) {
        const name = String(row.name || '').trim()
        if (!name) continue
        const hit = tagByName.get(name.toLowerCase())
        if (hit) {
          tagIdMap.set(String(row.id), hit)
          continue
        }
        let id = String(row.id || '') || crypto.randomUUID()
        // id 撞了（不同标签同名 id）就换一个
        if ((db.prepare('SELECT 1 FROM tags WHERE id = ?').get(id) as unknown) !== undefined) {
          id = crypto.randomUUID()
        }
        const use = tagsCols.filter((c) => c in row && c !== 'id')
        const vals = use.map((c) => row[c])
        db.prepare(`INSERT INTO tags (id${use.length ? ',' + use.join(',') : ''}) VALUES (?${use.length ? ',' + use.map(() => '?').join(',') : ''})`).run(id, ...vals)
        tagByName.set(name.toLowerCase(), id)
        tagIdMap.set(String(row.id), id)
        tagsAdded++
      }

      // 3) 便签↔标签
      const insNT = db.prepare('INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)')
      for (const row of srcNoteTags) {
        const nid = String(row.note_id || '')
        const tid = tagIdMap.get(String(row.tag_id || ''))
        if (!nid || !tid) continue
        if (!noteIds.has(nid)) continue
        insNT.run(nid, tid)
      }

      // 4) 附件元信息（文件在下面拷，先保证行只在便签存在时插入）
      const attCols = columnsOf(db, 'attachments')
      let attCount = 0
      for (const row of srcAtts) {
        const nid = String(row.note_id || '')
        if (!noteIds.has(nid)) continue
        const use = attCols.filter((c) => c in row)
        try {
          db.prepare(`INSERT OR IGNORE INTO attachments (${use.join(',')}) VALUES (${use.map(() => '?').join(',')})`).run(
            ...use.map((c) => row[c]),
          )
          attCount++
        } catch {
          /* 单条坏了不影响整体 */
        }
      }

      // 覆盖模式重建全文索引，杜绝 rowid 复用留下的脏页
      if (mode === 'replace') {
        try {
          db.prepare("INSERT INTO notes_fts(notes_fts) VALUES('rebuild')").run()
        } catch {
          /* 没装 trigram 时忽略 */
        }
      }

      result = {
        ok: true,
        mode,
        inserted,
        skipped,
        tagsAdded,
        attachments: attCount,
        preBackup: pre.name,
      }
    })
    tx()

    // 5) 附件文件：事务外拷贝（大文件不该长时间占着写锁）
    const attSrc = path.join(dir, path.dirname(chosen.name), 'attachments')
    const srcAttDir = fs.existsSync(attSrc) ? attSrc : path.join(dir, 'attachments')
    if (fs.existsSync(srcAttDir)) {
      fs.mkdirSync(ATTACH_DIR, { recursive: true })
      for (const f of fs.readdirSync(srcAttDir, { withFileTypes: true })) {
        if (!f.isFile()) continue
        const dest = path.join(ATTACH_DIR, f.name)
        if (fs.existsSync(dest)) continue
        fs.copyFileSync(path.join(srcAttDir, f.name), dest)
      }
    }

    // 留档 + 通知插件（v0.22）
    appendRestoreLog({
      t: new Date().toISOString(),
      mode,
      source,
      inserted: result!.inserted,
      skipped: result!.skipped,
      tagsAdded: result!.tagsAdded,
      attachments: result!.attachments,
      preBackup: result!.preBackup,
      notesBefore,
      ms: Date.now() - startedAt,
      ok: true,
    })
    // 插件可能缓存了便签 id；恢复后必须让它知道，并重建运行时
    try {
      await notifyRestore({
        mode,
        inserted: result!.inserted,
        skipped: result!.skipped,
        tagsAdded: result!.tagsAdded,
        attachments: result!.attachments,
        preBackup: result!.preBackup,
      })
    } catch (err) {
      console.error('[restore] 通知插件失败：', (err as Error).message)
    }
    return result!
  } catch (err) {
    appendRestoreLog({
      t: new Date().toISOString(),
      mode,
      source,
      inserted: 0,
      skipped: 0,
      tagsAdded: 0,
      attachments: 0,
      preBackup: '',
      notesBefore: 0,
      ms: 0,
      ok: false,
      error: (err as Error).message,
    })
    throw err
  } finally {
    src.close()
    fs.rmSync(dir, { recursive: true, force: true })
    staged.delete(token)
  }
}
