/**
 * 2.2.7.1 验证截图：单行/多行/超长无标题便签的卡片排版
 * 用法：BASE=http://127.0.0.1:3000/ node tools/shot-v7.mjs <输出目录>
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const OUT = process.argv[2] || 'UI-预览/v7-截图'
const BASE = process.env.BASE || 'http://127.0.0.1:3000/'
const PORT = 9338
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn('/usr/local/bin/chromium', [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu',
  '--hide-scrollbars', '--disable-dev-shm-usage', '--user-data-dir=/tmp/mp-shot-v7/profile', 'about:blank',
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
async function tap(x, y) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  }
}
async function goto(url) { await send('Page.navigate', { url }); await sleep(2600) }

await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', {
  width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844,
})
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })

await goto(BASE)
await evaluate(`localStorage.setItem('memopad.lang','zh')`)
await goto(BASE)
await shot('v7-01-首页-三种无标题便签.png')

// 两张测量：正文区和 footer 区各点一次（footer 以前整行拦点击，点了没反应）
const boxes = await evaluate(`[...document.querySelectorAll('.card')].slice(0,2).map(c=>{
  const r = c.getBoundingClientRect()
  return { x: Math.round(r.left + r.width/2), body: Math.round(r.top + 34), foot: Math.round(r.bottom - 16) }
})`)
for (let i = 0; i < boxes.length; i++) {
  const b = boxes[i]
  await tap(b.x, b.body)
  await sleep(900)
  console.log(`  卡${i + 1} 点正文区 → 编辑器`, await evaluate(`!!document.querySelector('.editor-panel')`))
  await shot(`v7-02-点开卡片${i + 1}.png`)
  await evaluate(`[...document.querySelectorAll('.editor-head .ed-act')].pop()?.click()`)
  await sleep(800)
  await tap(b.x, b.foot)
  await sleep(900)
  console.log(`  卡${i + 1} 点时间行 → 编辑器`, await evaluate(`!!document.querySelector('.editor-panel')`))
  await evaluate(`[...document.querySelectorAll('.editor-head .ed-act')].pop()?.click()`)
  await sleep(800)
}

ws.close()
chrome.kill('SIGKILL')
console.log('完成')
