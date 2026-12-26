/**
 * 杂项接口（v1.9）
 * ------------------------------------------------------------------
 * 前面几份文件是按"功能"切的，这里收口剩下几条不能漏的边框：
 *   - 附件按文件名取（导出、公开页、编辑器里都靠它，路径穿越必须挡住）
 *   - 列表分页头（前端"能不能再拉一页"完全依赖这三个头）
 *   - 主题目录（3 套内置，token 必须齐全，否则首屏闪一下无色）
 *   - 开关接口的未知 key
 *   - 插件日志（排障入口，空日志也要回 200 而不是 500）
 */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { createNote, startServer, uploadAttachment, uploadPlugin, type Server } from './lib/harness.js'
import { goodPluginZip } from './lib/zip.js'

/** 取原始字节：api() 会把 body 当文本读，二进制/图片要走真 fetch */
async function raw(s: Server, p: string) {
  const res = await fetch(s.url + p)
  return { status: res.status, headers: res.headers, buf: Buffer.from(await res.arrayBuffer()) }
}

describe('附件按文件名取 + 列表分页 + 主题 + 开关', () => {
  let s: Server
  let noteId = ''
  let filename = ''
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x11, 0x22, 0x33, 0x44])

  before(async () => {
    s = await startServer('misc')
    const n = await createNote(s, '<p>带图便签</p>', { title: '带图便签' })
    noteId = n.id
    const up = await uploadAttachment(s, noteId, bytes, 'photo.png')
    assert.equal(up.status, 201, up.text)
    filename = up.body.url.replace('/api/files/', '')
  })
  after(async () => { await s.stop() })

  test('上传返回的 url 真能取回原字节，带 mime 与长缓存', async () => {
    const r = await raw(s, `/api/files/${filename}`)
    assert.equal(r.status, 200)
    assert.deepEqual([...r.buf], [...bytes], '取回的内容要和上传的一模一样')
    assert.match(r.headers.get('content-type') || '', /image\/png/)
    assert.match(r.headers.get('cache-control') || '', /max-age/)
  })

  test('不存在的文件 404；带路径穿越的文件名也只能落到附件目录里', async () => {
    assert.equal((await s.api('/api/files/nope.png')).status, 404)
    // basename() 会砍掉前缀，所以这里只会去附件目录找 "passwd"，找不到就 404
    const escape = await s.api('/api/files/..%2F..%2Fetc%2Fpasswd')
    assert.equal(escape.status, 404)
  })

  test('列表分页：limit 生效，三个响应头自洽', async () => {
    for (let i = 0; i < 3; i++) await createNote(s, `<p>分页第 ${i} 条</p>`)

    const p1 = await s.api('/api/notes?limit=2')
    assert.equal(p1.body.length, 2)
    const total = Number(p1.headers.get('x-total-count'))
    assert.ok(total >= 4, `总数应该 >= 4，实际 ${total}`)
    assert.equal(p1.headers.get('x-has-more'), 'true')
    assert.equal(p1.headers.get('x-offset'), '0')

    const p2 = await s.api(`/api/notes?limit=2&offset=${total - 1}`)
    assert.equal(p2.body.length, 1)
    assert.equal(p2.headers.get('x-has-more'), 'false', '最后一页 hasMore 必须是 false')

    // 两页之间不能有重复
    const ids1 = p1.body.map((n: any) => n.id)
    const ids2 = (await s.api('/api/notes?limit=2&offset=2')).body.map((n: any) => n.id)
    assert.equal(ids1.some((id: string) => ids2.includes(id)), false)
  })

  test('标签过滤：单标签、多标签 AND、标签不存在给空数组', async () => {
    const a = await createNote(s, '<p>甲乙都有</p>', { tags: ['甲', '乙'] })
    await createNote(s, '<p>只有甲</p>', { tags: ['甲'] })

    const onlyA = await s.api(`/api/notes?tag=${encodeURIComponent('甲')}`)
    assert.equal(onlyA.body.length >= 2, true)

    const both = await s.api(`/api/notes?tags=${encodeURIComponent('甲')},${encodeURIComponent('乙')}`)
    assert.deepEqual(both.body.map((n: any) => n.id), [a.id])

    const ghost = await s.api(`/api/notes?tag=${encodeURIComponent('没有这个标签')}`)
    assert.equal(ghost.status, 200)
    assert.deepEqual(ghost.body, [])
  })

  test('搜索：命中标题/正文都算，带 snippet；回收站里的搜不到', async () => {
    await createNote(s, '<p>正文里藏着哈密瓜三个字</p>')
    const hit = await s.api(`/api/notes?q=${encodeURIComponent('哈密瓜')}`)
    assert.equal(hit.status, 200)
    assert.equal(hit.body.length, 1)
    assert.match(hit.body[0].snippet, /哈密瓜/)

    const gone = hit.body[0].id
    await s.api(`/api/notes/${gone}`, { method: 'DELETE' })
    assert.deepEqual((await s.api(`/api/notes?q=${encodeURIComponent('哈密瓜')}`)).body, [],
      '回收站里的不该出现在搜索结果里')
  })

  test('主题：内置四套都在；内置三套必须写全，精简主题允许只给主色', async () => {
    const list = await s.api('/api/themes')
    assert.equal(list.status, 200)
    const ids = list.body.themes.map((t: any) => t.id)
    for (const id of ['default', 'eye-care', 'contrast', 'blue']) assert.ok(ids.includes(id), `缺主题 ${id}`)
    // 2.1.1 起 theme.ts 会从 accent 推导子集，所以"写全"只对默认/护眼/高对比做硬要求；
    // 其余主题（blue / 用户自己丢进 data/themes 的）只要 light/dark 各有 2 个以上就算有效，缺的由推导 + CSS 默认兜。
    const FULL = ['default', 'eye-care', 'contrast']
    for (const t of list.body.themes) {
      for (const mode of ['light', 'dark']) {
        const n = Object.keys(t.tokens?.[mode] || {}).length
        if (FULL.includes(t.id)) assert.ok(n >= 38, `${t.id} 的 ${mode} token 太少：${n}`)
        else assert.ok(n >= 2, `${t.id} 的 ${mode} token 少于 2，会被后端丢弃：${n}`)
      }
    }
    assert.equal(list.body.themes[0].id, 'default', 'default 永远排第一')

    const one = await s.api('/api/themes/eye-care')
    assert.equal(one.status, 200)
    assert.equal(one.body.id, 'eye-care')
    assert.equal((await s.api('/api/themes/no-such')).status, 404)
  })

  test('开关接口：GET 带定义表；PATCH 未知 key 400；空 key 400', async () => {
    const get = await s.api('/api/settings')
    assert.equal(get.status, 200)
    assert.ok(Array.isArray(get.body.definitions))
    assert.equal(typeof get.body.flags.share, 'boolean')

    const bad = await s.api('/api/settings/flags', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'made-up-flag', value: true }),
    })
    assert.equal(bad.status, 400)

    const empty = await s.api('/api/settings/flags', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value: true }),
    })
    assert.equal(empty.status, 400)
  })
})

