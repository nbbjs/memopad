/**
 * 复现"随手记便签第一次点不开、第二次才开"
 * ------------------------------------------------------------------
 * 用 CDP 发真实的 mousePressed/mouseReleased（不是 el.click()），
 * 因为 el.click() 会绕过命中测试，测不出"点到了别的元素"。
 * 用法：BASE=http://127.0.0.1:3000/ node tools/repro-click.mjs
 */
import { spawn } from 'node:child_process'
import path from 'node:path'

const BASE = process.env.BASE || 'http://127.0.0.1:3000/'
const PORT = 9337
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn('/usr/local/bin/chromium', [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu',
  '--hide-scrollbars', '--disable-dev-shm-usage', '--user-data-dir=/tmp/mp-repro/profile', 'about:blank',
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
/** 真实点一下（指定视口坐标，CSS 像素） */
async function tap(x, y) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  }
}
async function goto(url) { await send('Page.navigate', { url }); await sleep(2600) }

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
await send('Emulation.setDeviceMetricsOverride', {
  width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844,
})
// 真机是触摸屏：开着触摸模拟，才和飞牛 APP 里的 WebView 接近
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })

await goto(BASE)
await evaluate(`localStorage.setItem('memopad.lang','zh')`)
await goto(BASE)

const cards = await evaluate(`[...document.querySelectorAll('.card')].slice(0,4).map(c=>{
  const r = c.getBoundingClientRect()
  const t = c.querySelector('.card-title')?.textContent || ''
  return { top: Math.round(r.top), h: Math.round(r.height), mid: Math.round(r.left + r.width/2), cy: Math.round(r.top + Math.min(r.height/2, 60)), title: t.slice(0,20) }
})`)
console.log('前 4 张卡：', JSON.stringify(cards, null, 0))

for (let i = 0; i < Math.min(2, cards.length); i++) {
  for (let round = 1; round <= 2; round++) {
    const c = cards[i]
    // 每次点之前回到干净状态
    if (round === 1 && i > 0) {
      await evaluate(`document.querySelector('.editor-head .ed-act[title]')?.click()`)
      await sleep(700)
    }
    await tap(c.mid, c.cy)
    await sleep(900)
    const open = await evaluate(`!!document.querySelector('.editor-panel')`)
    const id = await evaluate(`document.querySelector('.editor-panel') ? 1 : 0`)
    console.log(`卡${i + 1}「${c.title}」第 ${round} 次点击 → 编辑器${open ? '已打开' : '没打开'} (${id})`)
    if (!open) {
      const info = await evaluate(`(() => {
        const el = document.elementFromPoint(${c.mid}, ${c.cy})
        return el ? el.className + ' / ' + el.tagName : 'null'
      })()`)
      console.log('   该点命中：', info)
    }
    // 关掉，准备下一次
    await evaluate(`[...document.querySelectorAll('.editor-head .ed-act')].pop()?.click()`)
    await sleep(800)
    const stillOpen = await evaluate(`!!document.querySelector('.editor-panel')`)
    console.log(`   关闭后编辑器${stillOpen ? '仍在（没关掉）' : '已关闭'}`)
  }
}

ws.close()
chrome.kill('SIGKILL')
