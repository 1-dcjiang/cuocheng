import { db } from './db.js'

/**
 * 取某个时间点所在周的周一 00:00（本地时间）
 */
function startOfWeek(date) {
  const d = new Date(date)
  const day = d.getDay() // 0=周日, 1=周一 ...
  const diff = day === 0 ? 6 : day - 1 // 让周一成为一周起点
  d.setDate(d.getDate() - diff)
  d.setHours(0, 0, 0, 0)
  return d
}

/**
 * 生成本周统计
 * @param {Date} [now]
 * @returns {Promise<object>}
 */
export async function buildWeeklyReport(now = new Date()) {
  const weekStart = startOfWeek(now)
  const weekStartMs = weekStart.getTime()

  // ---- 本周作答 ----
  const allAttempts = await db.attempts.toArray()
  const weekAttempts = allAttempts.filter(
    (a) => new Date(a.createdAt).getTime() >= weekStartMs
  )

  const totalAttempts = weekAttempts.length
  const correctAttempts = weekAttempts.filter((a) => a.correct === true).length
  // 没做出来 = 总作答 - 做对的（这样 "看答案" 的情况也会被算进去）
  const notMastered = totalAttempts - correctAttempts

  // ---- 本周复习任务完成率 ----
  const allReviews = await db.reviews.toArray()
  const weekReviews = allReviews.filter(
    (r) => new Date(r.dueDate).getTime() >= weekStartMs
  )
  const doneReviews = weekReviews.filter((r) => r.status === 'done').length
  const completionRate = weekReviews.length
    ? doneReviews / weekReviews.length
    : 0

  // ---- 薄弱知识点（掌握度 < 0.7 的，即 weak 或 consolidating）----
  const points = await db.knowledgePoints.toArray()
  const weakPoints = points
    .filter((p) => (p.mastery ?? 0) < 0.7)
    .sort((a, b) => (a.mastery ?? 0) - (b.mastery ?? 0))
    .slice(0, 5)
    .map((p) => ({ name: p.name, mastery: p.mastery ?? 0 }))

  // ---- 本周活跃天数 ----
  const activeDays = new Set(
    weekAttempts.map((a) => new Date(a.createdAt).toDateString())
  ).size

  // ---- 本地模板评述（不依赖 AI，AI 挂了也能出）----
  const nextFocus = weakPoints.length
    ? weakPoints.slice(0, 3).map((p) => p.name).join('、')
    : '暂无薄弱知识点'

  const comment =
    totalAttempts === 0
      ? '本周还没有复习记录，下周先从「录题」开始吧。'
      : `本周完成 ${totalAttempts} 道复习，正确 ${correctAttempts} 道` +
        `（正确率 ${Math.round((correctAttempts / totalAttempts) * 100)}%），` +
        `活跃 ${activeDays} 天。下周重点：${nextFocus}。`

  return {
    weekStart: weekStart.toISOString(),
    totalAttempts,
    correctAttempts,
    notMastered,
    completionRate,
    doneReviews,
    totalReviews: weekReviews.length,
    activeDays,
    weakPoints,
    comment
  }
}