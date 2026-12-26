/**
 * 附带插件补装实测（v2.2.3）
 * 复现"全新安装后插件列表空 → 顶栏扩展入口不出现"的现场，验证修复：
 *   - 镜像里插件放 /app/plugin-store（由 MEMOPAD_PLUGIN_STORE 指到仓库 plugins）
 *   - /app/plugins 由宿主机空目录挂载（这里用空 tmp 目录模拟）
 *   - 首次启动要把 store 里的插件复制成普通插件，接口能看到、有 UI 入口
 *   - 第二次启动不再重复装（marker 幂等）
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const TMP = '/tmp/mp-store-test'
const DATA = path.join(TMP, 'data')
const PLUGINS = path.join(TMP, 'plugins') // 模拟被卷挂载的空目录
const STORE = path.resolve('../plugins')  // 模拟镜像里的 /app/plugin-store
const PORT = 3191
const BASE = `http://127.0.0.1:${PORT}`

fs.rmSync(TMP, { recursive: true, force: true })
fs.mkdirSync(DATA, { recursive: true })
fs.mkdirSync(PLUGINS, { recursive: true }) // 关键：空目录，就像用户刚装完套件

let pass = 0
const fails = []
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fails.push(name); console.log(`  ✗ ${name} ${extra}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const TSX_CLI = path.resolve('node_modules/tsx/dist/cli.mjs')

/** 端口上还有残留进程时，后面的"重启看看"全是假的（会连到旧进程上） */
function freePort() {
  const r = spawnSync('bash', ['-c', `ss -lptn 2>/dev/null | grep ':${PORT} ' | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u`])
  for (const p of r.stdout.toString().split('\n').map((x) => x.trim()).filter(Boolean)) {
    try { process.kill(Number(p), 'SIGKILL') } catch { /* 已经没了 */ }
  }
}

