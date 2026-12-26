import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from './i18n'
import { api } from './api'
import { addPending, countPending, flushPending, isOffline } from './lib/offline'
import QuickCapture from './components/QuickCapture'
import type { Note, Tag } from './plugin/types'
import { bindToast, getPluginAPI, loadPlugins, resetPlugins, registry, subscribePlugins, pluginDisplayName, type ExtensionAction } from './plugin/host'
import { withPlugin } from './plugin/dom-guard'
import NoteCard from './components/NoteCard'
import CardActionSheet, { type AnchorRect } from './components/CardActionSheet'
import NoteEditor from './components/NoteEditor'
import SettingsPanel from './components/SettingsPanel'
import PluginLayer from './components/PluginLayer'
import PluginPageHost from './components/PluginPageHost'
import AuthGate from './components/AuthGate'
import TagSheet from './components/TagSheet'
import { initTheme } from './theme'
import { initDensity } from './lib/density'
import { setPageOpener } from './plugin/host'
import { toast, ToastHost } from './ui/toast'
import { DialogHost, promptDlg } from './ui/Dialog'

type View = 'all' | 'archived' | 'trash'

/** 账号状态（v0.8）：单人模式下 auth.multiUser=false，永远不需要登录 */
type AuthState = {
  multiUser: boolean
  needsBootstrap: boolean
  /** v2.3.0：服务端是否允许自助注册 */
  allowRegister?: boolean
  user: { id: string; username: string; role: string } | null
} | null

/**
 * v1.0：把 fetch/HTTP 的原始错误翻译成人话。
 * 以前置顶、归档、删除失败只在控制台打一行，用户点完没反应、以为是自己没点中。
 */
function friendlyError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || '')
  if (/Failed to fetch|NetworkError|Load failed|network/i.test(msg)) return i18n.t('网络不通或服务没起来，稍后重试')
  const m = msg.match(/^(\d{3})/)
  if (m) {
    const code = Number(m[1])
    if (code === 401) return i18n.t('登录已过期，请重新登录')
    if (code === 403) return i18n.t('没有权限做这个操作')
    if (code === 404) return i18n.t('这条便签已经不在了')
    if (code === 413) return i18n.t('内容太大，服务器拒收')
    if (code >= 500) return i18n.t('服务端出错了，稍后重试')
    return i18n.t('请求被拒绝（{{code}}）', { code })
  }
  return i18n.t('操作失败：') + msg.slice(0, 60)
}

/** v0.24：一页 60 条。手机一屏 4~6 张，60 条够滑 10 屏，再多首屏就白付 DOM 成本 */
const PAGE_SIZE = 60

