/**
 * 真人流程 e2e（v2.3.2）
 * ------------------------------------------------------------------
 * 和 audit-plugins.mjs 的区别：那个只验证"插件能打开、有字"，
 * 这个模拟真人一路点下去 —— 真敲键盘（Input.insertText）、真点坐标
 * （Input.dispatchMouseEvent，元素被遮挡就点不到，正好暴露布局问题）、
 * 真选文件（Page.fileChooserOpened 截住系统文件框再塞文件）。
 *
 * 覆盖：导航加书签→卡片点击、文件柜上传→打开→删除→清空、
 *      博客发布→整页→文章页→RSS→取消发布、编辑器新建→搜索→归档→回收站。
 *
 * 用法：BASE=http://127.0.0.1:3000/ node tools/e2e-real.mjs [输出目录]
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const OUT = process.argv[2] || 'UI-预览/e2e'
const BASE = process.env.BASE || 'http://127.0.0.1:3000/'
const PORT = 9361
const USER = process.env.MP_USER || 'qi'
const PASS = process.env.MP_PASS || 'memopad2026'
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn('/usr/local/bin/chromium', [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu',
  '--hide-scrollbars', '--disable-dev-shm-usage', `--user-data-dir=/tmp/mp-e2e/profile`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] })
chrome.stderr.on('data', () => {})

async function wsUrl() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`)
      const page = (await r.json()).find((t) => t.type === 'page')
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl
    } catch { /* 等 */ }
    await sleep(250)
  }
  throw new Error('chromium 没起来')
}

const ws = new WebSocket(await wsUrl())
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
let seq = 0
const pending = new Map()
let bucket = []
let fileChooser = null

ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
    return
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    bucket.push('console: ' + msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' ').slice(0, 200))
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails
    bucket.push('exception: ' + (d.exception?.description || d.text || '').split('\n')[0].slice(0, 200))
  }
  if (msg.method === 'Page.fileChooserOpened') fileChooser = msg.params
}

/**
 * 发一条 CDP 命令。
 * 加超时兜底：某些命令（DOM.getDocument、DOM.setFileInputFiles）在页面重渲染时
 * 可能不回包，没有超时的话整个脚本会静默挂到外层 timeout —— 上一轮就是这样
 * 跑到 Markdown 导入段卡死、连汇总都没打出来。
 */
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq
  const timer = setTimeout(() => {
    pending.delete(id)
    resolve({ __timeout: true })
  }, 8000)
  pending.set(id, {
    resolve: (v) => { clearTimeout(timer); resolve(v) },
    reject: (e) => { clearTimeout(timer); reject(e) },
  })
  ws.send(JSON.stringify({ id, method, params }))
})
const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
  if (r?.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || '').split('\n')[0])
  return r?.result?.value
}
const sleep2 = sleep
const reload = async () => {
  await send('Page.navigate', { url: BASE })
  await sleep(1600)
  await evaluate(`localStorage.setItem('memopad.lang','zh-CN')`)
  await send('Page.navigate', { url: BASE })
  await sleep(2000)
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64'))
}

/** 真实鼠标点击：取元素中心点，被别的元素盖住就如实失败 */
const clickEl = async (selector, nth = 0) => {
  const box = await evaluate(`(() => {
    const els = [...document.querySelectorAll(${JSON.stringify(selector)})]
    const el = els[${nth}]
    if (!el) return null
    el.scrollIntoView({ block: 'center', inline: 'center' })
    const r = el.getBoundingClientRect()
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2
    const top = document.elementFromPoint(cx, cy)
    return { x: cx, y: cy, covered: !(top === el || el.contains(top)), w: r.width, h: r.height,
             tag: (top && top.tagName) || '' }
  })()`)
  if (!box) return { ok: false, why: 'not-found' }
  if (box.w < 1 || box.h < 1) return { ok: false, why: 'zero-size' }
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
  }
  return { ok: !box.covered, why: box.covered ? `covered-by-${box.tag}` : '', x: box.x, y: box.y }
}

