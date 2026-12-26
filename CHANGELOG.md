# MemoPad 版本历程（0.1.0 → 2.1.4）

自托管便签。一个容器、一个数据目录、一层可插拔插件，数据在自己手里。
从第一行代码到 1.0 共 30 个发布版本，下面每一条都对应一个真实装到飞牛 NAS 上的包。

## 一、能力主线

| 版本 | 一句话 | 数据库 |
|---|---|---|
| 0.1.0 | 能写、能存、能看：便签墙 + 编辑器 + 自动保存 | 1 |
| 0.2.0 | 内核有"发布内容"的能力，但业务功能一个都不进内核；类型 / meta 字段 | 2 |
| 0.3.0 | 插件能存东西、找东西、有自己的设置页 | 3 |
| 0.4.0 | 数据能带走（整库导出）；镜像 86MB → 47MB | 4 |
| 0.5.0 | 标签：加、改名、按标签筛 | 5 |
| 0.6.0 | 标签打理：多标签 AND、合并、按标签批量操作 | 5（不变，可回退） |
| 0.7.0 | 开关体系（"能关的东西才敢加"）+ 批量撤销 + 标签颜色/排序 | 5 → 6 |
| 0.8.0 | 多用户，默认关；一人一个库文件 | 6 → 7 |
| 0.9.0 | 只读分享链接、插件 `ctx.asUser`、前端拆 chunk | 7 → 8 |
| 0.10.0 | 站点分享 / 附件分享 / 口令 / 有效期 + 第一个 FPK 应用包 | 8 → 9 |
| 0.11.0 | 站点分页、RSS、改口令 | 9 |
| 0.12.0 | 编辑器大纲、图片浏览器端压缩、插件写附件 + multipart | 9 |
| 0.13.0 | 备份真的能恢复（"数据不该丢"） | 9 |
| 0.14.0 | 双向链接、标题折叠、清单稳定 | 9 → 10 |
| 0.15.0~0.17.0 | 编辑器细化、性能、FPK 打包链路 | 10 |
| 0.17.1~0.17.3 | 三个安装事故的修复（见下） | 10 |
| 0.18.0 | 搜索重写：切词 + 词间 AND + 标题正文标签通吃 | 10 |
| 0.19.0 | Markdown 粘贴即排版、Tiptap 表格、PWA 白屏修复 | 10 |
| 0.20.0 | 插件 2.0：cron 定时、设置项声明、日志面板 | 10 |
| 0.21.0 | 数据安全：两步式恢复（体检 → 覆盖/合并）+ 全量 Markdown 包 | 10 |
| 0.22.0 | 插件闭环：恢复后插件自动重载、插件日志落盘、恢复日志 | 10 |
| 0.23.0 | 离线可写：本地队列 + 联网自动同步 + 移动端快速捕捉 | 10 |
| 0.24.0 | 规模：服务端分页 + 按需加载，一万条不卡 | 10 |
| **1.0.0** | 收口：错误可见、文案统一、升级回滚演练、文档对齐 | 10 |
| 1.1.0~1.9.0 | UI 六步整理（主题/承载面/移动端/视觉刻度）+ 冲突保护 + 插件闭环 + 附件维护 + 测试基建 | 10 |
| 2.0.0 | 便签墙看得见图：服务端缩略图 + 视觉 2.0 + 手机端先做扎实（**镜像缺 `@img/colour`，装机无限重启**） | **11** |
| **2.0.1** | 修 2.0.0 的启动崩溃：依赖按声明推导 + 三道打包校验 + sharp 懒加载降级 | 11 |
| **2.0.2** | 外观收口：色带移到卡片顶部（只有纯文字卡）、圆角五档 token 全局统一、原生 alert/confirm/prompt/select 全部换成应用内组件 | 11 |
| **2.0.3** | 飞牛宿主侧收尾：新图标全套 8 档尺寸 + 透明底、卸载时真的弹「保留数据 / 删除数据」、开发者署名改 nbbjs | 11 |
| **2.1.0** | 界面重排：手机顶栏两行并一行、主操作改镂空（全站不再有实心色块）、分类从顶部色带改成整卡淡底、置顶改描边 + 暖色图钉 | 11 |
| **2.1.1** | 主题可只写主色：`accent-fg`/`accent-soft`/`focus-ring`/`hover` 从 accent 推导，缺的按当前模式取兜底；新增海蓝主题 | 11 |
| **2.1.2** | 小米便签导入的图真的存下来了：插件升级 0.2.0（保留 fileId、下载落附件）；`ctx.files.attach` 顺手补缩略图 | 11 |
| **2.1.3** | 内置插件说得清了：用户插件目录优先于镜像内置、内置插件不能卸载（返回 `builtin`）、卸载反馈从页面顶部挪到 toast | 11 |

## 二、三次真实的安装事故（都是自己的锅，都写在这里）

**1）0.17.0：`app.tgz` 没打进去**
`tools/make-fpk.sh` 把 `app/` 目录直接塞进了 fpk，而飞牛安装器只认 `app.tgz`。
`APP_INSTALL_FAILED_PKG_EXCEPTION`。修法：打包时先 `tar -czf app.tgz -C app .`，注意 `-C app .`
让包内是 `./ui` 而不是 `./app/ui`。

**2）0.17.3：6 个生命周期脚本缺 shebang**
`LOAD_SNIPPET` heredoc 首行直接是 `APP_DEST=...`，内核 `execve()` 读到 `AP` 不是 `#!`，
返回 `ENOEXEC`，安装器记 `APP_INSTALL_FAILED_INSTALL_INIT_EXCEPTION`，`REASON` 为空
（异常发生在脚本进程起来之前，没有输出可抓）。修法：循环写脚本时统一补 `#!/bin/bash` 首行，
打包前做体检（9 个脚本逐个查 shebang / `bash -n` / 权限），不合格直接 `exit 1`。

**3）0.21.0：镜像还在 app.tgz 里就去 load**
飞牛的 `install_init` 跑在**解压 `app.tgz` 之前**，此刻镜像还压在包里，
四个候选路径全落空 → 脚本 `exit 0` 跳过 load → compose 按 `pull_policy: never` 找不到镜像
→ `APP_UPDATE_FAILED_INSTALL_INIT_DOCKER_COMPOSE_EXCEPTION` → 自动回滚（数据没丢）。
修法：`LOAD_SNIPPET` 里候选路径都没命中时，直接从 `$(dirname $0)/../app.tgz`
把 `docker/memopad-<ver>-image.tar.gz` 抽到临时目录再 load，load 完清理。
`$(dirname $0)/..` 这一层是必需的——飞牛执行的是 `<应用根>/cmd/install_init`。
0.22.0 起所有包都带这个修复。

## 三、1.0.0 之前压过的真实坑（节选）

- **WAL 与重启**：早期用 `journal_mode=WAL` 但没做 checkpoint，进程被 `SIGKILL` 后
  偶尔读到旧快照。修法：正常关闭时 checkpoint，启动时执行一次 `wal_checkpoint(TRUNCATE)`。
- **离线判定不可靠**：公司代理/VPN 下 `navigator.onLine` 恒为 true，`online` 事件也不触发。
  所以 0.23 的离线队列除了监听事件，还每 30 秒兜底试一次真请求。
- **CDP 断网模拟会随连接复位**：`Network.emulateNetworkConditions` 在 WebSocket 断开时失效，
  必须"断网 → 操作 → 检查"在同一连接内完成，否则测出来的是假的。
- **静默失败最伤人**：0.23 之前列表加载失败是空列表，用户以为数据丢了；
  `act`（置顶/归档/删除）失败只 `console.error`；编辑器自动保存失败时"已自动保存"照常显示。
  1.0.0 把这三处全部改成可见文案。

## 四、1.0.0 的验收标准

1. 写：打开就能写，自动保存失败必须看得见（不能假装存上了）
2. 找：中文多词搜索，命中位置高亮
3. 存：备份能恢复，恢复前自动再备份一次
4. 扩：插件能做事、能定时、能存东西、能对外开路由，换库后自动重活
5. 稳：一万条不卡；断网能新建、联网自动补；重启不丢数据
6. 装：FPK 一键装（自带镜像，不联网拉取）

## 四、1.1.0 主题地基（UI 整理第一步）

1.0 的主题是坏的，而且不是"不好看"那种坏，是**逻辑上不可能对**：

- `@media (prefers-color-scheme: dark)` 只覆盖了 7 个区块
- `html[data-theme="dark"]` 又只覆盖另外 5 个
- 两套机制并存，谁都没覆盖全 → 手动选浅色 + 系统是深色时，页面是白的，底部快速捕捉条是黑的

1.1.0 把它们全部拆掉，换成一条路径：**主题包给出一组 token，运行时写成 `:root` 的 CSS 变量，组件只认 `var()`**。

### 做了什么

| 项 | 内容 |
|---|---|
| token | 41 个（配色 36 + 标签色 5），亮/暗两组，顺序固定 |
| 主题包 | `server/themes/{default,eye-care,contrast}.json`，用户可往 `DATA_DIR/themes/` 丢自己的，同 id 覆盖内置 |
| 接口 | `GET /api/themes`（列表，含 token）、`GET /api/themes/:id` |
| 首屏 | `index.html` 内联脚本读缓存直接写变量，React 起来之前颜色就对了，不闪白 |
| 设置页 | "主题包下拉 × 模式三选一"，两者独立：换包不影响跟随系统 |
| 清理 | 12 处组件级深色补丁全删；60 余处硬编码颜色换成 token；3 个拼错的变量名（`--bg-soft`/`--bg-hover`/`--border`）修正 |

### 三处兜底

同一份默认配色现在存在于三处，任一失效都不白屏：

1. 接口下发的主题包（正常运行）
2. `app.css` 的 `:root`（首屏脚本被拦时）
3. `theme.ts` 的 `FALLBACK_TOKENS`（接口挂了且无缓存）

`node tools/check-tokens.mjs` 负责保证三者一致，`node tools/check-contrast.mjs` 负责保证 150 组配对全部达到 WCAG AA。

### 已知取舍

- **色点（选便签颜色的小圆点）不跟主题**：深色模式里如果也变成深色块，"黄色便签"和"绿色便签"就分不出来了，所以固定用亮色
- **toast 固定深底浅字**：它是浮在最上层的反色层，两套主题下都要能一眼看见
- **卡片在暗色下保留彩色**（用户选 A）：用的是"深色版彩色"，不是灰

## 五、1.2.0 插件 UI 承载体系（UI 整理第二步，破坏性变更）

### 问题不是"插件写得糙"

三个导入插件分别往 body 上钉悬浮按钮：

| 插件 | 坐标 | 类名 |
|---|---|---|
| `md-import` | `right:18px; bottom:134px; z-index:9000` | `.mdi-*` |
| `oppo-note-import` | `right:18px; bottom:134px; z-index:9000` | `.mp-*` |
| `mi-note-import` | `right:18px; bottom:82px; z-index:9000` | `.mp-*` |

前两个**坐标一字不差**，同时开启就完全重叠；后两个**共用六个 `.mp-*` 类名**、各自往 head 塞 `<style>`，
样式互相覆盖。根子在内核没给承载位 —— 插件只能去抢 body。

### 做法

内核给出承载位，同时把抢 body 的路堵死：

| 新能力 | 作用 |
|---|---|
| `api.ui.button({ id, label, onClick })` | 入口注册到顶栏「扩展」面板 |
| `api.ui.mount(slot, render)` | 往 panel / settings / page 槽位挂界面，返回 `{ el, dispose }` |
| `api.ui.modal({ title, render })` | 内核托管弹窗：遮罩、标题、× 、ESC、焦点都归内核 |
| `api.ui.css(text)` | 注样式，自动加 `[data-plg-host="<id>"]` 前缀，类名不再外泄 |

拦截层（`web/src/plugin/dom-guard.ts`）：插件作用域内对 body / head / documentElement 做
`appendChild / append / prepend / insertBefore / replaceChild / before / after / replaceWith`
**直接抛错**；`innerHTML` / `outerHTML` 赋值只记录不抛（避免当场炸页面）。
违规会进「扩展」面板，用户看得见是哪个插件在乱来。**没有兼容开关**。

### 实测

用一个故意违规的临时插件验证（验证完已删，代码留在 `docs/samples/违规插件示例-别这么写.js`）：

```
[MemoPad] 插件 zz-guard-test 不允许 appendChild 到 body。请改用 api.ui.mount() / api.ui.modal() / api.ui.css()。
[MemoPad] 插件 zz-guard-test 不允许 appendChild 到 head。……
```

同一次运行里 `api.ui.button()` / `api.ui.mount('panel')` 正常注册，`data-plg-host` 容器内 append 放行。
页面上 `document.body.children` 只剩 `#root` 一个。

### 顺带修掉的历史哑弹

| 插件 | 症状 | 原因 |
|---|---|---|
| blog / file-box / nav / tag-weekly | 从来没加载成功过 | 用 `exports.activate = ...`（CJS 写法），ESM 里 `ReferenceError: exports is not defined` |
| md-import | 激活错误被吞 | 模块加载即 `mount()`，绕过 `activate`，内核的 try/catch 管不到 |
| 所有插件页 | 拿到残废 api | 整页视图只传了 `{ id, version }`，插件调 `api.notes` 必炸 |

全部修完，现在 10 个插件 `activate` 全部正常。

### 代价

插件弹窗以前各写一套白底卡片，深色模式下白得刺眼；现在统一走内核 modal，
颜色取自主题变量，暗色模式自动跟着变 —— 这是承载位收回后的直接红利。

## 六、1.2.1 承载面声明 + 视图栈

### 为什么要加这一层

1.2.0 给了 `ui.button()` + `ui.modal()`，所有入口长得一样。但导入是"办完就关"，
博客是"列表→文章→文章里的链接"，两者塞进同一个弹窗就是套娃。内核不该靠插件名猜，
得让插件自己说。

```js
api.ui.entry({ id, label, surface: 'modal' | 'page' | 'slot', render })
```

| surface | 内核给什么 | 适合 |
|---|---|---|
| `modal`（默认） | 弹窗外壳，插件只拿正文 | 导入、确认、快速设置 |
| `page` | 整页 + 返回按钮 + 视图栈 | 博客、文件柜、导航站 |
| `slot` | 扩展面板里的一格 | 统计、状态、开关 |

外壳归内核、内容归插件的原则没变：标题栏、遮罩、ESC、返回栈都由内核处理，
插件只画正文。

### 视图栈

配套 `api.ui.pushView(build, title)` / `api.ui.back()`。博客点进文章压一层，
左上角 ✕ 自动变 ←，返回时上一层的滚动位置还在（不销毁，只是隐藏）。
插件不用写 router。

实测（hello-world 里做了三个示例）：

```
入口清单: 示例：一次性动作 | 示例：常驻内容 | 示例：辅助块
modal:  host=hello-world  title=示例：一次性动作  按钮=关掉
push后: title=第一条  head=←  views=2  可见层=1
返回后: title=示例：常驻内容  head=✕  views=1
关闭后: page 数=0   body=DIV#root
```

### 整页收成一条路

原来 `addPage()` 的整页和新的 `page` 面是两套实现，改成一个 `PluginPageHost`：
addPage 注册的页面也被适配成 page 入口走同一条路。于是 blog / file-box / nav
四个老插件不用改一行，也自动有了返回栈。

顺带修掉：

