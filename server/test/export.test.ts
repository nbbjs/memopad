/**
 * 导出三件套（v0.4 / v0.21）
 * ------------------------------------------------------------------
 * 导出的价值是"数据在你自己手里"，所以测试不看状态码，只看**内容对不对**：
 * JSON 字段齐不齐、Markdown 能不能读、tar.gz 里图片在不在、md 里图片路径对不对。
 * 这里还顺手验一件事：JSON 里给的附件 url 必须真能打开——导出包给了个死链，
 * 等于让人以为图片丢了。
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'
import { createNote, junk, startServer, uploadAttachment, type Server } from './lib/harness.js'
import { namesOf, readText, untarGz } from './lib/untar.js'

describe('导出：JSON / Markdown / tar.gz', () => {
  let s: Server
  let richId = ''
  let archivedId = ''
  let attUrl = ''

  before(async () => {
    s = await startServer('export')
    const rich = await createNote(s, '<h2>项目纪要</h2><p>今天修了 <strong>监控</strong>，型号是大华。</p>', {
      color: 'warm',
      tags: ['工作', '维修'],
    })
    richId = rich.id
    await s.api(`/api/notes/${richId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pinned: true }),
    })
    const up = await uploadAttachment(s, richId, junk(2048), 'photo.png', 'image/png')
    attUrl = up.body.url
    const arch = await createNote(s, '<p>归档的老笔记</p>')
    archivedId = arch.id
    await s.api(`/api/notes/${archivedId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ archived: true }),
    })
  })
  after(async () => { await s.stop() })

  test('notes.json：结构、字段、标签、附件清单', async () => {
    const r = await s.api('/api/export/notes.json')
    assert.equal(r.status, 200)
    const d = r.body
    assert.equal(d.app, 'MemoPad')
    assert.match(String(d.version), /^\d+\.\d+\.\d+$/)
    assert.ok(d.exportedAt)
    assert.equal(d.notes.length, 2)
    assert.ok(Array.isArray(d.schema.note) && Array.isArray(d.schema.attachment))

    const rich = d.notes.find((n: any) => n.id === richId)
    assert.ok(rich, '导出里必须有那条带图便签')
    assert.equal(rich.title, '项目纪要')
    assert.equal(rich.color, 'warm')
    assert.equal(rich.pinned, true)
    assert.deepEqual(rich.tags.sort(), ['工作', '维修'])
    assert.equal(rich.attachments.length, 1)
    assert.equal(rich.attachments[0].mime, 'image/png')
    assert.equal(rich.attachments[0].size, 2048)

    // 归档状态必须如实带出来（备份要完整，不能悄悄过滤）
    const arch = d.notes.find((n: any) => n.id === archivedId)
    assert.equal(arch.archived, true)
  })

  test('notes.json 里的附件 url 必须真能打开（不能是死链）', async () => {
    const d = (await s.api('/api/export/notes.json')).body
    const url = d.notes.find((n: any) => n.id === richId).attachments[0].url
    const res = await fetch(s.url + url)
    assert.equal(res.status, 200, `导出里给的附件地址 ${url} 打不开 —— 导出包等于给了个死链`)
    // 二进制不能用 text() 量长度（非法 UTF-8 会被替换），按字节数比
    assert.equal(Buffer.from(await res.arrayBuffer()).length, 2048)
    // 顺便确认它和上传时给的地址一致（否则就是两套规则）
    assert.equal(url, attUrl)
  })

  test('notes.md：人读的版本，标题/正文/标签/附件都在', async () => {
    const r = await s.api('/api/export/notes.md')
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-type') || '', /markdown/)
    const md = r.text
    assert.match(md, /^# MemoPad 导出/)
    assert.match(md, /共 2 条笔记/)
    assert.match(md, /## 项目纪要/)
    assert.match(md, /监控/, '正文要出现（用的是 content_text，不是 HTML）')
    assert.doesNotMatch(md, /<h2>/, '不能把 HTML 原样塞进 Markdown')
    assert.match(md, /#工作/)
    assert.match(md, /置顶/)
    assert.match(md, /## 归档的老笔记/)
    assert.match(md, /已归档/)
    // 附件这一节必须逐条列出来。注意名字是落盘名（uuid.png）：
    // 上传时的原始名（photo.png）没有存进库里，这是已知缺口，见 docs 的"没做"
    assert.match(md, /附件：/)
    assert.match(md, /- [0-9a-f-]{36}\.png（2\.0 KB）/)
  })

  test('all.zip（实为 tar.gz）：目录结构 + front-matter + 图片相对路径', async () => {
    const r = await s.api('/api/export/all.zip')
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-type') || '', /gzip/)

    const res = await fetch(s.url + '/api/export/all.zip')
    const buf = Buffer.from(await res.arrayBuffer())
    const entries = untarGz(buf)
    const names = namesOf(entries)

    assert.ok(names.includes('README.md'))
    assert.ok(names.includes('manifest.json'))
    assert.ok(names.some((n) => /^attachments\/.+\.png$/.test(n)), `图片没进包：${names.join(',')}`)
    assert.ok(names.some((n) => n === 'notes/项目纪要.md'), `便签 md 没进包：${names.join(',')}`)

    const noteMd = readText(entries, 'notes/项目纪要.md')
    assert.match(noteMd, /^---/)
    assert.match(noteMd, new RegExp(`id: ${richId}`))
    assert.match(noteMd, /tags: \[工作, 维修\]/)
    assert.match(noteMd, /^## /m, 'HTML 的 <h2> 应转成 Markdown 标题')

    const manifest = JSON.parse(readText(entries, 'manifest.json'))
    assert.equal(manifest.notes, 2)
    assert.equal(manifest.attachments, 1)
    assert.equal(manifest.app, 'MemoPad')
  })

  test('导出不改库（只读接口）', async () => {
    const before = (await s.api('/api/notes?limit=100')).body.length
    await s.api('/api/export/notes.json')
    await s.api('/api/export/notes.md')
    await s.api('/api/export/all.zip')
    const after = (await s.api('/api/notes?limit=100')).body.length
    assert.equal(after, before)
  })
})
