/** 与后端共享的数据结构（保持和后端 toNote 一致） */
export type Note = {
  id: string
  title: string
  content: string
  contentText: string
  /** 服务端给的命中摘要（v0.18.0，仅搜索结果） */
  snippet?: string
  color: string
  pinned: boolean
  archived: boolean
  /**
   * v2.2.6：隐藏便签。列表/搜索/归档/回收站都不返回，只能按 id 读写。
   * 便签保险箱用它把"已上锁的占位便签"从主界面摘掉。
   */
  hidden?: boolean
  deletedAt: string | null
  createdAt: string
  updatedAt: string
  /** 便签类型：note / bookmark / article …（插件可注册新类型） */
  type?: string
  /** 插件挂在便签上的自定义字段 */
  meta?: Record<string, unknown>
  /** 标签名数组（v0.5），老数据/插件构造的 Note 可能是 undefined */
  tags?: string[]
  /**
   * 卡片上要显示的图（v2.0，最多 4 张）。
   * thumbUrl 为空表示"没有缩略图"（GIF/SVG/回填还没跑到），前端直接退回原图。
   */
  images?: NoteImage[]
}

/** 一张图片的最小信息（v2.0） */
export type NoteImage = {
  id: string
  url: string
  thumbUrl: string | null
  mime: string
}

/** 标签 + 使用数量（v0.5） */
export type Tag = {
  /** v0.7：手动排序位次，null 表示没排过（按次数兜底） */
  sortOrder?: number | null
  id: string
  name: string
  color: string
  count: number
}

/** 插件设置项声明（v0.20） */
export type PluginSettingField = {
  key: string
  label: string
  type: 'text' | 'number' | 'boolean' | 'select' | 'password'
  default?: string | number | boolean
  options?: Array<{ value: string; label: string }>
  hint?: string
}

export type PluginManifest = {
  id: string
  name: string
  version: string
  description?: string
  author?: string
  icon?: string
  main?: string
  server?: string
  permissions?: string[]
  httpAllowlist?: string[]
  i18n?: Record<string, string>
  // 后端聚合字段
  enabled?: boolean
  /** 随程序内置（在镜像的 builtin-plugins 里）：不能卸载，只能关开关停用 */
  builtin?: boolean
  hasServer?: boolean
  hasUI?: boolean
  uiUrl?: string | null
  settings?: Record<string, unknown>
  /**
   * 插件声明的设置项（v0.20）：设置面板据此自动渲染表单。
   * 与上面 settings（当前值）分开两个字段，避免"声明"和"值"在同一个键上打架。
   */
  settingsSchema?: PluginSettingField[]
  // —— v0.2 对外能力 ——
  /** 为 true 时插件路由无需 token 即可公开访问 */
  public?: boolean
  /** 对外路由的访问令牌（非公开插件必需） */
  routeToken?: string | null
  /** 已注册的对外路由，形如 "GET /x/<id>/blog/:slug" */
  routes?: string[]
  events?: string[]
  crons?: string[]
  types?: string[]
  /** 插件占用情况（v0.3） */
  usage?: { kv: number; files: number; bytes: number }
}

/** 插件拿到手的编辑器操作句柄 */
export type EditorHandle = {
  /** 当前正在编辑的这条便签的 id */
  getNoteId?: () => string
  getHTML: () => string
  insertHTML: (html: string) => void
  insertText: (text: string) => void
  focus: () => void
}

/** 插件弹窗控制器（v1.2）：内核负责遮罩、定位、关闭、ESC，插件只管内容 */
export type ModalHandle = {
  /** 弹窗根节点（已带 data-plg-host），插件把内容 append 到这里 */
  el: HTMLElement
  /** 内容区，常用的三个格子 */
  body: HTMLElement
  /** 手动关闭；点遮罩 / 按 ESC / 点 × 都会走这里 */
  close: () => void
  /** 改标题 */
  setTitle: (text: string) => void
  /** 是否已经关了（插件异步回来时先判断一下，别往死节点里写） */
  closed: () => boolean
}

