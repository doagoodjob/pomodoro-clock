/**
 * 输入校验工具(纯函数,无副作用)
 */

/**
 * 校验时长(分钟)
 * @param {any} input - 用户输入(可能为字符串/数字/null 等)
 * @param {number} min - 最小值(含)
 * @param {number} max - 最大值(含)
 * @returns {{valid: boolean, reason?: string, value?: number}}
 *
 * 设计原因:统一处理"非数字/空值/负数/超范围"四类非法输入,
 *           返回结构化结果而非抛错,便于 UI 层直接取 reason 提示。
 */
export function validateDuration(input, min, max) {
  // 空值拦截:null / undefined / 空字符串
  if (input === null || input === undefined || input === '') {
    return { valid: false, reason: '不能为空' }
  }
  // 非数字拦截:Number('abc')=NaN,Number(' 12 ')=12,Number('12a')=NaN
  const num = Number(input)
  if (Number.isNaN(num)) {
    return { valid: false, reason: '请输入数字' }
  }
  // 负数拦截
  if (num < 0) {
    return { valid: false, reason: '不能为负数' }
  }
  // 范围拦截
  if (num < min || num > max) {
    return { valid: false, reason: `需在 ${min}~${max} 之间` }
  }
  // 整数校验(时长不支持小数分钟)
  if (!Number.isInteger(num)) {
    return { valid: false, reason: '请输入整数' }
  }
  return { valid: true, value: num }
}

/** 专注时长校验:1~180 分钟 */
export function validateStudyDuration(input) {
  return validateDuration(input, 1, 180)
}

/** 休息时长校验:1~60 分钟 */
export function validateRestDuration(input) {
  return validateDuration(input, 1, 60)
}

/**
 * 校验任务内容
 * @param {any} input
 * @returns {{valid: boolean, reason?: string, value?: string}}
 */
export function validateTaskContent(input) {
  if (input === null || input === undefined) {
    return { valid: false, reason: '任务内容不能为空' }
  }
  const str = String(input).trim()
  if (str === '') {
    return { valid: false, reason: '任务内容不能为空' }
  }
  if (str.length > 100) {
    return { valid: false, reason: '任务内容不超过 100 字' }
  }
  return { valid: true, value: str }
}

/**
 * 校验任务描述(可选字段)
 * 规则:允许空字符串;非空时长度 1~500;null/undefined → ''
 */
export function validateTaskDesc(input) {
  if (input === null || input === undefined) {
    return { valid: true, value: '' }
  }
  const str = String(input).trim()
  if (str === '') {
    return { valid: true, value: '' }
  }
  if (str.length > 500) {
    return { valid: false, reason: '任务描述不超过 500 字' }
  }
  return { valid: true, value: str }
}

/**
 * 校验任意字符串输入的最大长度(通用)
 */
export function validateMaxLength(input, max, fieldName = '输入') {
  if (input === null || input === undefined) return { valid: true, value: '' }
  const str = String(input)
  if (str.length > max) {
    return { valid: false, reason: `${fieldName}不超过 ${max} 字` }
  }
  return { valid: true, value: str }
}
