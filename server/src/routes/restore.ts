/**
 * 恢复接口（v0.21）
 * ------------------------------------------------------------------
 * 分两步，故意不合成一步：
 *   POST /api/restore/inspect     上传 .tar.gz → 体检 → 返回 token 与"包里有什么"
 *   POST /api/restore/apply       { token, mode } → 真正写入
 * 为什么必须两步：恢复是**不可逆**的破坏性操作（虽然会自动先备份），
 * 用户必须先看到"这份备份有 1023 条便签、schema 10、完整性 ok"，再点确认。
 * 一步到位的接口会让人在没看见内容的情况下覆盖掉自己的库。
 *
 * 也可以用 backups 目录里已有的那份，不必再上传（POST /api/restore/local/:name/inspect）。
 */
import { Hono } from 'hono'
import { flagOn } from '../config/flags.js'
import { stagePackage, stageLocalBackup, applyStaged, readRestoreLog } from '../restore.js'

const router = new Hono()

function gate() {
  if (!flagOn('backup')) return '备份功能未开启（设置 → 高级功能）'
  if (!flagOn('restore')) return '恢复功能未开启（设置 → 高级功能）'
  return null
}

/** 体检上传的备份包 */
router.post('/inspect', async (c) => {
  const bad = gate()
  if (bad) return c.json({ error: bad }, 403)
  const body = await c.req.parseBody()
  const file = body['file']
  if (!(file instanceof File)) return c.json({ error: '请选择 .tar.gz 备份文件' }, 400)
  if (file.size > 512 * 1024 * 1024) return c.json({ error: '备份包不能超过 512MB' }, 413)
  try {
    const buf = Buffer.from(await file.arrayBuffer())
    const info = stagePackage(buf)
    return c.json({ ok: true, inspect: info })
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400)
  }
})

/** 体检 backups 目录里已有的某一份 */
router.post('/local/:name/inspect', (c) => {
  const bad = gate()
  if (bad) return c.json({ error: bad }, 403)
  try {
    const info = stageLocalBackup(c.req.param('name'))
    return c.json({ ok: true, inspect: info })
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400)
  }
})

/** 真正写入 */
router.post('/apply', async (c) => {
  const bad = gate()
  if (bad) return c.json({ error: bad }, 403)
  const body = (await c.req.json().catch(() => ({}))) as { token?: string; mode?: string; source?: string }
  const mode = body.mode === 'merge' ? 'merge' : 'replace'
  if (!body.token) return c.json({ error: '缺少 token（请先上传并体检）' }, 400)
  try {
    const source = body.source === 'local' ? 'local' : 'upload'
    const r = await applyStaged(body.token, mode, source)
    return c.json({ ...r, ok: true })
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400)
  }
})

/** 恢复历史（v0.22）：谁在什么时候把库换成了哪一份，出问题时第一个要看的地方 */
router.get('/log', (c) => {
  const bad = gate()
  if (bad) return c.json({ error: bad }, 403)
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') || 20)))
  return c.json({ log: readRestoreLog(limit) })
})

export default router
