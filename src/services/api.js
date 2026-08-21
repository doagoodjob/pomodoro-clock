/**
 * Axios API 服务层
 * ------------------------------------------------------------------
 * 四个核心概念(本文件中各司其职,切勿混淆):
 *
 * 1. cacheKey(快照缓存)
 *    作用对象:GET 请求成功后的"整份列表/配置"
 *    触发时机:远端 GET 成功 → 把 res.data 整体写入 LocalStorage 对应 key
 *    目的:下次离线时可直接读这份快照兜底,而非空数据
 *    例如:getTaskList() 成功后 storage.write('tasks', res.data)
 *
 * 2. mirror(写回镜像)
 *    作用对象:写操作(POST/PUT/DELETE)成功后的"增量变更"
 *    触发时机:远端写成功 → 在本地数据上应用同一变更,保持本地与远端一致
 *    目的:避免每次写操作后都要重新 GET 整份列表;本地缓存始终是最新态
 *    例如:addTask() 成功后 tasks.push(res.data) 再 write
 *
 * 3. fallback(降级读取)
 *    作用对象:远端请求失败时的"读兜底"
 *    触发时机:GET/写操作 远端失败 → 从 LocalStorage 读取上次快照返回
 *    目的:断网/Mock 宕机时功能仍可用,返回 offline:true 让 UI 感知
 *    例如:getConfig() 失败 → storage.read('config')
 *
 * 4. queue(离线待重放队列)
 *    作用对象:远端写失败时的"操作本身"
 *    触发时机:写操作远端失败 → 先在本地应用变更(让 UI 立即看到效果),
 *             同时把操作入队 pending;网络恢复后按 FIFO 顺序重放
 *    目的:离线期间用户操作不丢失,网络恢复自动补提交
 *    例如:addTask() 离线 → storage.enqueue({type:'addTask', payload, createTime})
 *
 * 三者关系速记:
 *   cacheKey = "读成功后存整份"(快照)
 *   mirror   = "写成功后改本地"(增量同步)
 *   fallback = "读失败时取整份"(降级)
 *   queue    = "写失败时存操作"(待重放)
 */

import axios from 'axios'
import * as storage from './storage.js'

// ============================================================
// 一、Axios 实例配置
// ============================================================

// 基础地址与超时均来自环境变量,缺失时给安全默认值
const baseURL = import.meta.env.VITE_API_BASE_URL || '/api'
const timeout = Number(import.meta.env.VITE_API_TIMEOUT) || 10000

const http = axios.create({
  baseURL,
  timeout,
  headers: { 'Content-Type': 'application/json' }
})

/**
 * 把原始错误(含敏感信息:HTTP 状态、错误对象堆栈等)映射为用户可理解的提示
 * 需求第 12 条:不把异常对象直接显示给用户。
 *
 * 注意:只对白名单关键词做友好映射,其余统一"服务异常",
 * 避免把 "Request failed with status code 500"、"ERR_INTERNET_DISCONNECTED"
 * 等技术文案暴露给用户。
 */
function mapSafeReason(error) {
  if (!error) return '服务异常'
  const code = error.code
  const msg = typeof error.message === 'string' ? error.message : ''
  // 超时
  if (code === 'ECONNABORTED' || /timeout/i.test(msg)) return '请求超时,已使用本地数据'
  // 断网 / 域名不可达
  if (
    code === 'ERR_NETWORK' ||
    /network\s*error/i.test(msg) ||
    /offline/i.test(msg) ||
    /internet\s*disconnect/i.test(msg)
  ) {
    return '当前无网络,已切换为本地模式'
  }
  // HTTP 4xx / 5xx(不再显示具体状态码)
  if (error.response) {
    const status = error.response.status
    if (status >= 400 && status < 500) return '请求未成功,已使用本地数据'
    if (status >= 500) return '服务繁忙,已使用本地数据'
  }
  // 业务层消息(拦截器抛出的 body.msg)——若是中文用户友好文案可直接用
  if (msg && /[\u4e00-\u9fa5]/.test(msg) && msg.length <= 20) {
    return msg
  }
  return '服务异常,已使用本地数据'
}

