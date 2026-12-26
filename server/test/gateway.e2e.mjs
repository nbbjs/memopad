/**
 * 网关模式实测（v2.2.0）
 * 起一个真的监听 Unix Socket 的服务，模拟 trim_http_cgi 的转发方式：
 *   - 路径不剥前缀（官方文档明确说的）
 *   - 同时保留端口入口，验证两边互不影响
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const TMP = '/tmp/mp-gw-test'
const SOCK = path.join(TMP, 'target', 'app.sock')
const PORT = 3180
const PREFIX = '/app/memopad'
const BASE = `http://127.0.0.1:${PORT}`

fs.rmSync(TMP, { recursive: true, force: true })
fs.mkdirSync(path.join(TMP, 'data'), { recursive: true })

let child = null
let pass = 0
const fails = []

function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fails.push(name); console.log(`  ✗ ${name} ${extra}`) }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }

/** 直接对 socket 发请求，模拟网关 */
function viaSocket(pathname, init = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { socketPath: SOCK, path: pathname, method: init.method || 'GET', headers: init.headers || {} },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (c) => { body += c })
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
      },
    )
    req.on('error', reject)
    if (init.body) req.write(init.body)
    req.end()
  })
}

async function viaPort(pathname, init = {}) {
  const res = await fetch(BASE + pathname, init)
  const body = await res.text()
  return { status: res.status, headers: Object.fromEntries(res.headers), body }
}

/** 端口被上次残留进程占着时，本进程 serve 失败会退出，而 socket 文件已经建好 —— 假象是"连不上" */
function freePort() {
  const r = spawnSync('bash', ['-c', `ss -lptn 2>/dev/null | grep ':${PORT} ' | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u`])
  for (const p of r.stdout.toString().split('\n').map((x) => x.trim()).filter(Boolean)) {
    try { process.kill(Number(p), 'SIGKILL') } catch { /* 已经没了 */ }
  }
}

