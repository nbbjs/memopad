/**
 * 编辑器内插件入口巡检（v2.3.0）
 * ------------------------------------------------------------------
 * 扩展面板覆盖不到的两类入口：
 *   api.ui.addToolbarButton  → 编辑器工具栏按钮（timestamp 的「插入当前时间」）
 *   api.ui.addMenuCommand    → 工具栏「⋯」菜单（timestamp 三条、hitokoto 一条）
 * 这里真的点按钮、比对正文变化；菜单只验证条目存在（hitokoto 要联网，不该在这里判死）。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const OUT = process.argv[2] || 'UI-预览/audit'
const BASE = process.env.BASE || 'http://127.0.0.1:3000/'
const PORT = 9343
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn('/usr/local/bin/chromium', [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu',
  '--hide-scrollbars', '--disable-dev-shm-usage', '--user-data-dir=/tmp/mp-audit3/profile', 'about:blank',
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
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) { const { resolve, reject } = pending.get(m.id); pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); return }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') bucket.push('console: ' + m.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 150))
  if (m.method === 'Runtime.exceptionThrown') bucket.push('exception: ' + (m.params.exceptionDetails.exception?.description || '').split('\n')[0].slice(0, 150))
}
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
async function evaluate(e) { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result?.value }
async function shot(n) { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, n), Buffer.from(r.data, 'base64')) }
async function click(sel, nth = 0) {
  const b = await evaluate(`(()=>{const el=document.querySelectorAll(${JSON.stringify(sel)})[${nth}];if(!el)return null;const r=el.getBoundingClientRect();if(r.width<4)return{zero:1};return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
  if (!b || b.zero) return false
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: b.x, y: b.y, button: 'left', clickCount: 1 })
  return true
}

await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 })
await send('Page.navigate', { url: BASE }); await sleep(2400)
await evaluate(`localStorage.setItem('memopad.lang','zh')`)
await send('Page.navigate', { url: BASE }); await sleep(2600)

bucket = []
// 打开第一条便签
const opened = await click('.card', 0)
await sleep(1500)
const before = await evaluate(`(document.querySelector('.ProseMirror')||{}).innerText || ''`)

// 1) 工具栏按钮：title/文案含"插入当前时间"
const btnFound = await evaluate(`(() => {
  const btns = [...document.querySelectorAll('.editor-toolbar button, .toolbar button, button')];
  const hit = btns.find(b => /插入当前时间/.test(b.title || '') || /插入当前时间/.test(b.innerText || ''));
  if (!hit) return null;
  hit.setAttribute('data-audit-hit','1');
  // 手机端工具栏是横向滚动条，按钮可能在可视区外 —— 先滚进来再点，否则点的是屏幕外坐标
  hit.scrollIntoView({ inline: 'center', block: 'nearest' });
  return hit.title || hit.innerText;
})()`)
let after = before
if (btnFound) {
  await click('[data-audit-hit="1"]')
  await sleep(1200)
  after = await evaluate(`(document.querySelector('.ProseMirror')||{}).innerText || ''`)
}
await shot('12-编辑器-时间按钮.png')

// 2) 菜单命令：打开工具栏「⋯」
const menuOpened = await evaluate(`(() => {
  const btns = [...document.querySelectorAll('.editor-toolbar button, .toolbar button, button')];
  // 插件菜单命令挂在工具栏最右的「插入 ▾」里（.insert-btn），不是「⋯」
  const hit = document.querySelector('.insert-btn') ||
    btns.find(b => /插入/.test(b.innerText || '') || /更多|⋯/.test(b.title || ''));
  if (!hit) return false; hit.scrollIntoView({ inline: 'center' }); hit.click(); return true;
})()`)
await sleep(700)
const menuItems = await evaluate(`[...document.querySelectorAll('.menu button, [role="menu"] button, .menu-item, .insert-menu button')].map(b => (b.innerText||'').trim()).filter(Boolean)`)
await shot('13-编辑器-更多菜单.png')

console.log('\n=== 编辑器内插件入口 ===')
console.log('便签打开:', opened ? '✓' : '✗')
console.log('工具栏「插入当前时间」:', btnFound ? '✓ 找到' : '✗ 没找到')
console.log('  插入前', before.length, '字 → 插入后', after.length, '字', after !== before ? '✓ 内容有变化' : '✗ 无变化')
console.log('  added:', JSON.stringify(after.slice(before.length)).slice(0, 80))
console.log('更多菜单:', menuOpened ? '已打开' : '没找到按钮')
console.log('  菜单条目:', menuItems.length ? menuItems.join(' | ').slice(0, 200) : '（空）')
if (bucket.length) { console.log('控制台错误:'); bucket.forEach((e) => console.log('  · ' + e)) } else console.log('控制台错误: 0')
chrome.kill(); process.exit(0)
