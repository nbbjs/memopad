/**
 * 备份（v0.13）
 * ------------------------------------------------------------------
 * 自托管最怕的不是丢服务器，是"库文件坏了、盘没了、手滑删了"。
 * 这版的备份刻意做得很笨：
 *   - 不打包成 zip，就是一个目录：data/backups/<时间戳>/
 *   - 每个 SQLite 库用 `VACUUM INTO` 生成一致快照（不是 cp，cp 会拿到写到一半的页）
 *   - attachments 整个目录复制（图片不可再生成，必须物理拷）
 *   - 只保留最近 N 份（默认 7），自动删最老的
 * 为什么不做增量：增量要维护 manifest 和校验，出错时最难修。备份的第一原则是"能直接用"。
 *
 * 下载用一个手写的 ustar 打包 + gzip。为什么不用 zip：Alpine 里不一定有 zip 命令，
 * 而 tar 格式只有 512 字节头 + 数据 + 补零，自己写 80 行比引一个依赖稳。
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import Database from 'better-sqlite3'
import { DATA_DIR } from './db.js'

export const BACKUP_DIR = path.join(DATA_DIR, 'backups')
export const KEEP = 7

export type BackupInfo = { name: string; createdAt: string; bytes: number; files: number }

function stamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function dirSize(dir: string): { bytes: number; files: number } {
  let bytes = 0
  let files = 0
  const walk = (p: string) => {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const full = path.join(p, e.name)
      if (e.isDirectory()) walk(full)
      else {
        bytes += fs.statSync(full).size
        files += 1
      }
    }
  }
  walk(dir)
  return { bytes, files }
}

/** 一致快照：VACUUM INTO 会生成一个整理过的、已提交的副本 */
function snapshotDb(srcFile: string, destFile: string): void {
  fs.mkdirSync(path.dirname(destFile), { recursive: true })
  const db = new Database(srcFile, { readonly: true })
  try {
    // 目标文件必须不存在；先删掉半成品
    if (fs.existsSync(destFile)) fs.unlinkSync(destFile)
    db.prepare('VACUUM INTO ?').run(destFile)
  } finally {
    db.close()
  }
}

function copyDir(src: string, dest: string): void {
  if (!fs.existsSync(src)) return
  fs.mkdirSync(dest, { recursive: true })
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name)
    const d = path.join(dest, e.name)
    if (e.isDirectory()) copyDir(s, d)
    else fs.copyFileSync(s, d)
  }
}

/** 同步等待 ms 毫秒（不引 async，因为 createBackup 全程同步） */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** 跑一次备份，返回目录信息 */
export function createBackup(): BackupInfo {
  let name = stamp()
  let dir = path.join(BACKUP_DIR, name)
  // 备份名只精确到秒。同一秒内跑两次（手动连点、或者恢复前的自动备份）会撞名，
  // 后果不是"少一份"而是后一份把前一份**覆盖**掉：恢复时等于拿到一份已经被污染的备份。
  // 撞了就等到下一秒再建，宁可慢一秒，也不能让两份备份共用同一个目录。
  for (let waited = 0; fs.existsSync(dir) && waited < 3000; ) {
    const ms = 1000 - (Date.now() % 1000) + 5
    sleepSync(ms)
    waited += ms
    name = stamp()
    dir = path.join(BACKUP_DIR, name)
  }
  fs.mkdirSync(dir, { recursive: true })

  // 1) 主库（单人模式的便签也在这里）
  const mainDb = path.join(DATA_DIR, 'memopad.db')
  if (fs.existsSync(mainDb)) snapshotDb(mainDb, path.join(dir, 'memopad.db'))

  // 2) 多用户：一人一库，全拷
  const usersDir = path.join(DATA_DIR, 'users')
  if (fs.existsSync(usersDir)) {
    for (const uid of fs.readdirSync(usersDir)) {
      const f = path.join(usersDir, uid, 'memopad.db')
      if (fs.existsSync(f)) snapshotDb(f, path.join(dir, 'users', uid, 'memopad.db'))
    }
  }

  // 3) 附件：图片不可再生成，物理拷贝
  copyDir(path.join(DATA_DIR, 'attachments'), path.join(dir, 'attachments'))

  // 4) 元信息：出问题时能一眼看出这份备份是哪版、什么时候
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({ name, createdAt: new Date().toISOString(), app: 'memopad' }, null, 2),
  )

  const { bytes, files } = dirSize(dir)
  prune()
  return { name, createdAt: new Date().toISOString(), bytes, files }
}

