/**
 * 主题包生成脚本（v1.1.0）
 *
 * 为什么用脚本生成而不是手写三份 JSON：
 *   一套主题 36 个 token，亮/暗两套就是 72 个值，三套主题 216 个。
 *   手写必然漏 key —— 漏一个的表现是"某个元素突然透明"，很难查。
 *   这里用 BASE 打底 + 每套只写差异，漏了会在校验时直接报错。
 *
 * 用法：node tools/make-themes.mjs
 * 输出：server/themes/{default,eye-care,contrast}.json
 */
import fs from 'node:fs'
import path from 'node:path'

/** 全部 token 的键，顺序即注入顺序。新增 token 必须先加到这里 */
export const TOKEN_KEYS = [
  // 底层：四级层次
  'bg', 'surface', 'surface-2', 'surface-3',
  // 文字
  'text', 'text-2', 'muted', 'placeholder',
  // 线框
  'line', 'line-strong',
  // 品牌
  'accent', 'accent-fg', 'accent-soft',
  // 状态
  'danger', 'danger-soft', 'warn', 'warn-soft', 'success', 'success-soft', 'info', 'info-soft',
  // 便签色（v1.1 决定：暗色保留彩色感，色相不变，只压明度与饱和）
  'card-default', 'card-yellow', 'card-green', 'card-blue', 'card-pink', 'card-purple', 'card-orange',
  // 标签文字色（v1.1 新增：原本直接写死 #a67c00 等，暗色下看不清）
  'tag-yellow', 'tag-green', 'tag-blue', 'tag-pink', 'tag-purple',
  // 交互
  'focus-ring', 'hover', 'scrim',
  // 形状
  'radius', 'radius-sm', 'radius-lg', 'shadow', 'shadow-lg',
]

/** 默认主题：从 1.0.0 的现有配色提取，补齐缺失 token */
const BASE = {
  light: {
    'bg': '#f2f5fa',
    'surface': '#ffffff',
    'surface-2': '#f6f8fc',
    'surface-3': '#ffffff',
    'text': '#1f2328',
    'text-2': '#3d444d',
    'muted': '#5f666e',
    'placeholder': '#8b9098',
    'line': '#e3e8f0',
    'line-strong': '#ccd5e2',
    'accent': '#2f6f4e',
    'accent-fg': '#ffffff',
    'accent-soft': '#e8f2ec',
    'danger': '#c0392b',
    'danger-soft': '#fdecea',
    'warn': '#985c00',
    'warn-soft': '#fff4e0',
    'success': '#2b7749',
    'success-soft': '#e8f5ee',
    'info': '#2b6cb0',
    'info-soft': '#e6f0fb',
    'card-default': '#ffffff',
    'card-yellow': '#fff6d6',
    'card-green': '#e6f4ea',
    'card-blue': '#e4eefc',
    'card-pink': '#fde8ef',
    'card-purple': '#efe7fb',
    'card-orange': '#ffeade',
    'tag-yellow': '#a67c00',
    'tag-green': '#2e7d32',
    'tag-blue': '#1565c0',
    'tag-pink': '#ad1457',
    'tag-purple': '#6a1b9a',
    'focus-ring': '#2f6f4e',
    'hover': 'rgba(47, 111, 78, 0.06)',
    'scrim': 'rgba(16, 24, 40, 0.42)',
    'radius': '14px',
    'radius-sm': '8px',
    'radius-lg': '20px',
    'shadow': '0 1px 2px rgba(16, 24, 40, .04), 0 8px 24px rgba(16, 24, 40, .06)',
    'shadow-lg': '0 12px 40px rgba(16, 24, 40, .14)',
  },
  dark: {
    'bg': '#14161a',
    'surface': '#1c1f24',
    'surface-2': '#21252b',
    'surface-3': '#262b32',
    'text': '#e8eaed',
    'text-2': '#cfd4da',
    'muted': '#9aa0a6',
    'placeholder': '#6b7178',
    'line': '#2a2e35',
    'line-strong': '#3a4049',
    'accent': '#6cc79a',
    'accent-fg': '#0f2318',
    'accent-soft': '#1b2b23',
    'danger': '#f08a80',
    'danger-soft': '#3a1f1e',
    'warn': '#e8b06a',
    'warn-soft': '#3a2d18',
    'success': '#6cc79a',
    'success-soft': '#1b2b23',
    'info': '#86b8ea',
    'info-soft': '#1c2836',
    'card-default': '#1f2329',
    'card-yellow': '#3b3522',
    'card-green': '#22352a',
    'card-blue': '#1e2a3c',
    'card-pink': '#382230',
    'card-purple': '#2c2340',
    'card-orange': '#3a2820',
    'tag-yellow': '#e0b04a',
    'tag-green': '#7ec98f',
    'tag-blue': '#7fb2f0',
    'tag-pink': '#f08ab0',
    'tag-purple': '#c39bf0',
    'focus-ring': '#6cc79a',
    'hover': 'rgba(255, 255, 255, 0.06)',
    'scrim': 'rgba(0, 0, 0, 0.6)',
    'radius': '14px',
    'radius-sm': '8px',
    'radius-lg': '20px',
    'shadow': '0 1px 2px rgba(0, 0, 0, .3), 0 10px 30px rgba(0, 0, 0, .35)',
    'shadow-lg': '0 16px 48px rgba(0, 0, 0, .5)',
  },
}

