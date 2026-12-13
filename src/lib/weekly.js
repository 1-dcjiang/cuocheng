import { db } from './db.js'
import { causeLabel } from './attribute.js'
import { BANDS, isReviewed, masteryNow } from './mastery.js'
import { endOfDay } from './schedule.js'
import { topStruggles } from './struggle-service.js'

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

  // -------- 本周作答 --------
  const allAttempts = await db.attempts.toArray()
  const weekAttempts = allAttempts.filter(
    (a) => new Date(a.createdAt).getTime() >= weekStartMs
  )

  const totalAttempts = weekAttempts.length
  const correctAttempts = weekAttempts.filter((a) => a.correct === true).length
  const notMastered = totalAttempts - correctAttempts

  // -------- 本周复习任务 --------
  // 必须同时有上界：每做完一道都会生成一条未来到期的排期，
  // 只卡"周一起"会把还没到点的任务算进分母，完成率永远上不去
  const weekEndMs = endOfDay(now).getTime()
  const allReviews = await db.reviews.toArray()
  const weekReviews = allReviews.filter((r) => {
    const t = new Date(r.dueDate).getTime()
    return t >= weekStartMs && t <= weekEndMs
  })
  const doneReviews = weekReviews.filter((r) => r.status === 'done').length
  const completionRate = weekReviews.length ? doneReviews / weekReviews.length : 0

  // -------- 错因统计（真实数据）--------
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

  // -------- 薄弱知识点 --------
  // 用 masteryNow 按"现在"重算衰减：直接读库里的数字，放一个月颜色也不会变。
  // 只统计真正复习过的点：一次没做过的 masteryParts 是空的，masteryNow 会给 0.5，
  // 低于阈值就被当成"薄弱"列进下周重点——那是冷启动占位值，不是诊断结论。
  const points = await db.knowledgePoints.toArray()
  const reviewed = points.filter(isReviewed)
  const weakPoints = reviewed
    .map((p) => ({ name: p.name, mastery: masteryNow(p, now) }))
    .filter((p) => p.mastery < BANDS.solid)
    .sort((a, b) => a.mastery - b.mastery)
    .slice(0, 5)
  const unreviewedCount = points.length - reviewed.length

  // -------- 活跃天数 --------
  const activeDays = new Set(
    weekAttempts.map((a) => new Date(a.createdAt).toDateString())
  ).size

  // -------- 最费劲的几个点（反复磨了很久的）--------
  const struggles = await topStruggles({ limit: 3, now })
  const hardPoints = struggles.filter((s) => s.needsRounds)

  // -------- 本地模板评述（AI 教练诊断）--------
  const nextFocus = weakPoints.length
    ? weakPoints.slice(0, 3).map((p) => p.name).join('、')
    : ''

  const topCause = causeStats[0]
  const totalCauseCount = causeStats.reduce((s, c) => s + c.count, 0)

  let comment
  if (totalAttempts === 0) {
    comment = '这周还没有复习记录，下周先从「录题」开始，把错题存进来吧。'
  } else {
    const rate = Math.round((correctAttempts / totalAttempts) * 100)
    const parts = []
    parts.push(
      `这周你完成了 ${totalAttempts} 道复习，做对 ${correctAttempts} 道（正确率 ${rate}%），坚持了 ${activeDays} 天。`
    )

    if (topCause) {
      const pct = totalCauseCount
        ? Math.round((topCause.count / totalCauseCount) * 100)
        : 0
      parts.push(
        `错得最多的是「${topCause.label}」，出现 ${topCause.count} 次，占了全部错误的 ${pct}%——这是下周最该堵住的漏洞。`
      )
    }

    if (nextFocus) {
      parts.push(`建议下周重点巩固：${nextFocus}。`)
    }

    // 没复习过的点单独提示"先做一轮"，别混进薄弱名单里
    if (unreviewedCount > 0) {
      parts.push(
        `另外有 ${unreviewedCount} 个知识点还没开始复习，先按排期各做一轮，再判断强弱更准。`
      )
    }

    // 反复磨了很久的点单独说一句：这类点靠刷题量解决不了，要换讲法
    if (hardPoints.length) {
      const hard = hardPoints
        .slice(0, 2)
        .map((s) => `「${s.name}」磨了 ${s.rounds} 轮${s.wrong ? `、答错 ${s.wrong} 次` : ''}`)
        .join('，')
      parts.push(`最费劲的是${hard}——这几个点先讲透，不要加新题。`)
    }

    comment = parts.join('')
  }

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
    unreviewedCount,
    struggles,
    comment
  }
}