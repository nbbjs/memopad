/**
 * 插件 DOM 宿主（v1.2.0）
 * ------------------------------------------------------------------
 * 这个组件只干四件事，全是"给插件腾地方"：
 *
 *   1. 提供三个槽位容器：panel（顶栏扩展面板里）、settings（设置抽屉里）、page（整页视图里）
 *      —— 插件通过 api.ui.mount(slot, render) 把界面挂进来，不碰 body。
 *   2. 提供弹窗层 #plg-overlay —— api.ui.modal() 的 mask 都挂这儿。
 *   3. 顶栏「扩展」按钮和它展开的面板 —— 列出所有插件用 api.ui.button() 注册的入口。
 *   4. 越界拦截的可见反馈 —— 有插件撞拦截层时，面板里直接显示"被拦了几次"，不用去翻控制台。
 *
 * 为什么用一个 React 组件而不是内核直接 createElement：
 * React 管着 body 的其它部分，插件节点如果散落在 body 上，切视图 / 卸载时没人收尾。
 * 集中在这一层，卸载即清空。
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import ExtIcon from '../ui/ExtIcon'
import { registry, subscribePlugins, bindSlot, bindOverlay, openHostedModal, violations, onViolation, type DomViolation, type ExtensionAction } from '../plugin/host'

type Props = {
  /** 扩展面板是否打开（由 App 控制，方便和其它弹层互斥） */
  open: boolean
  onClose: () => void
  /** surface='page' 的入口交给 App 渲染整页（v1.2.1） */
  onOpenPage: (entry: ExtensionAction) => void
  /** 插件注册的整页（addPage）。小屏时顶栏塞不下，收到这里来（v1.3） */
  pages: { id: string; label: string; icon?: string }[]
  onOpenPageId: (id: string) => void
  /** v2.2.6：首页那行页签删掉后，归档/回收站挪到这里当二级入口 */
  currentView: 'all' | 'archived' | 'trash'
  onOpenView: (v: 'archived' | 'trash') => void
}

