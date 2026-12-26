/**
 * 公开只读页（v0.9 起，v0.10 扩展）
 * ------------------------------------------------------------------
 *   GET  /p/:slug                  → note/tag/site 的页面（服务端直出，不依赖前端 bundle）
 *   GET  /p/:slug/n/:noteId        → site 里的一篇文章
 *   GET  /p/:slug/f                → file 类型的原始文件（?dl=1 强制下载）
 *   GET  /p/:slug/files/:filename  → 页面里的图片（只放行这条分享主人库里的附件）
 *   POST /p/:slug/unlock           → 提口令，对了发一个签名 cookie
 *   GET  /p/:slug.json             → 同一份数据的 JSON
 *
 * 为什么不用前端 SPA 渲染：
 *   分享链接是发给微信/同事的，对方可能没登录、网络也未必快。
 *   一页 HTML + 内联样式，首屏零 JS，复制出去就能看，是最不容易翻车的形态。
 *   （站点页唯一的 JS 是那个几十字节的搜索过滤，关掉 JS 也照常阅读。）
 */
import { Hono } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import fs from 'node:fs'
import path from 'node:path'
import { ATTACH_DIR, getDb } from '../db.js'
import {
  asShareOwner,
  bumpViews,
  checkPassword,
  getShare,
  hasPassword,
  isUnlocked,
  notePasswordFailure,
  passwordLocked,
  unlockCookieName,
  unlockToken,
  type ShareRow,
} from '../shares.js'
import { flagOn } from '../config/flags.js'

const router = new Hono()

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string),
  )
}

function fmtDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit',
    })
  } catch {
    return iso.slice(0, 16).replace('T', ' ')
  }
}

const CSS = `
*{box-sizing:border-box}
body{margin:0;background:#f6f6f4;color:#232323;
  font:16px/1.75 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif}
.wrap{max-width:680px;margin:0 auto;padding:40px 20px 80px}
.wrap.wide{max-width:840px}
.head{display:flex;align-items:center;gap:8px;margin-bottom:28px;font-size:13px;color:#8a8a8a}
.dot{width:8px;height:8px;border-radius:50%;background:#4a7cff}
h1{font-size:26px;line-height:1.35;margin:0 0 10px;letter-spacing:-.01em}
h1.small{font-size:22px}
.meta{font-size:12.5px;color:#9a9a9a;margin-bottom:22px}
.card{background:#fff;border:1px solid #eaeae7;border-radius:14px;padding:24px 22px}
.content img{max-width:100%;height:auto;border-radius:8px}
.content p{margin:0 0 14px}
.content ul,.content ol{margin:0 0 14px;padding-left:22px}
.content blockquote{margin:0 0 14px;padding:2px 0 2px 14px;border-left:3px solid #e0e0dc;color:#555}
.content pre{background:#f6f7f9;border-radius:8px;padding:12px;overflow:auto;font-size:13px}
.content code{background:#f2f3f5;border-radius:4px;padding:1px 4px;font-size:.92em}
.tag{display:inline-block;font-size:12px;color:#4a7cff;background:#eef3ff;border-radius:999px;
  padding:1px 9px;margin-right:6px;margin-bottom:6px}
.list{list-style:none;padding:0;margin:0}
.list li{padding:14px 0;border-bottom:1px solid #f0f0ed}
.list li:last-child{border-bottom:0}
.list a{color:inherit;text-decoration:none;display:block}
.list a:hover h3{color:#4a7cff}
.list h3{font-size:16px;margin:0 0 4px}
.list p{margin:0;font-size:13.5px;color:#666}
.search{width:100%;margin:0 0 14px;padding:9px 12px;border:1px solid #e4e4e0;border-radius:10px;
  background:#fff;color:inherit;font-size:14px;outline:none}
.search:focus{border-color:#4a7cff}
.foot{margin-top:28px;font-size:12px;color:#a5a5a5;text-align:center}
.empty{color:#999;font-size:14px}
.back{display:inline-block;margin-bottom:18px;font-size:13px;color:#8a8a8a;text-decoration:none}
.pw{max-width:360px;margin:60px auto 0;text-align:center}
.pw input{width:100%;margin:16px 0 12px;padding:10px 12px;border:1px solid #e4e4e0;border-radius:10px;
  font-size:15px;text-align:center;letter-spacing:.2em;background:#fff;color:inherit}
.pw button{width:100%;padding:10px;border:0;border-radius:10px;background:#4a7cff;color:#fff;font-size:15px}
.pw .err{color:#e0574f;font-size:13px;margin-bottom:6px}
.file{text-align:center}
.file img{max-width:100%;border-radius:12px}
.pager{display:flex;align-items:center;justify-content:space-between;margin-top:18px;font-size:13px}
.pg{color:#4a7cff;text-decoration:none}
.pg-off{color:#c4c4c0}
.pg-info{color:#9a9a9a}
.file .btn{display:inline-block;margin-top:16px;padding:9px 18px;border-radius:10px;background:#4a7cff;
  color:#fff;text-decoration:none;font-size:14px}
@media (prefers-color-scheme: dark){
  body{background:#15171a;color:#e6e6e6}
  .card{background:#1d2024;border-color:#2b2f35}
  .content blockquote{border-color:#333}
  .content pre,.content code{background:#121417}
  .tag{background:#1c2740;color:#8fb0ff}
  .list li{border-color:#26292e}
  .search{background:#1d2024;border-color:#2b2f35}
}
`