| 问题 | 修法 |
|---|---|
| 整页右下角显示裸插件 id（`file-box`） | `registry.names` 映射，显示「文件柜」 |
| 整页能横向拖出一截空白 | `.plg-page-body` 改 `overflow-x:hidden` |
| `file-box` / `nav` 往 `innerHTML` 里塞 `<style>`（等于全局样式，深色下还是一块白） | 改走 `api.ui.css()`，颜色换主题变量，作用域自动加前缀 |

### 一个坑

`pushView` 的第一版里，"返回"按钮是 `window.dispatchEvent(new KeyboardEvent('keydown'))`
去复用 ESC 的逻辑 —— 事件从 window 派发不会传到挂在 document 上的监听器，
点了没反应。改成直接调同一个 `popView()` 才对。

---

## 七、1.3.0 移动端可用性

### 真机视口下量出来的问题

用 390×844（iPhone 14 尺寸）跑，`document.scrollWidth` 是 **549**，比视口宽 159px ——
整个页面能左右拖动。溢出的源头是顶栏：5 个图标按钮 + 搜索框，搜索框里的
`input` 没有 `min-width:0`，被 placeholder 的宽度撑开，把按钮全顶出屏幕。

| 问题 | 数据 | 修法 |
|---|---|---|
| 顶栏撑破视口 | scrollWidth 549 / 视口 390 | `input{min-width:0}`，整页入口在小屏收进「扩展」面板 |
| 触控目标太小 | 色点 12px、`mini` 按钮 22px 高 | `@media (pointer:coarse)` 下色点 18px、按钮 36px |
| 手指设备上操作行要 hover 才出现 | `opacity:0` | 粗指针下常显，色点独占一行 |
| 输入框聚焦放大整页 | `font-size:15px` | 16px（iOS 的硬门槛） |
| 刘海屏顶进状态栏 | 只有快速捕捉条补了安全区 | 顶栏、整页头、整页底都补 `env(safe-area-inset-*)` |
| 断点 6 套混用 | 560 / 640 / 720 / 721 / 900 / 1280 | 收到 3 档：640 / 900 / 1280 |

修完 scrollWidth = 390，等于视口，一像素都不溢出。

一处判断口径上的修正：原来 `.quick-capture` 用 `min-width:721px` 决定显示与否 ——
按窗口宽度判。但平板横屏窗口很宽、操作照样是手指。改成 `pointer: coarse` 判。

---

## 八、1.4.0 视觉统一

### 圆角从 10 种收到 3 档

改造前 CSS 里 `border-radius` 的值有 3/4/5/6/7/8/10/12/14/16 十种，全是我这几个月
随手加的。远看就是"没对齐"。收成三档：

| 档 | 值 | 用在哪 |
|---|---|---|
| 小 | 4px | code、小徽标 |
| 控件 | `var(--radius-sm)` = 8px | 按钮、输入框、标签、搜索框 |
| 面 | `var(--radius)` = 14px | 卡片、面板、弹窗、整页 |

色点（`.swatch`）保持正圆，不受这套规则管。

### 两个肉眼可见的排版 bug

| 现象 | 原因 | 修法 |
|---|---|---|
| 卡片窄的时候"复制内容"被挤成"复制/内容"两行 | `.mini` 没有 `white-space:nowrap` | 加上 |
| "删除"跑到卡片外面去 | 操作行 `flex-wrap` 默认 nowrap，总宽超卡片就溢出 | `.card-foot` / `.card-actions` 都允许换行 |

修完自检：卡片内所有按钮的右边界相对卡片右边界溢出量 = 0。

---

## 九、1.5.0 多设备冲突保护

### 修的是什么

1.4.0 之前，`PATCH /api/notes/:id` 是**整条覆盖**：读当前行 → 合并字段 → `UPDATE ... updated_at=now()`。
全程没有任何版本比对。后果很具体：

> NAS 浏览器开着这条便签，手机 PWA 也开着同一条。
> 手机上先改完保存 → 浏览器上再保存旧内容 → 手机那段**静默消失**，两边都没有提示。

这不是"概率很低的边缘情况"。一个人同时用 NAS 和手机就是日常。

### 怎么改的

**服务端**（`routes/notes.ts` 的 PATCH）：

请求体新增可选字段 `baseUpdatedAt`——"我这次编辑是基于哪一版"。

- 传了、且库里的 `updated_at` 已经变了 → 返回 **409**，body 是
  `{ conflict: true, error: "...", server: <服务端当前这一条> }`
- 没传 → 视为"我知道我在覆盖"（导入、插件、批量操作用），行为和以前一样
- **只校验正文和标题**：置顶、归档、颜色、标签这类字段级操作不参与比对。
  否则你在手机上点个置顶，会因为电脑上正在改正文而失败，没人能理解这是为什么。

**前端**（`api.ts` + `NoteEditor.tsx`）：

- `req()` 遇到 409 且带 `conflict`，抛一个带 `server` 字段的专用错误，不再当普通失败吞掉
- 编辑器用 `baseRef` 记住打开时的 `updatedAt`，每次保存带上，保存成功后跟着服务端推进
- 409 时**不自动重试**——再发一次还是 409，而且会把用户的改动反复顶上服务端
- 弹出冲突条，三选一：
  - **以我为准**：把基准推到服务端当前版本，再发一次
  - **用服务器版本**：丢弃本地未保存改动，正文换回服务端的
  - **看看差在哪**：两栏并排对比（我这边的正文 / 服务器上的正文）
- 冲突条用 `--warn` 系配色，不是红色报错——用户没做错事，只是两台设备撞了

### 实测记录（真起服务打接口，不是看代码）

| 场景 | 期望 | 实际 |
|---|---|---|
| 另一台设备无 base 覆盖 | 200 | 200 |
| 带过期 base 改正文 | 409 + 对方版本 | 409，`server.content` 正确 |
| 带过期 base 只改 `pinned` | 200 | 200 |
| 带最新 base 改正文 | 200 | 200，内容与置顶都对 |

### 没做的

- 冲突时只给"二选一 + 对比"，**没有做三方合并**（base / mine / server 自动 merge）。正文是富文本，自动合并风险大于收益，交给用户拍板更安全。
- 其它标签页改同一条时的"实时提醒"还没做（要 SSE 或轮询），目前靠保存时那一下发现。

---

## 十、1.6.0 插件生态闭环

### 之前缺什么

插件系统从 0.2 起就能写、能跑、能热更新，但**安装这一步一直是手工的**：
SSH 进容器，把文件夹丢进 `plugins/`，再想办法让它被扫描到。这意味着：

- 普通用户装不了插件（这是"插件化"最讽刺的地方）
- 装错了只能再 SSH 删掉
- 想升级不知道旧的在哪、新的要不要覆盖

这一版补的是这条链路上的"装 / 卸 / 升"。

### 服务端

新增 `server/src/plugins/installer.ts`，两个接口：

| 接口 | 作用 |
|---|---|
| `POST /api/plugins/install` | multipart 上传 .zip，装或升级 |
| `DELETE /api/plugins/:id` | 卸载（`?purge=1` 连数据一起删） |

**自己写 zip 解析**，不引库。理由：alpine 里没有 unzip 命令，server 依赖里也没有 zip 库
（全量导出其实是 tar.gz，路由名 all.zip 是历史遗留）。自己解析的额外好处是
**能在解压前**把每个条目的大小、类型、路径检查一遍。

### 五道安全检查（每道对应一种真实攻击）

| 攻击 | 对策 | 实测 |
|---|---|---|
| zip slip：条目名 `../../etc/passwd` | 路径规范化 + 拒绝 `..` 与绝对路径 | 422「压缩包里有向上穿越的条目」，目录外无残留 ✓ |
| 符号链接逃逸 | 拒绝 unix mode 为链接的条目 | 代码路径 |
| 压缩炸弹 | 条目数 ≤ 800、单文件 ≤ 5MB、解压总量 ≤ 60MB、包 ≤ 20MB | 代码路径 |
| 任意文件类型 | 扩展名白名单（无 .html/.sh） | 422「不允许的文件类型：run.sh」✓ |
| 伪 manifest / 未知权限 | id 正则、必填字段、权限必须是已知集合 | 400「未知权限 "root"」✓ |

### 版本语义

- 同 id 且新版本**更高** → 直接更新
- 同 id 但版本**相同或更低** → 409 + `{code:'conflict', detail:{installed, incoming}}`，
  前端提示"已装 x，包里是 y，确定覆盖？"，用户确认后带 `force=1` 重发
- 卸载默认**只删代码**，`plugin_kv` / `plugin_files` / 事件日志保留：
  卸载不等于要清空用户数据

### 安装期就能发现的错误（这版新加）

插件的服务端脚本必须是 CommonJS（`module.exports = {...}`），因为 `compileModule`
用的是 `(function(module, exports){...})` 外壳 + `vm.runInNewContext`。
以前写错成 ESM（`export function onCall(){}`）**装的时候完全正常**，
启用后只在日志里留一句 `Unexpected token 'export'`，界面上看不出所以然。

现在安装时就静态检查，直接拒绝并给出正确写法。

### 顺带修掉一个结构 bug：内置插件被卷覆盖

内置 10 个插件原来铺在镜像的 `/app/plugins`，而 compose 有
`${TRIM_PKGVAR}/plugins:/app/plugins` —— **容器启动时宿主目录把镜像里的插件整个盖掉**。
（这也解释了为什么有的环境里插件列表是空的。）

改法：
- 镜像内置插件移到 `/app/builtin-plugins`（这个路径不会被任何卷挂载）
- `MEMOPAD_PLUGINS=/app/builtin-plugins:/app/plugins:/data/plugins`（顺序即优先级）
- 安装器明确**不往 builtin 目录装**（否则容器重建插件就没了）
- 暂存区目录以 `.` 开头，`scanPlugins` 跳过它们

### 前端

设置面板 → 插件区顶部一个可拖拽的安装区：

- 拖 .zip 进来 或 点「选择文件」
- 同 id 版本更高直接装；冲突时变成"仍然覆盖 / 知道了"两个按钮，不用重新选文件
- 每个插件行右侧：开关 + 「卸载」（红色文字，二次确认，说明数据会保留）

### 实测记录（真起服务打的接口）

| 场景 | 结果 |
|---|---|
| 装 1.0.0 | 200 installed，列表出现，默认启用 |
| 再装同版本 | 409 conflict，带 installed/incoming |
| force=1 覆盖 | 200 updated |
| 装 2.0.0 | 200 updated，prevVersion=1.0.0 |
| 2.0.0 装回 1.0.0 | 409（降级需确认） |
| 嵌套一层目录的包 | 200，自动剥掉外层目录 |
| 非 zip | 400 bad-zip |
| 带 server.js 的插件装上后调 onCall | 200，返回正确 → 热加载生效 |
| init 注册的路由 | 列表里出现 `GET /x/<id>/ping` → init 真的跑了 |
| 未声明 routes 权限却用 ctx.routes | init 报"未声明 routes 权限"（权限系统有效） |
| 卸载 | 200，目录删除，列表消失 |
| 装真实插件 timestamp / hello-world | 200，ui 与 server 都识别 |

### 已知没做

- 没有"从 URL 安装"（只有上传文件）。理由是 URL 安装等于让服务端去下载任意地址，
  在自托管环境里是新的 SSRF 面，收益不如风险。
- 没有插件市场 / 签名校验。
- `ctx.types.register` 目前不校验 `types` 权限（其它能力都校验），属于宽松点，记在这里。

## 十一、1.7.0 附件维护与分享入口

### 修的是一笔真实的账

1.6 之前"彻底删除便签"只删了 `attachments` 表里的行，**盘上的文件一个都没删**。
你删掉几百条带图的便签，NAS 空间纹丝不动——不是没清理，是删错了地方。

### 这版做了什么

| 能力 | 落点 |
|---|---|
| 删文件收敛成唯一入口 | `server/src/lib/attachment-files.ts`（先删文件再删行、ENOENT 不报错、basename 防穿越） |
| 硬删便签连带删文件 | `routes/notes.ts` 的 `DELETE /:id?hard=1`，返回 `filesDeleted` |
| 清空回收站 | 新增 `POST /api/notes/trash/empty`，连文件带行，幂等 |
| 存储概览 | 新增 `GET /api/attachments/stats`：库/盘/孤儿/缺失/按类型/top10 便签/回收站占用 |
| 孤儿清单与清理 | `GET /api/attachments/orphans`、`POST /api/attachments/orphans/clean`（支持 `dryRun`） |
| 设置面板「存储」 | 三个数字块 + 回收站释放入口 + 刷新/清理孤儿，全走 token |
| 分享入口 | `manifest.webmanifest` 加 `share_target`（GET），前端 `/share` 落成便签后还原地址 |
| 文档单源 | `tools/sync-docs.sh`：docs/ 唯一源，dist 里的带版本副本是生成物 |

### 两个安全决策

- **孤儿判定跨库**：多用户共用同一个 attachments 目录，只查当前用户库会把别人的图判成孤儿。`referencedFilenames()` 把主库 + 所有用户库只读聚合，读完立刻 close；读不到的那份跳过（宁可少判也不误删）。
- **清理前复核**：真正删之前用当前引用集合再过一遍候选名单，避免列表过期删掉刚上传的文件。

### 顺手修的样式 bug

`.mini-btn.danger` 在 `app.css` 里定义了两次，后一条把前一条的 `color` 盖成红色但 `background` 还是红 → **红底红字**，"清理孤儿"按钮是个纯红块。现在只保留一处定义（透明底红字，hover 才填色），备份列表的"删除"也一起正常了。

### 没做

缩略图、图片去重、附件配额、定时自动清理、图片型分享（需 POST + Service Worker）。

## 十二、1.8.0 视觉刻度收口

### 为什么单独一版

1.4 做过"视觉统一"，但只做了一半：字号还有 11 种、`:focus-visible` 零命中、加载还是三个字。
不影响功能，但每加一个面板就有人随手挑个"看着差不多"的字号，界面会越来越散。
这一版把五件事变成硬约束。

### 做了什么

| 项 | 结果 |
|---|---|
| 字号阶梯 | 11 种收敛为 5 种在用（12/13/14/16/20，28 预留）：10·11·11.5→12，12.5→13，15→16，18·19·22→20 |
| 断点 | **核实后确认已经是 640/900/1280 三档**；之前笔记里的 520/600/1200 是把元素 `max-width` 误当断点 |
| 焦点环 | 全局 `:focus-visible` 走 `--focus-ring`，鼠标点击不留环，输入类只变边框 |
| 骨架屏 | 首屏 6 张骨架卡替代"加载中"文字，与真实卡片同网格同尺寸，`prefers-reduced-motion` 不动画 |
| 色点选中态 | 当前颜色加外描边 + `aria-pressed`，hover 不抖 |
| 字面色复查 | 冲突条按钮 `#fff` 改 `var(--accent-fg)`；开关圆钮与 Toast 底色确认为有意为之，保留 |

### 实测

- `getComputedStyle`：cardTitle 16 / cardTime 12 / mini 12 / editorBody 16 / drawerHead 20
- CDP 连按 Tab：`.icon-btn` 等逐个 `outline 2px rgb(47,111,78)`，`matches(':focus-visible') = true`；输入框无环
- 骨架屏：页面脚本前劫持 `fetch` 把 `/api/notes` 延迟 8 秒 → 稳定截到 6 张骨架卡，放行后变 8 张真卡
- 色点：`on=1`、`aria-pressed=true` 落在当前颜色上
- 1280 与 390 两档 `scrollWidth === clientWidth`（无横向溢出）
- `check-tokens` 41×2 三处一致；`check-contrast` 150 组 0 不达标