function startServer() {
  freePort()
  const child = spawn(process.execPath, [TSX_CLI, 'src/index.ts'], {
    cwd: process.cwd(),
    detached: true, // 自成进程组，stop 时一锅端
    env: {
      ...process.env,
      PORT: String(PORT),
      MEMOPAD_DATA: DATA,
      MEMOPAD_PLUGINS: PLUGINS,
      MEMOPAD_PLUGIN_STORE: STORE,
      MEMOPAD_WEB: path.resolve('../web/dist'),
      MEMOPAD_REMOTE: '0',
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
    try {
      const r = await fetch(`${BASE}/api/health`)
      if (r.ok) return true
    } catch { /* 还没起来 */ }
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
    const kill = (sig) => { try { process.kill(-child.pid, sig) } catch { try { child.kill(sig) } catch { /* 没了 */ } } }
    kill('SIGTERM')
    setTimeout(() => { kill('SIGKILL'); setTimeout(fin, 300) }, 2500)
    setTimeout(fin, 5000)
  })
}

const countDirs = (dir) =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.') && fs.existsSync(path.join(dir, e.name, 'manifest.json'))).length
    : 0

async function main() {
  const storeCount = countDirs(STORE)
  console.log('\n【0】前提')
  ok(`仓库 plugins/ 里有插件源（${storeCount} 个）`, storeCount >= 10, String(storeCount))
  ok('用户插件目录初始为空', countDirs(PLUGINS) === 0)

  console.log('\n【1】首次启动：store → 普通插件')
  let child = startServer()
  const up = await waitUp(child)
  if (!up) { console.log(child.__out); throw new Error('服务没起来') }
  await sleep(800)

  const installed = countDirs(PLUGINS)
  ok('插件被复制到可写的用户目录', installed === storeCount, `期望 ${storeCount}，实际 ${installed}`)
  ok('日志报告补装数量', /\[store\] 已装好 \d+ 个附带插件/.test(child.__out), child.__out.match(/\[store\].*/)?.[0] || '（无）')
  ok('不再是 no-store（镜像里确实有 plugin-store）', !/no-store/.test(child.__out))

  console.log('\n【2】接口可见 + 有 UI 入口')
  const res = await fetch(`${BASE}/api/plugins`)
  const list = await res.json().catch(() => null)
  ok('GET /api/plugins 200', res.ok, String(res.status))
  const arr = Array.isArray(list) ? list : list?.plugins || []
  ok(`清单非空（${arr.length} 个）`, arr.length === storeCount, JSON.stringify(arr.length))
  ok('插件默认启用', arr.every((p) => p.enabled === true), arr.filter((p) => !p.enabled).map((p) => p.id).join(','))
  const withUI = arr.filter((p) => p.hasUI && p.uiUrl)
  ok(`有 UI 的插件 ${withUI.length} 个（顶栏入口靠它们注册）`, withUI.length >= 3, String(withUI.length))
  const names = arr.map((p) => p.id)
  for (const must of ['md-import', 'note-vault', 'timestamp']) {
    ok(`必须有 ${must}`, names.includes(must), names.join(','))
  }

  console.log('\n【3】插件前端资源可取（否则 activate 失败、入口还是不出来）')
  const one = withUI[0]
  const asset = await fetch(`${BASE}${one.uiUrl}`)
  ok(`${one.id} 的 uiUrl 能取到 ${one.uiUrl}`, asset.ok && (asset.headers.get('content-type') || '').includes('javascript'), String(asset.status))
  ok('ui.js 不是空文件', (await asset.text()).length > 200)

  await stop(child)

  console.log('\n【4】二次启动：幂等，不重复装')
  child = startServer()
  if (!(await waitUp(child))) { console.log(child.__out); throw new Error('二次启动失败') }
  await sleep(600)
  ok('插件数量没变', countDirs(PLUGINS) === storeCount, String(countDirs(PLUGINS)))
  ok('没有再装一遍', /\[store\] 已装好/.test(child.__out) === false, child.__out.match(/\[store\].*/)?.[0] || '（无）')
  await stop(child)

  console.log('\n【5】老库现场：标记写过、插件目录空了 —— 重启必须自动补齐')
  // 复现 2.2.2 的故障状态：app_settings 里躺着 plugin_store_seeded，插件目录却是空的
  {
    const Database = (await import('better-sqlite3')).default
    const db = new Database(path.join(DATA, 'memopad.db'))
    db.prepare(
      "INSERT INTO app_settings (key, value, updated_at) VALUES ('plugin_store_seeded', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run()
    db.close()
  }
  for (const e of fs.readdirSync(PLUGINS, { withFileTypes: true })) {
    if (e.isDirectory()) fs.rmSync(path.join(PLUGINS, e.name), { recursive: true, force: true })
  }
  ok('先把用户插件目录清空', countDirs(PLUGINS) === 0, String(countDirs(PLUGINS)))
  child = startServer()
  if (!(await waitUp(child))) { console.log(child.__out); throw new Error('三次启动失败') }
  await sleep(900)
  ok('旧标记不再阻止补装', countDirs(PLUGINS) === storeCount, countDirs(PLUGINS) + ' / ' + storeCount)
  ok('日志确认补装', /\[store\] 已装好 \d+ 个附带插件/.test(child.__out), child.__out.match(/\[store\].*/)?.[0] || '（无）')

  console.log('\n【6】用户主动卸载的附带插件：不自动装回来')
  const delRes = await fetch(BASE + '/api/plugins/timestamp', { method: 'DELETE' })
  ok('DELETE /api/plugins/timestamp 成功', delRes.ok, String(delRes.status))
  ok('目录已删掉', !fs.existsSync(path.join(PLUGINS, 'timestamp')))
  await stop(child)

  child = startServer()
  if (!(await waitUp(child))) { console.log(child.__out); throw new Error('四次启动失败') }
  await sleep(900)
  ok('卸载的插件没被复活', !fs.existsSync(path.join(PLUGINS, 'timestamp')))
  ok('其余插件都在', countDirs(PLUGINS) === storeCount - 1, countDirs(PLUGINS) + ' / ' + (storeCount - 1))
  const after = await (await fetch(BASE + '/api/plugins')).json().catch(() => null)
  const arr2 = Array.isArray(after) ? after : after?.plugins || []
  ok('接口清单里也没有它', !arr2.some((p) => p.id === 'timestamp'), arr2.map((p) => p.id).join(','))
  await stop(child)

  console.log(`\n通过 ${pass} 项${fails.length ? `，失败 ${fails.length} 项：${fails.join(' / ')}` : ''}`)
  process.exit(fails.length ? 1 : 0)
}

main().catch(async (e) => {
  console.error(e)
  process.exit(1)
})
