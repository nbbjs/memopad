/**
 * 设置与功能开关（v0.7）
 * - GET  /api/settings        → 开关当前值 + 注册表（前端照着渲染，不写死文案）
 * - PATCH /api/settings/flags → 改一个开关
 */
import { Hono } from 'hono'
import { FLAGS, readFlags, setFlag } from '../config/flags.js'

const router = new Hono()

router.get('/', (c) => c.json({ flags: readFlags(), definitions: FLAGS }))

router.patch('/flags', async (c) => {
  const body = await c.req.json().catch(() => ({}))
  const key = typeof body.key === 'string' ? body.key : ''
  if (!key) return c.json({ error: 'key 不能为空' }, 400)
  const value = body.value === true || body.value === '1' || body.value === 1
  const next = setFlag(key, value)
  if (next === null) return c.json({ error: `未知开关：${key}` }, 400)
  return c.json({ ok: true, flags: readFlags() })
})

export default router
