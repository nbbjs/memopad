/**
 * 前端插件主机（v1.2.0 增加 UI 承载能力）
 * ------------------------------------------------------------------
 * 插件 = 一个 ES module（ui.js），激活时拿到 api 对象注册能力。
 * 主程序只提供"槽位"，不关心插件内部做什么。
 *
 * 1.2 之前插件想放个自己的界面，只能 `document.body.appendChild()` 钉一个 fixed 浮层，
 * 于是三个导入插件的按钮全挤在右下角互相盖。1.2 起给你三个承载位：
 *
 *   api.ui.button({ id, label, onClick })   顶栏「扩展」面板里的一个入口
 *   api.ui.mount('panel'|'settings'|'page') 往槽位里挂一块界面，返回 { el, dispose }
 *   api.ui.modal({ title, render })         内核托管的弹窗（遮罩 / ESC / × 都归内核）
 *
 * 外加 api.ui.css(text) 注入样式，内核自动加 `[data-plg-host="<id>"]` 前缀，
 * 所以 `.mp-btn` 这种通用类名不会和别的插件打架。
 *
 * 插件作用域内的 body/head 越界操作会被 dom-guard.ts 直接拒绝并抛错。
 */
import i18n from '../i18n'
import { api } from '../api'
import { PREFIX, here } from '../lib/base'
import type { EditorHandle, ModalHandle, MountHandle, Note, PluginAPI, PluginManifest, SlotName, Surface, EntryOptions } from './types'
import { PLG_HOST, installDomGuard, withPlugin, appendToHeadRaw, onViolation, violations, type DomViolation } from './dom-guard'
import { scopeCss } from './css-scope'
// v2.3.5：插件要确认框就走内核的 DialogHost（Dialog 不 import host，无循环依赖）
import { confirmDlg } from '../ui/Dialog'

export { violations, onViolation, type DomViolation }

export type ToolbarButton = {
  id: string
  /** 字符串或 (note) => 字符串（v2.3.2） */
  label: string | ((note: Note | null) => string)
  icon?: string
  onClick: (ctx: EditorHandle) => void
  pluginId?: string
}

export type MenuCommand = {
  id: string
  label: string
  hint?: string
  run: (ctx: EditorHandle) => void
  pluginId?: string
}

/** 插件整页视图：插件拿到一个空 DOM 容器，自己会渲染什么就是什么 */
export type PluginPage = {
  id: string
  label: string
  icon?: string
  render: (el: HTMLElement, api: PluginAPI) => void
  pluginId?: string
}

/** 设置页里的插件分区 */
export type SettingsSection = {
  id: string
  label: string
  render: (el: HTMLElement, api: PluginAPI) => void
  pluginId?: string
}

/** 扩展面板里的一条入口（v1.2；v1.2.1 加 surface） */
export type ExtensionAction = {
  id: string
  label: string
  icon?: string
  hint?: string
  /** 承载面：内核据此决定开弹窗 / 开整页 / 塞进面板 */
  surface: Surface
  /** 弹窗宽度，只对 modal 有意义 */
  width?: number
  /** 内核建好容器后调它画界面 */
  render?: (host: HTMLElement) => void
  /** 旧式：插件自己控制一切 */
  onClick?: (host: HTMLElement) => void
  pluginId: string
  pluginName: string
}

/** 槽位里的挂载点（v1.2） */
export type MountedBlock = {
  slot: SlotName
  el: HTMLElement
  pluginId: string
  dispose: () => void
}

/** v2.2.7：便签卡片菜单里的一项。onClick 收到这条便签的 id */
export type CardCommand = {
  id: string
  label: string
  icon?: string
  pluginId?: string
  onClick: (noteId: string) => void
}

/** 打开某个插件整页（内核注入，插件用 api.ui.openPage(id) 调） */
let pageOpener: ((id: string) => void) | null = null
export function setPageOpener(fn: (id: string) => void) { pageOpener = fn }

