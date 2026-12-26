/**
 * UI 预览截图（v2.2.3）
 * 用 chromium --headless + CDP 直接驱动，不依赖 playwright：
 * 手机视口 390×844，依次截：列表 / 插件扩展面板 / 设置抽屉 / 编辑页 / 插入菜单 / 桌面列表。
 * 用法：node tools/shot.mjs <输出目录>
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const OUT = process.argv[2] || 'UI-P223-截图'
const BASE = process.env.BASE || 'http://127.0.0.1:3080/'
const PORT = 9333
fs.mkdirSync(OUT, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn('/usr/local/bin/chromium', [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  '--no-sandbox',
  '--disable-gpu',
  '--hide-scrollbars',
  '--disable-dev-shm-usage',
  '--user-data-dir=/tmp/mp-shot/profile',
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] })
chrome.stderr.on('data', () => {})

async function wsUrl() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`)
      const list = await r.json()
      const page = list.find((t) => t.type === 'page')
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl
    } catch { /* 还没起来 */ }
    await sleep(250)
  }
  throw new Error('chromium 没起来')
}

const url = await wsUrl()
const ws = new WebSocket(url)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })

let seq = 0
const pending = new Map()
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
  }
}
function send(method, params = {}) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
}

async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''))
  return r.result?.value
}

async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  const file = path.join(OUT, name)
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'))
  console.log('  ✓', file)
}

async function device(width, height, mobile = true) {
  await send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 2, mobile,
    screenWidth: width, screenHeight: height,
  })
}

async function goto(url) {
  await send('Page.navigate', { url })
  await sleep(1800)
}

await send('Page.enable')
await send('Runtime.enable')

console.log('【手机】')
await device(390, 844)
await goto(BASE)
await sleep(1200)
await shot('p223-01-列表-手机.png')

// 顶栏有没有「扩展」入口（插件装上了才会出现）
const hasExt = await evaluate(`!!document.querySelector('.ext-btn')`)
console.log('  扩展按钮存在：', hasExt)

if (hasExt) {
  await evaluate(`document.querySelector('.ext-btn').click()`)
  await sleep(700)
  await shot('p223-02-插件扩展面板-手机.png')
  await evaluate(`document.querySelector('.ext-panel .icon-btn')?.click()`)
  await sleep(500)
}

// 设置抽屉
await evaluate(`document.querySelectorAll('.topbar-right .icon-btn')[document.querySelectorAll('.topbar-right .icon-btn').length - 1].click()`)
await sleep(800)
await shot('p223-03-设置抽屉-手机.png')
await evaluate(`document.querySelector('.drawer-x')?.click()`)
await sleep(500)

// 编辑页：点第一张卡
await evaluate(`document.querySelector('.card')?.click()`)
await sleep(900)
await shot('p223-04-编辑页-手机.png')

// 插入菜单（验证不再被工具栏裁掉）
await evaluate(`document.querySelector('.insert-btn')?.click()`)
await sleep(600)
await shot('p223-05-插入菜单展开-手机.png')

console.log('【桌面】')
await device(1440, 900, false)
// 重新导航而不是"点关闭"：编辑页/手动复制弹窗残留会盖住列表
await goto(BASE)
await sleep(600)
await shot('p223-06-列表-桌面.png')

ws.close()
chrome.kill('SIGKILL')
console.log('完成')
