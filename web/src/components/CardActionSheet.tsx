import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { Note } from '../plugin/types'
import { registry } from '../plugin/host'

/**
 * 单条便签的操作菜单（v2.3.5 做了抽屉，2.3.6 按用户示意图改成贴卡片的小浮层）
 * ------------------------------------------------------------------
 * 2.3.5 第一版是底部抽屉，用户实测"太大了"：抽屉 + 标题区 + 取消按钮 + 整页压暗，
 * 为了 4 个短按钮吃掉下半屏。现在按用户画的示意图改成从「⋯」旁探出的小浮层：
 *   - 宽 168、项高 42，只列动作，不写标题、不放取消按钮、不加暗色遮罩；
 *   - 位置跟着按钮走：默认右对齐、从按钮下方展开；底部放不下就翻到上方；
 *   - 透明遮罩只负责"点空白处关掉"，页面不压暗 —— 卡片始终看得见，
 *     所以不再需要"顶部显示是哪一条"那行防误删锚点（那是遮罩挡住卡片时的补救）。
 *
 * portal 到 body：卡片有 hover 阴影/transform 过渡，内部 fixed 会相对卡片定位（v2.2.5 踩过）。
 * 返回栈由 App 的 layered 统一压一层 'sheet'：安卓返回先关菜单，不会退出页面。
 */
export type CardAction = 'pin' | 'archive' | 'delete' | 'restore' | 'hard' | 'copy' | 'color'

const COLORS = ['default', 'yellow', 'green', 'blue', 'pink', 'purple', 'orange']

/** 按钮在视口里的位置，由 NoteCard 量好后传进来（组件自己查 DOM 会被列表刷新搞乱） */
export type AnchorRect = { top: number; right: number; bottom: number; left: number }

type Props = {
  note: Note
  view: 'all' | 'archived' | 'trash'
  anchor: AnchorRect
  onAction: (note: Note, action: CardAction, color?: string) => void
  onClose: () => void
}

export default function CardActionSheet({ note, view, anchor, onAction, onClose }: Props) {
  const { t } = useTranslation()
  const panelRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  // 先渲染再量尺寸，然后贴到按钮旁边（首帧透明，避免看到它从角落跳过来）
  useLayoutEffect(() => {
    const el = panelRef.current
    if (!el) return
    const GAP = 6
    const EDGE = 8
    const w = el.offsetWidth
    const h = el.offsetHeight
    let left = anchor.right - w
    left = Math.min(Math.max(EDGE, left), window.innerWidth - w - EDGE)
    let top = anchor.bottom + GAP
    if (top + h > window.innerHeight - EDGE) top = Math.max(EDGE, anchor.top - h - GAP)
    setPos({ top, left })
  }, [anchor])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    panelRef.current?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  /** 动作统一"先关菜单再执行"：菜单还盖着，用户也看不见列表的变化 */
  const run = (a: CardAction, color?: string) => { onClose(); onAction(note, a, color) }

  const body = view === 'trash'
    ? (
      <>
        <button className="sheet-item" onClick={() => run('restore')}>{t('note.restore')}</button>
        <button className="sheet-item danger" onClick={() => run('hard')}>{t('note.hardDelete')}</button>
      </>
    )
    : (
      <>
        <div className="sheet-swatches" role="group" aria-label={t('note.color')}>
          {COLORS.map(c => (
            <button
              key={c}
              className={`swatch sw-${c}${(note.color || 'default') === c ? ' on' : ''}`}
              aria-pressed={(note.color || 'default') === c}
              aria-label={`${t('note.color')} ${c}`}
              onClick={() => run('color', c)}
            />
          ))}
        </div>
        <button className="sheet-item" onClick={() => run('copy')}>{t('note.copy')}</button>
        <button className="sheet-item" onClick={() => run('pin')}>
          {note.pinned ? t('note.unpin') : t('note.pin')}
        </button>
        <button className="sheet-item" onClick={() => run('archive')}>{t('note.archive')}</button>
        {/* 插件注册项：内核不认识它们，只按顺序渲染并交出这条的 id */}
        {registry.cardCommands.map(cmd => (
          <button key={cmd.id} className="sheet-item" onClick={() => { onClose(); cmd.onClick(note.id) }}>
            {cmd.label}
          </button>
        ))}
        <button className="sheet-item danger" onClick={() => run('delete')}>{t('note.delete')}</button>
      </>
    )

  return createPortal(
    <div className="menu-mask" onClick={onClose}>
      <div
        className="card-sheet card-menu"
        role="menu"
        tabIndex={-1}
        ref={panelRef}
        style={pos ? { top: pos.top, left: pos.left } : { opacity: 0 }}
        onClick={e => e.stopPropagation()}
      >
        {body}
      </div>
    </div>,
    document.body,
  )
}
