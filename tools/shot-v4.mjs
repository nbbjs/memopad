/**
 * 2.2.6 改动截图
 * ------------------------------------------------------------------
 * 依次截：首页（无页签、无＋）→ 扩展面板（归档/回收站入口）→ 归档视图（返回条）
 *        → 设置抽屉（分组卡）→ 暗色设置抽屉
 * 用法：BASE=http://127.0.0.1:3000/ node tools/shot-v4.mjs <输出目录>
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const OUT = process.argv[2] || 'UI-预览/v4-截图'
const BASE = process.env.BASE || 'http://127.0.0.1:3000/'
const PORT = 9335
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn('/usr/local/bin/chromium', [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu',
  '--hide-scrollbars', '--disable-dev-shm-usage', '--user-data-dir=/tmp/mp-shot-v4/profile', 'about:blank',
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
async function goto(url) { await send('Page.navigate', { url }); await sleep(2200) }

await send('Page.enable')
await send('Runtime.enable')
await device(390, 844)

await goto(BASE)
// 截图固定中文：无头浏览器的 navigator.language 是 en-US，不指定会截出英文界面
await evaluate(`localStorage.setItem('memopad.lang','zh')`)
await goto(BASE)
await shot('v4-01-首页.png')

// 扩展面板
console.log('  ext 按钮：', await evaluate(`!!document.querySelector('.ext-btn')`))
await evaluate(`document.querySelector('.ext-btn')?.click()`)
await sleep(700)
await shot('v4-02-扩展面板.png')

// 进归档
await evaluate(`(() => {
  const b = [...document.querySelectorAll('.ext-page')].find(x => x.textContent.includes('归档'));
  b && b.click(); return !!b;
})()`)
await sleep(1200)
await shot('v4-03-归档视图.png')

// 回全部
await evaluate(`document.querySelector('.view-pill')?.click()`)
await sleep(900)
await shot('v4-04-回到全部.png')

// 设置抽屉
await evaluate(`document.querySelectorAll('.topbar-right .icon-btn')[document.querySelectorAll('.topbar-right .icon-btn').length - 1].click()`)
await sleep(900)
await shot('v4-05-设置分组-亮色.png')

// 抽屉滚到中部，看多个分组的层次
await evaluate(`document.querySelector('.drawer').scrollTop = 520`)
await sleep(400)
await shot('v4-06-设置分组-滚动.png')

// 暗色
await evaluate(`localStorage.setItem('memopad.themeMode','dark')`)
await sleep(200)
await goto(BASE)
await evaluate(`document.querySelectorAll('.topbar-right .icon-btn')[document.querySelectorAll('.topbar-right .icon-btn').length - 1].click()`)
await sleep(900)
await shot('v4-07-设置分组-暗色.png')
await evaluate(`localStorage.setItem('memopad.themeMode','light')`)
await sleep(200)
await goto(BASE)
await shot('v4-08-首页-暗色.png')

ws.close()
chrome.kill('SIGKILL')
console.log('完成')
