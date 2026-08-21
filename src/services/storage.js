/**
 * LocalStorage 数据服务
 * ------------------------------------------------------------------
 * 设计原则(对应需求 §5.4 / §6.2):
 * 1. 统一 `focusly:` 前缀,避免与其他应用键冲突,便于整体清理;
 * 2. 所有读写操作 try/catch 包裹,防止隐私模式 / 配额超限 / 禁用
 *    localStorage 等环境异常导致页面崩溃;
 * 3. JSON 损坏时返回安全默认值,而非抛错,保证功能可用;
 * 4. 默认值深拷贝后返回,防止调用方意外污染内部 DEFAULTS 常量;
 * 5. pending 队列 FIFO 截断至 100 条,防止离线堆积无限增长;
 * 6. 不直接依赖 axios,纯本地读写,与 services/api.js 职责解耦。
 */

// 统一前缀:所有键均以 focusly: 开头,便于按前缀批量清理或排查
const PREFIX = 'focusly:'

// 存储 key 集中管理,避免拼写散落导致 read/write 不一致
const KEYS = {
  config: `${PREFIX}config`, // 计时器配置
  tasks: `${PREFIX}tasks`, // 学习任务列表
  clocks: `${PREFIX}clocks`, // 每日打卡记录
  sessions: `${PREFIX}sessions`, // 单次专注会话记录(统计原始数据)
  pending: `${PREFIX}pending`, // 离线待同步操作队列
  chartType: `${PREFIX}chartType` // 统计图表类型偏好
}

// 安全默认值:数据缺失 / 损坏时兜底
// 注意:这些对象会被多调用方读取,必须深拷贝后返回,避免共享引用被篡改
const DEFAULTS = {
  config: { studyDuration: 25, restDuration: 5 },
  tasks: [],
  clocks: [],
  sessions: [],
  pending: [],
  chartType: 'bar'
}

// pending 队列最大长度,超出后 FIFO 丢弃最旧一条
// 设计原因:离线场景可能持续产生写操作,无限堆积会撑爆 localStorage 5MB 上限
const MAX_PENDING = 100

/**
 * 深拷贝工具
 * 设计原因:本项目数据结构均为纯 JSON(无函数 / 循环引用 / Date 对象),
 * JSON 序列化方案实现简单、无依赖,且性能足够。
 */
function deepClone(value) {
  if (value === undefined) return undefined
  return JSON.parse(JSON.stringify(value))
}

/**
 * 校验 key 是否合法,防止调用方传入未声明的键导致脏数据
 */
function assertKey(key) {
  if (!(key in KEYS)) {
    throw new Error(`[storage] 未知的存储 key: ${key}`)
  }
}

/**
 * 读取数据
 * @param {'config'|'tasks'|'clocks'|'sessions'|'pending'} key
 * @returns {any} 解析后的数据;缺失或损坏时返回该 key 的安全默认值(深拷贝)
 *
 * 设计原因:
 * - localStorage.getItem 在隐私模式 / 禁用场景可能抛错,必须 try/catch;
 * - JSON.parse 对损坏字符串会抛 SyntaxError,catch 后兜底默认值,而非中断流程;
 * - 默认值深拷贝返回,避免调用方修改后污染 DEFAULTS 常量(否则后续所有
 *   调用方都会拿到被污染的默认值,产生隐蔽 bug)。
 */
function read(key) {
  assertKey(key)
  try {
    const raw = localStorage.getItem(KEYS[key])
    if (raw === null) {
      // 不存在 → 返回默认值的副本(不能直接返回 DEFAULTS[key] 引用)
      return deepClone(DEFAULTS[key])
    }
    return JSON.parse(raw)
  } catch (e) {
    // 损坏 / 解析失败 → 兜底默认值,并打 warn 便于排查
    console.warn(`[storage] 读取 ${key} 失败,使用默认值:`, e)
    return deepClone(DEFAULTS[key])
  }
}

/**
 * 写入数据
 * @param {'config'|'tasks'|'clocks'|'sessions'|'pending'} key
 * @param {any} value - 任意可 JSON 序列化的数据
 * @returns {boolean} 是否写入成功
 *
 * 设计原因:
 * - localStorage.setItem 在隐私模式 / 超额(>5MB) / 禁用场景会抛
 *   QuotaExceededError,写入失败不应导致页面崩溃,只返回 false 让上层
 *   走降级提示(如 toast 提示"本地存储已满");
 * - 不在这里对 value 深拷贝:由调用方决定是否保留原对象引用,避免无谓开销。
 */
function write(key, value) {
  assertKey(key)
  try {
    localStorage.setItem(KEYS[key], JSON.stringify(value))
    return true
  } catch (e) {
    console.warn(`[storage] 写入 ${key} 失败:`, e)
    return false
  }
}

/**
 * 入队离线待同步操作
 * @param {Object} operation - 待同步操作,约定结构 {localId, type, payload, createTime}
 * @returns {boolean} 是否入队成功
 *
 * 设计原因:
 * - 离线场景下的写操作需暂存,网络恢复后由 dataService 回放回 Mock API;
 * - 每条 op 分配 localId,便于重放成功后按 ID 精确删除(避免 content 匹配误删);
 * - 队列长度限制 100,超出后丢弃最旧(FIFO),保证最新操作优先同步,
 *   同时避免无限增长占用 localStorage;
 * - 通过 read + write 组合实现,语义清晰;JS 单线程下无并发问题。
 */
function enqueue(operation) {
  const queue = read('pending')
  // 保证每条 op 都有唯一 localId(重放成功后精确匹配删除)
  if (!operation.localId) {
    operation.localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  }
  queue.push(operation)
  // 超出上限时丢弃最旧的(FIFO),保留最近 MAX_PENDING 条
  while (queue.length > MAX_PENDING) {
    queue.shift()
  }
  return write('pending', queue)
}

/**
 * 从 pending 队列中移除已同步成功的操作(按 localId 精确匹配)
 * @param {string[]} successLocalIds - 重放成功的 op.localId 列表
 * @returns {number} 实际移除条数
 *
 * 需求第 8 条:只删除同步成功的待处理操作。
 * 不能"整队列写回 remaining"——若重放中途抛错,remaining 未包含的 op 会被误删。
 * 改为:只从队列中删除明确成功的 localId,失败/未知的全部保留。
 */
function removePendingByIds(successLocalIds) {
  if (!Array.isArray(successLocalIds) || successLocalIds.length === 0) return 0
  const idSet = new Set(successLocalIds)
  const queue = read('pending')
  const before = queue.length
  const kept = queue.filter((op) => !idSet.has(op.localId))
  if (kept.length !== before) {
    write('pending', kept)
  }
  return before - kept.length
}

/** 清空 pending(极端重置用,一般不走) */
function clearPending() {
  return write('pending', [])
}

export { KEYS, DEFAULTS, MAX_PENDING, read, write, enqueue, removePendingByIds, clearPending }
