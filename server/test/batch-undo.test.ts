/**
 * 批量操作 + 撤销（v0.6 / v0.7）
 * ------------------------------------------------------------------
 * 批量操作最容易出两种错：**半成功**（前两条改了后面抛异常）和**撤销不干净**
 * （一律恢复成同一个值，把"原本就是归档的那条"也给改了）。这两点都在这里钉死。
 * 撤销是消费式的：同一个 token 点第二次必须 410，否则连点会把状态抖来抖去。
 */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { createNote, startServer, type Server } from './lib/harness.js'

const post = (s: Server, path: string, body: unknown) =>
  s.api(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

const idsOf = async (s: Server, view = '') => {
  const r = await s.api(`/api/notes${view ? `?view=${view}` : ''}`)
  return (r.body as any[]).map((n) => n.id).sort()
}

describe('批量：归档 / 删除 / 改色 / 恢复 + 撤销', () => {
  let s: Server
  before(async () => { s = await startServer('batch') })
  after(async () => { await s.stop() })

  test('参数校验：动作白名单、ids 与 tag 二选一、标签不存在给 0 而不是 500', async () => {
    assert.equal((await post(s, '/api/notes/batch', { action: 'drop-table', ids: ['x'] })).status, 400)
    assert.equal((await post(s, '/api/notes/batch', { action: 'archive' })).status, 400)

    const ghost = await post(s, '/api/notes/batch', { action: 'archive', tag: '不存在的标签' })
    assert.equal(ghost.status, 200)
    assert.equal(ghost.body.affected, 0)
    assert.match(ghost.body.reason, /标签不存在/)
  })

  test('按标签批量归档 → 撤销逐条回到原状态', async () => {
    const a = await createNote(s, '<p>批一</p>', { tags: ['批'] })
    const b = await createNote(s, '<p>批二</p>', { tags: ['批'] })
    const c = await createNote(s, '<p>不在批里</p>')

    const r = await post(s, '/api/notes/batch', { action: 'archive', tag: '批' })
    assert.equal(r.status, 200)
    assert.equal(r.body.affected, 2)
    assert.ok(r.body.undoToken)

    assert.deepEqual(await idsOf(s, 'archived'), [a.id, b.id].sort())
    assert.deepEqual(await idsOf(s), [c.id])

    const undo = await post(s, `/api/undo/${r.body.undoToken}`, {})
    assert.equal(undo.status, 200)
    assert.equal(undo.body.ok, true)
    assert.equal(undo.body.restored, 2)

    assert.deepEqual(await idsOf(s, 'archived'), [])
    assert.deepEqual(await idsOf(s), [a.id, b.id, c.id].sort())
  })

  test('同一个 token 只能用一次：第二次 410', async () => {
    const n = await createNote(s, '<p>一次性令牌</p>')
    const r = await post(s, '/api/notes/batch', { action: 'archive', ids: [n.id] })
    assert.equal((await post(s, `/api/undo/${r.body.undoToken}`, {})).status, 200)
    const twice = await post(s, `/api/undo/${r.body.undoToken}`, {})
    assert.equal(twice.status, 410)
    assert.match(twice.body.error, /过期|使用/)
    assert.equal((await post(s, '/api/undo/made-up-token', {})).status, 410)
  })

  test('批量进回收站 → 撤销后回收站清空、便签回来', async () => {
    const a = await createNote(s, '<p>删我 1</p>')
    const b = await createNote(s, '<p>删我 2</p>')
    const before = await idsOf(s)

    const r = await post(s, '/api/notes/batch', { action: 'trash', ids: [a.id, b.id] })
    assert.equal(r.body.affected, 2)
    assert.deepEqual(await idsOf(s, 'trash'), [a.id, b.id].sort())

    const undo = await post(s, `/api/undo/${r.body.undoToken}`, {})
    assert.equal(undo.status, 200)
    assert.deepEqual(await idsOf(s, 'trash'), [])
    assert.deepEqual(await idsOf(s), before)
  })

  test('批量改色 → 撤销要逐条回自己的原色，不能统一刷成一个色', async () => {
    const red = await createNote(s, '<p>原来是红</p>', { color: 'rose' })
    const plain = await createNote(s, '<p>原来是默认</p>')
    const blue = await createNote(s, '<p>原来是蓝</p>', { color: 'sky' })

    const r = await post(s, '/api/notes/batch', { action: 'color', ids: [red.id, plain.id, blue.id], color: 'grape' })
    assert.equal(r.body.affected, 3)
    for (const n of [red, plain, blue]) {
      assert.equal((await s.api(`/api/notes/${n.id}`)).body.color, 'grape')
    }

    assert.equal((await post(s, `/api/undo/${r.body.undoToken}`, {})).status, 200)
    assert.equal((await s.api(`/api/notes/${red.id}`)).body.color, 'rose')
    assert.equal((await s.api(`/api/notes/${plain.id}`)).body.color, 'default')
    assert.equal((await s.api(`/api/notes/${blue.id}`)).body.color, 'sky')
  })

  test('批量恢复：从回收站拉回来，撤销能再放回去', async () => {
    const a = await createNote(s, '<p>先删再恢复</p>')
    await s.api(`/api/notes/${a.id}`, { method: 'DELETE' })
    assert.deepEqual(await idsOf(s, 'trash'), [a.id])

    const r = await post(s, '/api/notes/batch', { action: 'restore', ids: [a.id] })
    assert.equal(r.body.affected, 1)
    assert.deepEqual(await idsOf(s, 'trash'), [])

    assert.equal((await post(s, `/api/undo/${r.body.undoToken}`, {})).status, 200)
    assert.deepEqual(await idsOf(s, 'trash'), [a.id], '撤销恢复 = 再放回回收站')
    await s.api(`/api/notes/${a.id}`, { method: 'DELETE', headers: { 'content-type': 'application/json' } })
  })

  test('多个标签取交集（和列表接口同一套语义）', async () => {
    // 清场：把前面的都归档掉，避免干扰计数
    await post(s, '/api/notes/batch', { action: 'archive', ids: await idsOf(s) })

    const both = await createNote(s, '<p>两个标签都有</p>', { tags: ['交集A', '交集B'] })
    const onlyA = await createNote(s, '<p>只有 A</p>', { tags: ['交集A'] })

    const r = await post(s, '/api/notes/batch', { action: 'archive', tags: ['交集A', '交集B'] })
    assert.equal(r.body.affected, 1, '应该只命中同时有两个标签的那条')

    const archived = await idsOf(s, 'archived')
    assert.ok(archived.includes(both.id))
    assert.equal(archived.includes(onlyA.id), false)
    await post(s, `/api/undo/${r.body.undoToken}`, {})
  })

  test('撤销开关关掉：不记录旧值，也不发 token', async () => {
    const n = await createNote(s, '<p>开关关掉时</p>')
    await s.api('/api/settings/flags', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'undo', value: false }),
    })
    const r = await post(s, '/api/notes/batch', { action: 'archive', ids: [n.id] })
    assert.equal(r.body.affected, 1)
    assert.equal(r.body.undoToken, null)
    await s.api('/api/settings/flags', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'undo', value: true }),
    })
  })
})
