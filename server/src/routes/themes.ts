/**
 * 主题包接口（v1.1.0）
 *
 * 设计取舍：
 *   主题是**文件**，不是数据库记录。理由：
 *     1) 你要加一套主题，丢个 JSON 进去就行，不用做增删改查的后台界面；
 *     2) 主题出错最多是"看着不对"，不会污染数据，所以不需要权限体系兜着；
 *     3) 备份/迁移时主题跟着目录一起走，跟插件一个心智。
 *
 *   来源两个目录，后者覆盖前者：
 *     <内置>/themes/*.json      —— 随镜像发布，三套内置
 *     <DATA_DIR>/themes/*.json   —— 用户自己丢的
 *
 *   校验只做"结构是否说得过去"，不做全量 token 校验：
 *   前端拿不到某个 token 时会回落到 CSS 里的默认值，不会白屏。
 */
import { Hono } from 'hono'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DATA_DIR } from '../db.js'

const router = new Hono()

/**
 * 内置主题目录。
 *
 * 注意：镜像里服务端被 esbuild 打成了 **cjs 单文件**，`import.meta.url` 在那里是空的，
 * 靠它定位目录会静默变成 "."，导致三套内置主题在生产环境全部读不到 —— 而本地 tsx
 * 直跑时又是好的，这种"只在打包后坏"的问题最容易漏。
 * 所以这里不依赖 import.meta：按优先级试几个已知位置，哪个存在用哪个。
 */
function findBuiltinDirs(): string[] {
  const list: string[] = []
  // 1) 显式配置优先（部署时可以指到只读的镜像目录）
  if (process.env.MEMOPAD_THEMES) list.push(path.resolve(process.env.MEMOPAD_THEMES))
  // 2) 镜像里的固定位置（make-image-slim.sh 会把 server/themes 铺到 /app/themes）
  list.push('/app/themes')
  // 3) 开发时从仓库根跑：server/themes 就在 cwd 下面
  list.push(path.resolve(process.cwd(), 'server/themes'))
  list.push(path.resolve(process.cwd(), 'dist/themes'))
  // 4) 相对本文件（tsx 直跑源码时有效；cjs 打包后这是空串，会被下面的过滤掉）
  try {
    const here = path.dirname(fileURLToPath(import.meta.url))
    if (here && here !== '.') {
      list.push(path.resolve(here, '../../themes'))
      list.push(path.resolve(here, '../themes'))
    }
  } catch { /* cjs 下没有 import.meta，忽略 */ }
  return list
}
const BUILTIN_DIRS = findBuiltinDirs()
const USER_DIR = path.join(DATA_DIR, 'themes')

export type ThemePack = {
  id: string
  name: string
  builtin?: boolean
  tokens: { light: Record<string, string>; dark: Record<string, string> }
}

/** 结构校验：id/name 必须有，tokens.light 与 tokens.dark 都要是对象且非空 */
function normalize(raw: unknown, fallbackId: string): ThemePack | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, any>
  const id = typeof o.id === 'string' && o.id.trim() ? o.id.trim() : fallbackId
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) return null
  const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim() : id
  const t = o.tokens
  if (!t || typeof t !== 'object') return null
  const clean = (m: any): Record<string, string> => {
    if (!m || typeof m !== 'object') return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(m)) {
      // 只接受"看起来像 CSS 值"的字符串，挡住对象/数组混进来
      if (typeof v === 'string' && v.trim() && v.length <= 120) out[k] = v.trim()
    }
    return out
  }
  const light = clean(t.light)
  const dark = clean(t.dark)
  // 原始门槛是"各 8 个"，理由是"少于这个数基本是文件写坏了"。
  // 2.1.1 起前端会从 accent 推导 accent-fg / accent-soft / focus-ring / hover，
  // 所以"只声明主色"成了合法用法，门槛降到 2（挡住空对象和只写一组的半成品，
  // 又不至于把精简主题判死）。缺的 token 由推导 + app.css:root 的默认值兜住，不会花屏。
  if (Object.keys(light).length < 2 || Object.keys(dark).length < 2) return null
  return { id, name, tokens: { light, dark } }
}

function readDir(dir: string, builtin: boolean): ThemePack[] {
  if (!fs.existsSync(dir)) return []
  const out: ThemePack[] = []
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue
    const full = path.join(dir, f)
    try {
      const raw = JSON.parse(fs.readFileSync(full, 'utf8'))
      const t = normalize(raw, f.replace(/\.json$/, ''))
      if (t) out.push({ ...t, builtin })
      else console.warn('[theme] 跳过结构不完整的主题文件:', full)
    } catch (err) {
      console.warn('[theme] 解析失败:', full, String(err).slice(0, 120))
    }
  }
  return out
}

/** 汇总：内置在前，用户同 id 覆盖内置 */
export function listThemes(): ThemePack[] {
  const map = new Map<string, ThemePack>()
  for (const d of BUILTIN_DIRS) {
    for (const t of readDir(d, true)) if (!map.has(t.id)) map.set(t.id, t)
  }
  for (const t of readDir(USER_DIR, false)) map.set(t.id, t)
  // default 永远排第一，避免"用户加了个 a-xxx 主题"把它挤下去
  return [...map.values()].sort((a, b) => (a.id === 'default' ? -1 : b.id === 'default' ? 1 : a.name.localeCompare(b.name, 'zh')))
}

/**
 * 一次给全部（含 token），前端缓存进 localStorage。
 * 为什么要连 token 一起给：首屏要在网络请求之前把颜色画出来，
 * 只能靠上次缓存的那份 token；缓存过期就发一次请求更新。
 */
router.get('/', (c) => {
  const themes = listThemes()
  return c.json({
    themes: themes.map((t) => ({ id: t.id, name: t.name, builtin: !!t.builtin, tokens: t.tokens })),
    dirs: { user: USER_DIR },
  })
})

router.get('/:id', (c) => {
  const t = listThemes().find((x) => x.id === c.req.param('id'))
  if (!t) return c.json({ error: '没有这套主题' }, 404)
  return c.json(t)
})

export default router
