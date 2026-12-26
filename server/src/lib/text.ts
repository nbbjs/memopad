/**
 * 文本工具：HTML ↔ 纯文本
 * 抽出来单独放，是为了让 routes 和插件宿主都能用，避免循环依赖。
 */

/** HTML → 纯文本：用于检索、卡片摘要、列表预览 */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 从正文首行推标题：便签的习俗是"不填标题也能用" */
export function deriveTitle(title: string, contentText: string): string {
  const t = (title || '').trim()
  if (t) return t.slice(0, 120)
  const first = contentText.split('\n').map((s) => s.trim()).find(Boolean)
  return first ? first.slice(0, 120) : ''
}