async function main() {
  freePort()
  // 用 node 直接跑 tsx 的 cli：npx 会多套一层，kill 父进程杀不掉真服务（端口/socket 假死）
  child = spawn(process.execPath, [path.resolve('node_modules/tsx/dist/cli.mjs'), 'src/index.ts'], {
    cwd: process.cwd(),
    detached: true,
    env: {
      ...process.env,
      PORT: String(PORT),
      MEMOPAD_DATA: path.join(TMP, 'data'),
      MEMOPAD_PLUGINS: path.join(TMP, 'plugins'),
      MEMOPAD_PLUGIN_STORE: path.join(TMP, 'store'),
      MEMOPAD_WEB: path.resolve('../web/dist'),
      MEMOPAD_GATEWAY_SOCKET: SOCK,
      MEMOPAD_GATEWAY_PREFIX: PREFIX,
      MEMOPAD_REMOTE: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  child.stdout.on('data', (d) => { out += d.toString() })
  child.stderr.on('data', (d) => { out += d.toString() })

  // 等 socket 出现
  for (let i = 0; i < 120; i++) {
    if (fs.existsSync(SOCK)) break
    await sleep(250)
  }
  if (!fs.existsSync(SOCK)) {
    console.log(out)
    throw new Error('socket 没建出来')
  }
  await sleep(600)

  console.log('\n【1】socket 本体')
  ok('socket 文件存在', fs.existsSync(SOCK))
  const mode = fs.statSync(SOCK).mode & 0o777
  ok('socket 权限是 666（网关进程不是 root 也能连）', mode === 0o666, `实际 ${mode.toString(8)}`)

  console.log('\n【2】前缀路由')
  const h = await viaSocket(`${PREFIX}/api/health`)
  ok('/app/memopad/api/health 返回 JSON 而不是 HTML', h.headers['content-type']?.includes('application/json'), h.headers['content-type'])
  let hj = {}
  try { hj = JSON.parse(h.body) } catch { /* 下面会报 */ }
  // 版本别写死（每次发版都改测试很蠢）：拿前端的 APP_VERSION 对，顺带验前后端版本号一致
  const appVer = (fs.readFileSync(path.resolve('../web/src/version.ts'), 'utf8').match(/APP_VERSION\s*=\s*'([^']+)'/) || [])[1]
  ok(`health 里 version=${appVer}（与 web/src/version.ts 一致）`, !!appVer && hj.version === appVer, String(hj.version))
  ok('health 报告 via=gateway', hj.gateway?.via === 'gateway', JSON.stringify(hj.gateway))
  ok('health 报告 requestPrefix=/app/memopad', hj.gateway?.requestPrefix === PREFIX)

  const r302 = await viaSocket(PREFIX)
  ok('/app/memopad（无尾斜杠）→ 302', r302.status === 302, String(r302.status))
  ok('302 指向 /app/memopad/', r302.headers.location === `${PREFIX}/`, String(r302.headers.location))

  const outside = await viaSocket('/api/health')
  ok('前缀之外的路径 → 404（不是后门）', outside.status === 404, String(outside.status))

  console.log('\n【3】HTML 与静态资源')
  const page = await viaSocket(`${PREFIX}/`)
  ok('首页 200', page.status === 200, String(page.status))
  ok('首页引用的是相对 assets（./assets/）', /src="\.\/assets\//.test(page.body))
  ok('首页没有写死的 /assets/ 绝对路径', !/src="\/assets\//.test(page.body))
  const htmlPath = (page.body.match(/src="\.\/(assets\/[^"]+\.js)"/) || [])[1]
  ok('能从 HTML 里解析出 JS 路径', !!htmlPath, String(htmlPath))
  if (htmlPath) {
    const js = await viaSocket(`${PREFIX}/${htmlPath}`)
    ok('带前缀取 JS 成功', js.status === 200, String(js.status))
    ok('JS 的 MIME 是 javascript', js.headers['content-type']?.includes('javascript'), js.headers['content-type'])
  }

  console.log('\n【4】正文图片前缀（存库干净 → 下发带前缀 → 回写还原）')
  const raw = '<p>图</p><img src="/api/files/abc.jpg"><a href="/api/files/def.png">x</a>'
  const mk = await viaSocket(`${PREFIX}/api/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'gw-test', content: raw }),
  })
  let created = {}
  try { created = JSON.parse(mk.body) } catch { /* ignore */ }
  ok('创建便签成功', mk.status === 201 || mk.status === 200, `${mk.status} ${mk.body.slice(0, 120)}`)

  const got = await viaSocket(`${PREFIX}/api/notes/${created.id}`)
  let gotJ = {}
  try { gotJ = JSON.parse(got.body) } catch { /* ignore */ }
  ok('网关下把图片地址补成 /app/memopad/api/files/',
    (gotJ.content || '').includes(`${PREFIX}/api/files/abc.jpg`), (gotJ.content || '').slice(0, 160))

  // 把带前缀的正文原样存回去（模拟编辑器保存）
  await viaSocket(`${PREFIX}/api/notes/${created.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: gotJ.content, updatedAt: gotJ.updatedAt }),
  })

  // 用端口入口读回来：前缀应该已经被剥掉，库里是干净的
  const plain = await viaPort(`/api/notes/${created.id}`)
  let plainJ = {}
  try { plainJ = JSON.parse(plain.body) } catch { /* ignore */ }
  ok('库里存的是干净的 /api/files/（没被前缀污染）',
    plainJ.content === raw, plainJ.content?.slice(0, 160))

  console.log('\n【5】端口入口完全不受影响')
  const ph = await viaPort('/api/health')
  let phJ = {}
  try { phJ = JSON.parse(ph.body) } catch { /* ignore */ }
  ok('端口 health 200 + JSON', ph.status === 200 && phJ.ok === true)
  ok('端口入口 via=port', phJ.gateway?.via === 'port')
  ok('端口入口 requestPrefix 为空', !phJ.gateway?.requestPrefix)
  ok('端口入口 gateway.ready=true（socket 也在监听）', phJ.gateway?.ready === true)
  const ppage = await viaPort('/')
  ok('端口首页 200 且引用相对 assets', ppage.status === 200 && /src="\.\/assets\//.test(ppage.body))

  console.log('\n【6】附件上传返回值')
  const fd = new FormData()
  fd.append('file', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 't.png')
  const up = await fetch(BASE + `/api/${created.id}/attachments`, { method: 'POST', body: fd })
  // FormData 走的是端口，返回的应该是无前缀的
  const upJ = await up.json().catch(() => ({}))
  ok('端口入口上传返回无前缀 url', (upJ.url || '').startsWith('/api/files/'), String(upJ.url))

  console.log('\n【7】URL 字段必须带网关前缀（2.2.4 的两个破图/丢入口的真凶）')
  const pj = JSON.parse((await viaSocket(`${PREFIX}/api/plugins`)).body)
  const badUI = (Array.isArray(pj) ? pj : pj.plugins || []).filter((p) => p.uiUrl && !p.uiUrl.startsWith(PREFIX + '/'))
  ok('插件 uiUrl 全部带前缀（否则动态 import 404 → 全部激活失败 → 顶栏不出现扩展入口）', badUI.length === 0, badUI.map((p) => p.id + ':' + p.uiUrl).join(' '))

  const nl = JSON.parse((await viaSocket(`${PREFIX}/api/notes`)).body)
  const imgs = (Array.isArray(nl) ? nl : nl.notes || []).flatMap((n) => n.images || [])
  ok('卡片图片字段非空（刚才上传过一张）', imgs.length > 0, String(imgs.length))
  const badImg = imgs.filter((i) => !i.url.startsWith(PREFIX + '/') || (i.thumbUrl && !i.thumbUrl.startsWith(PREFIX + '/')))
  ok('卡片 url / thumbUrl 全部带前缀（否则卡片墙破图）', badImg.length === 0, JSON.stringify(badImg))
  if (imgs[0]) {
    const r = await viaSocket(imgs[0].thumbUrl || imgs[0].url)
    ok('按这个地址真能取到图', r.status === 200 && /image/.test(r.headers['content-type'] || ''), `${r.status} ${r.headers['content-type']}`)
  }

  console.log(`\n通过 ${pass} 项，失败 ${fails.length} 项`)
  if (fails.length) { console.log('失败：', fails.join(' / ')); process.exitCode = 1 }
}

main()
  .catch((e) => { console.error('脚本异常：', e.message); process.exitCode = 1 })
  .finally(() => {
    try { child?.kill('SIGKILL') } catch { /* ignore */ }
    setTimeout(() => process.exit(process.exitCode || 0), 300)
  })
