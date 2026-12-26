/**
 * 备份接口（v0.13，管理员）
 *   GET  /api/backup        → 备份列表
 *   POST /api/backup        → 现在备份一次
 *   GET  /api/backup/:name  → 下载（tar.gz）
 *   DELETE /api/backup/:name
 *
 * 备份里有整个库和附件，等同"所有用户的数据"，所以多用户模式下只允许管理员调用。
 */
import { Hono } from 'hono'
import { createBackup, deleteBackup, listBackups, packBackup } from '../backup.js'
import { flagOn, setSetting } from '../config/flags.js'
import { pruneRemote, publicRemote, pushBackup, writeRemote } from '../remote.js'

const router = new Hono()

router.get('/', (c) => {
  if (!flagOn('backup')) return c.json({ error: '备份功能未开启（设置 → 高级功能）' }, 403)
  return c.json({ backups: listBackups(), keep: 7 })
})

router.post('/', (c) => {
  if (!flagOn('backup')) return c.json({ error: '备份功能未开启（设置 → 高级功能）' }, 403)
  try {
    const info = createBackup()
    setSetting('last_backup', new Date().toISOString())
    return c.json({ ok: true, backup: info }, 201)
  } catch (err) {
    return c.json({ error: '备份失败：' + (err as Error).message }, 500)
  }
})

/** 远端配置（v0.15）：读回显、写保存。口令只回 hasPassword，不吐明文。 */
router.get('/remote/config', (c) => {
  if (!flagOn('backup')) return c.json({ error: '备份功能未开启' }, 403)
  return c.json({ config: publicRemote(), enabled: flagOn('remoteBackup') })
})

router.patch('/remote/config', async (c) => {
  if (!flagOn('backup')) return c.json({ error: '备份功能未开启' }, 403)
  const body = await c.req.json().catch(() => ({}))
  const cfg = writeRemote({
    url: typeof body.url === 'string' ? body.url : undefined,
    user: typeof body.user === 'string' ? body.user : undefined,
    pass: typeof body.pass === 'string' ? body.pass : undefined,
    dir: typeof body.dir === 'string' ? body.dir : undefined,
  } as any)
  return c.json({ ok: true, config: publicRemote(), dir: cfg.dir })
})

/** 手动把某一份推到远端 */
router.post('/:name/push', async (c) => {
  if (!flagOn('backup')) return c.json({ error: '备份功能未开启' }, 403)
  if (!flagOn('remoteBackup')) return c.json({ error: '还没开启"备份推送远端"' }, 403)
  const name = c.req.param('name')
  const buf = packBackup(name)
  if (!buf) return c.json({ error: '没有这份备份' }, 404)
  const r = await pushBackup(name, buf)
  if (!r.ok) return c.json({ error: '推送失败：' + (r.error || '未知原因') }, 502)
  void pruneRemote(7)
  return c.json({ ok: true, remote: r })
})

router.get('/:name', (c) => {
  if (!flagOn('backup')) return c.json({ error: '备份功能未开启' }, 403)
  const name = c.req.param('name')
  const buf = packBackup(name)
  if (!buf) return c.json({ error: '没有这份备份' }, 404)
  return new Response(new Uint8Array(buf), {
    headers: {
      'Content-Type': 'application/gzip',
      'Content-Disposition': `attachment; filename="memopad-backup-${name}.tar.gz"`,
      'Cache-Control': 'no-store',
    },
  })
})

router.delete('/:name', (c) => {
  if (!flagOn('backup')) return c.json({ error: '备份功能未开启' }, 403)
  const ok = deleteBackup(c.req.param('name'))
  return ok ? c.json({ ok: true }) : c.json({ error: '没有这份备份' }, 404)
})

export default router
