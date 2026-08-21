<script setup>
/**
 * App.vue —— 计时器主界面(本轮补:加载状态/异常处理/网络恢复)
 * - 需求 #1: 初始化期间显示 loading 遮罩
 * - 需求 #2: 所有保存操作期间用 saving 锁 + 按钮禁用,防重复提交
 * - 需求 #5: 顶部显示离线横幅
 * - 需求 #7: online 事件后重放 pending,并 toast 同步结果
 * - 需求 #9: Toast 统一用 createToast,内部清旧定时器避免被提前关闭
 * - 需求 #11: 描述字段走 validateTaskDesc,时长整数二次归一化
 * - 需求 #12: 所有 catch 处直接显示通用文案,不拼 error.message
 */
import { ref, reactive, onMounted, onUnmounted } from 'vue'
import { useTimer } from './composables/useTimer.js'
import { useTask } from './composables/useTask.js'
import { useClock } from './composables/useClock.js'
import { useStats } from './composables/useStats.js'
import StatsChart from './components/StatsChart.vue'
import {
  saveConfig as apiSaveConfig,
  getConfig as apiGetConfig,
  onReplayDone,
  replayPending
} from './services/api.js'
import * as storage from './services/storage.js'
import { isoNow, formatDate } from './utils/date.js'
import {
  validateStudyDuration,
  validateRestDuration,
  validateTaskDesc,
  validateTaskContent
} from './utils/validator.js'

// ============================================================
// 一、timer 实例
// ============================================================

/**
 * onComplete 回调:一段计时结束触发
 * - 仅当 finishedMode === 'study' 时生成 session(需求:完整完成 study 才记录)
 * - 弹出完成弹窗提示用户
 */
const timer = useTimer({
  onComplete: (finishedMode) => {
    // 只记录"完整完成的专注会话"(中途 reset/pause 不触发 onComplete)
    if (finishedMode === 'study') {
      const minutes = Math.round(timer.studyDuration.value / 60)
      saveSession(minutes)
      lastCompletedMinutes.value = minutes
      // 专注完成写 session 后,刷新打卡模块的 todayMinutes(供打卡读取)
      refreshTodayMinutes()
      // 同时刷新统计图表(新增 session 后数据变化)
      loadStats()
    } else {
      lastCompletedMinutes.value = 0
    }
    lastCompletedMode.value = finishedMode
    showCompleteDialog.value = true
  }
})

// 解构为顶层 ref,使模板自动解包
// 原因:useTimer 返回普通对象,嵌套其中的 ref 在模板中不会自动解包,
//       直接用 timer.running 会得到 ref 对象本身(恒为 truthy),
//       导致按钮文本始终显示"暂停"。解构为顶层绑定后模板自动解包。
const { mode, running, display, progress } = timer

// ============================================================
// 一·二、task 实例(任务管理)
// ============================================================
const {
  tasks, currentTaskId, currentTask,
  loadTasks, addTask: taskAdd, updateTask: taskUpdate,
  toggleStatus: taskToggle, deleteTask: taskDelete,
  clearAll: taskClearAll, setCurrentTask: taskSetCurrent
} = useTask()

// 新增任务输入
const newTaskContent = ref('')
const newTaskDesc = ref('')
// 编辑任务相关
const editingId = ref(null)
const editDraft = reactive({ content: '', description: '' })
// 清空确认弹窗
const showClearConfirm = ref(false)

// ============================================================
// 通用:Toast(需求 #9 — 连续 Toast 不会被旧定时器提前关闭)
// ============================================================
// 每个 msg 插槽都有独立的 timer。每次新消息先 clearTimeout 旧的,再启动新的。
const toastTimers = new Map()
function setToast(target, text, ms = 2500) {
  target.value = text
  if (!text) return
  if (toastTimers.has(target)) {
    clearTimeout(toastTimers.get(target))
  }
  const t = setTimeout(() => {
    target.value = ''
    toastTimers.delete(target)
  }, ms)
  toastTimers.set(target, t)
}
// 任务提示
const taskMsg = ref('')
function showTaskMsg(msg) { setToast(taskMsg, msg) }
// 打卡提示
const clockMsg = ref('')
function showClockMsg(msg) { setToast(clockMsg, msg) }
// 全局 Toast(离线/同步等场景)
const globalMsg = ref('')
function showGlobalMsg(msg, ms = 3500) { setToast(globalMsg, msg, ms) }

// 卸载时清理所有 toast 定时器(需求 #10)
function clearAllToastTimers() {
  for (const t of toastTimers.values()) clearTimeout(t)
  toastTimers.clear()
}

// ============================================================
// 需求 #1/#2/#5:初始化 loading / 操作 saving 锁 / 离线状态
// ============================================================
const initLoading = ref(true)
// 离线状态(顶部横幅)
const isOnline = ref(typeof navigator !== 'undefined' ? navigator.onLine !== false : true)
// pending 数量(离线横幅上显示)
const pendingCount = ref(0)
function refreshPendingCount() {
  try { pendingCount.value = (storage.read('pending') || []).length } catch (_) { pendingCount.value = 0 }
}
// 各写操作的提交锁(按钮禁用 + 文案切换)
const saving = reactive({
  setting: false,    // 设置保存
  addTask: false,    // 新增任务
  editTask: false,   // 编辑任务
  deleteTask: false, // 删除任务
  clearAll: false,   // 清空任务
  clockIn: false     // 打卡
})

// online/offline 监听回调(用于 onUnmounted 移除)
function handleOnlineEvent() {
  isOnline.value = true
  showGlobalMsg('网络已恢复,正在同步...')
  // 稍延迟 300ms 再重放,给网络连接稳定一下
  setTimeout(() => {
    replayPending().then((r) => {
      refreshPendingCount()
      if (!r) return
      if (r.synced > 0 && r.failed === 0) {
        showGlobalMsg(`同步完成:已上传 ${r.synced} 条`)
      } else if (r.synced > 0 && r.failed > 0) {
        showGlobalMsg(`已同步 ${r.synced} 条,${r.failed} 条失败,下次联网重试`)
      } else if (r.total > 0 && r.synced === 0) {
        showGlobalMsg('同步未完成,下次联网继续')
      }
    }).catch(() => { showGlobalMsg('同步异常,稍后重试') })
  }, 300)
}
function handleOfflineEvent() {
  isOnline.value = false
  showGlobalMsg('当前网络不可用,操作将暂存本地')
}

