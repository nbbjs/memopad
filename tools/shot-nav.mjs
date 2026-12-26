/**
 * 网页导航插件 v2.0.0 预览截图（手机 390 / 桌面 1280）
 * 用法：BASE=http://127.0.0.1:3000/ node tools/shot-nav.mjs UI-预览/导航-截图
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const OUT = process.argv[2] || 'UI-预览/导航-截图'
const BASE = process.env.BASE || 'http://127.0.0.1:3000/'
const PORT = 9341
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn('/usr/local/bin/chromium', [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu',
  '--hide-scrollbars', '--disable-dev-shm-usage', '--user-data-dir=/tmp/mp-shot-nav/profile', 'about:blank',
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
async function goto(url) { await send('Page.navigate', { url }); await sleep(2600) }
async function tap(x, y) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  }
}
const setVp = (w, h) => send('Emulation.setDeviceMetricsOverride', {
  width: w, height: h, deviceScaleFactor: 2, mobile: w < 700, screenWidth: w, screenHeight: h,
})

await send('Page.enable'); await send('Runtime.enable')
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

// 造几条书签（已有的跳过）
const seeded = await evaluate(`(async()=>{
  const list = await (await fetch('/api/notes?type=bookmark&limit=200',{credentials:'same-origin'})).json()
  const have = new Set((list.notes||list||[]).map(n=>n.title))
  const want = [
    ['飞牛论坛','https://club.fnnas.com','常用'],
    ['GitHub','https://github.com','常用'],
    ['哔哩哔哩','https://www.bilibili.com','娱乐'],
    ['MDN 文档','https://developer.mozilla.org','学习'],
    ['Tailwind CSS','https://tailwindcss.com','学习'],
    ['Vercel','https://vercel.com','工作'],
  ]
  let n=0
  for (const [t,u,g] of want) {
    if (have.has(t)) continue
    await fetch('/api/notes',{method:'POST',credentials:'same-origin',
      headers:{'content-type':'application/json'},
      body:JSON.stringify({title:t,type:'bookmark',meta:{url:u,group:g},
        content:'<p><a href="'+u+'" target="_blank" rel="noopener noreferrer">'+u+'</a></p>'})})
    n++
  }
  return n
})()`)
console.log('  新建书签:', seeded)

// 打开扩展面板 → 导航
async function openNav() {
  await goto(BASE)
  await sleep(800)
  const ext = await evaluate(`(()=>{const b=document.querySelector('.ext-btn')||[...document.querySelectorAll('button')].find(x=>/扩展|插件|ext/i.test(x.textContent||x.getAttribute('aria-label')||''));if(!b)return null;const r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`)
  if (!ext) throw new Error('找不到扩展按钮')
  await tap(ext.x, ext.y); await sleep(600)
  const page = await evaluate(`(()=>{const b=[...document.querySelectorAll('.ext-page')].find(x=>/导航/.test(x.textContent||''));if(!b)return null;const r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`)
  if (!page) throw new Error('扩展面板里没有「导航」')
  await tap(page.x, page.y); await sleep(1800)
}

await openNav()
await shot('N1-手机-导航列表.png')
console.log('  卡片数:', await evaluate(`document.querySelectorAll('.nav-tile').length`))

// 搜索
await evaluate(`(()=>{const i=document.querySelector('.nav-search');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'git');i.dispatchEvent(new Event('input',{bubbles:true}));return 1})()`)
await sleep(500)
await shot('N2-手机-搜索过滤.png')
console.log('  搜索后卡片数:', await evaluate(`document.querySelectorAll('.nav-tile').length`))
await evaluate(`(()=>{const i=document.querySelector('.nav-search');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'');i.dispatchEvent(new Event('input',{bubbles:true}));return 1})()`)
await sleep(400)

// ⋯ 菜单
const more = await evaluate(`(()=>{const b=document.querySelector('.nav-more');if(!b)return null;const r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`)
if (more) { await tap(more.x, more.y); await sleep(700); await shot('N3-手机-书签菜单.png') }
else console.log('  ! 没有 ⋯ 按钮')

// 编辑表单
await evaluate(`(()=>{const b=[...document.querySelectorAll('.nav-menu button')].find(x=>/编辑/.test(x.textContent||''));if(b)b.click();return 1})()`)
await sleep(700)
await shot('N4-手机-编辑表单.png')
await evaluate(`(()=>{const b=document.querySelector('.modal-close,.dlg-close,[aria-label=关闭]');if(b)b.click();return 1})()`)
await sleep(400)

// 桌面
await setVp(1280, 860)
await openNav()
await sleep(600)
await shot('N5-桌面-导航列表.png')

chrome.kill()
process.exit(0)
