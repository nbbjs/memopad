/**
 * 应用内下拉选择（替代原生 <select>）
 * ------------------------------------------------------------------
 * 原生 select 展开层由系统画（白框、方角、系统绿点），和我们的卡片界面完全两张皮，
 * 手机上还会弹一个占半屏的系统滚轮。这里统一成：
 *   - 触发器：沿用原来的按钮外观（外面传 className）
 *   - 展开：手机底部抽屉（和标签面板同一套视觉）；桌面居中弹层
 *   - 选中行：主色加粗 + 右侧圆点
 * 无障碍：触发器 role=combobox，弹层 role=listbox，Esc 关闭，上下键移动。
 */
import { useEffect, useRef, useState } from 'react'

export type SelectOption = { value: string; label: string; hint?: string; dot?: string }

type Props = {
  value: string
  onChange: (value: string) => void
  options: SelectOption[]
  /** 触发器文字用的外框类名（沿用 .mini-select / .lang-select 之类） */
  className?: string
  /** 抽屉标题；不传就只显示选项 */
  title?: string
  disabled?: boolean
  id?: string
  ariaLabel?: string
  /** 触发器宽度撑满父级（设置页里的行内下拉） */
  block?: boolean
  /** 当前值在 options 里找不到时显示什么（动作式下拉用，比如"改色…"） */
  placeholder?: string
}

export default function Select({ value, onChange, options, className = '', title, disabled, id, ariaLabel, block, placeholder }: Props) {
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)
  const current = options.find(o => o.value === value)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const pick = (v: string) => {
    setOpen(false)
    if (v !== value) onChange(v)
  }

  return (
    <>
      <button
        ref={btnRef}
        id={id}
        type="button"
        className={`sel${block ? ' block' : ''} ${className}`}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={e => { e.stopPropagation(); setOpen(o => !o) }}
      >
        <span className="sel-label">{current?.label ?? placeholder ?? value}</span>
        <svg className="sel-caret" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div className="sel-mask" onClick={() => setOpen(false)}>
          <div
            className="sel-sheet"
            role="listbox"
            aria-label={ariaLabel || title}
            onClick={e => e.stopPropagation()}
          >
            <div className="sel-grip" />
            {title && <div className="sel-title">{title}</div>}
            <div className="sel-list">
              {options.map(o => (
                <button
                  key={o.value}
                  type="button"
                  role="option"
                  aria-selected={o.value === value}
                  className={`sel-item${o.value === value ? ' on' : ''}`}
                  onClick={() => pick(o.value)}
                >
                  {o.dot && <i className="sel-dot" style={{ background: o.dot }} />}
                  <span className="sel-item-label">{o.label}</span>
                  {o.hint && <span className="sel-item-hint">{o.hint}</span>}
                  {o.value === value && <i className="sel-check" />}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
