/**
 * 网页导航插件 v2.0.0 冒烟：编辑保存 / 分组 chip 出现 / 删除进回收站
 * 用法：BASE=http://127.0.0.1:3000/ node tools/nav-smoke.mjs
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'

const BASE = process.env.BASE || 'http://127.0.0.1:3000/'
const PORT = 9343
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
fs.rmSync('/tmp/mp-nav-smoke', { recursive: true, force: true })

const chrome = spawn('/usr/local/bin/chromium', [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu',
  '--hide-scrollbars', '--disable-dev-shm-usage', '--user-data-dir=/tmp/mp-nav-smoke/profile', 'about:blank',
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
async function goto(url) { await send('Page.navigate', { url }); await sleep(2600) }
async function tap(x, y) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  }
}
async function clickSel(sel, textRe) {
  const box = await evaluate(`(()=>{const all=[...document.querySelectorAll(${JSON.stringify(sel)})]${textRe ? `.filter(x=>${textRe}.test(x.textContent||''))` : ''};const b=all[0];if(!b)return null;const r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`)
  if (!box) return false
  await tap(box.x, box.y)
  return true
}
const ok = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✗ ') + msg); if (!cond) process.exitCode = 1 }

await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 })
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })

await goto(BASE)
await evaluate(`localStorage.setItem('memopad.lang','zh-CN')`)
await goto(BASE)
if (await evaluate(`!!document.querySelector('.auth-card')`)) {
  await evaluate(`(()=>{const set=(el,v)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}))};const i=document.querySelectorAll('.auth-card input');set(i[0],${JSON.stringify(process.env.MP_USER || 'qi')});set(i[1],${JSON.stringify(process.env.MP_PASS || 'memopad2026')});(document.querySelector('.auth-card button[type=submit]')||document.querySelector('.auth-submit')).click();return 1})()`)
  await sleep(3000)
  await goto(BASE)
}

// 打开导航
await evaluate(`window.__openNav=1`)
await clickSel('.ext-btn')
await sleep(600)
ok(await clickSel('.ext-page', '/导航/'), '扩展面板里能打开「导航」')
await sleep(1800)
const n0 = await evaluate(`document.querySelectorAll('.nav-tile').length`)
ok(n0 > 0, `导航页有卡片（${n0} 张）`)

// 1) 编辑第一条：分组改为 冒烟组
const title0 = await evaluate(`document.querySelector('.nav-tile b').textContent`)
await clickSel('.nav-more')
await sleep(500)
ok(await clickSel('.nav-menu button', '/编辑信息/'), '⋯ 菜单能打开编辑表单')
await sleep(600)
await evaluate(`(()=>{const ins=[...document.querySelectorAll('.nav-form input')];const set=(el,v)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}))};set(ins[2],'冒烟组');return ins.length})()`)
await clickSel('.nav-ok')
await sleep(1500)
const hasChip = await evaluate(`[...document.querySelectorAll('.nav-chip')].some(x=>x.textContent==='冒烟组')`)
ok(hasChip, '保存后出现「冒烟组」分组 chip')
const title1 = await evaluate(`(()=>{const s=[...document.querySelectorAll('.nav-sec')].find(x=>x.dataset.g==='冒烟组');return s? s.querySelector('.nav-tile b').textContent : ''})()`)
ok(title1 === title0, `原条目落进新分组（${title1}）`)

// 2) 删除这条：确认框 → 列表消失
await evaluate(`(()=>{const s=[...document.querySelectorAll('.nav-sec')].find(x=>x.dataset.g==='冒烟组');s.querySelector('.nav-more').click();return 1})()`)
await sleep(500)
ok(await clickSel('.nav-menu button', '/删除/'), '菜单里能点删除')
await sleep(600)
ok(await clickSel('.dlg-btn.danger'), '删除前有确认框')
await sleep(1600)
const gone = await evaluate(`![...document.querySelectorAll('.nav-tile b')].some(x=>x.textContent===${JSON.stringify(title0)})`)
ok(gone, '删除后卡片从列表消失（进回收站）')

// 3) 恢复这条，别污染用户数据
const restored = await evaluate(`(async()=>{
  const r = await fetch('/api/notes?type=bookmark&view=trash&limit=200',{credentials:'same-origin'})
  const j = await r.json()
  const rows = j.notes || j || []
  const hit = rows.find(n=>n.title===${JSON.stringify(title0)})
  if(!hit) return 'not-found'
  const p = await fetch('/api/notes/'+encodeURIComponent(hit.id),{method:'PATCH',credentials:'same-origin',
    headers:{'content-type':'application/json'},body:JSON.stringify({restore:true,meta:{url:(hit.meta&&hit.meta.url)||'',group:'冒烟组'}})})
  return p.ok ? 'ok' : ('http '+p.status)
})()`)
console.log('  收尾恢复:', restored)

chrome.kill()
process.exit(process.exitCode || 0)