/** 护眼：偏暖、去纯白、降低对比，长时间看不累 */
const EYE_CARE = {
  name: '护眼',
  light: {
    'bg': '#f1ede3', 'surface': '#fbf8f0', 'surface-2': '#f6f2e6', 'surface-3': '#fdfbf4',
    'text': '#3a372f', 'text-2': '#55514a', 'muted': '#6b675e', 'placeholder': '#8f897f',
    'line': '#ddd7c9', 'line-strong': '#c7c0ae',
    'accent': '#4a6b4f', 'accent-fg': '#fbf8f0', 'accent-soft': '#e2e9df',
    'danger': '#96422f', 'danger-soft': '#f4e4df', 'warn': '#8a6420', 'warn-soft': '#f5ecd8',
    'success': '#4a6b4f', 'success-soft': '#e2e9df', 'info': '#4a6378', 'info-soft': '#e2e9ee',
    'card-default': '#fbf8f0', 'card-yellow': '#f6eecf', 'card-green': '#e4ecdf',
    'card-blue': '#e0e8ee', 'card-pink': '#f0e4e4', 'card-purple': '#e8e3ed', 'card-orange': '#f2e6d8',
    'tag-yellow': '#8a6b1f', 'tag-green': '#3f6b45', 'tag-blue': '#3f5f78', 'tag-pink': '#8a4f63', 'tag-purple': '#5f4a78',
    'focus-ring': '#4a6b4f', 'hover': 'rgba(74, 107, 79, 0.07)', 'scrim': 'rgba(58, 55, 47, 0.4)',
    'shadow': '0 1px 2px rgba(58, 55, 47, .05), 0 8px 22px rgba(58, 55, 47, .07)',
    'shadow-lg': '0 12px 36px rgba(58, 55, 47, .14)',
  },
  dark: {
    'bg': '#1a1a17', 'surface': '#23231f', 'surface-2': '#2a2a24', 'surface-3': '#302f29',
    'text': '#dcd8cd', 'text-2': '#c0bcb1', 'muted': '#918d83', 'placeholder': '#7d7a71',
    'line': '#33322c', 'line-strong': '#45443c',
    'accent': '#8fae8f', 'accent-fg': '#16180f', 'accent-soft': '#252b22',
    'danger': '#d99286', 'danger-soft': '#33211e', 'warn': '#c9a86f', 'warn-soft': '#302a1c',
    'success': '#8fae8f', 'success-soft': '#252b22', 'info': '#8fa5b8', 'info-soft': '#1f262c',
    'card-default': '#25251f', 'card-yellow': '#35311f', 'card-green': '#243026',
    'card-blue': '#222b33', 'card-pink': '#322528', 'card-purple': '#2b2533', 'card-orange': '#332a22',
    'tag-yellow': '#cdb06a', 'tag-green': '#9dbfa3', 'tag-blue': '#9db8cc', 'tag-pink': '#c99aa8', 'tag-purple': '#b09dc4',
    'focus-ring': '#a8c5a8', 'hover': 'rgba(220, 216, 205, 0.06)', 'scrim': 'rgba(0, 0, 0, 0.62)',
    'shadow': '0 1px 2px rgba(0, 0, 0, .32), 0 10px 28px rgba(0, 0, 0, .36)',
    'shadow-lg': '0 16px 44px rgba(0, 0, 0, .5)',
  },
}

