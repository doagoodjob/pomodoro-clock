/**
 * 任务管理组合函数
 * ------------------------------------------------------------------
 * 职责:封装任务的 CRUD + 当前专注任务管理
 *
 * 设计原则:
 * - 所有数据操作通过 dataApi(api.js),不直接调 storage(由 api 内部兜底);
 * - API 失败时本地结果仍是最新(api.js 已在离线分支写本地),页面正常更新;
 * - status 保持字符串 "0"/"1",与接口文档一致;
 * - 当前专注任务(currentTaskId)只在本组件运行期维护,不持久化(随会话结束失效)。
 */

import { ref, computed } from 'vue'
import * as dataApi from '../services/api.js'
import { isoNow } from '../utils/date.js'
import { validateTaskContent } from '../utils/validator.js'

export function useTask() {
  // 任务列表
  const tasks = ref([])
  // 当前选中的专注任务 id(null 表示未选择)
  const currentTaskId = ref(null)
  // 加载状态
  const loading = ref(false)
  // 操作提示
  const message = ref('')

  // 当前专注任务对象(computed,自动跟随 currentTaskId 与 tasks)
  const currentTask = computed(() =>
    tasks.value.find((t) => t.id === currentTaskId.value) || null
  )

  // ============================================================
  // 一、加载任务列表
  // ============================================================

  /**
   * 从 dataApi 获取任务列表
   * - 成功/离线兜底都会返回数据,赋值给 tasks
   * - offline:true 时 tasks 仍可用(本地快照)
   */
  async function loadTasks() {
    loading.value = true
    try {
      const res = await dataApi.getTaskList()
      tasks.value = Array.isArray(res.data) ? res.data : []
    } catch (e) {
      // 理论上不会到这(api 已 catch),防御性处理
      tasks.value = []
      message.value = '加载任务失败'
    } finally {
      loading.value = false
    }
  }

  // ============================================================
  // 二、新增任务
  // ============================================================

  /**
   * @param {string} content - 任务名称
   * @param {string} [description=''] - 可选描述
   * @returns {{ok:boolean, reason?:string}}
   *
   * 校验:空内容拦截(由 validator 处理空字符串/纯空格)
   * 成功后 push 到 tasks,UI 立即更新
   */
  async function addTask(content, description = '') {
    const v = validateTaskContent(content)
    if (!v.valid) {
      return { ok: false, reason: v.reason }
    }
    try {
      const res = await dataApi.addTask(v.value, description)
      // res.data 是新增的任务对象(在线为远端返回,离线为本地构造)
      if (res.data) {
        tasks.value.push(res.data)
      }
      return { ok: true }
    } catch (e) {
      return { ok: false, reason: '新增失败' }
    }
  }

  // ============================================================
  // 三、更新任务(编辑名称/描述/状态)
  // ============================================================

  /**
   * @param {Object} task - 完整任务对象(含 id)
   * @returns {{ok:boolean, reason?:string}}
   *
   * 若更新的是 content,先校验非空
   */
  async function updateTask(task) {
    // 编辑名称时校验
    if ('content' in task) {
      const v = validateTaskContent(task.content)
      if (!v.valid) {
        return { ok: false, reason: v.reason }
      }
      task.content = v.value
    }
    try {
      const res = await dataApi.updateTask(task)
      // 本地替换
      const idx = tasks.value.findIndex((t) => t.id === task.id)
      if (idx >= 0) {
        // 用远端/本地返回值或合并值替换
        tasks.value[idx] = res.data || { ...tasks.value[idx], ...task }
      }
      return { ok: true }
    } catch (e) {
      return { ok: false, reason: '更新失败' }
    }
  }

  /**
   * 切换任务状态(未完成 ↔ 已完成)
   * @param {string} id
   *
   * status 保持字符串:"0" → "1" 或 "1" → "0"
   */
  async function toggleStatus(id) {
    const task = tasks.value.find((t) => t.id === id)
    if (!task) return { ok: false, reason: '任务不存在' }
    const newStatus = task.status === '0' ? '1' : '0'
    return updateTask({ id, status: newStatus })
  }

  // ============================================================
  // 四、删除任务
  // ============================================================

  /**
   * @param {string} id
   * 删除后若该任务是当前专注任务,清空 currentTaskId
   */
  async function deleteTask(id) {
    try {
      await dataApi.deleteTask(id)
      tasks.value = tasks.value.filter((t) => t.id !== id)
      if (currentTaskId.value === id) {
        currentTaskId.value = null
      }
      return { ok: true }
    } catch (e) {
      return { ok: false, reason: '删除失败' }
    }
  }

  /**
   * 清空全部任务
   * @returns {{ok:boolean}}
   * 清空后 currentTaskId 一并置空
   */
  async function clearAll() {
    try {
      await dataApi.clearAllTasks()
      tasks.value = []
      currentTaskId.value = null
      return { ok: true }
    } catch (e) {
      return { ok: false, reason: '清空失败' }
    }
  }

  // ============================================================
  // 五、当前专注任务管理
  // ============================================================

  /**
   * 把一个未完成任务设为当前专注任务
   * @param {string} id
   * @returns {{ok:boolean, reason?:string}}
   *
   * 约束:
   * - 只能选未完成任务(status="0")作为专注任务;
   * - 若该任务被完成/删除,自动清空(currentTask computed 已处理)
   */
  function setCurrentTask(id) {
    const task = tasks.value.find((t) => t.id === id)
    if (!task) return { ok: false, reason: '任务不存在' }
    if (task.status !== '0') return { ok: false, reason: '已完成任务不能设为专注任务' }
    currentTaskId.value = id
    return { ok: true }
  }

  /** 取消当前专注任务 */
  function clearCurrentTask() {
    currentTaskId.value = null
  }

  return {
    // 状态
    tasks,
    currentTaskId,
    currentTask,
    loading,
    message,
    // 方法
    loadTasks,
    addTask,
    updateTask,
    toggleStatus,
    deleteTask,
    clearAll,
    setCurrentTask,
    clearCurrentTask
  }
}
