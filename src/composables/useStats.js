/**
 * 数据统计组合函数
 * ------------------------------------------------------------------
 * 职责:
 * - 获取近 7 天 / 近 30 天统计数据
 * - 优先从本地 sessions 聚合(真实专注记录,口径与 todayMinutes 一致)
 * - 本地 sessions 为空时,降级请求 /stat/week 或 /stat/month(Mock API)
 * - 按日期求和 studyTime,缺失日期补 0,按从旧到新排序
 *
 * 设计变更原因:
 * - 原设计优先远端 stats → 但 Apifox 静态 Mock 返回固定示例数据,
 *   不反映实际专注记录 → 在线时图表显示假数据,离线时才显示真实数据(反直觉)
 * - 改为优先 sessions 聚合 → 在线/离线口径一致,数据真实
 * - 仅当 sessions 完全为空(新用户)时,才尝试远端 stats 获取示例数据
 */

import { ref, computed } from 'vue'
import * as dataApi from '../services/api.js'
import * as storage from '../services/storage.js'
import { formatDate, recentDays } from '../utils/date.js'

export function useStats() {
  // 当前时间范围:7 或 30
  const range = ref(7)
  // 图表数据(已聚合、已补 0、已排序)
  const chartData = ref([])
  // 总计专注分钟数(当前范围)
  const totalMinutes = computed(() =>
    chartData.value.reduce((sum, item) => sum + (item.studyTime || 0), 0)
  )
  // 加载状态
  const loading = ref(false)

  /**
   * 从本地 sessions 聚合统计数据
   * @param {number} days - 天数(7 或 30)
   * @returns {Array<{date:string, studyTime:number}>}
   *
   * 步骤:
   * 1. 生成近 N 天日期数组(recentDays 返回倒序:今天在前)
   * 2. 反转为正序(从旧到新)
   * 3. 读本地 sessions,按 date 聚合 sum(minutes)
   * 4. 每个日期关联聚合值,无记录补 0
   */
  function aggregateFromSessions(days) {
    // recentDays 返回 [今天, 昨天, ..., N天前],倒序
    const daysReversed = recentDays(days) // [今天, ..., N天前]
    const daysAsc = [...daysReversed].reverse() // [N天前, ..., 今天] 从旧到新

    // 读 sessions 并按 date 聚合
    const sessions = storage.read('sessions')
    const map = new Map()
    for (const s of sessions) {
      const cur = map.get(s.date) || 0
      map.set(s.date, cur + (Number(s.minutes) || 0))
    }

    // 关联并补 0
    return daysAsc.map((date) => ({
      date,
      studyTime: map.get(date) || 0
    }))
  }

  /**
   * 判断本地 sessions 是否有数据
   */
  function hasLocalSessions() {
    const sessions = storage.read('sessions')
    return Array.isArray(sessions) && sessions.length > 0
  }

  /**
   * 加载统计数据
   * - 优先从本地 sessions 聚合(口径与 todayMinutes/clocks 一致)
   * - 仅当 sessions 完全为空时,降级请求远端 /stat/week 或 /stat/month
   * - 保证返回的数据:已补 0、已按从旧到新排序
   *
   * @param {number} [days] - 可选,覆盖当前 range
   */
  async function loadStats(days) {
    if (days) range.value = days
    loading.value = true
    try {
      // 1. 优先用本地 sessions 聚合(真实专注数据)
      if (hasLocalSessions()) {
        chartData.value = aggregateFromSessions(range.value)
      } else {
        // 2. sessions 为空(新用户)→ 尝试远端获取示例数据
        const res =
          range.value === 7
            ? await dataApi.getStatWeek()
            : await dataApi.getStatMonth()

        if (res && Array.isArray(res.data) && res.data.length > 0) {
          chartData.value = normalizeData(res.data, range.value)
        } else {
          // 远端也空 → 本地聚合(全 0)
          chartData.value = aggregateFromSessions(range.value)
        }
      }
    } catch (e) {
      // 异常 → 降级本地聚合
      chartData.value = aggregateFromSessions(range.value)
    } finally {
      loading.value = false
    }
  }

  /**
   * 规范化远端数据:补 0 + 排序
   * @param {Array} data - 远端返回的 {date, studyTime} 数组(可能缺日期)
   * @param {number} days - 天数
   */
  function normalizeData(data, days) {
    const daysReversed = recentDays(days)
    const daysAsc = [...daysReversed].reverse()
    const map = new Map(data.map((item) => [item.date, Number(item.studyTime) || 0]))
    return daysAsc.map((date) => ({
      date,
      studyTime: map.get(date) || 0
    }))
  }

  /** 切换时间范围并重新加载 */
  async function switchRange(days) {
    await loadStats(days)
  }

  return {
    range,
    chartData,
    totalMinutes,
    loading,
    loadStats,
    switchRange
  }
}
