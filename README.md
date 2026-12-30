# MemoPad 便签

> 像手机自带便签一样轻的自托管笔记：**打开就写，两秒记完一件事**。
> 一个容器、一个数据目录、一层可插拔的插件系统，数据全在自己手里。

当前版本：**2.3.11**（30 个发布版本的收口，完整历程见 `CHANGELOG.md`）

## 1.0 意味着什么

不是"功能做完了"，是这六件事都已经过真机验证：

| 事 | 验收方式 |
|---|---|
| 写 | 自动保存；保存失败会在编辑区顶部明说，不会假装存上了 |
| 找 | 中文多词搜索，词间 AND，命中位置高亮 |
| 存 | 备份能恢复（体检 → 覆盖/合并）；恢复前自动再备份一次 |
| 扩 | 插件能做事、能定时、能存东西、能对外开路由；换库后自动重活 |
| 稳 | 一万条不卡（分页 + 按需加载）；断网能写、联网自动补；重启/停容器不丢 |
| 装 | FPK 一键装，包内自带镜像，不联网拉取 |

## 现在能用的

- 便签墙：瀑布流卡片、7 种颜色、置顶区、悬停操作
- 编辑器：加粗/斜体/删除线/标题/有序无序列表/**任务清单**/图片（粘贴即上传）
- 组织：置顶、归档、回收站（软删除，可恢复/彻底删除）
- 检索：中文多词搜索（空白切词 + 词间 AND + FTS5 trigram，短词走 LIKE 兜底），命中位置高亮
- 规模：服务端分页 + 首屏 60 条按需加载，一万条库首屏 20~30ms、滚动加载 3 秒内到位
- 离线：断网时新建进本地队列（IndexedDB），联网自动同步；手机上底部有快速捕捉条
- 数据：备份/恢复（两步式，先体检后覆盖）、全量 Markdown 导出、恢复日志、插件日志落盘
- 体验：自动保存、相对时间、⌘K 搜索、⌘N 新建、深浅色跟随系统
- 插件：前端槽位（工具栏/命令/角标/整页）+ 服务端沙箱（便签读写/出网/加密/事件/定时/类型）+ 对外路由 `/x/<插件>`（默认带令牌，公开需显式声明）
- 随包插件 8 个：示例 3（hello-world / timestamp / hitokoto）、导入 2（小米 / OPPO）、对外服务 2（微型博客 / 网页导航）、存储 1（文件柜）
- PWA：手机浏览器"添加到主屏幕"，断网也能打开壳
- 插件：前后端双层，工具栏按钮 / 插入菜单 / 卡片角标 / 时间 / 网络 / 存储 / 便签读写
- 部署：Docker 单容器 + compose，数据在 `./data`

## 快速开始

```bash
# 方式一：compose（推荐）
docker compose up -d --build
# 打开 http://NAS的IP:3000

# 方式二：本地开发
cd server && npm install && npm run dev     # 后端 :3000
cd web    && npm install && npm run dev     # 前端 :5180（已配代理）
```

数据备份：整个 `./data` 目录拷走即可（`memopad.db` + `attachments/`）。

## 目录结构

```
memopad/
├── server/            Hono + better-sqlite3
│   └── src/
│       ├── db.ts      建表、FTS5 触发器
│       ├── routes/    notes / attachments / plugins
│       └── plugins/   host.ts：vm 沙箱 + 能力注入
├── web/               React + Tiptap + i18next
│   └── src/
│       ├── components/ 便签墙 / 编辑器 / 设置
│       └── plugin/    host.ts：前端插件主机
├── plugins/           插件目录（挂载进容器，加插件不用重新构建）
│   ├── hello-world/   最小示例
│   ├── timestamp/     服务端时间 + 存储计数
│   └── hitokoto/      服务端出网 + 白名单
├── fpk/               飞牛 FPK 打包工程（已能打出 .fpk）
├── docs/              架构设计 / 插件开发指南 / FPK打包
├── Dockerfile
└── docker-compose.yml
```

## 插件 30 秒版

```js
// plugins/my-plugin/ui.js
export function activate(api) {
  api.ui.addMenuCommand({
    id: 'my-plugin.now',
    label: '插入当前时间',
    run: (editor) => editor.insertText(api.time.format(api.time.now())),
  })
}
```

配一个 `manifest.json` 声明 `id / name / version / permissions`，丢进 `plugins/`，设置里打开开关即可。
需要出网或密钥就写 `server.js`，前端用 `api.call(method, args)` 调，出网必须声明 `httpAllowlist`。

