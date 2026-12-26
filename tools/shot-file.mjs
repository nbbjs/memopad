/**
 * 给任意本地 HTML 出手机视口截图（390×844 @2x）
 * 用法：node tools/shot-file.mjs <html文件> <输出png> [dark]
 * 用 CDP 的 Emulation.setDeviceMetricsOverride，避免 --window-size 在 headless 下算错宽度。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const [htmlPath, outPath, mode] = process.argv.slice(2)
if (!htmlPath || !outPath) {
  console.error('用法：node tools/shot-file.mjs <html> <out.png> [dark]')
  process.exit(1)
}
const abs = path.resolve(htmlPath)
const PORT = 9334
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn('/usr/local/bin/chromium', [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-sandbox', '--disable-gpu',
  '--hide-scrollbars', '--disable-dev-shm-usage', '--user-data-dir=/tmp/mp-shotfile/profile', 'about:blank',
], { stdio: 'ignore' })

let wsUrl = null
for (let i = 0; i < 80; i++) {
  try {
    const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    const p = tabs.find((t) => t.type === 'page')
    if (p) { wsUrl = p.webSocketDebuggerUrl; break }
  } catch { /* 等待 */ }
  await sleep(250)
}
if (!wsUrl) { chrome.kill('SIGKILL'); throw new Error('chromium 没起来') }

const { WebSocket } = await import('ws').catch(() => ({ WebSocket: globalThis.WebSocket }))
const sock = new WebSocket(wsUrl)
await new Promise((res, rej) => { sock.onopen = res; sock.onerror = rej })

let id = 0
const pending = new Map()
sock.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
}
const send = (method, params = {}) => new Promise((res) => {
  const i = ++id
  pending.set(i, res)
  sock.send(JSON.stringify({ id: i, method, params }))
})

await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
await send('Page.navigate', { url: `file://${abs}${mode === 'dark' ? '?dark=1' : ''}` })
await sleep(1800)

const shot = await send('Page.captureScreenshot', { format: 'png' })
fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true })
fs.writeFileSync(path.resolve(outPath), Buffer.from(shot.result.data, 'base64'))
console.log('saved', outPath)

try { sock.close() } catch { /* 忽略 */ }
chrome.kill('SIGKILL')
process.exit(0)
