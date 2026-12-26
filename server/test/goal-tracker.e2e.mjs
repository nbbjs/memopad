/**
 * 目标打卡插件（移植版）实测
 * 验三件事：
 *   1. 随套装附带时能被装成普通插件、接口列出来、ui.js/uiUrl 能取到
 *   2. 服务端 onCall 的 get/set 真落在 plugin_kv 里（换设备不丢的前提）
 *   3. 浏览器里能真打开整页并渲染（不是"激活失败"）
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const TMP = '/tmp/mp-goal-test'
const DATA = path.join(TMP, 'data')
const PLUGINS = path.join(TMP, 'plugins')
const STORE = path.resolve('../plugins')
const PORT = 3193
const BASE = `http://127.0.0.1:${PORT}`

fs.rmSync(TMP, { recursive: true, force: true })
fs.mkdirSync(DATA, { recursive: true })
fs.mkdirSync(PLUGINS, { recursive: true })

let pass = 0
const fails = []
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`) } else { fails.push(name); console.log(`  ✗ ${name} ${extra}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const TSX_CLI = path.resolve('node_modules/tsx/dist/cli.mjs')

function freePort() {
  const r = spawnSync('bash', ['-c', `ss -lptn 2>/dev/null | grep ':${PORT} ' | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u`])
  for (const p of r.stdout.toString().split('\n').map((x) => x.trim()).filter(Boolean)) {
    try { process.kill(Number(p), 'SIGKILL') } catch { /* 已没 */ }
  }
}

function startServer(extraEnv = {}) {
  freePort()
  const child = spawn(process.execPath, [TSX_CLI, 'src/index.ts'], {
    cwd: process.cwd(),
    detached: true,
    env: {
      ...process.env,
      PORT: String(PORT),
      MEMOPAD_DATA: DATA,
      MEMOPAD_PLUGINS: PLUGINS,
      MEMOPAD_PLUGIN_STORE: STORE,
      MEMOPAD_WEB: path.resolve('../web/dist'),
      MEMOPAD_REMOTE: '0',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.__out = ''
  child.stdout.on('data', (d) => { child.__out += d.toString() })
  child.stderr.on('data', (d) => { child.__out += d.toString() })
  return child
}

async function waitUp(child) {
  for (let i = 0; i < 160; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return true } catch { /* 起 */ }
    if (child.exitCode !== null) return false
    await sleep(250)
  }
  return false
}

function stop(child) {
  return new Promise((resolve) => {
    if (!child) return resolve()
    let done = false
    const fin = () => { if (!done) { done = true; resolve() } }
    child.on('exit', fin)
    const kill = (sig) => { try { process.kill(-child.pid, sig) } catch { try { child.kill(sig) } catch { /* 没 */ } } }
    kill('SIGTERM')
    setTimeout(() => { kill('SIGKILL'); setTimeout(fin, 300) }, 2500)
    setTimeout(fin, 5000)
  })
}

/** 带 cookie 的 fetch */
let cookie = ''
async function api(pathname, init = {}) {
  const r = await fetch(BASE + pathname, {
    ...init,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(init.headers || {}) },
  })
  const sc = r.headers.get('set-cookie')
  if (sc) cookie = sc.split(';')[0]
  const text = await r.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* 非 json */ }
  return { status: r.status, text, json }
}

