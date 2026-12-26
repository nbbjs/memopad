import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { Note } from '../plugin/types'
import { registry } from '../plugin/host'
import { segments, splitTerms } from '../lib/highlight'

type Props = {
  note: Note
  /** 当前搜索词（v0.18.0）：非空时标题/正文命中的部分高亮 */
  query?: string
  onOpen: () => void
  /** v2.3.5：⋯ 不再在卡片内展开，改为在按钮旁弹出操作菜单；
      动作项与回收站分支都在 CardActionSheet 里，卡片只管"长什么样" */
  onOpenOps: (rect: { top: number; right: number; bottom: number; left: number }) => void
}

/** 相对时间：便签看的是"多久之前"，不是精确到秒 */
function relative(iso: string, lang: string) {
  const diff = Date.now() - new Date(iso).getTime()
  const min = Math.floor(diff / 60000)
  if (min < 1) return lang.startsWith('zh') ? '刚刚' : 'just now'
  if (min < 60) return lang.startsWith('zh') ? `${min} 分钟前` : `${min} min ago`
  const hr = Math.floor(min / 60)
  if (hr < 24) return lang.startsWith('zh') ? `${hr} 小时前` : `${hr} h ago`
  const day = Math.floor(hr / 24)
  if (day < 30) return lang.startsWith('zh') ? `${day} 天前` : `${day} d ago`
  return new Date(iso).toLocaleDateString(lang)
}

/**
 * 卡片缩略图（v2.2.5）
 * ------------------------------------------------------------------
 * 2.x 是通栏大图网格（1~4 张铺满卡片上半屏），带一条图的便签能吃掉半屏高度，
 * 一屏只看得到 2 张卡。3.0 收成 76×76 侧缩略图：图只做"这条有图"的信号，
 * 看大图仍然是点图直接开灯箱（不必进编辑器）。
 *
 * 灯箱必须 portal 到 body：卡片 hover 有阴影过渡、祖先带 transform 时，
 * 内部 fixed 元素会"相对卡片定位"而不是视口（实测踩过），灯箱就只盖住一张卡。
 */
function CardThumb({ images }: { images: NonNullable<Note['images']> }) {
  const [openAt, setOpenAt] = useState<number | null>(null)
  const n = images.length
  const cur = openAt ?? 0

  return (
    <>
      <div
        className="card-thumb"
        role="button"
        aria-label="查看图片"
        onClick={(e) => { e.stopPropagation(); setOpenAt(0) }}
      >
        <img
          src={images[0].thumbUrl || images[0].url}
          alt=""
          loading="lazy"
          decoding="async"
        />
        {n > 1 && <span className="card-thumb-more">+{n}</span>}
      </div>

      {openAt !== null && createPortal(
        <div
          className="lightbox"
          onClick={(e) => { e.stopPropagation(); setOpenAt(null) }}
          role="dialog"
          aria-modal="true"
        >
          <img src={images[cur].url} alt="" />
          {n > 1 && (
            <>
              <button
                className="lb-nav prev"
                onClick={(e) => { e.stopPropagation(); setOpenAt((cur - 1 + n) % n) }}
                aria-label="上一张"
              >‹</button>
              <button
                className="lb-nav next"
                onClick={(e) => { e.stopPropagation(); setOpenAt((cur + 1) % n) }}
                aria-label="下一张"
              >›</button>
            </>
          )}
          <button
            className="lightbox-close"
            onClick={(e) => { e.stopPropagation(); setOpenAt(null) }}
            aria-label="关闭"
          >✕</button>
        </div>,
        document.body,
      )}
    </>
  )
}