// 添加任务
async function handleAddTask() {
  if (saving.addTask) return
  // 需求 #11:输入边界校验(名称 + 描述)
  const cv = validateTaskContent(newTaskContent.value)
  if (!cv.valid) { showTaskMsg(cv.reason); return }
  const dv = validateTaskDesc(newTaskDesc.value)
  if (!dv.valid) { showTaskMsg(dv.reason); return }

  saving.addTask = true
  try {
    const r = await taskAdd(cv.value, dv.value)
    if (r.ok) {
      newTaskContent.value = ''
      newTaskDesc.value = ''
      refreshPendingCount()
      showTaskMsg('已添加')
    } else {
      showTaskMsg(r.reason || '添加失败')
    }
  } catch (e) {
    // 需求 #12:不显示异常对象
    showTaskMsg('添加失败,请重试')
  } finally {
    saving.addTask = false
  }
}

// 进入编辑
function startEdit(task) {
  editingId.value = task.id
  editDraft.content = task.content
  editDraft.description = task.description || ''
}

// 取消编辑
function cancelEdit() {
  editingId.value = null
}

// 保存编辑
async function saveEdit(task) {
  if (saving.editTask) return
  // 需求 #11:编辑也走边界校验
  const cv = validateTaskContent(editDraft.content)
  if (!cv.valid) { showTaskMsg(cv.reason); return }
  const dv = validateTaskDesc(editDraft.description)
  if (!dv.valid) { showTaskMsg(dv.reason); return }

  saving.editTask = true
  try {
    const r = await taskUpdate({
      id: task.id,
      content: cv.value,
      description: dv.value
    })
    if (r.ok) {
      editingId.value = null
      refreshPendingCount()
      showTaskMsg('已更新')
    } else {
      showTaskMsg(r.reason || '更新失败')
    }
  } catch (e) {
    showTaskMsg('更新失败,请重试')
  } finally {
    saving.editTask = false
  }
}

// 切换状态
async function handleToggle(id) {
  try {
    await taskToggle(id)
    refreshPendingCount()
  } catch (e) {
    showTaskMsg('切换失败')
  }
}

// 删除任务
async function handleDeleteTask(id) {
  if (saving.deleteTask) return
  saving.deleteTask = true
  try {
    await taskDelete(id)
    refreshPendingCount()
    showTaskMsg('已删除')
  } catch (e) {
    showTaskMsg('删除失败,请重试')
  } finally {
    saving.deleteTask = false
  }
}

// 设为当前专注任务
function handleSetCurrent(id) {
  const r = taskSetCurrent(id)
  showTaskMsg(r.ok ? '已设为当前专注任务' : (r.reason || '设置失败'))
}

// 清空全部(弹确认)
function openClearConfirm() {
  if (!tasks.value.length) return
  showClearConfirm.value = true
}

async function confirmClearAll() {
  if (saving.clearAll) return
  saving.clearAll = true
  try {
    const r = await taskClearAll()
    showClearConfirm.value = false
    refreshPendingCount()
    showTaskMsg(r.ok ? '已清空全部任务' : (r.reason || '清空失败'))
  } catch (e) {
    showClearConfirm.value = false
    showTaskMsg('清空失败,请重试')
  } finally {
    saving.clearAll = false
  }
}

// ============================================================
// 一·三、clock 实例(每日打卡)
// ============================================================
const {
  today: clockToday,
  todayClocked,
  todayMinutes,
  recent14Days,
  streak,
  loadClocks,
  clockIn,
  refreshTodayMinutes
} = useClock()

// 点击打卡
async function handleClockIn() {
  if (saving.clockIn) return
  if (todayClocked.value) {
    showClockMsg('今日已打卡,请勿重复')
    return
  }
  saving.clockIn = true
  try {
    const r = await clockIn()
    if (r.ok) {
      refreshPendingCount()
      showClockMsg('打卡成功!')
      loadStats()
    } else {
      showClockMsg(r.reason || '打卡失败')
    }
  } catch (e) {
    // 需求 #12:不显示异常对象
    showClockMsg('打卡失败,请稍后重试')
  } finally {
    saving.clockIn = false
  }
}

// ============================================================
// 一·四、stats 实例(数据统计)
// ============================================================
const {
  range: statRange,
  chartData,
  totalMinutes: statTotal,
  loadStats,
  switchRange
} = useStats()

// 图表类型:bar | line | area | pie
// 保存到 LocalStorage,刷新后保持用户选择
// 需求 #4:storage.read 本身会 catch JSON 损坏并返回默认值
let _initChartType = 'bar'
try {
  const _ct = storage.read('chartType')
  if (['bar', 'line', 'area', 'pie'].includes(_ct)) _initChartType = _ct
} catch (_) { /* 坏数据就用默认 bar */ }
const chartType = ref(_initChartType)
const chartTypeOptions = [
  { value: 'bar', label: '柱状' },
  { value: 'line', label: '折线' },
  { value: 'area', label: '面积' },
  { value: 'pie', label: '分布' }
]

// ============================================================
// 二、配置状态:config / configDraft
// ============================================================

/**
 * config:当前生效的配置(已应用给 timer 的)
 * - 来源:启动时从 LocalStorage 读(api.getConfig 兜底在 onMounted 中按需)
 * - 用途:驱动 timer.applyConfig;展示当前设置
 */
const config = reactive({
  studyDuration: 25,
  restDuration: 5
})

