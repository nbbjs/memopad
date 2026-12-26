/**
 * 远端备份（v0.15）
 * ------------------------------------------------------------------
 * 本地备份只能挡"改坏了/误删"，挡不住"硬盘挂了/NAS 被偷了"。
 * 真正的 3-2-1 备份必须有一份在**另一台机器**上。
 *
 * 这版就做一件事：把备份包 PUT 到 WebDAV 目录。
 * 选 WebDAV 不选 SMB/NFS 的原因：它是 HTTP，不用挂载、不用 root、不碰内核；
 * 群晖、威联通、坚果云、Nextcloud、Alist 全都支持，覆盖面比任何私有协议都广。
 *
 * 明文口令的风险要说清楚：dav_pass 存在主库 app_settings 里，**不加密**。
 * 能读这个库的人（root/宿主机）本来就能读所有便签，所以没有多泄露一层；
 * 但如果你的 NAS 有别人共用，建议专门开一个只对备份目录有写权限的账号。
 */
import fs from 'node:fs'
import path from 'node:path'
import { getSetting, setSetting } from './config/flags.js'

export type RemoteConfig = { url: string; user: string; pass: string; dir: string }

/** 主库里存的远端配置；url 为空视为未配置 */
export function readRemote(): RemoteConfig {
  return {
    url: (getSetting('dav_url') || '').trim(),
    user: (getSetting('dav_user') || '').trim(),
    pass: getSetting('dav_pass') || '',
    // 目录只是拼在 url 后面的相对段，允许留空（直接放根）
    dir: (getSetting('dav_dir') || 'memopad').trim().replace(/^\/+|\/+$/g, ''),
  }
}

export function writeRemote(patch: Partial<RemoteConfig>): RemoteConfig {
  if (typeof patch.url === 'string') setSetting('dav_url', patch.url.trim())
  if (typeof patch.user === 'string') setSetting('dav_user', patch.user.trim())
  if (typeof patch.pass === 'string') setSetting('dav_pass', patch.pass)
  if (typeof patch.dir === 'string') setSetting('dav_dir', patch.dir.trim())
  return readRemote()
}

/** 口令不回传，只告诉前端"有没有设过" */
export function publicRemote() {
  const c = readRemote()
  return { url: c.url, user: c.user, dir: c.dir, hasPassword: !!c.pass }
}

function targetUrl(c: RemoteConfig, filename: string): string {
  const base = c.url.replace(/\/+$/, '')
  const seg = c.dir ? `/${c.dir.split('/').map(encodeURIComponent).join('/')}` : ''
  return `${base}${seg}/${encodeURIComponent(filename)}`
}

/** 确保目录存在：WebDAV 的 MKCOL，已存在会返回 405，正常忽略 */
async function ensureDir(c: RemoteConfig): Promise<void> {
  if (!c.dir) return
  const parts = c.dir.split('/').filter(Boolean)
  let acc = c.url.replace(/\/+$/, '')
  for (const p of parts) {
    acc += '/' + encodeURIComponent(p)
    try {
      const r = await davFetch(acc, { method: 'MKCOL' })
      // 201 新建成功；405 已存在；409 父目录还没建（不可能，因为按序建）
      if (![201, 405, 301, 409].includes(r.status)) {
        console.warn('[remote] MKCOL', acc, r.status)
      }
    } catch (err) {
      console.warn('[remote] MKCOL 失败', acc, (err as Error).message)
    }
  }
}

function davFetch(url: string, init: RequestInit & { method?: string } = {}): Promise<Response> {
  const c = readRemote()
  const headers = new Headers(init.headers || {})
  if (c.user || c.pass) {
    headers.set('Authorization', 'Basic ' + Buffer.from(`${c.user}:${c.pass}`).toString('base64'))
  }
  return fetch(url, { ...init, headers, signal: AbortSignal.timeout(120_000) })
}

export type PushResult = { ok: boolean; status?: number; filename?: string; bytes?: number; error?: string }

/** 把已经打好的备份包 PUT 上去。调用方负责用 packBackup 生成 Buffer。 */
export async function pushBackup(name: string, buf: Buffer): Promise<PushResult> {
  const c = readRemote()
  if (!c.url) return { ok: false, error: '还没填 WebDAV 地址' }
  await ensureDir(c)
  const filename = `memopad-backup-${name}.tar.gz`
  try {
    const r = await davFetch(targetUrl(c, filename), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/gzip' },
      // Buffer 在某些 lib.dom 类型下不算 BodyInit，转成 Uint8Array 最稳
      body: new Uint8Array(buf),
    })
    if (!r.ok) {
      const text = await r.text().catch(() => '')
      return { ok: false, status: r.status, error: `${r.status} ${text.slice(0, 120)}` }
    }
    return { ok: true, status: r.status, filename, bytes: buf.length }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/** 只留最近 N 份远端包：列出目录，按名字（含时间戳）排序后删旧的 */
export async function pruneRemote(keep = 7): Promise<number> {
  const c = readRemote()
  if (!c.url) return 0
  const base = c.url.replace(/\/+$/, '') + (c.dir ? '/' + c.dir.split('/').map(encodeURIComponent).join('/') : '')
  try {
    const r = await davFetch(base + '/', {
      method: 'PROPFIND',
      headers: { Depth: '1', 'Content-Type': 'application/xml' },
      body: `<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/></d:prop></d:propfind>`,
    })
    if (!r.ok) return 0
    const xml = await r.text()
    const names = [...xml.matchAll(/<d:displayname>([^<]+)<\/d:displayname>/g)]
      .map((m) => m[1])
      .filter((n) => n.startsWith('memopad-backup-') && n.endsWith('.tar.gz'))
      .sort()
    if (names.length <= keep) return 0
    let removed = 0
    for (const n of names.slice(0, names.length - keep)) {
      const rr = await davFetch(`${base}/${encodeURIComponent(n)}`, { method: 'DELETE' })
      if (rr.ok || rr.status === 404) removed += 1
    }
    return removed
  } catch {
    return 0
  }
}

/** 备份目录里最新的那个包的名字（用于"推最近一份"） */
export function latestBackupName(root: string): string | null {
  try {
    const dirs = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()
    return dirs.length ? dirs[dirs.length - 1] : null
  } catch {
    return null
  }
}

export { path }
