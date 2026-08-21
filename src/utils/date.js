/**
 * 日期工具(纯函数,无副作用)
 *
 * 关键约定:所有"日期"用本地时区的 YYYY-MM-DD(不用 UTC,避免午夜错位)。
 *
 * 为什么不用 toISOString().slice(0,10)?
 * - toISOString() 返回 UTC 时间。东八区(UTC+8)凌晨 00:00~07:59,
 *   UTC 仍是前一天。例如 2026-08-21 00:30 本地 → toISOString 得 '2026-08-20T16:30:00Z'
 *   → slice(0,10) = '2026-08-20'(前一天)。
 * - 这会导致:用户凌晨专注 25 分钟 → session.date 记为昨天 → todayMinutes 算 0
 *   → 打卡日期错位 → 连续打卡断档 → 统计图表错位。
 * - formatDate 用 getFullYear/getMonth/getDate(本地时区)始终返回用户看到的"今天"。
 */

const pad = (n) => String(n).padStart(2, '0')

/**
 * 格式化日期为 YYYY-MM-DD(本地时区)
 * @param {Date} [date=new Date()]
 * @returns {string} 如 '2026-08-20'
 */
export function formatDate(date = new Date()) {
  const y = date.getFullYear()
  const m = pad(date.getMonth() + 1)
  const d = pad(date.getDate())
  return `${y}-${m}-${d}`
}

/**
 * 当前时间的 ISO 字符串(如 '2026-08-20T08:30:02.000Z')
 * 用于 createTime 字段
 */
export function isoNow() {
  return new Date().toISOString()
}

/**
 * 生成最近 N 天的日期数组(含今天,倒序)
 * @param {number} n - 天数,如 7
 * @returns {string[]} 如 ['2026-08-20', '2026-08-19', ..., '2026-08-14']
 *
 * 用途:统计图 X 轴日期补全(未打卡日期也要显示 studyTime=0)
 */
export function recentDays(n) {
  const days = []
  for (let i = 0; i < n; i++) {
    const d = new Date()
    d.setDate(d.getDate() - i)
    days.push(formatDate(d))
  }
  return days
}
