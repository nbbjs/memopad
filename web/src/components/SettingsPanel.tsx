import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LANGS } from '../i18n'
import { api } from '../api'
import { toast } from '../ui/toast'
import { confirmDlg, promptDlg } from '../ui/Dialog'
import Select from '../ui/Select'
import type { PluginManifest } from '../plugin/types'
import { registry, subscribePlugins } from '../plugin/host'
import { getThemeId, getThemeMode, setTheme, initTheme, type ThemeMode, type ThemePack } from '../theme'
import { applyDensity, getDensity, DENSITY_LABEL, type Density } from '../lib/density'
import { APP_VERSION, APP_LICENSE } from '../version'
import type { FlagDef, RestoreInspect, RestoreLogLine, AttachmentStats } from '../api'
import type { Tag } from '../plugin/types'

/** 便签底色（和 NoteCard 里的颜色名保持一致） */
const COLORS: Array<[string, string]> = [
  ['default', '默认'],
  ['yellow', '黄'],
  ['green', '绿'],
  ['blue', '蓝'],
  ['pink', '粉'],
  ['purple', '紫'],
]
/** 下拉里的小色点：直接用卡片色 token，跟便签墙上的色带同源，不另写一套色值 */
const colorDot = (id: string) => (id === 'default' ? 'var(--surface-2)' : `var(--card-${id})`)

type Props = {
  onClose: () => void
  onDataChanged?: () => void
  /** 账号状态（v0.8）：多用户未开启时是 null，账号分区整块不出现 */
  auth?: { multiUser: boolean; needsBootstrap: boolean; user: { id: string; username: string; role: string } | null } | null
  onAuthChanged?: () => void
}

