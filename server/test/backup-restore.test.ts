/**
 * 备份与恢复（v0.13 / v0.21）
 * ------------------------------------------------------------------
 * 这两块碰的正是"最不能丢的东西"，所以断言不看接口回 200，只看：
 *   备份包里到底有没有库和图片、恢复后条数对不对、恢复前有没有自动再备一份、
 *   合并模式会不会把已有的便签重复插一遍。
 *
 * 恢复是破坏性操作，测试里刻意用"备份 2 条 → 再加 1 条 → 恢复回 2 条"这种
 * 能证明"真的回退了"的写法，而不是只查状态码。
 */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { createNote, junk, startServer, uploadAttachment, type Server } from './lib/harness.js'
import { namesOf, readText, untarGz } from './lib/untar.js'

describe('备份：创建 / 列表 / 下载 / 删除', () => {
  let s: Server
  let backupName = ''
  before(async () => { s = await startServer('backup') })
  after(async () => { await s.stop() })

  test('备份包含库、附件、manifest', async () => {
    const n = await createNote(s, '<p>备份里的便签</p>')
    await uploadAttachment(s, n.id, junk(1024))

    const created = await s.api('/api/backup', { method: 'POST' })
    assert.equal(created.status, 201, created.text)
    assert.match(created.body.backup.name, /^\d{8}-\d{6}$/, '备份名要能被恢复接口校验（8位日期-6位时间）')
    assert.ok(created.body.backup.files > 0)
    assert.ok(created.body.backup.bytes > 0)
    backupName = created.body.backup.name

    const list = await s.api('/api/backup')
    assert.equal(list.status, 200)
    assert.equal(list.body.keep, 7)
    assert.ok(list.body.backups.some((b: any) => b.name === backupName))

    const res = await fetch(`${s.url}/api/backup/${backupName}`)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') || '', /gzip/)
    const entries = untarGz(Buffer.from(await res.arrayBuffer()))
    // 包内带一层 <备份名>/ 前缀，剥掉再看结构
    const strip = (n: string) => n.replace(/^[^/]+\//, '')
    const names = entries.map((e) => strip(e.name))
    assert.ok(names.includes('manifest.json'), `缺 manifest：${names.join(',')}`)
    assert.ok(names.includes('memopad.db'), `缺数据库：${names.join(',')}`)
    assert.ok(names.some((x) => x.startsWith('attachments/')), `缺附件：${names.join(',')}`)
    const manifestEntry = entries.find((e) => strip(e.name) === 'manifest.json')!
    const manifest = JSON.parse(manifestEntry.data.toString('utf8'))
    assert.equal(manifest.app, 'memopad')
    assert.equal(manifest.name, backupName)
  })

  test('下载不存在的备份 → 404；删除后列表里消失', async () => {
    assert.equal((await s.api('/api/backup/20200101-000000')).status, 404)
    // 乱写的名字只当"没有这份"，不能当成路径去碰别处的目录
    assert.equal((await s.api('/api/backup/no-such-one', { method: 'DELETE' })).status, 404)

    const del = await s.api(`/api/backup/${backupName}`, { method: 'DELETE' })
    assert.equal(del.status, 200)
    const list = await s.api('/api/backup')
    assert.equal(list.body.backups.some((b: any) => b.name === backupName), false)
    assert.equal((await s.api(`/api/backup/${backupName}`, { method: 'DELETE' })).status, 404)
  })
})

describe('恢复：体检 → 替换 / 合并', () => {
  let s: Server
  let backupName = ''
  let keptNoteId = ''

  before(async () => {
    s = await startServer('restore')
    const a = await createNote(s, '<p>备份时存在的甲</p>')
    keptNoteId = a.id
    await createNote(s, '<p>备份时存在的乙</p>')
    await uploadAttachment(s, a.id, junk(512))

    const created = await s.api('/api/backup', { method: 'POST' })
    assert.equal(created.status, 201, created.text)
    backupName = created.body.backup.name

    // 备份之后再写一条：恢复后它必须消失（这才是"回退成功"的证据）
    await createNote(s, '<p>备份之后新增的丙</p>')
  })
  after(async () => { await s.stop() })

  test('体检：报出条数、schema、完整性，并给 token', async () => {
    const insp = await s.api(`/api/restore/local/${backupName}/inspect`, { method: 'POST' })
    assert.equal(insp.status, 200, insp.text)
    const info = insp.body.inspect
    assert.ok(info.token)
    assert.equal(info.compat, 'ok')
    assert.equal(info.dbs.length, 1)
    assert.equal(info.dbs[0].notes, 2, '备份里有 2 条')
    assert.equal(info.dbs[0].integrity, 'ok')
    assert.equal(info.attachments, 1)
    assert.equal(info.currentSchema, 13)   // v2.2.7：vault_placeholder_hidden
  })

  test('体检不认识的备份名 → 400（防止拿名字当路径读任意目录）', async () => {
    const r = await s.api('/api/restore/local/..%2F..%2Fetc/inspect', { method: 'POST' })
    assert.equal(r.status, 400)
  })

  test('replace：真的回到备份那一刻，且恢复前自动再备一份', async () => {
    const insp = await s.api(`/api/restore/local/${backupName}/inspect`, { method: 'POST' })
    const token = insp.body.inspect.token

    const apply = await s.api('/api/restore/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, mode: 'replace', source: 'local' }),
    })
    assert.equal(apply.status, 200, apply.text)
    assert.equal(apply.body.ok, true)
    assert.equal(apply.body.mode, 'replace')
    assert.equal(apply.body.inserted, 2)
    assert.match(apply.body.preBackup, /^\d{8}-\d{6}$/, '恢复前必须自动留一份，选错模式也能回退')

    const list = await s.api('/api/notes?limit=100')
    assert.equal(list.body.length, 2, '备份之后新增的那条应该没了')
    assert.ok(list.body.some((n: any) => n.id === keptNoteId))

    const backups = await s.api('/api/backup')
    assert.ok(backups.body.backups.length >= 2, 'preBackup 应出现在备份列表里')
  })

  test('token 一次性：同一个 token 不能再用第二次', async () => {
    const insp = await s.api(`/api/restore/local/${backupName}/inspect`, { method: 'POST' })
    const token = insp.body.inspect.token
    const first = await s.api('/api/restore/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, mode: 'replace' }),
    })
    assert.equal(first.status, 200)
    const again = await s.api('/api/restore/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, mode: 'replace' }),
    })
    assert.equal(again.status, 400)
    assert.match(again.body.error, /过期/)
  })

  test('merge：已存在的 id 跳过，不重复插一份', async () => {
    // 现在库里有 2 条（和备份一致）。先加一条，再用 merge 恢复同一份备份。
    await createNote(s, '<p>合并测试时新增的丁</p>')
    const before = (await s.api('/api/notes?limit=100')).body.length
    assert.equal(before, 3)

    const insp = await s.api(`/api/restore/local/${backupName}/inspect`, { method: 'POST' })
    const apply = await s.api('/api/restore/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: insp.body.inspect.token, mode: 'merge', source: 'local' }),
    })
    assert.equal(apply.status, 200, apply.text)
    assert.equal(apply.body.mode, 'merge')
    assert.equal(apply.body.inserted, 0, '两条都在库里了，不该再插一遍')
    assert.equal(apply.body.skipped, 2)

    const after = await s.api('/api/notes?limit=100')
    assert.equal(after.body.length, 3, '合并模式不能把新增的那条弄丢')
  })

  test('恢复日志：留下最后一条记录（谁、什么模式、写了几条）', async () => {
    const log = await s.api('/api/restore/log')
    assert.equal(log.status, 200)
    assert.ok(log.body.log.length >= 1)
    const last = log.body.log[0]
    assert.equal(last.ok, true)
    assert.ok(['replace', 'merge'].includes(last.mode))
    assert.equal(typeof last.inserted, 'number')
  })
})
