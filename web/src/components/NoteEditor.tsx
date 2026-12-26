import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import Image from '@tiptap/extension-image'
import Placeholder from '@tiptap/extension-placeholder'
import Table from '@tiptap/extension-table'
import TableRow from '@tiptap/extension-table-row'
import TableCell from '@tiptap/extension-table-cell'
import TableHeader from '@tiptap/extension-table-header'
import { useTranslation } from 'react-i18next'
import { promptDlg } from '../ui/Dialog'
import { api } from '../api'
import type { Note } from '../plugin/types'
import { bindEditor, getEditorHandle, registry, subscribePlugins } from '../plugin/host'
import { shrinkImage } from '../lib/image'
import { WikiLink } from '../lib/wikiLink'
import { HeadingFold } from '../lib/fold'
import { looksLikeMarkdown, markdownToHtml } from '../lib/mdPaste'

type Props = {
  note: Note
  onSaved: (note: Note) => void
  /** v2.2.6：关闭时告诉外层「这条是不是还全空」，外层据此决定要不要丢弃刚建的空便签 */
  onClose: (empty?: boolean) => void
  /** 分享（v0.9）：交给 App 去做，因为要复用 toast 和分享列表 */
  onShare?: (note: Note) => void
  /** 开关（v0.12）：图片压缩、大纲都由它控制 */
  flags?: Record<string, boolean>
  /** 双链（v0.14）：点了正文里的 [[标题]]，交给 App 去找对应便签 */
  onOpenTitle?: (title: string) => void
}