/**
 * configDraft:设置弹窗中的草稿
 * - 用户在弹窗输入框编辑的是 draft,不影响正在运行的 timer
 * - 点击"保存"校验通过后,才把 draft 提交到 config 并 applyConfig + 调 API
 * - 点击"取消"直接丢弃 draft,下次打开重新从 config 同步
 *
 * 为什么需要 draft?
 * - 避免用户输入过程中(可能非法)实时污染 timer 与 config;
 * - 隔离"编辑态"与"生效态",符合"草稿-提交"模式。
 */
const configDraft = reactive({
  studyDuration: 25,
  restDuration: 5
})

// 设置弹窗显示
const showSettingDialog = ref(false)
// 完成弹窗显示
const showCompleteDialog = ref(false)
// 完成弹窗内容
const lastCompletedMode = ref('study')
const lastCompletedMinutes = ref(0)

// 输入校验错误提示
const settingErrors = reactive({
  studyDuration: '',
  restDuration: ''
})

// 统计范围切换 loading 锁(避免 7/30 天连点)
const switchingRange = ref(false)
async function handleSwitchRange(days) {
  if (switchingRange.value) return
  switchingRange.value = true
  try { await switchRange(days) }
  finally { switchingRange.value = false }
}

// 图表类型切换:加 try/catch(需求 #12),并捕获可能的 storage 写入异常
function handleChartTypeChange(v) {
  try {
    chartType.value = v
    storage.write('chartType', v)
  } catch (e) {
    // 存储写入失败不影响 chartType 内存值
  }
}

// ============================================================
// 三、初始化:读本地配置 → 并发加载 4 份数据 → 关闭 loading
// ============================================================

let unsubscribeReplayDone = null

onMounted(async () => {
  try {
    // 需求 #4:JSON 缓存损坏时页面仍可初始化
    // storage.read 已 try/catch + DEFAULTS 兜底,这里再加一层类型守卫
    let local
    try {
      local = storage.read('config')
    } catch (_) {
      local = null
    }
    if (
      local &&
      typeof local === 'object' &&
      typeof local.studyDuration === 'number' &&
      typeof local.restDuration === 'number' &&
      Number.isFinite(local.studyDuration) &&
      Number.isFinite(local.restDuration)
    ) {
      config.studyDuration = Math.max(1, Math.min(180, Math.floor(local.studyDuration)))
      config.restDuration = Math.max(1, Math.min(60, Math.floor(local.restDuration)))
    }

    // 同步给 timer
    timer.applyConfig(config)

    // 需求 #1:并发加载;全部完成后再关 loading(即使失败,fallback 也已填值)
    // 额外尝试 getConfig(如果 Mock 可用就用权威值覆盖本地);失败不影响
    const tasksP = (async () => { try { await loadTasks() } catch (_) { /* ignore */ } })()
    const clocksP = (async () => { try { await loadClocks() } catch (_) { /* ignore */ } })()
    const statsP = (async () => { try { await loadStats() } catch (_) { /* ignore */ } })()
    const cfgP = (async () => {
      try {
        const r = await apiGetConfig()
        if (r && r.data && typeof r.data.studyDuration === 'number' && typeof r.data.restDuration === 'number') {
          config.studyDuration = Math.max(1, Math.min(180, Math.floor(r.data.studyDuration)))
          config.restDuration = Math.max(1, Math.min(60, Math.floor(r.data.restDuration)))
          timer.applyConfig(config)
        }
      } catch (_) {
        // 远端 config 失败不影响,已有本地值
      }
    })()
    // 给个最小 200ms 展示 loading,避免瞬时消失(视觉体验)
    const minDelayP = new Promise((res) => setTimeout(res, 200))
    await Promise.all([tasksP, clocksP, statsP, cfgP, minDelayP])

    // 读取当前 pending 数量
    refreshPendingCount()

    // 需求 #5/#7:注册 online/offline 监听器
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('online', handleOnlineEvent)
      window.addEventListener('offline', handleOfflineEvent)
    }
    // 注册重放完成订阅(也可主动重放)
    unsubscribeReplayDone = onReplayDone(() => { refreshPendingCount() })

    // 如果启动时就在线 + 有 pending,尝试立即重放一次(静默)
    if (isOnline.value) {
      replayPending().then(() => refreshPendingCount()).catch(() => {})
    }
  } catch (e) {
    // 需求 #4 & #12:初始化任何阶段异常都不崩
    console.debug('[App] init error:', e)
  } finally {
    initLoading.value = false
  }
})

// 需求 #10:卸载时清理事件监听器与 Toast 定时器
onUnmounted(() => {
  if (typeof window !== 'undefined' && window.removeEventListener) {
    window.removeEventListener('online', handleOnlineEvent)
    window.removeEventListener('offline', handleOfflineEvent)
  }
  if (typeof unsubscribeReplayDone === 'function') {
    try { unsubscribeReplayDone() } catch (_) { /* ignore */ }
  }
  clearAllToastTimers()
})

// ============================================================
// 四、模式切换
// ============================================================

function switchToStudy() {
  if (mode.value === 'study') return
  timer.switchMode('study')
}

function switchToRest() {
  if (mode.value === 'rest') return
  timer.switchMode('rest')
}

// ============================================================
// 五、开始/暂停/重置
// ============================================================

function handleStartPause() {
  if (running.value) {
    timer.pause()
  } else {
    timer.start()
  }
}

function handleReset() {
  timer.reset()
}

// ============================================================
// 六、设置弹窗
// ============================================================

function openSetting() {
  // 打开时把当前生效配置同步到草稿
  configDraft.studyDuration = config.studyDuration
  configDraft.restDuration = config.restDuration
  settingErrors.studyDuration = ''
  settingErrors.restDuration = ''
  showSettingDialog.value = true
}

function closeSetting() {
  showSettingDialog.value = false
}

/**
 * 保存配置:
 * 1. 校验两个输入;
 * 2. 任一非法 → 给错误提示,不关闭弹窗;
 * 3. 全部合法 → 写 config → applyConfig(reset) → 调 API → 关闭弹窗。
 */
