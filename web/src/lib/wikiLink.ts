/**
 * 双链高亮（v0.14）
 * ------------------------------------------------------------------
 * 正文里 `[[标题]]` 在数据库里还是纯文本（导出、RSS、纯文本预览都不用改），
 * 只在编辑/view 状态下由 ProseMirror 的 Decoration 描一层样式，让它看起来像链接、能点。
 *
 * 为什么不用 mark 或 node 存进文档：
 *   1) 存成 mark 后，用户拿到的 HTML 里会多一层 span/a，导出到别处就脏了；
 *   2) 标题一改，存进文档的链接目标就错了，而纯文本 `[[新标题]]` 天然自洽。
 * Decoration 是"渲染层"的东西，不落盘，正好。
 */
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

const WIKI_RE = /\[\[([^\[\]\n]{1,120})\]\]/g

function build(doc: any): DecorationSet {
  const decos: Decoration[] = []
  doc.descendants((node: any, pos: number) => {
    if (!node.isText || !node.text) return
    for (const m of node.text.matchAll(WIKI_RE)) {
      const from = pos + (m.index ?? 0)
      decos.push(
        Decoration.inline(from, from + m[0].length, {
          class: 'wiki-link',
          'data-wiki': m[1].trim(),
        }),
      )
    }
  })
  return DecorationSet.create(doc, decos)
}

export type WikiLinkOptions = {
  /** 点中一条 [[标题]] 时回调，由外层决定怎么跳 */
  onOpen?: (title: string) => void
}

export const WikiLink = Extension.create<WikiLinkOptions>({
  name: 'wikiLink',
  addOptions() {
    return { onOpen: undefined }
  },
  addProseMirrorPlugins() {
    const onOpen = this.options.onOpen
    return [
      new Plugin({
        key: new PluginKey('wikiLink'),
        state: {
          init: (_, { doc }) => build(doc),
          apply: (tr, old) => (tr.docChanged ? build(tr.doc) : old),
        },
        props: {
          decorations(state) {
            return this.getState(state)
          },
          handleClick(_view, _pos, event) {
            const el = (event.target as HTMLElement | null)?.closest?.('.wiki-link') as HTMLElement | null
            if (!el) return false
            const title = el.getAttribute('data-wiki') || ''
            if (!title) return false
            event.preventDefault()
            onOpen?.(title)
            return true
          },
        },
      }),
    ]
  },
})
