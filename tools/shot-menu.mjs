/**
 * 2.3.6 预览截图：卡片「⋯」小浮层（手机 390 / 桌面 1280）
 * 用法：BASE=http://127.0.0.1:3000/ node tools/shot-menu.mjs UI-预览/菜单-截图
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const OUT = process.argv[2] || 'UI-预览/菜单-截图'
const BASE = process.env.BASE || 'http://127.0.0.1:3000/'
const PORT = 9339
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const chrome = spawn('/usr/local/bin/chromium', [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu',
  '--hide-scrollbars', '--disable-dev-shm-usage', '--user-data-dir=/tmp/mp-shot-menu/profile', 'about:blank',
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
    const { resolve, reject } = pending.get(msg.id); pending.delete(msg.id)
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
  }
}
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq; pending.set(id, { resolve, reject })
  ws.send(JSON.stringify({ id, method, params }))
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('timeout ' + method)) } }, 8000)
})
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' | ' + expression.slice(0, 120))
  return r.result?.value
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64'))
  console.log('  ✓', path.join(OUT, name))
}
async function goto(url) { await send('Page.navigate', { url }); await sleep(2800) }
async function tap(x, y) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  }
}

await send('Page.enable'); await send('Runtime.enable')
const setVp = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: w < 700, screenWidth: w, screenHeight: h })
await setVp(390, 844)
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })

await goto(BASE)
await evaluate(`localStorage.setItem('memopad.lang','zh-CN')`)
await goto(BASE)
if (await evaluate(`!!document.querySelector('.auth-card')`)) {
  console.log('  登录中…')
  await evaluate(`(()=>{const set=(el,v)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}))};const i=document.querySelectorAll('.auth-card input');set(i[0],${JSON.stringify(process.env.MP_USER || 'qi')});set(i[1],${JSON.stringify(process.env.MP_PASS || 'memopad2026')});(document.querySelector('.auth-card button[type=submit]')||document.querySelector('.auth-submit')).click();return 1})()`)
  await sleep(3000)
  await goto(BASE)
}
await sleep(1200)
await shot('M1-手机-收起态.png')

const box = await evaluate(`(()=>{const bs=[...document.querySelectorAll('.card-ops-toggle')];const b=bs[Math.min(1,bs.length-1)];if(!b)return null;const r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),w:Math.round(r.width),h:Math.round(r.height)}})()`)
if (!box) { console.log('  没有 ⋯'); chrome.kill(); process.exit(0) }
await tap(box.x, box.y); await sleep(700)
console.log('  菜单:', await evaluate(`(()=>{const m=document.querySelector('.card-menu');if(!m)return 'none';const r=m.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height),top:Math.round(r.top),left:Math.round(r.left)}})()`))
await shot('M2-手机-浮层打开.png')

// 把一个「⋯」滚到视口下半部分：菜单放下方会出屏，必须翻到按钮上方
await evaluate(`document.querySelector('.menu-mask')?.click()`)
await sleep(300)
const scrollInfo = await evaluate(`(()=>{
  const cand=[...document.querySelectorAll('main,.board,.list,.feed,.cards,.main')]
    .filter(el=>el.scrollHeight>el.clientHeight+80)
  const sc=cand[0]||document.scrollingElement
  sc.scrollTop = Math.round(sc.scrollHeight*0.35)
  return {sel: cand[0] ? (cand[0].className||cand[0].tagName) : 'document', h: sc.scrollHeight}
})()`)
await sleep(700)
const low = await evaluate(`(()=>{
  const b=[...document.querySelectorAll('.card-ops-toggle')].map(x=>x.getBoundingClientRect())
    .filter(r=>r.top>innerHeight*0.55&&r.bottom<innerHeight-60).pop()
  if(!b)return null
  return {x:Math.round(b.left+b.width/2),y:Math.round(b.top+b.height/2),top:Math.round(b.top),bottom:Math.round(b.bottom)}
})()`)
console.log('  滚动容器:', JSON.stringify(scrollInfo), '低处按钮:', JSON.stringify(low))
if (low) {
  await tap(low.x, low.y); await sleep(700)
  const flip = await evaluate(`(()=>{const m=document.querySelector('.card-menu');if(!m)return 'none';const r=m.getBoundingClientRect();return {top:Math.round(r.top),bottom:Math.round(r.bottom),vh:innerHeight,inside:r.top>=0&&r.bottom<=innerHeight+1}})()`)
  console.log('  低处菜单:', JSON.stringify(flip))
  await shot('M3-手机-低处翻到上方.png')
  console.log(flip !== 'none' && flip.bottom <= low.top ? '  ✓ 确认翻到按钮上方' : '  ! 未翻到上方')
} else console.log('  没找到低处按钮')

// 桌面
await evaluate(`document.querySelector('.menu-mask')?.click()`)
await sleep(300)
await setVp(1280, 860)
await goto(BASE)
await sleep(1500)
const d = await evaluate(`(()=>{const b=document.querySelector('.card-ops-toggle');if(!b)return null;const r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`)
if (d) {
  await tap(d.x, d.y); await sleep(700)
  await shot('M4-桌面-浮层.png')
  console.log('  桌面菜单:', await evaluate(`(()=>{const m=document.querySelector('.card-menu');if(!m)return 'none';const r=m.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height)}})()`))
} else console.log('  桌面没有 ⋯')
chrome.kill()
process.exit(0)