export default function App() {
  const { t } = useTranslation()
  const [notes, setNotes] = useState<Note[]>([])
  const [view, setView] = useState<View>('all')
  const [rawQuery, setRawQuery] = useState('')
  const [query, setQuery] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  // 扩展面板（v1.2）：插件用 api.ui.button() 注册的入口都收在这里
  const [showExt, setShowExt] = useState(false)
  // surface='page' 的插件入口：非空就盖一层整页（v1.2.1）
  const [entryPage, setEntryPage] = useState<ExtensionAction | null>(null)
  const [loading, setLoading] = useState(true)
  const [pageId, setPageId] = useState<string | null>(null)

  /* ================= 返回栈（v2.2.7） =================
   * 手机上从便签里按返回手势，以前是直接退到飞牛首页（整个 app 被退掉），
   * 因为 SPA 从来没往 history 里压过东西，浏览器的栈是空的。
   * 现在每打开一层（编辑器 / 插件页 / 插件弹层 / 设置 / 扩展面板）就压一格，
   * 返回手势先把最上层关掉，栈空了才是"真的要退出"。
   */
  /** v2.3.5：单条便签的操作菜单（2.3.6 改成贴卡片的小浮层，位置由按钮矩形决定）。它是最上层 */
  const [sheet, setSheet] = useState<{ note: Note; anchor: AnchorRect } | null>(null)
  const layered = sheet ? 'sheet' : activeId ? 'editor' : pageId ? 'page' : entryPage ? 'entry' : showSettings ? 'settings' : showExt ? 'ext' : ''
  const shellRef = useRef<string[]>([])
  /** 为了关掉自己刚压的那一格而调用的 history.back()，要吃掉它产生的那次 popstate */
  const selfBackRef = useRef(0)
  /** 这一层是被 popstate 关掉的：那么 effect 里就不要再 back 一次 */
  const closingByPopRef = useRef(false)

  useEffect(() => {
    const top = shellRef.current[shellRef.current.length - 1] || ''
    if (layered && layered !== top) {
      shellRef.current.push(layered)
      try { history.pushState({ mpLayer: layered }, '') } catch { /* 沙箱里可能禁止，忽略 */ }
    } else if (!layered && top) {
      shellRef.current.pop()
      if (closingByPopRef.current) { closingByPopRef.current = false; return }
      selfBackRef.current += 1
      try { history.back() } catch { /* ignore */ }
    }
  }, [layered])

  useEffect(() => {
    const onPop = () => {
      if (selfBackRef.current > 0) { selfBackRef.current -= 1; return }
      const cur = shellRef.current.pop()
      if (!cur) return // 没有层可关 —— 让浏览器照常处理（真的退出）
      closingByPopRef.current = true
      if (cur === 'sheet') setSheet(null)
      else if (cur === 'editor') setActiveId(null)   // 空便签的丢弃由 freshIdRef 那个 effect 兜
      else if (cur === 'page') setPageId(null)
      else if (cur === 'entry') setEntryPage(null)
      else if (cur === 'settings') setShowSettings(false)
      else if (cur === 'ext') setShowExt(false)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  // v2.2.7：插件可以用 api.ui.openPage(id) 直接打开自己的整页
  // （保险箱从「加密」按钮跳进去就靠这个，不用用户再去扩展面板里找）
  useEffect(() => { setPageOpener((id) => setPageId(id)) }, [])
  // 标签面板（v2.0）：手机端标签多的时候横条翻不动，用面板一次看全
  const [showTags, setShowTags] = useState(false)
  // 标签过滤（v0.6）：多选取交集（AND），空数组表示"全部"
  const [tags, setTags] = useState<Tag[]>([])
  const [activeTags, setActiveTags] = useState<string[]>([])
  // 功能开关（v0.7）：界面按开关显隐，服务端也各自校验一遍，前端只是"不显示"
  const [flags, setFlags] = useState<Record<string, boolean>>({})
  const [auth, setAuth] = useState<AuthState>(null)
  const [reloadKey, setReloadKey] = useState(0)
  // v2.3.4：插件改完数据（例如保险箱上锁）后，主列表立即重拉，别让用户看到过期卡片
  useEffect(() => {
    const onChanged = () => setReloadKey((k) => k + 1)
    window.addEventListener('memopad:notes-changed', onChanged)
    return () => window.removeEventListener('memopad:notes-changed', onChanged)
  }, [])
  // 离线（v0.23）：offline 用于顶栏徽标，pending 是还没写进服务端的条数
  const [offline, setOffline] = useState(() => isOffline())
  const [pending, setPending] = useState(0)
  const [loadError, setLoadError] = useState('')
  // v0.24：按需加载。首屏只渲染第一页，滚到底再要下一页，
  // 一万条便签时 DOM 从 500 张卡片降到 60 张，首屏才不卡。
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [, forceUpdate] = useState(0)
  const sentinelRef = useRef<HTMLDivElement>(null)
  /** v2.2.6：刚点＋建出来的那条便签 id，用来判断"空便签该不该丢" */
  const freshIdRef = useRef<string | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const active = useMemo(() => notes.find(n => n.id === activeId) || null, [notes, activeId])

  /* v2.2.6 兜底：点＋建了一条、一个字没写，没点关闭而是直接切去别的便签——
     onClose 不会被调用，这条空卡就留在首页了。这里在"离开它"的时候补一刀。
     只认 freshIdRef 记下的那条，用户自己清空的老便签不碰。 */
  useEffect(() => {
    const id = freshIdRef.current
    if (!id || id === activeId) return
    freshIdRef.current = null
    const n = notes.find(x => x.id === id)
    if (!n) return
    const text = (n.title || '').trim() || (n.content || '').replace(/<[^>]*>/g, '').trim()
    if (text || (n.tags && n.tags.length)) return
    void api.deleteNote(id, true).then(() => setNotes(p => p.filter(x => x.id !== id))).catch(() => {})
    // 只在切换便签时判一次；notes 不进依赖，否则每敲一个字都会重跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId])

  // 身份：先问一次，多用户未登录就直接渲染登录页，别让下面的请求白打一轮 401
  const refreshAuth = useCallback(() => {
    api.me().then(setAuth).catch(() => setAuth({ multiUser: false, needsBootstrap: false, user: null }))
  }, [])
  useEffect(() => { refreshAuth() }, [refreshAuth])
  /**
   * v2.3.2：身份还没问清时不要当成已登录。
   * 原来 auth 为 null 就返回 true，于是首屏立刻打 /api/notes 和 /api/plugins，
   * 未登录状态下必然 401 —— 控制台每次打开都两条红色错误，用户以为坏了。
   */
  const authed = !!auth && (!auth.multiUser || !!auth.user)

  // 设置页里开关一拨、或者登出，都要重新问一次身份
  useEffect(() => {
    const onAuth = () => refreshAuth()
    window.addEventListener('memopad:auth', onAuth)
    return () => window.removeEventListener('memopad:auth', onAuth)
  }, [refreshAuth])

  // 启动即套用上次选的主题（v1.1）：先用 localStorage 缓存把颜色画上，再去后端取最新主题包。
  // 首屏那一帧由 index.html 里的内联脚本负责，这里只做"取最新 + 纠偏"。
  useEffect(() => { initTheme().catch(() => {}); initDensity() }, [])

  // 搜索防抖，避免每敲一个字就打一次接口
  useEffect(() => {
    const timer = setTimeout(() => setQuery(rawQuery.trim()), 250)
    return () => clearTimeout(timer)
  }, [rawQuery])

  // 列表加载：视图或关键词变化就重新拉
  useEffect(() => {
    if (!authed) return
    let cancelled = false
    setLoading(true)
    api.listNotesPage({ view, q: query, tags: activeTags, limit: PAGE_SIZE, offset: 0 })
      .then((page) => {
        if (cancelled) return
        setNotes(page.items); setTotal(page.total); setHasMore(page.hasMore); setLoadError('')
      })
      .catch((err) => {
        console.error(err)
        // v0.23：离线打开页面时 /api 必然失败，如果只是静默空列表，用户会以为数据丢了
        if (!cancelled) setLoadError(t("暂时读不到便签（离线或服务不可达）。已缓存的界面仍可使用，新写的内容会存在本地。"))
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [view, query, activeTags, reloadKey, authed])

  // 下一页：用当前条件再要 offset=已加载条数
  const loadMore = useCallback(() => {
    if (loadingMore || !hasMore) return
    setLoadingMore(true)
    // 记下发起时的条件，回来时如果用户已经切了视图就丢掉结果
    const stamp = `${view}|${query}|${activeTags.join(',')}`
    api.listNotesPage({ view, q: query, tags: activeTags, limit: PAGE_SIZE, offset: notes.length })
      .then((page) => {
        if (`${view}|${query}|${activeTags.join(',')}` !== stamp) return
        setNotes((prev) => {
          // 去重兜底：分页期间有便签被改更新时间，排序会动，同一条可能落到两页里
          const seen = new Set(prev.map((n) => n.id))
          return prev.concat(page.items.filter((n) => !seen.has(n.id)))
        })
        setTotal(page.total); setHasMore(page.hasMore)
      })
      .catch((err) => console.error(err))
      .finally(() => { if (`${view}|${query}|${activeTags.join(',')}` === stamp) setLoadingMore(false) })
  }, [view, query, activeTags, notes.length, hasMore, loadingMore])

  // 哨兵进入视口就加载下一页。比监听 scroll 省事，也不会在滚轮里抖
  useEffect(() => {
    const el = sentinelRef.current
    if (!el || !hasMore) return
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) loadMore()
    }, { rootMargin: '600px 0px' })   // 提前 600px 就开始要，滚动到底时多半已经到了
    io.observe(el)
    return () => io.disconnect()
  }, [hasMore, loadMore])

  // 标签：进页面拉一次；每次便签有增改（notes 变了）再拉一次，计数才准
  const refreshTags = useCallback(() => {
    api.listTags().then(setTags).catch(console.error)
  }, [])
  useEffect(() => {
    if (authed) refreshTags()
  }, [refreshTags, notes.length, authed])

  // 恢复备份后整个库换了，列表、标签、开关都可能是旧值：广播一次重拉（v0.21）
  useEffect(() => {
    const onReload = () => {
      setReloadKey((k) => k + 1)
      refreshTags()
      api.getSettings().then((r) => setFlags(r.flags)).catch(console.error)
    }
    window.addEventListener('memopad:reload', onReload)
    return () => window.removeEventListener('memopad:reload', onReload)
  }, [refreshTags])


  // 开关：启动拉一次；设置页改完会广播一次自定义事件，这里跟着更新
  useEffect(() => {
    const load = () => api.getSettings().then((r) => setFlags(r.flags)).catch(console.error)
    load()
    const onFlags = () => load()
    window.addEventListener('memopad:flags', onFlags)
    return () => window.removeEventListener('memopad:flags', onFlags)
  }, [])

  // 插件系统：启动即加载，toast 也在这里绑定，插件可以直接调
  useEffect(() => {
    bindToast((msg) => {
      toast(msg)
    })
    // 插件加载完会广播，顶栏的插件页面入口要跟着刷新
    return subscribePlugins(() => forceUpdate(n => n + 1))
  }, [])

  // 身份落定后再加载插件：多用户第一帧还没登录，提前拉列表只会 401，
  // 而且 App 不会因为登录而重挂，所以必须挂在 authed 上补这一次（v2.3.1）
  useEffect(() => {
    if (authed) loadPlugins()
    else resetPlugins()
  }, [authed])

  // 整页入口统一成一条：addPage 注册的页面也走 PluginPageHost，
  // 这样博客点进文章能 push 一层、能返回，不用插件自己写 router（v1.2.1）
  const pageEntry: ExtensionAction | null = useMemo(() => {
    if (entryPage) return entryPage
    if (!pageId) return null
    const page = registry.pages.find(p => p.id === pageId)
    if (!page) return null
    // pluginId 在类型上是可选的（registry 里手工注册的页面可能没有），
    // 但没有来源插件的页面进不了插件作用域，也就没法隔离，直接不渲染
    const pid = page.pluginId
    if (!pid) return null
    const pluginApi = getPluginAPI(pid)
    if (!pluginApi) return null
    return {
      id: page.id,
      label: page.label,
      icon: page.icon,
      surface: 'page' as const,
      pluginId: pid,
      pluginName: pluginDisplayName(pid),
      // 包进插件作用域：插件在整页视图里越界改 body 同样会被拦
      render: (host: HTMLElement) => withPlugin(pid, () => page.render!(host, pluginApi)),
    }
  }, [entryPage, pageId, reloadKey])

  // 快捷键：⌘/Ctrl+K 聚焦搜索，⌘/Ctrl+N 新建
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); searchRef.current?.focus() }
      if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); void createNote() }
      if (e.key === 'Escape') setActiveId(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // 点标签是"加进交集"，再点一次退出来；数量随时可以叠到两三个
  function toggleTag(name: string) {
    setActiveTags(prev =>
      prev.some(n => n.toLowerCase() === name.toLowerCase())
        ? prev.filter(n => n.toLowerCase() !== name.toLowerCase())
        : [...prev, name],
    )
  }
  const isTagActive = (name: string) => activeTags.some(n => n.toLowerCase() === name.toLowerCase())

  /**
   * 刷新"待同步"计数。轻量、随时可调，别到处 setState 猜。
   */
  const refreshPending = useCallback(() => {
    countPending().then(setPending).catch(() => setPending(0))
  }, [])

  /**
   * 把队列推上去（v0.23）。成功一条就刷新一次列表，
   * 这样用户在"离线写了 3 条 → 联网"之后能立刻看到它们出现，而不是等下次手刷。
   */
  const syncPending = useCallback(async (silent = true) => {
    const { ok, failed } = await flushPending((input) => api.createNote(input))
    if (ok > 0) {
      setReloadKey((k) => k + 1)
      refreshTags()
      toast(t('已同步 {{n}} 条离线便签', { n: ok }))
    }
    if (failed > 0 && !silent) reportOfflineFailed()
    refreshPending()
  }, [refreshTags])

  function reportOfflineFailed() {
    toast(t("有离线便签同步失败，联网后会再试"))
  }

  /**
   * 离线事件（v0.23）：online 就立刻推队列，offline 只更新徽标。
   * 另外每 30 秒兜底试一次——有些网络（公司代理、VPN）不会触发 online 事件，
   * navigator.onLine 也一直是 true，只能靠真的发请求来判断。
   */
  useEffect(() => {
    const onOnline = () => {
      setOffline(false)
      void syncPending(false)
    }
    const onOffline = () => setOffline(true)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    refreshPending()
    // 启动时如果队列里有东西，先试一次（上次可能是关页面时没同步完）
    void syncPending(true)
    const timer = setInterval(() => { void syncPending(true) }, 30_000)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      clearInterval(timer)
    }
  }, [syncPending, refreshPending])

  /**
   * 接收系统分享（v1.7）
   * ------------------------------------------------------------------
   * 安卓/桌面 PWA 通过 manifest 的 share_target 把 title/text/url 拼到 /share 上，
   * 这里把它落成一条便签，然后把地址还原成 / 并清掉查询串——
   * 为什么要 replaceState：不清掉的话刷新会再建一条重复便签。
   * 为什么正文用纯文本而不是 HTML：分享过来的内容是别人给的，
   * 一旦当 HTML 塞进编辑器就等于给自己开一个 XSS 口子。
   */
  useEffect(() => {
    const path = window.location.pathname
    if (path !== '/share' && path !== '/share/') return
    const q = new URLSearchParams(window.location.search)
    const title = (q.get('title') || '').trim()
    const text = (q.get('text') || '').trim()
    const url = (q.get('url') || '').trim()
    if (!text && !url && !title) {
      window.history.replaceState({}, '', '/')
      return
    }

    // 拼正文：文字在上、链接单独一行，避免长链接把句子挤断
    const parts: string[] = []
    if (text && text !== title) parts.push(text)
    if (url && !text.includes(url)) parts.push(url)
    const content = parts.join('\n\n')
    // 标题：优先用对方给的 title，其次取正文首行前 40 字，都没有就留空（编辑器会自己推）
    const autoTitle = title || content.split('\n')[0].slice(0, 40)

    window.history.replaceState({}, '', '/')

    void (async () => {
      try {
        const note = await api.createNote({ title: autoTitle, content })
        setNotes(prev => [note, ...prev])
        setActiveId(note.id)
        toast(t("已从分享创建便签"))
      } catch {
        // 离线/网络失败：进离线队列，别让用户白分享一次
        await addPending({ title: autoTitle, content })
        refreshPending()
        toast(t("当前离线，分享内容已存本地，联网后自动同步"))
      }
    })()
    // 只在首屏跑一次：这条逻辑依赖 window.location，不该跟着任何 state 反复执行
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function createNote() {
    // 离线时不要"点了没反应"：直接进队列，告诉用户已经记住了（v0.23）
    try {
      const note = await api.createNote({ content: '' })
      // v2.2.6：记下这条是"刚点＋建出来的"。关闭编辑器时如果还是空的，就硬删掉，
      // 不然点了＋又不想写，主页上会多一张空卡片（用户反馈最多的那条）。
      freshIdRef.current = note.id
      setNotes(prev => [note, ...prev])
      setActiveId(note.id)
    } catch {
      await addPending({ title: '', content: '' })
      refreshPending()
      toast(t("当前离线，已存到本地，联网后自动同步"))
    }
  }

  // 分享（v0.9）：建一条只读链接，直接塞进剪贴板，别让人再去点一次"复制"
  /**
   * 双链跳转（v0.14）：正文里点 [[标题]] 时按标题找便签。
   * 先用本地已加载列表匹配（快），找不到再问服务端搜一次。
   * 标题重复时取最近更新的那条——和 wiki 的直觉一致。
   */
  const openByTitle = useCallback(async (title: string) => {
    const want = title.trim().toLowerCase()
    if (!want) return
    const hit = notes.find(n => (n.title || '').toLowerCase() === want)
    if (hit) { setActiveId(hit.id); return }
    try {
      const list = await api.listNotes({ q: title })
      const exact = list.find(n => (n.title || '').toLowerCase() === want) || list[0]
      if (exact) setActiveId(exact.id)
      else {
        toast(t('找不到「{{title}}」这条便签', { title }))
      }
    } catch {
      toast(t("查找失败"))
    }
  }, [notes])

  async function shareNote(note: Note) {
    try {
      const res = await api.createShare('note', note.id)
      const url = new URL(res.url, window.location.origin).toString()
      try {
        await navigator.clipboard.writeText(url)
        toast(t("只读链接已复制"))
      } catch {
        await promptDlg({ title: t("手动复制"), message: t("浏览器不许直接写剪贴板，长按下面这段文字复制"), defaultValue: url })
      }
    } catch (err) {
      toast(t("分享失败：") + (err as Error).message, 'error')
    }
  }

  function replaceNote(next: Note) {
    setNotes(prev => prev.map(n => (n.id === next.id ? next : n)))
  }

  async function act(note: Note, action: 'pin' | 'archive' | 'delete' | 'restore' | 'hard' | 'copy' | 'color', color?: string) {
    try {
      await actInner(note, action, color)
    } catch (err) {
      console.error(err)
      toast(friendlyError(err))
    }
  }

  async function actInner(note: Note, action: 'pin' | 'archive' | 'delete' | 'restore' | 'hard' | 'copy' | 'color', color?: string) {
    if (action === 'copy') {
      await navigator.clipboard.writeText(note.contentText || '')
      toast(t('note.copy') + ' ✓')
      return
    }
    if (action === 'hard') return void api.deleteNote(note.id, true).then(() => setNotes(p => p.filter(n => n.id !== note.id)))
    if (action === 'delete') {
      await api.deleteNote(note.id)
      setNotes(p => p.filter(n => n.id !== note.id))
      setActiveId(null)
      return
    }
    if (action === 'color') {
      const next = await api.patchNote(note.id, { color: color || 'default' })
      replaceNote(next)
      return
    }
    const patch =
      action === 'pin' ? { pinned: !note.pinned } :
      action === 'archive' ? { archived: !note.archived } :
      { restore: true } as any
    const next = await api.patchNote(note.id, patch as any)
    // 归档/恢复后当前视图里不再显示，直接重拉列表最省心
    if (action === 'archive' || action === 'restore') {
      setNotes(p => p.filter(n => n.id !== next.id))
      setActiveId(null)
    } else {
      replaceNote(next)
    }
  }

  const emptyText = query ? t('empty.search')
    : view === 'archived' ? t('empty.archived')
    : view === 'trash' ? t('empty.trash')
    : t('empty.all')

  // 多用户且未登录：整页交给登录组件，主界面一概不渲染（也就不会去请求数据）
  if (auth?.multiUser && !auth.user) {
    return <AuthGate needsBootstrap={auth.needsBootstrap} allowRegister={auth.allowRegister} onDone={refreshAuth} />
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot" />
          <span className="brand-name">{t('app.name')}</span>
        </div>

        <div className="search">
          {/* v2.1：原来是实心 fill 的放大镜，16px 下圆形和手柄糊成一团墨点，
              手机截图里被当成"搜索框左边有个圆点"。改线条版并放大到 18px。 */}
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" aria-hidden>
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="M15.2 15.2 20 20" />
          </svg>
          <input
            ref={searchRef}
            value={rawQuery}
            onChange={e => setRawQuery(e.target.value)}
            placeholder={t('action.search')}
            aria-label={t('action.search')}
          />
        </div>

        <div className="topbar-right">
          {registry.pages.length > 0 && (
            <div className="page-entries">
              {registry.pages.map(pg => (
                <button
                  key={pg.id}
                  className="icon-btn"
                  title={pg.label}
                  onClick={() => setPageId(pg.id)}
                >{pg.icon || pg.label.slice(0, 1)}</button>
              ))}
            </div>
          )}
          {(registry.actions.length > 0 || registry.pages.length > 0) && (
            <button
              className="icon-btn ext-btn"
              onClick={() => setShowExt(true)}
              title={t("扩展")}
              aria-label={t("扩展")}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
                <path d="M4 4h7v7H4V4Zm9 0h7v7h-7V4ZM4 13h7v7H4v-7Zm9 0h7v7h-7v-7Z" fill="currentColor" />
              </svg>
            </button>
          )}
          <button className="icon-btn" onClick={() => setShowSettings(true)} title={t('action.settings')}>
            <svg viewBox="0 0 24 24" width="18" height="18"><path d="M12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Zm8-3.5c0-.5 0-1-.1-1.4l2-1.6-2-3.4-2.4 1a8 8 0 0 0-2.4-1.4L14.7 2H9.3l-.4 2.6A8 8 0 0 0 6.5 6L4 5 2 8.4l2 1.6a8.6 8.6 0 0 0 0 2.9l-2 1.6L4 18l2.4-1a8 8 0 0 0 2.4 1.4l.4 2.6h5.4l.4-2.6a8 8 0 0 0 2.4-1.4l2.4 1 2-3.4-2-1.6c.1-.4.1-.9.1-1.4Z" fill="currentColor"/></svg>
          </button>
          <button className="primary-btn" onClick={createNote}>
            <svg viewBox="0 0 24 24" width="16" height="16"><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z" fill="currentColor"/></svg>
            <span>{t('action.new')}</span>
          </button>
        </div>
      </header>

      {/* v2.2.6：这一行页签整行删掉了。
          用户的判断是"首页只留搜索、列表、随手记"——归档和回收站一个月也点不到一次，
          却天天占着首屏最好的一条横线。现在它们挪进「扩展」面板，只有真的在归档/回收站里
          才显示下面这条返回带（不然进去就不知道自己在哪、也回不去）。 */}
      {view !== 'all' && (
        <div className="view-bar">
          <button className="view-pill" onClick={() => setView('all')}>
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"
              strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M14.5 5 7.5 12l7 7" />
            </svg>
            全部
          </button>
          <span className="view-title">{t(`view.${view}`)}</span>
        </div>
      )}

      {/* 离线 / 待同步提示条（v0.23）：有状态才出现，平时不占屏 */}
      {(offline || pending > 0) && (
        <div className="offline-bar">
          <span>{offline ? t("当前离线") : t("待同步")}</span>
          {pending > 0 && <span className="ob-count">{pending} 条</span>}
          <span className="ob-tip">{offline ? t("写下的便签会存在本地") : t("联网后会自动上传")}</span>
          <button className="mini-btn" onClick={() => void syncPending(false)} disabled={offline || pending === 0}>
            立即同步
          </button>
        </div>
      )}

      {tags.length > 0 && (
        <nav className="tagbar" aria-label={t("标签")}>
          {/* 两段式（v2.0）：左边可横滚的 chip 区，右边固定的"标签"按钮。
              以前两者在同一个滚动容器里，按钮 sticky 会盖住第 4、5 个 chip。 */}
          <div className="tag-scroll">
          {/* v2.1：删掉了原来第一颗"全部"chip —— 它和上方状态行的"全部"同名不同义，
              两个胶囊长得又像，用户分不清谁管状态谁管标签。
              现在约定：没有 chip 高亮 = 未按标签筛选；有筛选时首位出现"✕"用来清除。 */}
          {activeTags.length > 0 && (
            <button
              className="tag-chip tag-clear"
              onClick={() => setActiveTags([])}
              title={activeTags.map(tag => '#' + tag).join(' ')}
            >
              ✕ 清除{activeTags.length > 1 ? ` ${activeTags.length}` : ''}
            </button>
          )}
          {tags.map(tag => (
            <button
              key={tag.id}
              className={`tag-chip ${isTagActive(tag.name) ? 'active' : ''} ${flags.tagColors && tag.color && tag.color !== 'default' ? 'tag-tinted tag-' + tag.color : ''}`}
              onClick={() => toggleTag(tag.name)}
              title={t('{{n}} 条 · 可多选，取同时具备', { n: tag.count })}
            >
              #{tag.name}<span className="tag-count">{tag.count}</span>
            </button>
          ))}
          </div>
          {/* 手机端固定在最右，标签再多也能一键看全。
              v2.1：文案从"标签"改成"标签 N"（N=标签总数），原来光秃秃一个"标签"
              和左边 #标签 chip 长得同族，分不清是"管理标签"还是"再多一个 #标签"。 */}
          <button className="tag-more" onClick={() => setShowTags(true)} aria-label={t('全部标签（共 {{n}} 个）', { n: tags.length })}>
            标签<span className="tag-more-n">{tags.length}</span>
          </button>
        </nav>
      )}

      {loadError && (
        <div className="load-error">{loadError}</div>
      )}

      <main className="wall">
        {/* 首屏加载：骨架卡占位（v1.8），加载完成后与真实卡片同一网格、同一位置 */}
        {loading && notes.length === 0 ? (
          <div className="grid" aria-busy="true" aria-label={t('app.tagline')}>
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="card skel-card">
                {/* 每条便签约三分之一带图，骨架也照这个比例出图区。
                    v2.3.5：结构从 2.x 的"通栏大图在上"改成 3.0 的"左文右 76 缩略图"，
                    否则骨架 240px 高、真卡 110px 高，加载完整个列表会往上跳一屏。 */}
                <div className="skel-body">
                  <div className="skel skel-title" />
                  <div className="skel skel-line" />
                  <div className="skel skel-line short" />
                  <div className="skel skel-line" />
                  <div className="skel skel-foot" />
                </div>
                {i % 3 === 0 && <div className="skel skel-thumb" />}
              </div>
            ))}
          </div>
        ) : null}
        {!loading && notes.length === 0 ? <div className="empty">{emptyText}</div> : null}
        <div className="grid">
          {notes.map(note => (
            <NoteCard
              key={note.id}
              note={note}
              query={query}
              onOpen={() => setActiveId(note.id)}
              onOpenOps={(rect) => setSheet({ note, anchor: rect })}
            />
          ))}
        </div>

        {/* 分页哨兵：进入视口触发下一页；加载中显示一行灰字，别让用户以为卡住了 */}
        {hasMore ? (
          <div className="load-more" ref={sentinelRef}>
            {loadingMore ? t('正在加载…') : t('继续下滑还有 {{n}} 条', { n: Math.max(total - notes.length, 0) })}
          </div>
        ) : notes.length > PAGE_SIZE ? (
          <div className="load-more end">已经到底了 · 共 {total} 条</div>
        ) : null}
      </main>

      {active && (
        <NoteEditor
          key={active.id}
          note={active}
          onSaved={replaceNote}
          onClose={(empty) => {
            const id = active.id
            setActiveId(null)
            // 只有"这次点＋建出来、并且一个字都没写"的才丢弃；用户自己清空的老便签不动
            if (empty && freshIdRef.current === id) {
              freshIdRef.current = null
              api.deleteNote(id, true)
                .then(() => setNotes(p => p.filter(n => n.id !== id)))
                .catch(() => {})
            } else if (freshIdRef.current === id) {
              freshIdRef.current = null
            }
          }}
          onShare={shareNote}
          flags={flags}
          onOpenTitle={openByTitle}
        />
      )}



      {/* 移动端快速捕捉（v0.23）：CSS 里只在窄屏显示 */}
      {!active && !pageId && (
        <QuickCapture
          onSaved={() => { setReloadKey(k => k + 1); refreshTags() }}
          onQueued={refreshPending}
        />
      )}

      {/* 插件 DOM 宿主（v1.2）：弹窗层 + 扩展面板 + 槽位 */}
      <PluginLayer
        open={showExt}
        onClose={() => setShowExt(false)}
        onOpenPage={(e) => setEntryPage(e)}
        pages={registry.pages.map((pg) => ({ id: pg.id, label: pg.label, icon: pg.icon }))}
        onOpenPageId={(id) => setPageId(id)}
        currentView={view}
        onOpenView={(v) => { setShowExt(false); setView(v) }}
      />
      <PluginPageHost
        entry={pageEntry}
        onClose={() => { setEntryPage(null); setPageId(null) }}
      />

      <TagSheet
        open={showTags}
        tags={tags}
        active={activeTags}
        total={total}
        onToggle={toggleTag}
        onClear={() => setActiveTags([])}
        onClose={() => setShowTags(false)}
      />

      {showSettings && (
        <SettingsPanel
          onClose={() => setShowSettings(false)}
          onDataChanged={() => setReloadKey((n) => n + 1)}
          auth={auth}
          onAuthChanged={refreshAuth}
        />
      )}

      {sheet && (
        <CardActionSheet
          note={sheet.note}
          anchor={sheet.anchor}
          view={view}
          onAction={act}
          onClose={() => setSheet(null)}
        />
      )}

      <ToastHost />
      <DialogHost />
    </div>
  )
}