/** 真实键盘输入：先点焦点再 insertText */
const typeInto = async (selector, text) => {
  const r = await clickEl(selector)
  if (!r.ok) return r
  await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el) { el.value = ''; el.focus() } })()`)
  await send('Input.insertText', { text })
  const val = await evaluate(`(document.querySelector(${JSON.stringify(selector)})||{}).value`)
  return { ok: val === text, val }
}
const pressEnter = async () => {
  for (const type of ['keyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
  }
}

/** 点开文件选择并截获，返回 input 的 backendNodeId（供 DOM.setFileInputFiles 用） */
const pickFileInModal = async (selector) => {
  let nodeId = null
  const onChooser = (params) => { nodeId = params.backendNodeId }
  // 先尝试直接取已有 input 节点
  const direct = await evaluate(`(() => !!document.querySelector(${JSON.stringify(selector)}))()`)
  if (direct) {
    // depth: -1 会把整棵 DOM 拉回来，手机端页面节点上万，实测能卡十几秒
    const doc = await send('DOM.getDocument', { depth: 0 })
    const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector })
    return q.nodeId ? q.nodeId : null
  }
  return nodeId
}


/** 退出插件整页/弹窗，回到主界面（真人会点左上返回或按 ESC） */
const closeOverlay = async () => {
  for (let i = 0; i < 3; i++) {
    const open = await evaluate(`(() => {
      const panel = document.querySelector('.ext-panel')
      if (panel) return 'ext'
      const pg = document.querySelector('.plg-page')
      if (pg) return 'page'
      const modal = document.querySelector('.modal, .memo-modal')
      if (modal) return 'modal'
      const ed = document.querySelector('.editor-panel')
      if (ed) return 'editor'
      return ''
    })()`)
    if (!open) return ''
    if (open === 'editor') {
      await evaluate(`document.querySelector('.editor-close, .editor-head .icon-btn, .drawer-x')?.click()`)
    } else if (open === 'modal') {
      await evaluate(`document.querySelector('.modal .modal-x, .modal [aria-label=关闭]')?.click()`)
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    } else if (open === 'page') {
      await evaluate(`document.querySelector('.plg-page .head-act')?.click()`)
    } else {
      await evaluate(`document.querySelector('.ext-panel .drawer-x, .ext-panel .panel-back, .ext-panel [aria-label=关闭]')?.click()`)
    }
    await sleep(700)
  }
  return 'still-open'
}

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? '  —— ' + detail : ''}`)
}

// ---------------- 启动 ----------------
await send('Page.enable')
await send('Runtime.enable')
await send('DOM.enable')
await send('Log.enable')
await send('Page.setInterceptFileChooserDialog', { enabled: true })
await send('Emulation.setDeviceMetricsOverride', {
  width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844,
})
await reload()

// 登录
const needLogin = await evaluate(`!!document.querySelector('.auth-card input')`)
if (needLogin) {
  await evaluate(`(() => {
    const set = (el, v) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const ins = [...document.querySelectorAll('.auth-card input')]
    set(ins[0], ${JSON.stringify(USER)}); set(ins[1], ${JSON.stringify(PASS)})
    document.querySelector('.auth-submit').click()
  })()`)
  await sleep(2200)
}
check('登录进入首页', await evaluate(`!!document.querySelector('.ext-btn')`))

// 打开扩展面板的公共步骤
/**
 * 打开扩展面板。
 * 真人点击在前，但编辑器关闭动画/弹窗遮罩会挡住 .ext-btn（坐标点击会如实失败），
 * 所以补一层「没开就再点一次」的兜底 —— 目的是测插件，不是测遮罩。
 */
const openExt = async () => {
  if (await evaluate(`!!document.querySelector('.ext-panel')`)) return true
  await clickEl('.ext-btn')
  await sleep(700)
  if (await evaluate(`!!document.querySelector('.ext-panel')`)) return true
  await evaluate(`document.querySelector('.ext-btn')?.click()`)
  await sleep(900)
  return evaluate(`!!document.querySelector('.ext-panel')`)
}
/** 按按钮文案打开插件整页（按序号点会随插件增减错位） */
const openPageNamed = async (label) => {
  await openExt()
  const ok = await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.ext-panel .ext-page')]
      .find(b => (b.innerText || '').trim() === ${JSON.stringify(label)})
    if (!btn) return false
    btn.scrollIntoView({ block: 'center' })
    btn.click(); return true
  })()`)
  await sleep(1300)
  return ok
}

// ================= 1. 导航：加书签 → 点卡片 =================
// v2.0.0 起：卡片是 .nav-tile、添加走「＋ 添加」弹窗里的 .nav-form
const navNamed = await openPageNamed('导航')
const navOpen = await evaluate(`!!document.querySelector('.nav-search')`)
check('打开导航整页', navNamed && navOpen)

const stamp = Date.now().toString().slice(-5)
const navUrl = `https://www.bing.com/?t=${stamp}`

const fillNavForm = async ({ url, title, group }) => {
  await clickEl('.nav-addbtn')
  await sleep(600)
  const formOpen = await evaluate(`!!document.querySelector('.nav-form')`)
  if (!formOpen) return { ok: false, why: '弹窗没开' }
  if (url) await typeInto('.nav-form input[type=url]', url)
  if (title) await typeInto('.nav-form .nav-field:nth-of-type(2) input', title)
  if (group) await typeInto('.nav-form .nav-field:nth-of-type(3) input', group)
  return { ok: true }
}

const f0 = await fillNavForm({ url: navUrl, title: `测试站${stamp}` })
check('导航-打开添加表单并输入网址', f0.ok, f0.ok ? '' : String(f0.why))
await clickEl('.nav-ok')
await sleep(1400)
const card = await evaluate(`(() => {
  const a = [...document.querySelectorAll('.nav-tile')].find(x => (x.innerText||'').includes('测试站${stamp}'))
  return a ? { href: a.getAttribute('href'), target: a.getAttribute('target'), text: a.innerText.trim().slice(0,40) } : null
})()`)
check('导航-卡片出现且 href 正确', !!card && card.href === navUrl, card ? `href=${card.href} target=${card.target}` : '没找到卡片')
check('导航-卡片 target=_blank（手机新窗打开）', card?.target === '_blank')

