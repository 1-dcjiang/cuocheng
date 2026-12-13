/**
 * 排期规则：确定性、可解释、可测试。
 * 不交给模型生成计划，否则无法回答"为什么排在第三天"。
 */

/** 四档间隔（天）：次日、三日、七日、十四日 */
export const STAGES = [1, 3, 7, 14]

/** 最长间隔（天），走出最后一档即视为掌握 */
export const MAX_INTERVAL = 30

export const DAILY_LIMIT_OPTIONS = [3, 6, 12]

export const DEFAULT_DAILY_LIMIT = 6

/** 逾期合并上限，防止一次缺席造成任务雪崩 */
export const CARRY_OVER_LIMIT = 3

/**
 * 逾期超过这个天数，视为"已经忘了"，作答后重新从第一档起算。
 * 否则一道缺了两周的题还按原档位升，等于假装学生没忘。
 */
export const STALE_AFTER_DAYS = 14

/**
 * 看答案就算放弃这道题的自证：静默按这个档位（第 3 档 = 7 天）重排。
 * 学生已经见过答案，再做对说明不了什么，只能等七天后再考一次。
 */
export const REVEAL_STAGE_INDEX = 2

export function startOfDay(date = new Date()) {
  const d = new Date(date)
  d.setHours(0, 0, 0, 0)
  return d
}

export function endOfDay(date = new Date()) {
  const d = startOfDay(date)
  d.setHours(23, 59, 59, 999)
  return d
}

export function addDays(date, days) {
  const d = new Date(date)
  d.setDate(d.getDate() + days)
  return d
}

/**
 * "下次什么时候见"的文案，按真实 dueDate 算，不要写死"明天"。
 * 排期是"档位 + 答错顺延一天"：第 1 档答错其实是 2 天后，第 4 档答错是 8 天后，
 * 所以这里必须是通用换算，而不是模板里拼一句常量。
 * 按自然日取整：今晚 23:50 和明天 00:10 只差 20 分钟，但不该说"今天"。
 */
export function dueLabel(iso, now = new Date()) {
  const d = iso instanceof Date ? iso : new Date(iso)
  if (Number.isNaN(d.getTime())) return '下次'
  const days = Math.round((startOfDay(d) - startOfDay(now)) / 86400000)
  if (days <= 0) return '今天'
  if (days === 1) return '明天'
  return `${days} 天后`
}

/** 答对升一档，答错退回上一档 */
export function nextStageIndex(index, correct) {
  const i = Number.isFinite(index) ? index : 0
  if (correct) return Math.min(i + 1, STAGES.length - 1)
  return Math.max(i - 1, 0)
}

/** 按档位算下次到期日，从零点起算 */
export function dueDateFrom(date, index) {
  return addDays(startOfDay(date), STAGES[Math.min(index, STAGES.length - 1)])
}

/**
 * 一次作答后的排期结果。
 * 答错：退回上一档并顺延一天，所以是 STAGES[新档位] + 1。
 */
export function nextDueDate({ stageIndex = 0, correct = false, from = new Date() }) {
  const index = nextStageIndex(stageIndex, correct)
  const base = STAGES[index]
  return {
    stageIndex: index,
    dueDate: addDays(startOfDay(from), correct ? base : base + 1)
  }
}

/**
 * 每日队列：逾期优先，其次到期，再次掌握度低。
 * 逾期最多补 CARRY_OVER_LIMIT 道（以"今天"计，不是以"本次刷新"计），其余顺延；总量不超过 limit。
 *
 * @param {Array} items 每条至少含 { dueDate, mastery }
 * @param {{limit?:number, today?:Date, overdueDone?:number}} opts
 *   overdueDone：今天已经补做过几道逾期题。不传的话，补完三道再刷新页面，
 *   第四道会顶上来，学生做完"今天的 5 道"又冒出第 6 道，进度环的分母跟着涨。
 * @returns {{ items: Array, overdueTotal: number, carriedOver: number, postponed: number }}
 */
export function buildDailyQueue(items, { limit = DEFAULT_DAILY_LIMIT, today = new Date(), overdueDone = 0 } = {}) {
  const t = startOfDay(today)
  const valid = items
    .map((it) => ({ ...it, due: new Date(it.dueDate) }))
    .filter((it) => !Number.isNaN(it.due.getTime()))

  const overdue = valid
    .filter((it) => it.due < t)
    .sort((a, b) => a.due - b.due || (a.mastery ?? 1) - (b.mastery ?? 1))

  const dueToday = valid
    .filter((it) => it.due >= t && it.due <= endOfDay(today))
    .sort((a, b) => (a.mastery ?? 1) - (b.mastery ?? 1))

  const allowance = Math.max(0, CARRY_OVER_LIMIT - Math.max(0, overdueDone))
  const carried = overdue.slice(0, allowance)
  const candidates = [...carried, ...dueToday]

  return {
    items: candidates.slice(0, limit),
    overdueTotal: overdue.length,
    carriedOver: carried.length,
    postponed: candidates.slice(limit).length + Math.max(0, overdue.length - carried.length)
  }
}