export default function SettingsPanel({ onClose, onDataChanged, auth, onAuthChanged }: Props) {
  const { t, i18n } = useTranslation()
  const [plugins, setPlugins] = useState<PluginManifest[]>([])
  const [loading, setLoading] = useState(true)
  const [copied, setCopied] = useState<string | null>(null)
  // 插件日志（v0.20）：点"日志"时现场拉一次，不轮询
  const [logsOf, setLogsOf] = useState<string | null>(null)
  // 插件安装（v1.6）：上传中 / 结果提示 / 待确认的冲突包
  const [installing, setInstalling] = useState(false)
  const [installMsg, setInstallMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [logs, setLogs] = useState<Array<{ t: string; level: string; msg: string }>>([])
  // 主题（v1.1）：主题包 × 模式两个维度，都来自 /api/themes
  const [themePacks, setThemePacks] = useState<ThemePack[]>([])
  const [themeId, setThemeIdState] = useState<string>(getThemeId())
  // 卡片密度（v2.0）：只影响卡片墙，立即生效，存 localStorage
  const [density, setDensityState] = useState<Density>(getDensity())
  // 缩略图回填（v2.0）：存量图补图，一次 30 张，循环到 remaining=0
  const [thumbBusy, setThumbBusy] = useState(false)
  const [thumbMsg, setThumbMsg] = useState('')
  const [themeMode, setThemeModeState] = useState<ThemeMode>(getThemeMode())
  const [tags, setTags] = useState<Tag[]>([])
  const [tagBusy, setTagBusy] = useState(false)
  // 开关（v0.7）：定义由服务端下发，这里只管渲染和写回
  const [flags, setFlags] = useState<Record<string, boolean>>({})
  const [flagDefs, setFlagDefs] = useState<FlagDef[]>([])
  // 撤销条：批量操作后出现，60 秒后自己消失，token 一次性
  const [undoState, setUndoState] = useState<{ token: string; label: string } | null>(null)
  const [users, setUsers] = useState<Array<{ id: string; username: string; role: string }>>([])
  const [shares, setShares] = useState<Array<{
    slug: string; kind: string; targetId: string; title: string | null
    hasPassword: boolean; expiresAt: string | null; views: number; url: string
  }>>([])
  // 站点分享表单（v0.10）：勾几个标签 + 起个名字，就能变成一个带目录的小站点
  const [siteOpen, setSiteOpen] = useState(false)
  const [siteTitle, setSiteTitle] = useState('')
  const [siteTags, setSiteTags] = useState<string[]>([])
  const [siteDays, setSiteDays] = useState(0)
  const [sitePwd, setSitePwd] = useState('')
  const [siteBusy, setSiteBusy] = useState(false)
  // 备份（v0.13）
  const [backups, setBackups] = useState<Array<{ name: string; createdAt: string; bytes: number; files: number }>>([])
  const [backupBusy, setBackupBusy] = useState(false)
  // 远端备份（v0.15）：口令只进不出，回显永远只有一个"已设置"
  const [remote, setRemote] = useState({ url: '', user: '', dir: 'memopad', hasPassword: false })
  const [remotePass, setRemotePass] = useState('')
  const [remoteBusy, setRemoteBusy] = useState(false)
  // 存储 / 附件（v1.7）
  const [stats, setStats] = useState<AttachmentStats | null>(null)
  const [orphBusy, setOrphBusy] = useState(false)
  const [, forceUpdate] = useState(0)
  const sectionsRef = useRef<HTMLDivElement>(null)
  const pluginFileRef = useRef<HTMLInputElement>(null)
  /** 冲突时暂存那个包：用户点"仍然覆盖"时直接重发，不用再选一次文件 */
  const conflictFileRef = useRef<File | null>(null)

  // 开关 + 标签：进设置页各拉一次
  useEffect(() => {
    api.getSettings()
      .then((r) => { setFlags(r.flags); setFlagDefs(r.definitions) })
      .catch(console.error)
  }, [])
  // 主题包列表（v1.1）：initTheme 会顺手把当前主题再应用一次并写缓存，返回的就是列表
  useEffect(() => {
    initTheme().then((packs) => {
      setThemePacks(packs)
      setThemeIdState(getThemeId())
      setThemeModeState(getThemeMode())
    }).catch(() => {})
    // 其它地方改了主题（比如将来顶栏的快捷切换）时，这两个控件要跟着走
    const sync = () => { setThemeIdState(getThemeId()); setThemeModeState(getThemeMode()) }
    window.addEventListener('memopad:theme', sync)
    return () => window.removeEventListener('memopad:theme', sync)
  }, [])

  // 撤销条 60 秒自动消失，和服务端的 TTL 对齐（服务端才是权威，这里只是别让按钮一直挂着）
  useEffect(() => {
    if (!undoState) return
    const timer = setTimeout(() => setUndoState(null), 60_000)
    return () => clearTimeout(timer)
  }, [undoState])

  // 分享清单（v0.9）：开关关掉时接口会 403，这里静默当作空
  const reloadShares = () => {
    api.listShares().then(setShares).catch(() => setShares([]))
  }
  useEffect(() => { reloadShares() }, [flags.share])

  const reloadBackups = () => {
    if (!flags.backup) return
    api.listBackups().then((r) => setBackups(r.backups)).catch(() => setBackups([]))
  }
  useEffect(() => { reloadBackups() }, [flags.backup])
  useEffect(() => { void loadStats() }, [])
  useEffect(() => {
    if (!flags.backup) return
    api.getRemote().then((r) => setRemote(r.config)).catch(() => {})
  }, [flags.backup])

  /** 保存 WebDAV 配置（v0.15）：口令留空表示不改 */
  async function saveRemote() {
    setRemoteBusy(true)
    try {
      const r = await api.saveRemote({
        url: remote.url,
        user: remote.user,
        dir: remote.dir,
        ...(remotePass ? { pass: remotePass } : {}),
      })
      setRemote(r.config)
      setRemotePass('')
      toast(t("已保存。可以把\"备份推送远端\"开关打开了。"))
    } catch (err) {
      toast(t("保存失败：") + (err as Error).message, 'error')
    } finally {
      setRemoteBusy(false)
    }
  }

  async function pushOne(name: string) {
    try {
      const r = await api.pushBackup(name)
      toast(t('已推送到远端：{{name}}（{{size}}）', { name: r.remote.filename, size: fmtBytes(r.remote.bytes) }))
    } catch (err) {
      toast(t("推送失败：") + (err as Error).message, 'error')
    }
  }

  // 小于 1KB 直接显示字节数：附件统计里出现"0 KB"会让人以为没东西
  const fmtBytes = (n: number) =>
    n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B'

  async function backupNow() {
    setBackupBusy(true)
    try {
      const r = await api.createBackup()
      reloadBackups()
      toast(t('备份完成：{{name}}\n{{n}} 个文件，{{size}}', { name: r.backup.name, n: r.backup.files, size: fmtBytes(r.backup.bytes) }))
    } catch (err) {
      toast(t("备份失败：") + (err as Error).message, 'error')
    } finally {
      setBackupBusy(false)
    }
  }

  async function removeBackup(name: string) {
    if (!await confirmDlg(t("删除这份备份？删了就找不回来了。"))) return
    await api.deleteBackup(name)
    reloadBackups()
  }

  /* ---- 存储 / 附件维护（v1.7）----
     为什么放在设置里而不是主页：这是"半年看一次"的维护动作，
     放到主页会变成常驻噪音（也是你定的：工具类入口别抢主页位置）。 */
  async function loadStats() {
    try {
      setStats(await api.attachmentStats())
    } catch {
      setStats(null)
    }
  }

  /**
   * 缩略图回填（v2.0）
   * 为什么循环调：一张图几百毫秒，几百张图放一个请求里必超时；
   * 每次 30 张、返回 remaining，补完就停。启动时后端也会自动跑一遍，
   * 这个按钮是给"刚导入一堆老便签"的场景用的。
   */
  async function backfillNow() {
    setThumbBusy(true); setThumbMsg('')
    let done = 0
    try {
      for (let i = 0; i < 40; i++) {
        const r = await api.backfillThumbs(30)
        done += r.done
        if (r.remaining <= 0 || (r.done === 0 && r.failed === 0)) {
          setThumbMsg(t('完成：新生成 {{done}} 张缩略图', { done }) + (r.remaining > 0 ? t('，还有 {{n}} 张待下次', { n: r.remaining }) : ''))
          break
        }
        setThumbMsg(t('已生成 {{done}} 张，还剩 {{n}} 张…', { done, n: r.remaining }))
      }
      await loadStats()
    } catch (err) {
      setThumbMsg(t("回填失败：") + (err as Error).message)
    } finally {
      setThumbBusy(false)
    }
  }

  /** 清理孤儿：先 dryRun 报数字 → 确认 → 真删 → 刷新。
   *  为什么要 dryRun 这一趟：删文件不可撤销，先让用户看到"要删几个、能省多少"再点头。 */
  async function cleanOrphans() {
    setOrphBusy(true)
    try {
      const pre = await api.cleanOrphans({ all: true }, true)
      const n = pre.willDelete?.count || 0
      if (!n) {
        toast(t("没有可清理的孤儿文件。"))
        await loadStats()
        return
      }
      const ok = await confirmDlg(
        t('将删除 {{n}} 个没有任何便签引用的文件，释放约 {{size}}。', { n, size: fmtBytes(pre.willDelete!.bytes) }) +
          '\n\n' + t('原因是历史上"彻底删除便签"只删了库里的记录、没删盘上的图。') +
          '\n' + t("删除后不可恢复（备份里还有一份）。继续？"),
      )
      if (!ok) return
      const r = await api.cleanOrphans({ all: true })
      toast(t('已删除 {{n}} 个文件，释放 {{size}}。', { n: r.deleted, size: fmtBytes(r.freed || 0) }))
      await loadStats()
    } catch (err) {
      toast(t("清理失败：") + (err as Error).message, 'error')
    } finally {
      setOrphBusy(false)
    }
  }

  /** 清空回收站：软删的便签图片还在盘上，这一步才真正释放 */
  async function emptyTrashNow() {
    const c = stats?.trash
    if (!await confirmDlg(t('清空回收站？{{n}} 张图（约 {{size}}）会被一起删掉，不可恢复。', { n: c?.count || 0, size: fmtBytes(c?.bytes || 0) }))) return
    setOrphBusy(true)
    try {
      const r = await api.emptyTrash()
      toast(t('已清空：{{notes}} 条便签，{{files}} 个文件。', { notes: r.notes, files: r.filesDeleted }))
      await loadStats()
    } catch (err) {
      toast(t("清空失败：") + (err as Error).message, 'error')
    } finally {
      setOrphBusy(false)
    }
  }

  /* ---- 恢复（v0.21）----
     流程刻意两步：先体检（inspect）把包里内容摊开，再选模式写入。
     覆盖模式是不可逆的破坏性操作，所以确认文案里写清楚"现有 N 条会没"。 */
  const restoreFileRef = useRef<HTMLInputElement>(null)
  const [inspect, setInspect] = useState<RestoreInspect | null>(null)
  const [restoreMode, setRestoreMode] = useState<'replace' | 'merge'>('replace')
  const [restoreBusy, setRestoreBusy] = useState(false)
  const [restoreMsg, setRestoreMsg] = useState('')
  const [restoreLog, setRestoreLog] = useState<RestoreLogLine[]>([])
  const [restoreSource, setRestoreSource] = useState<'upload' | 'local'>('upload')

  async function inspectUpload(file: File) {
    setRestoreBusy(true)
    setRestoreMsg('')
    try {
      const r = await api.restoreInspect(file)
      setInspect(r.inspect)
      setRestoreSource('upload')
    } catch (err) {
      toast(t("这份包读不了：") + (err as Error).message, 'error')
    } finally {
      setRestoreBusy(false)
    }
  }

  async function inspectLocal(name: string) {
    setRestoreBusy(true)
    setRestoreMsg('')
    try {
      const r = await api.restoreLocalInspect(name)
      setInspect(r.inspect)
      setRestoreSource('local')
    } catch (err) {
      toast(t("这份备份读不了：") + (err as Error).message, 'error')
    } finally {
      setRestoreBusy(false)
    }
  }

  const loadRestoreLog = () => api.restoreLog(8).then((r) => setRestoreLog(r.log)).catch(() => setRestoreLog([]))

  async function applyRestore() {
    if (!inspect) return
    const mine = inspect.dbs[0]
    const tip =
      restoreMode === 'replace'
        ? t('覆盖恢复：当前所有便签、标签、附件记录会被删除，换成备份里的 {{n}} 条。\n\n写入前会自动把当前数据备份成一份（可回退）。继续？', { n: mine?.notes ?? 0 })
        : t('合并恢复：保留现有数据，只补入备份里没有的 {{n}} 条（同名标签会复用）。继续？', { n: mine?.notes ?? 0 })
    if (!await confirmDlg(tip)) return
    setRestoreBusy(true)
    setRestoreMsg('')
    try {
      const r = await api.restoreApply(inspect.token, restoreMode, restoreSource)
      setInspect(null)
      setRestoreMsg(
        t('完成：写入 {{inserted}} 条，跳过 {{skipped}} 条，新增标签 {{tags}} 个，附件 {{files}} 个。恢复前的数据已存为备份 {{pre}}。',
          { inserted: r.inserted, skipped: r.skipped, tags: r.tagsAdded, files: r.attachments, pre: r.preBackup }),
      )
      reloadBackups()
      void loadRestoreLog()
      // 库变了，页面上的便签列表必须重拉，否则还显示旧数据
      window.dispatchEvent(new CustomEvent('memopad:reload'))
    } catch (err) {
      toast(t("恢复失败：") + (err as Error).message, 'error')
    } finally {
      setRestoreBusy(false)
    }
  }

  // 用户清单：只有管理员看得到（服务端也会再挡一道 403）
  const reloadUsers = () => {
    if (!auth?.multiUser || auth.user?.role !== 'admin') return
    api.listUsers().then(setUsers).catch(console.error)
  }
  useEffect(() => { reloadUsers() }, [auth?.multiUser, auth?.user?.role])

  // 标签清单：进设置页拉一次，任何标签操作完成后再拉，计数才准
  const reloadTags = () => api.listTags().then(setTags).catch(console.error)
  useEffect(() => { void reloadTags() }, [])

  /** 拉插件清单：首次进面板、安装、卸载后都要用 */
  const loadPlugins = () => api.listPlugins()
    .then(setPlugins)
    .catch(console.error)
    .finally(() => setLoading(false))

  useEffect(() => { void loadPlugins() }, [])

  // 插件加载完会广播；设置页里的插件分区要跟着出现
  useEffect(() => subscribePlugins(() => forceUpdate(n => n + 1)), [])

  // 每个分区交给插件自己渲染
  useEffect(() => {
    const box = sectionsRef.current
    if (!box) return
    box.innerHTML = ''
    for (const sec of registry.settings) {
      const wrap = document.createElement('section')
      wrap.className = 'drawer-section'
      const h = document.createElement('h3')
      h.textContent = sec.label
      wrap.appendChild(h)
      const body = document.createElement('div')
      body.className = 'plugin-settings-body'
      wrap.appendChild(body)
      box.appendChild(wrap)
      try {
        sec.render(body, { id: sec.pluginId || '', version: '' } as any)
      } catch (err) {
        body.textContent = t("插件分区渲染失败：") + (err as Error).message
      }
    }
  }, [loading, registry.settings.length])

  async function toggle(p: PluginManifest) {
    const next = await api.patchPlugin(p.id, { enabled: !p.enabled })
    setPlugins(prev => prev.map(x => x.id === p.id ? { ...x, enabled: next.enabled } : x))
  }

  /** 保存某个插件的设置项（v0.20）：整份 settings 回传，服务端只合并 */
  async function patchSettings(id: string, patch: Record<string, unknown>) {
    const p = plugins.find(x => x.id === id)
    const merged = { ...(p?.settings || {}), ...patch }
    const res = await api.patchPlugin(id, { settings: merged })
    setPlugins(prev => prev.map(x => x.id === id ? { ...x, settings: res.settings } : x))
  }

  /**
   * 安装 / 更新插件（v1.6）
   * ------------------------------------------------------------------
   * 冲突（服务端 409 + code=conflict）在这里不是错误，而是"要你拍一下板"：
   * 提示已装哪个版本、包里是哪个版本，确认后带 force 重发同一个 File。
   */
  async function installPlugin(file: File, force = false) {
    setInstalling(true)
    setInstallMsg(null)
    try {
      const r = await api.installPlugin(file, force)
      conflictFileRef.current = null
      setInstallMsg({
        kind: 'ok',
        text: r.action === 'updated'
          ? t('已更新 {{name}}：v{{from}} → v{{to}}', { name: r.name, from: r.prevVersion || '?', to: r.version })
          : t('已安装 {{name}} v{{ver}}（{{files}} 个文件，{{size}}KB）',
              { name: r.name, ver: r.version, files: r.fileCount, size: (r.bytes / 1024).toFixed(0) }),
      })
      // 列表要重拉：新插件可能带路由、设置项、自定义类型
      void loadPlugins()
    } catch (err) {
      const e = err as Error & { code?: string; detail?: any }
      if (e.code === 'conflict' && e.detail) {
        conflictFileRef.current = file
        setInstallMsg({
          kind: 'err',
          text: t('{{id}} 已经装了 v{{old}}，这个包里是 v{{next}}。', { id: e.detail.id, old: e.detail.installed || '?', next: e.detail.incoming }) +
            t('版本没有更高，不会自动覆盖。确认要覆盖就点下面的按钮。'),
        })
      } else {
        setInstallMsg({ kind: 'err', text: e.message })
      }
    } finally {
      setInstalling(false)
    }
  }

  /** 从选择的文件或拖进来的文件取 zip */
  function pickPluginFile(files: FileList | null) {
    const f = files?.[0]
    if (!f) return
    if (!/\.zip$/i.test(f.name)) {
      setInstallMsg({ kind: 'err', text: t('只接受 .zip 安装包') })
      return
    }
    void installPlugin(f)
  }

  async function uninstallPlugin(id: string, name: string) {
    if (!await confirmDlg(t('卸载「{{name}}」？\n\n只删插件代码。它存的数据（设置、上传的文件）会保留，重新装回来还能接上。', { name }))) return
    try {
      const r = await api.uninstallPlugin(id, false)
      // v2.1.3：安装提示在页面顶部，人在列表中间点卸载根本看不见 → 改成贴操作点的 toast
      toast(t('已卸载 {{name}}（删除 {{n}} 个文件，数据已保留）', { name, n: r.removedFiles }))
      void loadPlugins()
    } catch (err) {
      toast(t("卸载失败：") + (err as Error).message, 'error')
    }
  }

  /** 拉插件最近日志（v0.20）：点了才请求，不做轮询，日志多也不卡 */
  async function openLogs(id: string) {
    setLogsOf(id)
    try {
      setLogs(await api.pluginLogs(id, 100))
    } catch {
      setLogs([])
    }
  }

  async function copyToken(p: PluginManifest) {
    if (!p.routeToken) return
    try {
      await navigator.clipboard.writeText(p.routeToken)
      setCopied(p.id)
      setTimeout(() => setCopied(null), 1500)
    } catch {
      /* 浏览器拒绝剪贴板时忽略 */
    }
  }

  async function rotateToken(p: PluginManifest) {
    if (!await confirmDlg(t('重置「{{name}}」的访问令牌？旧地址会立即失效。', { name: p.name }))) return
    const res = await api.rotatePluginToken(p.id)
    setPlugins(prev => prev.map(x => x.id === p.id ? { ...x, routeToken: res.token } : x))
  }

  async function renameTag(tag: Tag) {
    const name = await promptDlg({ title: t("重命名标签"), message: t('把「{{name}}」改成：', { name: tag.name }), defaultValue: tag.name })
    if (!name || name.trim() === tag.name) return
    try {
      await api.renameTag(tag.id, name.trim())
      await reloadTags()
    } catch (err) {
      toast(t("改名失败：") + (err as Error).message + t("（可能重名了）"), 'error')
    }
  }

  async function mergeTag(tag: Tag) {
    const name = await promptDlg({ title: t("合并标签"), message: t('把「{{name}}」并入哪个标签？', { name: tag.name }), placeholder: t("输入已存在的标签名") })
    if (!name) return
    const target = tags.find(x => x.name.toLowerCase() === name.trim().toLowerCase())
    if (!target) return toast(t("没有这个标签，先新建再来合并"))
    if (!await confirmDlg(t('「{{a}}」下的便签会全部并到「{{b}}」，原标签消失。继续？', { a: tag.name, b: target.name }))) return
    setTagBusy(true)
    try {
      const res = await api.mergeTag(tag.id, target.id)
      await reloadTags()
      toast(t('已合并，新增绑定 {{n}} 条', { n: res.moved }))
    } finally {
      setTagBusy(false)
    }
  }

  async function deleteTag(tag: Tag) {
    if (!await confirmDlg(t('删除标签「{{name}}」？便签不会被删，只是不再挂这个标签。', { name: tag.name }))) return
    setTagBusy(true)
    try {
      await api.deleteTag(tag.id)
      await reloadTags()
    } finally {
      setTagBusy(false)
    }
  }

  async function batchByTag(tag: Tag, action: 'archive' | 'color', color?: string) {
    if (action === 'archive' && !(await confirmDlg(t('把「{{name}}」下的便签全部归档？', { name: tag.name })))) return
    setTagBusy(true)
    try {
      const res = await api.batchNotes({ tag: tag.name, action, color })
      await reloadTags()
      onDataChanged?.()
      // 有 token 就不弹 alert 了，改成顶部一条可撤销提示，少一次点击
      if (res.undoToken) setUndoState({ token: res.undoToken, label: t('已处理 {{n}} 条', { n: res.affected }) })
      else toast(t('已处理 {{n}} 条', { n: res.affected }))
    } finally {
      setTagBusy(false)
    }
  }

  async function toggleFlag(def: FlagDef) {
    const next = !flags[def.key]
    const res = await api.setFlag(def.key, next)
    setFlags(res.flags)
    // 多用户开关一变，整个 App 的"身份"就变了：让外层重新 /auth/me
    if (def.key === 'multiUser') {
      window.dispatchEvent(new Event('memopad:auth'))
      onAuthChanged?.()
    }
    // 通知 App：标签颜色/排序这类开关会影响主界面，不用刷新整页
    window.dispatchEvent(new Event('memopad:flags'))
    await reloadTags()
  }

  async function setColor(tag: Tag, color: string) {
    setTagBusy(true)
    try {
      await api.patchTag(tag.id, { color })
      await reloadTags()
      window.dispatchEvent(new Event('memopad:flags'))
    } finally {
      setTagBusy(false)
    }
  }

  /** 上移 / 下移：前端先换位再整份提交顺序，服务端覆盖式写入，避免并发下错位 */
  async function moveTag(index: number, dir: -1 | 1) {
    const next = [...tags]
    const target = index + dir
    if (target < 0 || target >= next.length) return
    ;[next[index], next[target]] = [next[target], next[index]]
    setTags(next)
    setTagBusy(true)
    try {
      await api.reorderTags(next.map((x) => x.id))
      await reloadTags()
    } finally {
      setTagBusy(false)
    }
  }

  async function logout() {
    if (!await confirmDlg(t("退出登录？下次需要重新输入口令。"))) return
    await api.logout()
    window.dispatchEvent(new Event('memopad:auth'))
    onAuthChanged?.()
    onClose()
  }

  async function changePassword() {
    const oldPassword = await promptDlg({ title: t("修改口令"), message: t("当前口令"), placeholder: t("当前口令") })
    if (!oldPassword) return
    const newPassword = await promptDlg({
      title: t("修改口令"),
      message: t("新口令（至少 6 位）"),
      placeholder: t("至少 6 位"),
      validate: (v) => (v.trim().length < 6 ? t("至少 6 位") : null),
    })
    if (!newPassword) return
    try {
      await api.changePassword(oldPassword, newPassword)
      toast(t("已修改。所有设备需要重新登录。"))
      window.dispatchEvent(new Event('memopad:auth'))
      onAuthChanged?.()
    } catch (err) {
      toast(t("改口令失败：") + (err as Error).message, 'error')
    }
  }

  async function addUser() {
    const username = await promptDlg({
      title: t("新建用户"),
      message: t("新用户的名字（2-24 位）"),
      placeholder: t("名字"),
      validate: (v) => (v.trim().length < 2 || v.trim().length > 24 ? t("名字要 2–24 位") : null),
    })
    if (!username) return
    const password = await promptDlg({
      title: t("新建用户"),
      message: t("初始口令（至少 6 位，纯数字不行）"),
      placeholder: t("至少 6 位"),
      validate: (v) => (v.trim().length < 6 ? t("至少 6 位") : /^\d+$/.test(v.trim()) ? t("不能是纯数字") : null),
    })
    if (!password) return
    try {
      await api.createUser(username.trim(), password)
      reloadUsers()
    } catch (err) {
      toast(t("新建失败：") + (err as Error).message, 'error')
    }
  }

  async function shareTag(tag: Tag) {
    try {
      const res = await api.createShare('tag', tag.name)
      const url = new URL(res.url, window.location.origin).toString()
      try {
        await navigator.clipboard.writeText(url)
        toast('标签只读链接已复制：\n' + url)
      } catch {
        await promptDlg({ title: t("手动复制"), message: t("浏览器不许直接写剪贴板，长按下面这段复制"), defaultValue: url })
      }
      reloadShares()
    } catch (err) {
      toast(t("分享失败：") + (err as Error).message, 'error')
    }
  }

  /** 站点分享：勾选的标签合成一个目录页（v0.10，受 shareSite 开关控制） */
  async function createSite() {
    if (siteTags.length === 0) return toast(t("先勾选至少一个标签"))
    setSiteBusy(true)
    try {
      const res = await api.createShare('site', siteTags.join(','), siteDays, {
        tags: siteTags,
        title: siteTitle.trim() || t("我的备忘站点"),
        password: sitePwd.trim() || undefined,
      })
      const url = new URL(res.url, window.location.origin).toString()
      try {
        await navigator.clipboard.writeText(url)
        toast(t('站点链接已复制：') + '\n' + url + (res.hasPassword ? '\n\n' + t('（带口令，记得另发口令给对方）') : ''))
      } catch {
        await promptDlg({ title: t("手动复制"), message: t("浏览器不许直接写剪贴板，长按下面这段复制"), defaultValue: url })
      }
      setSiteOpen(false); setSiteTitle(''); setSiteTags([]); setSitePwd(''); setSiteDays(0)
      reloadShares()
    } catch (err) {
      toast(t("创建失败：") + (err as Error).message, 'error')
    } finally {
      setSiteBusy(false)
    }
  }

  const KIND_LABEL: Record<string, string> = { note: t("便签"), tag: t("标签"), site: t("站点"), file: t("附件") }

  /** 改分享口令（v0.11）：留空就是不设口令。与账号口令重名，改名避免歧义 */
  async function changeSharePassword(slug: string) {
    const pwd = await promptDlg({
      title: t("分享口令"),
      message: t("新口令（4–32 位；留空表示取消口令）"),
      placeholder: t("留空 = 不设口令"),
      validate: (v) => (v && (v.length < 4 || v.length > 32) ? t("口令要 4–32 位") : null),
    })
    if (pwd === null) return
    try {
      await api.setSharePassword(slug, pwd)
      reloadShares()
      toast(pwd ? t("口令已更新，旧链接的访客需要重新输入") : t("已取消口令"))
    } catch (err) {
      toast(t("修改失败：") + (err as Error).message, 'error')
    }
  }

  async function revoke(slug: string) {
    if (!await confirmDlg(t("撤销这条分享？链接会立刻失效。"))) return
    await api.revokeShare(slug)
    reloadShares()
  }

  async function doUndo() {
    if (!undoState) return
    const token = undoState.token
    setUndoState(null)
    try {
      const res = await api.undo(token)
      await reloadTags()
      onDataChanged?.()
      toast(t('已撤销：{{label}}', { label: res.label }))
    } catch (err) {
      toast(t("撤销失败：") + (err as Error).message, 'error')
    }
  }

  return (
    <div className="drawer-mask" onClick={onClose}>
      <div className="drawer" onClick={e => e.stopPropagation()}>
        {/* v2.2.3：标题"设置"和贴底"关闭"都去掉，只留一个悬浮的 ✕。
            理由是这两块都不干正事：标题占 44px 高度，贴底关闭条在滚到底时又压住最后一段内容。
            ✕ 改成 fixed 贴在抽屉右上角，滚到哪儿都在，比吸顶的标题栏更省地方。 */}
        <button className="drawer-x" onClick={onClose} aria-label={t('action.close')}>✕</button>

        <section className="drawer-section">
          <h3>{t('settings.language')}</h3>
          <div className="seg">
            {/* v2.3.1：语言表来自 locales/ 目录，丢一个新 json 进来就多一个按钮，不用改这里 */}
            {LANGS.map(({ code, label }) => (
              <button
                key={code}
                className={`seg-btn ${i18n.language === code ? 'active' : ''}`}
                onClick={() => { void i18n.changeLanguage(code); localStorage.setItem('memopad.lang', code) }}
              >
                {label}
              </button>
            ))}
          </div>
        </section>

        <section className="drawer-section">
          <h3>{t("外观")}</h3>
          <div className="theme-row">
            <label className="theme-label" htmlFor="theme-pack">{t("主题")}</label>
            <Select
              id="theme-pack"
              className="mini-select theme-select"
              title={t("主题")}
              value={themeId}
              options={themePacks.length === 0
                ? [{ value: 'default', label: t("默认（加载中…）") }]
                : themePacks.map((p) => ({ value: p.id, label: p.name + (p.builtin ? '' : t("（自定义）")) }))}
              onChange={(id) => {
                setThemeIdState(id)
                setTheme(id, themeMode, themePacks)
              }}
            />
          </div>
          <div className="seg">
            {([['system', t("跟随系统")], ['light', t("亮色")], ['dark', t("暗色")]] as [ThemeMode, string][]).map(([mode, label]) => (
              <button
                key={mode}
                className={`seg-btn ${themeMode === mode ? 'active' : ''}`}
                onClick={() => {
                  setThemeModeState(mode)
                  setTheme(themeId, mode, themePacks)
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="theme-hint">
            {themePacks.length > 1
              ? t('{{n}} 套主题可选；往 data/themes/ 丢一份 JSON 就能多一套，不用改代码。', { n: themePacks.length })
              : t("主题包从服务端加载，加载不出来时用内置默认配色。")}
          </p>

          {/* 卡片密度（v2.0）：紧凑看数量、舒适看平衡、大图看照片 */}
          <div className="theme-row" style={{ marginTop: 12 }}>
            <label className="theme-label">{t("卡片")}</label>
            <div className="seg">
              {(['compact', 'comfortable', 'large'] as Density[]).map((d) => (
                <button
                  key={d}
                  className={`seg-btn ${density === d ? 'active' : ''}`}
                  onClick={() => { setDensityState(d); applyDensity(d) }}
                >
                  {t(DENSITY_LABEL[d])}
                </button>
              ))}
            </div>
          </div>
          <p className="theme-hint">{t("紧凑一屏能看更多条；大图把带图的便签放大（照片多的场景更好找）。")}</p>
        </section>

        {flags.share && (
          <section className="drawer-section">
            <h3>{t("分享链接")}</h3>
            <p className="hint">{t("只读页面，别人打开就能看，不能改。撤销后链接立刻失效。")}</p>
            {shares.length === 0 && <p className="hint">{t("还没有分享。")}</p>}
            <ul className="tag-list">
              {shares.map(sh => (
                <li key={sh.slug} className="tag-row">
                  <span className="tag-row-name">
                    {KIND_LABEL[sh.kind] || sh.kind}
                    {sh.kind === 'site' || sh.kind === 'file' ? '：' + (sh.title || sh.targetId) : sh.kind === 'tag' ? '：#' + sh.targetId : ''}
                    {sh.hasPassword ? ' 🔒' : ''}
                  </span>
                  <span className="tag-row-count">
                    {sh.views} 次{sh.expiresAt ? ' · ' + sh.expiresAt.slice(0, 10) + t(" 到期") : ''}
                  </span>
                  <div className="tag-row-actions">
                    <button
                      className="mini-btn"
                      onClick={() => {
                        const url = new URL(sh.url, window.location.origin).toString()
                        navigator.clipboard.writeText(url).then(
                          () => toast(t("已复制：") + url),
                          () => void promptDlg({ title: t("手动复制"), message: t("浏览器不许直接写剪贴板，长按下面这段复制"), defaultValue: url }),
                        )
                      }}
                    >{t("复制")}</button>
                    {flags.sharePassword && (
                      <button className="mini-btn" onClick={() => changeSharePassword(sh.slug)}>
                        {sh.hasPassword ? t("改口令") : t("加口令")}
                      </button>
                    )}
                    <button className="mini-btn danger" onClick={() => revoke(sh.slug)}>{t("撤销")}</button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {flags.share && flags.shareSite && (
          <section className="drawer-section">
            <h3>{t("站点分享")}</h3>
            <p className="hint">{t("把几个标签下的便签合成一个带目录的小站点：一条链接，首页是目录，点进去是正文。当迷你博客用挺合适（内容更新，站点自动跟着变）。")}</p>
            {!siteOpen && (
              <button className="mini-btn" onClick={() => setSiteOpen(true)}>{t("新建站点")}</button>
            )}
            {siteOpen && (
              <div className="site-form">
                <input
                  className="mini-input"
                  placeholder={t("站点名字（默认：我的备忘站点）")}
                  value={siteTitle}
                  maxLength={60}
                  onChange={(e) => setSiteTitle(e.target.value)}
                />
                <div className="hint" style={{ marginTop: 8 }}>{t("选标签（可多选）：")}</div>
                <div className="chip-row">
                  {tags.map(tag => {
                    const on = siteTags.includes(tag.name)
                    return (
                      <button
                        key={tag.id}
                        className={`chip ${on ? 'chip-on' : ''}`}
                        onClick={() =>
                          setSiteTags(on ? siteTags.filter(n => n !== tag.name) : [...siteTags, tag.name])
                        }
                      >#{tag.name}</button>
                    )
                  })}
                </div>
                <div className="site-row">
                  <Select
                    className="mini-select"
                    title={t("有效期")}
                    value={String(siteDays)}
                    options={[
                      { value: '0', label: t("永久有效") },
                      { value: '1', label: t("1 天后失效") },
                      { value: '7', label: t("7 天后失效") },
                      { value: '30', label: t("30 天后失效") },
                    ]}
                    onChange={(v) => setSiteDays(Number(v))}
                  />
                  {flags.sharePassword && (
                    <input
                      className="mini-input"
                      style={{ maxWidth: 150 }}
                      placeholder={t("口令（可空）")}
                      value={sitePwd}
                      maxLength={32}
                      onChange={(e) => setSitePwd(e.target.value)}
                    />
                  )}
                </div>
                <div className="site-row" style={{ marginTop: 10 }}>
                  <button className="mini-btn" disabled={siteBusy} onClick={createSite}>
                    {siteBusy ? t("创建中…") : t("生成链接并复制")}
                  </button>
                  <button className="mini-btn" disabled={siteBusy} onClick={() => setSiteOpen(false)}>{t("取消")}</button>
                </div>
              </div>
            )}
          </section>
        )}

        {flags.backup && (
          <section className="drawer-section">
            <h3>{t("备份")}</h3>
            <p className="hint">{t("备份是整个 data 目录的快照（所有便签、附件）。只留最近 7 份，最老的会自动删。 恢复不用停服务：用下面的「从备份恢复」，支持覆盖和合并两种模式。")}</p>
            <div className="export-row">
              <button className="mini-btn" disabled={backupBusy} onClick={backupNow}>
                {backupBusy ? t("备份中…") : t("立即备份")}
              </button>
            </div>
            {backups.length === 0 && <p className="hint">{t("还没有备份。")}</p>}
            <ul className="tag-list">
              {backups.map(b => (
                <li key={b.name} className="tag-row">
                  <span className="tag-row-name">{b.name}</span>
                  <span className="tag-row-count">{b.files} 个 · {fmtBytes(b.bytes)}</span>
                  <div className="tag-row-actions">
                    <a className="mini-btn" href={`/api/backup/${b.name}`} download>{t("下载")}</a>
                    {flags.remoteBackup && (
                      <button className="mini-btn" onClick={() => pushOne(b.name)}>{t("推远端")}</button>
                    )}
                    {flags.restore && (
                      <button className="mini-btn" disabled={restoreBusy} onClick={() => inspectLocal(b.name)}>{t("用它恢复")}</button>
                    )}
                    <button className="mini-btn danger" onClick={() => removeBackup(b.name)}>{t("删除")}</button>
                  </div>
                </li>
              ))}
            </ul>

            <div className="restore-box">
              <h4>{t("从备份恢复")}</h4>
              <p className="hint">{t("上传 .tar.gz 备份包，或用上面某一份。会先体检（能不能读、多少条、完整性）， 确认后才写入。真正写入前系统会自动再备份一次当前数据。")}</p>
              <div className="export-row">
                <input ref={restoreFileRef} type="file" accept=".gz,.tgz,.tar.gz,application/gzip" style={{ display: 'none' }}
                  onChange={e => { const f = e.target.files?.[0]; if (f) void inspectUpload(f); e.currentTarget.value = '' }} />
                <button className="mini-btn" disabled={restoreBusy} onClick={() => restoreFileRef.current?.click()}>
                  {restoreBusy ? t("读取中…") : t("选择备份文件")}
                </button>
                <a className="mini-btn" href="/api/export/all.zip" download>导出全部（Markdown 包）</a>
              </div>
              {restoreMsg && <p className="hint">{restoreMsg}</p>}

              <div className="export-row">
                <button className="mini-btn" onClick={() => void loadRestoreLog()}>{t("看恢复历史")}</button>
              </div>
              {restoreLog.length > 0 && (
                <ul className="restore-history">
                  {restoreLog.map((l, i) => (
                    <li key={i} className={l.ok ? '' : 'bad'}>
                      <b>{l.t.replace('T', ' ').slice(0, 19)}</b>
                      {' · '}
                      {l.mode === 'replace' ? t("覆盖") : t("合并")}
                      {' · '}
                      {l.source === 'local' ? t("本地备份") : t("上传包")}
                      {' · '}
                      写入 {l.inserted} / 跳过 {l.skipped}
                      {' · '}
                      {l.ms}ms
                      {l.ok ? '' : t(' · 失败：') + (l.error || t('未知'))}
                      {l.preBackup ? t(' · 恢复前备份 {{name}}', { name: l.preBackup }) : ''}
                    </li>
                  ))}
                </ul>
              )}

              {inspect && (
                <div className="restore-preview">
                  <h5>{t("包里有什么")}</h5>
                  <ul className="restore-facts">
                    <li>{t("便签")}<b>{inspect.dbs[0]?.notes ?? 0}</b>{t("条 · 标签")}<b>{inspect.dbs[0]?.tags ?? 0}</b>{t("个 · 附件")}<b>{inspect.attachments}</b>{t("个")}</li>
                    <li>schema 版本 <b>{inspect.dbs[0]?.schemaVersion ?? '?'}</b>（当前 {inspect.currentSchema}）</li>
                    <li>{t("完整性检查")}<b>{inspect.dbs[0]?.integrity === 'ok' ? t("通过") : inspect.dbs[0]?.integrity || t("未通过")}</b></li>
                    <li>包大小 {fmtBytes(inspect.totalBytes)}</li>
                    {typeof inspect.manifest?.createdAt === 'string' && <li>备份时间 {String(inspect.manifest.createdAt)}</li>}
                  </ul>
                  {inspect.warnings.map((w, i) => <p key={i} className="hint warn">{w}</p>)}
                  {inspect.compat === 'newer' && (
                    <p className="hint warn">这份备份来自更高的 schema（{inspect.dbs[0]?.schemaVersion}），当前版本读不了。请先升级 MemoPad。</p>
                  )}
                  {inspect.compat === 'bad' && <p className="hint warn">{t("数据库完整性没通过，这份备份不可用。")}</p>}
                  <div className="restore-modes">
                    <label>
                      <input type="radio" name="restore-mode" checked={restoreMode === 'replace'}
                        onChange={() => setRestoreMode('replace')} />{t("覆盖（现有数据清空，换成备份里的）")}</label>
                    <label>
                      <input type="radio" name="restore-mode" checked={restoreMode === 'merge'}
                        onChange={() => setRestoreMode('merge')} />{t("合并（保留现有，只补备份里没有的）")}</label>
                  </div>
                  <div className="export-row">
                    <button className="mini-btn danger" disabled={restoreBusy || inspect.compat !== 'ok'} onClick={applyRestore}>
                      {restoreBusy ? t("恢复中…") : restoreMode === 'replace' ? t("确认覆盖恢复") : t("确认合并恢复")}
                    </button>
                    <button className="mini-btn" disabled={restoreBusy} onClick={() => setInspect(null)}>{t("取消")}</button>
                  </div>
                </div>
              )}
            </div>

            {flags.remoteBackup && (
              <div className="remote-box">
                <h4>推到远端（WebDAV）</h4>
                <p className="hint">{t("群晖/威联通/坚果云/Nextcloud 都支持。填到\"目录\"那一层，MemoPad 会自己建子目录。 口令明文存在主库里，建议专门开一个只对这个目录有写权限的账号。")}</p>
                <input className="tag-input" placeholder="https://dav.example.com/remote.php/dav/files/me"
                  value={remote.url} onChange={e => setRemote({ ...remote, url: e.target.value })} />
                <input className="tag-input" placeholder={t("账号")}
                  value={remote.user} onChange={e => setRemote({ ...remote, user: e.target.value })} />
                <input className="tag-input" type="password"
                  placeholder={remote.hasPassword ? t("口令（已设置，留空不改）") : t("口令")}
                  value={remotePass} onChange={e => setRemotePass(e.target.value)} />
                <input className="tag-input" placeholder={t("子目录（默认 memopad）")}
                  value={remote.dir} onChange={e => setRemote({ ...remote, dir: e.target.value })} />
                <div className="export-row">
                  <button className="mini-btn" disabled={remoteBusy} onClick={saveRemote}>
                    {remoteBusy ? t("保存中…") : t("保存配置")}
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        <section className="drawer-section">
          <h3>{t("存储")}</h3>
          <p className="hint">{t("图片不存进数据库，单独放在 data/attachments 里，所以备份就是拷整目录。 这里能看真实占用，以及清掉\"没有任何便签引用\"的残留文件。")}</p>
          {!stats && <p className="hint">{t("读取中…")}</p>}
          {stats && (
            <>
              <div className="storage-grid">
                <div className="storage-item">
                  <span className="storage-num">{fmtBytes(stats.disk.bytes)}</span>
                  <span className="storage-label">盘上附件 · {stats.disk.count} 个文件</span>
                </div>
                <div className="storage-item">
                  <span className="storage-num">{fmtBytes(stats.db.bytes)}</span>
                  <span className="storage-label">已被引用 · {stats.db.count} 个</span>
                </div>
                <div className={`storage-item${stats.orphans.count ? ' warn' : ''}`}>
                  <span className="storage-num">{fmtBytes(stats.orphans.bytes)}</span>
                  <span className="storage-label">孤儿文件 · {stats.orphans.count} 个</span>
                </div>
              </div>

              {stats.trash.count > 0 && (
                <div className="storage-row">
                  <span className="hint">
                    回收站里还有 {stats.trash.count} 张图（{fmtBytes(stats.trash.bytes)}），清空才真释放。
                  </span>
                  <button className="mini-btn" disabled={orphBusy} onClick={emptyTrashNow}>{t("清空回收站")}</button>
                </div>
              )}

              <div className="storage-row">
                <span className="hint">
                  {stats.orphans.count > 0
                    ? t("孤儿来自早期\"彻底删除便签\"没删盘上文件，清理后不影响任何便签。")
                    : stats.missing > 0
                      ? t('有 {{n}} 条记录找不到对应文件（可能被手动删过），不影响使用。', { n: stats.missing })
                      : t("盘上和库里是对得上的，没有垃圾。")}
                </span>
                <div className="storage-actions">
                  <button className="mini-btn" disabled={orphBusy} onClick={() => void loadStats()}>{t("刷新")}</button>
                  <button className="mini-btn" disabled={thumbBusy} onClick={() => void backfillNow()}>
                    {thumbBusy ? t("生成中…") : t("生成缩略图")}
                  </button>
                  {stats.orphans.count > 0 && (
                    <button className="mini-btn danger" disabled={orphBusy} onClick={cleanOrphans}>
                      {orphBusy ? t("清理中…") : t("清理孤儿")}
                    </button>
                  )}
                </div>
              </div>

              {thumbMsg && <p className="hint">{thumbMsg}</p>}

              {stats.byMime.length > 1 && (
                <p className="hint">
                  类型：{stats.byMime.map(m => `${m.mime.replace('image/', '').toUpperCase()} ${m.c}`).join(' · ')}
                </p>
              )}
            </>
          )}
        </section>

        <section className="drawer-section">
          <h3>{t("数据导出")}</h3>
          <p className="hint">{t("导出全部笔记（含归档与回收站），数据随时能带走。")}</p>
          <div className="export-row">
            <a className="mini-btn" href="/api/export/notes.json" download>导出 JSON</a>
            <a className="mini-btn" href="/api/export/notes.md" download>导出 Markdown</a>
          </div>
        </section>

        {undoState && (
          <div className="undo-bar">
            <span>{undoState.label}</span>
            <button className="mini-btn" onClick={doUndo}>{t("撤销")}</button>
            <button className="head-act" onClick={() => setUndoState(null)}>✕</button>
          </div>
        )}

        <section className="drawer-section">
          <h3>{t("标签管理")}</h3>
          <p className="hint">{t("改名、合并、删除，或者按标签一次性归档 / 改色。便签本身不会被删除。")}</p>
          {tags.length === 0 && <p className="hint">{t("还没有标签。")}</p>}
          <ul className="tag-list">
            {tags.map((tag, tagIdx) => (
              <li key={tag.id} className="tag-row">
                <span className="tag-row-name">#{tag.name}</span>
                <span className="tag-row-count">{tag.count}</span>
                <div className="tag-row-actions">
                  {flags.tagSort && (
                    <>
                      <button className="mini-btn" disabled={tagBusy || tagIdx === 0} onClick={() => moveTag(tagIdx, -1)}>↑</button>
                      <button className="mini-btn" disabled={tagBusy || tagIdx === tags.length - 1} onClick={() => moveTag(tagIdx, 1)}>↓</button>
                    </>
                  )}
                  {flags.tagColors && (
                    <Select
                      className="mini-select"
                      disabled={tagBusy}
                      value={tag.color || 'default'}
                      title={t("标签颜色")}
                      options={COLORS.map(([value, label]) => ({ value, label: t(label), dot: colorDot(value) }))}
                      onChange={(v) => void setColor(tag, v)}
                    />
                  )}
                  <button className="mini-btn" disabled={tagBusy} onClick={() => renameTag(tag)}>{t("改名")}</button>
                  <button className="mini-btn" disabled={tagBusy} onClick={() => mergeTag(tag)}>{t("合并")}</button>
                  <button className="mini-btn" disabled={tagBusy} onClick={() => batchByTag(tag, 'archive')}>{t("归档")}</button>
                  {flags.share && (
                    <button className="mini-btn" disabled={tagBusy} onClick={() => shareTag(tag)}>{t("分享")}</button>
                  )}
                  {/* 动作式下拉：选完立刻执行，触发器固定显示"改色…"（value 恒为空） */}
                  <Select
                    className="mini-select"
                    disabled={tagBusy}
                    value=""
                    placeholder={t("改色…")}
                    title={t("给这个标签下的便签批量改色")}
                    options={COLORS.map(([value, label]) => ({ value, label: t(label), dot: colorDot(value) }))}
                    onChange={(v) => { if (v) void batchByTag(tag, 'color', v) }}
                  />
                  <button className="mini-btn danger" disabled={tagBusy} onClick={() => deleteTag(tag)}>{t("删除")}</button>
                </div>
              </li>
            ))}
          </ul>
        </section>

        {auth?.multiUser && auth.user && (
          <section className="drawer-section">
            <h3>{t("账号")}</h3>
            <p className="hint">{t("当前：")}<strong>{auth.user.username}</strong>
              {auth.user.role === 'admin' ? t("（管理员）") : ''}　·　每个人都有自己独立的便签库
            </p>
            <div className="export-row">
              <button className="mini-btn" onClick={changePassword}>{t("改口令")}</button>
              <button className="mini-btn" onClick={logout}>{t("退出登录")}</button>
            </div>

            {auth.user.role === 'admin' && (
              <>
                <ul className="tag-list" style={{ marginTop: 10 }}>
                  {users.map(u => (
                    <li key={u.id} className="tag-row">
                      <span className="tag-row-name">{u.username}</span>
                      <span className="tag-row-count">{u.role === 'admin' ? t("管理员") : ''}</span>
                    </li>
                  ))}
                </ul>
                <div className="export-row" style={{ marginTop: 8 }}>
                  <button className="mini-btn" onClick={addUser}>{t("新建用户")}</button>
                </div>
              </>
            )}
          </section>
        )}

        <section className="drawer-section">
          <h3>{t("高级功能")}</h3>
          <p className="hint">{t("能关的东西才敢加。关掉的功能只是不显示、不计算，数据原样保留，随时开回来。")}</p>
          <ul className="flag-list">
            {flagDefs.map(def => (
              <li key={def.key} className="flag-row">
                <div className="flag-meta">
                  <div className="flag-title">
                    <strong>{def.label}</strong>
                    {def.experimental && <span className="perm perm-warn">{t("实验")}</span>}
                    {!def.experimental && !flags[def.key] && def.default && <span className="perm">{t("已关闭")}</span>}
                  </div>
                  <p className="plugin-desc">{def.desc}</p>
                </div>
                <label className="switch">
                  <input type="checkbox" checked={!!flags[def.key]} onChange={() => void toggleFlag(def)} />
                  <span />
                </label>
              </li>
            ))}
          </ul>
        </section>

        <section className="drawer-section">
          <h3>{t('settings.plugins')}</h3>
          <p className="hint">{t('settings.plugins.hint')}</p>

          {/* 安装 / 更新（v1.6）：整块区域都能拖，也可以点按钮选 */}
          <div
            className={`install-drop ${dragOver ? 'over' : ''}`}
            onDragOver={e => { e.preventDefault(); setDragOver(true) }}
            onDragLeave={() => setDragOver(false)}
            onDrop={e => {
              e.preventDefault()
              setDragOver(false)
              pickPluginFile(e.dataTransfer.files)
            }}
          >
            <div className="install-drop-main">
              <strong>{t("安装插件")}</strong>
              <span className="hint">{t("把插件 .zip 拖到这里，或")}<button className="mini-btn" onClick={() => pluginFileRef.current?.click()} disabled={installing}>
                  {installing ? t("安装中…") : t("选择文件")}
                </button>
              </span>
            </div>
            <input
              ref={pluginFileRef}
              type="file"
              accept=".zip,application/zip"
              style={{ display: 'none' }}
              onChange={e => { pickPluginFile(e.target.files); e.target.value = '' }}
            />
            <p className="hint install-drop-tip">{t("同 id 且版本更高会自动更新；版本相同或更低需要你确认。 上限 20MB，单文件 5MB，只允许 js/json/css/图片/字体。")}</p>
          </div>

          {installMsg && (
            <div className={`install-msg ${installMsg.kind}`}>
              <span>{installMsg.text}</span>
              {conflictFileRef.current && installMsg.kind === 'err' && (
                <button
                  className="mini-btn danger"
                  disabled={installing}
                  onClick={() => {
                    const f = conflictFileRef.current
                    if (f) void installPlugin(f, true)
                  }}
                >{t("仍然覆盖")}</button>
              )}
              <button className="mini-btn ghost" onClick={() => { setInstallMsg(null); conflictFileRef.current = null }}>{t("知道了")}</button>
            </div>
          )}

          {loading && <p className="hint">…</p>}
          {!loading && plugins.length === 0 && <p className="hint">{t('settings.plugins.empty')}</p>}
          <ul className="plugin-list">
            {plugins.map(p => (
              <li key={p.id} className="plugin-item">
                <div className="plugin-meta">
                  <div className="plugin-title-row">
                    <strong>{p.name}</strong>
                    <span className="plugin-ver">v{p.version}</span>
                    {p.builtin && <span className="perm perm-builtin" title={t("随程序内置，不能卸载；关掉开关即可停用")}>{t("内置")}</span>}
                    {p.public && <span className="perm perm-warn">{t("对外公开")}</span>}
                    {!!p.routes?.length && <span className="perm">{p.routes.length} 路由</span>}
                    {!!p.crons?.length && <span className="perm">{p.crons.length} 定时</span>}
                    {!!p.types?.length && <span className="perm">{p.types.length} 类型</span>}
                    {!!p.usage?.files && (
                      <span className="perm">{p.usage.files} 文件 · {(p.usage.bytes / 1024).toFixed(0)}KB</span>
                    )}
                  </div>
                  {p.description && <p className="plugin-desc">{p.description}</p>}
                  <div className="plugin-perms">
                    {(p.permissions || []).map(perm => <span key={perm} className="perm">{perm}</span>)}
                  </div>

                  {!!p.settingsSchema?.length && (
                    <details className="plugin-routes" open={false}>
                      <summary>设置项（{p.settingsSchema.length}）</summary>
                      {p.settingsSchema.map(f => {
                        const val = (p.settings || {})[f.key]
                        const cur = val === undefined ? f.default : val
                        return (
                          <label key={f.key} className="plugin-setting">
                            <span className="ps-label">{f.label}</span>
                            {f.type === 'boolean' ? (
                              <input
                                type="checkbox"
                                checked={!!cur}
                                onChange={e => patchSettings(p.id, { [f.key]: e.target.checked })}
                              />
                            ) : f.type === 'select' ? (
                              <Select
                                value={String(cur ?? '')}
                                title={f.label || f.key}
                                options={(f.options || []).map(o => ({ value: o.value, label: o.label }))}
                                onChange={v => patchSettings(p.id, { [f.key]: v })}
                              />
                            ) : (
                              <input
                                type={f.type === 'number' ? 'number' : f.type === 'password' ? 'password' : 'text'}
                                defaultValue={String(cur ?? '')}
                                onBlur={e => patchSettings(p.id, {
                                  [f.key]: f.type === 'number' ? Number(e.target.value) : e.target.value,
                                })}
                              />
                            )}
                            {f.hint && <span className="hint ps-hint">{f.hint}</span>}
                          </label>
                        )
                      })}
                    </details>
                  )}

                  <button className="mini-btn" onClick={() => openLogs(p.id)}>
                    {logsOf === p.id ? t("刷新日志") : t("最近日志")}
                  </button>
                  {/* v0.22：日志已落盘，给一条直接下载的入口（贴给别人看时比截图强） */}
                  <a className="mini-btn" href={`/api/plugins/${p.id}/logs?download=1`} download>{t("下载日志")}</a>
                  {logsOf === p.id && (
                    <div className="plugin-logs">
                      {logs.length === 0
                        ? <p className="hint">{t("这个插件还没输出过日志。让它跑一次（或点插件按钮）再看。")}</p>
                        : logs.map((l, i) => (
                          <div key={i} className={`plog plog-${l.level}`}>
                            <time>{new Date(l.t).toLocaleTimeString()}</time>
                            <span>{l.msg}</span>
                          </div>
                        ))}
                    </div>
                  )}

                  {!!p.routes?.length && (
                    <details className="plugin-routes">
                      <summary>{t("对外路由与访问令牌")}</summary>
                      <ul>
                        {p.routes.map(r => <li key={r}><code>{r}</code></li>)}
                      </ul>
                      {p.routeToken && (
                        <div className="token-row">
                          <code className="token">{p.routeToken}</code>
                          <button className="mini-btn" onClick={() => copyToken(p)}>
                            {copied === p.id ? t("已复制") : t("复制")}
                          </button>
                          <button className="mini-btn" onClick={() => rotateToken(p)}>{t("重置")}</button>
                        </div>
                      )}
                      {p.public
                        ? <p className="warn-text">{t("此插件声明为公开：任何人拿到地址即可访问，无需令牌。")}</p>
                        : <p className="hint">{t("未声明公开，访问需附")}<code>?token=</code>{t("或请求头")}<code>x-memopad-token</code>。</p>}
                    </details>
                  )}
                </div>
                <div className="plugin-side">
                  <label className="switch">
                    <input type="checkbox" checked={!!p.enabled} onChange={() => toggle(p)} />
                    <span />
                  </label>
                  {!p.builtin && (
                    <button
                      className="mini-btn ghost danger-text"
                      title={t("卸载插件（保留它存的数据）")}
                      onClick={() => void uninstallPlugin(p.id, p.name)}
                    >{t("卸载")}</button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>

        <div ref={sectionsRef} />

        <section className="drawer-section">
          <h3>{t('settings.about')}</h3>
          <p className="hint" title="MIT + NO CLAUDE（见仓库 LICENSE）">
            MemoPad {t('settings.version')} {APP_VERSION} · {APP_LICENSE}
          </p>
        </section>
      </div>
    </div>
  )
}
