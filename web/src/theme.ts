/**
 * 主题（v1.1.0 重写）
 * ------------------------------------------------------------------
 * 1.0 之前这里是"系统 / 浅色 / 深色"三选一，靠 data-theme 属性让 CSS 里的
 * 媒体查询与属性选择器分别命中。问题在于两套机制并存：
 *    · @media (prefers-color-scheme: dark) 覆盖了 7 个区块
 *    · html[data-theme="dark"] 又覆盖了另外 5 个
 * 两者都没覆盖全 → 手动浅色 + 系统深色时，快速捕捉条会变黑而页面是白的。
 *
 * 现在只有一条路径：**把当前主题包的 token 写成 :root 上的 CSS 变量**。
 * 组件样式只认 var(--xxx)，不再有任何组件级深色补丁，也就不可能再"半套生效"。
 *
 * 两种设置分开存：
 *   · themeId：用哪套主题包（default / eye-care / contrast / 你自己丢进 data/themes 的）
 *   · mode  ：system / light / dark，决定取 token 里的哪一组
 * 手动选择的优先级高于系统，两者一致（1.0 里 light 优先、dark 不优先，是 bug）。
 */

export type ThemeMode = 'system' | 'light' | 'dark'

export type ThemeTokens = { light: Record<string, string>; dark: Record<string, string> }
export type ThemePack = { id: string; name: string; tokens: ThemeTokens; builtin?: boolean }

const KEY_ID = 'memopad.themeId'
const KEY_MODE = 'memopad.themeMode'
const KEY_CACHE = 'memopad.themeCache'   // { ver: number, packs: ThemePack[], at: number }
/** v2.2.6：默认主题背景改成冷白，带旧 token 的缓存必须作废，否则首屏一直是旧的暖白 */
const CACHE_VER = 2

import { here } from './lib/base'

/** 与 tools/make-themes.mjs 的 TOKEN_KEYS 必须一致，注入顺序也一致（方便对比） */
export const TOKEN_KEYS = [
  'bg', 'surface', 'surface-2', 'surface-3',
  'text', 'text-2', 'muted', 'placeholder',
  'line', 'line-strong',
  'accent', 'accent-fg', 'accent-soft',
  'danger', 'danger-soft', 'warn', 'warn-soft', 'success', 'success-soft', 'info', 'info-soft',
  'card-default', 'card-yellow', 'card-green', 'card-blue', 'card-pink', 'card-purple', 'card-orange',
  'focus-ring', 'hover', 'scrim',
  'radius', 'radius-sm', 'radius-lg', 'shadow', 'shadow-lg',
] as const

/**
 * 兜底主题：网络不通、缓存为空、API 挂了的时候用它。
 * 值必须与 server/themes/default.json 的 light/dark 两组一致——
 * 改了默认配色记得两边一起改。
 */
/** 三源一致性契约：tools/check-tokens.mjs 直接按字面找 `export const FALLBACK_TOKENS`，
 *  这里必须保留 export，删了它检查脚本会静默读空、报一堆假红。 */
export const FALLBACK_TOKENS: ThemeTokens = {
  light: {
    'bg': '#f2f5fa', 'surface': '#ffffff', 'surface-2': '#f6f8fc', 'surface-3': '#ffffff',
    'text': '#1f2328', 'text-2': '#3d444d', 'muted': '#5f666e', 'placeholder': '#8b9098',
    'line': '#e3e8f0', 'line-strong': '#ccd5e2',
    'accent': '#2563EB', 'accent-fg': '#ffffff', 'accent-soft': '#EAF0FE',
    'danger': '#c0392b', 'danger-soft': '#fdecea', 'warn': '#985c00', 'warn-soft': '#fff4e0',
    'success': '#2b7749', 'success-soft': '#e8f5ee', 'info': '#2b6cb0', 'info-soft': '#e6f0fb',
    'card-default': '#ffffff', 'card-yellow': '#fff6d6', 'card-green': '#e6f4ea',
    'card-blue': '#e4eefc', 'card-pink': '#fde8ef', 'card-purple': '#efe7fb', 'card-orange': '#ffeade',
    'tag-yellow': '#a67c00', 'tag-green': '#2e7d32', 'tag-blue': '#1565c0', 'tag-pink': '#ad1457', 'tag-purple': '#6a1b9a',
    'focus-ring': '#2563EB', 'hover': 'rgba(37, 99, 235, 0.06)', 'scrim': 'rgba(16, 24, 40, 0.42)',
    'radius': '14px', 'radius-sm': '8px', 'radius-lg': '20px',
    'shadow': '0 1px 2px rgba(16, 24, 40, .04), 0 8px 24px rgba(16, 24, 40, .06)',
    'shadow-lg': '0 12px 40px rgba(16, 24, 40, .14)',
  },
  dark: {
    'bg': '#14161a', 'surface': '#1c1f24', 'surface-2': '#21252b', 'surface-3': '#262b32',
    'text': '#e8eaed', 'text-2': '#cfd4da', 'muted': '#9aa0a6', 'placeholder': '#6b7178',
    'line': '#2a2e35', 'line-strong': '#3a4049',
    'accent': '#7FB2FD', 'accent-fg': '#0B0F14', 'accent-soft': '#182334',
    'danger': '#f08a80', 'danger-soft': '#3a1f1e', 'warn': '#e8b06a', 'warn-soft': '#3a2d18',
    'success': '#6cc79a', 'success-soft': '#1b2b23', 'info': '#86b8ea', 'info-soft': '#1c2836',
    'card-default': '#1f2329', 'card-yellow': '#3b3522', 'card-green': '#22352a',
    'card-blue': '#1e2a3c', 'card-pink': '#382230', 'card-purple': '#2c2340', 'card-orange': '#3a2820',
    'tag-yellow': '#e0b04a', 'tag-green': '#7ec98f', 'tag-blue': '#7fb2f0', 'tag-pink': '#f08ab0', 'tag-purple': '#c39bf0',
    'focus-ring': '#9AC4FE', 'hover': 'rgba(255, 255, 255, 0.06)', 'scrim': 'rgba(0, 0, 0, 0.6)',
    'radius': '14px', 'radius-sm': '8px', 'radius-lg': '20px',
    'shadow': '0 1px 2px rgba(0, 0, 0, .3), 0 10px 30px rgba(0, 0, 0, .35)',
    'shadow-lg': '0 16px 48px rgba(0, 0, 0, .5)',
  },
}