### 没做

字号没做成 CSS 变量（要改 100+ 处并扩自检脚本）；没有像素级视觉回归（需引 playwright）；插件自带 CSS 不在此约束内。

---

## 十三、1.9.0 自动化测试

### 为什么单独一版

前面每版都是"手动造数据 + curl + 截图"验收，验完就散：1.6 手动试过 zip slip、1.7 手动试过硬删连文件，
但从那以后没有任何机制阻止它被改坏；而且手动验收只覆盖"想得到的路径"。
这一版把它们写成断言，跑一遍 14 个文件 126 条、35 秒。

### 做了什么

| 新增 | 内容 |
|---|---|
| `server/test/lib/harness.ts` | 起真服务进程（tsx + 随机端口 + 独占临时目录），带 cookie 罐子、附件/插件上传助手 |
| `server/test/lib/zip.ts` | 80 行手写 zip 构造器：能造 zip slip、符号链接（`0o120777`）、声明大小撒谎的炸弹 |
| `smoke.test.ts` | 6 条：health 自洽、便签 CRUD、分页头、中文子串搜索、多标签 AND |
| `installer.test.ts` | 18 条：五道闸门（穿越/绝对路径/软链/单文件 5MB/总量 60MB/800 条目/扩展名/manifest/ESM 语法）+ 版本语义 + 卸载，每条失败都验"磁盘无残渣" |
| `conflict.test.ts` | 7 条：409 触发条件，以及**不**该触发的四种（改色/置顶/归档/不带 base） |
| `attachments.test.ts` | 10 条：统计对齐、孤儿 dryRun/真删、硬删连文件、清空回收站幂等、路径穿越、缺失上报、`.DS_Store` 跳过 |
| `auth.test.ts` | 8 条：一人一库隔离、未登录 401、非管理员 403、关 adminOnly 后放行、弱口令拒绝 |
| `export.test.ts` | 5 条：notes.json 结构/字段/标签/附件清单、**导出里的附件链接必须真能打开**、notes.md 人读版、all.zip 目录结构与 front-matter |
| `backup-restore.test.ts` | 8 条：备份含库/附件/manifest、名称格式、下载/删除/404、体检报数、非法名 400、replace 真回滚且自动 preBackup、token 一次性、merge 只补不覆盖 |
| `shares.test.ts` | 10 条：创建/访问/JSON 形态/浏览量、撤销后立刻 404、总开关关掉存量链接失效（开关回开又活）、口令页不泄露正文与标题、错口令 401、对口令 302+cookie、目标被删给"已删除" |
| `tags.test.ts` | 6 条：列表计数、改名/重名 409/空名 400、颜色开关关掉仍返回 default 且写入静默忽略、手动排序写入与开关回落、合并去重、删标签只解绑不删便签 |
| `batch-undo.test.ts` | 8 条：参数白名单、按标签批量归档、token 一次性 410、批量进回收站/恢复、**改色撤销要逐条回自己的原色**、多标签取交集、undo 开关关掉不发 token |
| `links.test.ts` | 7 条：先有目标后写引用、先写引用后建目标（`resyncInbound`）、目标改名引用方正文跟着改、删引用清边、目标进回收站链接隐藏且恢复后回来、自引用/重复/空括号不建边 |
| `plugins-runtime.test.ts` | 12 条：装完默认启用、call 传参/返回值/抛错变 `ok:false`、storage 跨调用持久、设置读写、禁用后调用与对外地址都 403、无 token 401、请求头 token、路由参数、令牌重置使旧 token 失效、assets 越界 404、`public:true` 匿名可访问 |
| `misc.test.ts` | 10 条：附件按文件名取（原始字节一致、路径穿越 404）、分页三个响应头自洽、标签过滤与"标签不存在给空数组"、搜索 snippet、主题三套 token、开关未知 key、插件日志空与下载、**公开页图片只放行本分享范围** |
| `unit.test.ts` | 11 条：`htmlToText`/`deriveTitle`、`tokenizeQuery`/`snippetOf`、cron 解析与匹配（含"日与周同时指定取或"）、`compareVersion`、`parseWikiTitles`、`normalizeTagName` |
| `tsconfig.test.json` + `npm test` / `npm run test:types` | 测试文件也进 tsc；零新增依赖（只用 `node:test`） |

### 为什么是黑盒起真进程

1. `adminOnly` 必须注册在 `app.route` **之前** —— 注册顺序本身就是被测对象，进程内复刻等于重写被测逻辑；
2. 插件安装会写目录、停运行时、改库，进程内用例互相污染；
3. 要验"失败路径有没有留 `.staging-*`"，只有真文件系统能答。

### 变异验证（证明断言有效）

故意改坏两处源码，确认测试真的变红，再还原：

| 变异 | 期望 | 实际 |
|---|---|---|
| 硬删便签不再调 `deleteFilesOfNote`（回到 1.7 修的 bug） | 附件测试红 | 红 |
| `MAX_ENTRY_BYTES` 5MB → 50MB | 炸弹用例红 | 红 |
| 公开页去掉 `Cache-Control: no-store` | 分享测试红 | 红 |
| `[[标题]]` 单篇上限 200 → 50 | 纯函数测试红 | 红 |
| 撤销快照把颜色统一刷成 `default` | 批量改色撤销红 | 红 |
| 公开页附件改回"按文件名裸查" | 杂项测试红 | 红 |

还原后全绿（`cp` 备份 → 覆盖回 → 重跑确认）。

### 写测试时抓出的 4 个真 bug（已修）

1. **导出 JSON 里附件是死链**：`url: '/api/files/${a.id}'`，而 `/api/files/:filename` 要的是盘上文件名（`${id}.${ext}`）——每张图 404。改用 `a.filename`。
2. **分享口令页把标题印在门口**：标题默认取正文首行，很多时候就是内容摘要。加了口令却把摘要亮在门上，等于锁了门把东西摆窗台。改：口令页不带标题。
3. **颜色开关关掉后，标签 PATCH 返回库里的旧颜色**：列表接口此时一律给 `default`，两个接口自相矛盾。改成返回"生效后的值"。
4. **公开页的附件按文件名裸查，范围失控**：`attachments` 是整库共享的一张表，`SELECT * FROM attachments WHERE filename = ?` 等于"拿到一条便签分享，就能读这个用户的所有图片"——文件名是 uuid 不好猜，但"难猜"不是权限。新增 `attachmentInScope()`，按 note / tag / site / file 四种分享各自的范围放行，范围外的附件一律 404。

另有两处不是 bug、是"我以为有"：正文里的 `#标签` 不会被解析成标签（前后端都没这段逻辑）；插件装完默认是**启用**的（`enabled=1 ON CONFLICT DO NOTHING`，升级不会打开用户关掉的插件）。两条都写进了工作日志 §4。

### 顺手纠正的两处旧笔记

1. **schemaVersion 是 10，不是 19**：`MIGRATIONS.length === 10`（最后一条是 v0.14 的 `note_links`）。已在 smoke 里钉成常量。
2. **回收站参数是 `?view=trash`**，不是 `?trash=1`（写错时接口当没看见、仍返回 200 默认列表）。

### 没做

前端 E2E / 像素对比（要引 playwright）；覆盖率统计；性能基准（测试里只有几十条数据）；并发写库；大附件真上传。
界面相关的仍靠人眼 + CDP 抽查，这一层测试管不到。

---

## 十四、2.0.0 UI 升级：便签墙第一次真的看得见图

这一版用户给的三条硬约束：**视觉走"现代极简"（白卡 + 左色条，不整卡彩底）**、**卡片必须显示缩略图**、**手机端优先做，桌面只保证不坏**。内部拆三步（地基 → 视觉+图 → 手机结构），对外只交一次包。

### 三个硬伤（动手前先认）

1. `NoteCard.tsx` 里没有任何 `<img>` —— 写了照片的便签在墙上和纯文字便签长一样；
2. 卡片只有一种形态，密度不可调；
3. 样式没分层：1188 行单文件、208 个类，v0.x 一路追加。

### 缩略图放服务端（不是前端 canvas）

用户直接纠正："服务端可以做图片处理，飞牛允许上传最大 10G 单文件，上次只是意外被风控。"

| 参数 | 值 |
|---|---|
| 长边 | 640px（`fit:inside`，不放大） |
| 格式 | WebP q72 |
| 位置 | 与原图同目录 `x.jpg` → `x.thumb.webp` |
| 库标记 | `thumb` 列：`NULL`=没试过 / `'文件名'`=有 / `''`=试过但生不出来 |
| 每便签最多显示 | 4 张，超出显示 `+N` |

三个只有服务端方案才有的好处：存量图能回填（启动 3 秒后自动跑，也可手动点）、多端一致、参数单点。

**差点踩死的坑**：`referencedFilenames` 是孤儿清理的白名单，缩略图不在 `filename` 列里，不把 `thumb` 加进集合，一次清理就把所有缩略图删光。`deleteFilesOfNote` 同理。

**镜像体积**：sharp 是原生模块，alpine 要 musl 版。`fetch-sharp-musl.sh` 单独装一份到 `build-img/sharpmusl`，`make-image-slim.sh` 拷进镜像 + `--external:sharp`。实测 **48.7MB → 55MB**（+6.3MB），比预估的 58~62MB 好。

### 视觉：盖一层，不重写

新建 `v2.css`（355 行）只做覆盖，旧规则一条不删（里面混着功能性声明，删错就少功能）。同时把 `styles.css` 按职责拆成 6 个文件（78/39/144/326/448/183 行，逐行核对无损）。

`v2.css` 顶部钉死四条设计约束：颜色只走 token、圆角只用三档变量、断点只用 640/900/1280、色点与 Toast 的反色是有意为之。

手机端 6 个问题全是截图才看见的：

| 现象 | 根因 | 修法 |
|---|---|---|
| 选中态黑底与"全部"撞色 | 旧规则 `background: var(--text)` | 主色淡底 |
| 卡片底部撑到 90px | 7 色点 + 4 按钮平铺 | 色点入标签行、操作收进"⋯" |
| "标签"按钮压住第 4 个 chip | 横滚容器与固定按钮重叠 | 拆 `.tag-scroll` + `.tag-more` |
| 灯箱只盖一张卡 | `fixed` 遇上祖先 `transform` | `createPortal` + 去 transform |
| 编辑器标题把"已保存"挤出屏 | `<input>` 默认 `min-width:auto` | `.title-input{min-width:0}` |
| 工具栏换行吃 90px | `flex-wrap:wrap` | 单行横滚 |

最后一条与 v1.4 顶栏那个"整页横向可拖"是同一个坑，第二次踩，已写进文档防第三次。

### 桌面：不乱动，先留位置

`.app{--sidebar-w:0px}`，顶栏/tabs/tagbar/墙的 `padding-left` 全写成 `calc(20px + var(--sidebar-w))`。以后加侧栏只改这一个变量。

### 验收

- `server/test` 132 条全绿、35 秒（新增 `thumbs.test.ts` 6 条）。
- `check-tokens` 41 token × 2 组三处一致；`check-contrast` 150 组 0 不达标。
- 三档视口（390/820/1280）× 明暗两套截图逐屏看过，390 下 `scrollWidth === innerWidth`。

---

## 十五、2.0.1 事故修复：一个没拷的包，让整个应用无限重启

2.0.0 装到飞牛上**起来 0.7 秒就退**，`restart: unless-stopped` 把它无限拉起：

```
Error: Cannot find module '@img/colour'
Require stack:
- /app/server/node_modules/sharp/dist/colour.cjs
```

### 根因

sharp 0.34 起把颜色空间拆成独立包 `@img/colour`，`colour.cjs` 第 5 行 require 它。
而 `make-image-slim.sh` 当时是手写点名拷两个平台包，漏了它：

```bash
sudo cp -a "$SHARP_SRC/@img/sharp-linuxmusl-x64" \
           "$SHARP_SRC/@img/sharp-libvips-linuxmusl-x64" \
           "$R/app/server/node_modules/@img/"
```

同时 `thumbs.ts` 顶部是 `import sharp from 'sharp'`——顶层 import 的失败是**整个进程退出**，
不是"缩略图不可用"。缩略图这个锦上添花的功能，把主体一起带走了。

我的静态校验当时查了 `sharp/package.json`、`sharp-linuxmusl-x64`、`libvips` 三个路径，
唯独漏了真正缺的那个。教训：**校验清单不能靠脑子列，要从依赖声明读。**

### 三处改动

1. **按声明推导**：读 `sharp` 的 `dependencies` + `optionalDependencies`，声明什么铺什么。
   （第一次改只读了 `dependencies`，漏掉两个平台包，镜像掉到 47MB——少的就是 18MB libvips，
   所以两个字段都必须读。）
2. **三道硬校验**：依赖目录齐全 / 三个关键文件通配点名 / `readelf` 读 libvips 的 `NEEDED`
   到底座里逐个找（`libstdc++.so.6`、`libgcc_s.so.1`、musl loader）。缺任何一项 `exit 1`。
3. **sharp 懒加载 + 降级**：`eval('require')` 在 cjs 里取模块 require（`globalThis.require` 是 undefined，
   只能 eval；这也是 `import.meta.url` 在 cjs 里为空的第三次踩坑），失败则 `getSharp()` 返回 null，
   所有缩略图请求快速返回 null，卡片回落原图。`/api/health` 新增 `thumbs: true|false`。

### 实测（造真环境验，不靠推断）

| 场景 | 结果 |
|---|---|
| 无 sharp | 服务启动，`thumbs:false`，日志 `Cannot find module 'sharp'` |
| 有 sharp 但删掉 `@img/colour`（复现真机故障） | 服务启动，`thumbs:false`，日志 `Cannot find module '@img/colour'` |
| sharp 完整 | 服务启动，`thumbs:true` |

三种场景进程都活着，没有一次退出。测试 132 条仍全绿。

## 十六、2.0.2 外观收口：把系统弹窗赶出去

两件事，都是装到手机上才看出来的：

**1）卡片色条在真机上等于没有**
原来颜色是卡片左侧 3px 竖条。手机上宽度只有 390，3px 细条 + 极淡 pastel（`--card-pink: #fde8ef`）
在白底上肉眼几乎看不见——用户原话是"低饱和看不见"。改法：

- 位置从左侧竖条改成**卡片顶部 8px 通栏横带**，圆角跟着卡片上沿走（用上了卡片本来空着的上沿）。
- 只给**纯文字卡**加（`.card:not(.has-media)`）。带图卡图片铺满顶部，色带要么被图盖住、
  要么和图撞色（紫带压紫图等于没有），而且图片本身就是视觉锚点。
- 颜色做同色相加饱和：`filter: saturate(2.8) brightness(.9)`。token 不动，六种便签色仍是原来的值，
  只是渲染层压深一档。置顶卡的色带加高到 11px。

**2）原生弹窗和界面完全两张皮**
原生 `<select>` 展开层是系统画的（白框、方角、系统绿点），`alert()` 是系统灰框，
手机上还会弹半屏滚轮。清点下来：`alert` 31 处、`confirm` 11 处、`prompt` 12 处、`<select>` 6 个，
全在 `SettingsPanel.tsx` / `App.tsx` / `NoteEditor.tsx`。新增三个组件替换干净：

