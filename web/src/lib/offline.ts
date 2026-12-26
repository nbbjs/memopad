/**
 * 离线队列（v0.23）
 * ------------------------------------------------------------------
 * 目标很小：**在地铁里、电梯里、楼道里，能先把想法写下来**，联网后自动落地。
 *
 * 为什么只做"新建"不做"编辑"：
 *   编辑要解决冲突（同一条便签在离线时被改过，联网后服务端也变过，谁是准的？）。
 *   新建没有冲突——一条本地生成的便签，服务端没有同 id 的记录，插进去就行。
 *   把有冲突风险的路径先关掉，比事后解释"为什么你的修改被覆盖了"要好。
 *
 * 存储用 IndexedDB 而不是 localStorage：
 *   正文里可能贴长文，localStorage 总共只有 5MB 左右，而且同步 API 会卡主线程。
 *   IndexedDB 异步、容量按磁盘配额走。
 *
 * 降级策略：IndexedDB 打不开（隐私模式/老浏览器）就退到内存数组——
 *   能撑到页面刷新，至少不会让"点了保存什么都没发生"。
 */
import type { Note } from '../plugin/types'

const DB_NAME = 'memopad-offline'
const STORE = 'pending'
const DB_VER = 1

export type PendingNote = {
  /** 本地生成的 id，仅用于列表占位与去重，不会发给服务端 */
  clientId: string
  title: string
  content: string
  tags?: string[]
  createdAt: string
  attempts: number
  lastError?: string
}

let dbPromise: Promise<IDBDatabase | null> | null = null
/** IndexedDB 不可用时的兜底：至少本次会话能记住 */
const memory: PendingNote[] = []

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null)
    try {
      const req = indexedDB.open(DB_NAME, DB_VER)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'clientId' })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return dbPromise
}

function tx(db: IDBDatabase, mode: IDBTransactionMode): IDBObjectStore {
  return db.transaction(STORE, mode).objectStore(STORE)
}

export async function addPending(input: { title?: string; content?: string; tags?: string[] }): Promise<PendingNote> {
  const item: PendingNote = {
    clientId: (globalThis.crypto?.randomUUID?.() || `local-${Date.now()}-${Math.random().toString(36).slice(2)}`),
    title: input.title || '',
    content: input.content || '',
    tags: input.tags,
    createdAt: new Date().toISOString(),
    attempts: 0,
  }
  const db = await openDb()
  if (!db) {
    memory.push(item)
    return item
  }
  await new Promise<void>((resolve) => {
    const req = tx(db, 'readwrite').put(item)
    req.onsuccess = () => resolve()
    req.onerror = () => resolve()
  })
  return item
}

async function listPending(): Promise<PendingNote[]> {
  const db = await openDb()
  if (!db) return [...memory]
  return new Promise((resolve) => {
    const req = tx(db, 'readonly').getAll()
    req.onsuccess = () => {
      const rows = (req.result as PendingNote[]) || []
      rows.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      resolve(rows)
    }
    req.onerror = () => resolve([])
  })
}

export async function countPending(): Promise<number> {
  return (await listPending()).length
}

async function removePending(clientId: string): Promise<void> {
  const db = await openDb()
  if (!db) {
    const i = memory.findIndex((m) => m.clientId === clientId)
    if (i >= 0) memory.splice(i, 1)
    return
  }
  await new Promise<void>((resolve) => {
    const req = tx(db, 'readwrite').delete(clientId)
    req.onsuccess = () => resolve()
    req.onerror = () => resolve()
  })
}

async function markFailed(item: PendingNote, err: string): Promise<void> {
  const next = { ...item, attempts: item.attempts + 1, lastError: err.slice(0, 300) }
  const db = await openDb()
  if (!db) {
    const i = memory.findIndex((m) => m.clientId === item.clientId)
    if (i >= 0) memory[i] = next
    return
  }
  await new Promise<void>((resolve) => {
    const req = tx(db, 'readwrite').put(next)
    req.onsuccess = () => resolve()
    req.onerror = () => resolve()
  })
}

/**
 * 把队列里的便签真正写进服务端。
 * - 成功：从队列删掉
 * - 失败：attempts+1，留在队列里等下次（不做指数退避，用户下次打开页面再试就够）
 * - 连续失败 5 次的：**不删**，但会带 lastError，界面上能看出来是哪条卡住了
 */
export async function flushPending(
  create: (input: { title?: string; content?: string; tags?: string[] }) => Promise<Note>,
): Promise<{ ok: number; failed: number }> {
  const rows = await listPending()
  let ok = 0
  let failed = 0
  for (const r of rows) {
    try {
      await create({ title: r.title, content: r.content, tags: r.tags })
      await removePending(r.clientId)
      ok += 1
    } catch (err) {
      await markFailed(r, (err as Error).message || '未知错误')
      failed += 1
      // 看起来是网络问题就别继续打了，等下一次 online
      if (!navigator.onLine) break
    }
  }
  return { ok, failed }
}

/** 当前是否离线（给界面用的粗判断，真断流时 fetch 失败还会再兜一层） */
export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}