function readLS(k: string): string | null {
  try { return localStorage.getItem(k) } catch { return null }
}
function writeLS(k: string, v: string) {
  try { localStorage.setItem(k, v) } catch { /* 隐私模式写不了，忽略 */ }
}

export function getThemeId(): string {
  return readLS(KEY_ID) || 'default'
}
export function getThemeMode(): ThemeMode {
  const v = readLS(KEY_MODE)
  return v === 'light' || v === 'dark' ? v : 'system'
}

/** system 模式下看系统偏好；matchMedia 不可用时按浅色 */
function resolveMode(mode: ThemeMode): 'light' | 'dark' {
  if (mode !== 'system') return mode
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

/** 从缓存里取某套主题；没有就返回 null */
function getCachedPack(id: string): ThemePack | null {
  try {
    const raw = readLS(KEY_CACHE)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed?.ver !== CACHE_VER) return null
    const packs: ThemePack[] = Array.isArray(parsed?.packs) ? parsed.packs : []
    return packs.find((p) => p.id === id) || null
  } catch {
    return null
  }
}

function cachePacks(packs: ThemePack[]) {
  try {
    writeLS(KEY_CACHE, JSON.stringify({ ver: CACHE_VER, packs, at: Date.now() }))
  } catch { /* 超配额时忽略：反正有兜底主题 */ }
}

/**
 * 派生 token（v2.1.1）
 * ------------------------------------------------------------------
 * 自定义主题只写 accent 时，下面 4 个跟着算出来，不用手抄主色的 rgb：
 *   accent-fg（按钮上的字）/ accent-soft（淡底胶囊）/ focus-ring（聚焦圈）/ hover（桌面悬停）
 * 优先级：**主题显式给的 > 这里算的 > CSS 里 :root 的默认值**（都不给就 removeProperty 回落）。
 * 内置三套写全了 41 个 token，所以对它们这段从不生效，行为与之前一致。
 *
 * 为什么不在主题里写表达式（"accent-fg": "contrast(accent)"）：
 * 主题 JSON 的定位是纯数据，normalize() 只收 ≤120 字符的普通字符串。允许表达式就得带一个
 * 解析器，解析失败还要定义行为 —— 为省 4 行 JSON 引入一门小语言，不划算。
 */

/** 深字用的近黑（不用纯黑，纯黑压在主色上生硬） */
const INK: [number, number, number] = [11, 15, 20]      // #0b0f14

function hexToRgb(c?: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c || '').trim())
  if (!m) return null
  let h = m[1]
  if (h.length === 3) h = h.split('').map((x) => x + x).join('')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