| 文件 | 替换什么 | 做法 |
|---|---|---|
| `ui/toast.tsx` | `alert()` | 顶部白卡 + 左侧 3px 竖条，最多同时 3 条、2.6s 自动消失；`alert` 里的 `\n` 用 `white-space: pre-line` 保留 |
| `ui/Dialog.tsx` | `confirm()` / `prompt()` | 命令式 Promise（`confirmDlg` / `promptDlg` / `alertDlg`），单宿主排队，危险操作用红色主按钮，prompt 支持 `validate` |
| `ui/Select.tsx` | `<select>` | 触发器沿用原按钮外观，展开是手机底部抽屉 / 桌面居中弹层，选中行主色加粗 + 右侧圆点 |

配套：`styles/ui-kit.css`（新文件，接在 v2.css 之后），i18n 补 7 个 `ui.*` 词条。
插件侧 `api.ui.toast()` 复用同一个 `toast`（`bindToast` 改指向），插件作者不用改代码。

**3）圆角统一成五档**
原来 CSS 里散着裸写 `4px` 7 处、`999px` 13 处，还有 `--radius-sm/radius/radius-lg` 三档，
嵌套处（`.seg` 14px 里套 `.seg-btn` 8px、`.tag-sheet` 20px 里套 item 14px）视觉上不同心。
现在：

```
--radius-xs 4 / --radius-sm 8 / --radius 14 / --radius-lg 20 / --radius-full 999
```

裸 px 全部清掉（`50%`、`0` 保留：一个是正圆，一个是贴边），嵌套处用 `calc(外层 - 内边距)`：
`.seg-btn` = `calc(var(--radius) - 3px)` = 11，`.tag-sheet-item` / `.sel-item` = 8。

**验收（真机尺寸 390×844 @2x，跑真进程截图）**：备份 → 顶部 toast「备份完成…」；
删备份 → 确认弹窗；改名 → 带输入框的弹窗（聚焦绿环、回车确认、校验提示）；
语言/主题/标签颜色/批量改色/插件设置项 → 底部抽屉。132 条测试仍全绿，`tsc` 0 错。

## 十七、2.0.3 飞牛宿主侧收尾：图标、卸载弹窗、署名

2.0.2 之后你提了三件事：新图标要全局应用、"有些地方不显示图标"、卸载为什么不弹"是否保留数据"。
查下来三件都是**宿主侧（FPK 包里）的活**，一行前端代码都不用改。

**1）图标：产出的不是一张图，是一套 8 档**

`app/ui/config` 里写的是 `"icon": "images/icon_{0}.png"`，`{0}` 由飞牛按场景替换成具体尺寸。
老包里只有 `icon_64.png` 和 `icon_256.png` 两个文件，飞牛去要 32/48/128/512 的时候取不到 ——
这就是"有些地方不显示图标"的直接原因。现在由 `tools/make-icons.py` 一次生齐：

```
fpk/app/ui/images/icon_{32,48,64,96,128,192,256,512}.png   # 飞牛桌面 / 应用中心 / 详情页
fpk/ICON.PNG (64)  fpk/ICON_256.PNG (256)                  # 安装器读的包图标
web/public/icon-192.png / icon-512.png / apple-touch-icon-180.png
web/public/icon.svg                                        # 内嵌 512 PNG，favicon 用它
```

新图是白底的，难点在于**方块里的 M 和底部横线本身也是白色**——"把所有白像素抠成透明"会把
字母抠穿。做法是从四个角做泛洪（只抠与画面外边界连通的白），M 被深色包围，泛洪进不去。
又踩了两个小坑：① 源图自带一层柔光投影，如果按"离纯白多远"给半透明，贴到深色界面上会变成
一圈灰雾 —— 改成二值化（`min(R,G,B) < 242` 才算实体）；② 边缘留了一道 1px 白描边 —— 用
`MinFilter(3)` 内缩 1px，再用 0.6px 高斯补回抗锯齿。32px 下 M 和橙笔尖依然认得出来。

`index.html` 补了 png favicon 与 `apple-touch-icon`（Safari 不吃 svg favicon），
`manifest.webmanifest` 的 icons 换成 192/512 png + svg，`sw.js` 壳缓存升到 `memopad-v6`
并把新图标加进预缓存（不升版的话老用户离线时拿到的还是绿色旧图标）。

**2）卸载不弹窗：不是"没做"，是"根本没定义"**

飞牛的"是否保留数据"弹窗不是应用自己画的，是安装器读 `wizard/uninstall` 里的向导定义生成的。
我们 `fpk/wizard/` 一直是空目录，`cmd/uninstall_init` / `uninstall_callback` 也只有一行 `exit 0`，
所以飞牛没有任何步骤可弹，卸载就是静默删干净。现在：

`wizard/uninstall` 定义一步 `select`（字段 `wizard_data_action`，初值 `keep`）：

| 选项 | 值 | 后果 |
|---|---|---|
| 保留数据（推荐） | `keep` | 便签、附件、插件留在 `TRIM_PKGVAR`，重装自动恢复 |
| 删除数据 | `delete` | 清空 `TRIM_PKGVAR/data` 与 `/plugins`，连镜像一起删 |

`uninstall_callback` 按选择收尾，三条安全线：
- 选择从环境变量 `wizard_data_action` 读，另兜大小写与 `TRIM_` 前缀、以及整段 JSON 当参数传进来的写法；**一个都读不到就按 keep**（宁可留垃圾也不能替用户删数据）。
- 删之前做路径白名单（`/vol*/@appdata/*` 等）。`TRIM_PKGVAR` 没注入时是空串，`rm -rf "$VARDIR"/data` 会退化成 `rm -rf /data`，这条必须挡住。
- 任何一步失败都 `exit 0`：卸载回调非零退出会让飞牛报"卸载异常"。

四种场景都跑过：未注入选择 → 保留；keep → 保留；delete 但 VARDIR 没注入 → 数据完好（防误删根）；delete → 目录清空。

**3）署名**

`manifest` 的 `maintainer` / `distributor` 从 `your-name` 改成 `nbbjs`（应用详情页显示的就是这两个字段）。

**顺手修的坑**：`log () { echo ... >> "$LOG" 2>/dev/null; }` 这个写法在目录不存在时会**照样报错**——
bash 从左到右建立重定向，`>> "$LOG"` 先执行、这一步失败就已经把错误打到终端了，后面的
`2>/dev/null` 根本还没生效。卸载时应用目录常常已被删，日志写不进去是常态，会刷一排
"No such file or directory"。改成 `2>/dev/null` 写在前面 + 先判目录存在。

**验收**：FPK 里 `wizard/uninstall`、8 档图标、`maintainer = nbbjs` 逐项解包核对；镜像内
`/app/web/icon-192.png`、`icon.svg`、`apple-touch-icon-180.png` 与本地 md5 一致；`index.html`
已含新 link；卸载脚本四场景回归全过。132 条测试仍全绿，`tsc` 0 错。镜像 55MB / FPK 55MB。

## 十八、2.1.0 界面重排：把三条评审的真问题改掉

三条第三方 UI 评审（都把这套界面当成微信小程序套壳来评）里有大量误判，但也有几条**三个人独立都提**的，
那才是真问题。这一版只改真问题，不改误判。

先说没跟着改的四条，免得以后有人又提一遍：

| 评审说的 | 为什么不改 |
|---|---|
| "卡片顶部那条色带像加载占位块 / hover 残留 / 孤立杂色" | 色带**确实删了**，但理由不是它难看，是这条横带不管多宽多深都会被读成装饰。分类改用整卡淡底（见下） |
| "没有色彩 token，绿色用得太散" | 41 个 token、三套主题、150 组对比度校验全都在，`check-tokens.mjs` 每次发版都跑 |
| "没做暗色模式" | light/dark 两套齐全，截图里的评审大概率只看了浅色 |
| "主操作改细条 / 搜索框和卡片拉开色" | 不动。FAB 惯例是对的，搜索框和卡片的层次差异靠阴影已经够了 |

### 一、手机顶栏：两行压成一行（省 44px，首屏多露一张卡）

2.0.0 时顶栏是两行（品牌行 + 搜索行），因为四个按钮加品牌名挤一行，搜索框只剩 120px。
这一版把**品牌名整块收掉**（应用名在 PWA 标题栏、应用图标上都有了，顶栏再写一遍是重复信息），
一排变成「搜索框 + 四宫格 + 齿轮 + ＋」：

```css
@media (max-width: 640px) {
  .topbar { display: flex; }            /* 原来是 grid 两行 */
  .topbar .brand { display: none; }     /* 品牌行整块收掉 */
  .topbar .icon-btn { width: 44px; height: 44px; }   /* 36 → 44，触控下限 */
}
```

实测顶栏高度 77px（原两行约 121px），搜索框拿到 222px 宽，390 宽下无横向溢出。

### 二、主操作不再用实心色块，改成"只有它是绿的"

手机上 `＋` 从深绿实心圆改成**无底色 + 绿色加号字形**。代价诚实写在注释里：
顶栏三个图标的视觉重量被拉平了，主操作的"重量提示"没了。补偿办法只有一个且够用 ——
**整条顶栏只有它是绿色**（四宫格和齿轮是 `var(--muted)`），主次交给颜色而不是面积。

桌面端不动，仍是「＋ 新建便签」实心绿按钮：有文字的按钮必须有底，白字无底看不见。

底部快速捕捉条同理：44×40 的实心块 + 白字"记" → **40×40 线条圆钮 + 上箭头**。
"记"是个生造的单字动词，箭头一眼就明白是"提交"；顶栏 ＋ 是"新建"，底部 ↑ 是"保存进去"，语义本来就不同。
输入框 placeholder 从「随手记一条，回车保存…」改成「随手记一条…」——手机没有回车键。
底栏补了一道 `box-shadow` 上投影，卡片从下面滑过时不再看着像连在一起。

### 三、视图切换：三个胶囊 → 一条分段控件

胶囊宽度跟着文字走（"全部"比"回收站"短一半），三个散落的按钮看不出是"三选一"。
手机改成 `grid: 1fr 1fr 1fr` 的等宽分段，选中项白底浮起。桌面保持原样。

同时清掉这一行里两个控件：

- **语言下拉删除**。设置面板里本来就有「语言」分段（`SettingsPanel.tsx`），顶栏这个是重复入口，
  而且它夹在状态筛选和标签行中间，没人猜得出它管什么。
- **"选中标签 ✕"挪位**。原来它挤在这一行，三个等分之后塞不进去，挪到下方标签行首位。

### 四、标签行：去掉第二个"全部"

状态行的"全部"（管 all/archived/trash）和标签行的"全部"（管是否按标签筛）**同名不同义**，
两个胶囊长得又像，三条评审都提了认知负荷。现在约定：

- 没有 chip 高亮 = 未按标签筛选（不需要一颗专门的"全部"）
- 有筛选时首位出现 `✕ 清除`（多选时带数量）
- 右侧"标签"按钮带上总数（`标签 10`），原来光秃秃一个"标签"和左边 `#标签` chip 同族，
  分不清是"管理标签"还是"再多一个 #标签"

### 五、一句话：色带退场，改成"分类靠底、置顶靠框"

这是这一版最大的视觉改动，也是唯一被三条评审同时判错、但我仍然改了的地方 ——
他们说"这条带子是杂色/占位块"，结论对了，理由错了。真实原因是**一条横带承载不了分类语义**：
它会同时被读成加载态、hover 残留、装饰边框，就是读不出"这张是紫便签"。

试过三种姿态再定的方案：

| 姿态 | 结果 |
|---|---|
| 内缩 12px 的通栏 | 像进度条，更糟 |
| 顶部左侧小书签（46×7） | 像一截没对齐的线 |
| **整卡淡底（采用）** | 第一次被读成"这是一张紫便签" |

改成整卡淡底还有一个额外好处：**这本来就是 `--card-*` 这组 token 的原始用途**。
2.0.0 时被 `.card.color-* { background: var(--surface) }` 一行覆盖成白卡，再靠色带补颜色。
现在把那行覆盖删掉，token 回到本色，色值一行都没改。

配套两条硬约束：

```css
/* 带图卡不上底：图片占满顶部，正文区再铺一层粉/蓝，像图没铺满漏了底色 */
.card.color-pink:not(.has-media) { background: var(--card-pink); }

/* 置顶改用描边 + 暖色图钉，"框住"和"上色"两种语言不再挤在顶部同一条线上 */
.card.pinned { outline: 2px solid color-mix(in srgb, var(--accent) 42%, transparent); }
```

图钉从裸的绿色图标改成 `--warn-soft` 底 + `--warn` 字色的圆钮。
为什么不用应用图标里那个橙 `#FF6B4A`：① 为一个 13px 图钉新增 token 不值（要三处一致校验）；
② `--warn` 这对色自带暗色版本，写死橙色在暗色主题下会刺眼。

饱和度这件事专门算过账：pastel 混白 62% / 78% / token 原值三档，最弱一档的对比度是
5.2 / 5.0 / 4.8，**全部过 WCAG AA（4.5:1）**，肉眼也几乎分不出差异。既然都安全，就用 token 原值 ——
混白会把 6 种颜色互相的差异一起抹掉，等于花钱买了个"发白"的观感却没换来区分度。

### 六、补齐的零碎

- 搜索图标：实心 fill 的放大镜在 16px 下圆形和手柄糊成一团墨点（评审说"像搜索框左边有个圆点"），换 18px 线条版
- 扩展按钮上的小绿点删除：三条评审分别猜成"通知红点""未读数""当前视图标记"，没人猜对"多个扩展动作"
- 空便签占位：正文为空时显示 `暂无内容`（`note.empty`），原来是一片空白却照样留分割线和时间
- `⋯` 按钮 30×26 → 44×36（宽度给足拇指，"⋯"三点本来就不需要 44 高）
- 顶栏图标 36 → 44（触控下限）
- 顺手修一个 2.0.0 遗留：`v2.css` 的注释写着"不用 transform 做 hover"，
  但 `layout.css` 里那条 `translateY(-2px)` 一直没被真正关掉，桌面 hover 一直在上移 2px —— 补一行 `transform: none`

### 七、验证

| 项 | 结果 |
|---|---|
| 自动化测试 | 132 / 132 全绿（51 秒） |
| token 一致性 | 41 个 × 2 组，三处完全一致 |
| 对比度 | 150 组全达标 |
| 手机 390×844 | 顶栏 77px、搜索 222px、无横向溢出；图标与 ＋ 均 44×44 |
| 暗色主题 | 卡片淡底 / 图钉 / 镂空 ＋ 全部自适应 |
| 桌面 1280 | 顶栏、tabs、按钮全部保持原样，未退化 |
| 包体 | 镜像 55MB / FPK 55MB，与 2.0.3 持平 |

## 十九、2.1.1 主题能只写主色了 + 一套蓝色主题

2.1.0 之后聊到一个真问题：主题包必须把 41 个 token 全写一遍，改个主色要连带手抄
`accent-fg` / `accent-soft` / `focus-ring` / `hover` 四个值，而且得自己算对比度。
这一版把这件事收进代码，顺便交付一套蓝色主题。

### 一、四个派生 token：值优先，缺了就算

```
优先级：主题显式给的值  >  从 accent 推导  >  兜底主题同模式的值
```