export default function NoteCard({ note, query = '', onOpen, onOpenOps }: Props) {
  const terms = splitTerms(query)
  const Hl = ({ text }: { text: string }) => (
    <>
      {segments(text, terms).map(([p, hit], i) =>
        hit ? <mark key={i} className="hl">{p}</mark> : <span key={i}>{p}</span>
      )}
    </>
  )
  const { t, i18n } = useTranslation()
  /* v2.2.7.1：真机反馈"第一次点不开、第二次才行"。
   * 根因是 iOS/WKWebView 的 300ms 双击缩放判定会吞掉单次 tap 的 click，
   * CSS 的 touch-action 关掉缩放识别只是第一道；这里再用 touchstart/touchend
   * 自己做一次 tap 判定兜底，并挡住随之而来的那次合成 click，避免开两次。
   * 位移 >10px（在滑列表）、按住 >700ms（长按选字）、点在底部操作区或缩略图上，都不算 tap。
   */
  const tapRef = useRef<{ x: number; y: number; t: number } | null>(null)
  const clickGuardRef = useRef(0)
  const open = () => {
    if (Date.now() < clickGuardRef.current) return
    onOpen()
  }
  /* v2.2.7.1：无标题便签（随手记来的）不再"把内容抬成标题"。
   * 真机上这么显示的毛病是——唯一那行被抬头吃掉，正文区只剩"暂无内容"，
   * 一段话被拆成"标题有字、内容没有"的自相矛盾画面。
   * 现在按纯文本便签来排：没有标题就不出标题行，内容整段落在正文区，
   * 分类色点缩成行内的小圆点放到正文行首（不然它独占一行，左边挂个孤零零的点）。
   */
  const rawText = (note.contentText || '').trim()
  const hasTitle = !!(note.title || '').trim()
  const bodyText = hasTitle ? (note.snippet || note.contentText || '') : rawText

  const badges = registry.badges.map(fn => { try { return fn(note) } catch { return null } }).filter(Boolean) as string[]
  const images = note.images || []

  return (
    <article
      className={`card color-${note.color} ${note.pinned ? 'pinned' : ''} ${images.length ? 'has-media' : ''}`}
      onClick={open}
      onTouchStart={(e) => {
        const p = e.touches[0]
        tapRef.current = p ? { x: p.clientX, y: p.clientY, t: Date.now() } : null
      }}
      onTouchEnd={(e) => {
        const s = tapRef.current
        tapRef.current = null
        if (!s) return
        if (Date.now() - s.t > 700) return
        const p = e.changedTouches[0]
        if (!p) return
        if (Math.abs(p.clientX - s.x) > 10 || Math.abs(p.clientY - s.y) > 10) return
        const el = e.target as HTMLElement
        if (el.closest('.card-ops-toggle') || el.closest('.card-thumb')) return
        e.preventDefault()
        clickGuardRef.current = Date.now() + 800
        onOpen()
      }}
      onTouchCancel={() => { tapRef.current = null }}
    >
      <div className="card-main">
        <div className="card-body">
          {/* 标题行：分类色点 + 标题 + 状态胶囊，一条基线上，不额外占行。
              颜色从"整卡淡底"改成 6px 圆点，是为了让 6 种分类和白底列表共存——
              满屏 pastel 底会把"列表"读成"色卡"，色点则只做检索线索。 */}
          {(hasTitle || note.pinned || badges.length > 0) && (
            <div className="card-head">
              {hasTitle && <span className={`card-dot c-${note.color || 'default'}`} aria-hidden />}
              {hasTitle && (
                <h3 className="card-title">
                  <Hl text={note.title} />
                </h3>
              )}
              {note.pinned && <span className="card-pill pin">{t('note.pin')}</span>}
              {badges.slice(0, 2).map((b, i) => <span key={i} className="card-pill">{b}</span>)}
            </div>
          )}

          {/* v2.1：空便签原来正文区一片空白，却照样留着分割线和时间，看着像没加载完 */}
          {bodyText ? (
            <p className={`card-text${hasTitle ? '' : ' no-title'}`}>
              {!hasTitle && (
                <span className={`card-dot inline c-${note.color || 'default'}`} aria-hidden />
              )}
              {hasTitle && note.snippet
                ? <Hl text={note.snippet} />
                : terms.length
                  ? <Hl text={bodyText.slice(0, 300)} />
                  : bodyText.slice(0, 300)}
            </p>
          ) : (
            <p className="card-text card-empty">{t('note.empty')}</p>
          )}

          {!!note.tags?.length && (
            <div className="card-tags">
              {note.tags.map(tag => <span key={tag} className="card-tag">#{tag}</span>)}
            </div>
          )}
        </div>

        {images.length > 0 && <CardThumb images={images} />}
      </div>

      {/* v2.2.7.1：以前整条 footer 都 stopPropagation，结果卡片下半截（时间那一行）
          点了没反应 —— 真机上被当成"第一次点不动、第二次才开"。现在只拦按钮本身。
          v2.3.5 起操作不再行内展开：⋯ 把按钮矩形交给 App，由 CardActionSheet 在按钮旁弹出小浮层
          （2.3.6 从"底部大抽屉"改成贴卡片的浮层，所以要量位置）。 */}
      <footer className="card-foot">
        <time className="card-time">{relative(note.updatedAt, i18n.language)}</time>
        <button
          className="card-ops-toggle"
          aria-label={t("更多操作")}
          aria-haspopup="menu"
          onClick={(e) => {
            e.stopPropagation()
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
            onOpenOps({ top: r.top, right: r.right, bottom: r.bottom, left: r.left })
          }}
        >⋯</button>
      </footer>
    </article>
  )
}
