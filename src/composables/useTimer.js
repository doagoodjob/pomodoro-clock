/**
 * 计时器组合函数
 * ------------------------------------------------------------------
 * 设计核心:基于"绝对 deadline"反推剩余时间,杜绝后台节流漂移
 *
 * 为什么不用 `setInterval` 每秒 `remaining--`?
 * 1. setInterval 不保证精确 1 秒触发,JS 单线程被阻塞时回调会推迟;
 * 2. 浏览器对后台/非活动标签页的定时器会降频(最低 1Hz 甚至更慢),
 *    移动端切后台几乎暂停 → 切回后倒计时明显变慢;
 * 3. 多次暂停/继续用自减会累积误差,越跑越偏。
 *
 * 本方案:
 * - start/resume 时记录绝对时间戳 deadline = Date.now() + remaining*1000
 * - setInterval 仅作"显示刷新触发器",每 250ms 调一次 tick
 * - tick 内用 deadline - Date.now() 反推剩余秒数
 * - 后台节流时 tick 被推迟,但一旦恢复立即跳到正确值,无累积误差
 *
 * 为什么刷新频率 250ms,但显示仍按秒变化?
 * - display 是由 remaining(秒)格式化而来,remaining 用 Math.ceil(ms/1000)
 *   转为整数秒,所以只有"秒边界"跨越时 display 才变;
 * - 250ms 轮询保证在秒边界跨越后最多 250ms 内刷新到新值;
 * - 若用 1000ms 轮询,setInterval 抖动(±10-50ms)可能导致边界检测
 *   延迟一整个周期(用户看到 25:00 多停留 1 秒才跳 24:59);
 * - 250ms 的 CPU 开销可忽略(4 次/秒,仅做减法 + 赋值),但显示更顺滑。
 */

import { ref, computed, onUnmounted } from 'vue'

// 显示刷新频率:250ms
// 选值权衡:< 100ms 浪费 CPU,> 500ms 显示切换有明显延迟感
const TICK_INTERVAL = 250

/**
 * @param {Object} options
 * @param {(finishedMode: 'study'|'rest') => void} [options.onComplete]
 *        一段计时结束时的回调,参数为刚结束的模式
 */
