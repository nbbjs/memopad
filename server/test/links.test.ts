/**
 * 双链（v0.14）
 * ------------------------------------------------------------------
 * `[[标题]]` → note_links 一条边。这里盯的是三类容易坏的地方：
 *   1) 顺序：先写引用、后建目标（resyncInbound）；先建目标、后写引用（syncLinks）
 *   2) 改名：目标改名后，别人正文里的 [[旧名]] 要跟着改，边不能断
 *   3) 收尾：正文里删掉引用 / 目标进回收站，边不能还挂着（否则反链里出现幽灵）
 */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { createNote, startServer, type Server } from './lib/harness.js'

describe('双链：出链 / 反链 / 改名 / 失效', () => {
  let s: Server
  before(async () => { s = await startServer('links') })
  after(async () => { await s.stop() })

  const linksOf = async (id: string) => {
    const r = await s.api(`/api/notes/${id}/links`)
    assert.equal(r.status, 200, r.text)
    return r.body as { out: Array<{ id: string; title: string }>; back: Array<{ id: string; title: string }> }
  }

  test('先有目标、后写引用：出链与反链都对得上', async () => {
    const target = await createNote(s, '<p>我是被引用的目标</p>', { title: '目标便签' })
    const src = await createNote(s, '<p>这里引用 [[目标便签]] 一下</p>')

    const fromSrc = await linksOf(src.id)
    assert.deepEqual(fromSrc.out.map((x) => x.id), [target.id])
    assert.deepEqual(fromSrc.back, [])

    const fromTarget = await linksOf(target.id)
    assert.deepEqual(fromTarget.back.map((x) => x.id), [src.id])
    assert.deepEqual(fromTarget.out, [])
  })

  test('先写引用、后建目标：新便签一出现，旧正文的边自动补上', async () => {
    const src = await createNote(s, '<p>提前引用 [[未来的笔记]]</p>')
    assert.deepEqual((await linksOf(src.id)).out, [], '目标还不存在时不该有边')

    const later = await createNote(s, '<p>现在才写出来</p>', { title: '未来的笔记' })
    assert.deepEqual((await linksOf(src.id)).out.map((x) => x.id), [later.id])
    assert.deepEqual((await linksOf(later.id)).back.map((x) => x.id), [src.id])
  })

  test('目标改名：引用方正文跟着改，边不断', async () => {
    const target = await createNote(s, '<p>会被改名</p>', { title: '老名字' })
    const src = await createNote(s, '<p>引用 [[老名字]]</p>')

    const r = await s.api(`/api/notes/${target.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '新名字' }),
    })
    assert.equal(r.status, 200)

    const srcNote = await s.api(`/api/notes/${src.id}`)
    assert.match(srcNote.body.content, /\[\[新名字\]\]/)
    assert.doesNotMatch(srcNote.body.content, /老名字/)

    assert.deepEqual((await linksOf(src.id)).out.map((x) => x.id), [target.id])
    assert.deepEqual((await linksOf(target.id)).back.map((x) => x.id), [src.id])
  })

  test('正文里删掉引用：边跟着消失（不留幽灵）', async () => {
    const target = await createNote(s, '<p>即将被取消引用</p>', { title: '取消引用的目标' })
    const src = await createNote(s, '<p>先引用 [[取消引用的目标]]</p>')
    assert.equal((await linksOf(src.id)).out.length, 1)

    await s.api(`/api/notes/${src.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '<p>不再引用了</p>' }),
    })
    assert.deepEqual((await linksOf(src.id)).out, [])
    assert.deepEqual((await linksOf(target.id)).back, [])
  })

  test('目标进回收站：反链与出链都不再显示它', async () => {
    const target = await createNote(s, '<p>会被删的目标</p>', { title: '删掉的目标' })
    const src = await createNote(s, '<p>引用 [[删掉的目标]]</p>')
    assert.equal((await linksOf(src.id)).out.length, 1)

    await s.api(`/api/notes/${target.id}`, { method: 'DELETE' })
    assert.deepEqual((await linksOf(src.id)).out, [])

    // 恢复回来，边又出现（边本身没被删，只是读取时过滤）
    await s.api(`/api/notes/${target.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ restore: true }),
    })
    assert.deepEqual((await linksOf(src.id)).out.map((x) => x.id), [target.id])
  })

  test('去重、自引用、空标题：都不该产生奇怪的边', async () => {
    const me = await createNote(s, '<p>自己引用自己 [[自引用的便签]]</p>', { title: '自引用的便签' })
    assert.deepEqual((await linksOf(me.id)).out, [], '不该有指向自己的边')

    const target = await createNote(s, '<p>被引用两次</p>', { title: '重复引用目标' })
    const dup = await createNote(s, '<p>第一次 [[重复引用目标]] 第二次 [[重复引用目标]]</p>')
    assert.equal((await linksOf(dup.id)).out.length, 1, '同一标题写两次只算一条边')
    assert.equal((await linksOf(target.id)).back.length, 1)

    const empty = await createNote(s, '<p>空括号 [[]] 和 [[   ]] 都不算</p>')
    assert.deepEqual((await linksOf(empty.id)).out, [])
  })

  test('查不存在的便签的链接 → 404', async () => {
    assert.equal((await s.api('/api/notes/no-such-note/links')).status, 404)
  })
})