export default function PluginLayer({ open, onClose, onOpenPage, pages, onOpenPageId, currentView, onOpenView }: Props) {
  const { t } = useTranslation()
  const [, force] = useState(0)
  const panelSlot = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const [bad, setBad] = useState<DomViolation[]>([])

  // 插件注册表变化时重渲染（插件可能在任意时刻 addButton）
  useEffect(() => subscribePlugins(() => force((n) => n + 1)), [])
  useEffect(() => onViolation((v) => setBad((list) => [...list.slice(-4), v])), [])

  // 弹窗层：常驻，挂载一次即可
  useEffect(() => {
    bindOverlay(overlayRef.current)
    return () => bindOverlay(null)
  }, [])

  // 面板槽位：面板是条件渲染的，ref 只在 open 时才有值，
  // 所以这里必须跟 open 走 —— 否则插件 mount('panel') 的块永远补画不出来。
  useEffect(() => {
    if (!open) return
    bindSlot('panel', panelSlot.current)
    return () => bindSlot('panel', null)
  }, [open])

  const actions = registry.actions
  const blocked = violations.length
  const recent = bad.length ? bad : violations.slice(-3)

  return (
    <>
      {/* 弹窗层：永远在，空的时候不占位 */}
      <div id="plg-overlay" ref={overlayRef} className="plg-overlay" aria-live="polite" />

      {open && (
        <div className="ext-mask" onClick={onClose}>
          <div className="ext-panel" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={t("扩展")}>
            <header className="ext-head">
              <span>{t(t("扩展"))}</span>
              <button className="head-act" onClick={onClose} aria-label={t(t("关闭"))}>✕</button>
            </header>

            <div className="ext-body">
              {/* v2.2.6：归档 / 回收站。首页那行页签删掉以后，它们住在这里；
                  当前正停在哪一个上面时给个"· 当前"的标记，省得点进去才发现。 */}
              <div className="ext-pages">
                <div className="ext-pages-h">{t(t("便签"))}</div>
                <div className="ext-pages-row">
                  <button className="ext-page" onClick={() => onOpenView('archived')}>
                    <ExtIcon name="🗂" />
                    归档{currentView === 'archived' ? t(" · 当前") : ''}
                  </button>
                  <button className="ext-page" onClick={() => onOpenView('trash')}>
                    <ExtIcon name="🗑" />
                    回收站{currentView === 'trash' ? t(" · 当前") : ''}
                  </button>
                </div>
              </div>

              {pages.length > 0 && (
                <div className="ext-pages">
                  <div className="ext-pages-h">{t(t("插件的整页"))}</div>
                  <div className="ext-pages-row">
                    {pages.map((pg) => (
                      <button key={pg.id} className="ext-page" onClick={() => { onClose(); onOpenPageId(pg.id) }}>
                        <ExtIcon name={pg.icon || pg.label.slice(0, 1)} />
                        {pg.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {actions.length === 0 && pages.length === 0 && (
                <p className="ext-empty">
                  {t(t("还没有插件在自己的界面上登记入口。"))}
                  <br />
                  插件用 <code>api.ui.button()</code> 注册后就会出现在这里——而不是自己去抢屏幕右下角。
                </p>
              )}

              {actions.length > 0 && (
                <div className="ext-actions">
                  {actions.map((a) => (
                    <button
                      key={`${a.pluginId}:${a.id}`}
                      className="ext-action"
                      onClick={() => {
                        // 按承载面分发（v1.2.1）：
                        //   page  → 关面板，交给 App 开整页（内容和返回栈归内核）
                        //   modal → 内核替它开弹窗，插件只管画正文
                        //   其余  → 画进本面板里那块容器（slot 语义）
                        if (a.surface === 'page') { onClose(); onOpenPage(a); return }
                        if (a.surface === 'modal' && a.render && !a.onClick) {
                          try {
                            openHostedModal({
                              title: a.label,
                              width: a.width,
                              pluginId: a.pluginId,
                              pluginName: a.pluginName,
                              render: (m) => a.render!(m.body),
                            })
                          } catch (err) { console.error('[plugin] 弹窗打开失败', a.pluginId, err) }
                          return
                        }
                        const host = document.getElementById(`ext-host-${a.pluginId}-${a.id}`)
                        if (!host) return
                        host.replaceChildren()
                        try { a.onClick?.(host) } catch (err) { console.error('[plugin] 入口执行失败', a.pluginId, err) }
                      }}
                    >
                      <span className="ext-action-icon"><ExtIcon name={a.icon || a.label.slice(0, 1)} size={19} /></span>
                      <span className="ext-action-text">
                        <span className="ext-action-label">{a.label}</span>
                        <span className="ext-action-from">{a.pluginName}{a.hint ? ' · ' + a.hint : ''}</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {/* 每个入口对应一块内核分配的容器，插件往里画自己的界面 */}
              {actions.map((a) => (
                <div
                  key={`host-${a.pluginId}-${a.id}`}
                  id={`ext-host-${a.pluginId}-${a.id}`}
                  className="ext-host"
                  data-plg-host={a.pluginId}
                />
              ))}

              {/* 插件通过 mount('panel') 挂的块 */}
              <div ref={panelSlot} className="ext-slot" />

              {blocked > 0 && (
                <div className="ext-blocked">
                  <b>{t("有插件试图直接改页面结构，已被拦截")}</b>
                  <p>
                    共 {blocked} 次。新版内核只允许插件用 <code>api.ui.mount/button/modal</code> 挂界面，
                    这样多个插件同时开也不会互相遮挡。下面是最近几条：
                  </p>
                  <ul>
                    {recent.map((v, i) => (
                      <li key={i}>
                        <code>{v.pluginId}</code> · {v.method} → {v.target}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