/** 插件挂载句柄（v1.2）：ctx.ui.mount() 的返回值 */
export type MountHandle = {
  /** 内核分配的容器（已带 data-plg-host="<id>"），往里画就行 */
  el: HTMLElement
  /** 卸载：从槽位摘掉并清空 */
  dispose: () => void
}

/**
 * 入口的承载面（v1.2.1）。插件用这个声明"我这功能该占多大地方"，
 * 别让内核靠插件名猜。
 */
export type Surface =
  /** 一次性任务：办完就关，无层级。导入、确认、快速设置都归这 */
  | 'modal'
  /** 常驻内容：有列表→详情的层级、要长滚动、要能返回。博客、文件盒、导航站 */
  | 'page'
  /** 与主界面并存的辅助块：不打断当前操作，常驻面板里 */
  | 'slot'

/** 扩展入口（v1.2.1）：一个入口就是一个功能 */
export type EntryOptions = {
  id: string
  label: string
  icon?: string
  hint?: string
  /** 不写默认 modal */
  surface?: Surface
  /** 弹窗宽度（仅 surface='modal' 有意义） */
  width?: number
  /**
   * 画界面。拿到的是内核给的空容器，往里画就行。
   * - modal：容器是弹窗正文区，标题由内核按 label 渲染（可用返回的 setTitle 改）
   * - page：容器是整页正文区，内核给返回按钮和视图栈
   * - slot：容器是扩展面板里的一格
   */
  render?: (host: HTMLElement) => void
  /** 旧式：自己控制一切（弹窗请用 render，不要再用 onClick 手搓） */
  onClick?: (host: HTMLElement) => void
}

/** 整页视图的视图栈句柄：pushView/back 由内核接管，插件不用自己写返回 */
export type ViewStack = {
  /** 压一层新视图（会自动显示返回），旧视图保留在栈里 */
  push: (build: (host: HTMLElement) => void, title?: string) => void
  /** 退一层；已在栈底则关闭整页 */
  back: () => void
  /** 还能不能退 */
  canBack: () => boolean
}

/** 内核提供的承载槽位（v1.2）。插件不再自己往 body 上钉浮层 */
export type SlotName =
  /** 顶栏"扩展"面板里的一块区域 */
  | 'panel'
  /** 设置抽屉里的一块区域 */
  | 'settings'
  /** 整页视图的正文区（配合 addPage 用） */
  | 'page'

