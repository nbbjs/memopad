/**
 * 缩略图（v2.0）
 * ------------------------------------------------------------------
 * 为什么放服务端：
 *   1) 存量图片也能补——v2.0 之前上传的图，客户端方案永远没有缩略图；
 *   2) 多端一致（PWA、分享页、插件页拿到的都是同一张）；
 *   3) 参数只在一处，改尺寸不用动客户端。
 * 为什么用 webp：
 *   同样观感下比 jpeg 小 25~35%，卡片墙最贵的就是流量和解码。
 *
 * 命名：原图 `abc.jpg` → 缩略图 `abc.thumb.webp`（同目录，靠后缀区分）。
 * 后缀而不是子目录：附件目录的孤儿扫描是按"文件名集合"做的，
 * 同目录同命名规则，扫一遍就能一起对上，不用再维护第二个目录的生命周期。
 *
 * 失败一律返回 null、不抛：缩略图是"锦上添花"，它挂了不能让上传失败。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { ATTACH_DIR, getDb } from '../db.js'

/**
 * sharp 懒加载 + 降级（v2.0.1）
 * ------------------------------------------------------------------
 * 为什么不在文件顶部 `import sharp from 'sharp'`：
 *   2.0.0 正是栽在这上面——镜像里少了 sharp 的依赖包 `@img/colour`，
 *   顶层 import 让**整个进程**在启动约 0.7 秒时 MODULE_NOT_FOUND 退出，
 *   restart: unless-stopped 于是无限重启。用户看到"应用一直重启"，
 *   连便签读写、备份、插件一起没了。
 *   缩略图只是增强功能，坏了不该拖垮主体，所以改成用到时再加载：
 *     - 加载失败 → 记一条警告，之后缩略图请求直接返回 null（卡片回落原图）；
 *     - 加载成功 → 正常走。
 *   这样以后 sharp 再拆包或二进制不匹配，最坏也只是"卡片显示原图，慢一点"。
 */
/**
 * 取 require 的两条路径（v2.0.1 第二次踩同一个坑）
 *   镜像里是 esbuild 打的 cjs，`import.meta.url` 在那里恒为空，
 *   createRequire(空) 会算错解析起点（/data 而不是 /app/server）。
 *   cjs 场景直接用模块自带的 require：解析起点就是 index.cjs 所在目录，
 *   正好是镜像里 node_modules 的位置。只有开发时用 tsx 跑 ESM 才走 createRequire。
 */
function nodeRequire(id: string): any {
  // 注意：cjs 里的 require 是**模块作用域变量**，不在 globalThis 上（printf 过，是 undefined），
  // 唯一拿到它的方式是 eval —— eval 在当前作用域解析，能看到模块的 require。
  // esbuild 不静态分析 eval 里的字符串，所以打包不会把它改成别的东西。
  let r: any = null
  try {
    r = eval('require')
  } catch {
    /* ESM 环境没有 require，走下面 */
  }
  if (typeof r === 'function') {
    // 故意把 r(id) 放在 try 外面：加载失败要抛原始错误（Cannot find module '@img/colour'），
    // 别被 fallback 的 "filename must be ..." 盖掉——那个报错会把人带偏。
    return r(id)
  }
  return createRequire(import.meta.url)(id)
}

type SharpFactory = (input?: unknown) => any
let sharpFactory: SharpFactory | null | undefined
let sharpWarned = false

function getSharp(): SharpFactory | null {
  if (sharpFactory !== undefined) return sharpFactory
  try {
    const mod = nodeRequire('sharp')
    sharpFactory = (mod?.default ?? mod) as SharpFactory
  } catch (e) {
    sharpFactory = null
    if (!sharpWarned) {
      sharpWarned = true
      console.warn('[thumbs] sharp 加载失败，缩略图功能降级为不生成：', (e as Error)?.message)
    }
  }
  return sharpFactory
}

/** 缩略图能力当前是否可用（给 /api/health 用） */
export function thumbReady(): boolean {
  return getSharp() !== null
}

/** 长边 640：手机卡片宽约 360pt，2x 屏 720，640 是"够清楚且够小"的平衡点 */
export const THUMB_MAX = 640
export const THUMB_QUALITY = 72

/** 不做缩略图的类型：GIF 一动就丢帧，SVG 本来就是矢量（前端直接当图用） */
const SKIP_MIME = new Set(['image/gif', 'image/svg+xml'])

export function thumbNameOf(filename: string): string {
  const base = path.basename(filename)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? `${base.slice(0, dot)}.thumb.webp` : `${base}.thumb.webp`
}

/** 判断一个盘上文件是不是缩略图（孤儿扫描 / 统计要用） */
export function isThumbName(name: string): boolean {
  return /\.thumb\.webp$/i.test(name)
}

export function canThumb(mime: string): boolean {
  return mime.startsWith('image/') && !SKIP_MIME.has(mime)
}

/**
 * 生成一张缩略图。srcName 是附件目录里的文件名（`<uuid>.jpg`）。
 * 返回缩略图文件名；失败或不需要时返回 null。
 */
export async function makeThumb(srcName: string, mime: string): Promise<string | null> {
  if (!canThumb(mime)) return null
  const src = path.join(ATTACH_DIR, path.basename(srcName))
  const out = thumbNameOf(srcName)
  const dst = path.join(ATTACH_DIR, out)
  try {
    if (!fs.existsSync(src)) return null
    const sharp = getSharp()
    if (!sharp) return null // 能力不可用：静默跳过，卡片回落原图
    await sharp(src)
      .rotate() // 按 EXIF 摆正：手机竖拍的图不转会躺着
      .resize({ width: THUMB_MAX, height: THUMB_MAX, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: THUMB_QUALITY, effort: 4 })
      .toFile(dst)
    // 缩略图不该比原图大（极小图 + webp 头开销时偶发），那就别留
    const a = fs.statSync(src).size
    const b = fs.statSync(dst).size
    if (b >= a) {
      fs.unlinkSync(dst)
      return null
    }
    return out
  } catch (err) {
    console.warn('[thumb] 生成失败', srcName, (err as Error).message)
    try { fs.existsSync(dst) && fs.unlinkSync(dst) } catch {}
    return null
  }
}

/**
 * 回填：给历史上传、还没有缩略图的图片补一张。
 * limit 控制一次跑多少（启动时跑 20 张，几百毫秒，不拖慢启动）。
 */
export async function backfillThumbs(limit = 20): Promise<{ done: number; failed: number; remaining: number }> {
  const db = getDb()
  const rows = db
    .prepare(`SELECT id, filename, mime FROM attachments
              WHERE thumb IS NULL AND mime LIKE 'image/%'
              ORDER BY created_at DESC LIMIT ?`)
    .all(limit) as Array<{ id: string; filename: string; mime: string }>

  let done = 0
  let failed = 0
  for (const r of rows) {
    const thumb = await makeThumb(r.filename, r.mime)
    if (thumb) {
      db.prepare('UPDATE attachments SET thumb = ? WHERE id = ?').run(thumb, r.id)
      done++
    } else {
      // 生成不了（GIF/SVG/文件丢了）也要记一笔，否则每次启动都重试同一批
      db.prepare('UPDATE attachments SET thumb = ? WHERE id = ?').run('', r.id)
      failed++
    }
  }
  const remaining = (db
    .prepare(`SELECT COUNT(*) AS c FROM attachments WHERE thumb IS NULL AND mime LIKE 'image/%'`)
    .get() as { c: number }).c
  return { done, failed, remaining }
}