| token | 浅色 | 暗色 |
|---|---|---|
| `accent-fg` | 白字/近黑字各算一次真实对比度，谁高用谁 | 同左 |
| `accent-soft` | `color-mix(in srgb, var(--accent) 10%, var(--surface))` | `color-mix(… 14%, var(--bg))` |
| `focus-ring` | 等于主色 | `color-mix(… 84%, #ffffff)` |
| `hover` | `color-mix(in srgb, var(--accent) 6%, transparent)` | `rgba(255,255,255,.06)` |

三个判断值得记下来：

1. **`accent-fg` 不猜阈值**。常见写法是"主色亮度 > 0.5 用黑字"，但 WCAG 的交叉点在
   **相对亮度 0.179** 而不是 0.5。这里干脆两个候选各算一次对比度、取大的，边界上不会算漏。
2. **暗色的 `accent-soft` 不能往白里调**。浅色是"主色往白里兑"，暗色必须往**底色**里兑 ——
   往白里兑会在深背景上亮出一片灰，像块没加载完的占位。
3. **暗色的 `hover` 不用主色**。用主色会让整屏在鼠标经过时泛一层主色光，用中性白 6% 更稳。

### 二、顺手修掉一个会"半套亮半套暗"的坑

第一版实现是"缺的 token 就 `removeProperty`，让 CSS 里 `:root` 的默认值兜"。
在**暗色模式**下这是错的：CSS 里那份 `:root` 是浅色值，于是精简主题在暗色下会变成
"背景深、卡片白、次要文字深灰" —— 截图里整屏读不了。

改成第三级取**兜底主题同模式**的值（`FALLBACK_TOKENS[来自 resolveMode 的 light/dark]`），
CSS 里那份 `:root` 退回它真正的位置：JS 还没跑起来时的第一帧。

`meta[theme-color]` 同理，否则暗色下手机状态栏还是浅色。

### 三、后端门槛：每模式至少 8 个 token → 2 个

原来 `normalize()` 拦掉"少于 8 个 token"的主题，理由是"少于这个数基本是文件写坏了"。
有了推导层，"只声明主色"成了合法用法，门槛降到 2：挡住空对象和只写一组的半成品，
又不至于把精简主题判死。缺的 token 由推导 + 兜底兜住，不会花屏。

### 四、新主题 `blue`（海蓝）

`server/themes/blue.json`，12 个 token × 2 组。其余 29 个（正文色、卡片七色、圆角、阴影）
回落到默认值 —— 这就是精简主题该有的样子。

主色没直接用 `#4990FB`，压深了一档到 `#2563EB`，色相都是 217°：

| | 对白字 | 对白底 | 当"主色字 + 淡主色底"用 |
|---|---|---|---|
| `#4990FB` 原值 | 3.15 ✗ | 2.96 | — |
| `#2563EB` 采用 | 5.17 ✓ | 5.17 ✓ | 4.73 ✓ |

原因：主色在这个设计里主要当**文字和边线**用（2.1.0 起全站没有实心色块了），
链接、标签字、`.chip-on` 里的字全是 `var(--accent)`，3.15:1 的小字达不到 AA 4.5。
压深一档、色相不动，所有主色出现在文字上的地方就都过了。

暗色主色 `#7FB2FD`（对深底 7.87），字色反转为近黑 `#0b0f14`（8.87）。

### 五、测试跟着改

`misc.test.ts` 原来断言"所有主题的 light/dark 各 ≥38 个 token"，等于把"写全"写死。
改成：**内置三套（default/eye-care/contrast）仍要求 ≥38；其余主题 ≥2 即可**，
并加断言 `blue` 在内置列表里。

### 六、验证

| 项 | 结果 |
|---|---|
| 自动化测试 | 132 / 132 全绿 |
| token 一致性 | 41 × 2 三处一致（新的 blue 不参与，它本来就不写全） |
| 对比度 | **160 组**（原 150 + blue 两模式各 5 组），0 不达标 |
| 手机 390 亮色/暗色 | 顶栏 ＋、置顶描边、标签字、底栏箭头全跟主色；暗色卡片是深色底，不是半套 |
| 桌面 1280 | 新建便签按钮实心蓝 + 白字 5.17:1 |
| 推导层 | 造了一个只写 `accent` + `surface` 的主题（橙 `#C2410C`），页面整套变橙、字色自动选白，无报错 |

## 二十、2.1.2 小米便签导入：图片从"［图片］"两个字变回真图

### 一、问题在哪

`mi-note-import` 插件 0.1.0 的 `server.js` 开头写着一句断言：

```js
// ctx.http 只返回文本，拿不到二进制 → 图片统一用「［图片］」占位
```

这句是错的。内核 `ctx.http.bytes()`（8MB / 20s）和 `ctx.files.attach()`（20MB）早就在，
只是插件 manifest 没声明 `files` 权限，也没人往下走一步。

翻代码时发现第二个更致命的问题：`normalizeImages()` 把 `<img fileid="...">` 整个换成了
`<i data-mi-img>`——**fileId 当场就丢了**。哪怕后来补上二进制能力，也不知道该去哪张图。

### 二、先证伪自己的第一判断

第一轮本地实验（Node 22，与容器同版本）测出：跨域 302 时目标端收到 `Cookie = null`。
据此差点得出"必须改内核手动接管重定向"的结论。

用户提供了一个**专门注册的测试账号**后实测，结论反过来了：

| 事实 | 实测结果 |
|---|---|
| 正文图片写法 | `<img fileid="<userId>.<随机串>" imgshow="0" imgdes="" />`，`extraInfo` 是空串，**没有 imgs 数组** |
| 图片地址 | `i.mi.com/file/full?type=note_img&fileid=...` → **302** → `ali.xmssdn.micloud.mi.com/.../download_file?...` |
| 关键 | **该 CDN 地址自带签名，一个 Cookie 都不带也返回 200 image/jpeg、481057 字节** |
| `/note/file/<id>` | 对 note_img 返回 404，只能当兜底 |

Cookie 确实被剥了，但**不需要**——这张票本身就免签。内核一行都不用改。

### 三、改了什么（插件 0.1.0 → 0.2.0）

- `normalizeImages` 改成保留 fileId 的哨兵 `\u0001IMG:<fileId>\u0001`，不再是丢信息的占位
- 新增 `attachImage()`：`contype` 必须 `image/*`、格式只认 jpeg/png/webp/gif，base64 交给 `ctx.files.attach`
- 新增 `import` 方法：**先 `ctx.notes.create` 拿到 noteId**（正文先去掉哨兵，免得脏 `content_text`）→ 逐张下载 attach → 全部走完再 `ctx.notes.update` 换真实 `<img src>`，失败的留占位
- `manifest.json`：`0.2.0`，权限 `["http","storage","notes","editor"]` → `["http","storage","notes","files"]`
- `ui.js`：改调 `import` 一次性完成，`CHUNK` 4 → 2，加"图 N/M"计数

### 四、顺手补掉的一个老洞

`ctx.files.attach()` 以前 **INSERT 时不写 `thumb` 列**。缩略图只有两个来源：
界面后台上传、容器启动 3 秒后的 `tickThumbs` 回填。
所以插件批量导进来的图，在本次运行期间卡片直接拉原图（一张就几百 KB）。

改成同步返回不变、异步补：

```ts
void makeThumb(filename, mime)
  .then((thumb) => { if (thumb) db.prepare('UPDATE attachments SET thumb = ? WHERE id = ?').run(thumb, id) })
  .catch(() => {})
```

没装 sharp / 生成失败都沉默跳过，卡片回落原图，不影响导入结果。

### 五、验证

真账号、真插件、真 HTTP，起真进程跑：

```
✓ 你好    图 1/1
✓ 哈喽    图 0/0
✓ 测试3   图 1/1
附件可访问 /api/files/2c187791-....jpg  image/jpeg
附件可访问 /api/files/c1890d09-....jpg  image/jpeg
```

缩略图：

```
552c2b0e-....jpg        (原图)
552c2b0e-....thumb.webp   8818 B
af18b384-....jpg        (原图)
af18b384-....thumb.webp  16438 B
```

481 KB 的原图 → 8.8 KB webp，卡片列表不再拉原图。

| 项 | 结果 |
|---|---|
| 全量测试 | 132 / 132 |
| `tsc --noEmit` | 无错 |
| 真实导入 | 3 条笔记 / 2 张图，附件 URL 200 + `image/jpeg` |

### 六、插件文档同步更正

`docs/插件开发规范-AI版.md` 里原来写着"小米云这类先 302 到 CDN 的接口，目前拿不到图"，
与实测相反，已改成：**302 到签名 CDN 照样能拿，判断方法是手测一次跳转后的地址带不带鉴权**。

## 二十一、2.1.3 内置插件：为什么"卸载"点了没反应

### 一、症状

清数据重装 2.1.2 后，插件页直接列着 10 个插件，数据目录里的 `plugins` 却是空的；
点其中一个的「卸载」，什么都没发生。

### 二、真相是两件事

**第一件：那 10 个是内置的，不在数据目录里。**

`MEMOPAD_PLUGINS` 当时是 `/app/builtin-plugins:/app/plugins:/data/plugins`，
第一个目录在镜像层里（`scanPlugins()` 按这个顺序扫）。所以 `/data/plugins` 空是正常的，
不是没清干净。

**第二件：点了确实报错了，只是你看不见。**

`uninstallPlugin()` 会先 `stopRuntimeFor()`，再 `fs.renameSync()` 把目录改名到 `.uninstall-<ts>`。
内置插件的目录在镜像层，overlay 对下层目录做 rename 会失败（EXDEV，或只读层的 EROFS）。
异常抛出去 → 接口返回 500 → 前端 `setInstallMsg()` 把错误写进**页面顶部的安装框**。
人在列表中间点按钮，提示在屏幕外。

### 三、三处改动

**1. 用户目录提到最前**

```
旧：/app/builtin-plugins:/app/plugins:/data/plugins
新：/app/plugins:/app/builtin-plugins:/data/plugins
```

这条比"卸载没反应"更要命：旧顺序下，你在 `/app/plugins` 装同 id 的新版插件
会被内置那份顶掉（`scanPlugins` 前者优先），**版本号纹丝不动，还不报任何错**。
2.1.2 没暴露纯粹是因为内置那份刚好也是 0.2.0。

**2. 内置插件拒绝卸载，并说清楚**

`uninstallPlugin()` 在 `stopRuntimeFor()` **之前**判断父目录名：

```ts
if (path.basename(path.dirname(plugin)) === BUILTIN_DIR_NAME) {
  throw new InstallError('builtin', `「${id}」是随程序内置的插件，不能卸载（它在镜像里，删了重启也会回来）…`)
}
```

`InstallError` 的 code 加了 `'builtin'`。列表接口多发一个 `builtin: true|false`。

**3. 前端：徽标 + 隐藏卸载 + toast**

- 内置插件在版本号后面挂一个中性色「内置」标签
- 卸载按钮不渲染，位置换成灰字「随程序内置」（`title` 说明关开关就是停用）
- 卸载成功/失败改用 `toast()`，贴操作点，不再塞页面顶部

### 四、验证（真进程 + 两个真目录）

```
=== 清单 ===
dup v0.9.9 builtin=false          ← 用户目录 0.9.9 顶掉了内置 0.1.0
only-builtin v1.0.0 builtin=true
内置插件卸载 → 400 {"code":"builtin","error":"「only-builtin」是随程序内置的插件，不能卸载…"}
用户插件卸载 → 200 {"ok":true,"removedFiles":2}
```

另外断言了「卸用户那份时，内置同名目录没被误删」。全量 132 测试仍全绿，两端 tsc 无错。

### 五、同一版里把插件文档的 6 处补齐

第三方 AI 通读 v2.1.2 后挑出的问题，逐条核代码，5 条成立、1 条不成立：

| 问题 | 结论 |
|---|---|
| §4.3 说"attach 没有缩略图"、§7.2 说"有了" | 成立，改了 §4.3 没改 §7.2 的连带，按版本分支写清 |
| 页头写 2.1.1、正文写 v2.1.2、文件名 v2.1.2 | 成立，三个口径统一 |
| `attach` 的 data 写"接受 Buffer" | 成立，沙箱里造不出 Buffer，改成 base64/dataURL |
| §5.4 示例 `renderList` 直接用 `api` | 成立，模块作用域没有 api，改成传参，否则照抄 ReferenceError |
| `select.options` / `cron.expr` 段式没写 | 成立，补了 `{value,label}[]` 和"必须 5 段" |
| `ctx.batch` 无探测方法、`onCall` 无超时 | 成立，两条都补了 |
| 「加了 thumb 列，schemaVersion 该涨」 | **不成立**：`thumb` 列是 schema 11（2.0.0）就建好的，这次只写值不改结构 |

另外把全篇 7 处绝对行号（`host.ts:547` 这类）换成按符号名 grep —— 一改代码就漂，
这次已经漂过一轮了。

## 二十二、2.1.4 干净底座：把"内置插件"这个概念删掉

### 一、为什么

用户的原话是："为什么要内置这些插件？我们本来的诉求不是只做一个稳定、高效、干净的底座吗？其他的全由插件来解。"

2.1.3 把"内置插件卸载没反应"修成了"内置插件根本不给你卸"，从工程角度是对的，从诉求角度是错的——用户要的不是拦住，是**不该存在**。

翻回去看，这是三个补丁叠出来的：v1.6 铺在 `/app/plugins`（被卷盖掉）→ 挪到 `/app/builtin-plugins` 且排第一（顶掉用户新版）→ 2.1.3 加 `builtin` 标记和卸载拦截（挡住了误操作，也挡住了正当诉求）。**根子是"镜像里有已安装的插件"这件事本身。**

### 二、改法（A 方案）

| 之前 | 现在 |
|---|---|
| 镜像 `/app/builtin-plugins` = 已安装的 10 个插件 | 镜像 `/app/plugin-store` = 只是插件源，**不参与扫描** |
| `MEMOPAD_PLUGINS=/app/plugins:/app/builtin-plugins:/data/plugins` | `MEMOPAD_PLUGINS=/app/plugins:/data/plugins` + `MEMOPAD_PLUGIN_STORE=/app/plugin-store` |
| 内置插件永远在列表里，卸不掉 | 首启复制成普通插件，能关、能卸、能升级，卸了不复活 |

新增 `server/src/plugins/store.ts` 的 `seedPluginsFromStore()`，在 `serve()` **之前**同步跑一次：

1. `app_settings` 里有 `plugin_store_seeded` → 直接返回（卸载过的不会被重新装上）；
2. 否则遍历 store，目标已存在同 id 目录就跳过，否则 `cpSync` + `INSERT plugin_state(id, enabled=1) ON CONFLICT(id) DO NOTHING`；
3. 最后写标记。

三个细节都是踩过的坑：
- **标记存 DB 不存文件**：跟着备份走，恢复备份不会让卸掉的插件复活。
- **必须补 `enabled=1`**：`isEnabled()` 在无 `plugin_state` 行时返回 `false`（`host.ts:173`），不补就等于装了一堆禁用的。
- **同步且在 serve 之前**：首个 `/api/plugins` 就扫目录，异步会出现"首屏少几个、刷一下才有"。

`uninstallPlugin()` 的 `builtin` 拦截和列表的 `builtin` 字段留着（目录不存在，永不触发），`resolveInstallRoot()` 跳过 `builtin-plugins` 的逻辑也留着。

### 三、老库迁移

`plugin_state` 按 id 存，和目录位置无关。升级上来目录是空的，补装后 `enabled` / `settings` / `token` 原样接上——**以前关掉的插件，补装完仍然是关的**。

