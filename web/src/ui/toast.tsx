/**
 * 应用内提示条（替代 window.alert）
 * ------------------------------------------------------------------
 * 为什么不直接用 alert：原生 alert 会打断操作、样式由系统决定，和 2.0 的浅色卡片界面完全两张皮。
 * 这里是"说一句话就走"的场景：保存成功、复制成功、失败原因。
 * 需要用户点确认的（删除、清空、恢复）走 ui/Dialog。
 *
 * 用法：toast('已保存')；toast(err.message, 'error')
 * 命令式 API 而不是 Context，是因为调用点散在 30 多处、很多在事件回调里，
 * 走 Context 得层层传 provider，收益为零（附录：插件 API 的 toast() 也复用这里）。
 */
import { useEffect, useState } from 'react'

export type ToastType = 'info' | 'success' | 'error'

type ToastItem = { id: number; text: string; type: ToastType }

let seq = 0
let items: ToastItem[] = []
const listeners = new Set<(list: ToastItem[]) => void>()

/** 最多同时挂 3 条：出现第 4 条时挤掉最老的，避免连点复制糊一屏 */
const MAX = 3
const DURATION = 2600

function emit() {
  const snapshot = items
  listeners.forEach(fn => fn(snapshot))
}

export function toast(text: string, type: ToastType = 'info') {
  const id = ++seq
  items = [...items, { id, text, type }]
  if (items.length > MAX) items = items.slice(items.length - MAX)
  emit()
  window.setTimeout(() => {
    items = items.filter(i => i.id !== id)
    emit()
  }, DURATION)
}

/** 清空（测试用；也让"退出登录"这类场景能一键消掉残留提示） */
export function clearToasts() {
  items = []
  emit()
}

export function ToastHost() {
  const [list, setList] = useState<ToastItem[]>(items)
  useEffect(() => {
    const fn = (l: ToastItem[]) => setList(l)
    listeners.add(fn)
    fn(items)
    return () => { listeners.delete(fn) }
  }, [])
  if (!list.length) return null
  return (
    <div className="toast-host" role="status" aria-live="polite">
      {list.map(t => (
        <div key={t.id} className={`toast toast-${t.type}`}>{t.text}</div>
      ))}
    </div>
  )
}
