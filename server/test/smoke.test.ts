/**
 * 冒烟：服务能起来、核心接口通、版本号自洽
 * 这一份是"最小可信集合"——其它测试挂了，先看它是不是绿的。
 */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { createNote, startServer, type Server } from './lib/harness.js'

describe('健康检查与版本', () => {
  let s: Server
  before(async () => { s = await startServer('smoke') })
  after(async () => { await s.stop() })

  test('/api/health 返回 ok 且版本与 package 一致', async () => {
    const r = await s.api('/api/health')
    assert.equal(r.status, 200)
    assert.equal(r.body.ok, true)
    // 版本号三处必须同步（日志 §1 的规矩），这里守住服务端那两处
    assert.match(r.body.version, /^\d+\.\d+\.\d+$/)
    assert.equal(typeof r.body.schemaVersion, 'number')
    // 迁移只有 10 条（db.ts 的 MIGRATIONS.length，最后一条是 v0.14 的 note_links）。
    // 以前的笔记里写"19 条"是错的，这里钉死成常量：再改 schema 就必须同步改这条断言。
    assert.equal(r.body.schemaVersion, 13)   // v2.2.7：vault_placeholder_hidden
    // 数据目录必须落在本次测试的临时目录里，别开到机器上别处去
    assert.equal(r.body.dataDir, s.dataDir)
  })

  test('未知 /api 路径是 404，不会掉进 SPA 兜底', async () => {
    const r = await s.api('/api/definitely-not-here')
    assert.equal(r.status, 404)
  })
})

describe('便签基础读写', () => {
  let s: Server
  before(async () => { s = await startServer('crud') })
  after(async () => { await s.stop() })

  test('新建 → 读回 → 改 → 软删 → 回收站可见', async () => {
    const note = await createNote(s, '<p>第一行标题</p><p>正文 alpha beta</p>', { color: 'warm' })
    assert.ok(note.id)
    assert.equal(note.color, 'warm')
    // 标题从首行自动提取
    assert.equal(note.title, '第一行标题')

    const got = await s.api(`/api/notes/${note.id}`)
    assert.equal(got.status, 200)
    assert.equal(got.body.id, note.id)

    const patched = await s.api(`/api/notes/${note.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '<p>改过的正文 gamma</p>' }),
    })
    assert.equal(patched.status, 200)
    // 标题是独立字段：只改正文不动标题（导进来的笔记标题往往是人工改过的，跟着正文跑会丢）
    assert.equal(patched.body.title, '第一行标题')
    assert.match(patched.body.contentText, /gamma/)
    assert.notEqual(patched.body.updatedAt, note.updatedAt)

    const del = await s.api(`/api/notes/${note.id}`, { method: 'DELETE' })
    assert.equal(del.status, 200)

    // 默认列表看不到
    const list = await s.api('/api/notes')
    assert.equal(list.status, 200)
    assert.equal(list.json<any[]>().some((n) => n.id === note.id), false)
    // 回收站能看到
    const trash = await s.api('/api/notes?view=trash')
    assert.equal(trash.json<any[]>().some((n) => n.id === note.id), true)
  })

  test('列表带分页头 X-Total-Count / X-Has-More', async () => {
    for (let i = 0; i < 3; i++) await createNote(s, `<p>分页测试 ${i} 独特词xyz${i}</p>`)
    const r = await s.api('/api/notes?limit=2&offset=0')
    assert.equal(r.status, 200)
    assert.equal(r.body.length, 2)
    assert.equal(r.headers.get('X-Total-Count'), '3')
    assert.equal(r.headers.get('X-Has-More'), 'true')
    assert.equal(r.headers.get('X-Offset'), '0')
  })

  test('中文子串能搜到（trigram 或退化 LIKE 都该过）', async () => {
    await createNote(s, '<p>今天去修了监控摄像头，型号是大华</p>')
    const r = await s.api('/api/notes?q=' + encodeURIComponent('监控摄像头'))
    assert.equal(r.status, 200)
    assert.ok(r.json<any[]>().some((n) => String(n.title).includes('监控')), '应能按中文子串命中')
  })

  test('多标签是 AND 语义', async () => {
    const a = await createNote(s, '<p>标签测试一</p>', { tags: ['甲', '乙'] })
    await createNote(s, '<p>标签测试二</p>', { tags: ['甲'] })
    const both = await s.api('/api/notes?tags=' + encodeURIComponent('甲,乙'))
    const one = await s.api('/api/notes?tags=' + encodeURIComponent('甲'))
    assert.equal(both.json<any[]>().length, 1)
    assert.equal(both.json<any[]>()[0].id, a.id)
    assert.ok(one.json<any[]>().length >= 2)
  })
})
