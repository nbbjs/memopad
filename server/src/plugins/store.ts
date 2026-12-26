/**
 * 安装包附带的插件（plugin-store，v2.1.4 起）
 * ------------------------------------------------------------------
 * 镜像里没有"已安装的插件"。`/app/plugin-store` 只是一堆插件目录，
 * **不参与 scanPlugins 扫描** —— 它既不算已安装，也不会出现在插件列表里。
 *
 * 启动时把 store 里的插件复制到可写的用户插件目录，装完就是**普通插件**：
 * 能关、能卸、能被你自己上传的新版覆盖，内核里没有任何一行代码知道它们的名字。
 *
 * 2.2.3 修的一条：这里原来是"写个标记，一辈子只跑一次"。
 * 只要插件目录后来空了（清数据重装、换挂载目录、自己删了目录），
 * 标记还在，就再也不会补 —— 现象就是"装完了插件列表是空的、顶栏连入口都没有"。
 * 改成**每次启动做增量补齐**：缺哪个补哪个，已经有的跳过。
 * 用户主动卸载过的记进 `plugin_store_removed`（store-list.ts），不再装回来。
 *
 * 老库升级（2.1.3 及以前内置在 /app/builtin-plugins）：
 * 那个目录没了，但 plugin_state 里的 enabled / settings 还在（按 id 存），
 * 补装完目录，开关和设置自动接上，用户无感。
 */
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { getDb } from '../db.js'
import { getSetting, setSetting } from '../config/flags.js'
import { resolveInstallRoot } from './installer.js'
import { PLUGIN_STORE, getStoreRemoved, storePluginIds } from './store-list.js'

export { PLUGIN_STORE }

/** 老标记：2.2.3 起不再用于跳过，留着只会让人误以为"跑过就不用跑"，读到就清掉 */
const LEGACY_FLAG_KEY = 'plugin_store_seeded'

export type SeedResult = {
  installed: string[]
  skipped: string[]
  failed: string[]
  removed: string[]
  updated: string[]
  reason?: 'no-store' | 'no-writable-dir'
}

/**
 * 把 store 里缺的插件补成普通插件。**同步**，启动时调一次即可（十来个小目录，很快）。
 * 幂等：已有同 id 目录的一律跳过（可能是用户自己装的新版）；
 * 用户主动卸载过的不装；其余复制 + 补一条 `plugin_state(enabled=1)`。
 */

/** 读一个插件目录的 manifest 版本；读不出来当 0.0.0 */
function readVersion(dir: string): string {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { version?: string }
    return String(m?.version || '0.0.0')
  } catch {
    return '0.0.0'
  }
}

/** a/b 形如 1.2.3：逐段比数值，a > b 返回 true（1.10.0 > 1.9.0，不能按字符串比） */
function versionGreater(a: string, b: string): boolean {
  const pa = a.split(/[.+-]/).map((x) => parseInt(x, 10) || 0)
  const pb = b.split(/[.+-]/).map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0
    const y = pb[i] || 0
    if (x !== y) return x > y
  }
  return false
}

/** 包里的这份是不是比机器上已装的更新 */
function isStoreNewer(src: string, target: string): boolean {
  const a = readVersion(src)
  const b = readVersion(target)
  return versionGreater(a, b)
}

/**
 * 插件目录内容指纹（v2.3.3）
 * ------------------------------------------------------------------
 * 2.2.7 起用「manifest 版本更高才覆盖」来决定要不要更新已装的内置插件。
 * 这条规则踩了大坑：改 ui.js / server.js 却忘了升 manifest.version 是常态，
 * 结果打包发出去，用户机器上的插件一动不动 —— 页面还是老代码、老 bug，
 * 而本地开发是直接挂 `plugins/` 目录跑的（根本不经过 store），永远看不出问题。
 * 现在补一层：版本没涨但**代码内容变了**，同样覆盖内置插件。
 * 只比插件代码文件，不比 data/ 与 kv，用户数据不会被碰。
 */
function pluginDigest(dir: string): string {
  const files = ['manifest.json', 'ui.js', 'server.js', 'style.css', 'i18n.json', 'icon.svg']
  const h = createHash('sha1')
  for (const f of files) {
    const p = path.join(dir, f)
    if (!fs.existsSync(p)) continue
    h.update(f)
    try { h.update(fs.readFileSync(p)) } catch { /* 读不到就当没变 */ }
  }
  return h.digest('hex')
}

