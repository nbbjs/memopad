/**
 * 插件 DOM 越界拦截（v1.2.0，B 方案）
 * ------------------------------------------------------------------
 * 背景：0.x 时代三个导入插件都是自己 `document.body.appendChild(fab)` +
 * 硬编码 `position:fixed`。结果 md-import 和 oppo-note-import 的按钮坐标一模一样，
 * 同时开就完全重叠；mi 和 oppo 还共用 `.mp-*` 类名，样式互相踩。
 * 这不是"插件作者不小心"，是**内核没有提供承载位**，插件只能去抢 body。
 *
 * 所以 1.2 做了两件事：
 *   1. 内核提供承载位（ctx.ui.mount / button / modal，见 host.ts）
 *   2. 这里的拦截层：**插件在插件作用域内往 body / head / documentElement 上挂东西，直接拒绝**
 *
 * 为什么能判断"是插件在挂"：
 *   · 内核调用插件的任何回调（activate、render、onClick）时都会 withPlugin(id, fn) 压栈，
 *     栈非空即为插件作用域；
 *   · 或者节点自己带 `data-plg-host="<id>"`（内核分配给它的容器）。
 *   两条任一命中就拦。
 *
 * 拒绝动作：记一条违规（能在界面上看到是哪个插件）+ console.error + 抛错。
 * 抛错是刻意的：静默失败比崩溃更难查，插件作者会在控制台第一时间看到。
 * 不抛的例外是 innerHTML/outerHTML 这种整体替换 —— 那会连带毁掉主程序 DOM，
 * 这里只记录不抛，避免页面直接崩在用户面前。
 *
 * 没有兼容开关：软件未发布，不做 `compat.globalDom` 之类的后门。旧插件一律改造。
 */

/** 内核分配给插件的容器根，插件的一切 DOM 都应该长在它下面 */
export const PLG_HOST = 'data-plg-host'

/** 被拦截的记录，设置页 / 扩展面板可以展示 */
export type DomViolation = {
  pluginId: string
  method: string
  target: string
  detail: string
  at: string
}
export const violations: DomViolation[] = []
const onViolationCbs = new Set<(v: DomViolation) => void>()
export function onViolation(fn: (v: DomViolation) => void) {
  onViolationCbs.add(fn)
  return () => { onViolationCbs.delete(fn) }
}

// ---------------- 插件作用域栈 ----------------
const stack: string[] = []
export function currentPluginId(): string | null {
  return stack.length ? stack[stack.length - 1] : null
}
/**
 * 在插件作用域内执行 fn。
 * 内核调用插件的每个入口都必须包一层，否则拦截层认不出"这是插件干的"。
 */
export function withPlugin<T>(id: string, fn: () => T): T {
  stack.push(id)
  try { return fn() } finally { stack.pop() }
}

// ---------------- 拦截 ----------------
const GUARDED_TARGETS: Array<() => Element | null> = [
  () => document.body,
  () => document.head,
  () => document.documentElement,
]

/** 原始方法（内核自己要往 head 塞 style 时用它，绕过自己的拦截） */
const originals = new WeakMap<Element, Record<string, Function>>()

function describe(node: unknown): string {
  if (node instanceof Element) {
    const cls = node.className && typeof node.className === 'string' ? '.' + node.className.trim().split(/\s+/).join('.') : ''
    return `<${node.tagName.toLowerCase()}${node.id ? '#' + node.id : ''}${cls}>`
  }
  if (node instanceof Text) return '#text'
  return String(node)
}

function record(pluginId: string, method: string, target: string, detail: string) {
  const v: DomViolation = { pluginId, method, target, detail, at: new Date().toISOString() }
  violations.push(v)
  if (violations.length > 50) violations.shift()
  console.error(
    `[plugin:${pluginId}] 越界 DOM 操作被拒绝：${method} → ${target}，节点 ${detail}\n` +
    `插件不要直接操作 body/head，用 api.ui.mount() / api.ui.button() / api.ui.modal() / api.ui.css()。`,
  )
  onViolationCbs.forEach((fn) => { try { fn(v) } catch { /* 忽略 */ } })
}

/** 这个节点是不是内核给该插件分配的宿主容器（挂它不算越界） */
function isOwnHost(node: unknown, pluginId: string): boolean {
  return node instanceof Element && node.getAttribute(PLG_HOST) === pluginId
}

function shouldBlock(node: unknown): string | null {
  const id = currentPluginId()
  if (!id) return null                       // 不是插件在操作
  if (isOwnHost(node, id)) return null       // 挂自己的宿主容器，放行
  return id
}

const MUTATORS = ['appendChild', 'insertBefore', 'replaceChild', 'append', 'prepend', 'before', 'after', 'replaceWith'] as const

let installed = false
export function installDomGuard() {
  if (installed) return
  installed = true

  for (const getTarget of GUARDED_TARGETS) {
    const target = getTarget()
    if (!target) continue
    const saved: Record<string, Function> = {}
    originals.set(target, saved)

    for (const name of MUTATORS) {
      const orig = (target as any)[name]
      if (typeof orig !== 'function') continue
      saved[name] = orig
      ;(target as any)[name] = function (...args: any[]) {
        // 被挂的节点里只要有"不属于本插件宿主"的，就整次拒绝
        for (const a of args) {
          const id = shouldBlock(a)
          if (id) {
            const where = target === document.body ? 'body' : target === document.head ? 'head' : 'html'
            record(id, name, where, describe(a))
            throw new Error(
              `[MemoPad] 插件 ${id} 不允许 ${name} 到 ${where}。请改用 api.ui.mount() / api.ui.modal() / api.ui.css()。`,
            )
          }
        }
        return orig.apply(this, args)
      }
    }

    // innerHTML / outerHTML：整体替换会毁掉主程序 DOM，只记录 + 拒绝（不抛，抛了页面当场白）
    for (const prop of ['innerHTML', 'outerHTML'] as const) {
      let proto = Object.getPrototypeOf(target)
      while (proto && !Object.getOwnPropertyDescriptor(proto, prop)) proto = Object.getPrototypeOf(proto)
      const desc = proto && Object.getOwnPropertyDescriptor(proto, prop)
      if (!desc || !desc.set) continue
      saved[prop] = desc.set
      Object.defineProperty(target, prop, {
        configurable: true,
        get: desc.get,
        set: (v: string) => {
          const id = currentPluginId()
          if (id) {
            record(id, prop, target === document.body ? 'body' : 'html', String(v).slice(0, 60))
            return
          }
          desc.set!.call(target, v)
        },
      })
    }
  }
  // 保险：万一插件在拦截前就 import 了 old reference，至少还有这条
  if (!(window as any).__mpDomGuard) (window as any).__mpDomGuard = true
}

/** 内核自己往 head 塞东西时用，绕过拦截（拦截只对插件作用域生效，这里额外兜一层） */
export function appendToHeadRaw(el: HTMLElement) {
  const saved = originals.get(document.head)
  const fn = saved?.appendChild
  if (fn) fn.call(document.head, el)
  else document.head.appendChild(el)
}