async function saveSetting() {
  if (saving.setting) return
  const s = validateStudyDuration(configDraft.studyDuration)
  const r = validateRestDuration(configDraft.restDuration)
  settingErrors.studyDuration = s.valid ? '' : s.reason
  settingErrors.restDuration = r.valid ? '' : r.reason
  if (!s.valid || !r.valid) return

  saving.setting = true
  try {
    // 需求 #11:二次归一化(确保 v-model.number 带来的小数分钟被截断成整数)
    const studyVal = Math.max(1, Math.min(180, Math.floor(s.value)))
    const restVal = Math.max(1, Math.min(60, Math.floor(r.value)))

    // 提交到生效配置
    config.studyDuration = studyVal
    config.restDuration = restVal

    // 应用到 timer(applyConfig 内部:未运行时同步 remaining,运行中不打断)
    timer.applyConfig(config)
    timer.reset()

    // 调 API 持久化(失败有 LocalStorage 兜底)
    let saveResult
    try {
      saveResult = await apiSaveConfig({ studyDuration: studyVal, restDuration: restVal })
    } catch (_) {
      // api 层已返回 offlineData,这里 catch 仅防御性
    }

    // 同步写本地快照
    storage.write('config', { studyDuration: studyVal, restDuration: restVal })
    refreshPendingCount()
    showGlobalMsg(saveResult && saveResult.offline ? '配置已暂存本地' : '配置已保存')
    closeSetting()
  } catch (e) {
    // 需求 #12:任何异常只给用户友好提示
    showGlobalMsg('保存配置失败,请重试')
  } finally {
    saving.setting = false
  }
}

// ============================================================
// 七、session 记录(完整完成 study 才记录)
// ============================================================

/**
 * 保存一条专注 session 到 LocalStorage
 * @param {number} minutes - 本次专注分钟数
 *
 * 设计原因:session 是统计模块的原始数据源;
 *           只有"完整完成 study"才记录,排除中途 reset/pause 的数据。
 *           taskId 取当前专注任务(若有),便于后续任务维度统计。
 */
function saveSession(minutes) {
  const sessions = storage.read('sessions')
  sessions.push({
    id: String(Date.now()),
    date: formatDate(),
    minutes,
    taskId: currentTaskId.value, // 当前专注任务 id(可能为 null)
    createTime: isoNow()
  })
  storage.write('sessions', sessions)
}

// ============================================================
// 八、完成弹窗关闭
// ============================================================

function closeCompleteDialog() {
  showCompleteDialog.value = false
}

// ============================================================
// 九、样式计算:conic-gradient 进度环
// ============================================================

// 专注/休息主色(与 CSS 变量保持一致,供 conic-gradient 内联使用)
const STUDY_COLOR = '#ff6347'
const REST_COLOR = '#4a90d9'

const currentColor = () => (mode.value === 'study' ? STUDY_COLOR : REST_COLOR)

/**
 * 表盘 conic-gradient 样式
 * - progress 0~1 对应 0~360deg
 * - 已完成部分用主色,剩余用浅灰
 * - 中心镂空(内圈白色)显示数字
 */
function dialStyle() {
  const deg = progress.value * 360
  const color = currentColor()
  return {
    background: `conic-gradient(${color} ${deg}deg, #f0f0f0 ${deg}deg 360deg)`
  }
}
</script>