async function main() {
  let child = startServer()
  if (!(await waitUp(child))) { console.log(child.__out); throw new Error('服务没起来') }
  await sleep(1200)

  console.log('\n【1】附带安装')
  const dir = path.join(PLUGINS, 'goal-tracker')
  ok('goal-tracker 随套装装进用户插件目录', fs.existsSync(path.join(dir, 'manifest.json')))
  ok('ui.js / server.js 都在', fs.existsSync(path.join(dir, 'ui.js')) && fs.existsSync(path.join(dir, 'server.js')))
  ok('日志里有补装记录', /\[store\] 已装好/.test(child.__out))

  console.log('\n【2】接口层')
  const list = await api('/api/plugins')
  const all = list.json?.plugins || list.json || []
  const gt = (Array.isArray(all) ? all : []).find((p) => p.id === 'goal-tracker')
  ok('插件列表里有 goal-tracker', !!gt, JSON.stringify(list.json).slice(0, 300))
  ok('名称是「目标打卡」', gt?.name === '目标打卡', JSON.stringify(gt))
  ok('带 uiUrl', typeof gt?.uiUrl === 'string' && gt.uiUrl.includes('goal-tracker'), String(gt?.uiUrl))
  ok('ui.js 声明了整页承载面', (await api('/api/plugins/goal-tracker/assets/ui.js')).text.includes(`surface: "page"`), '')

  const ui = await api(`/api/plugins/goal-tracker/assets/ui.js`)
  ok('ui.js 能取到（200）', ui.status === 200, String(ui.status))
  ok('ui.js 是插件代码', ui.text.includes('api.ui.entry') && ui.text.includes('goal.page'), ui.text.slice(0, 80))

  console.log('\n【3】存储：服务端 KV 真落库')
  const setr = await api('/api/plugins/goal-tracker/call', {
    method: 'POST',
    body: JSON.stringify({ method: 'set', args: { key: 'goal-tracker', value: { version: 2, activeId: 'g1', goals: [{ id: 'g1', name: '实测目标' }] } } }),
  })
  ok('set 成功', setr.status === 200, `${setr.status} ${setr.text.slice(0, 200)}`)
  const getr = await api('/api/plugins/goal-tracker/call', { method: 'POST', body: JSON.stringify({ method: 'get', args: { key: 'goal-tracker' } }) })
  ok('get 读回来是刚写的', getr.json?.data?.value?.goals?.[0]?.name === '实测目标', JSON.stringify(getr.json).slice(0, 200))

  // 重启服务，验证不是内存里的
  await stop(child)
  child = startServer()
  if (!(await waitUp(child))) { console.log(child.__out); throw new Error('重启失败') }
  await sleep(800)
  const again = await api('/api/plugins/goal-tracker/call', { method: 'POST', body: JSON.stringify({ method: 'get', args: { key: 'goal-tracker' } }) })
  ok('重启后数据还在（落盘了）', again.json?.data?.value?.goals?.[0]?.name === '实测目标', JSON.stringify(again.json).slice(0, 200))
  ok('重启没有重复装插件', !/已装好 [1-9]/.test(child.__out), child.__out.match(/\[store\].*/)?.[0] || '（无）')

  console.log('\n【4】浏览器渲染')
  const chrome = spawn('chromium', [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9333',
    '--window-size=420,900', '--user-data-dir=/tmp/mp-goal-chrome', 'about:blank',
  ], { stdio: 'ignore' })
  let ws = null
  let msgId = 0
  const pending = new Map()
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch('http://127.0.0.1:9333/json/list')
      const tabs = await r.json()
      const page = tabs.find((t) => t.type === 'page')
      if (page) { ws = page.webSocketDebuggerUrl; break }
    } catch { /* 等 */ }
    await sleep(300)
  }
  ok('chromium 起来了', !!ws)
  if (ws) {
    const { WebSocket } = await import('ws').catch(() => ({ WebSocket: globalThis.WebSocket }))
    const sock = new WebSocket(ws)
    await new Promise((res, rej) => { sock.onopen = res; sock.onerror = rej })
    sock.onmessage = (ev) => {
      const m = JSON.parse(ev.data)
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
    }
    const send = (method, params = {}) => new Promise((res) => {
      const id = ++msgId
      pending.set(id, res)
      sock.send(JSON.stringify({ id, method, params }))
    })
    const evalJs = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
      return r.result?.result?.value
    }
    await send('Page.enable')
    await send('Runtime.enable')
    // 按真机宽度（iPhone 15 ≈ 393）渲染，别拿桌面的 500 宽当手机
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor: 2, mobile: true })
    // 单人模式不需要登录态
    await send('Page.navigate', { url: `${BASE}/` })
    await sleep(4000)
    const booted = await evalJs(`!!document.querySelector('#app, .app, [data-plg-host]') || location.href`)
    ok('页面加载', !!booted, String(booted))

    // 用最小假 api 真挂载一次，等价宿主调 activate + entry.render
    const rendered = await evalJs(`(async () => {
      const errs = []
      window.addEventListener('error', (e) => errs.push(String(e.message)))
      const cssTexts = []
      let entry = null
      const fakeApi = {
        ui: {
          css: (t) => cssTexts.push(t),
          entry: (o) => { entry = o },
          toast: () => {},
          el: (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e },
        },
        call: async (m, a) => {
          const r = await fetch('/api/plugins/goal-tracker/call', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method: m, args: a }) })
          const j = await r.json()
          if (!j.ok) throw new Error(j.error || 'fail')
          return j.data
        },
        storage: { get: async () => null, set: async () => {} },
        time: { now: () => Date.now(), format: (x) => new Date(x).toLocaleString() },
        settings: {},
      }
      const mod = await import('/api/plugins/goal-tracker/assets/ui.js?t=' + Date.now())
      mod.activate(fakeApi)
      if (!entry) return { fatal: '没有注册 entry' }
      const host = document.createElement('div')
      host.setAttribute('data-plg-host', 'goal-tracker')
      document.body.innerHTML = ''
      document.body.appendChild(host)
      entry.render(host)
      await new Promise((r) => setTimeout(r, 1600))
      const txt = (id) => (host.querySelector('#' + id)?.textContent || '').trim()
      return {
        entryId: entry.id, surface: entry.surface,
        cssLen: (cssTexts[0] || '').length,
        htmlLen: host.innerHTML.length,
        buttons: host.querySelectorAll('button').length,
        hasCal: !!host.querySelector('#cal-grid'),
        hasSwatch: host.querySelectorAll('.swatch').length,
        goalName: host.querySelector('#goal-select')?.selectedOptions?.[0]?.textContent || '',
        elapsed: txt('elapsed'), remain: txt('remain'), todayRemain: txt('today-remain'),
        streak: txt('streak'), rate: txt('rate'),
        status: txt('status'),
        errs,
      }
    })()`)
    ok('activate 里注册了 entry', rendered?.entryId === 'goal.page', JSON.stringify(rendered)?.slice(0, 300))
    ok('承载面是整页 page', rendered?.surface === 'page', String(rendered?.surface))
    ok('样式注入了', (rendered?.cssLen || 0) > 3000, String(rendered?.cssLen))
    ok('页面结构渲染出来', (rendered?.htmlLen || 0) > 3000, String(rendered?.htmlLen))
    ok('按钮都在', (rendered?.buttons || 0) >= 8, String(rendered?.buttons))
    ok('月历与主题色都在', rendered?.hasCal === true && rendered?.hasSwatch === 5, `${rendered?.hasCal} / ${rendered?.hasSwatch}`)
    ok('读到了刚才存的目标', String(rendered?.goalName).includes('实测目标'), String(rendered?.goalName))
    ok('计时器在跑（正计时不空）', (rendered?.elapsed || '').length > 0, JSON.stringify(rendered?.elapsed))
    ok('倒计时/今日剩余有值', (rendered?.remain || '').length > 0 && (rendered?.todayRemain || '').length > 0, `${rendered?.remain} | ${rendered?.todayRemain}`)
    ok('没脚本报错', (rendered?.errs || []).length === 0, JSON.stringify(rendered?.errs))

    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
    if (shot.result?.data) {
      fs.mkdirSync('/tmp/mp-goal-shot', { recursive: true })
      fs.writeFileSync('/tmp/mp-goal-shot/plugin.png', Buffer.from(shot.result.data, 'base64'))
    }

    try { sock.close() } catch { /* */ }
  }
  chrome.kill('SIGKILL')

  console.log('\n【5】用户手动上传 zip 安装')
  // 模拟"用户自己传包"：走 /api/plugins/install（force 覆盖已装的那份）
  const zipPath = path.resolve('../../dist/goal-tracker-2.1.0.zip')
  const hasZip = fs.existsSync(zipPath)
  ok('插件 zip 已打出', hasZip, zipPath)
  if (hasZip) {
    const fd = new FormData()
    fd.append('force', '1')
    fd.append('file', new Blob([fs.readFileSync(zipPath)], { type: 'application/zip' }), 'goal-tracker-2.1.0.zip')
    const up = await fetch(BASE + '/api/plugins/install', { method: 'POST', body: fd })
    const uj = await up.json().catch(() => ({}))
    ok('上传安装成功', up.status === 200 && uj.ok === true, `${up.status} ${JSON.stringify(uj).slice(0, 200)}`)
    ok('装完目录里有三个文件', ['manifest.json', 'ui.js', 'server.js'].every((f) => fs.existsSync(path.join(PLUGINS, 'goal-tracker', f))))
    const relist = await api('/api/plugins')
    const l2 = relist.json?.plugins || relist.json || []
    const dirsNow = fs.existsSync(PLUGINS) ? fs.readdirSync(PLUGINS) : ['<无目录>']
    const health = await fetch(BASE + '/api/health').then((r) => r.status).catch(() => 'down')
    ok('重装后仍在插件列表', l2.some((p) => p.id === 'goal-tracker'), `count=${l2.length} dirs=${dirsNow.join('|')} health=${health} body=${relist.text.slice(0, 200)}`)
  }

  console.log(`\n${'='.repeat(46)}\n通过 ${pass}，失败 ${fails.length}`)
  if (fails.length) { console.log('失败项：\n  - ' + fails.join('\n  - ')); }
  await stop(child)
  process.exit(fails.length ? 1 : 0)
}

main().catch(async (e) => { console.error(e); process.exit(1) })