function relLum([r, g, b]: [number, number, number]): number {
  const f = (v: number) => {
    v /= 255
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

function deriveTokens(
  tokens: Record<string, string> | undefined,
  scheme: 'light' | 'dark',
): Record<string, string> {
  const out: Record<string, string> = {}
  const rgb = hexToRgb(tokens?.['accent'])

  // 字色不猜阈值：白字和近黑字各算一次真实对比度，谁高用谁
  // （交叉点在主色相对亮度 ≈0.19；用固定阈值会在边界上算漏 WCAG 的 4.5）
  if (rgb) {
    const L = relLum(rgb)
    const vsWhite = 1.05 / (L + 0.05)
    const vsInk = (L + 0.05) / (relLum(INK) + 0.05)
    out['accent-fg'] = vsWhite >= vsInk ? '#ffffff' : '#0b0f14'
  }

  // 淡底：浅色往白里调，暗色必须往**底色**里调 —— 暗色往白里调会在暗背景上亮出一片灰
  out['accent-soft'] = scheme === 'dark'
    ? 'color-mix(in srgb, var(--accent) 14%, var(--bg))'
    : 'color-mix(in srgb, var(--accent) 10%, var(--surface))'

  // 聚焦圈：暗色下主色本身已经偏亮，再提一点才够醒目
  out['focus-ring'] = scheme === 'dark'
    ? 'color-mix(in srgb, var(--accent) 84%, #ffffff)'
    : 'var(--accent)'

  // 悬停：暗色别用主色，否则整屏泛一层主色光
  out['hover'] = scheme === 'dark'
    ? 'rgba(255, 255, 255, 0.06)'
    : 'color-mix(in srgb, var(--accent) 6%, transparent)'

  return out
}

/**
 * 把 token 写进 :root。优先级：**主题给的值 > 推导值 > 兜底主题同模式的值**。
 *
 * 第三级是 2.1.1 补的，不能省：精简主题只写了 accent 时，如果让缺失的 token 直接
 * removeProperty 回落 CSS 里的 :root，拿到的永远是**浅色**那一套（那个 :root 就是
 * 浅色主题的值）。结果暗色模式下：卡片还是白的、次要文字还是深灰 —— 亮底配深字，
 * 或者亮底配被改成浅色的正文，整屏读不了。所以要按当前模式去兜底主题里取。
 * CSS 里那一份 :root 现在只承担"JS 还没跑起来时"的第一帧。
 */
function applyTokens(tokens: Record<string, string> | undefined) {
  const root = document.documentElement
  const scheme = resolveMode(getThemeMode())
  const derived = deriveTokens(tokens, scheme)
  const base: Record<string, string> | undefined = FALLBACK_TOKENS[scheme]
  for (const k of TOKEN_KEYS) {
    const own = tokens?.[k]
    const v = (typeof own === 'string' && own) ? own : (derived[k] || base?.[k])
    if (typeof v === 'string' && v) root.style.setProperty(`--${k}`, v)
    else root.style.removeProperty(`--${k}`)
  }
  // 供极少数需要"知道这是深色"的地方用（比如图片降亮度），别再写媒体查询
  root.dataset.scheme = scheme
}

/** 应用一套主题包 + 模式。pack 为 null 时用内置兜底 */
function applyTheme(pack: ThemePack | null, mode: ThemeMode) {
  const tokens = pack?.tokens || FALLBACK_TOKENS
  const which = resolveMode(mode)
  applyTokens(tokens[which])
  // meta theme-color 跟着页面底色走，手机状态栏才不突兀
  // （精简主题没写 bg 时也要按当前模式取兜底值，否则暗色下状态栏会是浅色的）
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', tokens[which]?.['bg'] || FALLBACK_TOKENS[which]?.['bg'] || '#f2f5fa')
}

/** 保存选择并立即生效 */
export function setTheme(themeId: string, mode: ThemeMode, packs: ThemePack[]) {
  writeLS(KEY_ID, themeId)
  writeLS(KEY_MODE, mode)
  cachePacks(packs)
  const pack = packs.find((p) => p.id === themeId) || getCachedPack(themeId)
  applyTheme(pack, mode)
  // 通知设置页里的其它控件（主题下拉与模式按钮要互相同步）
  window.dispatchEvent(new CustomEvent('memopad:theme'))
}

/**
 * 启动时调用：先用缓存把颜色画出来（快），再去后端拿最新主题列表（准）。
 * 缓存为空（第一次访问 / 强刷）时先用兜底主题，不闪白。
 */
export async function initTheme(): Promise<ThemePack[]> {
  const id = getThemeId()
  const mode = getThemeMode()
  const cached = getCachedPack(id)
  applyTheme(cached, mode)

  // 系统主题变化时，system 模式下要跟着变
  try {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => { if (getThemeMode() === 'system') applyTheme(getCachedPack(getThemeId()), 'system') }
    if (mq.addEventListener) mq.addEventListener('change', onChange)
    else if ((mq as any).addListener) (mq as any).addListener(onChange)
  } catch { /* 老浏览器忽略 */ }

  try {
    const res = await fetch(here('/api/themes'), { headers: { 'Content-Type': 'application/json' } })
    if (!res.ok) throw new Error(String(res.status))
    const data = await res.json()
    const packs: ThemePack[] = Array.isArray(data?.themes) ? data.themes : []
    if (!packs.length) return cached ? [cached] : []
    cachePacks(packs)
    // 后端可能改了配色，重新应用一次；选中的主题被删了就回落 default
    const pack = packs.find((p) => p.id === getThemeId()) || packs.find((p) => p.id === 'default') || packs[0]
    if (pack.id !== getThemeId()) writeLS(KEY_ID, pack.id)
    applyTheme(pack, getThemeMode())
    return packs
  } catch {
    return cached ? [cached] : []
  }
}
