/**
 * PluginPageHost —— 整页承载面（v1.2.1）
 *
 * 为什么要有它：
 * 弹窗适合"办完就关"的一次性动作；博客、文件盒、导航站这类是有层级的
 * 常驻内容，塞进弹窗就是套娃。这个组件给它们一块真正的整页，
 * 顺手把返回栈也接管了 —— 插件只管画内容，不用自己写 router。
 *
 * 视图栈语义：
 *   push(build, title) → 压一层，旧层保留（不销毁，返回时原样回来）
 *   back()             → 退一层；已在栈底就关掉整页
 *   物理返回 / ESC     → 同 back()
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { bindPageBridge, type ExtensionAction } from '../plugin/host'

type View = { title: string; build: (host: HTMLElement) => void; el?: HTMLElement }

export default function PluginPageHost({ entry, onClose }: { entry: ExtensionAction | null; onClose: () => void }) {
  const { t } = useTranslation()
  const stackRef = useRef<View[]>([])
  const [depth, setDepth] = useState(0)
  const [title, setTitle] = useState('')
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const layersRef = useRef<HTMLDivElement | null>(null)

  // 入口变化 = 换了一个插件，栈清空
  useEffect(() => {
    if (!entry) { stackRef.current = []; setDepth(0); return }
    stackRef.current = []
    const first: View = { title: entry.label, build: entry.render || (() => {}) }
    stackRef.current.push(first)
    setDepth(1)
    setTitle(first.title)
  }, [entry])

  // 栈变了就把当前层画出来（上一层留在 DOM 里，只是隐藏）
  useEffect(() => {
    const layers = layersRef.current
    if (!layers || !entry) return
    const view = stackRef.current[stackRef.current.length - 1]
    if (!view) return

    // 这一层已经画过就不重画（返回时原样留着，滚动位置也在）
    const idx = stackRef.current.indexOf(view)
    let layer = layers.querySelector<HTMLElement>(`[data-view="${idx}"]`)
    if (!layer) {
      layer = document.createElement('div')
      layer.className = 'plg-page-view'
      layer.setAttribute('data-view', String(idx))
      layer.setAttribute('data-plg-host', entry.pluginId)
      layers.appendChild(layer)
      view.el = layer
      try { view.build(layer) } catch (err) { console.error('[plugin] 整页渲染失败', entry.pluginId, err) }
    }
    // 只显示最上面这层
    for (const l of Array.from(layers.children) as HTMLElement[]) {
      l.style.display = l === layer ? '' : 'none'
    }
    bodyRef.current?.scrollTo({ top: 0 })
    setTitle(view.title)
  }, [depth, entry])

  /** 退一层：由按钮、ESC、插件的 api.ui.back() 三处共用 */
  const popView = () => {
    if (stackRef.current.length <= 1) { onClose(); return }
    stackRef.current.pop()
    layersRef.current?.querySelector(`[data-view="${stackRef.current.length}"]`)?.remove()
    setDepth(stackRef.current.length)
  }
  const popRef = useRef(popView)
  popRef.current = popView

  // 把 push/back 交给插件用
  useEffect(() => {
    if (!entry) { bindPageBridge(null); return }

    const push = (build: (host: HTMLElement) => void, t?: string) => {
      stackRef.current.push({ title: t || entry.label, build })
      setDepth(stackRef.current.length)
    }
    const back = () => popRef.current()

    bindPageBridge({
      push,
      back,
      canBack: () => stackRef.current.length > 0,
      close: onClose,
    })
    return () => bindPageBridge(null)
  }, [entry])

  // ESC / 安卓返回键
  useEffect(() => {
    if (!entry) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // 弹窗开着的时候让弹窗先关，别一下子退两层
      if (document.querySelector('.plg-modal-mask')) return
      popRef.current()
    }
    const onPop = (e: PopStateEvent) => { e.preventDefault?.(); onKey(new KeyboardEvent('keydown', { key: 'Escape' })) }
    document.addEventListener('keydown', onKey)
    window.addEventListener('popstate', onPop)
    return () => { document.removeEventListener('keydown', onKey); window.removeEventListener('popstate', onPop) }
  }, [entry])

  if (!entry) return null

  return (
    <div className="plg-page" role="dialog" aria-label={title}>
      <header className="plg-page-head">
        <button
          className="head-act"
          onClick={() => popRef.current()}
          aria-label={stackRef.current.length > 1 ? t("返回") : t("关闭")}
        >
          {stackRef.current.length > 1 ? '←' : '✕'}
        </button>
        <span className="plg-page-title">{title}</span>
        <span className="plg-page-from">{entry.pluginName}</span>
      </header>
      <div className="plg-page-body" ref={bodyRef}>
        <div ref={layersRef} className="plg-page-layers" />
      </div>
    </div>
  )
}
