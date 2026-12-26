/**
 * 多用户与管理员闸门（v0.8 / v0.15）
 * ------------------------------------------------------------------
 * 这里守两条容易悄悄坏掉的规矩：
 *   1) 开了多用户，A 的便签 B 一条都看不到（一人一库，靠"用哪个库"实现，
 *      不靠每条 SQL 带 owner_id —— 所以一旦 owner 没切对，就会串号）；
 *   2) 装/卸插件、备份、开关这些"能改整台机器"的接口，只有管理员能调。
 *      adminOnly 的注册顺序错了（use 写在 route 之后）会静默失效，这条测试就是钉子。
 */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { createNote, startServer, uploadPlugin, type Server } from './lib/harness.js'
import { goodPluginZip } from './lib/zip.js'

describe('多用户隔离 + 管理员闸门', () => {
  let s: Server
  let adminCookieOk = false
  let bobOk = false

  const json = (body: any) => ({
    method: 'PATCH' as const,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const post = (body: any) => ({
    method: 'POST' as const,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  async function setFlag(key: string, value: boolean) {
    const r = await s.api('/api/settings/flags', json({ key, value }))
    assert.equal(r.status, 200, r.text)
    assert.equal(r.body.flags[key], value)
  }

  before(async () => {
    s = await startServer('auth')
    // 单人模式下先攒两条，验证"开多用户后搬给第一个管理员"
    await createNote(s, '<p>单人时期的便签甲</p>')
    await createNote(s, '<p>单人时期的便签乙</p>')

    await setFlag('multiUser', true)

    const me = await s.api('/api/auth/me')
    assert.equal(me.body.multiUser, true)
    assert.equal(me.body.needsBootstrap, true)

    const boot = await s.api('/api/auth/bootstrap', post({ username: 'admin', password: 'admin123' }))
    assert.equal(boot.status, 200, boot.text)
    assert.equal(boot.body.user.role, 'admin')
    adminCookieOk = true

    const u = await s.api('/api/auth/users', post({ username: 'bob', password: 'bob12345', role: 'user' }))
    assert.equal(u.status, 200, u.text)
    bobOk = true
  })
  after(async () => { await s.stop() })

  test('前置：管理员与普通账号都建好了', () => {
    assert.equal(adminCookieOk, true)
    assert.equal(bobOk, true)
  })

  test('单人模式的便签搬给了第一个管理员', async () => {
    const list = await s.api('/api/notes')
    assert.equal(list.status, 200)
    const titles = list.json<any[]>().map((n) => n.title)
    assert.ok(titles.some((t) => t.includes('便签甲')), `管理员应看到旧数据，实际：${titles.join('|')}`)
  })

  test('B 看不到 A 的便签（一人一库）', async () => {
    const mine = await createNote(s, '<p>只属于管理员的秘密</p>')

    // 换成 bob
    s.logout()
    const login = await s.api('/api/auth/login', post({ username: 'bob', password: 'bob12345' }))
    assert.equal(login.status, 200, login.text)

    const list = await s.api('/api/notes')
    assert.equal(list.status, 200)
    assert.equal(list.json<any[]>().length, 0, 'bob 的库应该是空的')

    const direct = await s.api(`/api/notes/${mine.id}`)
    assert.equal(direct.status, 404, '按 id 直取也必须 404，不能越过库边界')
  })

  test('未登录：业务接口 401，装插件也 401', async () => {
    s.logout()
    const list = await s.api('/api/notes')
    assert.equal(list.status, 401)
    assert.equal(list.body.code, 'UNAUTHENTICATED')

    const inst = await uploadPlugin(s, goodPluginZip({ id: 'nologin' }))
    assert.equal(inst.status, 401)
    assert.equal(inst.body.code, 'UNAUTHENTICATED')
  })

  test('普通用户：装卸插件 403（adminOnly 生效）', async () => {
    const login = await s.api('/api/auth/login', post({ username: 'bob', password: 'bob12345' }))
    assert.equal(login.status, 200)

    const inst = await uploadPlugin(s, goodPluginZip({ id: 'bob-try' }))
    assert.equal(inst.status, 403)
    assert.equal(inst.body.code, 'FORBIDDEN')

    const del = await s.api('/api/plugins/whatever', { method: 'DELETE' })
    assert.equal(del.status, 403)

    // 备份、开关、用户管理同样要拦
    assert.equal((await s.api('/api/backup')).status, 403)
    assert.equal((await s.api('/api/settings/flags', json({ key: 'undo', value: false }))).status, 403)
    assert.equal((await s.api('/api/auth/users')).status, 403)
  })

  test('管理员：同样的接口能过门（落到业务错，不是权限错）', async () => {
    s.logout()
    const login = await s.api('/api/auth/login', post({ username: 'admin', password: 'admin123' }))
    assert.equal(login.status, 200)

    const del = await s.api('/api/plugins/whatever', { method: 'DELETE' })
    assert.equal(del.status, 400, '过了闸门才会是"找不到插件"的 400')
    assert.equal(del.body.code, 'io')

    const inst = await uploadPlugin(s, goodPluginZip({ id: 'admin-ok' }))
    assert.equal(inst.status, 200, inst.text)
    assert.equal(inst.body.id, 'admin-ok')
  })

  test('关掉 adminOnly 后，普通用户也能调管理接口（这是显式放弃保护）', async () => {
    await setFlag('adminOnly', false)
    s.logout()
    await s.api('/api/auth/login', post({ username: 'bob', password: 'bob12345' }))

    const del = await s.api('/api/plugins/whatever', { method: 'DELETE' })
    assert.equal(del.status, 400, '关掉开关后不该再是 403')
    assert.equal(del.body.code, 'io')
  })

  test('口令太弱 / 用户名非法 → 400', async () => {
    s.logout()
    await s.api('/api/auth/login', post({ username: 'admin', password: 'admin123' }))
    const weak = await s.api('/api/auth/users', post({ username: 'carol', password: '123456' }))
    assert.equal(weak.status, 400)
    assert.match(weak.body.error, /纯数字/)

    const bad = await s.api('/api/auth/users', post({ username: 'a', password: 'abcdef' }))
    assert.equal(bad.status, 400)
  })
})
