/**
 * 搜索高亮（v0.18.0）
 * ------------------------------------------------------------------
 * 打开搜索时把命中的词在标题/正文里标出来，否则用户看到一张张卡片
 * 得自己一行行找"到底命中在哪"，尤其多词搜索时很费眼。
 *
 * 实现要点：
 *   1) 切词规则必须和后端 server/src/search.ts 的 tokenizeQuery 一致（空白 + 全角空格）。
 *   2) 用 split 而不是 replace 链：多词、重叠、大小写混排一次处理完，不重复包壳。
 *   3) 正则里的用户输入必须转义，否则搜 "a.b" 会把 . 当通配符。
 */

const ESC = /[.*+?^${}()|[\]\\]/g

export function splitTerms(q: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of q.split(/[\s\u3000]+/)) {
    const t = raw.trim().toLowerCase()
    if (t && !seen.has(t)) { seen.add(t); out.push(t) }
  }
  return out
}

/** 把 text 按命中词切成片段，返回 [片段, 是否命中] 列表 */
export function segments(text: string, terms: string[]): [string, boolean][] {
  if (!text) return []
  if (!terms.length) return [[text, false]]
  // 长词优先，避免短词把长词切碎
  const sorted = [...terms].sort((a, b) => b.length - a.length)
  const re = new RegExp(`(${sorted.map((t) => t.replace(ESC, '\\$&')).join('|')})`, 'gi')
  const parts = text.split(re)
  const lower = new Set(sorted)
  return parts
    .filter((p) => p !== '')
    .map((p) => [p, lower.has(p.toLowerCase())] as [string, boolean])
}
