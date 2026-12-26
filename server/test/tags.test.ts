/**
 * 标签管理（v0.5 → v0.7）
 * ----------------------------------------------------------------
 * 标签是便签的"第二套索引"，所以这组测试盯的都是**引用关系别丢**：
 *   - 合并之后便签还在、标签并成一个、重复打标签不产生重复行
 *   - 删标签只解绑，绝不连带删便签（这是最容易被"顺手"写错的地方）
 *   - 开关关掉时是"功能不可见"（返回默认值 / 静默忽略），不是接口报错
 */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { createNote, startServer, type Server } from './lib/harness.js'

const setFlag = (s: Server, key: string, value: boolean) =>
  s.api('/api/settings/flags', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key, value }),
  })

describe('标签：列表 / 改名 / 颜色 / 排序', () => {
  let s: Server
  before(async () => { s = await startServer('tags') })
  after(async () => { await s.stop() })

  let tagId = ''

  test('列表带使用次数；正文里的 #xxx 目前只是文字，不算标签', async () => {
    await createNote(s, '<p>正文里出现 #维修 但它只是文字</p>')
    await createNote(s, '<p>只有标签字段</p>', { tags: ['维修', '工作'] })
    const list = await s.api('/api/tags')
    assert.equal(list.status, 200)
    const weixiu = list.body.find((t: any) => t.name === '维修')
    assert.ok(weixiu, '标签字段里的"维修"必须登记')
    // 当前设计：标签只来自便签的 tags 字段，正文里的 # 不做解析（前后端都没有这段逻辑）。
    // 这条钉住现状，哪天要改成"正文扫标签"，这里会红，正好提醒同步改文档。
    assert.equal(weixiu.count, 1)
    assert.equal(list.body.some((t: any) => t.name === '维修 但它只是文字'), false)
  })

  test('改名：成功；重名 409；空名 400；name 和 color 都不给 400', async () => {
    const list = await s.api('/api/tags')
    tagId = list.body.find((t: any) => t.name === '维修').id

    const ok = await s.api(`/api/tags/${tagId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '设备维修' }),
    })
    assert.equal(ok.status, 200)
    assert.equal(ok.body.name, '设备维修')

    const clash = await s.api(`/api/tags/${tagId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '工作' }),
    })
    assert.equal(clash.status, 409)

    const empty = await s.api(`/api/tags/${tagId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '   ' }),
    })
    assert.equal(empty.status, 400)

    const nothing = await s.api(`/api/tags/${tagId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert.equal(nothing.status, 400)

    const ghost = await s.api('/api/tags/no-such-id', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '随便' }),
    })
    assert.equal(ghost.status, 404)
  })

  test('颜色：开关开着写入，关掉后列表一律 default、写入被静默忽略', async () => {
    const on = await s.api(`/api/tags/${tagId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ color: 'sky' }),
    })
    assert.equal(on.status, 200)
    assert.equal(on.body.color, 'sky')

    assert.equal((await setFlag(s, 'tagColors', false)).status, 200)
    const list = await s.api('/api/tags')
    assert.ok(list.body.every((t: any) => t.color === 'default'), '关掉颜色后列表应该全是 default')

    // 关着的时候写入不报错、也不生效
    const off = await s.api(`/api/tags/${tagId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ color: 'rose' }),
    })
    assert.equal(off.status, 200)
    assert.equal(off.body.color, 'default')

    await setFlag(s, 'tagColors', true)
    const back = await s.api('/api/tags')
    const row = back.body.find((t: any) => t.id === tagId)
    assert.equal(row.color, 'sky', '关开关不该抹掉已经存下的颜色')
  })

  test('排序：开关开着按 sort_order，关着按次数', async () => {
    const list = await s.api('/api/tags')
    const ids = list.body.map((t: any) => t.id)
    assert.ok(ids.length >= 2)

    const bad = await s.api('/api/tags/reorder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [] }),
    })
    assert.equal(bad.status, 400)

    // 倒序写一遍
    const reversed = [...ids].reverse()
    const ok = await s.api('/api/tags/reorder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: reversed }),
    })
    assert.equal(ok.status, 200)

    await setFlag(s, 'tagSort', true)
    const sorted = await s.api('/api/tags')
    assert.deepEqual(sorted.body.map((t: any) => t.id), reversed)

    // 关掉排序开关：回到按次数，但 sort_order 的值不丢
    await setFlag(s, 'tagSort', false)
    const byCount = await s.api('/api/tags')
    const counts = byCount.body.map((t: any) => t.count)
    assert.deepEqual(counts, [...counts].sort((a, b) => b - a))

    await setFlag(s, 'tagSort', true)
    const again = await s.api('/api/tags')
    assert.deepEqual(again.body.map((t: any) => t.id), reversed)
    await setFlag(s, 'tagSort', false)
  })
})

describe('标签：合并与删除', () => {
  let s: Server
  before(async () => { s = await startServer('tags-merge') })
  after(async () => { await s.stop() })

  test('合并：便签全挪过去，两边都有的不重复，源标签消失', async () => {
    const a = await createNote(s, '<p>只有 A</p>', { tags: ['A'] })
    const both = await createNote(s, '<p>同时有 A 和 B</p>', { tags: ['A', 'B'] })
    const b = await createNote(s, '<p>只有 B</p>', { tags: ['B'] })

    const list = await s.api('/api/tags')
    const idA = list.body.find((t: any) => t.name === 'A').id
    const idB = list.body.find((t: any) => t.name === 'B').id

    const self = await s.api(`/api/tags/${idA}/merge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ into: idA }),
    })
    assert.equal(self.status, 400, '合到自己身上要拒')

    const missing = await s.api(`/api/tags/${idA}/merge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ into: 'no-such-tag' }),
    })
    assert.equal(missing.status, 404)

    const ok = await s.api(`/api/tags/${idA}/merge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ into: idB }),
    })
    assert.equal(ok.status, 200)
    // moved 是"真新增的绑定数"，不是"源标签下的便签数"：
    // A 下 2 条，"同时有 A 和 B"那条被 INSERT OR IGNORE 跳过，所以只有 1 条是新增
    assert.equal(ok.body.moved, 1)

    const after = await s.api('/api/tags')
    assert.equal(after.body.some((t: any) => t.name === 'A'), false, '源标签应被删掉')
    const bRow = after.body.find((t: any) => t.name === 'B')
    assert.equal(bRow.count, 3)

    // 便签一条都没少，且都挂着 B
    for (const n of [a, both, b]) {
      const r = await s.api(`/api/notes/${n.id}`)
      assert.equal(r.status, 200)
      // 注意：便签详情里的 tags 是字符串数组（tagsByNote 直接返回 name[]），不是 {id,name} 对象
      assert.deepEqual(r.body.tags, ['B'])
    }
  })

  test('删除标签：只解绑，便签和正文都还在', async () => {
    const n = await createNote(s, '<p>打了一个马上要删的标签</p>', { tags: ['临时'] })
    const list = await s.api('/api/tags')
    const id = list.body.find((t: any) => t.name === '临时').id

    const del = await s.api(`/api/tags/${id}`, { method: 'DELETE' })
    assert.equal(del.status, 200)

    const after = await s.api('/api/tags')
    assert.equal(after.body.some((t: any) => t.name === '临时'), false)

    const note = await s.api(`/api/notes/${n.id}`)
    assert.equal(note.status, 200, '删标签不能连便签一起删掉')
    assert.match(note.body.content, /马上要删的标签/)
    assert.deepEqual(note.body.tags, [])
  })
})
