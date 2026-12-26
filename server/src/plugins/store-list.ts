/**
 * 附带插件清单（plugin-store 的只读视图 + 「用户主动卸载过」名单）
 * ------------------------------------------------------------------
 * 单独成文件是为了避开循环依赖：`store.ts` 要 installer 的 `resolveInstallRoot()`，
 * 而 installer 的卸载流程又需要问「这个 id 是不是随包附带的」。
 *
 * `plugin_store_removed` 存 JSON 数组。语义是：**用户自己动手删掉的，别给他长回来**。
 * 有了它，seed 才能从"一辈子只跑一次"变成"每次启动补齐缺的"——
 * 后者才能挡住"标记写过、插件目录后来空了"这种状态（2.2.2 之前就是这么丢插件的）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { getSetting, setSetting } from '../config/flags.js'

/** 安装包里附带的那批插件放在哪（镜像里由 ENV 指到 /app/plugin-store） */
export const PLUGIN_STORE =
  process.env.MEMOPAD_PLUGIN_STORE || path.resolve(process.cwd(), 'plugin-store')

const REMOVED_KEY = 'plugin_store_removed'

function readMarks(): string[] {
  const raw = getSetting(REMOVED_KEY)
  if (!raw) return []
  try {
    const v = JSON.parse(raw) as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** 用户手动卸载过的附带插件 id（这些不再自动装回） */
export function getStoreRemoved(): Set<string> {
  return new Set(readMarks())
}

export function markStoreRemoved(id: string): void {
  const marks = readMarks()
  if (marks.includes(id)) return
  marks.push(id)
  setSetting(REMOVED_KEY, JSON.stringify(marks))
}

/** store 里有哪几个插件（读 manifest 的 id，读不出来就用目录名） */
export function storePluginIds(): Map<string, string> {
  const out = new Map<string, string>() // id -> 目录名
  if (!fs.existsSync(PLUGIN_STORE)) return out
  for (const entry of fs.readdirSync(PLUGIN_STORE, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const mf = path.join(PLUGIN_STORE, entry.name, 'manifest.json')
    if (!fs.existsSync(mf)) continue
    let id = entry.name
    try {
      const m = JSON.parse(fs.readFileSync(mf, 'utf8')) as { id?: string }
      if (m?.id && /^[a-z0-9][a-z0-9-]*$/.test(m.id)) id = m.id
    } catch {
      /* manifest 坏了也按目录名算，让它能被拦住 */
    }
    out.set(id, entry.name)
  }
  return out
}

export function isInStore(id: string): boolean {
  return storePluginIds().has(id)
}