export default function NoteEditor({ note, onSaved, onClose, onShare, flags = {}, onOpenTitle }: Props) {
  const { t } = useTranslation()
  const [title, setTitle] = useState(note.title)
  const [saved, setSaved] = useState(true)
  // v1.0：自动保存失败必须让用户看见。以前只 console.error，
  // 用户看着"已自动保存"以为存上了，其实一个字都没进库。
  const [saveFail, setSaveFail] = useState('')
  /**
   * 冲突（v1.5.0）：这条便签在别的设备/标签页被改过了。
   * 存住服务端那一版，等用户决定留谁 —— 绝不静默覆盖，也不自动重试（会打成死循环）。
   */
  const [conflict, setConflict] = useState<Note | null>(null)
  const [showDiff, setShowDiff] = useState(false)
  /** 我这次编辑是基于哪一版的 updatedAt；保存成功后跟着服务端推进 */
  const baseRef = useRef(note.updatedAt)
  const [menuOpen, setMenuOpen] = useState(false)
  /**
   * v2.2.3：菜单改到 document.body（portal）+ fixed 定位。
   * 原先它挂在 .editor-toolbar 里的 .menu-wrap 下，而手机端工具栏为了"横滚不换行"
   * 设了 overflow-x:auto / overflow-y:hidden —— 绝对定位的子元素被这个容器裁掉，
   * 点「插入 ▾」只能看见一条被切碎的边（截图里那块就是它）。
   * 用 fixed + portal 就彻底离开了裁剪上下文；顺带在下方空间不够时自动往上弹。
   */
  const [menuPos, setMenuPos] = useState<{ top?: number; bottom?: number; right: number } | null>(null)
  const menuBtnRef = useRef<HTMLButtonElement>(null)
  // 双链（v0.14）：反链随保存刷新——别人引用了这条，应该实时看到
  const [links, setLinks] = useState<{ out: Array<{ id: string; title: string }>; back: Array<{ id: string; title: string }> }>({ out: [], back: [] })
  // 标签（v0.5）：本地即时显示，保存仍走 queue 防抖
  const [tags, setTags] = useState<string[]>(note.tags || [])
  const [tagInput, setTagInput] = useState('')
  // 大纲（v0.12）：点按钮时现算一次，避免每敲一个字就遍历 DOM
  const [outline, setOutline] = useState<Array<{ level: number; text: string; pos: number }> | null>(null)
  // 插件注册变化时重渲染（插件可能是异步激活的）
  const [, force] = useState(0)
  useEffect(() => subscribePlugins(() => force(n => n + 1)), [])

  const pending = useRef<Partial<Note>>({})
  const timer = useRef<number | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const flush = useCallback(async () => {
    const patch = pending.current
    pending.current = {}
    if (Object.keys(patch).length === 0) return
    // 带上"我基于哪一版改的"，服务端据此判断有没有被别人插队
    const body = { ...patch, baseUpdatedAt: baseRef.current } as Partial<Note> & { baseUpdatedAt: string }
    try {
      const next = await api.patchNote(note.id, body)
      baseRef.current = next.updatedAt
      onSaved(next)
      setSaved(true)
      setSaveFail('')
      // 正文变了，出链/反链可能都变了，顺手刷一次
      if (patch.content !== undefined) void refreshLinks()
    } catch (err) {
      const e = err as Error & { conflict?: boolean; server?: Note }
      if (e.conflict) {
        // 冲突不能自动重试：再发一次还是会 409，而且会把用户的改动反复顶上去
        pending.current = { ...patch, ...pending.current }
        setConflict(e.server || null)
        setSaved(false)
        return
      }
      console.error(err)
      // 把这次要写的内容放回队列，别丢；稍后重试一次
      pending.current = { ...patch, ...pending.current }
      setSaveFail(t("保存失败，内容还在这页上；网络恢复后会自动重试"))
      setSaved(false)
      if (timer.current) window.clearTimeout(timer.current)
      timer.current = window.setTimeout(flush, 4000)
    }
  }, [note.id, onSaved])

  /** 双链（v0.14）：拉出链/反链 */
  const refreshLinks = useCallback(async () => {
    try {
      const r = await api.getLinks(note.id)
      setLinks(r)
    } catch {
      /* 老服务端没有这个接口时静默跳过 */
    }
  }, [note.id])

  useEffect(() => { void refreshLinks() }, [refreshLinks, note.id])

  const queue = useCallback((patch: Partial<Note>) => {
    pending.current = { ...pending.current, ...patch }
    setSaved(false)
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(flush, 600)
  }, [flush])

  const commitTags = useCallback((next: string[]) => {
    setTags(next)
    queue({ tags: next } as Partial<Note>)
  }, [queue])

  const addTag = useCallback((raw: string) => {
    const name = raw.replace(/[,，]/g, '').trim().slice(0, 24)
    if (!name) return
    setTagInput('')
    if (tags.some(t => t.toLowerCase() === name.toLowerCase())) return
    commitTags([...tags, name])
  }, [tags, commitTags])

  const removeTag = useCallback((name: string) => {
    commitTags(tags.filter(t => t !== name))
  }, [tags, commitTags])

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [2, 3] } }),
      // 双链：只做渲染层高亮与点击，不往文档里塞任何东西
      WikiLink.configure({ onOpen: (title) => onOpenTitle?.(title) }),
      // 标题折叠（v0.16）：同样只在渲染层，正文一个字符都不动
      HeadingFold.configure({ enabled: flags.headingFold !== false }),
      TaskList,
      TaskItem.configure({ nested: true }),
      // 图片（v0.16）：懒加载，长笔记不必等所有图下完才能滚
      Image.configure(
        flags.lazyMedia === false ? {} : { HTMLAttributes: { loading: 'lazy', decoding: 'async' } },
      ),
      Placeholder.configure({ placeholder: t('editor.placeholder') }),
      // 表格（v0.19）：resizable 让列宽能拖，但 TableCell 自己处理 colwidth
      ...(flags.table === false ? [] : [
        Table.configure({ resizable: true, lastColumnResizable: false }),
        TableRow, TableHeader, TableCell,
      ]),
    ],
    content: note.content,
    editorProps: {
      attributes: {
        class: flags.lazyMedia === false ? 'editor-body' : 'editor-body lazy-render',
      },
      // 粘贴图片直接上传，符合便签"随手贴图"的习惯
      handlePaste: (_view, event) => {
        const file = Array.from(event.clipboardData?.files || []).find(f => f.type.startsWith('image/'))
        if (file) {
          void uploadAndInsert(file)
          return true
        }
        // Markdown 粘贴（v0.19）：只在剪贴板没有 HTML、且文本像 Markdown 时才接管。
        // 有 HTML 就让浏览器自己粘——那是原文格式，比我们猜的准。
        if (flags.pasteMarkdown === false) return false
        const cd = event.clipboardData
        if (!cd) return false
        if (cd.getData('text/html')) return false
        const text = cd.getData('text/plain') || ''
        if (text.length > 200 * 1024) return false     // 太大别在粘贴时卡住
        if (!looksLikeMarkdown(text)) return false
        event.preventDefault()
        const html = markdownToHtml(text)
        editor?.chain().focus().insertContent(html).run()
        return true
      },
      handleDrop: (_view, event) => {
        const file = Array.from((event as DragEvent).dataTransfer?.files || []).find(f => f.type.startsWith('image/'))
        if (!file) return false
        event.preventDefault()
        void uploadAndInsert(file)
        return true
      },
    },
    onUpdate: ({ editor }) => queue({ content: editor.getHTML() }),
  })

  /** 冲突决策①：以我为准 —— 把基准推到服务端当前版本再发一次 */
  const keepMine = useCallback(async () => {
    if (!conflict) return
    baseRef.current = conflict.updatedAt
    setConflict(null)
    setSaved(false)
    void flush()
  }, [conflict, flush])

  /** 冲突决策②：以服务器为准 —— 丢弃本地未保存的改动，把正文换回来 */
  const takeServer = useCallback((server: Note) => {
    pending.current = {}
    if (timer.current) window.clearTimeout(timer.current)
    baseRef.current = server.updatedAt
    setTitle(server.title)
    setTags(server.tags || [])
    editor?.commands.setContent(server.content || '')
    setConflict(null)
    setSaved(true)
    setSaveFail('')
    onSaved(server)
  }, [editor, onSaved])

  // 编辑器句柄注入给插件系统
  useEffect(() => {
    if (!editor) return
    bindEditor({
      getHTML: () => editor.getHTML(),
      insertHTML: (html) => { editor.chain().focus().insertContent(html).run() },
      insertText: (text) => { editor.chain().focus().insertContent(text).run() },
      focus: () => { editor.commands.focus() },
      // 插件要知道自己正操作哪条便签（发布文章、加书签都得用）
      getNoteId: () => note.id,
    })
  }, [editor, note.id])

  // 关闭前把没落盘的改动刷掉，避免丢字
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); void flush() }, [flush])

  /** 从编辑器文档里抽 H2/H3，给"大纲"面板用；pos 用来定位滚动 */
  function buildOutline() {
    if (!editor) return []
    const items: Array<{ level: number; text: string; pos: number }> = []
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'heading') {
        items.push({ level: node.attrs.level || 2, text: node.textContent || t("（空标题）"), pos })
      }
    })
    return items
  }

  async function uploadAndInsert(file: File) {
    try {
      // v0.12：默认先压一遍再传；关掉开关就原图直传（有人就是要存原图）
      const payload = flags.imageShrink ? await shrinkImage(file) : file
      const { url } = await api.uploadImage(note.id, payload)
      editor?.chain().focus().setImage({ src: url }).run()
    } catch (err) {
      console.error(t("图片上传失败"), err)
    }
  }

  /** 打开插入菜单：按按钮实际位置算 fixed 坐标，下方放不下就往上弹（手机上工具栏贴上半屏） */
  const toggleMenu = () => {
    if (menuOpen) { setMenuOpen(false); return }
    const r = menuBtnRef.current?.getBoundingClientRect()
    if (!r) { setMenuOpen(true); return }
    const right = Math.max(8, window.innerWidth - r.right)
    const below = window.innerHeight - r.bottom
    const MENU_H = 300
    setMenuPos(below < MENU_H && r.top > below
      ? { bottom: window.innerHeight - r.top + 6, right }
      : { top: r.bottom + 6, right })
    setMenuOpen(true)
  }
  // 滚动/旋转时坐标会失效，直接关掉比让菜单悬在错的地方好
  useEffect(() => {
    if (!menuOpen) return
    const close = () => setMenuOpen(false)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [menuOpen])

  const insertCommands = registry.commands

  return (
    <aside className="editor-panel" role="dialog" aria-label={t('action.new')}>
      <header className="editor-head">
        <input
          className="title-input"
          value={title}
          placeholder={t('note.untitled')}
          onChange={(e) => { setTitle(e.target.value); queue({ title: e.target.value }) }}
        />
        <span className={`save-state ${saved ? 'ok' : ''}`}>
          {saveFail ? saveFail : saved ? t('action.save') : '…'}
        </span>
        {onShare && (
          <button className="ed-act" onClick={() => onShare(note)} title={t("生成只读分享链接")}>
            <svg viewBox="0 0 24 24" width="19" height="19"><path d="M14 3v2h3.6l-8.3 8.3 1.4 1.4L19 6.4V10h2V3h-7ZM5 5h5V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5h-2v5H5V5Z" fill="currentColor"/></svg>
          </button>
        )}
        <button className="ed-act" onClick={() => {
          // v2.2.6：标题、正文、标签都空才算空（只打了一个标签的便签不该被删）
          const empty = !title.trim() && !(editor?.getText() || '').trim() && tags.length === 0
          onClose(empty)
        }} title={t('action.close')}>
          <svg viewBox="0 0 24 24" width="20" height="20"><path d="M6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12 19 6.4 17.6 5 12 10.6 6.4 5Z" fill="currentColor"/></svg>
        </button>
      </header>

      {conflict && (
        <div className="conflict-bar" role="alert">
          <div className="cf-head">
            <span className="cf-dot" aria-hidden />
            <b>{t("这条在别处被改过了")}</b>
            <span className="cf-when">{new Date(conflict.updatedAt).toLocaleString()}</span>
          </div>
          <p className="cf-tip">
            你这边的改动还在，没有丢。选一个：
          </p>
          <div className="cf-acts">
            <button className="cf-btn primary" onClick={() => void keepMine()}>{t("以我为准")}</button>
            <button className="cf-btn" onClick={() => takeServer(conflict)}>{t("用服务器版本")}</button>
            <button className="cf-btn ghost" onClick={() => setShowDiff(v => !v)}>
              {showDiff ? t("收起对比") : t("看看差在哪")}
            </button>
          </div>
          {showDiff && (
            <div className="cf-diff">
              <div className="cf-col">
                <div className="cf-col-h">{t("我这边的正文")}</div>
                <pre>{(editor?.getText() || '').slice(0, 1200) || t("（空）")}</pre>
              </div>
              <div className="cf-col">
                <div className="cf-col-h">{t("服务器上的正文")}</div>
                <pre>{(conflict.contentText || '').slice(0, 1200) || t("（空）")}</pre>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="editor-toolbar">
        <ToolBtn active={editor?.isActive('bold')} onClick={() => editor?.chain().focus().toggleBold().run()} title={t('editor.bold')}>
          <b>B</b>
        </ToolBtn>
        <ToolBtn active={editor?.isActive('italic')} onClick={() => editor?.chain().focus().toggleItalic().run()} title={t('editor.italic')}>
          <i>I</i>
        </ToolBtn>
        <ToolBtn active={editor?.isActive('strike')} onClick={() => editor?.chain().focus().toggleStrike().run()} title={t('editor.strike')}>
          <s>S</s>
        </ToolBtn>
        <span className="divider" />
        <ToolBtn active={editor?.isActive('heading', { level: 2 })} onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()} title={t('editor.h2')}>
          H
        </ToolBtn>
        <ToolBtn active={editor?.isActive('bulletList')} onClick={() => editor?.chain().focus().toggleBulletList().run()} title={t('editor.bullet')}>
          ••
        </ToolBtn>
        <ToolBtn active={editor?.isActive('orderedList')} onClick={() => editor?.chain().focus().toggleOrderedList().run()} title={t('editor.ordered')}>
          1.
        </ToolBtn>
        <ToolBtn active={editor?.isActive('taskList')} onClick={() => editor?.chain().focus().toggleTaskList().run()} title={t('editor.task')}>
          ☑
        </ToolBtn>
        <span className="divider" />
        <ToolBtn onClick={() => fileRef.current?.click()} title={t('editor.image')}>🖼</ToolBtn>
        {flags.outline && (
          <ToolBtn
            active={outline !== null}
            title={t("大纲")}
            onClick={() => setOutline(outline ? null : buildOutline())}
          >☰</ToolBtn>
        )}

        {/* 插件注入的工具栏按钮：主程序不认识它们，只负责渲染 */}
        {registry.buttons.length > 0 && <span className="divider" />}
        {registry.buttons.map(btn => {
          // v2.3.2：label 可以是 (note) => string，让插件按钮能反映当前便签状态
          const text = typeof btn.label === 'function' ? btn.label(note) : btn.label
          return (
            <button key={btn.id} className="tool-btn" title={text} onClick={() => btn.onClick(getEditorHandle())}>
              {btn.icon || text}
            </button>
          )
        })}

        {editor?.isActive('table') && (
          <span className="table-tools">
            <ToolBtn title={t("上方加行")} onClick={() => editor.chain().focus().addRowBefore().run()}>{t("+行↑")}</ToolBtn>
            <ToolBtn title={t("下方加行")} onClick={() => editor.chain().focus().addRowAfter().run()}>{t("+行↓")}</ToolBtn>
            <ToolBtn title={t("左侧加列")} onClick={() => editor.chain().focus().addColumnBefore().run()}>{t("+列←")}</ToolBtn>
            <ToolBtn title={t("右侧加列")} onClick={() => editor.chain().focus().addColumnAfter().run()}>{t("+列→")}</ToolBtn>
            <ToolBtn title={t("删除当前行")} onClick={() => editor.chain().focus().deleteRow().run()}>{t("-行")}</ToolBtn>
            <ToolBtn title={t("删除当前列")} onClick={() => editor.chain().focus().deleteColumn().run()}>{t("-列")}</ToolBtn>
            <ToolBtn title={t("删除整张表")} onClick={() => editor.chain().focus().deleteTable().run()}>{t("-表")}</ToolBtn>
          </span>
        )}

        <div className="menu-wrap">
          <button ref={menuBtnRef} className="tool-btn insert-btn" onClick={toggleMenu}>
            {t('editor.insert')} ▾
          </button>
          {menuOpen && menuPos && createPortal(
            <>
              <div className="menu-scrim" onClick={() => setMenuOpen(false)} />
              <div
                className="menu menu-fixed"
                style={{ top: menuPos.top, bottom: menuPos.bottom, right: menuPos.right }}
                onMouseLeave={() => setMenuOpen(false)}
              >
              <button
                className="menu-item"
                onClick={() => {
                  setMenuOpen(false)
                  // 原生 prompt 换成应用内输入框（v2.0.2）：菜单已关闭，弹层挂在 App 根，不会被编辑器遮住
                  void promptDlg({ title: t("双链"), message: t("链接到哪条便签？输入它的标题"), placeholder: t("便签标题") }).then((title) => {
                    const t2 = (title || '').trim()
                    if (!t2) return
                    editor?.chain().focus().insertContent(`[[${t2}]]`).run()
                  })
                }}
              >
                <span>{t("双链")}</span>
                <span className="menu-hint">{t("[[标题]]")}</span>
              </button>
              {flags.table !== false && (
                <button
                  className="menu-item"
                  onClick={() => {
                    setMenuOpen(false)
                    editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
                  }}
                >
                  <span>{t("表格")}</span>
                  <span className="menu-hint">3×3</span>
                </button>
              )}
              {insertCommands.length === 0 && <div className="menu-empty">—</div>}
              {insertCommands.map(cmd => (
                <button
                  key={cmd.id}
                  className="menu-item"
                  onClick={() => { cmd.run(getEditorHandle()); setMenuOpen(false) }}
                >
                  <span>{cmd.label}</span>
                  {cmd.hint && <span className="menu-hint">{cmd.hint}</span>}
                </button>
              ))}
              </div>
            </>,
            document.body,
          )}
        </div>
      </div>

      <div className="tag-editor">
        {tags.map(tag => (
          <span key={tag} className="tag-pill">
            #{tag}
            <button onClick={() => removeTag(tag)} title={t("移除标签")}>×</button>
          </span>
        ))}
        <input
          className="tag-input"
          value={tagInput}
          placeholder={tags.length ? t("继续添加…") : t("加标签，回车确认")}
          onChange={e => setTagInput(e.target.value)}
          onBlur={() => tagInput && addTag(tagInput)}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
              e.preventDefault()
              addTag(tagInput)
            } else if (e.key === 'Backspace' && !tagInput && tags.length) {
              removeTag(tags[tags.length - 1])
            }
          }}
        />
      </div>

      {outline && (
        <div className="outline-panel">
          <div className="outline-head">
            <span>{t("大纲")}</span>
            <button className="head-act" onClick={() => setOutline(null)}>✕</button>
          </div>
          {outline.length === 0 && <div className="outline-empty">这条便签还没有 H2 标题</div>}
          {outline.map((h, i) => (
            <button
              key={i}
              className={`outline-item level-${h.level}`}
              onClick={() => {
                editor?.chain().focus().setTextSelection(h.pos + 1).run()
                const dom = editor?.view.domAtPos(h.pos + 1)?.node as HTMLElement | undefined
                const el = (dom?.nodeType === 3 ? dom.parentElement : dom) as HTMLElement | null
                el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
              }}
            >{h.text}</button>
          ))}
        </div>
      )}

      <EditorContent editor={editor} className="editor-scroll" />

      {(links.back.length > 0 || links.out.length > 0) && (
        <div className="links-panel">
          {links.back.length > 0 && (
            <div className="links-group">
              <div className="links-head">被引用 {links.back.length} 次</div>
              {links.back.map(n => (
                <button
                  key={n.id}
                  className="links-item"
                  onClick={() => onOpenTitle?.(n.title)}
                  title={n.title}
                >{n.title || t("（无标题）")}</button>
              ))}
            </div>
          )}
          {links.out.length > 0 && (
            <div className="links-group">
              <div className="links-head">引用了 {links.out.length} 条</div>
              {links.out.map(n => (
                <button
                  key={n.id}
                  className="links-item"
                  onClick={() => onOpenTitle?.(n.title)}
                  title={n.title}
                >{n.title || t("（无标题）")}</button>
              ))}
            </div>
          )}
        </div>
      )}

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void uploadAndInsert(f)
          e.target.value = ''
        }}
      />
    </aside>
  )
}

function ToolBtn(props: { active?: boolean; onClick?: () => void; title?: string; children: React.ReactNode }) {
  return (
    <button className={`tool-btn ${props.active ? 'active' : ''}`} onClick={props.onClick} title={props.title}>
      {props.children}
    </button>
  )
}