export function useTimer(options = {}) {
  const { onComplete } = options

  // 配置:内部以"秒"存储,避免后续重复分钟↔秒转换
  const studyDuration = ref(25 * 60) // 默认 25 分钟 = 1500 秒
  const restDuration = ref(5 * 60)   // 默认 5 分钟 = 300 秒

  // 当前模式
  const mode = ref('study') // 'study' | 'rest'

  // 是否正在倒计时(running=true 表示 ticker 在跑)
  const running = ref(false)

  // 剩余秒数:由 deadline 反推,非自减
  const remaining = ref(studyDuration.value)

  // 绝对截止时间戳(ms):start/resume 时设置,pause/reset 时清除
  // 不暴露给外部,内部变量
  let deadline = null

  // 定时器引用:全局唯一,防止叠加
  let tickerId = null

  // 显示文本 MM:SS 或 HH:MM:SS
  const display = computed(() => {
    const s = remaining.value
    const h = Math.floor(s / 3600)
    const m = Math.floor((s % 3600) / 60)
    const sec = s % 60
    const pad = (n) => String(n).padStart(2, '0')
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`
  })

  // 当前模式的总时长(秒),用于计算进度
  const total = computed(() =>
    mode.value === 'study' ? studyDuration.value : restDuration.value
  )

  // 进度 0~1(已用时间占比)
  const progress = computed(() => {
    if (total.value === 0) return 0
    return (total.value - remaining.value) / total.value
  })

  /**
   * 停止定时器(不改变 remaining)
   * - 清除 setInterval 引用,防止叠加
   * - 标记 running=false
   * 设计原因:被 pause/reset/handleComplete/onUnmounted 共用,
   *           集中管理"停止 ticker"的副作用。
   */
  function stopTicker() {
    if (tickerId !== null) {
      clearInterval(tickerId)
      tickerId = null
    }
    running.value = false
  }

  /**
   * tick:由 setInterval 每 250ms 触发
   * 职责:① 从 deadline 反推 remaining(刷新显示)
   *       ② 检测倒计时是否归零 → 触发完成
   *
   * 关键:remaining 永远由 deadline - Date.now() 计算,不自减
   *       → 后台节流恢复后,tick 一旦执行就跳到正确值,无累积漂移
   */
  function tick() {
    if (deadline === null) return
    const ms = deadline - Date.now()
    if (ms <= 0) {
      // 归零 → 触发完成
      remaining.value = 0
      handleComplete()
      return
    }
    // 向上取整:确保显示"1秒"时实际还剩 (0, 1000] ms
    // 避免显示"0秒"却还要等几百毫秒才触发完成的视觉错位
    remaining.value = Math.ceil(ms / 1000)
  }

  /**
   * 完成处理:一段计时归零后的统一流程
   * 1. 停止 ticker;
   * 2. 切换到另一模式(不自动开始,running 保持 false);
   * 3. 调用 onComplete 回调,通知外部(组件可弹窗、累计专注时长)。
   *
   * 注意:切换模式不自动开始,符合需求"结束后切换模式但不自动开始"。
   */
  function handleComplete() {
    const finishedMode = mode.value
    stopTicker()
    deadline = null
    // 切换模式并重置 remaining 为新模式的完整时长
    if (finishedMode === 'study') {
      mode.value = 'rest'
      remaining.value = restDuration.value
    } else {
      mode.value = 'study'
      remaining.value = studyDuration.value
    }
    // 通知外部
    if (typeof onComplete === 'function') {
      onComplete(finishedMode)
    }
  }

  /**
   * 开始 / 继续
   * - 若已在运行 → 直接返回,防止 ticker 叠加;
   * - 若 remaining<=0 → 直接返回,需先 reset;
   * - start 前先 stopTicker 做二次保险(极端场景下 tickerId 未被正确清理时兜底);
   * - 设置绝对 deadline = Date.now() + remaining*1000;
   * - 启动 250ms 间隔的 setInterval。
   */
  function start() {
    if (running.value) return // 防叠加:已在跑则不重复启动
    if (remaining.value <= 0) return // 已结束,需先 reset

    // 需求 #10:双重保护 — 如果 tickerId 残留(如组件外部直接操作),start 前先清
    stopTicker()

    running.value = true
    // 绝对锚点:无论后续 setInterval 怎么抖动,deadline 不变
    deadline = Date.now() + remaining.value * 1000
    tickerId = setInterval(tick, TICK_INTERVAL)
  }

  /**
   * 暂停
   * - 若未运行 → 直接返回;
   * - 停 ticker 前,根据 deadline 反推最后一次 remaining(精确到秒);
   * - 清除 deadline,下次 start 时重新计算。
   *
   * 关键:暂停瞬间固化 remaining,确保 resume 后从精确位置继续,
   *       而非"丢失暂停到下次 tick 之间的小数秒"。
   */
  function pause() {
    if (!running.value) return
    // 停 ticker 前,用 deadline 反推最新剩余(向上取整)
    if (deadline !== null) {
      const ms = deadline - Date.now()
      remaining.value = Math.max(0, Math.ceil(ms / 1000))
    }
    stopTicker()
    deadline = null
  }

  /**
   * 重置
   * - 停止 ticker;
   * - 清除 deadline;
   * - remaining 恢复为当前模式的完整时长。
   *
   * 不切换模式:重置后仍在原模式,用户可重新开始。
   */
  function reset() {
    stopTicker()
    deadline = null
    remaining.value = mode.value === 'study' ? studyDuration.value : restDuration.value
  }

  /**
   * 切换模式
   * @param {'study'|'rest'} newMode
   * - 停止 ticker;
   * - 切换 mode;
   * - remaining 重置为新模式的完整时长。
   *
   * 用于用户手动在"专注/休息"间切换(非自动完成触发的切换)。
   */
  function switchMode(newMode) {
    if (newMode !== 'study' && newMode !== 'rest') return
    stopTicker()
    deadline = null
    mode.value = newMode
    remaining.value = newMode === 'study' ? studyDuration.value : restDuration.value
  }

  /**
   * 应用新配置
   * @param {Object} config
   * @param {number} [config.studyDuration] 学习时长(分钟)
   * @param {number} [config.restDuration] 休息时长(分钟)
   *
   * 行为:
   * - 更新内部 studyDuration/restDuration(分钟→秒);
   * - 若当前未运行 → 同步刷新 remaining 为新模式完整时长(立即生效);
   * - 若当前正在运行 → 不打断当前会话,新时长下次 reset/完成时生效。
   *
   * 设计原因:运行中改时长若立即改 remaining/deadline 会破坏当前倒计时,
   *           用户预期"改完下次生效"更合理。
   */
  function applyConfig({ studyDuration: studyMin, restDuration: restMin } = {}) {
    if (typeof studyMin === 'number' && studyMin > 0) {
      studyDuration.value = Math.floor(studyMin * 60)
    }
    if (typeof restMin === 'number' && restMin > 0) {
      restDuration.value = Math.floor(restMin * 60)
    }
    // 未运行时同步当前显示(运行中不打断)
    if (!running.value) {
      remaining.value = mode.value === 'study' ? studyDuration.value : restDuration.value
    }
  }

  // 组件卸载时清理定时器,防止内存泄漏
  // (即使忘记 pause,卸载也会停掉 ticker,避免对已销毁组件回调)
  onUnmounted(() => {
    stopTicker()
  })

  return {
    // 状态(只读消费,外部不应直接修改)
    mode,
    running,
    remaining,
    progress,
    display,
    // 配置(供外部展示当前时长设置)
    studyDuration,
    restDuration,
    // 方法
    start,
    pause,
    reset,
    switchMode,
    applyConfig
  }
}
