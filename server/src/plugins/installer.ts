/**
 * 插件安装器（v1.6.0）
 * ==================================================================
 * 之前装插件只能 SSH 进容器往 plugins/ 目录丢文件夹。这一版把"装、卸、更新"
 * 变成接口，前端点一下就行。
 *
 * 为什么自己解析 zip 而不是引一个库
 * ------------------------------------------------------------------
 * 镜像里只有 alpine + node，没有 unzip 命令；server 的依赖表里也没有 zip 库
 * （全量导出其实是 tar.gz，只是路由名沿用 all.zip）。为一个安装功能拉进
 * 一个几十 KB 的依赖、还得保证它是纯 JS 不编译，成本比写 120 行解析高。
 * 而且自己写能**在解压之前**就把每个条目的大小、类型、路径都检查一遍，
 * 这比"先解压再检查"安全得多。
 *
 * 安全模型（每一条都对应一种真实攻击）
 * ------------------------------------------------------------------
 * 1. zip slip：条目名 `../../etc/passwd`。对策：路径规范化 + 拒绝 `..` / 绝对路径。
 * 2. 符号链接逃逸：zip 里放一个指向 / 的软链，后续写入就跑到外面。对策：拒绝类型为链接的条目。
 * 3. 压缩炸弹：一个 1MB 的 zip 解出 10GB。对策：条目数上限、单文件上限、总解压上限。
 * 4. 任意文件类型：塞 .sh / .html 到插件目录被静态服务出去。对策：扩展名白名单。
 * 5. 伪装的 manifest：id 指向已有插件从而覆盖别人的代码。对策：安装前明确比对版本并要求确认。
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { PLUGINS_DIRS, invalidatePluginScan, reloadPlugin, stopRuntimeFor } from './host.js'
import { isInStore, markStoreRemoved } from './store-list.js'
import { getDb } from '../db.js'

/* ---------------- 限额 ---------------- */

const MAX_ZIP_BYTES = 20 * 1024 * 1024        // 上传包本身
const MAX_ENTRIES = 800                        // 一个插件最多 800 个文件
const MAX_ENTRY_BYTES = 5 * 1024 * 1024        // 单文件解压后
const MAX_TOTAL_BYTES = 60 * 1024 * 1024       // 解压总量

/**
 * 允许的文件类型。
 * 注意没有 .html —— 插件界面走 ui.js 的 DOM 构建，不需要独立页面；
 * 允许 html 意味着插件目录里能躺一份"独立网页"，被 /assets 原样吐出去，
 * 这是我们不想要的第二套入口。
 */
const ALLOWED_EXT = new Set([
  '.js', '.mjs', '.cjs', '.json', '.css', '.md', '.txt',
  '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif',
  '.woff', '.woff2', '.map',
])

/**
 * 已知权限集合。
 *
 * 来源两处，必须取并集：
 *   - 服务端真的会拦的（host.ts 的 need()）：files / http / notes / routes / search / storage / users
 *   - 前端能力与未加校验的声明：editor（编辑器读写）/ time（时间）/ types（注册自定义便签类型）
 *
 * 教训：第一版只写了服务端那 7 个，结果装内置插件 timestamp 时被自己的白名单拦下
 * （它声明了 editor）。白名单宁可从实际插件里统计，也别凭印象写。
 */
const KNOWN_PERMISSIONS = new Set([
  'notes', 'search', 'files', 'http', 'storage', 'users', 'routes',
  'editor', 'time', 'types',
])

export type InstallResult = {
  id: string
  name: string
  version: string
  action: 'installed' | 'updated'
  prevVersion?: string
  dir: string
  fileCount: number
  bytes: number
}