<template>
  <div class="app-container">
    <!-- 需求 #1:初始化 loading 遮罩(全屏 + spinner) -->
    <div v-if="initLoading" class="init-loading">
      <div class="spinner"></div>
      <div class="init-loading-text">加载中...</div>
    </div>

    <!-- 需求 #5:离线横幅(始终贴顶,不遮挡内容) -->
    <div v-if="!isOnline" class="offline-banner">
      <span class="offline-dot"></span>
      <span class="offline-text">当前离线,操作将保存到本地</span>
      <span v-if="pendingCount > 0" class="offline-count">待同步 {{ pendingCount }} 条</span>
    </div>

    <!-- 需求 #7/#9:全局 Toast(网络恢复同步/离线提示等) -->
    <transition name="fade">
      <div v-if="globalMsg" class="global-toast">{{ globalMsg }}</div>
    </transition>

    <header class="app-header">
      <h1 class="app-title">番茄时钟</h1>
      <p class="app-subtitle">轻量化专注学习工具</p>
    </header>

    <!-- 区域一:计时器 + 今日进度(桌面双栏) -->
    <section class="zone-focus">
      <!-- 左:计时器 -->
      <div class="timer-card">
        <!-- 模式切换 -->
        <div class="mode-switch">
          <button
            class="mode-btn"
            :class="{ active: mode === 'study' }"
            @click="switchToStudy"
          >专注</button>
          <button
            class="mode-btn"
            :class="{ active: mode === 'rest' }"
            @click="switchToRest"
      >休息</button>
    </div>

    <!-- 圆形进度表盘 -->
    <div class="dial-wrap">
      <div class="dial" :style="dialStyle()">
        <div class="dial-inner">
          <div class="dial-time">{{ display }}</div>
          <div class="dial-mode">{{ mode === 'study' ? '专注中' : '休息中' }}</div>
        </div>
      </div>
    </div>

    <!-- 控制按钮 -->
    <div class="controls">
      <button class="ctrl-btn primary" @click="handleStartPause" :disabled="initLoading">
        {{ running ? '暂停' : '开始' }}
      </button>
      <button class="ctrl-btn" @click="handleReset" :disabled="initLoading">重置</button>
      <button class="ctrl-btn" @click="openSetting" :disabled="initLoading">设置</button>
    </div>

    <!-- 当前专注任务提示 -->
    <div v-if="currentTask" class="current-task-bar">
      <span class="current-label">当前专注:</span>
      <span class="current-name">{{ currentTask.content }}</span>
    </div>
      </div>

      <!-- 右:今日进度指标卡片 -->
      <div class="today-card">
        <div class="panel-header">
          <span class="panel-title">今日进度</span>
        </div>
        <div class="metric-grid">
          <div class="metric-item">
            <div class="metric-value">{{ todayMinutes }}</div>
            <div class="metric-label">专注分钟</div>
          </div>
          <div class="metric-item">
            <div class="metric-value sm">{{ todayClocked ? '已打卡' : '未打卡' }}</div>
            <div class="metric-label">今日打卡</div>
          </div>
          <div class="metric-item">
            <div class="metric-value">{{ streak }}</div>
            <div class="metric-label">连续天数</div>
          </div>
          <div class="metric-item">
            <div class="metric-value">{{ statTotal }}</div>
            <div class="metric-label">{{ statRange }}天累计</div>
          </div>
        </div>
      </div>
    </section>

    <!-- 区域二:任务表单 + 任务列表(桌面双栏) -->
    <section class="zone-task">
      <!-- 左:任务表单 -->
      <div class="task-panel task-form-panel">
        <div class="panel-header">
          <span class="panel-title">添加任务</span>
        </div>
        <!-- 新增任务输入 -->
        <div class="task-input-row">
          <input
            v-model="newTaskContent"
            class="task-input"
            placeholder="任务名称(必填)"
            maxlength="100"
            :disabled="saving.addTask"
            @keyup.enter="handleAddTask"
          />
          <input
            v-model="newTaskDesc"
            class="task-input desc"
            placeholder="描述(可选)"
            maxlength="500"
            :disabled="saving.addTask"
          />
          <button class="ctrl-btn primary small" @click="handleAddTask" :disabled="saving.addTask">
            {{ saving.addTask ? '保存中' : '添加' }}
          </button>
        </div>

        <!-- 任务提示 -->
        <div v-if="taskMsg" class="task-msg">{{ taskMsg }}</div>
      </div>

      <!-- 右:任务列表 -->
      <div class="task-panel task-list-panel">
        <div class="panel-header">
          <span class="panel-title">学习任务</span>
          <button
          v-if="tasks.length"
          class="text-btn danger"
          @click="openClearConfirm"
          :disabled="saving.clearAll"
        >清空全部</button>
        </div>

      <!-- 任务列表 -->
      <div v-if="tasks.length" class="task-list">
        <div
          v-for="t in tasks"
          :key="t.id"
          class="task-item"
          :class="{ done: t.status === '1', current: t.id === currentTaskId }"
        >
          <!-- 展示态 -->
          <template v-if="editingId !== t.id">
            <div class="task-main">
              <input
                type="checkbox"
                :checked="t.status === '1'"
                @change="handleToggle(t.id)"
              />
              <div class="task-text">
                <div class="task-content">{{ t.content }}</div>
                <div v-if="t.description" class="task-desc">{{ t.description }}</div>
              </div>
            </div>
            <div class="task-ops">
              <button
                v-if="t.status === '0' && t.id !== currentTaskId"
                class="text-btn"
                @click="handleSetCurrent(t.id)"
              >设为专注</button>
              <button class="text-btn" @click="startEdit(t)">编辑</button>
              <button class="text-btn danger" @click="handleDeleteTask(t.id)">删除</button>
            </div>
          </template>

          <!-- 编辑态 -->
          <template v-else>
            <div class="task-edit">
              <input v-model="editDraft.content" class="task-input" placeholder="任务名称" maxlength="100" :disabled="saving.editTask" />
              <input v-model="editDraft.description" class="task-input desc" placeholder="描述" maxlength="500" :disabled="saving.editTask" />
              <div class="task-edit-ops">
                <button class="ctrl-btn primary small" @click="saveEdit(t)" :disabled="saving.editTask">
                  {{ saving.editTask ? '保存中' : '保存' }}
                </button>
                <button class="ctrl-btn small" @click="cancelEdit" :disabled="saving.editTask">取消</button>
              </div>
            </div>
          </template>
        </div>
      </div>

      <!-- 空状态 -->
      <div v-else class="task-empty">暂无任务,添加一个开始专注吧</div>
    </div>
  </section>

    <!-- 区域三:打卡面板 -->
    <section class="zone-clock">
      <div class="clock-panel">
      <div class="panel-header">
        <span class="panel-title">每日打卡</span>
        <span class="streak-badge" v-if="streak > 0">连续 {{ streak }} 天</span>
      </div>

      <!-- 打卡状态与按钮 -->
      <div class="clock-status-row">
        <div class="clock-info">
          <div class="clock-date">{{ clockToday }}</div>
          <div class="clock-minutes">
            今日专注 <strong>{{ todayMinutes }}</strong> 分钟
          </div>
        </div>
        <button
          class="ctrl-btn primary"
          :disabled="todayClocked || saving.clockIn"
          @click="handleClockIn"
        >
          {{ todayClocked ? '今日已打卡' : saving.clockIn ? '打卡中...' : '打卡' }}
        </button>
      </div>

      <!-- 打卡提示 -->
      <div v-if="clockMsg" class="task-msg">{{ clockMsg }}</div>

      <!-- 最近 14 天日历 -->
      <div class="calendar-14">
        <div
          v-for="d in recent14Days"
          :key="d.date"
          class="cal-day"
          :class="{ clocked: d.clocked, 'is-today': d.isToday }"
        >
          <div class="cal-date">{{ d.date.slice(5) }}</div>
          <div class="cal-dot"></div>
        </div>
      </div>
      <div class="calendar-legend">
        <span class="legend-item"><span class="legend-dot clocked"></span>已打卡</span>
        <span class="legend-item"><span class="legend-dot"></span>未打卡</span>
      </div>
    </div>
    </section>

    <!-- 区域四:统计看板 -->
    <section class="zone-stats">
      <div class="stats-panel">
      <div class="panel-header">
        <span class="panel-title">学习统计</span>
        <div class="range-switch">
          <button
            class="range-btn"
            :class="{ active: statRange === 7 }"
            :disabled="switchingRange"
            @click="handleSwitchRange(7)"
          >近7天</button>
          <button
            class="range-btn"
            :class="{ active: statRange === 30 }"
            :disabled="switchingRange"
            @click="handleSwitchRange(30)"
          >近30天</button>
        </div>
      </div>

      <div class="stat-summary">
        <div class="stat-total">
          累计专注 <strong>{{ statTotal }}</strong> 分钟
        </div>
        <!-- 图表类型选择器 -->
        <div class="chart-type-switch">
          <button
            v-for="opt in chartTypeOptions"
            :key="opt.value"
            class="chart-type-btn"
            :class="{ active: chartType === opt.value }"
            @click="handleChartTypeChange(opt.value)"
          >{{ opt.label }}</button>
        </div>
      </div>

      <!-- ECharts 多类型图表(通过 props 接收 data 和 type) -->
      <StatsChart :data="chartData" :type="chartType" />
    </div>
    </section>

    <!-- 清空确认弹窗 -->
    <div v-if="showClearConfirm" class="modal-mask" @click.self="saving.clearAll || (showClearConfirm = false)">
      <div class="modal">
        <div class="modal-title">确认清空</div>
        <p class="modal-text">将删除全部 {{ tasks.length }} 条任务,不可恢复。是否继续?</p>
        <div class="modal-actions">
          <button class="ctrl-btn" @click="showClearConfirm = false" :disabled="saving.clearAll">取消</button>
          <button class="ctrl-btn primary" @click="confirmClearAll" :disabled="saving.clearAll">
            {{ saving.clearAll ? '清空中...' : '确认清空' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 设置弹窗 -->
    <div v-if="showSettingDialog" class="modal-mask" @click.self="saving.setting || closeSetting()">
      <div class="modal">
        <div class="modal-title">计时设置</div>
        <div class="form-row">
          <label>专注时长(分钟)</label>
          <input
            v-model.number="configDraft.studyDuration"
            type="number"
            min="1"
            max="180"
            step="1"
            placeholder="1~180"
            :disabled="saving.setting"
          />
          <span v-if="settingErrors.studyDuration" class="err">{{ settingErrors.studyDuration }}</span>
        </div>
        <div class="form-row">
          <label>休息时长(分钟)</label>
          <input
            v-model.number="configDraft.restDuration"
            type="number"
            min="1"
            max="60"
            step="1"
            placeholder="1~60"
            :disabled="saving.setting"
          />
          <span v-if="settingErrors.restDuration" class="err">{{ settingErrors.restDuration }}</span>
        </div>
        <div class="modal-actions">
          <button class="ctrl-btn" @click="closeSetting" :disabled="saving.setting">取消</button>
          <button class="ctrl-btn primary" @click="saveSetting" :disabled="saving.setting">
            {{ saving.setting ? '保存中...' : '保存' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 完成弹窗 -->
    <div v-if="showCompleteDialog" class="modal-mask" @click.self="closeCompleteDialog">
      <div class="modal">
        <div class="modal-title">
          {{ lastCompletedMode === 'study' ? '专注完成!' : '休息结束!' }}
        </div>
        <p class="modal-text">
          <template v-if="lastCompletedMode === 'study'">
            本次专注 {{ lastCompletedMinutes }} 分钟,已记录。建议休息一下。
          </template>
          <template v-else>
            休息完毕,继续专注吧!
          </template>
        </p>
        <div class="modal-actions">
          <button class="ctrl-btn primary" @click="closeCompleteDialog">知道了</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* ========== 初始化 Loading(需求 #1) ========== */
.init-loading {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: #fff;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
}
.spinner {
  width: 42px;
  height: 42px;
  border: 3px solid #f0f0f0;
  border-top-color: var(--color-primary, #ff6347);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .spinner { animation-duration: 2s; }
}
.init-loading-text {
  font-size: 0.9rem;
  color: var(--color-text-secondary, #666);
}

/* ========== 离线横幅(需求 #5) ========== */
.offline-banner {
  position: sticky;
  top: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 8px 16px;
  background: #fff4e5;
  color: #b36a00;
  font-size: 0.85rem;
  border-bottom: 1px solid #ffdca8;
}
.offline-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #e0a000;
  box-shadow: 0 0 0 2px rgba(224,160,0,0.18);
}
.offline-count {
  background: #fff;
  padding: 2px 8px;
  border-radius: 10px;
  font-size: 0.78rem;
  border: 1px solid #ffdca8;
}

/* ========== 全局 Toast(需求 #7/#9) ========== */
.global-toast {
  position: fixed;
  top: 24px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 10000;
  background: rgba(0,0,0,0.82);
  color: #fff;
  padding: 10px 18px;
  border-radius: 20px;
  font-size: 0.88rem;
  max-width: 90vw;
  box-shadow: 0 4px 14px rgba(0,0,0,0.18);
}
.fade-enter-active, .fade-leave-active {
  transition: opacity 0.25s ease, transform 0.25s ease;
}
.fade-enter-from, .fade-leave-to {
  opacity: 0;
  transform: translate(-50%, -8px);
}

/* ========== 容器与头部 ========== */
.app-container {
  min-height: 100vh;
  max-width: 1200px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  padding: var(--spacing-lg) var(--spacing-md) 40px;
  gap: var(--spacing-lg);
}
.app-header {
  text-align: center;
}
.app-title {
  font-size: 1.7rem;
  color: var(--color-primary);
  margin: 0;
  font-weight: 700;
}
.app-subtitle {
  font-size: 0.82rem;
  color: var(--color-text-light);
  margin-top: 2px;
}

/* ========== 区域分区(桌面双栏) ========== */
.zone-focus,
.zone-task {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--spacing-md);
  align-items: stretch;
}
.zone-clock,
.zone-stats {
  display: block;
}

/* ========== 计时器卡片 ========== */
.timer-card,
.today-card,
.task-panel,
.clock-panel,
.stats-panel {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  padding: var(--spacing-md);
  box-shadow: var(--shadow-sm);
  display: flex;
  flex-direction: column;
  gap: var(--spacing-md);
}
.timer-card {
  align-items: center;
}
.today-card {
  justify-content: flex-start;
}

/* 指标卡片网格 */
.metric-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--spacing-md);
}
.metric-item {
  background: var(--color-bg);
  border-radius: var(--radius);
  padding: var(--spacing-md);
  text-align: center;
}
.metric-value {
  font-size: 1.6rem;
  font-weight: 700;
  color: var(--color-primary);
  line-height: 1.2;
}
.metric-value.sm {
  font-size: 1rem;
}
.metric-label {
  font-size: 0.75rem;
  color: var(--color-text-light);
  margin-top: 4px;
}

/* ========== 模式切换 ========== */
.mode-switch {
  display: flex;
  gap: var(--spacing-sm);
  background: var(--color-bg);
  padding: 4px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
}
.mode-btn {
  padding: 8px 24px;
  border-radius: var(--radius-pill);
  font-size: 0.9rem;
  color: var(--color-text-light);
  transition: all var(--transition);
  min-height: 36px;
}
.mode-btn.active {
  color: #fff;
}
.mode-btn.active:first-child {
  background: var(--color-primary);
}
.mode-btn.active:last-child {
  background: var(--color-rest);
}

/* ========== 圆形表盘 ========== */
.dial-wrap {
  width: 100%;
  display: flex;
  justify-content: center;
}
.dial {
  width: 260px;
  height: 260px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.25s linear;
}
.dial-inner {
  width: 210px;
  height: 210px;
  border-radius: 50%;
  background: #fff;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.dial-time {
  font-size: 3rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--color-primary);
  letter-spacing: 2px;
}
.dial-mode {
  font-size: 0.85rem;
  color: var(--color-text-light);
}

/* ========== 控制按钮 ========== */
.controls {
  display: flex;
  gap: var(--spacing-sm);
}
.ctrl-btn {
  padding: 10px 24px;
  border-radius: var(--radius);
  border: 1px solid var(--color-border);
  background: #fff;
  color: var(--color-text-secondary);
  font-size: 0.95rem;
  transition: all var(--transition);
  min-height: var(--touch-min);
}
.ctrl-btn:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}
.ctrl-btn:active {
  transform: scale(0.96);
}
.ctrl-btn.primary {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: #fff;
}
.ctrl-btn.primary:hover {
  background: #ff5033;
}
.ctrl-btn.small {
  padding: 6px 12px;
  font-size: 0.85rem;
  min-height: 32px;
}
.ctrl-btn:disabled {
  background: #ccc;
  border-color: #ccc;
  color: #fff;
  cursor: not-allowed;
}
.ctrl-btn:disabled:hover {
  background: #ccc;
  border-color: #ccc;
}

/* ========== 当前专注任务条 ========== */
.current-task-bar {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 14px;
  background: var(--color-primary-light);
  border: 1px solid var(--color-primary-border);
  border-radius: var(--radius-pill);
  font-size: 0.85rem;
  max-width: 100%;
}
.current-label {
  color: var(--color-text-light);
}
.current-name {
  color: var(--color-primary);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ========== 面板头部 ========== */
.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--spacing-sm);
}
.panel-title {
  font-size: 1rem;
  font-weight: 600;
  color: var(--color-text);
}
.text-btn {
  background: none;
  border: none;
  color: var(--color-primary);
  font-size: 0.82rem;
  padding: 4px 8px;
  cursor: pointer;
  min-height: 32px;
}
.text-btn:hover {
  text-decoration: underline;
}
.text-btn.danger {
  color: var(--color-danger);
}
.text-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
  text-decoration: none;
}

