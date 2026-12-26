/**
 * 标题折叠（v0.16）
 * ------------------------------------------------------------------
 * 长笔记最痛的是"翻"：一条两屏以上的便签，想跳到第三章得滑很久（大纲能跳，但不能收）。
 * 这里给每个 H2/H3 前面加一个小三角，点一下把它下面到下一个同级/更高级标题之间的内容收起来。
 *
 * 实现约束（都是踩过的坑）：
 *   1) **折叠状态不能存位置**。ProseMirror 的 pos 在每次编辑后都会漂移，存 pos 必然错位。
 *      所以用 `级别:标题文本#第几次出现` 当 key，正文怎么改都稳定。
 *   2) **不改文档**。折叠只是给块加一层 node decoration（class=folded, display:none），
 *      文档里什么都没变，保存/导出/搜索全都不受影响。
 *   3) 标题文本改了就自动展开——这是合理行为：内容都变了，收起状态没有意义。
 */
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import i18n from '../i18n'

const KEY = new PluginKey<FoldState>('memopadFold')

type FoldState = { folded: Set<string>; decos: DecorationSet }

export type FoldOptions = {
  /** 关掉时连三角都不渲染（不影响已经存下的正文） */
  enabled?: boolean
}

function buildDecos(doc: any, folded: Set<string>, enabled: boolean): DecorationSet {
  if (!enabled) return DecorationSet.empty
  const decos: Decoration[] = []
  const counter = new Map<string, number>()

  // 只处理顶层块：嵌套在引用/列表里的标题不参与折叠，规则简单才不容易出怪事
  let hidingBelow = 0 // >0 表示正在被折叠的标题级别
  doc.forEach((node: any, offset: number) => {
    if (node.type.name === 'heading') {
      const level = (node.attrs?.level as number) || 2
      // 遇到同级或更高级的标题，折叠区间结束
      if (hidingBelow && level <= hidingBelow) hidingBelow = 0

      const base = `${level}:${node.textContent || ''}`
      const n = (counter.get(base) || 0) + 1
      counter.set(base, n)
      const key = `${base}#${n}`

      if (!hidingBelow) {
        decos.push(
          Decoration.widget(
            offset + 1,
            // widget 工厂能拿到 view，所以监听器直接挂在元素上：
            // 比走 ProseMirror 的 handleClick 可靠——后者要靠坐标反算 pos，
            // widget 这种零宽节点在边界上容易被判成"点到了旁边"。
            (view: any) => {
              const el = document.createElement('span')
              el.className = 'fold-btn'
              el.setAttribute('data-fold', key)
              el.setAttribute('contenteditable', 'false')
              el.textContent = folded.has(key) ? '▸' : '▾'
              el.title = folded.has(key) ? i18n.t('展开') : i18n.t('收起')
              el.addEventListener('mousedown', (ev) => {
                // 不让编辑器把光标挪过来、也不触发选区丢失
                ev.preventDefault()
                ev.stopPropagation()
              })
              el.addEventListener('click', (ev) => {
                ev.preventDefault()
                ev.stopPropagation()
                view.dispatch(view.state.tr.setMeta(KEY, { key }))
              })
              return el
            },
            { side: -1, key: `fold-${key}-${folded.has(key) ? 1 : 0}` },
          ),
        )
        if (folded.has(key)) hidingBelow = level
      } else {
        // 藏在一个折叠区里的更深级标题，自身也要藏起来，否则会出现"只剩一个小节标题"的怪状态
        decos.push(Decoration.node(offset, offset + node.nodeSize, { class: 'folded' }))
      }
      return
    }
    if (hidingBelow) {
      decos.push(Decoration.node(offset, offset + node.nodeSize, { class: 'folded' }))
    }
  })
  return DecorationSet.create(doc, decos)
}

export const HeadingFold = Extension.create<FoldOptions>({
  name: 'headingFold',
  addOptions() {
    return { enabled: true }
  },
  addProseMirrorPlugins() {
    const enabled = this.options.enabled !== false
    return [
      new Plugin<FoldState>({
        key: KEY,
        state: {
          init: (_, { doc }) => ({ folded: new Set(), decos: buildDecos(doc, new Set(), enabled) }),
          apply: (tr, old, _oldState, newState) => {
            const meta = tr.getMeta(KEY) as { key: string } | undefined
            if (meta?.key) {
              const folded = new Set(old.folded)
              if (folded.has(meta.key)) folded.delete(meta.key)
              else folded.add(meta.key)
              return { folded, decos: buildDecos(newState.doc, folded, enabled) }
            }
            if (tr.docChanged) {
              // 只重算装饰，保留折叠集合
              return { folded: old.folded, decos: buildDecos(newState.doc, old.folded, enabled) }
            }
            return old
          },
        },
        props: {
          decorations(state) {
            return KEY.getState(state)?.decos ?? null
          },
        },
      }),
    ]
  },
})
