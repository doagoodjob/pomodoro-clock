/**
 * 每日学习打卡组合函数
 * ------------------------------------------------------------------
 * 职责:
 * - 读取/提交打卡记录(通过 dataApi,不直接调 storage)
 * - 根据 sessions 计算当日累计专注分钟数
 * - 重复打卡拦截(同一 date 只能打一次)
 * - 展示最近 14 天日期,已打卡高亮
 * - 计算连续打卡天数(今天未打卡时从昨天起算)
 *
 * 关键约定:
 * - today 用本地时区 YYYY-MM-DD(由 utils/date.js 的 formatDate 生成),
 *   绝不使用 new Date().toISOString().slice(0,10)。
 */

import { ref, computed } from 'vue'
import * as dataApi from '../services/api.js'
import * as storage from '../services/storage.js'
import { formatDate, isoNow } from '../utils/date.js'

export function useClock() {
  // 打卡记录列表
  const clocks = ref([])
  // 加载状态
  const loading = ref(false)
  // 操作提示
  const message = ref('')

  // 今天的本地日期 YYYY-MM-DD
  // 关键:formatDate 用 getFullYear/getMonth/getDate(本地时区),
  //      而非 toISOString().slice(0,10)(UTC)。详见下方说明。
  const today = formatDate()

  // sessions 版本号:每次专注完成写 session 后手动 bump,触发 todayMinutes 重算
  // 原因:storage 读取非响应式,computed 无法感知 localStorage 变化
  const sessionVersion = ref(0)

  // 已打卡日期集合(Set,便于 O(1) 查询)
  const clockedDates = computed(() => new Set(clocks.value.map((c) => c.date)))

  // 今天是否已打卡
  const todayClocked = computed(() => clockedDates.value.has(today))

  /**
   * 当日累计专注分钟数
   * - 数据源:sessions(LocalStorage 中的专注会话记录)
   * - 计算:过滤出 date === today 的 session,sum(minutes)
   * - 用途:打卡时作为 studyTime 提交
   * - 响应式:依赖 sessionVersion,专注完成后调用 refreshTodayMinutes 触发重算
   */
  const todayMinutes = computed(() => {
    sessionVersion.value // 依赖追踪
    const sessions = storage.read('sessions')
    return sessions
      .filter((s) => s.date === today)
      .reduce((sum, s) => sum + (Number(s.minutes) || 0), 0)
  })

  /** 专注完成写 session 后调用,刷新 todayMinutes */
  function refreshTodayMinutes() {
    sessionVersion.value++
  }

  // ============================================================
  // 一、加载打卡记录
  // ============================================================

  async function loadClocks() {
    loading.value = true
    try {
      const res = await dataApi.getClockList()
      clocks.value = Array.isArray(res.data) ? res.data : []
    } catch (e) {
      clocks.value = []
      message.value = '加载打卡记录失败'
    } finally {
      loading.value = false
    }
  }

  // ============================================================
  // 二、提交打卡
  // ============================================================

  /**
   * @param {number} [overrideMinutes] - 可选:覆盖分钟数(默认用 todayMinutes)
   * @returns {{ok:boolean, reason?:string}}
   *
   * 流程:
   * 1. 重复打卡拦截(前端按 date 唯一性)
   * 2. 计算 studyTime(当日累计专注分钟)
   * 3. 调 dataApi.addClock 提交
   * 4. 成功后 push 到 clocks,UI 立即更新
   * 5. (App.vue 侧负责刷新统计)
   */
  async function clockIn(overrideMinutes) {
    // 1. 重复拦截
    if (todayClocked.value) {
      message.value = '今日已打卡,请勿重复'
      return { ok: false, reason: '今日已打卡' }
    }

    // 2. 计算时长
    const studyTime = overrideMinutes !== undefined ? overrideMinutes : todayMinutes.value

    // 3. 提交(即使 studyTime=0 也允许打卡,表示今日有打卡行为但未专注)
    try {
      const res = await dataApi.addClock({ date: today, studyTime })
      if (res.data) {
        clocks.value.push(res.data)
      }
      message.value = '打卡成功!'
      return { ok: true }
    } catch (e) {
      message.value = '打卡失败,请稍后重试'
      return { ok: false, reason: '打卡失败' }
    }
  }

  // ============================================================
  // 三、最近 14 天日期列表
  // ============================================================

  /**
   * 生成最近 14 天的日期数组(含今天,倒序:今天在前)
   * @returns {Array<{date:string, isToday:boolean, clocked:boolean}>}
   *
   * 倒序设计:日历从今天往回看,用户最关心今天与最近几天
   */
  const recent14Days = computed(() => {
    const days = []
    for (let i = 0; i < 14; i++) {
      const d = new Date()
      d.setDate(d.getDate() - i)
      const dateStr = formatDate(d)
      days.push({
        date: dateStr,
        isToday: dateStr === today,
        clocked: clockedDates.value.has(dateStr)
      })
    }
    return days
  })

  // ============================================================
  // 四、连续打卡天数(streak)
  // ============================================================

  /**
   * 计算连续打卡天数
   * - 规则:从今天(或昨天,若今天未打卡)往回数连续打卡的天数
   * - 今天已打卡 → 从今天起算
   * - 今天未打卡 → 从昨天起算(需求:允许今天尚未打卡时从昨天开始计算)
   * - 遇到第一个未打卡的日期即停止
   *
   * 示例:
   *   今天打卡,昨天打卡,前天未打卡 → streak=2
   *   今天未打卡,昨天打卡,前天打卡 → streak=2
   *   今天未打卡,昨天未打卡 → streak=0
   */
  const streak = computed(() => {
    const set = clockedDates.value
    let count = 0

    // 确定起点:今天已打卡从今天起,否则从昨天起
    let startOffset = 0
    if (!set.has(today)) {
      startOffset = 1 // 从昨天起算
    }

    for (let i = startOffset; i < 365; i++) {
      const d = new Date()
      d.setDate(d.getDate() - i)
      const dateStr = formatDate(d)
      if (set.has(dateStr)) {
        count++
      } else {
        break // 遇到断点停止
      }
    }
    return count
  })

  return {
    // 状态
    clocks,
    today,
    todayClocked,
    todayMinutes,
    recent14Days,
    streak,
    loading,
    message,
    // 方法
    loadClocks,
    clockIn,
    refreshTodayMinutes
  }
}