/* 输入 disabled 视觉 */
.task-input:disabled,
.form-row input:disabled {
  background: #f7f7f7;
  color: #999;
  cursor: not-allowed;
}

/* ========== 任务表单与列表 ========== */
.task-form-panel {
  align-self: start;
}
.task-list-panel .task-list {
  max-height: 420px;
  overflow-y: auto;
}
.task-input-row {
  display: flex;
  gap: var(--spacing-sm);
  flex-wrap: wrap;
}
.task-input {
  flex: 1 1 140px;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  font-size: 0.9rem;
}
.task-input.desc {
  flex: 1.2 1 160px;
}
.task-input:focus {
  outline: none;
  border-color: var(--color-primary);
}
.task-msg {
  color: var(--color-primary);
  font-size: 0.82rem;
  padding: 4px 0;
}

.task-list {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-sm);
}
.task-item {
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  padding: 10px 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--spacing-sm);
  transition: background var(--transition);
}
.task-item:hover {
  background: var(--color-divider);
}
.task-item.done {
  background: var(--color-divider);
}
.task-item.done .task-content {
  color: #aaa;
  text-decoration: line-through;
}
.task-item.done .task-desc {
  color: #ccc;
  text-decoration: line-through;
}
.task-item.current {
  border-color: var(--color-primary);
  background: var(--color-primary-light);
}
.task-main {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1;
  min-width: 0;
}
.task-main input[type='checkbox'] {
  width: 18px;
  height: 18px;
  cursor: pointer;
  flex-shrink: 0;
}
.task-text {
  flex: 1;
  min-width: 0;
}
.task-content {
  font-size: 0.92rem;
  color: var(--color-text);
  word-break: break-word;
  overflow-wrap: anywhere;
}
.task-desc {
  font-size: 0.78rem;
  color: var(--color-text-light);
  margin-top: 2px;
  word-break: break-word;
  overflow-wrap: anywhere;
}
.task-ops {
  display: flex;
  gap: 4px;
  flex-shrink: 0;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.task-edit {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-sm);
  width: 100%;
}
.task-edit-ops {
  display: flex;
  gap: var(--spacing-sm);
  justify-content: flex-end;
}
.task-empty {
  text-align: center;
  color: #aaa;
  font-size: 0.88rem;
  padding: 20px 0;
}