export class InstallError extends Error {
  /** 给前端区分的机器码：conflict 表示"同 id 已存在"，前端可以提示要不要覆盖 */
  code: 'bad-zip' | 'bad-manifest' | 'unsafe' | 'conflict' | 'io' | 'builtin'
  /** conflict 时带上现状，前端据此显示"已装 1.2.0 → 要装 1.0.0" */
  detail?: any
  constructor(code: InstallError['code'], msg: string, detail?: any) {
    super(msg)
    this.code = code
    this.detail = detail
  }
}

/* ---------------- zip 解析 ---------------- */

type ZipEntry = {
  /** 规范化后的相对路径（已保证不含 .. 与绝对前缀） */
  name: string
  /** 0 = 存储，8 = deflate */
  method: number
  compSize: number
  size: number
  /** 数据区在 buffer 里的起始偏移 */
  dataOffset: number
  /** unix 权限位，用来识别符号链接 */
  unixMode: number
}

const EOCD_SIG = 0x06054b50
const CD_SIG = 0x02014b50
const LOCAL_SIG = 0x04034b50

/** 把 zip 里的条目名变成安全的相对路径；不安全直接抛 */
function safeEntryName(raw: string): string {
  // Windows 上打的包可能用反斜杠
  const unified = raw.replace(/\\/g, '/')
  if (unified.startsWith('/') || /^[a-zA-Z]:/.test(unified)) {
    throw new InstallError('unsafe', `压缩包里有绝对路径条目：${raw}`)
  }
  const parts = unified.split('/').filter((s) => s !== '' && s !== '.')
  if (parts.some((s) => s === '..')) {
    throw new InstallError('unsafe', `压缩包里有向上穿越的条目：${raw}`)
  }
  // 隐藏目录不参与安装（.DS_Store、__MACOSX 之类，解出来只会污染插件目录）
  if (parts[0] === '__MACOSX' || parts.some((s) => s === '.git')) return ''
  return parts.join('/')
}

function readZipEntries(buf: Buffer): ZipEntry[] {
  if (buf.length < 22) throw new InstallError('bad-zip', '文件太小，不是 zip')
  if (buf.readUInt32LE(0) !== LOCAL_SIG && buf.readUInt32LE(0) !== 0x08074b50) {
    // 允许自解压头，所以不能只看开头；真正的判断在 EOCD
  }

  // 从尾部往回找 EOCD（最多回退 64KB 的注释区）
  let eocd = -1
  const stop = Math.max(0, buf.length - 66000)
  for (let i = buf.length - 22; i >= stop; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break }
  }
  if (eocd < 0) throw new InstallError('bad-zip', '找不到 zip 目录结构（文件可能损坏或不是 zip）')

  const count = buf.readUInt16LE(eocd + 10)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (count === 0) throw new InstallError('bad-zip', '压缩包是空的')
  if (count > MAX_ENTRIES) {
    throw new InstallError('unsafe', `文件数 ${count} 超过上限 ${MAX_ENTRIES}`)
  }
  if (cdOffset >= buf.length) throw new InstallError('bad-zip', 'zip 目录偏移越界')

  const out: ZipEntry[] = []
  let p = cdOffset
  let total = 0

  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length) throw new InstallError('bad-zip', 'zip 中央目录被截断')
    if (buf.readUInt32LE(p) !== CD_SIG) throw new InstallError('bad-zip', 'zip 中央目录签名不对')

    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const compSize = buf.readUInt32LE(p + 20)
    const size = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const extAttr = buf.readUInt32LE(p + 38)
    const localOffset = buf.readUInt32LE(p + 42)
    const rawName = buf.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nameLen)

    const unixMode = (extAttr >>> 16) & 0xffff
    // 符号链接：解出来会指到插件目录之外
    if ((unixMode & 0xf000) === 0xa000) {
      throw new InstallError('unsafe', `压缩包里不允许符号链接：${rawName}`)
    }

    if (method !== 0 && method !== 8) {
      throw new InstallError('bad-zip', `不支持的压缩方式 ${method}（只支持存储和 deflate）`)
    }
    if (compSize === 0xffffffff || size === 0xffffffff) {
      throw new InstallError('unsafe', '不支持 zip64（包太大），请拆小一点')
    }
    if (size > MAX_ENTRY_BYTES) {
      throw new InstallError('unsafe', `单个文件 ${rawName} 解压后 ${(size / 1e6).toFixed(1)}MB，超过 5MB 上限`)
    }
    total += size
    if (total > MAX_TOTAL_BYTES) {
      throw new InstallError('unsafe', `解压总量超过 ${MAX_TOTAL_BYTES / 1e6}MB`)
    }

    // 目录条目以 / 结尾，跳过
    const isDir = rawName.endsWith('/') || rawName.endsWith('\\')
    const name = isDir ? '' : safeEntryName(rawName)

    if (name && localOffset + 30 <= buf.length) {
      if (buf.readUInt32LE(localOffset) !== LOCAL_SIG) {
        throw new InstallError('bad-zip', `条目 ${rawName} 的本地头损坏`)
      }
      const lNameLen = buf.readUInt16LE(localOffset + 26)
      const lExtraLen = buf.readUInt16LE(localOffset + 28)
      const dataOffset = localOffset + 30 + lNameLen + lExtraLen
      if (dataOffset + compSize > buf.length) {
        throw new InstallError('bad-zip', `条目 ${rawName} 的数据区越界`)
      }
      out.push({ name, method, compSize, size, dataOffset, unixMode })
    }

    p += 46 + nameLen + extraLen + commentLen
  }

  if (out.length === 0) throw new InstallError('bad-zip', '压缩包里没有可用文件')
  return out
}

