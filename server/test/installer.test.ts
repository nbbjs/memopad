/**
 * 插件安装器的五道闸门（v1.6.0 的安全模型）
 * ------------------------------------------------------------------
 * 这一份是**安全回归**，不是功能测试。每条用例对应 installer.ts 顶部注释里
 * 的一种真实攻击，断言两件事：
 *   1) 接口返回正确的状态码（422 = 内容不安全，400 = 包本身不合规，409 = 版本冲突）；
 *   2) **磁盘上什么都没留下** —— 失败路径不能有半个插件、也不能有 .staging-* 残渣。
 * 第 2 条比第 1 条重要：状态码写错了只是体验问题，文件落地了就是事故。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'
import { lsDir, startServer, uploadPlugin, type Server } from './lib/harness.js'
import { goodPluginZip, makeZip, type ZipInput } from './lib/zip.js'

describe('插件安装 · 五道闸门', () => {
  let s: Server
  before(async () => { s = await startServer('install') })
  after(async () => { await s.stop() })

  /** 每次失败后都调：插件根目录里只能有合法插件目录，不能有临时目录 */
  function assertClean(allow: string[] = []) {
    const names = lsDir(s.pluginsDir)
    const junk = names.filter((n) => n.startsWith('.staging-') || n.startsWith('.old-') || n.endsWith('.uninstall-'))
    assert.deepEqual(junk, [], `插件目录里留下了临时目录：${junk.join(', ')}`)
    const unexpected = names.filter((n) => !allow.includes(n))
    assert.deepEqual(unexpected, [], `插件目录里出现了不该有的东西：${unexpected.join(', ')}`)
  }

  test('闸门 1 · zip slip：../ 穿越条目被拒，包外没有文件', async () => {
    const zip = makeZip([
      { name: 'manifest.json', data: JSON.stringify({ id: 'slip', name: 'Slip', version: '1.0.0' }) },
      { name: '../../escaped.js', data: 'pwned' },
    ])
    const r = await uploadPlugin(s, zip)
    assert.equal(r.status, 422)
    assert.equal(r.body.code, 'unsafe')
    assert.match(r.body.error, /向上穿越|绝对路径/)
    // 插件目录的上一级（也就是测试临时根目录）不能被写进东西
    assert.equal(fs.existsSync(path.join(s.root, 'escaped.js')), false)
    assert.equal(fs.existsSync(path.join(s.pluginsDir, '..', 'escaped.js')), false)
    assertClean()
  })

  test('闸门 1 · 绝对路径条目被拒', async () => {
    const zip = makeZip([
      { name: 'manifest.json', data: JSON.stringify({ id: 'abs', name: 'Abs', version: '1.0.0' }) },
      { name: '/tmp/memopad-abs-escape.js', data: 'pwned' },
    ])
    const r = await uploadPlugin(s, zip)
    assert.equal(r.status, 422)
    assert.match(r.body.error, /绝对路径/)
    assert.equal(fs.existsSync('/tmp/memopad-abs-escape.js'), false)
    assertClean()
  })

  test('闸门 2 · 符号链接被拒（能指到插件目录之外）', async () => {
    const zip = makeZip([
      { name: 'manifest.json', data: JSON.stringify({ id: 'link', name: 'Link', version: '1.0.0' }) },
      { name: 'escape', data: '/etc', mode: 0o120777 },
    ])
    const r = await uploadPlugin(s, zip)
    assert.equal(r.status, 422)
    assert.match(r.body.error, /符号链接/)
    assertClean()
  })

  test('闸门 3 · 压缩炸弹：单文件声明超 5MB 被拒（不用真塞 5MB 数据）', async () => {
    const zip = makeZip([
      { name: 'manifest.json', data: JSON.stringify({ id: 'bomb1', name: 'Bomb', version: '1.0.0' }) },
      { name: 'big.bin.txt', data: 'x', declaredSize: 6 * 1024 * 1024 },
    ])
    const r = await uploadPlugin(s, zip)
    assert.equal(r.status, 422)
    assert.match(r.body.error, /5MB 上限/)
    assertClean()
  })

  test('闸门 3 · 压缩炸弹：解压总量超 60MB 被拒', async () => {
    const parts: ZipInput[] = [
      { name: 'manifest.json', data: JSON.stringify({ id: 'bomb2', name: 'Bomb2', version: '1.0.0' }) },
    ]
    // 每个声明 4MB（单文件合法），堆到第 16 个就破了 60MB 总量线
    for (let i = 0; i < 16; i++) {
      parts.push({ name: `part${i}.txt`, data: 'x', declaredSize: 4 * 1024 * 1024 })
    }
    const r = await uploadPlugin(s, makeZip(parts))
    assert.equal(r.status, 422)
    assert.match(r.body.error, /解压总量/)
    assertClean()
  })

  test('闸门 3 · 条目数超 800 被拒', async () => {
    const parts: ZipInput[] = [
      { name: 'manifest.json', data: JSON.stringify({ id: 'many', name: 'Many', version: '1.0.0' }) },
    ]
    for (let i = 0; i < 800; i++) parts.push({ name: `f${i}.txt`, data: 'y' })
    const r = await uploadPlugin(s, makeZip(parts))
    assert.equal(r.status, 422)
    assert.match(r.body.error, /超过上限/)
    assertClean()
  })

  test('闸门 4 · 扩展名白名单：.sh 被拒', async () => {
    const zip = goodPluginZip({ id: 'ext', extra: [{ name: 'run.sh', data: '#!/bin/sh\nrm -rf /\n' }] })
    const r = await uploadPlugin(s, zip)
    assert.equal(r.status, 422)
    assert.match(r.body.error, /不允许的文件类型/)
    assert.equal(fs.existsSync(path.join(s.pluginsDir, 'ext')), false)
    assertClean()
  })

  test('闸门 4 · 扩展名白名单：.html 被拒（不让插件目录变成第二个站点入口）', async () => {
    const zip = goodPluginZip({ id: 'html', extra: [{ name: 'index.html', data: '<h1>hi</h1>' }] })
    const r = await uploadPlugin(s, zip)
    assert.equal(r.status, 422)
    assert.match(r.body.error, /index\.html/)
    assertClean()
  })

  test('闸门 5 · manifest：缺文件 / 非法 id / 未知权限 / main 带路径', async () => {
    const noManifest = makeZip([{ name: 'ui.js', data: 'x' }])
    const r1 = await uploadPlugin(s, noManifest)
    assert.equal(r1.status, 400)
    assert.match(r1.body.error, /找不到 manifest\.json/)

    const badId = makeZip([{ name: 'manifest.json', data: JSON.stringify({ id: 'Bad_ID', name: 'x', version: '1.0.0' }) }])
    const r2 = await uploadPlugin(s, badId)
    assert.equal(r2.status, 400)
    assert.match(r2.body.error, /id .*不合法/)

    const badPerm = goodPluginZip({ id: 'perm', permissions: ['notes', 'root'] })
    const r3 = await uploadPlugin(s, badPerm)
    assert.equal(r3.status, 400)
    assert.match(r3.body.error, /未知权限 "root"/)

    const badMain = makeZip([{
      name: 'manifest.json',
      data: JSON.stringify({ id: 'main', name: 'x', version: '1.0.0', main: '../out.js' }),
    }])
    const r4 = await uploadPlugin(s, badMain)
    assert.equal(r4.status, 400)
    assert.match(r4.body.error, /只能是插件目录内的文件名/)

    assertClean()
  })

  test('服务端脚本用 ESM 语法：安装时就拦（否则启用后只在日志里报错）', async () => {
    const zip = goodPluginZip({ id: 'esm', server: 'export function onCall() { return 1 }\n' })
    const r = await uploadPlugin(s, zip)
    assert.equal(r.status, 400)
    assert.match(r.body.error, /CommonJS/)
    assertClean()
  })

  test('不是 zip / 空包 → 400', async () => {
    const r1 = await uploadPlugin(s, Buffer.from('这不是一个压缩包，只是一段文字'))
    assert.equal(r1.status, 400)
    assert.match(r1.body.error, /zip/)

    const empty = makeZip([])
    const r2 = await uploadPlugin(s, empty)
    assert.equal(r2.status, 400)
    assert.match(r2.body.error, /空的/)
    assertClean()
  })

  test('正常安装：落地、进清单、目录结构正确', async () => {
    const zip = goodPluginZip({ id: 'ok-plug', version: '1.0.0' })
    const r = await uploadPlugin(s, zip)
    assert.equal(r.status, 200, r.text)
    assert.equal(r.body.ok, true)
    assert.equal(r.body.action, 'installed')
    assert.equal(r.body.id, 'ok-plug')
    assert.equal(r.body.fileCount, 3)
    assert.ok(r.body.bytes > 0)
    assert.equal(fs.existsSync(path.join(s.pluginsDir, 'ok-plug', 'manifest.json')), true)

    const list = await s.api('/api/plugins')
    const found = list.json<any[]>().find((p) => p.id === 'ok-plug')
    assert.ok(found, '装完必须出现在插件清单里')
    assert.equal(found.enabled, true, '新装默认启用')
    assert.equal(found.hasServer, true)
    assertClean(['ok-plug'])
  })

  test('多一层子目录的包也能装，且落地目录用 manifest 的 id', async () => {
    const zip = goodPluginZip({ id: 'nested-plug', prefix: 'my-plugin-1.0.0/' })
    const r = await uploadPlugin(s, zip)
    assert.equal(r.status, 200, r.text)
    assert.equal(r.body.id, 'nested-plug')
    assert.equal(fs.existsSync(path.join(s.pluginsDir, 'nested-plug', 'manifest.json')), true)
    assert.equal(fs.existsSync(path.join(s.pluginsDir, 'my-plugin-1.0.0')), false)
  })
})