/**
 * 响应拦截器
 * - HTTP 层成功(2xx):进一步检查业务 code,非 200 视为失败 → reject
 * - HTTP 层失败(超时/断网/5xx):统一经 mapSafeReason 过滤 → reject
 */
http.interceptors.response.use(
  (response) => {
    const body = response.data
    if (body && typeof body === 'object' && 'code' in body) {
      if (body.code === 200) return body // 返回 {code, msg, data}
      return Promise.reject(new Error(body.msg || '操作未成功'))
    }
    return Promise.reject(new Error('响应格式异常'))
  },
  (error) => {
    // 关键:只对内部 debug 打原始日志,对外使用安全文案
    const safeMsg = mapSafeReason(error)
    // eslint-disable-next-line no-console
    console.debug('[api] 请求失败(原始):', error && (error.code || error.message))
    return Promise.reject(new Error(safeMsg))
  }
)

// ============================================================
// 二、返回值与工具函数
// ============================================================

// 统一返回结构:{ data, offline, reason? }
function ok(data) {
  return { data, offline: false }
}
/**
 * @param {any} data - 本地兜底数据
 * @param {string} rawReason - 已通过 mapSafeReason 的安全文案
 */
function offlineData(data, rawReason) {
  return { data, offline: true, reason: rawReason || '已切换为本地模式' }
}
function nowISO() {
  return new Date().toISOString()
}

// ============================================================
// 三、GET 通用:远端成功 → 快照写本地(cacheKey);失败 → 读本地(fallback)
// ============================================================

/**
 * 检查是否有 pending 操作与给定 cacheKey 相关
 * 相关映射:tasks ↔ addTask/updateTask/deleteTask/clearAllTasks
 *          clocks ↔ addClock
 *          config ↔ saveConfig
 * 当 pending 中有未同步的写操作时,远端 GET 返回的数据是"过时"的
 * (Apifox 静态 Mock 不会反映离线写入),此时不能用远端数据覆盖本地。
 */
function hasPendingFor(cacheKey) {
  const pending = storage.read('pending')
  if (!pending || pending.length === 0) return false
  const map = {
    tasks: ['addTask', 'updateTask', 'deleteTask', 'clearAllTasks'],
    clocks: ['addClock'],
    config: ['saveConfig']
  }
  const relatedTypes = map[cacheKey]
  if (!relatedTypes) return false
  return pending.some((op) => relatedTypes.includes(op.type))
}

/**
 * GET 通用:远端成功 → 快照写本地(cacheKey);失败 → 读本地(fallback)
 *
 * 覆盖保护:如果 pending 队列中有与 cacheKey 相关的未同步写操作,
 * 说明本地数据比远端更新(Apifox 静态 Mock 不持久化),
 * 此时既不覆盖 LocalStorage,也优先把本地数据返回给 UI 层展示
 * (而非显示远端的过时示例数据)。
 */
async function getWithCache(path, cacheKey) {
  try {
    const res = await http.get(path)
    // res 是拦截器返回的 {code, msg, data}
    if (res.data !== undefined && res.data !== null) {
      // 覆盖保护:pending 中有相关未同步操作时,不覆盖本地缓存
      if (!hasPendingFor(cacheKey)) {
        storage.write(cacheKey, res.data) // cacheKey:整份快照写本地
      }
    }
    // 如果有 pending(本地更新),返回本地数据给 UI(而非远端过时数据)
    if (hasPendingFor(cacheKey)) {
      return offlineData(storage.read(cacheKey), '本地有未同步数据,暂用本地')
    }
    return ok(res.data)
  } catch (e) {
    // fallback:远端失败,读本地快照兜底
    return offlineData(storage.read(cacheKey), e.message)
  }
}