function extractEntry(buf: Buffer, e: ZipEntry): Buffer {
  const raw = buf.subarray(e.dataOffset, e.dataOffset + e.compSize)
  if (e.method === 0) return Buffer.from(raw)
  const out = zlib.inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES })
  // 声明大小和实际不符，说明 central directory 在骗人
  if (out.length !== e.size && e.size !== 0) {
    throw new InstallError('bad-zip', `条目 ${e.name} 解压后大小与声明不一致`)
  }
  return out
}

/* ---------------- manifest ---------------- */

type ParsedManifest = {
  id: string
  name: string
  version: string
  raw: any
}

function parseManifest(text: string): ParsedManifest {
  let m: any
  try {
    m = JSON.parse(text)
  } catch {
    throw new InstallError('bad-manifest', 'manifest.json 不是合法 JSON')
  }
  if (!m || typeof m !== 'object') throw new InstallError('bad-manifest', 'manifest.json 内容不是对象')

  const id = String(m.id || '').trim()
  const name = String(m.name || '').trim()
  const version = String(m.version || '').trim()

  if (!id) throw new InstallError('bad-manifest', 'manifest 缺少 id')
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
    throw new InstallError('bad-manifest', `id "${id}" 不合法：只能小写字母、数字、连字符`)
  }
  if (!name) throw new InstallError('bad-manifest', 'manifest 缺少 name')
  if (!version) throw new InstallError('bad-manifest', 'manifest 缺少 version')

  // 权限必须是我们认识的，防止插件声明一个不存在的能力然后指望被默认允许
  if (m.permissions !== undefined) {
    if (!Array.isArray(m.permissions)) throw new InstallError('bad-manifest', 'permissions 必须是数组')
    for (const p of m.permissions) {
      if (!KNOWN_PERMISSIONS.has(String(p))) {
        throw new InstallError('bad-manifest', `未知权限 "${p}"，可用：${[...KNOWN_PERMISSIONS].join(' / ')}`)
      }
    }
  }
  if (m.httpAllowlist !== undefined && !Array.isArray(m.httpAllowlist)) {
    throw new InstallError('bad-manifest', 'httpAllowlist 必须是数组')
  }

  // main / server 只能是文件名，不能带路径（防止指到插件的 assets 之外）
  for (const key of ['main', 'server'] as const) {
    const v = m[key]
    if (v !== undefined && (typeof v !== 'string' || v.includes('/') || v.includes('\\') || v.includes('..'))) {
      throw new InstallError('bad-manifest', `${key} 只能是插件目录内的文件名`)
    }
  }

  return { id, name, version, raw: m }
}