### 四、实测（真进程，同一 DATA 起停三次）

- 全新库首启：store 里 2 个插件都装到用户目录，`enabled=true`、`builtin=false`；
- 卸载其中一个 → 重启：不复活，另一个还在；
- 抹标记 + 删目录 + 库里 `enabled=0` 模拟 2.1.3 升级：目录补回来，开关继承为关闭。

### 五、代价

首启会多复制 10 个小目录（不到 1MB，毫秒级）。用户如果只想留一半插件，得自己卸——没有再给一个"勾选安装"的步骤，因为那会把"干净底座"变成"安装向导"。

---

## 二十三、插件 note-vault 便签加密：加密为什么只能写在前端

### 一、需求

"这个插件就是在笔记里把某一条笔记加密。原本有一条笔记，最近想给它加一把锁，需要输密码才能解密。"

用户拍板的四件事：查看方式是**只读 + 转为普通便签**（不做弹层里改纯文本，会把格式压平）；**一个总密码管所有**，另加**恢复码**做双钥匙；**标题一并加密**；要能**多选、全选、一键全部上锁**。

### 二、三条先测后写的硬约束

动手写之前先量了三条，它们直接决定了架构：

1. **插件服务端沙箱什么都没有。** `compileModule()` 用的是 `vm.runInNewContext(wrapper, { console })`，实测里面 `typeof require / process / crypto / Buffer` 全是 `undefined`。所以密码学一行都不能放服务端。
2. **浏览器在 `http://<NAS-IP>:3080` 下没有 `crypto.subtle`。** 非安全上下文，只有 `getRandomValues` 可用。所以也不能指望 WebCrypto。
3. **`.mjs` 能正常下发。** `routes/plugins.ts` 的 MIME 表里有 `'.mjs'`，所以 `ui.js` 里 `import './lib/crypto.mjs'` 是可行的。

结论：**加密只能在前端做，而且只能纯 JS 手写。**

### 三、怎么写的

`lib/crypto.mjs`（纯 JS，无依赖）：SHA-256、HMAC-SHA256、PBKDF2、AES-256-CBC + PKCS7，封包用 Encrypt-then-MAC。
派生：`PBKDF2-HMAC-SHA256(secret, salt, 30000, 64B)` → `encKey(32) + macKey(32)`；解密先验 MAC 再解。

`server.js` 只当仓库，**不碰密码学、不改便签**。存三样：`vault/meta`（两把盐、两个包裹后的密钥、自检串、迭代次数、密码提示）、`vault/index`、`vault/i/<noteId>`（`{p 标题密文, t 正文密文, seq, at}`）。

`ui.js` 是一个 `addPage` 整页，内部状态机 `boot | setup | recovery | unlock | vault | pick | note`。

### 四、两条顺序铁律

上锁：**先 `put` 存密文，再 `api.notes.update` 改便签**。
转明：**先还原便签，再 `drop` 删密文**。
任一种反序，中途一失败就是内容永久丢失。注释里写在函数头上。

### 五、迭代次数的选择（有实测）

纯 JS PBKDF2 在桌面 node 上：1 万次 231ms、**12 万次 2595ms**，手机上还要慢 3~5 倍。定 **30000 次**（桌面约 0.65s，手机 2~3s），并加 `pbkdf2Async` 每 2000 次让出主线程、报进度。恢复码熵高（30 字符 / 148 bit），只用 5000 次。迭代次数写进 meta，将来改默认值不影响老数据。

### 六、验证

- 密码学与 `node:crypto` **逐字节对账**，8 条全过（含 SHA-256 的 55/56/63/64/65 字节边界、PBKDF2 跨块、AES 零长度与跨块）。
- 端到端真进程：插件被扫到 → setup 且重复 setup 被拒 → 错密码打不开、恢复码能开 → 锁 3 条 → 便签变 `🔒 保险箱 01`、**全文搜索 `?q=` 搜不到明文** → 解锁后标题正文正确 → 转明后明文回来 → 重启后凭据与密文仍然可用。
- 主程序 132 条测试不受影响。

### 七、取舍（写进了 README）

- 卸载插件会把密文一起删（密文在插件存储里）。卸载前先转明。
- 附件不加密，只保正文和标题。
- 加密后这条便签搜不到——有意的。
- 忘密码且丢恢复码，谁也救不了。这是真加密的代价，设密码那一步就写明。

### 八、0.1.1 的一处返工

0.1.0 把「上锁」按钮放在列表末尾，列表一长，勾完一条要滑到底才能按。改成悬浮底栏（`position:sticky; bottom:0`）：负 margin 把它拉到卡片边缘、圆角与卡片对齐、上边一条分隔线和一层很淡的阴影。同时把**全选**也从列表头部搬进底栏 —— 道理一样，全长列表下回到顶部和滑到底部一样费事。

能这么做是因为插件整页的滚动容器就是 `.plg-page-body`（`overflow-y:auto`），sticky 才有参照。

---

## 二十四、2.1.5 设置页：把"关不掉"和"够不着"一起解决

### 一、问题

两句话，都是用户的原话：

> "设置的返回逻辑，那个 × 也是锁死在右上角的。我要返回到主页，也必须滑到最顶端。这是不符合人性的。"

翻代码，根子在 `.drawer`：它是滚动容器（`overflow-y: auto`），而 `.drawer-head`（标题 + ✕）是它的**第一个子元素**。也就是说标题栏不是"框"，是"内容"，跟着一起滚。设置项有十几段，滚到「关于」那一块想关掉，得一路滑回最顶。

第二半句是另一件事：抽屉在手机上就是全屏（`width: min(420px, 100%)`），右上角那个 24px 的 ✕，单手握持时拇指根本到不了。

### 二、改法

**1. 标题栏吸顶。** `.drawer-head` 改 `position: sticky; top: 0`，加背景和一条分隔线。

有个必须处理的细节：抽屉本身有 `padding: 18px 20px 40px`，sticky 的 `top: 0` 是相对抽屉的 padding box 算的，标题栏会贴在内容区顶边而不是抽屉顶边——滚起来时上面 18px 会露出一条内容在跑。所以配上负 margin 把它顶出去：

```css
.drawer-head {
  position: sticky; top: 0; z-index: 3;
  margin: -18px -20px 0; padding: 12px 20px;
  background: var(--surface); border-bottom: 1px solid var(--line);
}
```

**2. 窄屏再加一个贴底的「关闭」。** `≤640px` 显示，`position: sticky; bottom: 0`，整行，44px 高，带 `env(safe-area-inset-bottom)`。`margin: 26px -20px -40px` 吃掉抽屉的左右和底部 padding，让它横跨整屏、贴到最底。

桌面端不显示这个按钮——从右侧滑出的抽屉，右上角关是这个形态的惯例，而且鼠标不存在够不着的问题。

### 三、同版带的插件改动

`note-vault` 升到 0.1.1（详见上一节）：按钮栏改悬浮底栏、全选搬进底栏、锁后正文不再写那两行提示。

### 四、验证

132 条测试全绿（这版没动服务端逻辑，schemaVersion 仍 11）；token 41×2 三处一致；对比度 160 组 0 不达标；镜像解包核对 Env、`plugin-store` 11 个目录、`builtin-plugins` 0 处、assets hash 与 `vite build` 一致、CSS 里能 grep 到 `drawer-close-bottom`。

## 二十五、2.2.0 接入飞牛统一网关：为什么"照着文档写"还是 404

**起因**：一直在用独立端口 3080，从飞牛应用中心点开是跳到 `NAS-IP:3080`，
HTTPS 访问时会因为混合内容白屏，而且不走 NAS 登录态。官方有「统一网关」专章，
2.2.0 就是把这件事做实。

### 一个反直觉的点：网关转发**不剥前缀**

官方示例写得很清楚：

```
GET /app/myapp/list  →  应用收到 /app/myapp/list
```

不是 `/list`，是原样。这一条如果不处理，所有请求都会掉进 SPA 兜底，
表现不是 404，而是**接口全都返回 HTML**，前端报"JSON 解析失败"——
排查时很容易往序列化上想，其实压根没走到接口。

所以服务端在 socket 入口（`server/src/lib/gateway.ts`）先剥掉
`/app/memopad` 再交给 Hono，同时塞一个 `x-memopad-prefix` 头。

### 第二个坑：生成 URL 的地方太散

剥完前缀，应用内部看到的是干净的 `/api/notes`，但它生成给浏览器的地址
（图片 `/api/files/xxx`、分享页 `/p/xxx`）必须带着前缀回去。
这些代码散在 `toNote()`、插件运行时、分享页模板里，很多拿不到 Hono 的 context。

用 `AsyncLocalStorage` 在剥前缀那一层埋一次，下游任意深度 `currentPrefix()` 都能取到，
天然按请求隔离。端口入口不 run，读出来是空串 —— **直连行为与 2.1.5 完全一致**。

### 第三个坑：正文里的图片地址是历史数据

便签正文存的是 `<img src="/api/files/xxx">`，绝对路径，改生成逻辑管不到存量。
处理办法是在 API 边界做双向改写，数据库不动：

```
出（发给浏览器）：/api/files/  →  /app/memopad/api/files/
入（存进数据库）：/app/memopad/api/files/  →  /api/files/
```

这样换任何部署方式都不会污染数据。实测：网关下存一次、端口读回来，内容逐字节一致。

### 前端：不靠构建期注入，靠 location 推断

`web/src/lib/base.ts` 一个函数解决：`location.pathname` 匹配 `/app/<name>` 就取作前缀。
同一份产物既能从应用中心点开，也能 `NAS-IP:3080` 直连，不用打两个包。
所有 `fetch` 出口（`api.ts` 5 处、`theme.ts` 1 处）都过一遍 `here()`。

配合 `vite.config.ts` 的 `base: './'`，产物里全是 `./assets/xx.js` 相对地址，
挂在哪一层都对。**特意没写死 `/app/memopad/`** —— 那样直连部署整页白屏，
飞牛 AI 那版就是这么错的。

### 第四个坑：框架不读 ui/config 里的 gateway 字段

官方文档说在 `app/ui/config` 里声明 `gatewayPrefix` + `gatewaySocket` 即可。
但飞牛社区实测（tid=67436）：**框架安装时不会把这两个字段写进 `appcenter.app_service` 表**，
`install_callback` 也不保证被调用，结果 `/app/<appname>` 一直 404。
（这也正是"手动替换 target 目录"绕不过去的原因——注册走的是数据库，不是文件。）

`start` 阶段是唯一稳定会被调用的时机，所以新增 `cmd/gateway_register.sh`：
以多种身份尝试 `psql`，把两条字段写进去；等 socket 出现后再重启 `trim_http_cgi`
（网关进程只在启动时扫一遍路由表，而且 socket 不存在会跳过）。
全程幂等、全程不阻断，失败只写日志并打印手工修复命令。

### 桌面图标

`ui/config` 现在两条入口：
- `memopad.Gateway` — `type:iframe` + 网关前缀，桌面显示，`desktop_applaunchname` 指向它
- `memopad.Application` — 端口 3080，`noDisplay:true`，留着是为了「应用设置 → 常规」里
  声明端口（审核要求），以及网关不通时的退路

### 实测清单（`server/test/gateway.e2e.mjs`，24 项全过）

socket 权限 666 / 前缀路由 / 无尾斜杠 302 / 前缀外 404 / HTML 相对资源 /
带前缀取 JS / 正文图片前缀往返 / 端口入口零影响 / 附件返回值。



## 二十六、2.2.1 修一个把旧镜像当成新镜像的坑

**症状**：2.2.0 装上，容器显示 `memopad:2.2.0 Up`，一切看着正常，
但 `/app/memopad` 死活不通，`/var/apps/memopad/target/app.sock` 不存在，
`docker logs` 里连一句 `[gateway]` 都没有。

**根因**：`install_init` 里判断"镜像已在本地"只看了 tag：

```bash
if docker image inspect "memopad:${VER}" >/dev/null 2>&1; then
  log "镜像已在本地，跳过 load"
```

之前用飞牛 AI 的构建在同一台机器上留下过一个也叫 `memopad:2.2.0` 的镜像。
于是我们的包被直接跳过，`docker compose up -d` 看镜像 tag 没变、容器也没重建，
**跑的一直是别人的代码**。日志里那句"镜像已在本地，跳过 load"读起来完全正常，
差点当成网关代码没生效去改逻辑。

**改法**：镜像 ID 就是 config 文件的 sha256，先从包里 `manifest.json` 找到
Config 路径，再算哈希，和本地的 `{{.Id}}` 比：

```bash
pkg_image_id () {
  path=$(tar -xOf "$IMG" manifest.json | grep -o '"Config": *"[^"]*"' | head -1 | sed 's/.*"Config": *"\([^"]*\)".*/\1/')
  id=$(tar -xOf "$IMG" "$path" | sha256sum | awk '{print $1}')
  echo "sha256:$id"
}
```

一致才跳过。取不到 ID 就一律 load——多花二十几秒，好过默默跑在旧代码上。
同时把 `docker rm -f memopad` 挪到 load **成功之后**，load 失败时现有容器还能继续服务。

顺带把版本号推到 2.2.1、SW 缓存升 v14：
**版本号一变，compose 的 image tag 就变，容器必然重建**，这也是一种兜底。

**教训**：任何"已经装过就跳过"的优化，只要判据不是内容而是一个名字，
在一个允许别人用同名产物的环境里，迟早会把旧东西当成新的。

---

## 二十七、2.2.3 全新安装没有插件：插件被自己的挂载盖掉了

**现象**：用户卸载重装套件（全新安装），便签、网关都正常，但顶栏那个四宫格「扩展」入口不见了。
点设置看插件列表——**空的**。手动上传一个插件包之后入口才出现。

**为什么最严重**：这不是个别人的环境问题。任何一个新装机用户都会遇到，
而且现象是"有插件却用不了"，用户第一反应是"这软件坏了"。

**根因**（三层，全在一条链上）：

1. `Dockerfile` 里是 `COPY plugins ./plugins`，插件躺在镜像的 `/app/plugins`；
2. 而 compose 把宿主机数据目录挂到 `/app/plugins`：
   `- "${TRIM_PKGVAR:-/vol1/@appdata/memopad}/plugins:/app/plugins"` —— **空目录把镜像那层整个盖掉**；
3. 2.1.4 起本来改成了"镜像里只放插件源 `/app/plugin-store`，首次启动复制成普通插件"，
   可是 `Dockerfile` 没跟着改：既没把插件拷到 `plugin-store`，也没声明 `MEMOPAD_PLUGIN_STORE`。
   于是 `seedPluginsFromStore()` 拿到的是 `reason: 'no-store'`，一个都不装。

**为什么 2.1.5 是好的**：那一版的镜像确实有 `/app/plugin-store` 11 个目录（当时出包核对过）。
2.2.x 重建镜像时 Dockerfile 被回退成了旧写法，插件又回到那个会被挂掉的路径。

**改法**：

```dockerfile
    MEMOPAD_PLUGIN_STORE=/app/plugin-store \
...
# 不能放 /app/plugins：那里被宿主机空目录挂载，镜像里那层会被整个盖掉
COPY plugins ./plugin-store
```

**验证**（`server/test/plugin-store.e2e.mjs`，16 项）：