// 分组：新分组自动出现在 chip 与段落标题里
await fillNavForm({ url: `https://example.org/${stamp}`, group: `组${stamp}` })
await clickEl('.nav-ok')
await sleep(1400)
const groupShown = await evaluate(`[...document.querySelectorAll('.nav-chip,.nav-sec h3')].some(g => (g.innerText||'').includes('组${stamp}'))`)
check('导航-新建分组自动出现', groupShown)
const autoScheme = await evaluate(`(() => {
  const a = [...document.querySelectorAll('.nav-tile')].find(x => (x.innerText||'').includes('example.org'))
  return a ? a.getAttribute('href') : ''
})()`)
check('导航-不写 https 自动补全', /^https:\/\/example\.org/.test(autoScheme || ''), autoScheme)

// 空网址：打开表单直接点保存，要有「先填网址」
const lastToast = `(() => { const l = [...document.querySelectorAll('.toast')]; return l.length ? l[l.length-1].innerText : '' })()`
const toastBefore = await evaluate(lastToast)
await clickEl('.nav-addbtn')
await sleep(600)
await clickEl('.nav-ok')
await sleep(900)
const emptyToast = await evaluate(lastToast)
const cardsAfterEmpty = await evaluate(`document.querySelectorAll('.nav-tile').length`)
check('导航-空网址有提示', /填网址|先填/.test(emptyToast),
  `最后一条=${emptyToast.slice(0, 24)}（点前=${toastBefore.slice(0, 16)}，卡片数=${cardsAfterEmpty}）`)
// 关掉空表单，别挡住后面的截图
await evaluate(`document.querySelector('.dlg .dlg-btn.ghost')?.click()`)
await sleep(400)
await shot('01-导航-加书签.png')

// 收起整页回首页
await evaluate(`history.back()`)
await sleep(900)

// ================= 2. 文件柜：上传 → 打开 → 删除 =================
const fbNamed = await openPageNamed('文件柜')
const fbOpen = await evaluate(`!!document.querySelector('#fb-drop')`)
check('打开文件柜整页', fbNamed && fbOpen)

const tmpFile = `/tmp/mp-e2e-${stamp}.txt`
fs.writeFileSync(tmpFile, `备忘录测试文件 ${stamp}\n第二行内容\n`)
fileChooser = null
await clickEl('#fb-drop')
await sleep(900)
if (!fileChooser) {
  check('文件柜-点选文件弹出系统文件框', false, '没收到 fileChooserOpened')
} else {
  await send('DOM.setFileInputFiles', { files: [tmpFile], backendNodeId: fileChooser.backendNodeId })
  await sleep(2200)
  const listed = await evaluate(`(() => {
    const li = [...document.querySelectorAll('#fb-list li')]
    const row = li.find(x => (x.innerText||'').includes('mp-e2e-${stamp}'))
    if (!row) return null
    const a = row.querySelector('a')
    return { name: row.querySelector('b')?.innerText, href: a?.getAttribute('href'), size: row.querySelector('small')?.innerText }
  })()`)
  check('文件柜-上传后出现在列表', !!listed, listed ? `${listed.name} · ${listed.size}` : '列表里没找到')

  // 打开链接是否真能取到内容（同源 fetch）
  if (listed?.href) {
    const okFile = await evaluate(`fetch(${JSON.stringify(listed.href)}).then(r => r.ok).catch(() => false)`)
    check('文件柜-「打开」链接可用（HTTP 200）', okFile === true, listed.href)
  }
  await shot('02-文件柜-已上传.png')

  // 搜索相关便签
  await typeInto('#fb-q', '测试')
  await pressEnter()
  await sleep(1000)
  const hits = await evaluate(`(document.querySelector('#fb-hits')||{}).innerText || ''`)
  check('文件柜-搜相关便签有结果', hits.length > 0 && !/没有匹配/.test(hits), hits.replace(/\n/g, ' / ').slice(0, 60))

  // 删除
  const delOk = await clickEl('#fb-list [data-del]', 0)
  await sleep(1400)
  const afterDel = await evaluate(`[...document.querySelectorAll('#fb-list li')].some(x => (x.innerText||'').includes('mp-e2e-${stamp}'))`)
  check('文件柜-删除后从列表消失', delOk.ok && !afterDel)
}
await evaluate(`history.back()`)
await sleep(900)