describe('插件日志', () => {
  let s: Server
  before(async () => {
    s = await startServer('misc-log')
    await uploadPlugin(s, goodPluginZip({ id: 'log-plug' }))
  })
  after(async () => { await s.stop() })

  test('日志接口：空日志回 200 空数组，不是 500', async () => {
    const r = await s.api('/api/plugins/log-plug/logs')
    assert.equal(r.status, 200)
    assert.ok(Array.isArray(r.body))
  })

  test('?download=1 给纯文本附件；插件不存在 404', async () => {
    const r = await s.api('/api/plugins/log-plug/logs?download=1')
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-type') || '', /text\/plain/)
    assert.match(r.headers.get('content-disposition') || '', /attachment/)

    assert.equal((await s.api('/api/plugins/no-such/logs')).status, 404)
  })
})

describe('公开页里的图片只放行这条分享主人的附件', () => {
  let s: Server
  before(async () => { s = await startServer('misc-share-file') })
  after(async () => { await s.stop() })

  test('分享便签里的图能匿名打开，别的便签的图打不开', async () => {
    const mine = await createNote(s, '<p>分享带图</p>')
    const up = await uploadAttachment(s, mine.id, Buffer.from('PNGDATA-1234'), 'mine.png')
    const mineFile = up.body.url.replace('/api/files/', '')

    const other = await createNote(s, '<p>不分享的便签</p>')
    const up2 = await uploadAttachment(s, other.id, Buffer.from('SECRET'), 'other.png')
    const otherFile = up2.body.url.replace('/api/files/', '')

    const share = await s.api('/api/shares', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'note', id: mine.id }),
    })
    assert.equal(share.status, 201)
    const slug = share.body.slug

    const ok = await raw(s, `/p/${slug}/files/${mineFile}`)
    assert.equal(ok.status, 200, '分享里的图必须能显示')
    assert.equal(ok.buf.toString(), 'PNGDATA-1234')

    const denied = await raw(s, `/p/${slug}/files/${otherFile}`)
    assert.equal(denied.status, 404, '不许借这条分享读到别人的附件')
  })
})