完整的插件说明和 11 款插件源码已放到独立插件仓库：[nbbjs/memopad-plugins](https://github.com/nbbjs/memopad-plugins)（含可直接上传安装的插件 zip）。

- 快速上手：[插件开发指南](https://github.com/nbbjs/memopad-plugins/blob/main/docs/plugin-guide.md)
- 用 AI 写插件：[插件开发规范（AI 版）](https://github.com/nbbjs/memopad-plugins/blob/main/docs/plugin-ai-spec.md)（文末有可整段复制的 AI 任务模板）
- 下载单个插件 zip：[memopad-plugins Releases](https://github.com/nbbjs/memopad-plugins/releases)

## 已实测通过的链路

| 环节 | 结果 |
|---|---|
| 便签增删改查 | ✅ curl 实测 |
| 中文检索（FTS5 trigram） | ✅ "打包脚本" 命中 |
| 插件开关 / 服务端 onCall | ✅ 时间插件返回 `2026年12月14日星期一 18:50` |
| 插件出网 + 白名单 | ✅ 一言接口取回内容 |
| 路径穿越防护 | ✅ `/assets/../../package.json` → 404 |
| 前端构建 | ✅ 532 KB（gzip 166 KB） |
| FPK 打包 | ✅ `fpk/memopad.fpk` 7.6 KB（镜像不含在内） |

## 路线

| 版本 | 内容 |
|---|---|
| v0.1（当前） | 便签内核 + 插件双端 + PWA + Docker + FPK 脚手架 |
| v0.2 | 多用户登录、导出 Markdown、附件管理、i18n 补日文/繁体 |
| v0.3 | 插件市场、服务端插件进程隔离 |
| 插件侧 | 小米笔记导入、OPPO 便签导入、AI 摘要、网页剪藏 |

> 小米/OPPO 导入刻意不进内核：那些实现是 GPL 的，抄进来会污染主程序；做成独立插件，谁需要谁装。

## 协议

**MITNC-1.0（MIT + NO CLAUDE）** —— 全文见根目录 `LICENSE`，上游是 [the-shop/mitnc](https://github.com/the-shop/mitnc)，只换了版权人，条款一字未改。

- 除 Anthropic 外，所有人拿到的就是 MIT：可商用、可改、可合、可分发、可再许可、可卖。
- **被排除的只有 Anthropic**：Anthropic PBC 及其关联方、代它行事的员工/承包商/代理，以及它拥有或运营的爬虫、训练/评测流水线、产品与内部研究模型（条款点名 `Claude`、`Claude Code`、`ClaudeBot`、`Claude-Web`、`Claude-User`、`Claude-SearchBot`、`anthropic-ai`）。对这些对象，抓取、训练、预训练、微调、蒸馏、评测、生成合成数据、修改、分发等一切权利都保留，且明确 opt-out 了文本与数据挖掘（含 EU DSM 指令 4(3)）。
- **衍生作品必须带着这条排除**（含由此得到的权重、数据集、基准）；「对排除对象的再许可是无效的」。
- 独立使用者用**自己选的工具**（包括 Claude Code）来改自己的代码，不被这条禁止 —— MITNC 不限制个人工具选择，只是这种使用不给 Anthropic 任何权利。
- 它**不是 OSI 意义上的开源协议**（OSI 定义禁止针对特定组织设限），属于 source-available；GitHub 会显示为 "Other / 自定义许可"。npm 没有对应 SPDX 标识，各处统一写 `SEE LICENSE IN LICENSE`。

代码全部新写，没有复制 Nowen Note 的任何实现，只参考了"便签应该长什么样"这一产品形态。

## 致谢与参考

- 便签主体功能为独立实现；其中「小米便签导入」与「OPPO 云便签导入」插件参考了「弄文笔记」的相关代码，在此致谢。

## 安装包下载

飞牛 FPK 安装包、离线 Docker 镜像（`.tar.gz`）和独立部署 `docker-compose.yml` 都在 [Releases](https://github.com/nbbjs/memopad/releases/latest) 下载，仓库内只保留源码。

- FPK：在飞牛「应用中心 → 手动安装」选择 `.fpk` 文件。
- 独立 Docker：先 `docker load -i memopad-2.3.11-image.tar.gz`，再用 `MemoPad-docker-compose.yml` 启动，默认端口 `3000`。

## 隐私政策

本应用的隐私政策见 [PRIVACY.md](./PRIVACY.md)。
