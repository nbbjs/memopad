/**
 * 登录页三态截图（v2.3.0）
 * 用法：node tools/shot-auth.mjs
 * 前提：服务在 3000，且 multiUser 已开、库里还没有账号（首次建号态）
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const OUT = 'UI-预览/audit'
const BASE = process.env.BASE || 'http://127.0.0.1:3000/'
const PORT = 9344
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn('/usr/local/bin/chromium', [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu',
  '--hide-scrollbars', '--disable-dev-shm-usage', '--user-data-dir=/tmp/mp-auth/profile', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] })
chrome.stderr.on('data', () => {})

async function wsUrl() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`)
      const p = (await r.json()).find((t) => t.type === 'page')
      if (p?.webSocketDebuggerUrl) return p.webSocketDebuggerUrl
    } catch { /* 等 */ }
    await sleep(250)
  }
  throw new Error('chromium 没起来')
}
const ws = new WebSocket(await wsUrl())
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
let seq = 0
const pending = new Map()
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) { const { resolve, reject } = pending.get(m.id); pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result) }
}
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
async function evaluate(e) { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return r.result?.value }
async function shot(n) { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, n), Buffer.from(r.data, 'base64')); console.log('  ✓', n) }
async function click(sel) {
  const b = await evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const r=el.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
  if (!b) return false
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: b.x, y: b.y, button: 'left', clickCount: 1 })
  return true
}

await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 })
await send('Page.navigate', { url: BASE }); await sleep(2200)
await evaluate(`localStorage.setItem('memopad.lang','zh')`)
await send('Page.navigate', { url: BASE }); await sleep(2600)
await shot('20-登录页-首次建号.png')

// 建管理员（走服务端，浏览器侧随后会变成"登录"态）
const r = await fetch(`${BASE.replace(/\/$/, '')}/api/auth/bootstrap`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'qi', password: 'memopad2026' }),
})
console.log('bootstrap:', r.status, (await r.text()).slice(0, 80))

await send('Page.navigate', { url: BASE }); await sleep(2600)
await evaluate(`localStorage.setItem('memopad.lang','zh')`)
await send('Page.reload'); await sleep(2600)
await shot('21-登录页-登录.png')

// 切到注册页签（第二个 auth-tabs button）
await evaluate(`document.querySelectorAll('.auth-tabs button')[1]?.click()`)
await sleep(600)
await shot('22-登录页-注册.png')

chrome.kill(); process.exit(0)