- 空的用户插件目录 + 有内容的 store 启动 → 复制出 11 个，日志 `[store] 已装好 11 个附带插件`
- `GET /api/plugins` 返回 11 个、全部 enabled、11 个有 `uiUrl`
- 随便取一个插件的 `ui.js` 能 200 且不是空文件
- 二次启动幂等：数量不变、不再装一遍
- 浏览器实测：顶栏四宫格出现了，点开里面 11 个插件都在（截图 `UI-P223-截图/b02`）

**同时补的一个兜底**：`app/ui/config` 里端口入口早就设了 `noDisplay`，
桌面只留一个「MemoPad」入口（网关那个），不会再出现两个图标。

---

## 二十八、2.2.3 UI：按钮、输入框、主题三件事

用户装完 2.2.2 提了四条，这一版一起收掉。

### 1. 关闭按钮与同排按钮：去掉边框，用强调色

原来编辑页右上角的"分享 / 关闭"是两个 1px 边框的小方块，压在标题右边，
和正文抢注意力；设置抽屉顶上是「设置」标题 + ✕、底部还有一条"关闭"。

现在：全站"头部行"的按钮统一成 `.head-act` 一套 —— **无边框、强调色、比原来大 2px**，
覆盖编辑页、设置抽屉、扩展面板、插件整页、大纲面板、撤销条。
设置抽屉的"设置"两个字和底部那条"关闭"都删了，只留一颗吸顶的 ✕
（吸顶而不是 fixed 悬浮：悬浮滚动时会和正文叠字）。

### 2. 输入框：全都有框，且是强调色

此前三种状态并存：搜索框是浅灰胶囊、随手记是隐形无框、设置项是浅灰线。
统一成一条规则：`accent 混 52% 线色` 的边框，聚焦变实色 + 3px 光晕。
搜索框的框画在外层胶囊上（里面的 input 不重复画），随手记输入框补回边框。

例外两个：**标题输入框和标签输入框不加框** —— 它们是正文，框住标题不像编辑像填表。

### 3. 默认主题改蓝，绿色作为可选项保留

默认主题的 accent 从 `#2f6f4e` → `#2563EB`（深色 `#7FB2FD`），
`accent-soft` / `focus-ring` / `hover` 一起换，前后端兜底值（`theme.ts` / `app.css`）同步。

主题包从 4 套变 5 套：

| id | 名字 | 主色 |
|---|---|---|
| default | 默认 | `#2563EB` 蓝（暖白底） |
| blue | 冷蓝 | `#2563EB` 蓝（冷白底） |
| green | 翠绿 | `#2f6f4e` 原来的绿，整套带回来 |
| eye-care | 护眼 | `#4a6b4f` |
| contrast | 高对比 | 黑白 + `#0b5d2e` |

### 4. 「插入」菜单被工具栏裁掉（真 bug）

手机端工具栏为了"横滚不换行"设了 `overflow-x: auto; overflow-y: hidden`，
而插入菜单是 `.menu-wrap` 里的绝对定位子元素 —— 被这个容器裁成一条边。

改法：菜单渲染到 `document.body`（`createPortal`）+ `position: fixed`，
打开时按按钮的 `getBoundingClientRect()` 算位置，下方空间不够自动往上弹；
另加点击空白关闭、滚动/旋转自动收起。

**验证**：390×844 实测菜单完整显示 7 项（截图 `b06`）；132 条服务端测试全绿；
`tsc --noEmit` 通过；桌面 1440 复核顶栏、抽屉、列表均正常。

---

## 二十九、2.2.4 网关下卡片破图 + 装了插件却没有入口（同一个根因）

2.2.3 交付后反馈两件事：更新完**卡片里的图裂了**、**顶栏那个四宫格还是没有**。
两件看起来毫不相关的事，根因是同一条。

### 根因：接口返回的 URL 字段漏了网关前缀

网关把应用挂在 `/app/memopad/` 下、并且**不剥前缀**，所以凡是"发给浏览器的地址"都得带 `/app/memopad`。
2.2.0 已经把这套做出来了（`prefixed()` / `rewriteForClient()`），但只覆盖了：

- 正文 HTML 里的 `<img src>` —— `toNote()` 的 `content` 过了 `rewriteForClient` ✓
- 上传接口返回值 —— `attachments.ts` 用了 `prefixed()` ✓
- 插件运行时 —— `host.ts` 用了 `prefixed()` ✓

**漏掉的两处恰好都在 JSON 的结构化字段里**，而这两处前端都是"拿到字符串就直接用"：

| 漏的地方 | 前端怎么用 | 后果 |
|---|---|---|
| `notes.ts` 的 `imagesByNote()`：`url` / `thumbUrl` | `NoteCard` 的 `<img src={img.thumbUrl \|\| img.url}>` | 浏览器按站点根解析 → `/api/files/xxx` → 飞牛那边 404 → **卡片破图** |
| `plugins.ts` 的列表：`uiUrl` | 前端 `import(uiUrl)` 动态加载插件前端 | 同样是 `/api/plugins/x/assets/ui.js` → 404 → **每个插件 `激活失败`** → 插件注册表为空 → 顶栏「扩展」按钮按设计不渲染 |

第二条才是"装了插件却看不到入口"的真正原因。2.2.3 改的 seed（每次启动补齐）解决的是"插件目录空"，
但插件目录其实一直是满的——**装进去了，只是前端加载不到**。所以只修 seed 不会好。

复现证据（本地网关模式，浏览器控制台）：

```
[warning] [plugin] blog 激活失败: TypeError: Failed to fetch dynamically imported module:
          http://127.0.0.1:xxxx/api/plugins/blog/assets/ui.js   ← 少了 /app/memopad
```

11 个插件一条不落，全是这个错。

### 改法

两处都套 `prefixed()`（`server/src/lib/gateway.ts` 提供，靠 `AsyncLocalStorage` 取当前请求的前缀，无 context 也能调）：

```ts
url: prefixed(`/api/files/${r.filename}`),
uiUrl: prefixed(`/api/plugins/${p.manifest.id}/assets/${p.manifest.main || 'ui.js'}`),
```

修完本地验证：控制台 404 全消失，顶栏出现 `博客 / 文件柜 / 导航 / 保险箱 / 扩展` 五个按钮；
卡片 `<img>` 的 `naturalWidth=296`（真的解码成功），不是 0。

### 顺手加的两样

1. **`/api/health` 增加 `store` 自检**：`{ storeCount, installed[], missing[], removed[], writable, note }`。
   以后再遇到"插件列表空"，一条 `curl /api/health` 就能分清是"镜像里没有源 / 目录不可写 / 被记进手动卸载名单"，
   不用再靠猜。
2. **网关 e2e 补 4 条回归断言**（共 28 项）：`uiUrl` 必须带前缀、卡片 `url/thumbUrl` 必须带前缀、
   并且拿那个地址真的能取回图片。这类"字段漏前缀"以后会在测试阶段就被拦下。

### 一条测试方法的教训

`gateway.e2e.mjs` / `plugin-store.e2e.mjs` 原来用 `spawn('npx', ['tsx', ...])` 起服务。
npx 会多套一层进程，`child.kill()` 只杀到 npx，真正的服务还活着占着端口/socket——
于是"杀掉了、重启了、再检查一次"整段全是假的：连的还是旧进程。
2.2.3 那次"24 项全过"就有这个水分。现在改成 `spawn(process.execPath, [tsx/dist/cli.mjs, 'index.ts'], { detached: true })`
+ 进程组 kill + 启动前清端口占用，连跑两次结果一致。

---

## 三十、弄文「目标打卡」插件移植成 MemoPad 原生插件（goal-tracker 2.1.0）

弄文笔记（Nowen）那边的「目标打卡」是 V3 应用页：整页 iframe + `window.NowenApp` 桥。
搬过来的原则是**只换外壳，业务逻辑一行不改**——它的数据模型、月历、连续天数算法都是调好过的，重写只会引入新 bug。

### 换了哪三处

| 原形态 | MemoPad 形态 | 为什么必须换 |
|---|---|---|
| `NowenApp.call('storage.get'/'storage.set')` | `api.call('get'/'set')` → `server.js` 的 `onCall` → `ctx.storage` | 存进 `plugin_kv` 表：换设备、清浏览器缓存都不丢，还跟着每日备份一起走 |
| 整页 iframe | `api.ui.entry({ surface: 'page' })`，直接画进内核给的容器 | 宿主插件是页面内执行（不是 iframe），且有 `dom-guard` 拦越界访问 |
| `:root` / `[data-theme="dark"]` 两套色 | 宿主 token（`--text/--muted/--surface/--line`） | 宿主切主题、切暗色时插件自动跟着走，不用各维护一份 |

其余：所有 `document.getElementById` / `documentElement` / `querySelectorAll` 收进 `host` 作用域；
`setInterval(tick, 1000)` 每一跳检查 `host.isConnected`，页面关掉自己停，不留后台任务。

### 视觉按 2.2.3 的规矩收口

- 按钮一律去边框：主按钮实心强调色，次按钮强调色文字，删除是红色文字，字号比原版 +2；
- 输入框 / 下拉统一强调色描边（和首页搜索框一套），聚焦时加一圈 `accent-soft` 光晕；
- 5 个指标与 3 张时间卡改 `minmax(0, 1fr)`，390 宽的手机也不折行、不把「最长连续」挤成省略号；
- 默认强调色由青绿改蓝，和 MemoPad 默认主题一致；原来那 5 套（青绿/蓝/紫/橙/玫瑰）都留着。

### 三个坑（都是"看起来没问题"的那种）

1. **`#app` 根节点丢了**。从 `index.html` 里抠的是 `<div id="app">` 的**内容**，没带外层节点，
   于是所有以 `#app` 开头的规则（容器内边距、输入框描边）静默失效——表现只是"卡片贴边、输入框没框"，
   完全不像"选择器没匹配"。
2. **覆盖块被原样式反向覆盖**。原 CSS 里 `@media (max-width: 480px)` 排在后面，
   我把新的响应式写在 `#app` 段后面 → 同特异性、后者胜 → 5 个指标依旧挤成一行把字切掉。
   覆盖规则必须放在样式文件末尾。
3. **`repeat(5, 1fr)` 会撑出容器**。`1fr` 的最小值是内容宽度，标签 `nowrap` 时列宽被顶开、横向溢出；
   `minmax(0, 1fr)` 才是"老实待着"的写法。

### 验证

`server/test/goal-tracker.e2e.mjs` 29 项，起真服务 + 无头 chromium：

- 附带安装：`plugin-store` → 用户插件目录，`ui.js`/`server.js` 齐全；
- 接口：列表里有 `goal-tracker`、名称「目标打卡」、`uiUrl` 可用、`ui.js` 可取；
- 存储：`set` 后 `get` 读回、**重启服务后数据还在**（证明落盘不是内存）、重启不重复装；
- 浏览器：用最小假 api 真挂载一次 —— entry 注册、样式注入 12.6KB、按钮 8 个、月历与 5 套色都在、
  读到存进去的目标、计时器在走、控制台零报错；
- 上传安装：`dist/goal-tracker-2.1.0.zip` 走 `POST /api/plugins/install` 能装上并仍在列表里。

真实宿主下另核：`plg-css-goal-tracker` 已注入 head（12,636 字符，作用域前缀正确），
控制台无一条报错——这是 2.2.3/2.2.4 那类"插件静默激活失败"最容易复发的地方，所以专门看了。

---

## 三十一、视觉 3.0：便签列表从"照片墙"换成"列表"（2.2.5，已出包）

这一版没有新功能，换的是**卡片的语法**。起因是用户拿两张参考图来问风格：一张是飞牛 NAS 首页
（玻璃拟态 + Bento 卡片 + 弥散渐变），一张是网课教务工作台（app shell + 时间网格 + 黑色胶囊选中）。
结论是**列表语言为主、玻璃外壳为辅**：便签是列表型产品，抄教务工作台约 60%；玻璃只借"背景有光、
顶栏和底栏是浮层"这一层，约 20%。

先做了静态预览 `UI-预览/便签风格预览.html`（单文件、`?dark=1` 切暗色、`tools/shot-file.mjs` 截图），
用户认可后才改真实组件——这是这个项目一直的规矩：UI 改动先出预览图。

### 改了什么

| 部位 | 2.x | 3.0 | 为什么 |
|---|---|---|---|
| 卡片底 | 分类色整卡淡底 | 一律白底 | 满屏 pastel 会被读成"色卡"，不是"列表" |
| 分类标识 | 整卡背景 | 标题前 6px 圆点 | 色点只做检索线索，不占视觉重量 |
| 卡片结构 | 标题 / 摘要(6 行) / 标签 / 分隔线 / 时间 | 标题行（色点+标题+状态胶囊）/ 摘要(2 行) / 时间+⋯ | 列等高的前提是摘要截断；一条横线会把 3 行卡切成两段 |
| 带图 | 通栏 1~4 图网格，最高吃掉半屏 | 76×76 侧缩略图 + `+N` 角标 | 图只做"这条有图"的信号，一屏从 2.5 条变 4~5 条 |
| 状态 | 右上角小旗 + badge 行 | 标题后 22px 胶囊 | 不额外占行，和页签是同一套胶囊语言 |
| 页签 | 手机端一条等宽分段控件 | 三个独立胶囊，选中走中性灰 | 分段控件的外框是条横贯屏幕的线，和卡片左边缘对不齐 |
| 搜索框 | 手机端去底色、1px 淡框、34 高 | 44 高全胶囊、1.5px 强调色框 | 列表变白底后，输入区必须能一眼认出来 |
| 底部随手记 | 渐变底 + 小方输入框 + 40 圆钮 | 44 高玻璃胶囊 + 34 实心圆钮 | 与搜索框完全同规格，上下互为镜像 |
| 背景 | 纯色 | 三束 accent 弥散光（画在 `.app` 上） | 玻璃需要底下有东西才像玻璃 |

### 统一规格（改一处就要一起改）

- 容器圆角 **18**（卡片）；控件圆角 **999**（搜索框 / 页签 / 状态胶囊 / 底栏 / 圆钮）；媒体圆角 **12**
- 控件高度：搜索 **44** / 底栏 **44** / 页签 **32** / 图标按钮 **44**
- 横向留白 **12**（顶栏、页签行、列表、底栏一致），卡片间距 **10**
- 字号四档：标题 16 / 输入 16（iOS 低于 16 聚焦会放大，不能更小）/ 正文 13 / 元信息 12

### 实现

- 新增 `web/src/styles/v3.css`（只做覆盖，`app.css` 的 `@import` 放在 `ui-kit.css` 之后，优先级最高）
- `NoteCard.tsx`：`.card-main` 横排（body + thumb）、`.card-head`（色点 + 标题 + 胶囊）、
  `CardThumb` 替代 `CardMedia`，灯箱保留 portal 到 body 并加左右翻页
- 分类色点不复用 `--card-*`（那是淡底色），另给 6 个饱和值 + 暗色 6 个提亮值

### 三个 CSS 坑（都只有截图能发现）

1. **暗色选择器是 `html[data-scheme="dark"]`**，不是 `data-theme`。`theme.ts` 的 `applyTokens()` 写的是
   `root.dataset.scheme`，41 个 token 直接进 `:root` 行内样式。写成 `data-theme` 整段暗色规则静默失效，
   页面还是亮的，控制台一句不报。
2. **`plugins.css:195` 给所有 input 加了 `border !important`**（2.2.3 的"输入框统一有框"）。
   底部随手记的框要画在外层胶囊上，内层 input 必须 `border: 0 !important` 才压得住，
   否则胶囊里会套一个小方框。`.search input` 早就是这么处理的，新代码漏了这一步。
