/**
 * 功能开关（v0.7）
 * ------------------------------------------------------------------
 * 设计原则（用户明确认可的那套）：
 *   **能关的东西才敢加。** 新功能默认"能开能关"，实验性功能默认关，
 *   内核里凡是"重"的部分（多用户、公开分享、RSS 之类）一律先做开关，
 *   关掉时相关逻辑不加载、不查库、不出现在界面上。
 *
 * 三个约束：
 *   1) 开关落库（主库 app_settings，不是每个用户的库）—— 这是"这台机器"的配置，
 *      不属于任何一个人；多用户下每个人看到的开关必须一致，否则会互相打架。
 *   2) 只认注册表里声明过的 key，前端传野 key 直接忽略，不留后门。
 *   3) 每个开关都有 default，库里没记录就等于 default，不需要"初始化一次"。
 */
import { getMainDb } from '../db.js'

export type FlagDef = {
  key: string
  label: string
  desc: string
  default: boolean
  /** 实验性：界面上标黄、默认关，出问题可以直接关掉不影响存量用户 */
  experimental?: boolean
}

export const FLAGS: FlagDef[] = [
  {
    key: 'undo',
    label: '操作撤销',
    desc: '批量归档 / 改色 / 删除后 60 秒内可以一键撤销。关掉就不再记录旧值，内存占用更小。',
    default: true,
  },
  {
    key: 'tagColors',
    label: '标签颜色',
    desc: '给标签配颜色，标签条和卡片上按颜色显示。关掉后统一用主题色。',
    default: true,
  },
  {
    key: 'tagSort',
    label: '标签手动排序',
    desc: '在设置里上下移动标签，自己决定标签条的先后顺序。关闭时按使用频率排。',
    default: false,
    experimental: true,
  },
  {
    key: 'share',
    label: '公开分享链接',
    desc: '把单条便签或整个标签生成一条只读链接（/p/xxx），发给别人就能看。关掉后已有的链接也立即失效。',
    default: true,
  },
  {
    key: 'shareSite',
    label: '目录式站点分享',
    desc: '把几个标签下的便签做成一个带目录的小站点（/p/xxx 首页 + 每篇一个页面），适合当迷你博客。默认关。',
    default: false,
    experimental: true,
  },
  {
    key: 'siteRss',
    label: '站点 RSS',
    desc: '给站点分享生成 /p/xxx/rss.xml，别人可以用阅读器订阅，不用每次等你发链接。带口令的站点不提供 RSS（阅读器没法输口令）。默认关。',
    default: false,
    experimental: true,
  },
  {
    key: 'shareFile',
    label: '附件单独分享',
    desc: '给单个附件（图片、PDF）生成一条链接，图片直接看，其它给下载。默认关。',
    default: false,
    experimental: true,
  },
  {
    key: 'sharePassword',
    label: '分享口令',
    desc: '分享时可以加一个口令，别人要先输对口令才能看。口令只存散列，忘了只能撤销重发。默认关。',
    default: false,
    experimental: true,
  },
  {
    key: 'imageShrink',
    label: '图片自动压缩',
    desc: '粘贴的大图先在浏览器里缩到最长边 1600px 再上传，省空间也省流量。关掉就原图直传。',
    default: true,
  },
  {
    key: 'outline',
    label: '编辑器大纲',
    desc: '长文顶部出现"大纲"按钮，按 H2/H3 标题生成目录，点一下跳过去。短文不显示，不占地方。',
    default: true,
  },
  {
    key: 'backup',
    label: '备份与恢复',
    desc: '设置里出现"备份"分区：立即备份、下载（tar.gz）、删除。备份是 data/backups 下的目录，只留最近 7 份。关掉后接口一律 403。',
    default: true,
  },
  {
    key: 'restore',
    label: '从备份恢复',
    desc: '允许上传 .tar.gz 备份包覆盖或合并进当前数据。恢复前系统会自动再做一份当前备份，但写入本身不可撤销——不确定就先关掉这个开关。',
    default: true,
  },
  {
    key: 'autoBackup',
    label: '每天自动备份',
    desc: '每小时检查一次，今天还没备份就备份一份。占磁盘，默认关——什么时候开由你决定。',
    default: false,
  },
  {
    key: 'multiUser',
    label: '多用户模式',
    desc: '开启后需要登录，每个人一个独立数据库文件，互相看不到。关闭时回到单人模式（数据仍在各自的库里）。',
    default: false,
    experimental: true,
  },
  {
    key: 'allowRegister',
    label: '允许自助注册',
    desc:
      '只在对多用户模式下生效。开着时，任何能打开这个地址的人都可以自己注册账号（各自独立的便签库）；' +
      '关掉后只能由管理员在「设置 → 账号」里添加。飞牛 NAS 上用的时候，建议配合飞牛的「应用权限」把入口只授权给指定用户。',
    default: true,
  },
  {
    key: 'remoteBackup',
    label: '备份推送远端',
    desc: '做完本地备份后，再把包推到你的 WebDAV（群晖/坚果云/NAS 都行）。默认关，开了要填地址和账号。',
    default: false,
    experimental: true,
  },
  {
    key: 'adminOnly',
    label: '管理操作仅限管理员',
    desc: '多用户模式下，备份、开关、用户管理只允许管理员调用。关掉等于把这些接口对所有人开放，仅建议单机用。',
    default: true,
  },
  {
    key: 'pasteMarkdown',
    label: '粘贴 Markdown 自动排版',
    desc: '从别处复制带 # 标题、- 列表、``` 代码块的纯文本，粘进便签直接变成格式，不用再手动改。'
      + '剪贴板里带 HTML 时不接管（那个更准），普通一段话也不会被强行转换。',
    default: true,
  },
  {
    key: 'table',
    label: '表格',
    desc: '编辑器里插入表格、拖动列宽、增删行列。关掉后已有的表格仍然显示，只是不再提供插入入口。',
    default: true,
  },
  {
    key: 'headingFold',
    label: '标题折叠',
    desc: '每个 H2/H3 前出现一个小三角，点一下收起它下面的内容。只影响显示，不改正文。',
    default: true,
  },
  {
    key: 'lazyMedia',
    label: '长文懒加载',
    desc: '图片滚到才加载，超长正文只渲染视口附近的内容。便签很长的机器明显更跟手，短便签看不出差别。',
    default: true,
  },
  {
    key: 'pluginBatch',
    label: '插件批量能力',
    desc: '把批量操作与标签合并开放给插件（ctx.batch / ctx.tags）。关闭时插件调用会直接报错。',
    default: false,
    experimental: true,
  },
]