// ============================================================
// 四、离线写通用:本地应用变更 + 入队(queue)
// ============================================================
/**
 * @param {string} type - 操作类型,对应 REPLAY 表
 * @param {object} payload - 操作参数(重放时需要)
 * @param {() => any} localApply - 在本地应用变更并返回结果数据
 * @returns 离线返回结构
 *
 * 设计:给每条离线 op 分配 localId,重放成功后按 localId 精确删除。
 */
function offlineWrite(type, payload, localApply) {
  const data = localApply() // 先在本地应用,让 UI 立即看到效果
  // enqueue 内部会补 localId
  storage.enqueue({ type, payload, createTime: nowISO() }) // queue:入队待重放
  return offlineData(data, '离线,已暂存,恢复网络后自动同步')
}

// ============================================================
// 五、pending 队列重放
// ============================================================

// 操作类型 → 重放时调用的远端请求
const REPLAY = {
  saveConfig: (payload) => http.put('/timer/config', payload),
  // addTask: 发请求前剥离 __localId(仅供本地匹配,不发给后端)
  addTask: (payload) => {
    const { __localId, ...rest } = payload
    return http.post('/task/add', rest)
  },
  updateTask: (payload) => http.put('/task/update', payload),
  deleteTask: (payload) => http.delete('/task/delete', { params: { id: payload.id } }),
  clearAllTasks: () => http.delete('/task/clear'),
  addClock: (payload) => http.post('/clock/add', payload)
}

// 重放后镜像:把远端权威结果同步回本地(mirror)
function mirrorAfterReplay(type, payload, remoteData) {
  switch (type) {
    case 'saveConfig':
      storage.write('config', remoteData || payload)
      break
    case 'addTask': {
      const tasks = storage.read('tasks')
      // 按 __localId 精确匹配本地临时任务(避免同名任务误替换)
      const localId = payload.__localId
      const idx = localId
        ? tasks.findIndex((t) => t.id === localId)
        : tasks.findIndex(
            (t) =>
              t.content === payload.content &&
              (t.description || '') === (payload.description || '')
          )
      if (idx >= 0) tasks[idx] = remoteData || tasks[idx]
      else if (remoteData) tasks.push(remoteData)
      storage.write('tasks', tasks)
      break
    }
    case 'updateTask': {
      const tasks = storage.read('tasks')
      const idx = tasks.findIndex((t) => t.id === payload.id)
      if (idx >= 0) tasks[idx] = { ...tasks[idx], ...(remoteData || payload) }
      storage.write('tasks', tasks)
      break
    }
    case 'deleteTask': {
      const tasks = storage.read('tasks').filter((t) => t.id !== payload.id)
      storage.write('tasks', tasks)
      break
    }
    case 'clearAllTasks': {
      storage.write('tasks', [])
      break
    }
    case 'addClock': {
      const clocks = storage.read('clocks')
      const idx = clocks.findIndex((c) => c.date === payload.date)
      if (idx >= 0) clocks[idx] = remoteData || clocks[idx]
      else if (remoteData) clocks.push(remoteData)
      storage.write('clocks', clocks)
      break
    }
  }
}

// 重放锁:防止 online 事件 + 手动触发并发重放
let replaying = false
// 订阅者(回调数组):重放完成后广播 {synced, failed, total}
const replaySubscribers = new Set()

/** 订阅重放完成事件(供 App.vue 提示"已同步 N 条") */
export function onReplayDone(cb) {
  replaySubscribers.add(cb)
  return () => replaySubscribers.delete(cb)
}
function broadcastReplay(result) {
  for (const cb of replaySubscribers) {
    try { cb(result) } catch (e) { /* ignore subscriber error */ }
  }
}

/**
 * 按顺序重放 pending 队列
 * - 逐条重放;
 * - 只删除明确成功的 op.localId,失败/未知的全部保留(需求 #8);
 * - 返回 {total, synced, failed} 供上层 toast 提示。
 */