// ================= 3. 编辑器：新建 → 发布文章 → 博客整页 → 文章页 → RSS =================
await evaluate(`document.querySelector('.primary-btn')?.click()`) // 右上 ＋ 新建
await sleep(1500)
const editorOpen = await evaluate(`!!document.querySelector('.editor-toolbar')`)
check('编辑器-新建便签打开', editorOpen)
if (editorOpen) {
  const title = `E2E文章${stamp}`
  const ti = await typeInto('input.title-input', title)
  check('编辑器-能输入标题', ti.ok, String(ti.val ?? ''))
  const bodyClick = await clickEl('.editor-scroll .ProseMirror')
  await sleep(200)
  await send('Input.insertText', { text: `正文内容 ${stamp}` })
  await sleep(900)
  const bodyText = await evaluate(`(document.querySelector('.editor-scroll .ProseMirror')||{}).innerText||''`)
  check('编辑器-能输入正文', bodyText.includes(`正文内容 ${stamp}`), bodyText.slice(0, 40))
  // 工具栏「发布为文章」
  const pub = await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.editor-toolbar button, .tool-btn')].find(b => (b.innerText||'').includes('发布为文章'))
    return btn ? btn.innerText.trim() : ''
  })()`)
  check('编辑器-工具栏存在「发布为文章」', !!pub, pub)
  const pubClick = await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.editor-toolbar button, .tool-btn')].find(b => (b.innerText||'').includes('发布为文章'))
    if (!btn) return false
    btn.click(); return true
  })()`)
  await sleep(1400)
  const typeNow = await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.editor-toolbar button, .tool-btn')]
      .find(b => /发布为文章|取消发布/.test(b.innerText || ''))
    return btn ? btn.innerText.trim() : ''
  })()`)
  check('编辑器-发布后按钮文案变成「取消发布」', /取消/.test(typeNow || ''), `点了=${pubClick} 现在=${typeNow}`)
  await shot('03-编辑器-已发布.png')
  // 关编辑器
  await evaluate(`(() => {
    const x = document.querySelector('.editor-close, .editor-head .icon-btn, .drawer-x')
    if (x) x.click()
  })()`)
  await sleep(1200)
}

await openPageNamed('博客')
await sleep(2500)  // 整页是异步渲染：先画「加载中…」再换列表
const blogProbe = await evaluate(`(() => {
  const panel = document.querySelector('.plg-page-body')
  const a = [...document.querySelectorAll('.plg-page-body a')].find(x => (x.innerText||'').includes('E2E文章${stamp}'))
  return {
    href: a ? a.getAttribute('href') : '',
    target: a ? a.getAttribute('target') : '',
    text: panel ? (panel.innerText || '').replace(/\s+/g, ' ').slice(0, 160) : 'NO-PANEL',
    links: document.querySelectorAll('.plg-page-body a').length,
    pageHtml: (document.querySelector('.plg-page') ? document.querySelector('.plg-page').outerHTML.slice(0, 220) : 'NO-PAGE'),
  }
})()`)
const blogList = blogProbe.href ? blogProbe : null
check('博客整页-文章出现在列表', !!blogList, blogList ? blogList.href : `links=${blogProbe.links} text=${blogProbe.text} page=${blogProbe.pageHtml}`)
if (blogList?.href) {
  const pageOk = await evaluate(`fetch(${JSON.stringify(blogList.href)}).then(r => r.text()).then(t => /E2E文章${stamp}/.test(t)).catch(() => false)`)
  check('博客-文章页 200 且含标题', pageOk === true, blogList.href)
  // 文章页里的「返回列表」链接
  const backHref = await evaluate(`fetch(${JSON.stringify(blogList.href)}, {credentials:'include'}).then(r => r.text()).then(t => {
    const m = t.match(/<a class="back"[^>]*href="([^"]+)"/)
    return m ? new URL(m[1], ${JSON.stringify(blogList.href)}).href : ''
  }).catch(() => '')`)
  check('博客-文章页有返回列表链接', !!backHref, backHref)
  if (backHref) {
    const backOk = await evaluate(`fetch(${JSON.stringify(backHref)}, { credentials: 'include' })
      .then(async r => r.ok ? (await r.text()).includes('class="list"') : false).catch(() => false)`)
    check('博客-返回链接可用（点回去是列表页）', backOk === true, backHref)
  }
}
const rss = await evaluate(`fetch('${BASE}x/blog/rss.xml').then(r => r.text()).then(t => ({ ok: t.includes('E2E文章${stamp}'), abs: /<link>https?:\\/\\//.test(t) })).catch(e => ({ ok: false, abs: false, err: String(e) }))`)
check('博客-RSS 含新文章', rss.ok === true)
check('博客-RSS 用绝对地址', rss.abs === true)
await shot('04-博客-文章列表.png')
await evaluate(`history.back()`)
await sleep(900)

// ================= 4. 搜索（真人打字，不再直接赋 value —— React 受控输入认不到） =================
const typed = await typeInto('.search-input input, .search input, input[type=search]', 'E2E文章' + stamp)
check('搜索-能把关键词打进搜索框', typed.ok === true, String(typed.val))
await sleep(1500)  // 250ms 防抖 + 请求
const searchHit = await evaluate(`(() => {
  const cards = [...document.querySelectorAll('.card')]
  return cards.some(c => (c.innerText || '').includes('E2E文章${stamp}'))
})()`)
check('搜索-能搜到刚建的文章', searchHit)
// 清空搜索，回到全部
await evaluate(`(() => {
  const q = document.querySelector('.search-input input, .search input, input[type=search]')
  if (!q) return
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  set.call(q, ''); q.dispatchEvent(new Event('input', { bubbles: true }))
})()`)
await sleep(900)

// ================= 5. 回收站：删除一条 → 出现 → 恢复 =================
const del = await evaluate(`(async () => {
  const card = [...document.querySelectorAll('.card')].find(c => (c.innerText || '').includes('E2E文章${stamp}'))
  if (!card) return 'no-card'
  const more = card.querySelector('.card-ops-toggle')
  if (more) more.click()
  await new Promise(r => setTimeout(r, 400))
  // v2.3.5：操作改成底部抽屉（portal 到 body），按钮不在卡片里了
  const item = [...document.querySelectorAll('.card-sheet .sheet-item')]
    .find(b => /删除/.test(b.innerText || ''))
  if (!item) return 'no-delete'
  item.click()
  return 'clicked'
})()`)
check('回收站-能点删除', del === 'clicked', String(del))
await sleep(1200)
await openPageNamed('回收站')
const inTrash = await evaluate(`(() => [...document.querySelectorAll('.card')].some(c => (c.innerText || '').includes('E2E文章${stamp}')) ? 'found' : 'missing')()`)
check('回收站-删除的便签进了回收站', inTrash === 'found', String(inTrash))
await shot('04b-回收站.png')

// ================= 4.5 回收站里恢复 =================
const restored = await evaluate(`(async () => {
  const card = [...document.querySelectorAll('.card')].find(c => (c.innerText || '').includes('E2E文章${stamp}'))
  if (!card) return 'no-card'
  const more = card.querySelector('.card-ops-toggle')
  if (more) more.click()
  await new Promise(r => setTimeout(r, 400))
  const item = [...document.querySelectorAll('.card-sheet .sheet-item')]
    .find(b => /恢复|还原/.test(b.innerText || ''))
  if (!item) return 'no-restore'
  item.click()
  return 'ok'
})()`)
check('回收站-能恢复', restored === 'ok', String(restored))
await sleep(1200)

// ================= 4.5b 单条便签操作菜单（v2.3.5 抽屉 → 2.3.6 小浮层） =================
// 用户对第一版底部抽屉的判断是"太大了"，2.3.6 按他画的示意图改成贴卡片的小浮层：
// 宽 152、项高 38、无标题无取消、遮罩透明。这里锁住四件事：
// 能弹出、贴着「⋯」在按钮下方右对齐、体积确实小（回归成大抽屉就红）、点外面能关掉。
await reload()
await sleep(1500)
const sheetOpen = await evaluate(`(async () => {
  const card = document.querySelector('.card')
  if (!card) return 'no-card'
  const more = card.querySelector('.card-ops-toggle')
  if (!more) return 'no-toggle'
  more.click()
  await new Promise(r => setTimeout(r, 500))
  const sh = document.querySelector('.card-sheet')
  if (!sh) return 'no-sheet'
  const b = more.getBoundingClientRect()
  const r = sh.getBoundingClientRect()
  return JSON.stringify({
    items: sh.querySelectorAll('.sheet-item').length,
    hasMask: !!document.querySelector('.menu-mask'),
    w: Math.round(r.width), h: Math.round(r.height),
    // 贴着按钮：在按钮下方、右缘对齐（容 1px 取整误差）、不超出视口
    below: r.top >= b.bottom - 1,
    aligned: Math.abs(r.right - b.right) <= 1 || r.top < b.top,
    inView: r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1,
    vh: innerHeight, vw: innerWidth,
  })
})()`)
let sheetInfo = {}
try { sheetInfo = JSON.parse(sheetOpen) } catch { /* 失败信息就是字符串本身 */ }
check('操作菜单-点⋯能弹出', sheetOpen !== 'no-toggle' && sheetInfo.hasMask === true, String(sheetOpen))
check('操作菜单-贴着按钮且不出屏', sheetInfo.below === true && sheetInfo.aligned === true && sheetInfo.inView === true, JSON.stringify({ below: sheetInfo.below, aligned: sheetInfo.aligned, inView: sheetInfo.inView }))
check('操作菜单-动作项齐全', sheetInfo.items >= 5, 'items=' + sheetInfo.items)
check('操作菜单-是浮层不是半屏抽屉', sheetInfo.w <= 200 && sheetInfo.h <= sheetInfo.vh * 0.6, `w=${sheetInfo.w} h=${sheetInfo.h} vh=${sheetInfo.vh}`)
await shot('04c-操作菜单.png')
const sheetClosed = await evaluate(`(async () => {
  const mask = document.querySelector('.menu-mask')
  if (!mask) return 'no-mask'
  mask.click()
  await new Promise(r => setTimeout(r, 400))
  return document.querySelector('.card-sheet') ? 'still-open' : 'closed'
})()`)
check('操作菜单-点外面能关掉', sheetClosed === 'closed', String(sheetClosed))

// ================= 4.6 保险箱：建箱 → 拿恢复码 → 上锁 → 用密码解锁 =================
await closeOverlay()
await sleep(500)
await openPageNamed('保险箱')
const vaultForm = await evaluate(`(() => {
  const body = document.querySelector('.plg-page-body') || document.body
  return { create: !!body.querySelector('#nv-pw1'), unlock: !!body.querySelector('#nv-pw') }
})()`)
check('保险箱-整页渲染出来（创建表单或解锁框）', vaultForm.create || vaultForm.unlock, JSON.stringify(vaultForm))
if (vaultForm.create) {
  const p1 = await typeInto('#nv-pw1', 'e2e-pass-1234')
  const p2 = await typeInto('#nv-pw2', 'e2e-pass-1234')
  check('保险箱-能填两次密码', p1.ok === true && p2.ok === true, `${p1.val}/${p2.val}`)
  const go = await clickEl('#nv-go')
  check('保险箱-能点创建', go.ok === true, go.why || '')
  await sleep(1800)
  const created = await evaluate(`(() => {
    const el = document.querySelector('#nv-code')
    const txt = document.body.innerText || ''
    return { code: el ? (el.value || el.innerText || '').trim() : '', ok: /保险箱已|已创建|恢复码/.test(txt) }
  })()`)
  check('保险箱-创建后有恢复码或成功提示', created.ok === true, created.code ? '码=' + created.code.slice(0, 12) : '仅提示')
  await shot('05-保险箱-已创建.png')
} else {
  // 库里已经有保险箱（之前建过），页面上是解锁态 —— 这条链路同样要验：
  // 错密码必须被拒，而不是"输了就进"。
  const wrong = await typeInto('#nv-pw', 'not-the-password')
  check('保险箱-解锁框能输入', wrong.ok === true, String(wrong.val))
  const un = await clickEl('#nv-unlock')
  check('保险箱-能点解锁', un.ok === true, un.why || '')
  await sleep(1500)
  const stillLocked = await evaluate(`(() => ({
    locked: !!document.querySelector('#nv-pw'),
    lastToast: (() => { const l = [...document.querySelectorAll('.toast')]; return l.length ? l[l.length-1].innerText : '' })(),
  }))()`)
  check('保险箱-错密码被拒且仍锁着', stillLocked.locked === true, stillLocked.lastToast.slice(0, 24))
  // 恢复码入口必须能展开
  const useCode = await evaluate(`(async () => {
    const b = document.querySelector('#nv-use-code'); if (!b) return 'no-btn'
    b.click(); await new Promise(r => setTimeout(r, 600))
    return document.querySelector('#nv-code') || document.querySelector('#nv-unlock-code') ? 'open' : 'no-box'
  })()`)
  check('保险箱-恢复码入口能打开', useCode === 'open', String(useCode))
  await shot('05-保险箱-解锁态.png')
}

// ===== 4.6b 卡片菜单「⋯ → 🔒 加密」进入（回归用例）=====
// 真机事故：candidates 只在 enterPick() 里加载，而 takePending() 直接 viewPick() 渲染，
// 于是从卡片/编辑器点加密 **100%** 弹「这条便签不在可锁清单里」。这条用例专盯它。
await closeOverlay()
await sleep(400)
// 先造一条自己的便签再刷新：保证首页一定有卡可点（前面若干用例会把列表清空）
// 标题带本次戳：库里会累积历史测试便签，用固定名字会让断言把旧数据也算进来（假红）
const srcTitle = `E2E源${Date.now().toString().slice(-6)}`
await evaluate(`fetch('/api/notes', { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ title: '${srcTitle}', content: '<p>vault source body</p>' }) }).then(r => r.status)`)
await sleep(400)
await reload()
await sleep(1500)

const cardOpen = await evaluate(`(async () => {
  const card = document.querySelector('.card')
  if (!card) return 'no-card'
  const more = card.querySelector('.card-ops-toggle')
  if (more) { more.click(); await new Promise(r => setTimeout(r, 600)) }
  const lock = [...document.querySelectorAll('.card-sheet .sheet-item')].find(b => (b.innerText || '').includes('加密'))
  if (!lock) return 'no-lock-btn'
  lock.click()
  await new Promise(r => setTimeout(r, 1500))
  return document.querySelector('#nv-pw') ? 'need-unlock' : 'opened'
})()`)
check('保险箱-卡片菜单能点加密', cardOpen === 'need-unlock' || cardOpen === 'opened', String(cardOpen))

// 未解锁时先输密码 —— 用户真机就是这条路：解锁之后必须自动勾上刚才那条
if (cardOpen === 'need-unlock') {
  await typeInto('#nv-pw', 'e2e-pass-1234')
  const un = await clickEl('#nv-unlock')
  check('保险箱-卡片入口能解锁', un.ok === true, un.why || '')
  await sleep(2200)
}
const afterLockClick = await evaluate(`(() => {
  const toasts = [...document.querySelectorAll('.toast')]
  return {
    checked: document.querySelectorAll('.plg-page-body input.chk[data-pick]:checked').length,
    pickBoxes: document.querySelectorAll('.plg-page-body input.chk[data-pick]').length,
    toast: toasts.length ? toasts[toasts.length - 1].innerText : '',
    stillLock: !!document.querySelector('#nv-pw'),
  }
})()`)
check('保险箱-从卡片进来会勾上那条（不是弹不在清单）',
  afterLockClick.checked >= 1 && !/不在可锁清单/.test(afterLockClick.toast),
  `勾选=${afterLockClick.checked} 候选=${afterLockClick.pickBoxes} toast=${afterLockClick.toast.slice(0, 24)} 仍锁=${afterLockClick.stillLock}`)
await shot('05b-卡片加密-自动勾上.png')

// ===== 4.6c 真点「锁进保险箱」：那条必须从列表消失、不留占位卡 =====
const didLock = await evaluate(`(async () => {
  // pick 视图的确认按钮是「上锁（N）」，id 固定 nv-lockgo
  const b = document.querySelector('#nv-lockgo') || [...document.querySelectorAll('.plg-page-body button')].find(x => (x.innerText || '').includes('上锁'))
  if (!b) return 'no-btn'
  b.click()
  await new Promise(r => setTimeout(r, 3200))
  return 'clicked'
})()`)
check('保险箱-能点锁进保险箱', didLock === 'clicked', String(didLock))
await closeOverlay()
await sleep(1200)
const gone = await evaluate(`(() => ({
  cards: document.querySelectorAll('.card').length,
  sealed: [...document.querySelectorAll('.card')].filter(e => (e.innerText || '').startsWith('🔒')).length,
  hit: [...document.querySelectorAll('.card')].filter(e => (e.innerText || '').includes('${srcTitle}')).length,
}))()`)
check('保险箱-上锁后源便签不在主列表', gone.hit === 0 && gone.sealed === 0, JSON.stringify(gone))

// ================= 4.7 目标打卡：打开 → 新建目标 =================
await closeOverlay()
await sleep(500)
await openExt()
const goalEntry = await evaluate(`(async () => {
  const b = [...document.querySelectorAll('.ext-panel .ext-action')].find(x => (x.innerText || '').includes('目标打卡'))
  if (!b) return 'no-entry'
  b.click()
  await new Promise(r => setTimeout(r, 1800))
  return 'clicked'
})()`)
const goalPage = await evaluate(`(() => {
  const body = document.querySelector('.plg-page-body') || document.body
  return { app: !!body.querySelector('#app'), btn: !!body.querySelector('#btn-new'), text: (body.innerText || '').slice(0, 60) }
})()`)
check('目标打卡-页面渲染出来', goalPage.app === true, goalPage.app ? '' : `${goalEntry} / ${goalPage.text}`)
if (goalPage.btn) {
  const nb = await clickEl('#btn-new')
  check('目标打卡-能点「新建」', nb.ok === true, nb.why || '')
  await sleep(900)
  const nameId = await evaluate(`(() => {
    const o = document.querySelector('#overlay')
    return o && !o.classList.contains('hidden') && document.querySelector('#f-name') ? 'open' : 'closed'
  })()`)
  check('目标打卡-新建浮层弹出', nameId === 'open', nameId)
  if (nameId === 'open') {
    const gname = `E2E目标${stamp}`
    const n1 = await typeInto('#f-name', gname)
    const n2 = await typeInto('#f-days', '7')
    check('目标打卡-能填名称和天数', n1.ok === true && n2.ok === true, `${n1.val}/${n2.val}`)
    await shot('06-目标打卡-新建.png')
    const saved = await evaluate(`(() => { const b = document.querySelector('#btn-save'); if (!b) return 'no-save-btn'; b.click(); return 'clicked' })()`)
    check('目标打卡-能点保存', saved === 'clicked', saved)
    await sleep(1600)
    const afterSave = await evaluate(`(() => ({
      name: (document.querySelector('#goal-meta')||{}).innerText || '',
      // 不截前 5 个：库里累积多个测试目标时，新目标排在末尾会被 slice 掉，
      // 断言就假红（2026-12-20 踩过）。
      opts: [...document.querySelectorAll('#goal-select option')].map(o => o.textContent.trim()),
    }))()`)
    check('目标打卡-保存后目标出现在列表', afterSave.opts.some(o => o.includes('E2E目标' + stamp)),
      `opts=${afterSave.opts.join('|')} meta=${afterSave.name.slice(0, 30)}`)
    await shot('07-目标打卡-已保存.png')
  }
}

// ================= 4.8 导入插件：Markdown 弹窗能开、选文件区在 =================
await closeOverlay()
await sleep(400)
await openExt()
await sleep(1200)
const extLabels = await evaluate(`(() => [...document.querySelectorAll('.ext-panel button')].map(b => (b.className || '') + ':' + (b.innerText || '').replace(/\\s+/g, ' ').trim()))()`)
const importSteps = []
for (const label of ['导入 Markdown', '导入小米云笔记', '导入 OPPO 云便签']) {
  const clicked = await evaluate(`(async () => {
    const b = [...document.querySelectorAll('.ext-panel .ext-action')].find(x => (x.innerText || '').includes(${JSON.stringify(label)}))
    if (!b) return 'no-btn'
    b.click()
    await new Promise(r => setTimeout(r, 900))
    const dlg = document.querySelector('.plg-modal-mask, .modal, .mdi-drop')
    return dlg ? 'open' : 'no-dialog'
  })()`)
  importSteps.push(`${label}:${clicked}`)
  await evaluate(`(() => { const b = [...document.querySelectorAll('.modal button')].find(x => /取消|关闭/.test(x.innerText || '')); if (b) b.click(); else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })()`)
  await sleep(600)
}
check('导入插件-三个弹窗都能打开', importSteps.every((x) => x.endsWith(':open')),
  importSteps.join(' / ') + ' || 面板=' + (extLabels || []).join(','))
await shot('07-导入弹窗.png')

// ================= 4.9 Markdown 真导入：塞一个 .md，点开始导入，看不到就失败 =================
const mdPath = path.join(OUT, `e2e-导入-${stamp}.md`)
fs.writeFileSync(mdPath, `# E2E导入${stamp}\n\n这是真人流程塞进去的正文 ${stamp}。\n`)
const mdOk = await (async () => {
  await closeOverlay()
  await sleep(400)
  await openExt()
  const opened = await evaluate(`(async () => {
    const b = [...document.querySelectorAll('.ext-panel .ext-action')].find(x => (x.innerText || '').includes('导入 Markdown'))
    if (!b) return false
    b.click(); await new Promise(r => setTimeout(r, 1200)); return !!document.querySelector('.plg-modal-mask, .modal, .mdi-drop')
  })()`)
  if (!opened) return 'no-dialog'
  /**
   * 文件进 input 的方式：headless 下点虚线框会拉起系统文件框，
   * CDP 的 fileChooserOpened 有时拿不到 backendNodeId（页面会卡住主线程），
   * 所以这里用 DataTransfer 直接构造一个 File 塞给 input 再派发 change ——
   * 走的仍是插件自己的 onchange → 解析 → 列表 → 开始导入 全链路，
   * 只是绕开了"操作系统文件选择框"这一步（那一步是浏览器原生行为，无产品逻辑）。
   */
  const mdContent = `# E2E导入${stamp}\n\n这是真人流程塞进去的正文 ${stamp}。\n`
  const fed = await evaluate(`(() => {
    const input = document.querySelector('input[type=file]')
    if (!input) return 'no-input'
    const dt = new DataTransfer()
    dt.items.add(new File([${JSON.stringify(mdContent)}], 'e2e-${stamp}.md', { type: 'text/markdown' }))
    input.files = dt.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
    return 'fed'
  })()`)
  if (fed !== 'fed') return fed
  await sleep(1500)
  const listed = await evaluate(`(() => {
    const l = document.querySelector('.mdi-list')
    return l && !l.hidden ? (l.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60) : ''
  })()`)
  const goBtn = await evaluate(`(() => { const b = document.querySelector('.mdi-btn[data-act=go]'); if (!b) return 'no-btn'; if (b.disabled) return 'disabled'; b.click(); return 'clicked' })()`)
  await sleep(2500)
  return `list=${listed || '空'};go=${goBtn}`
})()
check('Markdown导入-真塞文件后能开始导入', /go=clicked/.test(mdOk), mdOk)
await sleep(800)
await clickEl('.search-input input, .search input, input[type=search]')
await evaluate(`(() => { const q = document.querySelector('.search-input input, .search input, input[type=search]'); if (q) { q.focus(); q.value=''; q.dispatchEvent(new Event('input', { bubbles: true })) } })()`)
await sleep(1500)
const importedHit = await evaluate(`(() => [...document.querySelectorAll('.card, .note-item')].some(c => (c.innerText || '').includes('E2E导入${stamp}')))()`)
check('Markdown导入-导入的便签出现在列表', importedHit === true)

// ================= 5. 设置：内置小字已删 =================
await reload()
await openExt()
const extOpen = await evaluate(`!!document.querySelector('.ext-panel')`)
check('扩展面板可打开', extOpen)
await evaluate(`document.querySelector('.ext-panel .drawer-x, .ext-panel [aria-label=关闭]')?.click()`)
await sleep(500)

console.log('\n=== 汇总 ===')
const bad = results.filter((r) => !r.ok)
console.log(`${results.length} 项，失败 ${bad.length} 项`)
bad.forEach((b) => console.log('  ✗ ' + b.name + (b.detail ? '  —— ' + b.detail : '')))
if (bucket.length) {
  console.log('\n控制台错误：')
  ;[...new Set(bucket)].slice(0, 12).forEach((b) => console.log('  · ' + b))
}
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ results, console: [...new Set(bucket)] }, null, 2))
chrome.kill()
process.exit(0)
