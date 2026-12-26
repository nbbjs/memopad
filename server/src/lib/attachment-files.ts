/**
 * 附件文件层（v1.7）
 * ------------------------------------------------------------------
 * 为什么单独抽一个文件：附件这件事有"库里的行"和"盘上的文件"两份状态，
 * 只要有一处忘记同步就会漏文件（1.6 之前硬删便签只删了行、没删文件，盘上全是垃圾）。
 * 所以把"删文件"收敛成唯一入口，谁要删就调这里，别自己写 fs.unlink。
 */
import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { ATTACH_DIR, DATA_DIR, getDb } from '../db.js'

/** 盘上的一个附件文件 */
export interface DiskFile {
  name: string
  size: number
  mtimeMs: number
}

/** 列出附件目录里所有文件（跳过子目录与隐藏文件，比如 .DS_Store） */
export function scanDisk(): DiskFile[] {
  let names: string[] = []
  try {
    names = fs.readdirSync(ATTACH_DIR)
  } catch {
    return [] // 目录还不存在 = 没有附件，不是错误
  }
  const out: DiskFile[] = []
  for (const name of names) {
    if (name.startsWith('.')) continue
    try {
      const st = fs.statSync(path.join(ATTACH_DIR, name))
      if (!st.isFile()) continue
      out.push({ name, size: st.size, mtimeMs: st.mtimeMs })
    } catch {
      // 扫描期间被别的进程删了，跳过即可
    }
  }
  return out
}

/**
 * 删掉库里有记录、但盘上已经不存在的那类"行"对应的文件。
 * 传入 filename 列表（不是 id），返回真实删掉几个。
 * 文件不存在不报错：目标是"让它不占地方"，本来没有就达成了。
 */
export function deleteAttachmentFiles(filenames: string[]): { deleted: number; missing: number } {
  let deleted = 0
  let missing = 0
  for (const raw of filenames) {
    // 二次防穿越：库里理论上只有 uuid.ext，但不信任任何输入
    const name = path.basename(raw)
    const full = path.join(ATTACH_DIR, name)
    if (!full.startsWith(ATTACH_DIR)) continue
    try {
      fs.unlinkSync(full)
      deleted++
    } catch (e: any) {
      if (e?.code === 'ENOENT') missing++
      // 其它错误（权限）不中断整批，留给上层看 deleted 数对不上
    }
  }
  return { deleted, missing }
}

/** 按便签 id 删掉它的全部附件文件（删行由调用方负责，这里只管盘） */
export function deleteFilesOfNote(noteId: string): { deleted: number; missing: number } {
  // v2.0：缩略图是同目录的派生物，必须跟着原图一起删——
  // 只删原图会留下一堆 .thumb.webp，孤儿扫描也删不掉（它被当成派生物看待）
  const rows = getDb()
    .prepare('SELECT filename, thumb FROM attachments WHERE note_id = ?')
    .all(noteId) as Array<{ filename: string; thumb: string | null }>
  const names: string[] = []
  for (const r of rows) {
    names.push(r.filename)
    if (r.thumb) names.push(r.thumb)
  }
  return deleteAttachmentFiles(names)
}

/** 盘上文件总占用（字节）与数量 */
export function diskUsage(): { count: number; bytes: number } {
  const files = scanDisk()
  return { count: files.length, bytes: files.reduce((s, f) => s + f.size, 0) }
}

/**
 * 全库引用集合（文件名）。
 * 为什么不是只查当前用户的库：多用户模式下大家**共用同一个 attachments 目录**，
 * 只查自己的库会把别人的图判成孤儿，一清理就把别人笔记里的图删了。
 * 所以这里把主库 + 每个用户库的 filename 全收进来。
 * 用只读连接 + 立刻 close：只为取一份名单，不参与业务，不缓存句柄。
 */
export function referencedFilenames(): Set<string> {
  const files = [path.join(DATA_DIR, 'memopad.db')]
  const usersDir = path.join(DATA_DIR, 'users')
  if (fs.existsSync(usersDir)) {
    for (const uid of fs.readdirSync(usersDir)) {
      const p = path.join(usersDir, uid, 'memopad.db')
      if (fs.existsSync(p)) files.push(p)
    }
  }

  const set = new Set<string>()
  for (const file of files) {
    let db: any = null
    try {
      db = new Database(file, { readonly: true })
      const rows = db.prepare('SELECT filename, thumb FROM attachments').all() as Array<{
        filename: string
        thumb: string | null
      }>
      for (const r of rows) {
        set.add(r.filename)
        // v2.0：缩略图也是"被引用的文件"，不收进来就会被当孤儿清掉，
        // 于是每次清理孤儿之后图片都退回原图，白烧流量
        if (r.thumb) set.add(r.thumb)
      }
    } catch {
      // 库还没建表 / 文件损坏：这一份拿不到就跳过，宁可少判孤儿也不误删
    } finally {
      try {
        db?.close()
      } catch {}
    }
  }
  return set
}