export const registry = {
  pages: [] as PluginPage[],
  settings: [] as SettingsSection[],
  buttons: [] as ToolbarButton[],
  commands: [] as MenuCommand[],
  /** v2.2.7：插件往便签卡片右下角「⋯」菜单里加的按钮（如"加密"） */
  cardCommands: [] as CardCommand[],
  badges: [] as ((note: Note) => string | null)[],
  /** v1.2：顶栏「扩展」面板里的入口 */
  actions: [] as ExtensionAction[],
  /** v1.2：挂在各槽位上的插件界面 */
  mounts: [] as MountedBlock[],
  loaded: [] as string[],
  /** v1.2.1：插件 id → 显示名，整页标题右下角不再显示裸 id */
  names: {} as Record<string, string>,
}

const listeners = new Set<() => void>()
export function subscribePlugins(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
function emit() { listeners.forEach(fn => fn()) }

/** 编辑器句柄：由 Editor 组件挂载时注入，插件通过 api.editor 间接调用 */
let bridge: EditorHandle = {
  getNoteId: () => '',
  getHTML: () => '',
  insertHTML: () => {},
  insertText: () => {},
  focus: () => {},
}
export function bindEditor(handle: EditorHandle) { bridge = handle }
export function getEditorHandle() { return bridge }

/** 轻量 toast，主程序和插件共用 */
let toastImpl: (msg: string) => void = () => {}
export function bindToast(fn: (msg: string) => void) { toastImpl = fn }
export function toast(msg: string) { toastImpl(msg) }

/**
 * 插件翻译资源净化（2.3.9）
 * 只保留普通对象/数组 + 字符串/数字，键名里出现 __proto__ / constructor / prototype 直接丢弃。
 * 不做深度上限的话，恶意插件能塞一个很深的嵌套把内核拖慢，所以到第 3 层就截断。
 */
function sanitizeI18n(input: unknown, depth = 0): unknown {
  if (depth >= 3 || input === null || typeof input !== 'object') {
    return typeof input === 'string' || typeof input === 'number' ? input : ''
  }
  if (Array.isArray(input)) return input.map((v) => sanitizeI18n(v, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    out[k] = sanitizeI18n(v, depth + 1)
  }
  return out
}

// ---------------- 槽位登记 ----------------
/**
 * 槽位宿主由 React 侧（PluginLayer）在挂载时登记进来。
 * 插件可能在 React 还没挂时就 activate（loadPlugins 早于首帧），
 * 所以这里存的是"渲染函数"，宿主来了再补画一遍。
 */
type SlotHost = { el: HTMLElement; repaint: () => void }
const slotHosts = new Map<SlotName, SlotHost>()

/** 供 React 组件调用：登记某个槽位的真实 DOM，并把之前积压的挂载补画出来 */
export function bindSlot(slot: SlotName, el: HTMLElement | null): void {
  if (!el) { slotHosts.delete(slot); return }
  slotHosts.set(slot, { el, repaint: () => { for (const m of registry.mounts) if (m.slot === slot) el.appendChild(m.el) } })
  slotHosts.get(slot)!.repaint()
}

// ---------------- 弹窗托管 ----------------
/** 弹窗都挂在这一层里（由 PluginLayer 提供），插件碰不到 body */
let overlayRoot: HTMLElement | null = null
export function bindOverlay(el: HTMLElement | null) { overlayRoot = el }

function requireOverlay(): HTMLElement {
  if (!overlayRoot) throw new Error('[MemoPad] 弹窗层还没准备好，插件请在用户点击时再调 ui.modal()')
  return overlayRoot
}

/** v1.2.1：弹窗实现抽出来共用 —— 插件自己调 ui.modal() 和内核替入口开弹窗走同一套 */
export function openHostedModal(opts: {
  title: string
  width?: number
  pluginId: string
  pluginName: string
  render?: (m: ModalHandle) => void
}): ModalHandle {
    const root = requireOverlay()
    let closed = false

    const mask = document.createElement('div')
    mask.className = 'plg-modal-mask'
    mask.setAttribute(PLG_HOST, opts.pluginId)
    mask.setAttribute('data-plg-name', opts.pluginName)

    const box = document.createElement('div')
    box.className = 'plg-modal'
    if (opts.width) box.style.maxWidth = `${opts.width}px`

    const head = document.createElement('div')
    head.className = 'plg-modal-head'
    const titleEl = document.createElement('span')
    titleEl.textContent = opts.title
    const closeBtn = document.createElement('button')
    closeBtn.className = 'plg-modal-x'
    closeBtn.type = 'button'
    closeBtn.setAttribute('aria-label', '关闭')
    closeBtn.textContent = '×'
    head.append(titleEl, closeBtn)

    const body = document.createElement('div')
    body.className = 'plg-modal-body'

    box.append(head, body)
    mask.appendChild(box)
    root.appendChild(mask)

    const close = () => {
      if (closed) return
      closed = true
      document.removeEventListener('keydown', onKey)
      mask.remove()
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }

    closeBtn.onclick = close
    mask.onclick = (e) => { if (e.target === mask) close() }
    document.addEventListener('keydown', onKey)

    const handle: ModalHandle = {
      el: body,
      body,
      close,
      setTitle: (t) => { titleEl.textContent = t },
      closed: () => closed,
    }
    if (opts.render) opts.render(handle)
    return handle
  }

// ---------------- 整页视图桥（v1.2.1） ----------------
/**
 * 整页承载面的视图栈由 React 侧（PluginPageHost）实现，
 * 插件只调 pushView / back，返回按钮、层级、动画都归内核。
 */
export type PageBridge = {
  push: (build: (host: HTMLElement) => void, title?: string) => void
  back: () => void
  canBack: () => boolean
  close: () => void
}
let pageBridge: PageBridge | null = null
export function bindPageBridge(b: PageBridge | null) { pageBridge = b }

function requirePageBridge(): PageBridge {
  if (!pageBridge) throw new Error('[MemoPad] 当前不在整页视图里，pushView/back 只能在 surface="page" 的 render 内调用')
  return pageBridge
}

// ---------------- 插件加载 ----------------
/**
 * 已加载标记：多用户模式下首帧还没登录时拉插件列表必然 401，
 * 拿到列表之前不置位，登录后再调一次就能补上（登录页/正文是同一个 App 实例，不会重挂）。
 */
let pluginBooted = false

/** 登出或换账号时清空插件注册表，让下一个人进来重新加载自己的插件集 */
export function resetPlugins() {
  pluginBooted = false
  registry.actions.length = 0
  registry.pages.length = 0
  registry.loaded.length = 0
  apiCache.clear()
  emit()
}

/** 读取已启用插件并逐个激活；单个插件失败不影响其他插件 */
export async function loadPlugins() {
  if (pluginBooted) return
  // 拦截层必须在任何插件 activate 之前装好
  installDomGuard()

  let list: PluginManifest[] = []
  try {
    list = await api.listPlugins()
  } catch (err) {
    // 未登录时这里 401 是正常路径，别把它当错误刷屏
    console.warn('[plugin] 获取插件列表失败（未登录时属正常）:', err)
    return
  }
  pluginBooted = true

  for (const p of list) {
    if (!p.enabled || !p.hasUI || !p.uiUrl) continue
    try {
      const mod = await import(/* @vite-ignore */ p.uiUrl)
      const activate = (mod as any).activate ?? (mod as any).default?.activate ?? (mod as any).default
      if (typeof activate !== 'function') throw new Error('插件未导出 activate()')
      // 整个激活过程都在插件作用域里，越界 DOM 会被 dom-guard 拒绝
      const pluginApi = makeAPI(p)
      apiCache.set(p.id, pluginApi)
      await withPlugin(p.id, async () => { await activate(pluginApi) })
      registry.names[p.id] = p.name || p.id
      registry.loaded.push(p.id)
    } catch (err) {
      console.warn(`[plugin] ${p.id} 激活失败:`, err)
      // 被拦截导致的失败要让用户看见，否则只会觉得"这个插件莫名其妙不work"
      const msg = String((err as Error)?.message || err)
      if (msg.includes('不允许')) {
        toast(`${p.name || p.id} 启动失败：它直接改了页面结构，已被内核拦截（详见控制台）`)
      }
    }
  }
  emit()
}

// ---------------- API 组装 ----------------
/** 插件 id → 交给它的 api 对象。整页视图 / 设置分区渲染时要用同一份 */
const apiCache = new Map<string, PluginAPI>()
/** 取某个插件的 api（没激活过就返回 null），给 React 侧渲染插件页用 */
export function pluginDisplayName(id: string): string {
  return registry.names[id] || id
}
export function getPluginAPI(id: string | undefined): PluginAPI | null {
  return id ? apiCache.get(id) || null : null
}
function makeAPI(p: PluginManifest): PluginAPI {
  const prefix = `plugin:${p.id}:`
  const pluginName = p.name || p.id

  const el = (tag: string, cls?: string, text?: string) => {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    if (text != null) n.textContent = text
    return n
  }

  const css = (text: string) => {
    const id = `plg-css-${p.id}`
    let tag = document.getElementById(id) as HTMLStyleElement | null
    if (!tag) {
      tag = document.createElement('style')
      tag.id = id
      // css() 往往在插件 activate 里调用，此刻仍在插件作用域内，
      // 直接用 document.head.appendChild 会被自己的拦截层拒掉，所以走原始方法
      appendToHeadRaw(tag)
    }
    tag.textContent = scopeCss(text, p.id)
  }

  const mount = (slot: SlotName, render: (el: HTMLElement) => void): MountHandle => {
    const host = document.createElement('div')
    host.className = `plg-mount plg-mount-${slot}`
    host.setAttribute(PLG_HOST, p.id)
    host.setAttribute('data-plg-name', pluginName)
    // render 在插件作用域里执行，往自己的 host 里 append 是放行的
    withPlugin(p.id, () => render(host))

    const block: MountedBlock = {
      slot,
      el: host,
      pluginId: p.id,
      dispose: () => {
        host.remove()
        const i = registry.mounts.indexOf(block)
        if (i >= 0) registry.mounts.splice(i, 1)
        emit()
      },
    }
    registry.mounts.push(block)
    const sh = slotHosts.get(slot)
    if (sh) sh.el.appendChild(host)
    emit()
    return { el: host, dispose: block.dispose }
  }

  const modal = (opts: { title: string; width?: number; render?: (m: ModalHandle) => void }): ModalHandle =>
    openHostedModal({
      title: opts.title,
      width: opts.width,
      pluginId: p.id,
      pluginName,
      render: opts.render ? (h) => withPlugin(p.id, () => opts.render!(h)) : undefined,
    })

  return {
    id: p.id,
    version: p.version,
    settings: p.settings || {},

    /**
     * 站点地址（v2.3.0）
     * ----------------------------------------------------------------
     * 插件以前拿 `location.origin + '/x/blog/blog'` 拼对外地址，直连端口时是对的，
     * 走飞牛统一网关（/app/memopad/）就少了前缀 → 复制出来的地址一打开就 404。
     * 这里把"当前部署前缀"告诉插件：
     *   api.site.prefix   ''（端口直连）或 '/app/memopad'（网关）
     *   api.site.here(p)  p 前面补上前缀，规则与内核 here() 完全一致
     */
    site: {
      prefix: PREFIX,
      here: (path: string) => here(path),
    },

    t: (key, fallback) => i18n.t(`${p.id}.${key}`, { defaultValue: fallback ?? key }) as string,

    i18n: {
      add: (lng, resources) => {
        // 2.3.9：resources 是插件给的任意对象，而 addResourceBundle 是 deep 合并。
        // 直接塞进去，插件可以用 __proto__ / constructor 这类键去摸对象原型链。
        // 净化一层（递归到 3 层，非字符串值降级成空串）后再交给 i18next。
        i18n.addResourceBundle(lng, 'translation', { [p.id]: sanitizeI18n(resources) }, true, true)
      },
    },

    ui: {
      addToolbarButton: (btn) => { registry.buttons.push({ ...btn, pluginId: p.id }); emit() },
    /** v2.3.2：让内核重绘一次插件按钮（插件改了自己的状态就能立刻反映到工具栏） */
    rerender: () => emit(),
    notifyNotesChanged: () => {
      try { window.dispatchEvent(new Event('memopad:notes-changed')) } catch { /* 老浏览器忽略 */ }
    },
      /** v2.2.7：往便签卡片的「⋯」菜单里加一项（参数是 noteId，不用先打开编辑器） */
      addCardCommand: (cmd) => { registry.cardCommands.push({ ...cmd, pluginId: p.id }); emit() },
      /** v2.2.7：程序化打开某个插件整页 */
      openPage: (id: string) => { pageOpener?.(id) },
      addMenuCommand: (cmd) => { registry.commands.push({ ...cmd, pluginId: p.id }); emit() },
      addCardBadge: (fn) => { registry.badges.push(fn); emit() },
      /** 在顶栏加一个整页视图（导航站、博客预览、统计面板都用这个） */
      addPage: (page) => { registry.pages.push({ ...page, pluginId: p.id }); emit() },
      addSettingsSection: (section) => { registry.settings.push({ ...section, pluginId: p.id }); emit() },
      toast,
      confirm: (opts) => confirmDlg(opts),

      /**
       * v1.2 的老接口：只给一个 onClick，插件自己决定画什么。
       * 保留是为了不推翻已经改好的导入插件；新插件应该用 entry()。
       */
      button: (btn) => {
        registry.actions.push({
          ...btn,
          surface: 'modal',
          pluginId: p.id,
          pluginName,
          // 点击回调也包进插件作用域：插件在这里画界面时，越界操作照样被拦
          onClick: (host) => withPlugin(p.id, () => btn.onClick(host)),
        })
        emit()
      },

      /** v1.2.1：带承载面声明的入口 */
      entry: (opts: EntryOptions) => {
        registry.actions.push({
          id: opts.id,
          label: opts.label,
          icon: opts.icon,
          hint: opts.hint,
          width: opts.width,
          // 没写 surface 就当一次性动作处理，这是最多的场景
          surface: opts.surface || 'modal',
          render: opts.render
            ? (host) => withPlugin(p.id, () => opts.render!(host))
            : undefined,
          onClick: opts.onClick
            ? (host) => withPlugin(p.id, () => opts.onClick!(host))
            : undefined,
          pluginId: p.id,
          pluginName,
        })
        emit()
      },

      /** 整页视图里压一层 */
      pushView: (build, title) => {
        requirePageBridge().push((host) => withPlugin(p.id, () => build(host)), title)
      },

      /** 整页视图退回上一层 */
      back: () => requirePageBridge().back(),
      mount,
      modal,
      css,
      el,
    },

    editor: {
      getNoteId: () => bridge.getNoteId?.() || '',
      getHTML: () => bridge.getHTML(),
      insertHTML: (html) => bridge.insertHTML(html),
      insertText: (text) => bridge.insertText(text),
      focus: () => bridge.focus(),
    },

    notes: {
      list: () => api.listNotes(),
      create: (input) => api.createNote(input),
      update: (id, patch) => api.patchNote(id, patch),
    },

    storage: {
      get: <T,>(key: string) => {
        try { return JSON.parse(localStorage.getItem(prefix + key) || 'null') as T | null } catch { return null }
      },
      set: (key, value) => localStorage.setItem(prefix + key, JSON.stringify(value)),
      remove: (key) => localStorage.removeItem(prefix + key),
    },

    time: {
      now: () => new Date(),
      format: (date = new Date(), options = {}) =>
        new Intl.DateTimeFormat(i18n.language, options).format(new Date(date)),
    },

    http: { fetch: (url, init) => fetch(url, init) },

    call: async (method, args) => {
      const res = await api.callPlugin(p.id, method, args)
      if (!res.ok) throw new Error(res.error || '插件调用失败')
      return res.data
    },
  }
}