3. **`input:not([type])` 特异度是 (0,1,1)**，比 `.qc-input` 的 (0,1,0) 高，所以先写 `.qc-input{border:0}`
   完全不生效——和第 2 条是同一个问题的两种表现。

### 验证

- `vite build` 通过；`tsc --noEmit` 0 错；`node --import tsx --test test/*.test.ts` **132 项全绿**
- 出包：`dist/MemoPad-v2.2.5-x86.fpk`（55M）、`build-img/memopad-2.2.5-image.tar.gz`（55M）、`dist/MemoPad-v2.2.5-源码.zip`（1.4M）
- 截图（390×844 @2x + 1440×900）：`tools/shot-v3.mjs` 会注入"置顶胶囊 + 76px 缩略图"两个样例状态，
  因为本地库里没有这两类便签，而它们恰好是布局改动最大的两处；注入只改 DOM，不写库

## 三十二、2.2.6 收口：保险箱彻底隐身、首页瘦身、设置分组成卡

用户拿 2.2.5 的成品截图回来打了四个红叉，逐条改。

### 1. 保险箱占位便签 → 内核 hidden 标记（最重的一项）

旧做法是上锁后把便签改成"🔒 保险箱 02 / 已加密，打开「扩展 → 便签加密」查看"的占位卡留在主页。
一条锁着的便签凭什么还要占我一个位置？所以这次做进内核：

- `server/src/db.ts`：`notes` 加 `hidden INTEGER NOT NULL DEFAULT 0`，迁移 12 `note_hidden`
- `server/src/routes/notes.ts`：列表查询最前面无条件 `hidden = 0`（all / archived / trash 全生效，
  搜索走同一个 whereSql 所以也搜不到）；`PATCH` 接受 `body.hidden`
- `plugins/note-vault/ui.js`：上锁时顺势 `hidden: true`，转明时 `hidden: false`
- 迁移里带一句 `UPDATE notes SET hidden = 1 WHERE content LIKE '%data-vault-note%'`，
  把已经存在的占位便签一次性收进去，老用户升级后主页自动干净

实测：上锁后列表 / 搜索 / 回收站三处都查不到，解锁后原样回到列表。

### 2. 空便签不留

- `NoteEditor` 的 `onClose` 带上 `empty` 参数：标题空、正文空、没标签才算空
- `App.tsx` 用 `freshIdRef` 记住"这次点＋新建的那条"，**只有它**会被丢；
  用户自己把老便签清空不会消失（这条边界很重要，不然会"删了用户的东西"）
- 兜底：点＋建了空便签后不点关闭、直接切去别的便签，`onClose` 根本不会触发。
  加了一个 `useEffect` 盯着 `activeId` 变化，离开时补一刀

底部随手记本来就有 `if (!value) return` + 按钮 disabled，空内容点不出去。

### 3. 首页只留三样：搜索、列表、随手记

- 整行删掉"全部 / 归档 / 回收站"页签；不在"全部"时显示一条 `.view-bar`（← 全部 + 当前视图名）
- 归档 / 回收站搬进扩展面板顶部"便签"分组，当前所在项标 `· 当前`
- 手机端隐藏顶栏 ＋（`@media (max-width:640px){ .topbar .primary-btn{ display:none } }`），桌面保留

### 4. 默认蓝主题改冷白

`bg #f7f5f2 → #f2f5fa`、`surface-2 #fffdf9 → #f6f8fc`、`line #e6e2dc → #e3e8f0`、`line-strong #d3ccc3 → #ccd5e2`。
只动默认蓝，其它四套保留自己的色相。

**坑：改完前端还是暖的。** 默认主题的 token 有三份来源，少改一处就白改：

1. `web/src/styles/app.css` 的 `:root`
2. `web/src/theme.ts` 的 `FALLBACK_TOKENS.light`
3. **`server/themes/default.json`** ← 这次漏的就是它，接口 `/api/themes` 下发的还是旧值，加载完把前两处覆盖掉

顺手给 `localStorage.memopad.themeCache` 加了 `ver: 2`：旧缓存里的 token 直接作废，
否则升级后首屏会先用旧暖白刷一遍再被 JS 纠正，闪一下颜色。`index.html` 的内联脚本也校验同一个版本号。

### 5. 设置页：大框套小类

`SettingsPanel.tsx` 本来就是 `<section class="drawer-section"><h3>组名</h3>…</section>`，
所以一行 JSX 没改，全部 CSS 覆盖（`v3.css` J 段）：

- 每组一张白卡（18 圆角、极淡描边），组名 `position:absolute; top:-21px` 提到**框外上方**（iOS 那种）
- 抽屉底色退到 `--bg`，白卡才浮得起来（原来是白底白卡，只能靠描边，看着糊）
- 组内 `.theme-row` 改成"标签左、控件右 + 一行一条淡分隔线"，说明文字统一 12px 灰字
- `:first-of-type { margin-top: 34px }`，不然第一组的组名会被抽屉顶边裁掉
- 恢复备份那块原来的虚线分隔改成同色实线（危险的语义交给里面的虚线预览框）

### 验证与出包

- `tsc --noEmit` 0 错，`vite build` 通过，`node --import tsx --test test/*.test.ts` **132 项全绿**
  （两条断言里写死的 `schemaVersion 11` 同步改成 12）
- 服务端实测：`/api/health` → `version 2.2.6 / schemaVersion 12`，迁移后主页不再出现保险箱占位便签
- 新增 `tools/shot-v4.mjs`：首页 / 扩展面板 / 归档视图 / 设置分组（亮+暗）/ 首页暗色，
  并且固定 `localStorage.memopad.lang = 'zh'`——无头浏览器的 `navigator.language` 是 en-US，
  不指定会截出一屏英文

---

## 三十三、2.2.7 收口：十条反馈

2.2.6 交到手机上之后，用户截图并列出十条。逐条结论：八条能做，一条是没修干净的真 bug，一条（英文全量翻译）工程量大、用户自己拍板留到 2.3.0。

### 1. 随手记写的是正文，不是标题（①）

原来 `QuickCapture` 提交时传 `{content}` 不带 title，但服务端 `deriveTitle()` 在 POST 和 PATCH **两处**都会把正文首行抬成标题 —— 只改前端没用，第一次实测返回的 title 还是「明天记得交电费」。

- 前端：`QuickCapture.tsx` 整段文本按行转 `<p>` 落 content，同时传 `keepTitleEmpty: true`（`api.ts` 的 `createNote` 入参补该字段）
- 服务端 `routes/notes.ts`：POST 见到 `keepTitleEmpty` 就不走 deriveTitle，并在 meta 里写 `autoTitleOff: true`；PATCH 时若 `meta.autoTitleOff` 且用户没手动填标题（`body.title` 为空串），标题保持空
- `NoteCard.tsx`：标题为空时用正文首行当抬头（截 80 字），正文区跳过首行，避免"无标题"满屏 + 首行重复两遍

实测：新建 title 为空 → 编辑器保存正文后仍为空 → 手动填「采购清单」立刻生效 ✓

### 2. 手机返回手势直接退到飞牛桌面（②）

没有历史记录可退，浏览器返回就退 app。`App.tsx` 加一层薄返回栈：

- `layered` 按优先级取当前最上层的那个（editor > page > entry > settings > ext）
- 打开层时 `history.pushState({mpLayer}, '')`，手动关（点 ✕ / Esc）时 `history.back()` 消费掉那格
- `selfBackRef` 吃掉"自己调 back 触发的那次 popstate"，`closingByPopRef` 标记"这层是被 popstate 关的"，effect 里不再 back —— 否则会连退两层
- popstate 里发现没有层可关，就放行，等于真退出

### 3. 加密按钮搬到看得见的地方（③）

内核加扩展点而不是写死：`plugin/host.ts` 新增 `CardCommand` 类型、`registry.cardCommands`、`ui.addCardCommand()`、`ui.openPage()` 与模块级 `setPageOpener()`（`App.tsx` 里 `useEffect` 把 `setPageId` 塞进去）。

`note-vault` 升 **0.2.1**：注册 `addToolbarButton({id:'vault-lock', label:'🔒 加密'})` 和 `addCardCommand({id:'vault-lock', label:'🔒 加密'})`；点的时候把目标 id 写进 `sessionStorage['note-vault.pending-lock']` 再 `openPage('note-vault')`，解锁成功后 `takePending()` 自动 `viewPick()` 并勾上那条 —— 不然点了加密还得自己翻列表找。

### 4. 顶栏别抢戏（④）

`v3.css` K 段：搜索框默认 `1px solid var(--line)`，只有 `focus-within` 才 accent + 焦点环，去掉常亮强调色边框和主色投影；顶栏 `.head-act` / `.icon-btn` 从 accent 降到 `--text-2`，hover 才回 accent。全页最重的一处留给了底部随手记。

### 5. 设置分组标题吃强调色（⑤）

`.drawer-section > h3 { color: var(--accent) }`，一行。

### 6. 英文全量翻译 —— 本版不做（⑥）

现状是 i18n 骨架在（`web/src/i18n.ts` + `t()`），但只有 5 个组件接进去了，词条中英各 50 条，界面主体全是硬编码中文。全量要过一遍所有组件 + 补几百条词条，定在 2.3.0。

### 7. 设置页 ✕ 的白方块（⑦）

改半透明磨砂圆钮：`color-mix(in srgb, var(--bg) 86%, transparent)` + `backdrop-filter: blur(8px) saturate(1.2)`，36×36、`border-radius: var(--radius-full)`。没做 100% 全透明 —— 滚动时 ✕ 会和下面的分组标题叠字，磨砂是折中；真要全透明得改成"滚动时才浮出"。

### 8. 保险箱占位便签还在主页（⑧，真 bug）

两层原因：

- 迁移 12 的条件是 `content LIKE '%data-vault-note%'`，只认新版插件的占位正文；2.2.5 及更早生成的占位是纯文字「🔒 已加密（保险箱 02）…」，一条都没被收进去 → 新增**迁移 13 `vault_placeholder_hidden`**，条件放宽为 `content LIKE '%data-vault-note%' OR (title LIKE '%保险箱%' AND content LIKE '%已加密%')`
- 更根本：`plugins/store.ts` 的 `seedPluginsFromStore()` 见到目标 manifest 就 `skipped`，**已装插件永不更新**。镜像里的 note-vault 早就是写 `hidden` 的版本，用户机器上还是 0.1.1（不写 hidden），于是每锁一条就新长一张占位卡 → 改成按版本比对：包内版本更高才 `cpSync(..., {force:true})` 覆盖（不删目录，防误删用户数据），相同或更低一律 skip（防降级）

实测：造一条老格式占位 → 列表可见 → 重启跑迁移 → 查不到 ✓；机器上 0.1.0 / 包里 0.1.2 → 日志 `[store] 更新 note-vault → 0.1.2` ✓；包里降到 0.1.0 → 不覆盖 ✓

### 9. 插件自己的按钮跟内核不是一个风格（⑨）

`v3.css` L 段：`.drawer .plugin-settings-body button` 压一头（特异性 0,2,1 高于插件作用域的 0,2,0）：字号 13 / padding 6×12 / 1px `--line` 边 / `var(--radius)` 圆角 / surface 底，hover 换 line-strong。另外 `.plugin-settings-body p[style]` 用 `!important` 压掉插件硬编码的 `#999` 灰（暗色下几乎看不见）。

### 10. 扩展面板图标太小、emoji 不搭（⑩）

新增 `web/src/ui/ExtIcon.tsx`：把插件 manifest 里的 emoji 映射成 20px 内联线条 SVG（`stroke: currentColor`、1.6 宽）。已画 folder / trash / lock / file / down / target / clock / message / book / puzzle / zap / newspaper / compass / calendar 共 14 个，`ALIAS` 表覆盖 🗂📁🗃🗑🚮🔒🔐🔑📄📝📃📰⬇📥🎯🕒⏰🕐💬💭📚📖🧩👋⚡📅🗓🧭🌐；未登记的仍兜底显示但放大到 17px。第一版 book / puzzle / newspaper 画得难看（像「回」字、像云朵），已按 lucide 重画。

### 收口

- `tsc --noEmit` 0 错、`vite build` 通过、132 项服务端测试全绿（两条写死 `schemaVersion 12` 改 13）
- 新增 `tools/shot-v6.mjs`：首页无标题便签 / 卡片菜单 / 编辑器工具栏 / 设置插件区。
  **踩到的坑**：设置按钮在顶栏 `.icon-btn` 里排在插件页面入口之后，取"最后一个 icon-btn"才是它；且全屏编辑器会盖住顶栏，设置那一步必须在打开编辑器之前截
- 版本四处升 2.2.7（`version.ts` / health / `export.ts` / `sw.js` 缓存 v19→v20）
- 包：FPK / 镜像 / 源码 zip 同步产出

---

## 三十四、2.2.8：真机两个反馈

2.2.7 装机后用户报两件事。都不是"再加个功能"，是 2.2.7 改出来的窟窿。

### 1. 第一次点卡片没反应，第二次才能点开

两个原因叠在一起：

- **footer 整条拦了点击**。`<footer className="card-foot" onClick={e => e.stopPropagation()}>` 原本是为了"点操作按钮别把便签打开"，但它拦的是整条 footer —— 卡片下半截（时间那一行、⋯ 左右的空白）点了完全没反应。真机上手指落点偏下，第一次点就等于点在死区上，第二次点高一点才开。改成只拦 `.card-actions` 与 `.card-ops-toggle`，时间那一行现在也能点开
- **iOS / WKWebView 的 300ms 双击缩放判定**。`index.html` 的 viewport 没写 `user-scalable=no`，全站也没有任何 `touch-action`，单次 tap 后浏览器要等一会儿判断是不是双击，这一等会把 click 吞掉或推迟。`v3.css` M 段加 `html { touch-action: manipulation }`（只关双击缩放识别，滚动和双指缩放照旧）；`NoteCard` 里再用 `touchstart/touchend` 做一次 tap 判定兜底（位移 >10px 算滑动、按住 >700ms 算长按、点在操作区或缩略图上都不算），兜底命中时 `preventDefault()` 挡掉随后那次合成 click，并用 800ms 的 guard 防止开两次

### 2. 随手记便签在主页"内容变成标题、内容区说暂无内容"

2.2.7 的做法是"首行当抬头、正文从第二行开始"。内容只有一行时，唯一那行被抬头吃掉，正文区就只剩 `t('note.empty')`——一张便签写着"暂无内容"，点进去却是满的。

改回纯文本便签的排法（Google Keep 那套）：

- 没有标题就**不渲染标题行**，内容整段落在正文区
- 分类色点从"抬头行首的独立圆点"改成"正文行首的行内小圆点"（`.card-dot.inline`），不然标题没了，左边挂个孤零零的点
- 正文 `white-space: pre-line` 保住原有换行，`font-size` +1 到 14px、颜色提到 88% 正文色——没有标题撑门面，这段字得自己扛视觉重量；行数用 `max-height` 兜（`pre-line` 会让 `-webkit-line-clamp` 失效）

### 收口

`tsc --noEmit` 0 错、`vite build` 通过、132 项测试全绿。新增 `tools/shot-v7.mjs`（顺带验证"点正文区"和"点时间行"都能打开，四个组合全 true）。版本四处升 2.2.8、SW 缓存 v21。
