/**
 * 缩略图链路（v2.0）
 * ------------------------------------------------------------------
 * 守四件事，任何一件坏了都要红：
 *   1) 传图后能拿到 thumbUrl，且那张 webp 真能取到；
 *   2) 列表接口把图带出来（卡片墙全靠它，不带就等于墙上没图）；
 *   3) 删便签时原图和缩略图一起消失（只删一个是"盘上垃圾"的老毛病）；
 *   4) 孤儿清理不能把缩略图当垃圾（它不在 filename 列里，很容易漏判）。
 *
 * 为什么测试里用 sharp 造图：1x1 的假 PNG 缩略图会比原图大、被"不划算"规则挡掉，
 * 测不到正常路径。真实尺寸的图才能验证 resize。
 */
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import sharp from 'sharp'
import Database from 'better-sqlite3'
import { startServer, createNote, uploadAttachment, lsDir, type Server } from './lib/harness.js'

let s: Server
let jpg: Buffer
let gif: Buffer

before(async () => {
  s = await startServer('thumb')
  // 1200x900 的渐变图：够大，缩略图一定更小，走得到 resize
  jpg = await sharp({
    create: { width: 1200, height: 900, channels: 3, background: { r: 40, g: 120, b: 90 } },
  }).jpeg({ quality: 90 }).toBuffer()
  // 最小的 1x1 GIF
  gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
})

after(async () => { await s.stop() })

describe('缩略图：上传即生成', () => {
  test('JPEG 上传后返回 thumbUrl，且那张 webp 取得到', async () => {
    const note = await createNote(s, '带图的便签')
    const r = await uploadAttachment(s, note.id, jpg, 'a.jpg', 'image/jpeg')
    assert.equal(r.status, 201)
    assert.ok(r.body.thumbUrl, '应当有缩略图')
    assert.match(r.body.thumbUrl, /\.thumb\.webp$/)

    const img = await fetch(new URL(r.body.thumbUrl, s.url))
    assert.equal(img.status, 200)
    assert.match(img.headers.get('content-type') || '', /image\/webp/)
    const buf = Buffer.from(await img.arrayBuffer())
    // 比原图小是这套方案的全部意义
    assert.ok(buf.length < jpg.length, `缩略图应更小：${buf.length} vs ${jpg.length}`)

    const meta = await sharp(buf).metadata()
    assert.ok(Math.max(meta.width!, meta.height!) <= 640, '长边不超过 640')
  })

  test('GIF 跳过缩略图，但原图仍然可看（thumbUrl 为 null）', async () => {
    const note = await createNote(s, '动图')
    const r = await uploadAttachment(s, note.id, gif, 'a.gif', 'image/gif')
    assert.equal(r.status, 201)
    assert.equal(r.body.thumbUrl, null)
    assert.ok(r.body.url)
  })
})

describe('缩略图：列表带图', () => {
  test('列表里的 images 带 url 与 thumbUrl，最多 4 张', async () => {
    const note = await createNote(s, '多图便签')
    for (let i = 0; i < 6; i++) {
      await uploadAttachment(s, note.id, jpg, `p${i}.jpg`, 'image/jpeg')
    }
    const list = await s.api('/api/notes')
    const hit = list.body.find((n: any) => n.id === note.id)
    assert.ok(hit, '便签在列表里')
    assert.equal(hit.images.length, 4, '卡片最多 4 张')
    assert.ok(hit.images[0].thumbUrl, '首图有缩略图')
    assert.match(hit.images[0].url, /^\/api\/files\//)
  })
})

describe('缩略图：删除联动', () => {
  test('硬删便签：原图和缩略图都从盘上消失', async () => {
    const note = await createNote(s, '待硬删')
    const up = await uploadAttachment(s, note.id, jpg, 'd.jpg', 'image/jpeg')
    const orig = path.basename(up.body.url)
    const thumb = path.basename(up.body.thumbUrl)

    const before = lsDir(path.join(s.dataDir, 'attachments'))
    assert.ok(before.includes(orig) && before.includes(thumb), '删除前两个文件都在')

    const del = await s.api(`/api/notes/${note.id}?hard=1`, { method: 'DELETE' })
    assert.equal(del.status, 200)

    const after = lsDir(path.join(s.dataDir, 'attachments'))
    assert.ok(!after.includes(orig), '原图应被删')
    assert.ok(!after.includes(thumb), '缩略图应一起被删')
  })
})

describe('缩略图：孤儿判定与回填', () => {
  test('孤儿清单里不出现缩略图（它被引用着）', async () => {
    const note = await createNote(s, '有图的便签')
    await uploadAttachment(s, note.id, jpg, 'o.jpg', 'image/jpeg')
    const r = await s.api('/api/attachments/orphans')
    const names = r.body.items.map((x: any) => x.name)
    assert.ok(!names.some((n: string) => n.endsWith('.thumb.webp')), '缩略图不该被当孤儿')
  })

  test('回填：清空 thumb 列后调用接口，能重新生成', async () => {
    const note = await createNote(s, '待回填')
    await uploadAttachment(s, note.id, jpg, 'b.jpg', 'image/jpeg')

    // 模拟"v2.0 之前上传的老图"：有原图、没有 thumb。
    // 直接开库改一列：黑盒接口造不出这个状态（上传一定会生成 thumb）。
    const db = new Database(path.join(s.dataDir, 'memopad.db'))
    db.prepare('UPDATE attachments SET thumb = NULL WHERE note_id = ?').run(note.id)
    db.close()
    const r = await s.api('/api/attachments/thumbs/backfill?limit=30', { method: 'POST' })
    assert.equal(r.status, 200)
    assert.ok(r.body.done >= 1, '至少补了一张')

    const list = await s.api('/api/notes')
    const hit = list.body.find((n: any) => n.id === note.id)
    assert.ok(hit.images[0].thumbUrl, '回填后列表里应有 thumbUrl')
  })
})
