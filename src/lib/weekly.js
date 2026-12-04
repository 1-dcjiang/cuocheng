import { db } from './db.js'
import { causeLabel } from './attribute.js'

function startOfWeek(date) {
  const d = new Date(date)
  const day = d.getDay()
  const diff = day === 0 ? 6 : day - 1
  d.setDate(d.getDate() - diff)
  d.setHours(0, 0, 0, 0)
  return d
}

export async function buildWeeklyReport(now = new Date()) {
  const weekStart = startOfWeek(now)
  const weekStartMs = weekStart.getTime()

  const allAttempts = await db.attempts.toArray()
  const weekAttempts = allAttempts.filter(
    (a) => new Date(a.createdAt).getTime() >= weekStartMs
  )

  const totalAttempts = weekAttempts.length
  const correctAttempts = weekAttempts.filter((a) => a.correct === true).length
  const notMastered = totalAttempts - correctAttempts

  const allReviews = await db.reviews.toArray()
  const weekReviews = allReviews.filter(
    (r) => new Date(r.dueDate).getTime() >= weekStartMs
  )
  const doneReviews = weekReviews.filter((r) => r.status === 'done').length
  const completionRate = weekReviews.length ? doneReviews / weekReviews.length : 0

  // ---------- 错因统计（真数据）----------
  const reviewMap = {}
  for (const r of allReviews) reviewMap[r.id] = r

  const attributions = await db.attributions.toArray()
  const attrByProblem = {}
  for (const a of attributions) attrByProblem[a.problemId] = a

  const causeCount = {}
  for (const att of weekAttempts) {
    if (att.correct === true) continue
    const review = reviewMap[att.reviewId]
    if (!review) continue
    const attr = attrByProblem[review.problemId]
    if (!attr || !Array.isArray(attr.causes)) continue
    for (const c of attr.causes) {
      const key = c.type || c.key
      if (!key) continue
      causeCount[key] = (causeCount[key] || 0) + 1
    }
  }

  const causeStats = Object.keys(causeCount)
    .map((key) => ({ key, label: causeLabel(key), count: causeCount[key] }))
    .sort((a, b) => b.count - a.count)

  // ---------- 薄弱知识点 ----------
  const points = await db.knowledgePoints.toArray()
  const weakPoints = points
    .filter((p) => (p.mastery ?? 0) < 0.7)
    .sort((a, b) => (a.mastery ?? 0) - (b.mastery ?? 0))
    .slice(0, 5)
    .map((p) => ({ name: p.name, mastery: p.mastery ?? 0 }))

  // ---------- 活跃天数 ----------
  const activeDays = new Set(
    weekAttempts.map((a) => new Date(a.createdAt).toDateString())
  ).size

  // ---------- 本地模板评述 ----------
  const nextFocus = weakPoints.length
    ? weakPoints.slice(0, 3).map((p) => p.name).join('、')
    : '暂无薄弱知识点'

  const topCause = causeStats[0]
  const causeText = topCause
    ? `错题主要集中在「${topCause.label}」（${topCause.count} 次），`
    : ''

  const comment =
    totalAttempts === 0
      ? '本周还没有复习记录，下周先从「录题」开始吧。'
      : `本周完成 ${totalAttempts} 道复习，正确 ${correctAttempts} 道` +
        `（正确率 ${Math.round((correctAttempts / totalAttempts) * 100)}%），` +
        `活跃 ${activeDays} 天。${causeText}下周重点：${nextFocus}。`

  return {
    weekStart: weekStart.toISOString(),
    totalAttempts,
    correctAttempts,
    notMastered,
    completionRate,
    doneReviews,
    totalReviews: weekReviews.length,
    activeDays,
    causeStats,
    weakPoints,
    comment
  }
}