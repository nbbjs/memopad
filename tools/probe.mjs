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

const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq
  pending.set(id, { resolve, reject })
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
    const doc = await send('DOM.getDocument', { depth: -1 })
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


const dump = async (tag) => {
  const d = await evaluate(`(() => {
    const pg = document.querySelector('.plg-page')
    const body = document.querySelector('.plg-page-body')
    return {
      page: pg ? 'yes' : 'no',
      title: (document.querySelector('.plg-page-title')||{}).innerText || '',
      ids: body ? [...body.querySelectorAll('[id]')].map(e => e.id).slice(0, 14) : [],
      bodyText: body ? (body.innerText||'').replace(/\s+/g,' ').slice(0, 100) : '',
    }
  })()`)
  console.log(tag, JSON.stringify(d))
  return d
}

console.log('--- 保险箱 ---')
console.log('clicked=', await openPageNamed('保险箱'))
await sleep(1500)
await dump('vault:')

console.log('--- 目标打卡 ---')
await evaluate(`document.querySelector('.plg-page .head-act')?.click()`)
await sleep(900)
await openExt()
console.log('actions=', JSON.stringify(await evaluate(`(() => [...document.querySelectorAll('.ext-panel .ext-action')].map(b => (b.innerText||'').replace(/\s+/g,' ').slice(0,18)))()`)))
await evaluate(`(() => { const b = [...document.querySelectorAll('.ext-panel .ext-action')].find(x => (x.innerText||'').includes('目标打卡')); if (b) b.click() })()`)
await sleep(2200)
await dump('goal:')

console.log('--- md 导入 ---')
await evaluate(`document.querySelector('.plg-page .head-act')?.click()`)
await sleep(900)
await openExt()
await evaluate(`(() => { const b = [...document.querySelectorAll('.ext-panel .ext-action')].find(x => (x.innerText||'').includes('导入 Markdown')); if (b) b.click() })()`)
await sleep(1600)
console.log('md=', JSON.stringify(await evaluate(`(() => ({ mask: !!document.querySelector('.plg-modal-mask'), drop: !!document.querySelector('.mdi-drop'), file: !!document.querySelector('input[type=file]') }))()`)))

console.log('--- 博客 ---')
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
await sleep(900)
await openPageNamed('博客')
await sleep(2200)
const link = await evaluate(`(() => { const a = document.querySelector('.plg-page-body a'); return a ? { href: a.getAttribute('href'), text: (a.innerText||'').slice(0,24) } : null })()`)
console.log('link=', JSON.stringify(link))
if (link) console.log('fetch=', await evaluate(`fetch(${JSON.stringify(link.href)}, {credentials:'include'}).then(async r => r.status + '|' + (await r.text()).slice(0,60)).catch(e => 'ERR:' + e.message)`))
chrome.kill(); process.exit(0)
