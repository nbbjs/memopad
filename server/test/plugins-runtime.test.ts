/**
 * 插件运行时（v0.19 → v0.22）
 * ------------------------------------------------------------------
 * 装包只是把文件放进去；真正跑起来是另一套：vm 里编译 server.js、注册路由、
 * 建 ctx、对外 /x/<id>/ 走 token 校验。这里测的是"跑起来之后"的行为：
 *   - 禁用 → 调用 403、对外地址 403（关掉就是关掉，不是"界面上藏起来"）
 *   - storage 跨调用持久（插件重启/再次调用都读得到）
 *   - 对外路由默认必须带 token，manifest 写了 public:true 才放行
 *   - assets 不能越界读文件
 */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { createNote, startServer, uploadPlugin, type Server } from './lib/harness.js'
import { makeZip } from './lib/zip.js'

const SERVER_JS = `
module.exports = {
  init(ctx) {
    ctx.routes.get('/hello', () => ({ status: 200, body: 'hi from plugin' }))
    ctx.routes.get('/note/:id', (req) => {
      const n = ctx.notes.get(req.params.id)
      return { status: n ? 200 : 404, body: JSON.stringify({ title: n ? n.title : null }) }
    })
  },
  onCall(ctx, method, args) {
    if (method === 'echo') return { echo: args }
    if (method === 'setKey') { ctx.storage.set('k', args.v); return ctx.storage.get('k') }
    if (method === 'getKey') return ctx.storage.get('k', 'fallback')
    if (method === 'boom') throw new Error('故意炸的')
    throw new Error('未知方法: ' + method)
  },
}
`

const manifestOf = (id: string, extra: Record<string, unknown> = {}) => JSON.stringify({
  id,
  name: `运行时插件 ${id}`,
  version: '1.0.0',
  main: 'ui.js',
  server: 'server.js',
  permissions: ['notes', 'routes', 'storage', 'time'],
  ...extra,
}, null, 2)

const zipOf = (id: string, extra: Record<string, unknown> = {}) => makeZip([
  { name: 'manifest.json', data: manifestOf(id, extra) },
  { name: 'ui.js', data: 'export default { mount() {} }\n' },
  { name: 'server.js', data: SERVER_JS },
])

describe('插件运行时：启用 / 调用 / 设置 / 存储', () => {
  let s: Server
  before(async () => { s = await startServer('plugin-rt') })
  after(async () => { await s.stop() })

  const pid = 'rt-plug'
  const call = (method: string, args?: unknown) =>
    s.api(`/api/plugins/${pid}/call`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method, args }),
    })

  test('装完默认启用（用户装插件就是为了用它），并带一个对外令牌', async () => {
    const r = await uploadPlugin(s, zipOf(pid))
    assert.equal(r.status, 200, r.text)
    assert.equal(r.body.action, 'installed')

    const list = await s.api('/api/plugins')
    const me = list.body.find((p: any) => p.id === pid)
    // installer 里是 INSERT ... enabled=1 ON CONFLICT DO NOTHING：
    // 新装默认开，升级不会把用户手动关掉的插件又打开
    assert.equal(me.enabled, true)
    assert.equal(me.hasServer, true)
    assert.ok(me.routeToken, '有服务端逻辑的插件应该带一个对外令牌')
  })

  test('call 能拿到返回值，参数原样传进去；插件抛错变成 ok:false', async () => {
    const r = await call('echo', { a: 1, s: '文字', deep: { ok: true } })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.body.ok, true)
    assert.deepEqual(r.body.data.echo, { a: 1, s: '文字', deep: { ok: true } })

    assert.equal((await call('')).status, 400, '没给 method 要 400')
    const boom = await call('boom')
    assert.equal(boom.status, 500)
    assert.equal(boom.body.ok, false)
    assert.match(boom.body.error, /故意炸的/)
  })

  test('storage 跨调用持久，缺省值生效', async () => {
    assert.equal((await call('getKey')).body.data, 'fallback')
    assert.equal((await call('setKey', { v: { n: 42 } })).body.data.n, 42)
    assert.equal((await call('getKey')).body.data.n, 42)
  })

  test('设置：写入能读回，列表里也带着', async () => {
    const r = await s.api(`/api/plugins/${pid}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ settings: { siteName: '我的博客' } }),
    })
    assert.equal(r.status, 200)
    assert.deepEqual(r.body.settings, { siteName: '我的博客' })

    const list = await s.api('/api/plugins')
    const me = list.body.find((p: any) => p.id === pid)
    assert.deepEqual(me.settings, { siteName: '我的博客' })
  })

  test('禁用之后：call 403，对外地址也 403（不是只在前端藏起来）', async () => {
    const list = await s.api('/api/plugins')
    const token = list.body.find((p: any) => p.id === pid).routeToken
    assert.equal((await s.api(`/x/${pid}/hello?token=${token}`)).status, 200, '启用时应该能访问')

    await s.api(`/api/plugins/${pid}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    })
    assert.equal((await call('echo')).status, 403)
    assert.equal((await s.api(`/x/${pid}/hello?token=${token}`)).status, 403)
  })
})

