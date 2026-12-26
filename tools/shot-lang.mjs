/**
 * 英文界面截图（v2.3.0）
 * 用法：node tools/shot-lang.mjs [en|zh-CN]
 * 先登录（多用户已开），再切语言，抓首页 / 设置面板 / 登录页三张。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
const LANG = process.argv[2] || 'en'
const OUT = 'UI-预览/audit'
const BASE = 'http://127.0.0.1:3000/'
const PORT = 9346
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const chrome = spawn('/usr/local/bin/chromium', ['--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox',
  '--disable-gpu', '--hide-scrollbars', '--disable-dev-shm-usage', '--user-data-dir=/tmp/mp-lang/profile', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe'] })
chrome.stderr.on('data', () => {})
let url = null
for (let i = 0; i < 60; i++) {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/json/list`); const p = (await r.json()).find((t) => t.type === 'page'); if (p?.webSocketDebuggerUrl) { url = p.webSocketDebuggerUrl; break } } catch {}
  await sleep(250)
}
const ws = new WebSocket(url)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
let seq = 0; const pend = new Map()
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { const { resolve, reject } = pend.get(m.id); pend.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result) } }
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pend.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
const ev = async (e) => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return r.result?.value }
const shot = async (n) => { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`${OUT}/${n}`, Buffer.from(r.data, 'base64')); console.log('  ✓', n) }
const click = async (sel) => {
  const b = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;const r=el.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
  if (!b) return false
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: b.x, y: b.y, button: 'left', clickCount: 1 })
  return true
}
await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 })

// 未登录态先截一张登录页（英文）
await send('Page.navigate', { url: BASE }); await sleep(2200)
await ev(`localStorage.removeItem('mp_session');localStorage.setItem('memopad.lang',${JSON.stringify(LANG)})`)
await send('Page.navigate', { url: BASE }); await sleep(2400)
await ev(`document.cookie='mp_session=; path=/; max-age=0'`)
await send('Page.navigate', { url: BASE }); await sleep(2400)
if (await ev(`!!document.querySelector('.auth-card')`)) await shot(LANG === 'en' ? '30-登录页-英文.png' : '30-登录页-中文.png')

// 登录
await ev(`(()=>{const set=(el,v)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}))};const ins=[...document.querySelectorAll('.auth-card input')];if(ins.length<2)return 0;set(ins[0],'qi');set(ins[1],'memopad2026');document.querySelector('.auth-submit').click();return 1})()`)
await sleep(2600)
await shot(LANG === 'en' ? '31-首页-英文.png' : '31-首页-中文.png')

// 设置面板
await click('.topbar-right .icon-btn:last-of-type')
await sleep(900)
// 兜底：直接找带 settings 的按钮
if (!(await ev(`!!document.querySelector('.settings-panel,.sp-root,.settings-sheet')`))) {
  await ev(`[...document.querySelectorAll('.topbar-right .icon-btn')].pop()?.click()`)
  await sleep(900)
}
await shot(LANG === 'en' ? '32-设置-英文.png' : '32-设置-中文.png')
console.log('body text sample:', (await ev(`document.body.innerText`)).slice(0, 160).replace(/\n/g, ' / '))
chrome.kill(); process.exit(0)
