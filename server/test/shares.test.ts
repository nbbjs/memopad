/**
 * 分享与公开页（v0.9 / v0.10）
 * ------------------------------------------------------------------
 * 分享是"把数据发出去"，所以每条断言都在守边界：
 *   - 撤销之后那一刻起就必须 404（不能靠缓存拖一段时间）
 *   - 总开关关掉，存量链接立即失效
 *   - 口令页在没解锁前不能泄露正文；错口令要 401，不能"错三次也能看"
 *   - 分享的便签被删掉，链接跟着失效
 */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { createNote, startServer, type Server } from './lib/harness.js'

describe('分享：创建 / 访问 / 口令 / 撤销', () => {
  let s: Server
  let noteId = ''
  let slug = ''

  before(async () => {
    s = await startServer('share')
    const n = await createNote(s, '<h2>分享出去的笔记</h2><p>正文里有秘密词 pineapple</p>', { tags: ['公开'] })
    noteId = n.id
  })
  after(async () => { await s.stop() })

  test('创建 note 分享 → 返回 slug 与 /p/ 地址', async () => {
    const r = await s.api('/api/shares', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'note', id: noteId }),
    })
    assert.equal(r.status, 201, r.text)
    assert.ok(r.body.slug)
    assert.equal(r.body.url, `/p/${r.body.slug}`)
    assert.equal(r.body.hasPassword, false)
    slug = r.body.slug
  })

  test('kind / id 校验：非法 kind 400，便签不存在 404', async () => {
    const bad = await s.api('/api/shares', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'everything', id: noteId }),
    })
    assert.equal(bad.status, 400)

    const missing = await s.api('/api/shares', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'note', id: 'no-such-note' }),
    })
    assert.equal(missing.status, 404)
  })

  test('公开页：不登录也能看，正文与标题都在', async () => {
    const r = await s.api(`/p/${slug}`)
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-type') || '', /html/)
    assert.match(r.text, /分享出去的笔记/)
    assert.match(r.text, /pineapple/)
    assert.match(r.text, /#公开/)
    assert.equal(r.headers.get('cache-control'), 'no-store', '撤销后必须立刻失效，不能缓存公开页')
  })

  test('JSON 形态：同一份数据，字段可读', async () => {
    const r = await s.api(`/p/${slug}.json`)
    assert.equal(r.status, 200)
    assert.equal(r.body.kind, 'note')
    assert.equal(r.body.note.id, noteId)
    assert.match(JSON.stringify(r.body), /pineapple/)
  })

  test('浏览量会涨，列表里能看到', async () => {
    await s.api(`/p/${slug}`)
    const list = await s.api('/api/shares')
    const mine = list.body.find((x: any) => x.slug === slug)
    assert.ok(mine.views >= 1)
    assert.equal(mine.hasPassword, false)
  })

  test('撤销后：公开页与 JSON 立刻 404', async () => {
    const del = await s.api(`/api/shares/${slug}`, { method: 'DELETE' })
    assert.equal(del.status, 200)
    assert.equal((await s.api(`/p/${slug}`)).status, 404)
    assert.equal((await s.api(`/p/${slug}.json`)).status, 404)
    const list = await s.api('/api/shares')
    assert.equal(list.body.some((x: any) => x.slug === slug), false)
  })

  test('总开关关掉：创建 403，存量链接 404（这是"关掉"该有的语义）', async () => {
    const made = await s.api('/api/shares', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'note', id: noteId }),
    })
    assert.equal(made.status, 201)
    const liveSlug = made.body.slug

    const off = await s.api('/api/settings/flags', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'share', value: false }),
    })
    assert.equal(off.status, 200)

    const created = await s.api('/api/shares', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'note', id: noteId }),
    })
    assert.equal(created.status, 403)
    assert.equal((await s.api(`/p/${liveSlug}`)).status, 404)

    // 开回来，存量链接又活了（关闭是开关，不是删除）
    await s.api('/api/settings/flags', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'share', value: true }),
    })
    assert.equal((await s.api(`/p/${liveSlug}`)).status, 200)
    await s.api(`/api/shares/${liveSlug}`, { method: 'DELETE' })
  })
})

describe('分享口令', () => {
  let s: Server
  let noteId = ''
  before(async () => {
    s = await startServer('share-pw')
    const n = await createNote(s, '<p>带口令的内容 secretword</p>')
    noteId = n.id
  })
  after(async () => { await s.stop() })

  const setFlag = (key: string, value: boolean) =>
    s.api('/api/settings/flags', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, value }),
    })

  test('开关没开时加口令 → 403（不能"悄悄忽略"，那比报错危险）', async () => {
    const r = await s.api('/api/shares', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'note', id: noteId, password: 'abcd' }),
    })
    assert.equal(r.status, 403)
    assert.match(r.body.error, /口令/)
  })

  test('开了之后：长度校验 + 未解锁看不到正文 + 错口令 401 + 对口令放行', async () => {
    assert.equal((await setFlag('sharePassword', true)).status, 200)

    const short = await s.api('/api/shares', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'note', id: noteId, password: 'abc' }),
    })
    assert.equal(short.status, 400)
    assert.match(short.body.error, /4–32/)

    const made = await s.api('/api/shares', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'note', id: noteId, password: 'open-sesame' }),
    })
    assert.equal(made.status, 201)
    assert.equal(made.body.hasPassword, true)
    const slug = made.body.slug

    // 没解锁：拿到的是口令页，正文和标题都不能带出来（标题=正文首行，一样是泄露）
    const locked = await s.api(`/p/${slug}`)
    assert.equal(locked.status, 200)
    assert.match(locked.text, /需要口令/)
    assert.doesNotMatch(locked.text, /secretword/)

    // JSON 接口被锁时也必须回 JSON（回一整页 HTML，脚本只会解析失败）
    const lockedJson = await s.api(`/p/${slug}.json`)
    assert.equal(lockedJson.status, 401)
    assert.equal(lockedJson.body.locked, true)

    const wrong = await s.api(`/p/${slug}/unlock`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ password: 'nope' }).toString(),
    })
    assert.equal(wrong.status, 401)

    const ok = await s.api(`/p/${slug}/unlock`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ password: 'open-sesame' }).toString(),
    })
    assert.equal(ok.status, 302)
    assert.equal(ok.headers.get('location'), `/p/${slug}`)

    // cookie 由 harness 自动带上，此时应能看到正文
    const after = await s.api(`/p/${slug}`)
    assert.match(after.text, /secretword/)
  })

  test('分享的便签被删掉 → 公开页给"已删除"而不是 500', async () => {
    const n = await createNote(s, '<p>马上要被删</p>')
    const made = await s.api('/api/shares', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'note', id: n.id }),
    })
    assert.equal(made.status, 201)
    await s.api(`/api/notes/${n.id}`, { method: 'DELETE' })
    const page = await s.api(`/p/${made.body.slug}`)
    assert.equal(page.status, 200)
    assert.match(page.text, /已经被删除|移入回收站/)
  })
})
