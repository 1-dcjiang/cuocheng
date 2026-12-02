/**
 * 排期规则：确定性、可解释、可测试。
 * 不交给模型生成计划，否则无法回答"为什么排在第三天"。
 */

/** 四档间隔（天）：次日、三日、七日、十四日 */
export const STAGES = [1, 3, 7, 14]

/** 最长间隔（天），已掌握的题不再无限拉长 */
export const MAX_INTERVAL = 30

/** 每日上限可选项 */
export const DAILY_LIMIT_OPTIONS = [3, 6, 12]

export const DEFAULT_DAILY_LIMIT = 6

/** 逾期合并上限，防止一次缺席造成任务雪崩 */
export const CARRY_OVER_LIMIT = 3

/**
 * 答对升一档，答错退回上一档。
 * @param {number} index 当前档位下标
 * @param {boolean} correct 是否答对
 */
export function nextStageIndex(index, correct) {
  if (correct) return Math.min(index + 1, STAGES.length - 1)
  return Math.max(index - 1, 0)
}

/**
 * 按档位算下次到期日。答错时额外顺延一天由调用方处理。
 */
export function dueDateFrom(date, index) {
  const d = new Date(date)
  d.setDate(d.getDate() + STAGES[Math.min(index, STAGES.length - 1)])
  return d
}

/**
 * 每日队列：逾期优先，其次到期，再次掌握度低。
 * TODO: 实现逾期合并（最多补 CARRY_OVER_LIMIT 道）与排序，此处为占位。
 */
export function buildDailyQueue(reviews, limit = DEFAULT_DAILY_LIMIT) {
  return reviews.slice(0, limit)
}
