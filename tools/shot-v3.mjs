/**
 * 视觉 3.0 预览截图（v2.2.5）
 * ------------------------------------------------------------------
 * 和 shot.mjs 的区别：只在渲染后注入两个"样例状态"再截图 —— 置顶胶囊 + 带图缩略图，
 * 因为本地测试库里没有这两类便签，而它们恰好是这次布局改动最大的两处。
 * 注入只在浏览器端改 DOM，不写库、不影响数据。
 *
 * 用法：BASE=http://127.0.0.1:3000/ node tools/shot-v3.mjs <输出目录>
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const OUT = process.argv[2] || 'UI-预览/v3-截图'
const BASE = process.env.BASE || 'http://127.0.0.1:3000/'
const PORT = 9334
fs.mkdirSync(OUT, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn('/usr/local/bin/chromium', [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--disable-dev-shm-usage',
  '--user-data-dir=/tmp/mp-shot-v3/profile',
  'about:blank',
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
function send(method, params = {}) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
}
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
async function device(width, height, mobile = true) {
  await send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 2, mobile, screenWidth: width, screenHeight: height,
  })
}
async function goto(url) {
  await send('Page.navigate', { url })
  await sleep(2000)
}

/** 注入样例状态：第 1 张卡加置顶胶囊，第 2 张卡加 76px 缩略图 */
const INJECT = `(() => {
  const cards = document.querySelectorAll('.card');
  if (!cards.length) return 'no-card';
  const a = cards[0];
  a.classList.add('pinned');
  const head = a.querySelector('.card-head');
  if (head && !head.querySelector('.card-pill')) {
    const p = document.createElement('span');
    p.className = 'card-pill pin';
    p.textContent = '置顶';
    head.appendChild(p);
  }
  const b = cards[1];
  if (b && !b.querySelector('.card-thumb')) {
    b.classList.add('has-media');
    const d = document.createElement('div');
    d.className = 'card-thumb';
    d.innerHTML = '<div style="width:100%;height:100%;background:linear-gradient(135deg,#cfe3ff,#e8d9ff)"></div>'
      + '<span class="card-thumb-more">+3</span>';
    b.querySelector('.card-main').appendChild(d);
  }
  return cards.length;
})()`

await send('Page.enable')
await send('Runtime.enable')

await device(390, 844)
await goto(BASE)
console.log('  卡片数：', await evaluate(INJECT))
await sleep(400)
await shot('v3-01-列表-亮色.png')

// 暗色：写偏好后重新加载（运行时靠 data-scheme + JS 写进行内的 41 个 token，
// 直接改 html 属性没用）
await evaluate(`localStorage.setItem('memopad.themeMode','dark')`)
await goto(BASE)
await evaluate(INJECT)
await sleep(500)
await shot('v3-02-列表-暗色.png')
await evaluate(`localStorage.setItem('memopad.themeMode','light')`)

// 桌面 4 列
await device(1440, 900, false)
await goto(BASE)
await evaluate(INJECT)
// 无头 chromium 被判定为 hover:none，会让所有卡片的操作行都常显；这里压掉，还原桌面观感
await evaluate(`(() => {
  const s = document.createElement('style');
  s.textContent = '.card-actions{opacity:0!important}.card:hover .card-actions{opacity:1!important}';
  document.head.appendChild(s);
})()`)
await sleep(500)
await shot('v3-03-列表-桌面.png')

ws.close()
chrome.kill('SIGKILL')
console.log('完成')
