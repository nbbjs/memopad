/**
 * 单人数据"搬家"（v0.8）
 * ------------------------------------------------------------------
 * 场景：一个人用 v0.7 攒了半年便签，某天打开多用户，创建第一个账号——
 *       他期待的是"我原来的便签还在"，而不是"空白笔记本"。
 *
 * 做法：把主库里的业务表按行搬进这个人的库（ATTACH + INSERT SELECT）。
 *   为什么不是拷文件：用户库可能已经被先到的请求建出来了（空库），
 *   覆盖文件要关连接，行拷贝不挑时机，且天然幂等（只在该用户库为空时执行）。
 *   为什么不删主库数据：万一以后关掉多用户，还能回到原来那一份，多占一份磁盘换一条退路。
 */
import { getDb, getMainDb, currentOwner } from '../db.js'

const TABLES = ['notes', 'tags', 'note_tags', 'attachments']

export function seedUserFromMainDb(): number {
  const owner = currentOwner()
  if (!owner) return 0
  const user = getDb()
  const main = getMainDb()
  const has = (user.prepare('SELECT COUNT(*) AS n FROM notes').get() as { n: number }).n
  if (has > 0) return 0 // 已经有数据了，绝不覆盖
  const src = (main.prepare('SELECT COUNT(*) AS n FROM notes').get() as { n: number }).n
  if (src === 0) return 0

  // ATTACH 需要主库文件路径；main 已经在用，直接 attach 同一个文件也没问题（只读地用）
  const path = main.name
  user.exec(`ATTACH DATABASE '${path.replace(/'/g, "''")}' AS seed`)
  try {
    user.transaction(() => {
      for (const t of TABLES) {
        try {
          user.prepare(`INSERT OR IGNORE INTO main.${t} SELECT * FROM seed.${t}`).run()
        } catch (err) {
          console.warn(`[seed] 表 ${t} 搬迁跳过：`, (err as Error).message)
        }
      }
    })()
  } finally {
    user.exec('DETACH DATABASE seed')
  }
  return src
}