/* ---------------- 版本比较 ---------------- */

/** 只认 数字.数字.数字 的段，其它后缀（-beta）忽略。够用，不引 semver */
function verParts(v: string): number[] {
  const core = String(v).split(/[-+]/)[0]
  return core.split('.').slice(0, 3).map((x) => {
    const n = parseInt(x.replace(/[^0-9]/g, ''), 10)
    return Number.isFinite(n) ? n : 0
  })
}
export function compareVersion(a: string, b: string): number {
  const pa = verParts(a), pb = verParts(b)
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d !== 0) return d > 0 ? 1 : -1
  }
  return 0
}

/* ---------------- 安装目标目录 ---------------- */

/**
 * 装到哪：PLUGINS_DIRS 里第一个"存在且可写"的目录。
 *
 * 顺序是 /app/plugins:/data/plugins。飞牛上 /app/plugins 是宿主挂进来的卷
 * （见 compose），所以它既持久又可写；通用 Docker 部署同理。
 * 只有在 /app/plugins 被以只读方式挂载时才会退到 /data/plugins。
 */
const BUILTIN_DIR_NAME = 'builtin-plugins'

export function resolveInstallRoot(): string {
  for (const dir of PLUGINS_DIRS) {
    // 绝不往镜像内置目录里装：容器重建 / 换版本时那一层就没了，插件会凭空消失。
    // （v1.6 起内置插件在 /app/builtin-plugins，用户插件在挂进卷的 /app/plugins）
    if (path.basename(dir) === BUILTIN_DIR_NAME) continue
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      fs.accessSync(dir, fs.constants.W_OK)
      return dir
    } catch {
      continue
    }
  }
  throw new InstallError('io', `没有可写的插件目录（候选：${PLUGINS_DIRS.join(' / ')}）`)
}

/* ---------------- 安装 ---------------- */

export type InstallOptions = {
  /** 允许覆盖同版本或降级（前端在冲突提示里二次确认后传 1） */
  force?: boolean
}

