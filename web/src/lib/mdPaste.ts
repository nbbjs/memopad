/**
 * 粘贴 Markdown 自动转格式（v0.19.0）
 * ------------------------------------------------------------------
 * 场景：从微信、飞书、GitHub、ChatGPT、终端里复制一段带 # - * ` 的文字，
 * 粘进便签里，期望它直接变成标题、列表、代码块，而不是一堆裸符号。
 *
 * 边界（很重要，想清楚再改）：
 *   1) 只处理**纯文本**粘贴。剪贴板里带 text/html 时浏览器自己有更好的结果，
 *      我们去抢反而会丢掉对方给的样式。
 *   2) 只处理"看起来像 Markdown"的文本。判定必须保守——普通的一段话被强制
 *      转成列表/标题是最烦人的 bug。规则见 looksLikeMarkdown。
 *   3) 不做完整 CommonMark。要的是"常见语法正确"，不是"符合规范"。表格、
 *      嵌套列表、引用、代码块、任务清单这些日常够用，其余原样保留。
 *   4) 输出必须是被 Tiptap schema 认可的 HTML（table 要 tbody/tr/td），
 *      否则 ProseMirror 会把不认识的结构整个丢掉，用户会觉得"粘了没反应"。
 *
 * 与 plugins/md-import 的关系：那个插件负责"整份 .md 文件导入成多条便签"，
 * 走的是自己的解析器；这里只负责"一段文本变成当前文档的一段内容"，两者
 * 不共用代码是刻意的——插件不能依赖内核，内核也不该 import 插件。
 */

/**
 * 允许的链接/图片地址（2.3.9）
 * ------------------------------------------------------------------
 * 以前把 Markdown 里的地址原样拼进 href/src：粘一段 `[x](javascript:alert(1))`
 * 就会落成可点击的 javascript: 链接，存进正文后别人打开这条便签也会触发。
 * escapeHtml 只处理 & < > " '，不管协议，所以必须在这里拦一道。
 * 放行：http(s)、mailto、tel、站内绝对/相对路径、锚点；图片另外放行 data:image/。
 */
const SAFE_LINK = /^(https?:\/\/|mailto:|tel:|\/|\.\/|\.\.\/|\?|#)/i
const SAFE_IMG = /^(https?:\/\/|data:image\/|\/|\.\/|\.\.\/)/i

const ESC_MAP: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC_MAP[c])
}

/** 行内语法：先转义再替换，避免用户输入的 < > 被当成标签 */
function inline(text: string): string {
  let s = escapeHtml(text)
  // 行内代码先抽出来保护，否则里面的 * _ 会被当成强调
  const codes: string[] = []
  s = s.replace(/`([^`]+)`/g, (_m, c) => {
    codes.push(c)
    return `\u0000${codes.length - 1}\u0000`
  })
  // 图片先于链接，否则 ![a](b) 会被链接规则吃掉
  // 地址不合法就退回纯文本（保留 alt / 链接文字），不要生成坏标签
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt, src) =>
    SAFE_IMG.test(String(src).trim()) ? `<img src="${src}" alt="${alt}">` : alt)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, t, href) =>
    SAFE_LINK.test(String(href).trim())
      ? `<a href="${href}" target="_blank" rel="noopener">${t}</a>`
      : t)
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  s = s.replace(/(^|[^_])__([^_]+)__/g, '$1<strong>$2</strong>')
  s = s.replace(/~~([^~]+)~~/g, '<s>$1</s>')
  // 还原行内代码
  s = s.replace(/\u0000(\d+)\u0000/g, (_m, i) => `<code>${escapeHtml(codes[Number(i)])}</code>`)
  return s
}

/** 表格：| a | b |  +  | --- | :--: | 两行组成一张表（GFM） */
function isTableRow(line: string) {
  return /^\s*\|.*\|\s*$/.test(line)
}
function isTableDivider(line: string) {
  return /^\s*\|?[\s:-]*-[\s|:-]*\|?\s*$/.test(line) && line.includes('-')
}
function parseTableRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
}
function renderTable(rows: string[][], aligns: string[]): string {
  const cell = (tag: string, v: string, i: number) => {
    const a = aligns[i]
    const style = a && a !== 'left' ? ` style="text-align:${a}"` : ''
    return `<${tag}${style}>${inline(v)}</${tag}>`
  }
  const head = rows[0] || []
  const body = rows.slice(1)
  const colCount = Math.max(head.length, ...body.map((r) => r.length), 1)
  let html = '<table><tbody>'
  if (head.length) {
    html += '<tr>' + Array.from({ length: colCount }, (_v, i) => cell('th', head[i] || '', i)).join('') + '</tr>'
  }
  for (const r of body) {
    html += '<tr>' + Array.from({ length: colCount }, (_v, i) => cell('td', r[i] || '', i)).join('') + '</tr>'
  }
  return html + '</tbody></table>'
}

/** 判断这段纯文本值不值得按 Markdown 解析（宁可不转，也不要乱转） */
export function looksLikeMarkdown(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  // 单行普通句子：不转（除了明显是标题/列表开头）
  const lines = t.split(/\r?\n/)
  const signals = [
    /^#{1,6}\s+\S/m,               // 标题
    /^\s*[-*+]\s+\S/m,             // 无序列表
    /^\s*\d+\.\s+\S/m,             // 有序列表
    /^>\s+\S/m,                    // 引用
    /^```/m,                       // 代码块
    /^\s*\|.*\|\s*$/m,             // 表格
    /^\s*---+\s*$/m,               // 分隔线
    /\*\*[^*\n]+\*\*/,             // 粗体
    /`[^`\n]+`/,                   // 行内代码
    /^\s*[-*]\s+\[[ xX]\]/m,       // 任务清单
  ]
  const hit = signals.some((re) => re.test(t))
  if (!hit) return false
  // 只有一个孤零零的 `code` 或 **词** 时，大概率是用户在写正文，别动
  if (lines.length === 1 && /^[^*`#>|\-\s].*[^*`]$/.test(t) && !/^#{1,6}\s/.test(t)) {
    const onlyInline = !/^(#{1,6}\s|>|\s*[-*+]\s|\s*\d+\.\s)/.test(t)
    if (onlyInline) return false
  }
  return true
}