/** 高对比：正文近纯黑/纯白，边框加粗，焦点环加倍 */
const CONTRAST = {
  name: '高对比',
  light: {
    'bg': '#ffffff', 'surface': '#ffffff', 'surface-2': '#f6f6f6', 'surface-3': '#ffffff',
    'text': '#000000', 'text-2': '#1a1a1a', 'muted': '#3d3d3d', 'placeholder': '#5c5c5c',
    'line': '#767676', 'line-strong': '#1a1a1a',
    'accent': '#0b5d2e', 'accent-fg': '#ffffff', 'accent-soft': '#dcece2',
    'danger': '#a5121a', 'danger-soft': '#fbe0e0', 'warn': '#6b4400', 'warn-soft': '#fbeccd',
    'success': '#0b5d2e', 'success-soft': '#dcece2', 'info': '#0a4a8a', 'info-soft': '#dce8f6',
    'card-default': '#ffffff', 'card-yellow': '#fdf0b8', 'card-green': '#d6efdd',
    'card-blue': '#d2e6fb', 'card-pink': '#fbdfe8', 'card-purple': '#e6dcf9', 'card-orange': '#fbdfc9',
    'tag-yellow': '#6b4400', 'tag-green': '#0b5d2e', 'tag-blue': '#0a4a8a', 'tag-pink': '#8a0a3d', 'tag-purple': '#4a0a7a',
    'focus-ring': '#0b5d2e', 'hover': 'rgba(0, 0, 0, 0.07)', 'scrim': 'rgba(0, 0, 0, 0.55)',
    'shadow': '0 0 0 1px rgba(0, 0, 0, .18), 0 8px 24px rgba(0, 0, 0, .10)',
    'shadow-lg': '0 0 0 1px rgba(0, 0, 0, .22), 0 16px 44px rgba(0, 0, 0, .18)',
  },
  dark: {
    'bg': '#000000', 'surface': '#0d0d0d', 'surface-2': '#161616', 'surface-3': '#1c1c1c',
    'text': '#ffffff', 'text-2': '#e6e6e6', 'muted': '#cfcfcf', 'placeholder': '#a5a5a5',
    'line': '#5c5c5c', 'line-strong': '#bdbdbd',
    'accent': '#7ef0a8', 'accent-fg': '#000000', 'accent-soft': '#0f2a1b',
    'danger': '#ff9a90', 'danger-soft': '#331312', 'warn': '#ffd48a', 'warn-soft': '#33280f',
    'success': '#7ef0a8', 'success-soft': '#0f2a1b', 'info': '#9dcbfa', 'info-soft': '#0d1f33',
    'card-default': '#141414', 'card-yellow': '#33301a', 'card-green': '#18301f',
    'card-blue': '#132437', 'card-pink': '#331a24', 'card-purple': '#241a33', 'card-orange': '#33220f',
    'tag-yellow': '#ffd48a', 'tag-green': '#7ef0a8', 'tag-blue': '#9dcbfa', 'tag-pink': '#ff9ec4', 'tag-purple': '#d3aaff',
    'focus-ring': '#7ef0a8', 'hover': 'rgba(255, 255, 255, 0.10)', 'scrim': 'rgba(0, 0, 0, 0.7)',
    'shadow': '0 0 0 1px rgba(255, 255, 255, .16), 0 10px 28px rgba(0, 0, 0, .5)',
    'shadow-lg': '0 0 0 1px rgba(255, 255, 255, .2), 0 16px 48px rgba(0, 0, 0, .6)',
  },
}

/** 打底 + 覆盖，缺 key 立刻抛错 */
function build(id, name, overrides = {}) {
  const out = { id, name, tokens: {} }
  for (const mode of ['light', 'dark']) {
    const merged = { ...BASE[mode], ...(overrides[mode] || {}) }
    const missing = TOKEN_KEYS.filter((k) => !(k in merged))
    const extra = Object.keys(merged).filter((k) => !TOKEN_KEYS.includes(k))
    if (missing.length) throw new Error(`${id}.${mode} 缺 token: ${missing.join(', ')}`)
    if (extra.length) throw new Error(`${id}.${mode} 有多余 token: ${extra.join(', ')}`)
    // 按 TOKEN_KEYS 顺序重排，保证三份 JSON 逐行可比
    const ordered = {}
    for (const k of TOKEN_KEYS) ordered[k] = merged[k]
    out.tokens[mode] = ordered
  }
  return out
}

const themes = [
  build('default', '默认'),
  build('eye-care', EYE_CARE.name, EYE_CARE),
  build('contrast', CONTRAST.name, CONTRAST),
]

const dir = path.resolve(import.meta.dirname, '../server/themes')
fs.mkdirSync(dir, { recursive: true })
for (const t of themes) {
  const file = path.join(dir, `${t.id}.json`)
  fs.writeFileSync(file, JSON.stringify(t, null, 2) + '\n', 'utf8')
  console.log('写入', path.relative(process.cwd(), file), `(${Object.keys(t.tokens.light).length} token × 2)`)
}
