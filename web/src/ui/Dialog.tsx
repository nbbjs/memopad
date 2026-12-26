/**
 * 应用内对话框（替代 window.confirm / window.prompt / 需要点确认的 alert）
 * ------------------------------------------------------------------
 * 设计取舍：
 *   - 命令式 Promise API（confirmDlg 返回 boolean），调用点改一行即可，
 *     不用把每个组件都改成"受控 dialog + 一堆 useState"。
 *   - 单个宿主 <DialogHost/> 挂在 App 根部，请求排队展示，绝不叠两层弹窗。
 *   - 手机宽度吃 calc(100vw - 48px)，桌面锁 320px：和预览稿一致。
 *   - 危险操作（删除/清空/撤销）用红色主按钮，普通确认用主色。
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

export type DialogKind = 'alert' | 'confirm' | 'prompt'

export type DialogOptions = {
  title?: string
  /** 正文，支持 \n 换行 */
  message: string
  okText?: string
  cancelText?: string
  /** 危险操作：主按钮变红 */
  danger?: boolean
  /** prompt 专用 */
  defaultValue?: string
  placeholder?: string
  /** prompt 校验：返回字符串表示不通过并给出原因；返回 null 表示通过 */
  validate?: (value: string) => string | null
}

type Request = DialogOptions & {
  id: number
  kind: DialogKind
  resolve: (value: any) => void
}

let seq = 0
let queue: Request[] = []
const listeners = new Set<(req: Request | null) => void>()

function publish() {
  const head = queue[0] || null
  listeners.forEach(fn => fn(head))
}

function open(kind: DialogKind, opts: DialogOptions): Promise<any> {
  return new Promise(resolve => {
    queue = [...queue, { ...opts, id: ++seq, kind, resolve }]
    publish()
  })
}

/** 只是告知：等用户点"知道了" */
export function alertDlg(opts: DialogOptions | string): Promise<void> {
  return open('alert', typeof opts === 'string' ? { message: opts } : opts)
}

/** 确认：true = 用户点了确认 */
export function confirmDlg(opts: DialogOptions | string): Promise<boolean> {
  return open('confirm', typeof opts === 'string' ? { message: opts } : opts)
}

/** 输入：返回字符串；用户取消返回 null。prompt 的 defaultValue 预填 */
export function promptDlg(opts: DialogOptions | string): Promise<string | null> {
  return open('prompt', typeof opts === 'string' ? { message: opts } : opts)
}

function finish(req: Request, value: any) {
  queue = queue.filter(r => r.id !== req.id)
  req.resolve(value)
  publish()
}

export function DialogHost() {
  const { t } = useTranslation()
  const [req, setReq] = useState<Request | null>(queue[0] || null)
  const [value, setValue] = useState('')
  const [err, setErr] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const okRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const fn = (r: Request | null) => setReq(r)
    listeners.add(fn)
    fn(queue[0] || null)
    return () => { listeners.delete(fn) }
  }, [])

  // 每个请求进来时重置输入态 + 聚焦
  useEffect(() => {
    if (!req) return
    setValue(req.defaultValue || '')
    setErr('')
    const timer = window.setTimeout(() => {
      if (req.kind === 'prompt') inputRef.current?.focus()
      else okRef.current?.focus()
    }, 60)
    return () => window.clearTimeout(timer)
  }, [req?.id])

  if (!req) return null

  const cancel = () => finish(req, req.kind === 'prompt' ? null : req.kind === 'confirm' ? false : undefined)
  const ok = () => {
    if (req.kind === 'prompt') {
      const bad = req.validate?.(value) || null
      if (bad) { setErr(bad); return }
      finish(req, value)
      return
    }
    finish(req, req.kind === 'confirm' ? true : undefined)
  }

  const title = req.title || (req.kind === 'confirm' ? t('ui.confirmTitle') : req.kind === 'prompt' ? t('ui.promptTitle') : t('ui.noticeTitle'))
  const okText = req.okText || (req.kind === 'alert' ? t('ui.ok') : t('ui.confirm'))
  const cancelText = req.cancelText || t('ui.cancel')

  return (
    <div className="dlg-mask" onClick={cancel}>
      <div
        className="dlg"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={e => e.stopPropagation()}
        onKeyDown={e => {
          if (e.key === 'Escape') { e.stopPropagation(); cancel() }
          if (e.key === 'Enter' && req.kind !== 'alert') { e.preventDefault(); ok() }
        }}
      >
        <h2 className="dlg-title">{title}</h2>
        <p className="dlg-msg">{req.message}</p>
        {req.kind === 'prompt' && (
          <>
            <input
              ref={inputRef}
              className={`dlg-input${err ? ' bad' : ''}`}
              value={value}
              placeholder={req.placeholder || ''}
              onChange={e => { setValue(e.target.value); setErr('') }}
            />
            {err && <p className="dlg-err">{err}</p>}
          </>
        )}
        <div className="dlg-actions">
          {req.kind !== 'alert' && (
            <button type="button" className="dlg-btn ghost" onClick={cancel}>{cancelText}</button>
          )}
          <button
            ref={okRef}
            type="button"
            className={`dlg-btn ${req.danger ? 'danger' : 'primary'}`}
            onClick={ok}
          >
            {okText}
          </button>
        </div>
      </div>
    </div>
  )
}