/** 只留最近 KEEP 份 */
export function prune(): void {
  if (!fs.existsSync(BACKUP_DIR)) return
  const names = fs
    .readdirSync(BACKUP_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
  for (const old of names.slice(0, Math.max(0, names.length - KEEP))) {
    fs.rmSync(path.join(BACKUP_DIR, old), { recursive: true, force: true })
  }
}

export function listBackups(): BackupInfo[] {
  if (!fs.existsSync(BACKUP_DIR)) return []
  return fs
    .readdirSync(BACKUP_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => {
      const dir = path.join(BACKUP_DIR, e.name)
      const { bytes, files } = dirSize(dir)
      const mf = path.join(dir, 'manifest.json')
      let createdAt = new Date(fs.statSync(dir).mtime).toISOString()
      try {
        if (fs.existsSync(mf)) createdAt = JSON.parse(fs.readFileSync(mf, 'utf-8')).createdAt || createdAt
      } catch {
        /* 元信息坏了不影响备份本身 */
      }
      return { name: e.name, createdAt, bytes, files }
    })
    .sort((a, b) => (a.name < b.name ? 1 : -1))
}

export function deleteBackup(name: string): boolean {
  // 名字只允许数字和连字符，杜绝 ../ 这种穿越
  if (!/^[0-9]{8}-[0-9]{6}$/.test(name)) return false
  const dir = path.join(BACKUP_DIR, name)
  if (!fs.existsSync(dir)) return false
  fs.rmSync(dir, { recursive: true, force: true })
  return true
}

/* ------------------------------------------------------------------ *
 * 下载：手写 ustar + gzip
 * ------------------------------------------------------------------ */

function octal(n: number, len: number): string {
  return n.toString(8).padStart(len - 1, '0') + '\0'
}

function tarHeader(name: string, size: number, mtime: number): Buffer {
  const buf = Buffer.alloc(512)
  buf.write(name.slice(0, 99), 0, 'utf-8')
  buf.write(octal(0o644, 8), 100, 'ascii') // mode
  buf.write(octal(0, 8), 108, 'ascii') // uid
  buf.write(octal(0, 8), 116, 'ascii') // gid
  buf.write(octal(size, 12), 124, 'ascii')
  buf.write(octal(mtime, 12), 136, 'ascii')
  buf.write('        ', 148, 'ascii') // checksum 占位（8 空格）
  buf.write('0', 156, 'ascii') // typeflag: 普通文件
  buf.write('ustar\0', 257, 'ascii')
  buf.write('00', 263, 'ascii')
  let sum = 0
  for (let i = 0; i < 512; i++) sum += buf[i]
  buf.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii')
  return buf
}

/** 把一份备份打成 tar.gz（同步读，备份目录通常几十 MB，够用） */
export function packBackup(name: string): Buffer | null {
  if (!/^[0-9]{8}-[0-9]{6}$/.test(name)) return null
  const root = path.join(BACKUP_DIR, name)
  if (!fs.existsSync(root)) return null

  const chunks: Buffer[] = []
  const walk = (dir: string, prefix: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      const rel = `${prefix}${e.name}`
      if (e.isDirectory()) walk(full, `${rel}/`)
      else {
        const data = fs.readFileSync(full)
        chunks.push(tarHeader(rel, data.length, Math.floor(fs.statSync(full).mtimeMs / 1000)))
        chunks.push(data)
        const pad = (512 - (data.length % 512)) % 512
        if (pad) chunks.push(Buffer.alloc(pad))
      }
    }
  }
  walk(root, `${name}/`)
  chunks.push(Buffer.alloc(1024)) // 结束块
  return zlib.gzipSync(Buffer.concat(chunks), { level: 6 })
}

/* ------------------------------------------------------------------ *
 * 定时：每小时看一次，今天没备份过就备份
 * ------------------------------------------------------------------ */

export function startBackupScheduler(
  getFlag: (k: string) => boolean,
  getLast: () => string,
  setLast: (d: string) => void,
  /** v0.15：备份完成后把包推到远端（未开开关时传进来的函数自己会短路） */
  afterBackup?: (name: string) => void,
): void {
  const tick = () => {
    try {
      if (!getFlag('autoBackup')) return
      const today = new Date().toISOString().slice(0, 10)
      if (getLast() === today) return
      const info = createBackup()
      setLast(today)
      console.log(`[backup] 自动备份完成：${info.name}（${info.files} 个文件，${(info.bytes / 1024 / 1024).toFixed(1)} MB）`)
      afterBackup?.(info.name)
    } catch (err) {
      // 备份失败不能把服务带崩，下一次整点再试
      console.error('[backup] 自动备份失败：', (err as Error).message)
    }
  }
  tick()
  setInterval(tick, 3600_000).unref?.()
}