/* ========== 打卡面板 ========== */
.streak-badge {
  background: var(--color-primary-light);
  color: var(--color-primary);
  font-size: 0.78rem;
  padding: 2px 10px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-primary-border);
}
.clock-status-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--spacing-sm);
}
.clock-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.clock-date {
  font-size: 0.85rem;
  color: var(--color-text-light);
}
.clock-minutes {
  font-size: 0.95rem;
  color: var(--color-text-secondary);
}
.clock-minutes strong {
  color: var(--color-primary);
  font-size: 1.15rem;
}

/* 14 天日历 */
.calendar-14 {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 6px;
}
.cal-day {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 6px 0;
  border-radius: var(--radius-sm);
  background: var(--color-bg);
}
.cal-day.is-today {
  border: 1px solid var(--color-primary);
}
.cal-date {
  font-size: 0.72rem;
  color: var(--color-text-light);
}
.cal-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #ddd;
}
.cal-day.clocked .cal-dot {
  background: var(--color-primary);
}
.cal-day.clocked .cal-date {
  color: var(--color-primary);
  font-weight: 500;
}
.calendar-legend {
  display: flex;
  gap: var(--spacing-md);
  font-size: 0.75rem;
  color: var(--color-text-light);
}
.legend-item {
  display: flex;
  align-items: center;
  gap: 4px;
}
.legend-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #ddd;
}
.legend-dot.clocked {
  background: var(--color-primary);
}