describe('插件对外路由与静态资源', () => {
  let s: Server
  let token = ''
  const pid = 'x-plug'
  before(async () => {
    s = await startServer('plugin-x')
    await uploadPlugin(s, zipOf(pid))
    await s.api(`/api/plugins/${pid}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    const list = await s.api('/api/plugins')
    token = list.body.find((p: any) => p.id === pid).routeToken
  })
  after(async () => { await s.stop() })

  test('没写 public：不带 token 401，带错 token 401，带对 200', async () => {
    assert.equal((await s.api(`/x/${pid}/hello`)).status, 401)
    assert.equal((await s.api(`/x/${pid}/hello?token=wrong`)).status, 401)
    const ok = await s.api(`/x/${pid}/hello?token=${token}`)
    assert.equal(ok.status, 200)
    assert.match(ok.text, /hi from plugin/)
  })

  test('token 也可以走请求头（webhook 之类不方便带 query 的场景）', async () => {
    const r = await s.api(`/x/${pid}/hello`, { headers: { 'x-memopad-token': token } })
    assert.equal(r.status, 200)
  })

  test('路由参数与插件侧 ctx 都通：/note/:id 真能读出便签', async () => {
    const n = await createNote(s, '<p>给插件读的便签</p>', { title: '插件能读到我' })
    const r = await s.api(`/x/${pid}/note/${n.id}?token=${token}`)
    assert.equal(r.status, 200)
    assert.equal(JSON.parse(r.text).title, '插件能读到我')

    const missing = await s.api(`/x/${pid}/note/no-such?token=${token}`)
    assert.equal(missing.status, 404)
  })

  test('插件没定义的路由 → 404；不存在的插件 → 404', async () => {
    assert.equal((await s.api(`/x/${pid}/nope?token=${token}`)).status, 404)
    assert.equal((await s.api('/x/no-such-plugin/hello')).status, 404)
  })

  test('重置令牌：旧 token 立刻失效', async () => {
    const r = await s.api(`/api/plugins/${pid}/rotate-token`, { method: 'POST' })
    assert.equal(r.status, 200)
    assert.ok(r.body.token)
    assert.notEqual(r.body.token, token)
    assert.equal((await s.api(`/x/${pid}/hello?token=${token}`)).status, 401)
    assert.equal((await s.api(`/x/${pid}/hello?token=${r.body.token}`)).status, 200)
    token = r.body.token
  })

  test('静态资源：正常取到 ui.js，越界路径 404', async () => {
    const js = await s.api(`/api/plugins/${pid}/assets/ui.js`)
    assert.equal(js.status, 200)
    assert.match(js.headers.get('content-type') || '', /javascript/)
    assert.match(js.text, /export default/)

    // 编码过的 ../ 也要被挡住（解码后 resolve 越界）
    const escape = await s.api(`/api/plugins/${pid}/assets/..%2Fmanifest.json`)
    assert.equal(escape.status, 404)
    const abs = await s.api(`/api/plugins/${pid}/assets/%2Fetc%2Fpasswd`)
    assert.equal(abs.status, 404)
  })
})

describe('插件对外路由：public 插件不需要 token', () => {
  let s: Server
  before(async () => { s = await startServer('plugin-public') })
  after(async () => { await s.stop() })

  test('manifest 声明 public:true 之后匿名可访问', async () => {
    const pid = 'pub-plug'
    const r = await uploadPlugin(s, zipOf(pid, { public: true }))
    assert.equal(r.status, 200, r.text)
    await s.api(`/api/plugins/${pid}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    const page = await s.api(`/x/${pid}/hello`)
    assert.equal(page.status, 200)
    assert.match(page.text, /hi from plugin/)
  })
})
