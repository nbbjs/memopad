import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

/**
 * 多语言：**把语言包丢进 locales/ 就自动生效**，不用改这个文件。
 *
 * 约定（v2.3.1）：
 *   1) 文件名就是语言代码：`zh-CN.json` / `en.json` / `ja.json` / `zh-TW.json` …
 *   2) 文件里放一个 `"__name"` 当它在切换器里显示的名字，例如 `"__name": "日本語"`；
 *      没写就退回文件名，不至于在界面上露一条空按钮。
 *   3) key 直接用中文原文（见 locales/zh-CN.json）：en 里缺某条时 i18next 原样返回 key，
 *      最坏情况是那句显示中文，而不是把 `settings.theme.title` 这种裸 key 掉到界面上。
 *   4) 插件可以自己追加词条：`api.i18n.add(lng, {...})`，与本文件互不干扰。
 *
 * 注意：Vite 的 import.meta.glob 是**编译期**展开的，新增 json 后要重新 `vite build` 才进包
 *（`npm run dev` 下热更新会立刻看到）。
 */
const files = import.meta.glob('./locales/*.json', { eager: true, import: 'default' }) as Record<
  string,
  Record<string, string>
>

export type LangMeta = { code: string; label: string }

/** 可用语言表；切换器一律读它，别再在组件里写死"中文 / English" */
export const LANGS: LangMeta[] = Object.entries(files)
  .map(([path, dict]) => ({
    code: path.replace(/^.*\//, '').replace(/\.json$/, ''),
    label: dict.__name || path.replace(/^.*\//, '').replace(/\.json$/, ''),
  }))
  .sort((a, b) => (a.code === 'zh-CN' ? -1 : b.code === 'zh-CN' ? 1 : a.code.localeCompare(b.code)))

const resources: Record<string, { translation: Record<string, string> }> = {}
for (const [path, dict] of Object.entries(files)) {
  const code = path.replace(/^.*\//, '').replace(/\.json$/, '')
  resources[code] = { translation: dict }
}

/** 浏览器偏好 → 我们有的语言：先精确匹配，再按主语言退（zh-TW→zh-CN，ja-JP→ja） */
function detectLang(): string {
  const nav = typeof navigator !== 'undefined' ? navigator.language || 'en' : 'en'
  const codes = LANGS.map((l) => l.code)
  if (codes.includes(nav)) return nav
  const head = nav.toLowerCase().split('-')[0]
  const hit = codes.find((c) => c.toLowerCase().split('-')[0] === head)
  return hit || 'en'
}

const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('memopad.lang') : null
const initial = saved && LANGS.some((l) => l.code === saved) ? saved : detectLang()

i18n.use(initReactI18next).init({
  resources,
  lng: initial,
  fallbackLng: 'zh-CN',
  interpolation: { escapeValue: false },
})

export default i18n