function layout(title: string, body: string, opts: { wide?: boolean } = {}): string {
  return `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head><body><div class="wrap${opts.wide ? ' wide' : ''}">
<div class="head"><span class="dot"></span><span>MemoPad · 只读分享</span></div>
${body}
<div class="foot">这条内容由 MemoPad 分享，只能看不能改。</div>
</div></body></html>`
}

/** 便签正文里的 /api/files/xxx 在公开页要换成 /p/<slug>/files/xxx（公开端不认登录态） */
function rewriteAssets(html: string, slug: string): string {
  return html.replace(/(src|href)=(["'])\/api\/files\//g, `$1=$2/p/${slug}/files/`)
}

/* ------------------------------------------------------------------ *
 * 口令闸门
 * ------------------------------------------------------------------ */

function pwPage(slug: string, title: string, err?: string): string {
  return layout(
    '需要口令 · MemoPad',
    `<form class="pw" method="post" action="/p/${slug}/unlock">
      <div style="font-size:15px;color:#666">${esc(title || '这条分享需要口令')}</div>
      ${err ? `<div class="err">${esc(err)}</div>` : ''}
      <input name="password" type="password" autocomplete="off" autofocus placeholder="口令">
      <button type="submit">查看</button>
    </form>`,
  )
}

/** 需要口令且没解锁 → 返回口令页；否则 null 表示放行 */
/**
 * 口令页**不显示分享的标题**：标题默认取正文首行，很多时候就是内容摘要本身。
 * 加了口令却把摘要亮在门口，等于锁了门把东西摆在窗台上。
 * （v1.9 测试发现的：`<p>带口令的内容 secretword</p>` 的标题把 secretword 带出来了。）
 */
function gate(c: any, share: ShareRow): Response | null {
  if (!hasPassword(share)) return null
  if (isUnlocked(share, getCookie(c, unlockCookieName(share.slug)))) return null
  const err = c.req.query('pw') === '1' ? '口令不对，再试一次' : undefined
  return c.html(pwPage(share.slug, '', err), err ? 401 : 200)
}

/* ------------------------------------------------------------------ *
 * 各种类型的渲染
 * ------------------------------------------------------------------ */

function renderNote(share: ShareRow): string {
  const note = getDb().prepare('SELECT * FROM notes WHERE id = ?').get(share.target_id) as any
  if (!note || note.deleted_at) return layout('内容不存在', '<p class="empty">这条内容已经被删除或移入回收站。</p>')

  const tags = (
    getDb()
      .prepare('SELECT t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = ?')
      .all(note.id) as Array<{ name: string }>
  ).map((t) => `<span class="tag">#${esc(t.name)}</span>`).join('')

  const body = `
<h1>${esc(note.title || '无标题')}</h1>
<div class="meta">${fmtDate(note.created_at)}${note.updated_at !== note.created_at ? ` · 更新于 ${fmtDate(note.updated_at)}` : ''}</div>
${tags ? `<div style="margin-bottom:14px">${tags}</div>` : ''}
<div class="card"><div class="content">${rewriteAssets(note.content || '<p class="empty">（空）</p>', share.slug)}</div></div>`
  return layout(note.title || 'MemoPad 分享', body)
}

function renderTag(share: ShareRow): string {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT n.id, n.title, n.content_text, n.created_at, n.updated_at
         FROM notes n
        WHERE n.deleted_at IS NULL AND n.archived = 0
          AND n.id IN (SELECT nt.note_id FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
                        WHERE t.name = ? COLLATE NOCASE)
        ORDER BY n.updated_at DESC LIMIT 200`,
    )
    .all(share.target_id) as Array<any>
  const items = rows
    .map((n) => {
      const excerpt = (n.content_text || '').trim().replace(/\s+/g, ' ').slice(0, 160)
      return `<li><h3>${esc(n.title || '无标题')}</h3>
        <p>${excerpt ? esc(excerpt) + '…' : '（空）'}</p>
        <p style="margin-top:4px;font-size:12px;color:#aaa">${fmtDate(n.updated_at)}</p></li>`
    })
    .join('')
  const body = `
<h1>#${esc(share.target_id)}</h1>
<div class="meta">共 ${rows.length} 条${rows.length >= 200 ? '（只显示最近 200 条）' : ''}</div>
<div class="card">${items ? `<ul class="list">${items}</ul>` : '<p class="empty">这个标签下还没有公开可见的便签。</p>'}</div>`
  return layout(`#${share.target_id} · MemoPad`, body)
}

/**
 * 附件是否在这条分享的范围内。
 * 四种分享各自的范围：
 *   note → 只有这一条便签的附件
 *   tag  → 该标签下（未删）便签的附件
 *   site → payload 里选中的便签与标签覆盖到的便签
 *   file → 就是它自己（target_id 存的是文件名）
 */
function attachmentInScope(
  db: ReturnType<typeof getDb>,
  share: ShareRow,
  noteId: string,
  filename: string,
): boolean {
  const q = (sql: string, ...params: unknown[]) => !!db.prepare(sql).get(...(params as any[]))
  if (share.kind === 'file') return filename === share.target_id
  if (share.kind === 'note') return noteId === share.target_id
  if (share.kind === 'tag') {
    return q(
      `SELECT 1 AS ok FROM note_tags nt JOIN tags t ON t.id = nt.tag_id JOIN notes n ON n.id = nt.note_id
        WHERE nt.note_id = ? AND t.name = ? COLLATE NOCASE AND n.deleted_at IS NULL`,
      noteId,
      share.target_id,
    )
  }
  // site
  let tags: string[] = []
  let noteIds: string[] = []
  try {
    const p = share.payload ? JSON.parse(share.payload) : {}
    tags = Array.isArray(p.tags) ? p.tags.filter((x: unknown) => typeof x === 'string') : []
    noteIds = Array.isArray(p.noteIds) ? p.noteIds.filter((x: unknown) => typeof x === 'string') : []
  } catch {
    /* 坏 payload 当作空站点 */
  }
  if (noteIds.includes(noteId)) return true
  if (!tags.length) return false
  return q(
    `SELECT 1 AS ok FROM note_tags nt JOIN tags t ON t.id = nt.tag_id JOIN notes n ON n.id = nt.note_id
      WHERE nt.note_id = ? AND n.deleted_at IS NULL AND n.archived = 0
        AND t.name COLLATE NOCASE IN (${tags.map(() => '?').join(',')})`,
    noteId,
    ...tags,
  )
}

/** site：按 payload 里的标签 / 指定便签取出文章清单（只读、不含回收站与归档） */
function siteWhere(share: ShareRow): { sql: string; params: unknown[] } {
  let tags: string[] = []
  let noteIds: string[] = []
  try {
    const p = share.payload ? JSON.parse(share.payload) : {}
    tags = Array.isArray(p.tags) ? p.tags.filter((x: unknown) => typeof x === 'string') : []
    noteIds = Array.isArray(p.noteIds) ? p.noteIds.filter((x: unknown) => typeof x === 'string') : []
  } catch {
    /* 坏 payload 就当空站点，不抛错 */
  }
  const where: string[] = ['n.deleted_at IS NULL', 'n.archived = 0']
  const params: unknown[] = []
  const ors: string[] = []
  if (tags.length) {
    ors.push(`n.id IN (SELECT nt.note_id FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
                        WHERE t.name COLLATE NOCASE IN (${tags.map(() => '?').join(',')}))`)
    params.push(...tags)
  }
  if (noteIds.length) {
    ors.push(`n.id IN (${noteIds.map(() => '?').join(',')})`)
    params.push(...noteIds)
  }
  if (ors.length) where.push(`(${ors.join(' OR ')})`)
  return { sql: where.join(' AND '), params }
}

type SiteNote = { id: string; title: string; content_text: string; content: string; updated_at: string; created_at: string }

/** v0.11：分页取数。先算总数再取一页，页码越界由上层夹住。 */
function siteNotes(share: ShareRow, limit = 100, offset = 0): { rows: SiteNote[]; total: number } {
  const { sql, params } = siteWhere(share)
  const db = getDb()
  const total = (db.prepare(`SELECT COUNT(*) AS c FROM notes n WHERE ${sql}`).get(...(params as any[])) as { c: number }).c
  const rows = db
    .prepare(
      `SELECT n.id, n.title, n.content_text, n.content, n.updated_at, n.created_at
         FROM notes n WHERE ${sql}
        ORDER BY n.updated_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...(params as any[]), limit, offset) as SiteNote[]
  return { rows, total }
}

const SITE_PER_PAGE = 20

function renderSite(share: ShareRow, page = 1): string {
  const total = siteNotes(share, 1, 0).total
  const pages = Math.max(1, Math.ceil(total / SITE_PER_PAGE))
  const cur = Math.min(Math.max(1, page), pages)
  const { rows } = siteNotes(share, SITE_PER_PAGE, (cur - 1) * SITE_PER_PAGE)
  const items = rows
    .map((n) => {
      const excerpt = (n.content_text || '').trim().replace(/\s+/g, ' ').slice(0, 120)
      return `<li data-t="${esc((n.title || '无标题').toLowerCase())}">
        <a href="/p/${share.slug}/n/${n.id}">
          <h3>${esc(n.title || '无标题')}</h3>
          <p>${excerpt ? esc(excerpt) + '…' : '（空）'}</p>
          <p style="margin-top:4px;font-size:12px;color:#aaa">${fmtDate(n.updated_at)}</p>
        </a></li>`
    })
    .join('')
  // 分页只用链接，不引 JS：上一页/下一页 + "第 3 / 7 页"，够用且能直接抄进任何阅读器
  const nav = pages > 1
    ? `<div class="pager">
        ${cur > 1 ? `<a class="pg" href="/p/${share.slug}?page=${cur - 1}">← 上一页</a>` : '<span class="pg pg-off">← 上一页</span>'}
        <span class="pg-info">第 ${cur} / ${pages} 页</span>
        ${cur < pages ? `<a class="pg" href="/p/${share.slug}?page=${cur + 1}">下一页 →</a>` : '<span class="pg pg-off">下一页 →</span>'}
      </div>`
    : ''
  const body = `
<h1 class="small">${esc(share.title || '我的备忘站点')}</h1>
<div class="meta">共 ${total} 篇${flagOn('siteRss') && !hasPassword(share) ? ` · <a href="/p/${share.slug}/rss.xml">RSS 订阅</a>` : ''}</div>
${total > 6 ? '<input class="search" id="q" placeholder="在本页标题里筛一下…">' : ''}
<div class="card">${items ? `<ul class="list" id="lst">${items}</ul>` : '<p class="empty">这里还没有可看的便签。</p>'}</div>
${nav}
<script>
var q=document.getElementById('q'),lst=document.getElementById('lst');
if(q&&lst){q.addEventListener('input',function(){var v=q.value.trim().toLowerCase();
[].forEach.call(lst.children,function(li){li.style.display=!v||li.dataset.t.indexOf(v)>=0?'':'none';});});}
</script>`
  return layout(share.title || 'MemoPad 站点', body, { wide: true })
}

/* ------------------------------------------------------------------ *
 * RSS（v0.11）：整页内容的另一条出口，给阅读器用
 * ------------------------------------------------------------------ */

function rfc822(iso: string): string {
  try {
    return new Date(iso).toUTCString()
  } catch {
    return new Date().toUTCString()
  }
}

/** 正文里的相对地址在阅读器里是废的，统一加上 origin */
function absolutize(html: string, origin: string): string {
  return html.replace(/(src|href)=(["'])\//g, `$1=$2${origin}/`)
}

function cdata(html: string): string {
  // 正文里万一出现 ]]> 会截断 CDATA，拆成两段最省事
  return '<![CDATA[' + html.split(']]>').join(']]]]><![CDATA[>') + ']]>'
}

function renderRss(share: ShareRow, origin: string): string {
  const { rows } = siteNotes(share, 20, 0)
  const self = `${origin}/p/${share.slug}`
  const items = rows
    .map((n) => {
      const link = `${self}/n/${n.id}`
      const body = absolutize(rewriteAssets(n.content || '', share.slug), origin)
      return `    <item>
      <title>${esc(n.title || '无标题')}</title>
      <link>${esc(link)}</link>
      <guid isPermaLink="true">${esc(link)}</guid>
      <pubDate>${rfc822(n.updated_at || n.created_at)}</pubDate>
      <description>${cdata(body)}</description>
    </item>`
    })
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${esc(share.title || '我的备忘站点')}</title>
    <link>${esc(self)}</link>
    <description>${esc('由 MemoPad 分享的只读站点')}</description>
    <language>zh-cn</language>
    <lastBuildDate>${rfc822(rows[0]?.updated_at || new Date().toISOString())}</lastBuildDate>
    <atom:link href="${esc(self)}/rss.xml" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>`
}

function renderSiteArticle(share: ShareRow, noteId: string): string | null {
  // 一定要在"这条站点允许的清单"里才能读，否则改一下 URL 就能翻别人库里的便签
  const allowed = siteNotes(share, 500, 0).rows.some((n) => n.id === noteId)
  if (!allowed) return null
  const note = getDb().prepare('SELECT * FROM notes WHERE id = ?').get(noteId) as any
  if (!note) return null
  const tags = (
    getDb()
      .prepare('SELECT t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = ?')
      .all(note.id) as Array<{ name: string }>
  ).map((t) => `<span class="tag">#${esc(t.name)}</span>`).join('')
  const body = `
<a class="back" href="/p/${share.slug}">← 返回目录</a>
<h1>${esc(note.title || '无标题')}</h1>
<div class="meta">${fmtDate(note.created_at)}${note.updated_at !== note.created_at ? ` · 更新于 ${fmtDate(note.updated_at)}` : ''}</div>
${tags ? `<div style="margin-bottom:14px">${tags}</div>` : ''}
<div class="card"><div class="content">${rewriteAssets(note.content || '<p class="empty">（空）</p>', share.slug)}</div></div>`
  return layout(`${note.title || '无标题'} · ${share.title || 'MemoPad'}`, body)
}

/* ------------------------------------------------------------------ *
 * 路由
 * ------------------------------------------------------------------ */

/** 每种类型对应的开关：总闸关掉就全关，单类型开关关掉只影响这一种 */
function kindEnabled(kind: string): boolean {
  if (!flagOn('share')) return false
  if (kind === 'site') return flagOn('shareSite')
  if (kind === 'file') return flagOn('shareFile')
  return true
}

router.get('/:slug/rss.xml', (c) => {
  const share = getShare(c.req.param('slug'))
  if (!share || share.kind !== 'site' || !kindEnabled('site') || !flagOn('siteRss')) return c.text('not found', 404)
  // 口令站点的 RSS 直接不给：阅读器没法输口令，做一半不如不做
  if (hasPassword(share)) return c.text('这个站点有口令，不提供 RSS', 403)
  bumpViews(share.slug)
  const origin = new URL(c.req.url).origin
  const xml = asShareOwner(share, () => renderRss(share, origin))
  c.header('Content-Type', 'application/rss+xml; charset=utf-8')
  c.header('Cache-Control', 'no-store')
  return c.body(xml)
})

router.get('/:slug/n/:noteId', (c) => {
  const share = getShare(c.req.param('slug'))
  if (!share || share.kind !== 'site' || !kindEnabled('site')) {
    return c.html(layout('链接无效', '<p class="empty">这条分享不存在，或者已经被撤销了。</p>'), 404)
  }
  const blocked = gate(c, share)
  if (blocked) return blocked
  bumpViews(share.slug)
  const html = asShareOwner(share, () => renderSiteArticle(share, c.req.param('noteId')))
  if (!html) return c.html(layout('没有这篇', '<p class="empty">这篇文章不在这个站点里。</p>'), 404)
  c.header('Cache-Control', 'no-store')
  return c.html(html)
})

/** 文件本体：inline 预览，?dl=1 走下载 */
router.get('/:slug/f', (c) => {
  const share = getShare(c.req.param('slug'))
  if (!share || share.kind !== 'file' || !kindEnabled('file')) return c.text('not found', 404)
  const blocked = gate(c, share)
  if (blocked) return blocked
  const hit = asShareOwner(share, () => {
    const row = getDb().prepare('SELECT filename, mime FROM attachments WHERE filename = ?').get(share.target_id) as
      | { filename: string; mime: string }
      | undefined
    return row
  })
  if (!hit) return c.text('not found', 404)
  const file = path.join(ATTACH_DIR, path.basename(hit.filename))
  if (!fs.existsSync(file)) return c.text('not found', 404)
  const buf = fs.readFileSync(file)
  const dl = c.req.query('dl') === '1'
  const name = share.title || hit.filename
  return new Response(buf, {
    headers: {
      'Content-Type': hit.mime || 'application/octet-stream',
      'Content-Length': String(buf.length),
      'Content-Disposition': `${dl ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name)}`,
      'Cache-Control': 'private, max-age=600',
    },
  })
})

router.get('/:slug/files/:filename', (c) => {
  const share = getShare(c.req.param('slug'))
  if (!share) return c.text('not found', 404)
  const blocked = gate(c, share)
  if (blocked) return blocked
  const name = path.basename(c.req.param('filename'))
  const hit = asShareOwner(share, () => {
    /**
     * 只认"这条分享范围内"的附件。
     *
     * v1.9 修：以前只按 `filename = ?` 裸查。attachments 是整库共享的一张表，
     * 等于拿到一条便签分享就能读这个用户**所有**图片——文件名是 uuid 不好猜，
     * 但"难猜"不是权限，公开页上把这些 url 抄下来就会漏（测试里 200 而不是 404 就是这么来的）。
     */
    const db = getDb()
    const row = db.prepare('SELECT * FROM attachments WHERE filename = ?').get(name) as
      | { filename: string; mime: string; note_id: string }
      | undefined
    if (!row) return undefined
    if (!attachmentInScope(db, share, row.note_id, row.filename)) return undefined
    return row
  })
  if (!hit) return c.text('not found', 404)
  const file = path.join(ATTACH_DIR, name)
  if (!fs.existsSync(file)) return c.text('not found', 404)
  const buf = fs.readFileSync(file)
  return new Response(buf, {
    headers: {
      'Content-Type': hit.mime || 'application/octet-stream',
      'Content-Length': String(buf.length),
      'Cache-Control': 'public, max-age=86400',
    },
  })
})

/** 提口令：对了发 cookie 再跳回原标题，错了回口令页并带上错误 */
router.post('/:slug/unlock', async (c) => {
  const share = getShare(c.req.param('slug'))
  if (!share) return c.text('not found', 404)
  if (!hasPassword(share)) return c.redirect(`/p/${share.slug}`, 302)
  if (passwordLocked(share.slug)) {
    return c.html(pwPage(share.slug, '', '错误次数太多，请 10 分钟后再试'), 429)
  }
  const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>)
  const pwd = String((body as any).password || '')
  if (!checkPassword(share, pwd)) {
    notePasswordFailure(share.slug)
    return c.html(pwPage(share.slug, '', '口令不对，再试一次'), 401)
  }
  // cookie 只签给这条 slug，7 天有效；HttpOnly 防止被页面脚本读走。
  // 路径必须用 '/'：用 /p/<slug> 的话，/p/<slug>.json 这种"同前缀但下一字符是点"的地址
  // 浏览器不会带上 cookie（路径匹配按段判断），JSON 接口就永远要求口令。
  setCookie(c, unlockCookieName(share.slug), unlockToken(share), {
    path: '/',
    maxAge: 604800,
    httpOnly: true,
    sameSite: 'Lax',
  })
  return c.redirect(`/p/${share.slug}`, 302)
})

router.get('/:slug', (c) => {
  // 一个路由里同时处理 /p/xxx 和 /p/xxx.json：
  //   分开注册时 '/:slug' 会先吃掉带 .json 的路径，Hono 里注册顺序不直观，索性自己拆。
  // 总开关关掉时，存量链接也要立刻失效——这是"关掉"该有的语义
  if (!flagOn('share')) return c.html(layout('分享已关闭', '<p class="empty">这台机器暂时关闭了分享功能。</p>'), 404)
  const raw = String(c.req.path.split('/').pop() || '')
  if (raw.endsWith('.json')) return serveJson(c, raw.replace(/\.json$/, ''))
  const share = getShare(String(c.req.param('slug') || ''))
  if (!share || !kindEnabled(share.kind)) {
    return c.html(layout('链接无效', '<p class="empty">这条分享不存在，或者已经被撤销了。</p>'), 404)
  }
  const blocked = gate(c, share)
  if (blocked) return blocked
  if (share.kind === 'file') return c.redirect(`/p/${share.slug}/f`, 302)
  bumpViews(share.slug)
  const page = Math.max(1, Number(c.req.query('page')) || 1)
  const html = asShareOwner(share, () => {
    if (share.kind === 'note') return renderNote(share)
    if (share.kind === 'tag') return renderTag(share)
    return renderSite(share, page)
  })
  // 公开页不做缓存：撤销之后必须立刻失效
  c.header('Cache-Control', 'no-store')
  return c.html(html)
})

function serveJson(c: any, slug: string) {
  if (!flagOn('share')) return c.json({ error: '分享已关闭' }, 404)
  const share = getShare(slug)
  if (!share || !kindEnabled(share.kind)) return c.json({ error: 'not found' }, 404)
  // 要口令的分享，JSON 请求也得回 JSON：调用方拿到一整页 HTML 只会解析报错
  if (hasPassword(share) && !isUnlocked(share, getCookie(c, unlockCookieName(share.slug)))) {
    return c.json({ error: '需要口令', locked: true }, 401)
  }
  const data = asShareOwner(share, () => {
    if (share.kind === 'note') {
      const n = getDb().prepare('SELECT * FROM notes WHERE id = ?').get(share.target_id) as any
      return n && !n.deleted_at ? { kind: 'note', note: n } : null
    }
    if (share.kind === 'tag') {
      const rows = getDb()
        .prepare(
          `SELECT n.id, n.title, n.content_text, n.updated_at FROM notes n
            WHERE n.deleted_at IS NULL AND n.id IN (
              SELECT nt.note_id FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE t.name = ? COLLATE NOCASE)
            ORDER BY n.updated_at DESC LIMIT 200`,
        )
        .all(share.target_id)
      return { kind: 'tag', tag: share.target_id, notes: rows }
    }
    if (share.kind === 'site') {
      const rows = siteNotes(share, 100, 0).rows.map((n) => ({ ...n, url: `/p/${share.slug}/n/${n.id}` }))
      return { kind: 'site', title: share.title, notes: rows }
    }
    // file
    let size: number | null = null
    try {
      size = JSON.parse(share.payload || '{}').size ?? null
    } catch {
      size = null
    }
    return { kind: 'file', name: share.title, size, url: `/p/${share.slug}/f` }
  })
  if (!data) return c.json({ error: 'not found' }, 404)
  return c.json(data)
}

export default router