export function seedPluginsFromStore(): SeedResult {
  const out: SeedResult = { installed: [], skipped: [], failed: [], removed: [], updated: [] }

  if (!fs.existsSync(PLUGIN_STORE)) return { ...out, reason: 'no-store' }

  let dest: string
  try {
    dest = resolveInstallRoot()
  } catch {
    // 目录不可写（比如 /app/plugins 被只读挂载）：什么都不改，下次启动再试
    return { ...out, reason: 'no-writable-dir' }
  }

  const removed = getStoreRemoved()

  for (const entry of fs.readdirSync(PLUGIN_STORE, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const src = path.join(PLUGIN_STORE, entry.name)
    const mf = path.join(src, 'manifest.json')
    if (!fs.existsSync(mf)) continue

    let id = entry.name
    try {
      const m = JSON.parse(fs.readFileSync(mf, 'utf8')) as { id?: string; name?: string }
      if (!m?.id || !m?.name) throw new Error('manifest 缺少 id 或 name')
      if (!/^[a-z0-9][a-z0-9-]*$/.test(m.id)) throw new Error(`id "${m.id}" 不合法`)
      id = m.id
    } catch (err) {
      console.warn(`[store] 跳过 ${entry.name}：`, (err as Error).message)
      continue
    }

    // 用户自己删掉的，别给他长回来
    if (removed.has(id)) {
      out.removed.push(id)
      continue
    }

    const target = path.join(dest, id)
    const targetMf = path.join(target, 'manifest.json')
    if (fs.existsSync(targetMf)) {
      // v2.2.7：以前"目标存在就跳过"，导致镜像里把内置插件改了也永远到不了老用户
      // —— 包里的 note-vault 已经 0.1.2（上锁写 hidden），机器上还是 0.1.1，
      // 于是每锁一条便签就重新长出一张占位卡。这里改成按版本比对：
      //   包内版本 > 已装版本 → 覆盖代码（只覆盖代码，插件自己的 data/ 与 kv 不动）
      //   否则（相同/更低）→ 照旧跳过，绝不让老包把新版顶回去
      // 只管 store 里自带的内置插件；用户自己上传装的插件不在 store 里，永远碰不到。
      const newer = isStoreNewer(src, target)
      const changed = pluginDigest(src) !== pluginDigest(target)
      if (!newer && !changed) {
        out.skipped.push(id)
        continue
      }
      try {
        // 只覆盖同名文件，不删目录：万一有人往插件目录里放过东西，不替他清理
        fs.cpSync(src, target, { recursive: true, force: true })
        out.updated.push(id)
        console.log(`[store] 更新 ${id} → ${readVersion(src)}${newer ? '' : '（版本未变，按代码内容覆盖）'}`)
      } catch (err) {
        out.failed.push(id)
        console.warn(`[store] 更新 ${id} 失败：`, (err as Error).message)
      }
      continue
    }

    try {
      fs.cpSync(src, target, { recursive: true })
      // 和 installFromZip 保持一致：新装默认启用，已有记录（老库）则保留原开关
      getDb()
        .prepare('INSERT INTO plugin_state (id, enabled) VALUES (?, 1) ON CONFLICT(id) DO NOTHING')
        .run(id)
      out.installed.push(id)
    } catch (err) {
      out.failed.push(id)
      console.warn(`[store] 装 ${id} 失败：`, (err as Error).message)
    }
  }

  if (getSetting(LEGACY_FLAG_KEY)) setSetting(LEGACY_FLAG_KEY, '')

  return out
}

/**
 * 附带插件自检（v2.2.4）
 * ------------------------------------------------------------------
 * "装了套件却没有插件"光看日志不够：得知道 store 里有没有、目标目录能不能写、
 * 谁被记进了"用户删过"名单。挂到 /api/health 上，一条 curl 就能定位。
 * 只暴露数量与 id，不暴露绝对路径。
 */
export function storeStatus(): {
  storeCount: number
  installed: string[]
  missing: string[]
  removed: string[]
  writable: boolean
  note?: string
} {
  const ids = [...storePluginIds().keys()]
  const removed = [...getStoreRemoved()]
  let dest = ''
  let writable = false
  try {
    dest = resolveInstallRoot()
    writable = true
  } catch {
    writable = false
  }
  const installed = dest
    ? ids.filter((id) => fs.existsSync(path.join(dest, id, 'manifest.json')))
    : []
  const missing = ids.filter((id) => !installed.includes(id))
  let note: string | undefined
  if (!ids.length) note = 'store 里没找到插件源（镜像里 /app/plugin-store 缺失或不可读）'
  else if (!writable) note = '没有可写的插件目录（挂载目录权限问题）'
  else if (!installed.length) note = '插件源在，但一个都没装进用户目录（看启动日志 [store]）'
  return { storeCount: ids.length, installed, missing, removed, writable, note }
}