const BY_KEY = new Map(FLAGS.map((f) => [f.key, f]))

/** 读全部开关；库里没有的用 default 补，保证前端拿到的永远是一份完整的表 */
export function readFlags(): Record<string, boolean> {
  const db = getMainDb()
  const rows = db.prepare('SELECT key, value FROM app_settings').all() as Array<{ key: string; value: string }>
  const stored = new Map(rows.map((r) => [r.key, r.value === '1']))
  const out: Record<string, boolean> = {}
  for (const f of FLAGS) out[f.key] = stored.has(f.key) ? stored.get(f.key)! : f.default
  return out
}

/** 读一条内部设置（不是开关，比如 last_backup）；没有就返回 null */
export function getSetting(key: string): string | null {
  const row = getMainDb().prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row?.value ?? null
}

/** 写一条内部设置 */
export function setSetting(key: string, value: string): void {
  getMainDb()
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, value, new Date().toISOString())
}

/** 单个开关，给内核自己在热路径上用（比如撤销栈要不要记录） */
export function flagOn(key: string): boolean {
  const def = BY_KEY.get(key)
  if (!def) return false
  const db = getMainDb()
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined
  return row ? row.value === '1' : def.default
}

/** 写一个开关；未注册的 key 直接忽略，返回 null 让调用方能区分"没写成" */
export function setFlag(key: string, value: boolean): boolean | null {
  if (!BY_KEY.has(key)) return null
  const db = getMainDb()
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value ? '1' : '0', new Date().toISOString())
  return value
}
