/**
 * 附件文件层（v1.7.0）
 * ------------------------------------------------------------------
 * 这一版修的真 bug 是"删了便签，图片还在盘上"。所以测试的重点不是接口回 200，
 * 而是**盘上的字节真的没了**——每条删除断言后面都跟着一次 readdir。
 *
 * 也顺带钉住两条安全设计：
 *   - 申请删除"仍被引用"的文件，必须一个都不删（列表可能已经旧了）；
 *   - 清理孤儿要跨所有用户库判断（多用户共用一个 attachments 目录）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'
import { createNote, junk, lsDir, startServer, uploadAttachment, type Server } from './lib/harness.js'

describe('附件：统计 / 孤儿 / 联动删除', () => {
  let s: Server
  let attachDir: string
  before(async () => {
    s = await startServer('attach')
    attachDir = path.join(s.dataDir, 'attachments')
  })
  after(async () => { await s.stop() })

  const stats = async () => (await s.api('/api/attachments/stats')).body
  const diskNames = () => lsDir(attachDir).filter((n) => !n.startsWith('.'))

  test('上传：文件落盘 + 库里有记录 + 能按 URL 取回', async () => {
    const n = await createNote(s, '<p>带图的便签</p>')
    const up = await uploadAttachment(s, n.id, Buffer.from('PNGDATA-1234'), 'a.png', 'image/png')
    assert.equal(up.status, 201, up.text)
    assert.match(up.body.url, /\.png$/, 'URL 结尾应是按 mime 推出来的扩展名')

    // 文件名是 uuid.png，不是原始名（原始名只做展示，不落到盘上）
    assert.equal(diskNames().length, 1)

    const got = await s.api(up.body.url)
    assert.equal(got.status, 200)
    assert.equal(got.text, 'PNGDATA-1234')

    const st = await stats()
    assert.equal(st.db.count, 1)
    assert.equal(st.disk.count, 1)
    assert.equal(st.orphans.count, 0)
    assert.equal(st.missing, 0)
    assert.equal(st.byMime[0].mime, 'image/png')
  })

  test('上传到不存在的便签 → 404，不落盘', async () => {
    const before = diskNames().length
    const r = await uploadAttachment(s, 'no-such-note', Buffer.from('x'))
    assert.equal(r.status, 404)
    assert.equal(diskNames().length, before)
  })

  test('硬删便签：连文件带行一起删（v1.7 修的那个 bug）', async () => {
    const n = await createNote(s, '<p>要被硬删</p>')
    const a = await uploadAttachment(s, n.id, junk(1000))
    const b = await uploadAttachment(s, n.id, junk(2000))
    assert.equal(diskNames().length >= 2, true)

    const del = await s.api(`/api/notes/${n.id}?hard=1`, { method: 'DELETE' })
    assert.equal(del.status, 200)
    assert.equal(del.body.hard, true)
    assert.equal(del.body.filesDeleted, 2)

    // 盘上那两个文件真的不在了（按文件名核对，不看数量）
    const names = diskNames()
    for (const r of [a, b]) {
      const filename = path.basename(r.body.url)
      assert.equal(names.includes(filename), false, `${filename} 应该已经删除`)
    }

    const st = await stats()
    // 只剩第一个用例那条便签的 1 个附件（本用例的两个已经连行带文件清掉）
    assert.equal(st.db.count, 1)
    assert.equal(st.missing, 0, '库里记录删干净了，不应该报"文件缺失"')
  })

  test('软删 → 回收站里有占用；清空回收站 → 文件和记录一起释放', async () => {
    const n = await createNote(s, '<p>进回收站</p>')
    const up = await uploadAttachment(s, n.id, junk(3000))
    await s.api(`/api/notes/${n.id}`, { method: 'DELETE' })

    const st1 = await stats()
    assert.equal(st1.trash.count, 1, '软删的附件要算进回收站占用')
    assert.ok(st1.trash.bytes >= 3000)

    const empty = await s.api('/api/notes/trash/empty', { method: 'POST' })
    assert.equal(empty.status, 200)
    assert.equal(empty.body.notes, 1)
    assert.equal(empty.body.filesDeleted, 1)
    assert.equal(diskNames().includes(path.basename(up.body.url)), false)

    // 幂等：再清一次是 0/0，不报错
    const again = await s.api('/api/notes/trash/empty', { method: 'POST' })
    assert.equal(again.status, 200)
    assert.deepEqual({ notes: again.body.notes, files: again.body.filesDeleted }, { notes: 0, files: 0 })
  })

  test('孤儿：盘上有、库里的没人引用 → 能列出，能按 dryRun 预演，能真删', async () => {
    const big = path.join(attachDir, 'orphan-big.png')
    const small = path.join(attachDir, 'orphan-small.png')
    fs.writeFileSync(big, junk(5000))
    fs.writeFileSync(small, junk(1000))

    const st = await stats()
    assert.equal(st.orphans.count, 2)
    assert.equal(st.orphans.bytes, 6000)

    const list = await s.api('/api/attachments/orphans')
    assert.equal(list.status, 200)
    assert.equal(list.body.total.count, 2)
    // 按体积倒序：先大后小，前端才能"先删最占地方的"
    assert.equal(list.body.items[0].name, 'orphan-big.png')
    assert.equal(list.body.items[0].size, 5000)

    const dry = await s.api('/api/attachments/orphans/clean?dryRun=1', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ all: true }),
    })
    assert.equal(dry.body.dryRun, true)
    assert.equal(dry.body.willDelete.count, 2)
    assert.equal(fs.existsSync(big), true, 'dryRun 不许动手')

    const real = await s.api('/api/attachments/orphans/clean', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ all: true }),
    })
    assert.equal(real.body.dryRun, false)
    assert.equal(real.body.deleted, 2)
    assert.equal(real.body.freed, 6000)
    assert.equal(fs.existsSync(big), false)
    assert.equal(fs.existsSync(small), false)
  })

  test('安全：申请删"仍被引用"的文件 → 一个都不删', async () => {
    const n = await createNote(s, '<p>别删我的图</p>')
    const up = await uploadAttachment(s, n.id, junk(800))
    const filename = path.basename(up.body.url)

    const r = await s.api('/api/attachments/orphans/clean', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ names: [filename] }),
    })
    assert.equal(r.status, 200)
    assert.equal(r.body.deleted, 0)
    assert.equal(fs.existsSync(path.join(attachDir, filename)), true)
  })

  test('安全：names 里的路径分隔符会被 basename 掉，出不了 attachments 目录', async () => {
    const r = await s.api('/api/attachments/orphans/clean', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ names: ['../../memopad.db'] }),
    })
    assert.equal(r.status, 200)
    assert.equal(r.body.deleted, 0)
    assert.equal(fs.existsSync(path.join(s.dataDir, 'memopad.db')), true)
  })

  test('空参数 → 400（避免"什么都不传就把目录清了"）', async () => {
    const r = await s.api('/api/attachments/orphans/clean', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert.equal(r.status, 400)
  })

  test('缺失上报：库里记录在、盘上文件被手动删了 → missing 计数', async () => {
    const n = await createNote(s, '<p>手滑删了文件</p>')
    const up = await uploadAttachment(s, n.id, junk(400))
    fs.rmSync(path.join(attachDir, path.basename(up.body.url)))
    const st = await stats()
    assert.equal(st.missing, 1)
  })

  test('点文件（.DS_Store 之类）不参与扫描，也不算孤儿', async () => {
    fs.writeFileSync(path.join(attachDir, '.DS_Store'), 'junk')
    const st = await stats()
    assert.equal(st.orphans.count, 0)
    const list = await s.api('/api/attachments/orphans')
    assert.equal(list.body.items.some((i: any) => i.name === '.DS_Store'), false)
  })
})
