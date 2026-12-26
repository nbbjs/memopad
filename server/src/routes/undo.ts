/**
 * 撤销（v0.7）
 * POST /api/undo/:token → 把上一次批量操作回滚，token 一次性
 */
import { Hono } from 'hono'
import { consumeUndo } from '../undo.js'
import { emitEvent } from '../plugins/host.js'

const router = new Hono()

router.post('/:token', (c) => {
  const res = consumeUndo(c.req.param('token'))
  if (!res) return c.json({ ok: false, error: '撤销已过期或已使用' }, 410)
  emitEvent('note.updated', { undo: true, restored: res.restored })
  return c.json({ ok: true, ...res })
})

export default router