describe('插件安装 · 版本语义与卸载', () => {
  let s: Server
  before(async () => { s = await startServer('ver') })
  after(async () => { await s.stop() })

  test('同版本重装 → 409 冲突，带 installed/incoming；force=1 才覆盖', async () => {
    const first = await uploadPlugin(s, goodPluginZip({ id: 'vplug', version: '1.2.0' }))
    assert.equal(first.status, 200)
    assert.equal(first.body.action, 'installed')

    const again = await uploadPlugin(s, goodPluginZip({ id: 'vplug', version: '1.2.0' }))
    assert.equal(again.status, 409)
    assert.equal(again.body.code, 'conflict')
    assert.equal(again.body.detail.installed, '1.2.0')
    assert.equal(again.body.detail.incoming, '1.2.0')

    const forced = await uploadPlugin(s, goodPluginZip({ id: 'vplug', version: '1.2.0' }), true)
    assert.equal(forced.status, 200)
    assert.equal(forced.body.action, 'updated')
    assert.equal(forced.body.prevVersion, '1.2.0')
  })

  test('降级 → 409；升级 → 直接更新', async () => {
    const up = await uploadPlugin(s, goodPluginZip({ id: 'vplug', version: '1.3.1' }))
    assert.equal(up.status, 200)
    assert.equal(up.body.action, 'updated')

    const down = await uploadPlugin(s, goodPluginZip({ id: 'vplug', version: '1.3.0' }))
    assert.equal(down.status, 409)
    assert.equal(down.body.detail.installed, '1.3.1')

    // 带 -beta 后缀不影响主版本比较
    const patch = await uploadPlugin(s, goodPluginZip({ id: 'vplug', version: '1.4.0-beta.1' }))
    assert.equal(patch.status, 200)
    assert.equal(patch.body.version, '1.4.0-beta.1')
  })

  test('更新不改变原有开关状态', async () => {
    const off = await s.api('/api/plugins/vplug', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    })
    assert.equal(off.status, 200)
    assert.equal(off.body.enabled, false)

    const up = await uploadPlugin(s, goodPluginZip({ id: 'vplug', version: '1.5.0' }))
    assert.equal(up.status, 200)
    const list = await s.api('/api/plugins')
    assert.equal(list.json<any[]>().find((p) => p.id === 'vplug').enabled, false, '更新后应保持关闭')
  })

  test('卸载：目录消失、清单消失、再删返回 400', async () => {
    const del = await s.api('/api/plugins/vplug', { method: 'DELETE' })
    assert.equal(del.status, 200)
    assert.ok(del.body.removedFiles >= 3)
    assert.equal(fs.existsSync(path.join(s.pluginsDir, 'vplug')), false)

    const list = await s.api('/api/plugins')
    assert.equal(list.json<any[]>().some((p) => p.id === 'vplug'), false)

    const again = await s.api('/api/plugins/vplug', { method: 'DELETE' })
    assert.equal(again.status, 400)
    assert.match(again.body.error, /找不到/)
  })

  test('卸载不存在的插件 → 400，不是 500', async () => {
    const r = await s.api('/api/plugins/no-such-plugin', { method: 'DELETE' })
    assert.equal(r.status, 400)
    assert.equal(r.body.code, 'io')
  })
})
