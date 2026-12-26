/**
 * 标准 cron 表达式（v0.20.0）
 * ------------------------------------------------------------------
 * 为什么自己写而不是引 cron 库：
 *   1) 只为插件定时任务服务，只需要「这一分钟该不该跑」这一个函数；
 *   2) 依赖越少，镜像越小，离线安装越稳（飞牛上没法现场装依赖）；
 *   3) 语法只支持最常用的五段式，写错了立刻报错，比引入一堆边角语义更好维护。
 *
 * 支持：分 时 日 月 周（5 段，周 0 或 7 都表示周日）
 *   *      任意
 *   *\/5    每 5 个单位
 *   1-5    区间
 *   1,3,5  枚举
 *   9      单值
 *
 * 不支持（故意的）：秒级（用 ctx.cron.every）、@daily 这类别名、L/W/# 扩展。
 */

const FIELD_RANGES: Array<[number, number]> = [
  [0, 59],  // 分
  [0, 23],  // 时
  [1, 31],  // 日
  [1, 12],  // 月
  [0, 7],   // 周（7 归一成 0）
]

/** 解析单个字段，返回允许值集合 */
function parseField(raw: string, min: number, max: number): Set<number> {
  const out = new Set<number>()
  for (const part of raw.split(',')) {
    const piece = part.trim()
    if (!piece) throw new Error(`cron 字段为空: ${raw}`)

    // */n 或 a-b/n
    const [rangePart, stepPart] = piece.split('/')
    const step = stepPart === undefined ? 1 : Number(stepPart)
    if (!Number.isInteger(step) || step <= 0) throw new Error(`cron 步长非法: ${piece}`)

    let start: number
    let end: number
    if (rangePart === '*') {
      start = min
      end = max
    } else if (rangePart.includes('-')) {
      const [a, b] = rangePart.split('-').map(Number)
      if (!Number.isInteger(a) || !Number.isInteger(b)) throw new Error(`cron 区间非法: ${piece}`)
      start = a
      end = b
    } else {
      const n = Number(rangePart)
      if (!Number.isInteger(n)) throw new Error(`cron 数值非法: ${piece}`)
      // 单值 + 步长（如 5/10）按「从 5 开始到上界」处理，和 vixie-cron 一致
      start = n
      end = stepPart === undefined ? n : max
    }

    if (start < min || end > max || start > end) {
      throw new Error(`cron 超出范围 ${min}-${max}: ${piece}`)
    }
    for (let v = start; v <= end; v += step) out.add(v)
  }
  return out
}

export type ParsedCron = {
  minute: Set<number>
  hour: Set<number>
  day: Set<number>
  month: Set<number>
  /** 0-6，周日为 0 */
  weekday: Set<number>
}

/** 解析并校验；非法表达式抛错（注册时就能发现，而不是等到半夜不跑） */
export function parseCron(expr: string): ParsedCron {
  const parts = String(expr || '').trim().split(/\s+/)
  if (parts.length !== 5) {
    throw new Error(`cron 必须是 5 段（分 时 日 月 周），收到 ${parts.length} 段: "${expr}"`)
  }
  const [mi, ho, da, mo, we] = parts
  const weekday = new Set<number>()
  for (const v of parseField(we, FIELD_RANGES[4][0], FIELD_RANGES[4][1])) {
    weekday.add(v === 7 ? 0 : v)
  }
  return {
    minute: parseField(mi, FIELD_RANGES[0][0], FIELD_RANGES[0][1]),
    hour: parseField(ho, FIELD_RANGES[1][0], FIELD_RANGES[1][1]),
    day: parseField(da, FIELD_RANGES[2][0], FIELD_RANGES[2][1]),
    month: parseField(mo, FIELD_RANGES[3][0], FIELD_RANGES[3][1]),
    weekday,
  }
}

/**
 * 这一分钟（按本地时区）是否该触发。
 *
 * 日和周同时被指定时按 cron 传统语义取「或」：
 *   "0 9 1 * 1" = 每月 1 号 9 点，**以及**每周一 9 点。
 * 这个语义反直觉但所有 cron 实现都这样，改了才是坑。
 */
export function matchCron(c: ParsedCron, at: Date = new Date()): boolean {
  if (!c.minute.has(at.getMinutes())) return false
  if (!c.hour.has(at.getHours())) return false
  if (!c.month.has(at.getMonth() + 1)) return false

  const dayOk = c.day.has(at.getDate())
  const weekOk = c.weekday.has(at.getDay())
  const dayRestricted = c.day.size !== 31   // 不是全量，说明用户确实指定了日
  const weekRestricted = c.weekday.size !== 7

  if (dayRestricted && weekRestricted) return dayOk || weekOk
  if (dayRestricted) return dayOk
  if (weekRestricted) return weekOk
  return true
}

/** 分钟的唯一定位键，用于「同一分钟只跑一次」 */
export function minuteKey(at: Date = new Date()): number {
  return Math.floor(at.getTime() / 60000)
}