/** 主入口：Markdown 文本 → 编辑器能吃的 HTML */
export function markdownToHtml(src: string): string {
  const lines = src.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let i = 0

  /** 收集一个列表块（含一层嵌套），返回 HTML */
  function parseList(start: number): [string, number] {
    const first = lines[start]
    const ordered = /^\s*\d+\.\s+/.test(first)
    const baseIndent = first.match(/^\s*/)![0].length
    const items: string[] = []
    let j = start
    let hasTask = false
    while (j < lines.length) {
      const line = lines[j]
      if (!line.trim()) {
        // 列表项之间的空行：后面还是列表就继续，否则结束
        const next = lines[j + 1] || ''
        if (/^\s*([-*+]|\d+\.)\s+/.test(next)) { j++; continue }
        break
      }
      const m = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/)
      if (!m) break
      // 有序和无序混在一起时（"1. a" 紧跟 "- b"）必须断开成两个列表，
      // 否则 Tiptap 会把整段强行套进第一种列表的 schema 里，看起来像"序号丢了"
      const isOrderedLine = /^\d+\.$/.test(m[2])
      if (isOrderedLine !== ordered) break
      const indent = m[1].length
      if (indent < baseIndent) break
      if (indent > baseIndent) { j++; continue }   // 第二层及更深：先拍平，避免结构错乱
      let body = m[3]
      // 任务清单
      const task = body.match(/^\[([ xX])\]\s+(.*)$/)
      let cls = ''
      if (task) {
        // 走 Tiptap 的 taskItem 结构，而不是塞 ☑ 字符：字符版勾选框点不动，
        // 用户会以为坏了。data-checked 是 TaskItem 认的字段。
        hasTask = true
        body = task[2]
        const checked = task[1].toLowerCase() === 'x'
        cls = ' data-type="taskItem" data-checked="' + (checked ? 'true' : 'false') + '"'
      }
      // 紧跟着的缩进续行并进这一项
      let k = j + 1
      while (k < lines.length && /^\s{2,}\S/.test(lines[k]) && !/^\s*([-*+]|\d+\.)\s+/.test(lines[k])) {
        body += ' ' + lines[k].trim()
        k++
      }
      items.push(hasTask && cls
        ? `<li${cls}><label><input type="checkbox"${cls.includes('true') ? ' checked' : ''}><span></span></label><div><p>${inline(body)}</p></div></li>`
        : `<li><p>${inline(body)}</p></li>`)
      j = k
    }
    const tag = ordered ? 'ol' : 'ul'
    const extra = hasTask ? ' data-type="taskList"' : ''
    return [`<${tag}${extra}>${items.join('')}</${tag}>`, j]
  }

  while (i < lines.length) {
    const line = lines[i]

    // 空行
    if (!line.trim()) { i++; continue }

    // 代码块 ```lang
    const fence = line.match(/^\s*```(\w*)\s*$/)
    if (fence) {
      const lang = fence[1]
      const buf: string[] = []
      i++
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { buf.push(lines[i]); i++ }
      i++ // 跳过结束围栏
      out.push(`<pre><code${lang ? ` class="language-${lang}"` : ''}>${escapeHtml(buf.join('\n'))}</code></pre>`)
      continue
    }

    // 表格
    if (isTableRow(line) && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const rows: string[][] = [parseTableRow(line)]
      const aligns = parseTableRow(lines[i + 1]).map((c) => {
        const l = c.startsWith(':'), r = c.endsWith(':')
        return l && r ? 'center' : r ? 'right' : 'left'
      })
      i += 2
      while (i < lines.length && isTableRow(lines[i])) { rows.push(parseTableRow(lines[i])); i++ }
      out.push(renderTable(rows, aligns))
      continue
    }

    // 标题
    const h = line.match(/^(#{1,6})\s+(.*)$/)
    if (h) {
      const raw = h[1].length
      const lv = raw <= 1 ? 2 : raw === 2 ? 2 : 3
      out.push(`<h${lv}>${inline(h[2])}</h${lv}>`)
      i++
      continue
    }

    // 分隔线
    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      out.push('<hr>')
      i++
      continue
    }

    // 引用：连续的 > 行合并成一个 blockquote
    if (/^\s*>\s?/.test(line)) {
      const buf: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buf.push(inline(lines[i].replace(/^\s*>\s?/, '')))
        i++
      }
      out.push(`<blockquote><p>${buf.join('<br>')}</p></blockquote>`)
      continue
    }

    // 列表
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const [html, next] = parseList(i)
      out.push(html)
      i = next
      continue
    }

    // 段落：连续的普通行合并成一段
    const buf: string[] = []
    while (i < lines.length && lines[i].trim() && !/^\s*(#{1,6}\s|>|```|([-*+]|\d+\.)\s|---+\s*$)/.test(lines[i])) {
      buf.push(inline(lines[i].trim()))
      i++
    }
    if (buf.length) out.push(`<p>${buf.join('<br>')}</p>`)
    else i++   // 防御：无法识别的行，跳过，别死循环
  }

  return out.join('\n')
}
