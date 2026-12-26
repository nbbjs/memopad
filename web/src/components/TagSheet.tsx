/**
 * 标签面板（v2.0）
 * ------------------------------------------------------------------
 * 为什么手机端需要一个面板：标签只有一条横滚 chip 时，标签一多就"看不见全貌、
 * 找不到、也感受不到谁有内容"。面板是一次看全 + 带计数 + 多选交集。
 *
 * 为什么做成 bottom sheet：手机单手拇指够得到屏幕下半部，顶部横条够不到；
 * 桌面端同组件自动变成居中弹层（640 断点，见 v2.css）。
 *
 * 交互与横条完全一致：点一下加入交集，再点一下移出，多选是 AND。
 */
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import type { Tag } from '../plugin/types'

type Props = {
  open: boolean
  tags: Tag[]
  active: string[]
  /** 便签总条数，用于"全部"这一行 */
  total: number
  onToggle: (name: string) => void
  onClear: () => void
  onClose: () => void
}

export default function TagSheet({ open, tags, active, total, onToggle, onClear, onClose }: Props) {
  const { t } = useTranslation()
  // Esc 关闭：键盘用户不该被一个弹层困住
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const isOn = (name: string) => active.some(n => n.toLowerCase() === name.toLowerCase())

  return (
    <div className="tag-sheet-mask" onClick={onClose}>
      <div className="tag-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t("标签")}>
        <div className="tag-sheet-head">
          <span className="tag-sheet-title">{t(t("标签"))}</span>
          <button className="mini" onClick={onClose} aria-label={t("关闭")}>✕</button>
        </div>

        <div className="tag-sheet-body">
          <button className={`tag-sheet-item ${active.length === 0 ? 'on' : ''}`} onClick={onClear}>
            <span className="tsi-dot" style={{ background: 'var(--accent)' }} />
            全部便签
            <span className="tsi-count">{total}</span>
          </button>

          {tags.length === 0 && <div className="tag-sheet-empty">{t("还没有标签。在便签里加 #标签 就能在这里筛。")}</div>}

          {tags.map(tag => (
            <button
              key={tag.id}
              className={`tag-sheet-item ${isOn(tag.name) ? 'on' : ''}`}
              onClick={() => onToggle(tag.name)}
              aria-pressed={isOn(tag.name)}
            >
              <span className="tsi-dot" style={{ background: `var(--card-${tag.color && tag.color !== 'default' ? tag.color : 'blue'})` }} />
              #{tag.name}
              <span className="tsi-count">{tag.count}</span>
            </button>
          ))}
        </div>

        <div className="tag-sheet-foot">
          <button className="mini-btn" onClick={onClear} disabled={active.length === 0}>{t("清空筛选")}</button>
          <button className="primary-btn" style={{ marginLeft: 'auto' }} onClick={onClose}>{t("完成")}</button>
        </div>
      </div>
    </div>
  )
}
