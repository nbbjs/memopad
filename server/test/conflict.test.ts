/**
 * 冲突保护（v1.5.0）
 * ------------------------------------------------------------------
 * 规则只有一句：带 baseUpdatedAt 且**改了正文或标题**、而库里的 updatedAt 已经不是它
 * → 409 + 服务端当前版本，由人决定留谁。其余情况一律放行。
 * 这份测试把"其余情况"逐条钉住，因为它们的失败模式很隐蔽：
 * 在手机上调个颜色突然弹出冲突条，用户会以为软件坏了。
 */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { createNote, startServer, type Server } from './lib/harness.js'

const tick = (ms = 8) => new Promise((r) => setTimeout(r, ms))

describe('冲突保护 409', () => {
  let s: Server
  before(async () => { s = await startServer('conflict') })
  after(async () => { await s.stop() })

  const patch = (id: string, body: any) => s.api(`/api/notes/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

  test('baseUpdatedAt 是最新的 → 正常保存', async () => {
    const n = await createNote(s, '<p>原始内容</p>')
    const r = await patch(n.id, { content: '<p>正常改一次</p>', baseUpdatedAt: n.updatedAt })
    assert.equal(r.status, 200)
    assert.match(r.body.contentText, /正常改一次/)
  })

  test('baseUpdatedAt 已过期 + 改正文 → 409，并带回服务端版本', async () => {
    const n = await createNote(s, '<p>基线</p>')
    await tick()
    const first = await patch(n.id, { content: '<p>设备甲的修改</p>', baseUpdatedAt: n.updatedAt })
    assert.equal(first.status, 200)

    await tick()
    // 设备乙手里还是老 base，直接提交
    const second = await patch(n.id, { content: '<p>设备乙的修改</p>', baseUpdatedAt: n.updatedAt })
    assert.equal(second.status, 409)
    assert.equal(second.body.conflict, true)
    assert.match(second.body.error, /别处被改过/)
    // 服务端必须把"现在长什么样"整条给出来，前端才能做对比
    assert.equal(second.body.server.id, n.id)
    assert.match(second.body.server.content, /设备甲的修改/)
    assert.equal(second.body.server.updatedAt, first.body.updatedAt)

    // 关键：409 时库里不能被改
    const now = await s.api(`/api/notes/${n.id}`)
    assert.match(now.body.content, /设备甲的修改/)
    assert.doesNotMatch(now.body.content, /设备乙/)
  })

  test('不带 baseUpdatedAt → 视为明确覆盖，放行', async () => {
    const n = await createNote(s, '<p>导入用</p>')
    await tick()
    const r = await patch(n.id, { content: '<p>插件/导入覆盖</p>' })
    assert.equal(r.status, 200)
  })

  test('过期的 base 但只改颜色 → 放行（字段级操作不该被正文冲突拦住）', async () => {
    const n = await createNote(s, '<p>改色</p>')
    await tick()
    const r = await patch(n.id, { color: 'warm', baseUpdatedAt: n.updatedAt })
    assert.equal(r.status, 200)
    assert.equal(r.body.color, 'warm')
  })

  test('过期的 base 但只改置顶/归档 → 放行', async () => {
    const n = await createNote(s, '<p>置顶</p>')
    await tick()
    const pin = await patch(n.id, { pinned: true, baseUpdatedAt: n.updatedAt })
    assert.equal(pin.status, 200)
    assert.equal(pin.body.pinned, true)
    const arc = await patch(n.id, { archived: true, baseUpdatedAt: n.updatedAt })
    assert.equal(arc.status, 200)
    assert.equal(arc.body.archived, true)
  })

  test('过期 base + 只改标题 → 同样 409（标题也算正文变更）', async () => {
    const n = await createNote(s, '<p>标题战</p>')
    await tick()
    await patch(n.id, { content: '<p>别人先改了</p>' })
    await tick()
    const r = await patch(n.id, { title: '我改的标题', baseUpdatedAt: n.updatedAt })
    assert.equal(r.status, 409)
  })

  test('baseUpdatedAt 不是字符串 → 忽略（前端老版本不带，不该报错）', async () => {
    const n = await createNote(s, '<p>类型怪</p>')
    const r = await patch(n.id, { content: '<p>照样保存</p>', baseUpdatedAt: 123456 })
    assert.equal(r.status, 200)
  })
})