export async function replayPending() {
  if (replaying) return { total: 0, synced: 0, failed: 0 }
  replaying = true
  const successLocalIds = []
  let total = 0
  let failed = 0
  try {
    const queue = storage.read('pending')
    total = queue.length
    if (!total) {
      return { total: 0, synced: 0, failed: 0 }
    }
    for (const op of queue) {
      try {
        const fn = REPLAY[op.type]
        if (!fn) {
          console.warn('[api] 未知 pending 类型,丢弃:', op.type)
          // 未知类型也算"处理过",从队列移除(不可无限重放)
          if (op.localId) successLocalIds.push(op.localId)
          continue
        }
        const res = await fn(op.payload)
        mirrorAfterReplay(op.type, op.payload, res.data)
        // 明确成功 → 记录 localId,稍后统一删除
        if (op.localId) successLocalIds.push(op.localId)
      } catch (e) {
        // 单条失败 → 保留在 pending,不 push 到 successLocalIds
        failed++
      }
    }
    // 需求 #8:只删除同步成功的待处理操作
    storage.removePendingByIds(successLocalIds)
    const synced = successLocalIds.length
    const result = { total, synced, failed }
    broadcastReplay(result)
    return result
  } finally {
    replaying = false
  }
}

// 监听网络恢复事件,自动重放
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('online', () => {
    replayPending().catch((e) => console.warn('[api] 重放失败:', e))
  })
}

// ============================================================
// 六、计时器配置 API
// ============================================================

/**
 * GET /timer/config
 * 输入:无
 * 输出.data:TimerConfig {studyDuration, restDuration}
 * 失败:读本地 config 兜底,offline:true
 */
export async function getConfig() {
  return getWithCache('/timer/config', 'config')
}

/**
 * PUT /timer/config
 * 输入:TimerConfig
 * 输出.data:TimerConfig
 * 失败:本地写 config + 入队,offline:true
 */
export async function saveConfig(config) {
  try {
    const res = await http.put('/timer/config', config)
    storage.write('config', res.data || config) // mirror
    return ok(res.data || config)
  } catch (e) {
    return offlineWrite('saveConfig', config, () => {
      storage.write('config', config)
      return config
    })
  }
}

// ============================================================
// 七、任务 API
// ============================================================

/**
 * GET /task/list
 * 输入:无
 * 输出.data:Task[]
 * 失败:读本地 tasks 兜底,offline:true
 */
export async function getTaskList() {
  return getWithCache('/task/list', 'tasks')
}

/**
 * POST /task/add
 * 输入:content:string, description?:string
 * 输出.data:Task
 * 失败:本地构造临时任务 + 入队,offline:true
 */
export async function addTask(content, description = '') {
  try {
    const res = await http.post('/task/add', { content, description })
    const tasks = storage.read('tasks')
    tasks.push(res.data) // mirror:增量追加
    storage.write('tasks', tasks)
    return ok(res.data)
  } catch (e) {
    // 离线:生成本地临时 id,同时把 __localId 放入 payload,
    // 重放成功后 mirrorAfterReplay 按 __localId 精确匹配本地任务替换,
    // 避免同名任务误匹配导致数据丢失。
    const tempId = String(Date.now()) + '-' + Math.random().toString(36).slice(2, 8)
    return offlineWrite('addTask', { content, description, __localId: tempId }, () => {
      const tasks = storage.read('tasks')
      const newTask = {
        id: tempId,
        content,
        description,
        status: '0',
        createTime: nowISO()
      }
      tasks.push(newTask)
      storage.write('tasks', tasks)
      return newTask
    })
  }
}

/**
 * PUT /task/update
 * 输入:Task(含 id)
 * 输出.data:Task
 * 失败:本地按 id 合并更新 + 入队,offline:true
 */
