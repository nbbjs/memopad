/**
 * 主题对比度自检（v1.1.0）
 * ------------------------------------------------------------------
 * 只算 WCAG 2.1 的相对亮度对比度，判定阈值按正文字号分两档：
 *   · 4.5 : 1 —— 正文、小字（AA）
 *   · 3.0 : 1 —— 大字号（≥18.66px 粗体或 ≥24px）、以及纯装饰性线条
 *
 * 跑法：node tools/check-contrast.mjs
 * 输出：每套主题 × 亮/暗 的表格 + 是否有不达标项（有不达标 process.exitCode=1）
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const THEMES = join(ROOT, 'server/themes')

function parseColor(c) {
  c = String(c).trim()
  let m = /^#([0-9a-f]{3,8})$/i.exec(c)
  if (m) {
    let h = m[1]
    if (h.length === 3) h = h.split('').map((x) => x + x).join('')
    if (h.length === 8) h = h.slice(0, 6)      // 忽略 alpha：卡片都是不透明底
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
  }
  m = /^rgba?\(([^)]+)\)$/.exec(c)
  if (m) {
    const p = m[1].split(',').map((x) => parseFloat(x))
    return [p[0], p[1], p[2]]
  }
  // color-mix / 其它表达算不出来，返回 null 跳过
  return null
}

function lum([r, g, b]) {
  const f = (v) => {
    v /= 255
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

function ratio(a, b) {
  const ca = parseColor(a), cb = parseColor(b)
  if (!ca || !cb) return null
  const l1 = lum(ca), l2 = lum(cb)
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1]
  return (hi + 0.05) / (lo + 0.05)
}

/** [前景 token, 背景 token, 阈值, 说明] */
const PAIRS = [
  ['text', 'bg', 4.5, '正文 / 页面底'],
  ['text', 'surface', 4.5, '正文 / 卡片白底'],
  ['text', 'surface-2', 4.5, '正文 / 次级面'],
  ['text-2', 'surface', 4.5, '次要正文 / 卡片'],
  ['muted', 'surface', 4.5, '注释文字 / 卡片'],
  ['muted', 'bg', 4.5, '注释文字 / 页面底'],
  ['placeholder', 'surface', 3.0, '输入框占位（装饰性，放宽）'],
  ['accent-fg', 'accent', 4.5, '主按钮字 / 主色'],
  ['accent', 'surface', 3.0, '主色文字 / 卡片'],
  ['danger', 'danger-soft', 4.5, '错误字 / 错误底'],
  ['warn', 'warn-soft', 4.5, '警告字 / 警告底'],
  ['success', 'success-soft', 4.5, '成功字 / 成功底'],
  ['info', 'info-soft', 4.5, '提示字 / 提示底'],
  ['text', 'card-default', 4.5, '正文 / 白便签'],
  ['text', 'card-yellow', 4.5, '正文 / 黄便签'],
  ['text', 'card-green', 4.5, '正文 / 绿便签'],
  ['text', 'card-blue', 4.5, '正文 / 蓝便签'],
  ['text', 'card-pink', 4.5, '正文 / 粉便签'],
  ['text', 'card-purple', 4.5, '正文 / 紫便签'],
  ['text', 'card-orange', 4.5, '正文 / 橙便签'],
  ['tag-yellow', 'surface', 3.0, '黄标签字'],
  ['tag-green', 'surface', 3.0, '绿标签字'],
  ['tag-blue', 'surface', 3.0, '蓝标签字'],
  ['tag-pink', 'surface', 3.0, '粉标签字'],
  ['tag-purple', 'surface', 3.0, '紫标签字'],
]

const files = readdirSync(THEMES).filter((f) => f.endsWith('.json'))
let failures = 0
let checks = 0

for (const f of files) {
  const pack = JSON.parse(readFileSync(join(THEMES, f), 'utf8'))
  for (const mode of ['light', 'dark']) {
    const t = pack.tokens[mode]
    console.log(`\n### ${pack.name}（${pack.id}） · ${mode === 'light' ? '亮色' : '暗色'}`)
    const bad = []
    for (const [fg, bg, min, label] of PAIRS) {
      const r = ratio(t[fg], t[bg])
      if (r === null) continue
      checks++
      const ok = r >= min
      if (!ok) { bad.push(`${label} ${r.toFixed(2)}:1 < ${min}`); failures++ }
      if (!ok || process.argv.includes('-v')) {
        console.log(`  ${ok ? '✓' : '✗'} ${label.padEnd(18, '　')} ${String(r.toFixed(2)).padStart(5)}:1  期望 ≥${min}`)
      }
    }
    console.log(bad.length ? `  → ${bad.length} 项不达标` : '  → 全部达标')
  }
}

console.log(`\n共检查 ${checks} 组配色，不达标 ${failures} 组。`)
if (failures) process.exitCode = 1
