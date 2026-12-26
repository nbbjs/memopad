/**
 * 内置插件巡检 v2（v2.3.0）
 * ------------------------------------------------------------------
 * v1 的坑：移动端顶栏的 page-entries 被 CSS 隐藏（宽度 0），点坐标落在 (0,0)，
 * 于是"打开插件页"其实什么都没发生，四个插件全被误判成 ✓（文字都是首页的 226 字）。
 *
 * v2 改成一律从「扩展」面板点进去，每测一项都重新加载页面回到干净状态，
 * 并且要求：截图 + 取当前可见层正文 + 收集控制台错误，三样都对上才算可用。
 *
 * 用法：BASE=http://127.0.0.1:3000/ node tools/audit-plugins.mjs [输出目录]
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const OUT = process.argv[2] || 'UI-预览/audit'
const BASE = process.env.BASE || 'http://127.0.0.1:3000/'
const PORT = 9342
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn('/usr/local/bin/chromium', [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu',
  '--hide-scrollbars', '--disable-dev-shm-usage', '--user-data-dir=/tmp/mp-audit2/profile', 'about:blank',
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
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
    return
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    bucket.push('console: ' + msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' ').slice(0, 160))
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails
    bucket.push('exception: ' + (d.exception?.description || d.text || '').split('\n')[0].slice(0, 160))
  }
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
    const t = String(msg.params.entry.text)
    if (!/favicon/i.test(t)) bucket.push('log: ' + t.slice(0, 160))
  }
}
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq
  pending.set(id, { resolve, reject })
  ws.send(JSON.stringify({ id, method, params }))
})
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' | expr=' + expression.slice(0, 160).replace(/\s+/g, ' '))
  return r.result?.value
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64'))
}
async function clickSelector(sel, nth = 0) {
  const box = await evaluate(`(() => { const el = document.querySelectorAll(${JSON.stringify(sel)})[${nth}];
    if (!el) return null; const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return { zero: true };
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`)
  if (!box || box.zero) return false
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
  }
  return true
}
const reload = async () => { await send('Page.navigate', { url: BASE }); await sleep(2400) }
/**
 * 多用户打开后页面会先落在登录页，不登录就一个 .ext-btn 都点不到（表现为"共 0 项"）。
 * 这里用 admin 账号登录一次，然后把会话 cookie 留在同一个 profile 里，后续 reload 都免登录。
 */
const ensureLogin = async () => {
  const onAuth = await evaluate(`!!document.querySelector('.auth-card input')`)
  if (!onAuth) return true
  const ok = await evaluate(`(() => {
    const set = (el, v) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const ins = [...document.querySelectorAll('.auth-card input')]
    if (ins.length < 2) return false
    set(ins[0], ${JSON.stringify(process.env.MP_USER || 'qi')}); set(ins[1], ${JSON.stringify(process.env.MP_PASS || 'memopad2026')})
    document.querySelector('.auth-submit')?.click()
    return true
  })()`)
  if (!ok) return false
  await sleep(2200)
  return await evaluate(`!!document.querySelector('.ext-btn')`)
}

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
await send('Emulation.setDeviceMetricsOverride', {
  width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844,
})
await reload()
await evaluate(`localStorage.setItem('memopad.lang','zh-CN')`)
await reload()

// 先摸清面板里有什么（插件整页只算"插件的整页"组，跳过归档/回收站）
await ensureLogin()
await clickSelector('.ext-btn')
await sleep(800)
// 不按标题文案匹配（多语言下会被翻成 Plugin pages），改为排除内核自带的归档/回收站分组
const pages = await evaluate(`[...document.querySelectorAll('.ext-panel .ext-pages')]
  .filter(g => {
    const h = ((g.querySelector('.ext-pages-h')||{}).innerText || '').trim()
    return !/归档|回收站|archive|trash/i.test(h)
  })
  .flatMap(g => [...g.querySelectorAll('.ext-page')])
  .map(b => (b.innerText||'').trim())
  .filter(t => t && !/^(归档|回收站|Archive|Trash)$/i.test(t))`)
const actions = await evaluate(`[...document.querySelectorAll('.ext-panel .ext-action')].map(b => ({
  label: ((b.querySelector('.ext-action-label')||{}).innerText||'').trim(),
  from: ((b.querySelector('.ext-action-from')||{}).innerText||'').trim(),
}))`)
console.log('插件整页:', pages.join(' / '))
console.log('动作入口:', actions.map((a) => a.from.split(' · ')[0] + ':' + a.label).join(' | '))

const rows = []
async function probe(kind, nth, name) {
  bucket = []
  await reload()
  await clickSelector('.ext-btn')
  await sleep(700)
  // v2.3.1：分组顺序会随插件增减变化，按序号点必然错位 → 改成按按钮文案点
  const sel = kind === 'page' ? '.ext-page' : '.ext-action'
  const want = kind === 'page' ? pages[nth] : actions[nth].label
  const ok = await evaluate(`(() => {
    const hits = [...document.querySelectorAll('.ext-panel ${sel}')]
      .filter((b) => {
        const lab = b.querySelector('.ext-action-label')
        const text = ((lab ? lab.innerText : b.innerText) || '').trim()
        return text === ${JSON.stringify(want)} || (b.innerText || '').trim().startsWith(${JSON.stringify(want)})
      })
    const b = hits[0]
    if (!b) return false
    b.scrollIntoView({ block: 'center' })
    b.click()
    return true
  })()`)
  await sleep(1700)
  const info = await evaluate(`(() => {
    // 整页 → 模态 → 面板内插槽（.ext-slot）→ 面板自身。顺序错一个就会误判成"空白"
    const cands = ['.plg-page-body', '#plg-overlay', '.ext-slot', '.ext-panel'];
    let el = null;
    for (const s of cands) {
      const c = document.querySelector(s);
      if (c && (c.innerText || '').trim().length > 2) { el = c; break }
    }
    el = el || document.body;
    const txt = (el.innerText || '').replace(/\\s+/g, ' ').trim();
    return { len: txt.length, head: txt.slice(0, 70), stuck: /^(加载中|Loading)/.test(txt) };
  })()`)
  const file = `${String(rows.length + 1).padStart(2, '0')}-${name.replace(/[^\w\u4e00-\u9fa5-]/g, '').slice(0, 14)}.png`
  await shot(file)
  const errs = [...bucket].filter((e) => !/Failed to load resource/.test(e))
  rows.push({ kind, name, clicked: ok, ...info, errors: errs, file })
}

for (let i = 0; i < pages.length; i++) await probe('page', i, pages[i])
for (let i = 0; i < actions.length; i++) await probe('action', i, actions[i].label)

console.log('\n=== 巡检结果 ===')
let bad = 0
for (const r of rows) {
  const fail = !r.clicked || r.stuck || r.len < 3 || r.errors.length
  if (fail) bad++
  console.log(`${fail ? '✗ 需检查' : '✓ 可用  '} ${r.name.padEnd(14)} 文字${r.len}字  ${r.clicked ? '' : '[没点开] '}${r.stuck ? '[卡加载] ' : ''}${r.errors.length ? r.errors.length + '个错' : ''}  ${r.file}`)
  r.errors.forEach((e) => console.log('     · ' + e))
}
console.log(`\n共 ${rows.length} 项，需检查 ${bad} 项`)
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(rows, null, 2))
chrome.kill()
process.exit(0)
