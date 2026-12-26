/**
 * 2.2.7 验证截图
 * ------------------------------------------------------------------
 * 依次截：首页（含无标题便签的抬头）→ 卡片「⋯」菜单（插件加的加密项）
 *        → 编辑器工具栏（加密按钮）→ 设置页插件区（按钮统一）
 * 用法：BASE=http://127.0.0.1:3000/ node tools/shot-v6.mjs <输出目录>
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const OUT = process.argv[2] || 'UI-预览/v6-截图'
const BASE = process.env.BASE || 'http://127.0.0.1:3000/'
const PORT = 9336
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn('/usr/local/bin/chromium', [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu',
  '--hide-scrollbars', '--disable-dev-shm-usage', '--user-data-dir=/tmp/mp-shot-v6/profile', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] })
chrome.stderr.on('data', () => {})

async function wsUrl() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`)
      const page = (await r.json()).find((t) => t.type === 'page')
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl
    } catch { /* 还没起来 */ }
    await sleep(250)
  }
  throw new Error('chromium 没起来')
}

const ws = new WebSocket(await wsUrl())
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
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq
  pending.set(id, { resolve, reject })
  ws.send(JSON.stringify({ id, method, params }))
})
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
  return r.result?.value
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64'))
  console.log('  ✓', path.join(OUT, name))
}
const device = (w, h, mobile = true) => send('Emulation.setDeviceMetricsOverride', {
  width: w, height: h, deviceScaleFactor: 2, mobile, screenWidth: w, screenHeight: h,
})
async function goto(url) { await send('Page.navigate', { url }); await sleep(2400) }

await send('Page.enable')
await send('Runtime.enable')
await device(390, 844)

await goto(BASE)
await evaluate(`localStorage.setItem('memopad.lang','zh')`)
await goto(BASE)
await shot('v6-01-首页-无标题便签.png')

// 设置页插件区：必须在没进过编辑器时点（全屏编辑器会盖住顶栏）
await evaluate(`[...document.querySelectorAll('.topbar .icon-btn')].pop()?.click()`)
await sleep(900)
await evaluate(`(() => { const d = document.querySelector('.drawer'); if (d) d.scrollTop = d.scrollHeight })()`)
await sleep(900)
await shot('v6-04-设置-插件区.png')
await evaluate(`document.querySelector('.drawer-x')?.click()`)
await sleep(700)

// 展开第一张卡的 ⋯ 菜单
await evaluate(`document.querySelector('.card-ops-toggle')?.click()`)
await sleep(500)
await shot('v6-02-卡片菜单.png')
const menuItems = await evaluate(`[...document.querySelectorAll('.card-actions .mini')].slice(0,6).map(b=>b.textContent).join(' | ')`)
console.log('  卡片菜单项：', menuItems)

// 打开第一张便签 → 编辑器工具栏
await evaluate(`document.querySelector('.card-main')?.click()`)
await sleep(1500)
await shot('v6-03-编辑器工具栏.png')
const toolbar = await evaluate(`[...document.querySelectorAll('.editor-toolbar .tool-btn')].map(b=>b.getAttribute('title')||b.textContent).join(' | ')`)
console.log('  工具栏按钮：', toolbar)

ws.close()
chrome.kill('SIGKILL')
console.log('完成')
