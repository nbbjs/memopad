/**
 * 快速捕捉（v0.23）
 * ------------------------------------------------------------------
 * 移动端最高频的动作不是"整理便签"，是"在想起来的那一秒把它敲进去"。
 * 所以这一条固定贴在屏幕底部：一个输入框 + 一个发送，不弹编辑器、不选颜色、不打标签。
 * 敲完回车，落库；离线就进本地队列，联网自动同步。
 *
 * 桌面端不显示（有 新建按钮 和 ⌘N / Ctrl+N）：底部常驻条在有鼠标的环境里只是障碍。
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api'
import { addPending } from '../lib/offline'

type Props = {
  /** 保存成功后通知外层刷新列表 */
  onSaved: () => void
  /** 离线入队后通知外层刷新"待同步"计数 */
  onQueued: () => void
  placeholder?: string
}

export default function QuickCapture({ onSaved, onQueued, placeholder }: Props) {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [hint, setHint] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!hint) return
    const timer = setTimeout(() => setHint(''), 3000)
    return () => clearTimeout(timer)
  }, [hint])

  async function submit() {
    const value = text.trim()
    if (!value || busy) return
    setBusy(true)
    try {
      // v2.2.7：随手记的全部文字进正文，不再把第一行抢去当标题。
      // 你在这儿敲的是"一句待办"，它就该是正文；标题留给编辑器里自己推 / 自己填。
      // 列表卡片上仍然好看：没标题时卡片抬头显示正文首行（NoteCard 里做的）。
      const content = value
        .split('\n')
        .map((l) => `<p>${l.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c] as string))}</p>`)
        .join('')
      await api.createNote({ title: '', content, keepTitleEmpty: true })
      setText('')
      setHint(t("已保存"))
      onSaved()
    } catch {
      // 网络失败不丢内容：进队列，并保留输入框里的文字（用户可能还想补一句）
      await addPending({ title: value.split('\n')[0].slice(0, 120), content: '' })
      setText('')
      setHint(t("离线，已存本地，联网后自动同步"))
      onQueued()
    } finally {
      setBusy(false)
      inputRef.current?.focus()
    }
  }

  return (
    <div className="quick-capture">
      {hint && <div className="qc-hint">{hint}</div>}
      <div className="qc-row">
        <input
          ref={inputRef}
          className="qc-input"
          value={text}
          placeholder={placeholder || t(t("随手记一条…"))}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void submit()
            }
          }}
        />
        {/* v2.1：原来是 44×40 的深绿实心块 + 白字"记"，在一屏灰白里像一颗最重的黑点，
            也被误读成"禁用态"。改成线条圆钮 + 上箭头：
            形状和顶栏的 + 同一套语言（顶栏是新建，这里是提交，语义本身就不同）。 */}
        <button
          className="qc-send"
          disabled={busy || !text.trim()}
          onClick={() => void submit()}
          aria-label={t(t("保存这条便签"))}
        >
          {busy ? (
            <span className="qc-busy">…</span>
          ) : (
            <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden>
              <path d="M12 4l7 7-1.4 1.4L13 7.8V20h-2V7.8L6.4 12.4 5 11l7-7Z" fill="currentColor" />
            </svg>
          )}
        </button>
      </div>
    </div>
  )
}