export async function updateTask(task) {
  try {
    const res = await http.put('/task/update', task)
    const tasks = storage.read('tasks')
    const idx = tasks.findIndex((t) => t.id === task.id)
    if (idx >= 0) tasks[idx] = res.data || { ...tasks[idx], ...task }
    storage.write('tasks', tasks) // mirror
    return ok(res.data || task)
  } catch (e) {
    return offlineWrite('updateTask', task, () => {
      const tasks = storage.read('tasks')
      const idx = tasks.findIndex((t) => t.id === task.id)
      if (idx >= 0) {
        tasks[idx] = { ...tasks[idx], ...task }
        storage.write('tasks', tasks)
        return tasks[idx]
      }
      return task
    })
  }
}

/**
 * DELETE /task/delete?id=xxx
 * 输入:id:string
 * 输出.data:{id}
 * 失败:本地按 id 删除 + 入队,offline:true
 *
 * 注意:DELETE 的 id 走 Query 参数(RESTful DELETE 语义,不放 body)
 */
export async function deleteTask(id) {
  try {
    await http.delete('/task/delete', { params: { id } })
    const tasks = storage.read('tasks').filter((t) => t.id !== id)
    storage.write('tasks', tasks) // mirror
    return ok({ id })
  } catch (e) {
    return offlineWrite('deleteTask', { id }, () => {
      const tasks = storage.read('tasks').filter((t) => t.id !== id)
      storage.write('tasks', tasks)
      return { id }
    })
  }
}

/**
 * 清空全部任务
 * 输入:无
 * 输出.data:{}
 * 失败:本地置空 tasks + 入队,offline:true
 *
 * 设计原因:文档接口清单未提供清空接口,采用"约定接口 DELETE /task/clear"方案,
 *           Mock 端按需实现即可;离线时本地直接置空 + 入队,重放时调用同一接口。
 */
export async function clearAllTasks() {
  try {
    await http.delete('/task/clear')
    storage.write('tasks', []) // mirror
    return ok({})
  } catch (e) {
    return offlineWrite('clearAllTasks', {}, () => {
      storage.write('tasks', [])
      return {}
    })
  }
}

// ============================================================
// 八、打卡 API
// ============================================================

/**
 * GET /clock/list
 * 输入:无
 * 输出.data:Clock[]
 * 失败:读本地 clocks 兜底,offline:true
 */
export async function getClockList() {
  return getWithCache('/clock/list', 'clocks')
}

/**
 * POST /clock/add
 * 输入:{date:'YYYY-MM-DD', studyTime:number}
 * 输出.data:Clock
 * 失败:本地按 date 去重写入 + 入队,offline:true
 */
export async function addClock({ date, studyTime }) {
  try {
    const res = await http.post('/clock/add', { date, studyTime })
    const clocks = storage.read('clocks')
    const idx = clocks.findIndex((c) => c.date === date)
    if (idx >= 0) clocks[idx] = res.data
    else clocks.push(res.data)
    storage.write('clocks', clocks) // mirror
    return ok(res.data)
  } catch (e) {
    return offlineWrite('addClock', { date, studyTime }, () => {
      const clocks = storage.read('clocks')
      const newClock = { date, studyTime, createTime: nowISO() }
      const idx = clocks.findIndex((c) => c.date === date)
      if (idx >= 0) clocks[idx] = newClock
      else clocks.push(newClock)
      storage.write('clocks', clocks)
      return newClock
    })
  }
}

// ============================================================
// 九、统计 API
// ============================================================

/**
 * 统计接口不缓存(由打卡记录聚合计算,避免双源不一致)
 * 远端失败时兜底返回空数组,UI 可显示"暂无数据"
 */

/**
 * GET /stat/week
 * 输入:无
 * 输出.data:StatItem[](7条)
 * 失败:返回 [],offline:true
 */
export async function getStatWeek() {
  try {
    const res = await http.get('/stat/week')
    return ok(res.data)
  } catch (e) {
    return offlineData([], e.message)
  }
}

/**
 * GET /stat/month
 * 输入:无
 * 输出.data:StatItem[](30条)
 * 失败:返回 [],offline:true
 */
export async function getStatMonth() {
  try {
    const res = await http.get('/stat/month')
    return ok(res.data)
  } catch (e) {
    return offlineData([], e.message)
  }
}