/** 插件能用的全部能力，加新能力就往这里扩 */
export type PluginAPI = {
  id: string
  version: string
  settings: Record<string, unknown>
  t: (key: string, fallback?: string) => string
  i18n: { add: (lng: string, resources: Record<string, string>) => void }
  /**
   * v2.3.0：插件要拼"站内绝对路径"时用这两个，别自己拿 location.origin 硬拼。
   * 飞牛统一网关下页面挂在 /app/memopad，硬拼出来的地址一打开就 404。
   */
  site: {
    /** 当前挂载前缀，例如 /app/memopad 或空串 */
    prefix: string
    /** 把站内路径补上前缀，here('/x/blog/blog') === '/app/memopad/x/blog/blog' */
    here: (path: string) => string
  }
  ui: {
    /**
     * v2.3.2：label 可以是函数 —— 编辑器会在每次渲染时用「当前便签」调一次，
     * 于是「发布为文章 / 取消发布」这种随状态变的按钮才有正确文案。
     * 传字符串则行为与从前一致。
     */
    addToolbarButton: (btn: {
      id: string
      label: string | ((note: Note | null) => string)
      icon?: string
      onClick: (ctx: EditorHandle) => void
    }) => void
    /** v2.3.2：让工具栏/卡片重绘一次（配合 label 函数用） */
    rerender: () => void
    /**
     * 告诉内核"便签数据变了，主列表该重新拉一遍"（v2.3.4）
     * 插件改了别人的数据（最典型：保险箱把便签加密隐藏），用户关掉插件页回到列表，
     * 旧实现还留着那张卡 —— 看起来就是"锁了没反应"。有这个就能即时刷新。
     */
    notifyNotesChanged: () => void
    addMenuCommand: (cmd: { id: string; label: string; hint?: string; run: (ctx: EditorHandle) => void }) => void
    addCardBadge: (fn: (note: Note) => string | null) => void
    /** v2.2.7：往便签卡片右下角「⋯」菜单加一项，回调收到这条便签的 id */
    addCardCommand: (cmd: { id: string; label: string; icon?: string; onClick: (noteId: string) => void }) => void
    /** v2.2.7：程序化打开某个插件整页（参数是 addPage 时登记的 id） */
    openPage: (id: string) => void
    addPage: (page: { id: string; label: string; icon?: string; render: (el: HTMLElement, api: PluginAPI) => void }) => void
    /** 在「设置」里给插件自己开一块 UI（v0.3） */
    addSettingsSection: (section: { id: string; label: string; render: (el: HTMLElement, api: PluginAPI) => void }) => void
    toast: (msg: string) => void
    /**
     * v2.3.5：应用内确认框（Promise：true = 用户点了确定）。
     * 插件别再调原生 window.confirm —— 手机 WebView 里那是另一套皮、样式割裂，
     * 个别环境还会被直接拦掉，用户点完什么都没发生。走内核就是统一的对话框队列，
     * 不会和别的弹窗叠在一起。
     */
    confirm: (opts: { title?: string; message: string; okText?: string; cancelText?: string; danger?: boolean }) => Promise<boolean>

    // ===== v1.2.0：插件 UI 承载 =====
    /**
     * 在顶栏「扩展」面板里加一个入口按钮。点它跑 onClick，参数是内核给的一个空容器，
     * 插件在里面渲染自己的界面（或干脆调 ui.modal 开弹窗）。
     * 这是 1.2 之前那些"往 body 上钉悬浮按钮"的**唯一替代品**。
     */
    button: (btn: {
      id: string
      label: string
      icon?: string
      hint?: string
      onClick: (host: HTMLElement) => void
    }) => void
    /** 往某个槽位挂一块 UI，返回句柄；插件不需要自己管 DOM 归属 */
    mount: (slot: SlotName, render: (el: HTMLElement) => void) => MountHandle
    /** 开一个内核提供的弹窗：遮罩、关闭、ESC、焦点都归内核管 */
    modal: (opts: { title: string; width?: number; render?: (m: ModalHandle) => void }) => ModalHandle
    /** 注入插件自己的样式。内核会自动加 `[data-plg-host="<id>"]` 前缀，类名不会外泄 */
    css: (text: string) => void
    /** 建一个带 class/text 的元素，省掉 createElement 的样板 */
    el: (tag: string, cls?: string, text?: string) => HTMLElement

    // ===== v1.2.1：承载面声明 + 视图栈 =====
    /**
     * 加一个带承载面声明的入口。比 button() 多知道"该占多大地方"：
     * surface='modal' 由内核开弹窗，surface='page' 由内核开整页并管返回。
     */
    entry: (opts: EntryOptions) => void
    /**
     * 在整页视图里压一层（列表 → 详情 → 详情里的详情）。
     * 必须在 surface='page' 的 render 里调用。
     */
    pushView: (build: (host: HTMLElement) => void, title?: string) => void
    /** 退一层整页视图 */
    back: () => void
  }
  editor: EditorHandle
  notes: {
    list: () => Promise<Note[]>
    create: (input: { title?: string; content?: string; color?: string; type?: string; meta?: Record<string, unknown> }) => Promise<Note>
    update: (id: string, patch: Partial<Note>) => Promise<Note>
  }
  storage: {
    get: <T = unknown>(key: string) => T | null
    set: (key: string, value: unknown) => void
    remove: (key: string) => void
  }
  time: {
    now: () => Date
    format: (date?: Date | number | string, options?: Intl.DateTimeFormatOptions) => string
  }
  http: { fetch: (url: string, init?: RequestInit) => Promise<Response> }
  /** 调用本插件服务端 server.js 的 onCall(ctx, method, args) */
  call: (method: string, args?: unknown) => Promise<unknown>
}