/* ========== 统计看板 ========== */
.range-switch {
  display: flex;
  gap: 4px;
  background: var(--color-divider);
  border-radius: var(--radius-sm);
  padding: 2px;
}
.range-btn {
  padding: 4px 12px;
  border-radius: 4px;
  font-size: 0.8rem;
  color: var(--color-text-light);
  transition: all var(--transition);
}
.range-btn.active {
  background: #fff;
  color: var(--color-primary);
  font-weight: 500;
  box-shadow: var(--shadow-sm);
}
.stat-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing-sm);
  flex-wrap: wrap;
}
.stat-total {
  font-size: 0.9rem;
  color: var(--color-text-secondary);
}
.stat-total strong {
  color: var(--color-primary);
  font-size: 1.2rem;
}
.chart-type-switch {
  display: flex;
  gap: 4px;
  background: var(--color-divider);
  border-radius: var(--radius-sm);
  padding: 2px;
}
.chart-type-btn {
  padding: 4px 10px;
  border-radius: 4px;
  font-size: 0.78rem;
  color: var(--color-text-light);
  transition: all var(--transition);
  white-space: nowrap;
  min-height: 28px;
}
.chart-type-btn.active {
  background: #fff;
  color: var(--color-primary);
  font-weight: 500;
  box-shadow: var(--shadow-sm);
}

/* ========== 弹窗 ========== */
.modal-mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.4);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
  padding: var(--spacing-md);
}
.modal {
  width: 100%;
  max-width: 320px;
  background: #fff;
  border-radius: var(--radius-lg);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.modal-title {
  font-size: 1.1rem;
  font-weight: 600;
  color: var(--color-text);
  text-align: center;
}
.modal-text {
  font-size: 0.9rem;
  color: var(--color-text-secondary);
  text-align: center;
  margin: 0;
}
.form-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.form-row label {
  font-size: 0.85rem;
  color: var(--color-text-secondary);
}
.form-row input {
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  font-size: 0.95rem;
}
.form-row input:focus {
  outline: none;
  border-color: var(--color-primary);
}
.err {
  color: var(--color-danger);
  font-size: 0.78rem;
}
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--spacing-sm);
}

/* ========== 响应式:平板(<= 850px) ==========
 * 断点选值理由:850px 是"双栏并排 → 单栏堆叠"的临界点
 * - 桌面(>850px):计时器+今日进度双栏、任务表单+列表双栏,空间充裕
 * - 平板(<=850px):双栏会挤压每栏至 <400px,内容换行严重 → 退为单栏
 * - 指标卡片保持 4 列(卡片本身窄,单列过矮浪费纵向空间)
 */
@media (max-width: 850px) {
  .zone-focus,
  .zone-task {
    grid-template-columns: 1fr;
  }
  .metric-grid {
    grid-template-columns: repeat(4, 1fr);
  }
}

/* ========== 响应式:手机(<= 640px) ==========
 * 断点选值理由:640px 覆盖主流手机宽度(375-430px 物理像素)
 * - 表盘 260→220px:避免在 375px 屏上横向溢出(260+padding>375)
 * - 指标卡片 4→2 列:单列过高需滚动,2 列平衡紧凑与可读
 * - 任务输入行纵向堆叠:输入框+描述框横排时每框 <160px,无法输入
 * - 按钮加大触摸区(min-height 44px):符合 WCAG 触摸目标最小尺寸
 * - 图表选择器允许换行:防止按钮挤压标题文字
 */
@media (max-width: 640px) {
  .app-container {
    padding: var(--spacing-md) var(--spacing-sm) 32px;
    gap: var(--spacing-md);
  }
  .dial {
    width: 220px;
    height: 220px;
  }
  .dial-inner {
    width: 175px;
    height: 175px;
  }
  .dial-time {
    font-size: 2.6rem;
  }
  .metric-grid {
    grid-template-columns: 1fr 1fr;
  }
  .task-input-row {
    flex-direction: column;
  }
  .task-input,
  .task-input.desc {
    flex: 1 1 100%;
  }
  .task-ops {
    flex-direction: column;
    align-items: stretch;
  }
  .task-ops .text-btn {
    text-align: center;
  }
  .stats-panel .panel-header {
    flex-wrap: wrap;
  }
  .chart-type-btn {
    padding: 6px 8px;
    font-size: 0.74rem;
  }
  .ctrl-btn {
    padding: 12px 20px;
    min-height: var(--touch-min);
  }
  .mode-btn {
    padding: 10px 20px;
    min-height: var(--touch-min);
  }
}
</style>
