/**
 * 给插件 CSS 自动加作用域前缀（v1.2.0）
 * ------------------------------------------------------------------
 * 插件之间类名撞车是真实发生过的：mi-note-import 和 oppo-note-import 各自写了
 * 一套 `.mp-fab / .mp-box / .mp-btn / .mp-input / .mp-head / .mp-body`，
 * 两个都开，后加载的那套把先加载的覆盖掉。
 *
 * 插件的 CSS 现在统一走 `ctx.ui.css(text)`，内核在这里把每条规则的选择器
 * 加上 `[data-plg-host="<id>"] ` 前缀，于是 `.mp-btn` 天然变成
 * `[data-plg-host="mi-note-import"] .mp-btn`，两套就互不干涉了。
 *
 * 处理规则：
 *   · 普通规则：选择器列表逐个加前缀（已经带前缀的跳过，幂等）
 *   · @media / @supports / @layer / @container：递归进去继续加
 *   · @keyframes / @font-face / @property / @page：整块原样透传（里面的百分比不是选择器）
 *   · 注释先剥掉，免得注释里的花括号把配平搞乱
 */

type Rule = { head: string; body: string; at: boolean }

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** 把 CSS 拆成顶层规则块，花括号配平，字符串里的括号不管（插件 CSS 里基本没有） */
function splitRules(css: string): Rule[] {
  const rules: Rule[] = []
  let i = 0
  let start = 0
  let depth = 0
  while (i < css.length) {
    const ch = css[i]
    if (ch === '{') {
      if (depth === 0) {
        const head = css.slice(start, i).trim()
        // 找配平的 }
        let j = i + 1
        let d = 1
        while (j < css.length && d > 0) {
          if (css[j] === '{') d++
          else if (css[j] === '}') d--
          j++
        }
        rules.push({ head, body: css.slice(i + 1, j - 1), at: head.startsWith('@') })
        i = j
        start = j
        continue
      }
    }
    // 顶层散落的字符（空白、分号）直接跳过到下一个规则
    if (depth === 0 && ch === '}') { start = i + 1 }
    i++
  }
  const tail = css.slice(start).trim()
  if (tail) rules.push({ head: '', body: tail, at: false })
  return rules
}

const NESTED_AT = /^@(media|supports|layer|container)\b/i

export function scopeCss(css: string, pluginId: string): string {
  const scope = `[${'data-plg-host'}="${pluginId}"]`

  const walk = (src: string): string => {
    const rules = splitRules(stripComments(src))
    const out: string[] = []
    for (const r of rules) {
      if (!r.head) {
        // 顶层裸语句（@import 之类），原样留下
        if (r.body.trim()) out.push(r.body.trim())
        continue
      }
      if (r.at) {
        if (NESTED_AT.test(r.head)) out.push(`${r.head}{${walk(r.body)}}`)
        else out.push(`${r.head}{${r.body}}`)   // keyframes / font-face 原样
        continue
      }
      const sel = r.head
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        // 幂等：已经手写了前缀就不重复加（插件作者自己写作用域也别叠成两层）
        .map((s) => (s.startsWith(scope) ? s : `${scope} ${s}`))
        .join(',\n')
      out.push(`${sel}{${r.body}}`)
    }
    return out.join('\n')
  }

  return walk(css)
}