export function installFromZip(buf: Buffer, opts: InstallOptions = {}): InstallResult {
  if (buf.length > MAX_ZIP_BYTES) {
    throw new InstallError('unsafe', `安装包 ${(buf.length / 1e6).toFixed(1)}MB，超过 20MB 上限`)
  }

  const entries = readZipEntries(buf)

  // 找 manifest：根目录，或"只有一层子目录"的包（大部分人压缩文件夹会多一层）
  let manifestEntry = entries.find((e) => e.name === 'manifest.json')
  let stripPrefix = ''
  if (!manifestEntry) {
    const tops = new Set(entries.map((e) => e.name.split('/')[0]))
    if (tops.size === 1) {
      const top = [...tops][0]
      manifestEntry = entries.find((e) => e.name === `${top}/manifest.json`)
      if (manifestEntry) stripPrefix = `${top}/`
    }
  }
  if (!manifestEntry) {
    throw new InstallError('bad-manifest', '压缩包里找不到 manifest.json（应在根目录，或唯一的一层子目录下）')
  }

  const manifest = parseManifest(extractEntry(buf, manifestEntry).toString('utf8'))

  // 服务端脚本必须是 CommonJS
  // ------------------------------------------------------------------
  // host.ts 的 compileModule 是 `(function(module, exports){ ... })` 这样的极简 CJS 外壳，
  // 用 vm.runInNewContext 执行。插件作者如果按浏览器习惯写 `export function onCall(){}`，
  // 装的时候一切正常，启用后只在**日志里**留下一句 "Unexpected token 'export'"，
  // 界面上完全看不出为什么这个插件不工作。
  // 所以在装的那一刻就拦住，并把正确写法直接写进错误信息。
  const serverName = String(manifest.raw.server || 'server.js')
  const serverEntry = entries.find((e) => {
    const rel = stripPrefix ? e.name.slice(stripPrefix.length) : e.name
    return rel === serverName
  })
  if (serverEntry) {
    const src = extractEntry(buf, serverEntry).toString('utf8')
    // 只看行首的顶层 export / import（缩进的可能是字符串模板里的内容，误报率高）
    const esm = /^\s*(export\s+(default|const|let|var|function|class|async|\{)|import\s+[\w*{"'])/m.test(src)
    if (esm) {
      throw new InstallError(
        'bad-manifest',
        `${serverName} 用了 ES Module 语法（export / import）。` +
          `插件的服务端脚本必须是 CommonJS：用 module.exports = { onCall(){} }，` +
          `不要写 export function onCall(){}。`,
      )
    }
  }

  // 扩展名白名单
  for (const e of entries) {
    const rel = stripPrefix ? e.name.slice(stripPrefix.length) : e.name
    if (!rel) continue
    const ext = path.extname(rel).toLowerCase()
    if (!ALLOWED_EXT.has(ext)) {
      throw new InstallError('unsafe', `不允许的文件类型：${rel}`)
    }
  }

  const root = resolveInstallRoot()
  const target = path.join(root, manifest.id)

  // 冲突判断：同 id 已存在时，只有版本更高或带了 force 才允许继续
  let prevVersion: string | undefined
  if (fs.existsSync(target)) {
    try {
      const old = JSON.parse(fs.readFileSync(path.join(target, 'manifest.json'), 'utf8'))
      prevVersion = String(old.version || '')
    } catch {
      prevVersion = ''
    }
    const newer = prevVersion && compareVersion(manifest.version, prevVersion) > 0
    if (!newer && !opts.force) {
      throw new InstallError(
        'conflict',
        `插件 ${manifest.id} 已安装（${prevVersion || '未知版本'}），新包是 ${manifest.version}。` +
          `版本没有更高，不能直接覆盖。`,
        { id: manifest.id, installed: prevVersion, incoming: manifest.version },
      )
    }
  }

  // 解压到同目录下的暂存区：同一个文件系统内 rename 是原子的，
  // 半途失败不会留下一个"半个插件"被扫描到。
  // 暂存区名以 . 开头，scanPlugins 会跳过它（见 host.ts）。
  const staging = path.join(root, `.staging-${manifest.id}-${Date.now()}`)
  const backup = path.join(root, `.old-${manifest.id}-${Date.now()}`)
  let fileCount = 0
  let bytes = 0

  try {
    fs.mkdirSync(staging, { recursive: true })

    for (const e of entries) {
      const rel = stripPrefix ? e.name.slice(stripPrefix.length) : e.name
      if (!rel) continue
      const out = path.join(staging, rel)
      // 二次防线：即便前面的名字校验漏了，这里也拦住写到暂存区外的路径
      if (!out.startsWith(staging + path.sep)) {
        throw new InstallError('unsafe', `条目路径越界：${e.name}`)
      }
      fs.mkdirSync(path.dirname(out), { recursive: true })
      const data = extractEntry(buf, e)
      fs.writeFileSync(out, data)
      fileCount++
      bytes += data.length
    }

    // 换上去：旧目录先挪开，新目录挪进来，成功了再删旧的
    const existedBefore = fs.existsSync(target)
    if (existedBefore) fs.renameSync(target, backup)
    try {
      fs.renameSync(staging, target)
    } catch (err) {
      // 新目录挪不进去，把旧的挪回来，别让用户手里什么都没有
      if (existedBefore) fs.renameSync(backup, target)
      throw err
    }

    // 旧运行时必须先停掉：它 handle 里还指着旧目录的模块，文件已经换了
    stopRuntimeFor(manifest.id)

    // 新装默认启用（装完就能在界面上看到）；更新则保持原有开关状态
    if (!existedBefore) {
      getDb()
        .prepare('INSERT INTO plugin_state (id, enabled) VALUES (?, 1) ON CONFLICT(id) DO NOTHING')
        .run(manifest.id)
    }
    const enabled = (getDb()
      .prepare('SELECT enabled FROM plugin_state WHERE id = ?')
      .get(manifest.id) as { enabled: number } | undefined)?.enabled
    invalidatePluginScan()
    reloadPlugin(manifest.id, !!enabled)

    if (existedBefore) fs.rmSync(backup, { recursive: true, force: true })

    return {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      action: existedBefore ? 'updated' : 'installed',
      prevVersion,
      dir: target,
      fileCount,
      bytes,
    }
  } catch (err) {
    fs.rmSync(staging, { recursive: true, force: true })
    if (err instanceof InstallError) throw err
    throw new InstallError('io', `写入插件目录失败：${(err as Error).message}`)
  }
}

/* ---------------- 卸载 ---------------- */

export type UninstallResult = { id: string; purged: boolean; removedFiles: number }

/**
 * 卸载插件。
 *
 * purgeData 默认 false —— 卸载代码不等于要删数据。用户可能只是想换个版本、
 * 或者临时停用后重装，插件攒的 kv / 上传的文件应该留着。要清得显式要。
 */
export function uninstallPlugin(id: string, purgeData = false): UninstallResult {
  // 直接在候选目录里找这个 id 的文件夹，不依赖 scanPlugins 的解析结果
  // （扫描会因为 manifest 写坏而跳过，但卸载恰恰需要能处理写坏的插件）
  const plugin = PLUGINS_DIRS
    .map((root) => path.join(root, id))
    .find((p) => fs.existsSync(path.join(p, 'manifest.json')))

  if (!plugin) throw new InstallError('io', `找不到插件 ${id} 的目录（可能已经卸载）`)

  // v2.1.3：内置插件在镜像层里，rename 会撞 overlay 的 EXDEV（或者被只读层挡住），
  // 就算删成功，容器一重启也会从镜像里长回来。与其让人点了没反应，不如直接讲清楚。
  if (path.basename(path.dirname(plugin)) === BUILTIN_DIR_NAME) {
    throw new InstallError(
      'builtin',
      `「${id}」是随程序内置的插件，不能卸载（它在镜像里，删了重启也会回来）。要停掉它，把开关关掉即可。`,
    )
  }

  stopRuntimeFor(id)

  // 先改名再删：删目录中途失败时，至少不会留下"一半文件 + 还能被扫到"的状态
  const trash = `${plugin}.uninstall-${Date.now()}`
  fs.renameSync(plugin, trash)
  let removedFiles = 0
  try {
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p)
        else removedFiles++
      }
    }
    walk(trash)
    fs.rmSync(trash, { recursive: true, force: true })
  } catch (err) {
    // 文件删不干净不影响"已经下线"这个事实，但要如实告诉调用方
    console.warn(`[plugin:${id}] 清理目录失败：`, (err as Error).message)
  }

  const db = getDb()
  invalidatePluginScan()
  db.prepare('DELETE FROM plugin_state WHERE id = ?').run(id)

  // v2.2.3：seed 变成"每次启动补齐缺的"，那就必须记住"这个是我自己删的"。
  // 只有随包附带的（store 里有同名）才需要记，用户上传的插件删了本来也不会回来。
  if (isInStore(id)) markStoreRemoved(id)

  if (purgeData) {
    db.prepare('DELETE FROM plugin_kv WHERE plugin_id = ?').run(id)
    db.prepare('DELETE FROM plugin_event_log WHERE plugin_id = ?').run(id)
    try {
      db.prepare('DELETE FROM plugin_files WHERE plugin_id = ?').run(id)
    } catch {
      /* 老库可能没这张表 */
    }
  }

  return { id, purged: purgeData, removedFiles }
}
