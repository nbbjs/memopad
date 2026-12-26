/** 极简 API 封装：所有请求都走同源 /api，部署时不需要配 CORS */
import i18n from './i18n'
import { here } from './lib/base'
import type { Note, PluginManifest, Tag } from './plugin/types'

/** 开关定义由服务端下发，前端不写死文案（加一个新开关只要改服务端 FLAGS） */
export type FlagDef = {
  key: string
  label: string
  desc: string
  default: boolean
  experimental?: boolean
}

/** 恢复历史一行（v0.22） */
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

/** 恢复体检结果（v0.21）：先用它把"包里到底有什么"摊在用户面前 */
export type RestoreInspect = {
  token: string
  manifest: Record<string, unknown> | null
  dbs: Array<{ file: string; schemaVersion: number; notes: number; tags: number; integrity: string }>
  currentSchema: number
  compat: 'ok' | 'newer' | 'bad'
  attachments: number
  totalBytes: number
  files: Array<{ name: string; size: number }>
  warnings: string[]
}

/** 附件存储概览（v1.7） */
export type AttachmentStats = {
  db: { count: number; bytes: number }
  disk: { count: number; bytes: number }
  orphans: { count: number; bytes: number }
  missing: number
  trash: { count: number; bytes: number }
  byMime: Array<{ mime: string; c: number; b: number }>
  topNotes: Array<{ noteId: string; count: number; bytes: number; title: string | null; deletedAt: string | null }>
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(here(path), {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    // 409 冲突要把服务端版本原样带给调用方，不能当普通错误吞掉
    if (res.status === 409) {
      let payload: any = null
      try { payload = JSON.parse(text) } catch { /* 不是 json 就走普通错误 */ }
      if (payload?.conflict) {
        const err = new Error(payload.error || i18n.t('这条便签在别处被改过了')) as Error & {
          conflict?: boolean
          server?: Note
        }
        err.conflict = true
        err.server = payload.server
        throw err
      }
    }
    throw new Error(`${res.status} ${text}`)
  }
  return res.json() as Promise<T>
}

export const api = {
  // v0.6：tags 传数组即多标签过滤，语义是"同时具备这些标签"（AND）
  // —— 账号（v0.8，多用户开关打开后才真的用到）——
  me: () =>
    req<{ multiUser: boolean; needsBootstrap: boolean; user: { id: string; username: string; role: string } | null; owner: string | null }>(
      '/api/auth/me',
    ),
  login: (username: string, password: string) =>
    req<{ ok: boolean; user: { id: string; username: string; role: string } }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () => req<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  bootstrap: (username: string, password: string) =>
    req<{ ok: boolean; user: { id: string; username: string; role: string } }>('/api/auth/bootstrap', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  /** v2.3.0 自助注册：仅在多用户 + allowRegister 都开着时服务端才放行 */
  register: (username: string, password: string) =>
    req<{ ok: boolean; user: { id: string; username: string; role: string } }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  listUsers: () => req<Array<{ id: string; username: string; role: string; createdAt: string; lastLoginAt: string | null }>>('/api/auth/users'),
  createUser: (username: string, password: string) =>
    req<{ ok: boolean; user: { id: string; username: string; role: string } }>('/api/auth/users', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  changePassword: (oldPassword: string, newPassword: string) =>
    req<{ ok: boolean }>('/api/auth/password', { method: 'POST', body: JSON.stringify({ oldPassword, newPassword }) }),

  listNotes: (params: { view?: string; q?: string; tags?: string[] } = {}) => {
    const qs = new URLSearchParams()
    if (params.view) qs.set('view', params.view)
    if (params.q) qs.set('q', params.q)
    const tags = (params.tags || []).filter(Boolean)
    if (tags.length === 1) qs.set('tag', tags[0])        // 单标签走老参数，日志更可读
    else if (tags.length > 1) qs.set('tags', tags.join(','))
    return req<Note[]>(`/api/notes?${qs.toString()}`)
  },

  /**
   * v0.24：分页拉取。返回这一页的便签 + 总数 + 是否还有下一页。
   *
   * 为什么要单独一个方法而不是改 listNotes：listNotes 被标题查找、插件页面、
   * 分享链接等好几处用着，那些地方要的是"一次性拿到最多 500 条"，不是分页。
   * 加个新方法，老调用点一行都不用动。
   */
  listNotesPage: async (params: { view?: string; q?: string; tags?: string[]; limit?: number; offset?: number } = {}) => {
    const qs = new URLSearchParams()
    if (params.view) qs.set('view', params.view)
    if (params.q) qs.set('q', params.q)
    const tags = (params.tags || []).filter(Boolean)
    if (tags.length === 1) qs.set('tag', tags[0])
    else if (tags.length > 1) qs.set('tags', tags.join(','))
    qs.set('limit', String(params.limit ?? 60))
    qs.set('offset', String(params.offset ?? 0))
    const res = await fetch(here(`/api/notes?${qs.toString()}`), { headers: { 'Content-Type': 'application/json' } })
    if (!res.ok) throw new Error(`${res.status} ${await res.text().catch(() => '')}`)
    const items = (await res.json()) as Note[]
    return {
      items,
      total: Number(res.headers.get('X-Total-Count') || items.length),
      hasMore: res.headers.get('X-Has-More') === 'true',
    }
  },
  getNote: (id: string) => req<Note>(`/api/notes/${id}`),
  /** 双链（v0.14）：出链与反链 */
  getLinks: (id: string) =>
    req<{ out: Array<{ id: string; title: string }>; back: Array<{ id: string; title: string }> }>(
      `/api/notes/${id}/links`,
    ),
  listTags: () => req<Tag[]>('/api/tags'),
  // v0.7：部分更新，改名和改色互不影响
  patchTag: (id: string, patch: { name?: string; color?: string }) =>
    req<{ ok: boolean; name: string; color: string }>(`/api/tags/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  renameTag: (id: string, name: string) =>
    req<{ ok: boolean }>(`/api/tags/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  reorderTags: (ids: string[]) =>
    req<{ ok: boolean; count: number }>('/api/tags/reorder', { method: 'POST', body: JSON.stringify({ ids }) }),
  deleteTag: (id: string) => req<{ ok: boolean }>(`/api/tags/${id}`, { method: 'DELETE' }),
  mergeTag: (id: string, into: string) =>
    req<{ ok: boolean; moved: number }>(`/api/tags/${id}/merge`, { method: 'POST', body: JSON.stringify({ into }) }),

  // 批量操作（v0.6）：按标签扫一遍，或直接指定 id 列表
  batchNotes: (body: {
    tag?: string
    tags?: string[]
    ids?: string[]
    action: 'archive' | 'unarchive' | 'trash' | 'restore' | 'color'
    color?: string
  }) => req<{ affected: number; undoToken: string | null }>('/api/notes/batch', { method: 'POST', body: JSON.stringify(body) }),

  // v0.7：撤销一次批量操作（token 一次性，60 秒内有效）
  undo: (token: string) =>
    req<{ ok: boolean; label: string; restored: number }>(`/api/undo/${token}`, { method: 'POST' }),

  // —— 分享（v0.9；v0.10 增加 site / file / 口令 / 有效期）——
  createShare: (
    kind: 'note' | 'tag' | 'site' | 'file',
    id: string,
    days = 0,
    extra: { tags?: string[]; title?: string; password?: string } = {},
  ) =>
    req<{ slug: string; url: string; expiresAt: string | null; hasPassword: boolean }>('/api/shares', {
      method: 'POST',
      body: JSON.stringify({ kind, id, days, ...extra }),
    }),
  listShares: () =>
    req<Array<{
      slug: string
      kind: string
      targetId: string
      title: string | null
      hasPassword: boolean
      createdAt: string
      expiresAt: string | null
      views: number
      url: string
    }>>('/api/shares'),
  revokeShare: (slug: string) => req<{ ok: boolean }>(`/api/shares/${slug}`, { method: 'DELETE' }),
  // v0.11：改口令；传空字符串 = 去掉口令（旧 cookie 会自动失效）
  setSharePassword: (slug: string, password: string) =>
    req<{ ok: boolean; hasPassword: boolean }>(`/api/shares/${slug}/password`, {
      method: 'PATCH',
      body: JSON.stringify({ password }),
    }),

  // —— 备份（v0.13）——
  /** 远端备份（v0.15） */
  getRemote: () =>
    req<{ config: { url: string; user: string; dir: string; hasPassword: boolean }; enabled: boolean }>(
      '/api/backup/remote/config',
    ),
  saveRemote: (body: { url?: string; user?: string; pass?: string; dir?: string }) =>
    req<{ ok: boolean; config: { url: string; user: string; dir: string; hasPassword: boolean } }>(
      '/api/backup/remote/config',
      { method: 'PATCH', body: JSON.stringify(body) },
    ),
  pushBackup: (name: string) =>
    req<{ ok: boolean; remote: { filename: string; bytes: number } }>(`/api/backup/${name}/push`, {
      method: 'POST',
    }),
  listBackups: () =>
    req<{ backups: Array<{ name: string; createdAt: string; bytes: number; files: number }>; keep: number }>('/api/backup'),
  createBackup: () =>
    req<{ ok: boolean; backup: { name: string; bytes: number; files: number } }>('/api/backup', { method: 'POST' }),
  deleteBackup: (name: string) => req<{ ok: boolean }>(`/api/backup/${name}`, { method: 'DELETE' }),

  // —— 恢复（v0.21）——
  // 两步：先体检拿到 token，看清楚包里有什么，再决定覆盖还是合并。
  restoreInspect: async (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    const res = await fetch(here('/api/restore/inspect'), { method: 'POST', body: fd })
    if (!res.ok) throw new Error(`${res.status} ${await res.text().catch(() => '')}`)
    return res.json() as Promise<{ ok: boolean; inspect: RestoreInspect }>
  },
  restoreLocalInspect: (name: string) =>
    req<{ ok: boolean; inspect: RestoreInspect }>(`/api/restore/local/${name}/inspect`, { method: 'POST' }),
  restoreLog: (limit = 10) =>
    req<{ log: RestoreLogLine[] }>(`/api/restore/log?limit=${limit}`),
  restoreApply: (token: string, mode: 'replace' | 'merge', source: 'upload' | 'local' = 'upload') =>
    req<{
      ok: boolean
      mode: 'replace' | 'merge'
      inserted: number
      skipped: number
      tagsAdded: number
      attachments: number
      preBackup: string
    }>('/api/restore/apply', { method: 'POST', body: JSON.stringify({ token, mode, source }) }),

  // v0.7：功能开关
  getSettings: () =>
    req<{ flags: Record<string, boolean>; definitions: FlagDef[] }>('/api/settings'),
  setFlag: (key: string, value: boolean) =>
    req<{ ok: boolean; flags: Record<string, boolean> }>('/api/settings/flags', {
      method: 'PATCH',
      body: JSON.stringify({ key, value }),
    }),

  createNote: (input: { title?: string; content?: string; color?: string; type?: string; meta?: Record<string, unknown>; tags?: string[]; keepTitleEmpty?: boolean } = {}) =>
    req<Note>('/api/notes', { method: 'POST', body: JSON.stringify(input) }),
  patchNote: (id: string, patch: Partial<Note> & { restore?: boolean }) =>
    req<Note>(`/api/notes/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteNote: (id: string, hard = false) =>
    req<{ ok: boolean }>(`/api/notes/${id}${hard ? '?hard=1' : ''}`, { method: 'DELETE' }),
  emptyTrash: () =>
    req<{ ok: boolean; notes: number; filesDeleted: number }>('/api/notes/trash/empty', { method: 'POST' }),

  // —— 附件维护（v1.7）——
  // stats 一次给全：库里记录 / 盘上实际 / 孤儿 / 缺失 / 按类型 / 按便签 / 回收站占用
  attachmentStats: () => req<AttachmentStats>('/api/attachments/stats'),
  /** 回填缩略图（v2.0）：存量图片一次补齐，返回还有多少张没补 */
  backfillThumbs: (limit = 30) =>
    req<{ done: number; failed: number; remaining: number }>(
      `/api/attachments/thumbs/backfill?limit=${limit}`, { method: 'POST' }),
  listOrphans: (limit = 200) =>
    req<{ items: Array<{ name: string; size: number; mtime: string }>; total: { count: number; bytes: number } }>(
      `/api/attachments/orphans?limit=${limit}`),
  /** dryRun=true 只回报将删多少，不动手；删前服务端会再核一次是否仍无人引用 */
  cleanOrphans: (body: { names?: string[]; all?: boolean }, dryRun = false) =>
    req<{ dryRun: boolean; willDelete?: { count: number; bytes: number }; deleted?: number; missing?: number; freed?: number }>(
      `/api/attachments/orphans/clean${dryRun ? '?dryRun=1' : ''}`,
      { method: 'POST', body: JSON.stringify(body) }),

  listPlugins: () => req<PluginManifest[]>('/api/plugins'),
  patchPlugin: (id: string, body: { enabled?: boolean; settings?: Record<string, unknown> }) =>
    req<{ ok: boolean; enabled: boolean; settings?: Record<string, unknown> }>(
      `/api/plugins/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  rotatePluginToken: (id: string) =>
    req<{ ok: boolean; token: string }>(`/api/plugins/${id}/rotate-token`, { method: 'POST' }),
  pluginLogs: (id: string, limit = 100) =>
    req<Array<{ t: string; level: 'info' | 'warn' | 'error'; msg: string }>>(
      `/api/plugins/${id}/logs?limit=${limit}`),
  callPlugin: (id: string, method: string, args?: unknown) =>
    req<{ ok: boolean; data?: unknown; error?: string }>(`/api/plugins/${id}/call`, {
      method: 'POST',
      body: JSON.stringify({ method, args }),
    }),

  /**
   * 安装 / 更新插件（v1.6）
   * 服务端把冲突（409 / code=conflict）和非法（422 / code=unsafe|bad-manifest）分开返回，
   * 这里原样把状态和 body 抛出去，让面板能分别提示"要不要覆盖"和"这包有问题"。
   */
  installPlugin: async (file: File, force = false) => {
    const form = new FormData()
    form.append('file', file)
    if (force) form.append('force', '1')
    const res = await fetch(here('/api/plugins/install'), { method: 'POST', body: form })
    const body = await res.json().catch(() => ({} as any))
    if (!res.ok) {
      const err = new Error(body.error || i18n.t('安装失败（{{code}}）', { code: res.status })) as Error & {
        code?: string
        detail?: any
      }
      err.code = body.code
      err.detail = body.detail
      throw err
    }
    return body as {
      ok: boolean
      id: string
      name: string
      version: string
      action: 'installed' | 'updated'
      prevVersion?: string
      fileCount: number
      bytes: number
    }
  },
  uninstallPlugin: (id: string, purge = false) =>
    req<{ ok: boolean; id: string; purged: boolean; removedFiles: number }>(
      `/api/plugins/${id}${purge ? '?purge=1' : ''}`,
      { method: 'DELETE' },
    ),

  uploadImage: async (noteId: string, file: File) => {
    const form = new FormData()
    form.append('file', file)
    const res = await fetch(here(`/api/${noteId}/attachments`), { method: 'POST', body: form })
    if (!res.ok) throw new Error(i18n.t('上传失败'))
    return res.json() as Promise<{ url: string; thumbUrl?: string | null }>
  },
}
