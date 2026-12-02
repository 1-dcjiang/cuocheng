import { db } from './db.js'
import { addDays, buildDailyQueue, DEFAULT_DAILY_LIMIT, endOfDay, startOfDay, STAGES, nextDueDate } from './schedule.js'
import { calcMastery, masteryNow, recentAccuracy } from './mastery.js'

const toISO = (d) => new Date(d).toISOString()

/** 某个知识点下的作答、排期完成情况，供掌握度计算 */
async function loadKnowledgePointStats(kpId) {
  const problems = await db.problems.where('knowledgePointId').equals(kpId).toArray()
  const pids = new Set(problems.map((p) => p.id))
  const reviews = await db.reviews.filter((r) => pids.has(r.problemId)).toArray()
  const rids = new Set(reviews.map((r) => r.id))
  const attempts = (await db.attempts.toArray()).filter((a) => rids.has(a.reviewId))
  return {
    attempts,
    totalReviews: reviews.length,
    doneReviews: reviews.filter((r) => r.status === 'done').length
  }
}

/**
 * 今日队列。逾期优先、到期其次、掌握度低优先，逾期最多补三道。
 */
export async function loadTodayQueue({ limit = DEFAULT_DAILY_LIMIT, today = new Date() } = {}) {
  const reviews = await db.reviews.filter((r) => r.status !== 'done').toArray()
  const due = reviews.filter((r) => new Date(r.dueDate) <= endOfDay(today))

  const problems = await db.problems.bulkGet(due.map((r) => r.problemId))
  const problemById = new Map(problems.filter(Boolean).map((p) => [p.id, p]))

  const kps = await db.knowledgePoints.toArray()
  const kpById = new Map(kps.map((k) => [k.id, k]))

  const items = due
    .map((r) => {
      const p = problemById.get(r.problemId)
      const kp = p?.knowledgePointId ? kpById.get(p.knowledgePointId) : null
      return {
        reviewId: r.id,
        dueDate: r.dueDate,
        stage: r.stage,
        overdue: new Date(r.dueDate) < startOfDay(today),
        problem: p,
        kpName: kp?.name || '未标注知识点',
        module: p?.module || '未分类',
        // 排序用的是"此刻"的掌握度，不是库里存的那个数字
        mastery: kp ? masteryNow(kp, today) : 0.5
      }
    })
    .filter((it) => it.problem)

  const q = buildDailyQueue(items, { limit, today })
  return { ...q, totalDue: items.length }
}

/**
 * 提交一次作答：记作答、结掉本条排期、按规则生成下一条。
 * 走到最后一档并答对，视为掌握，不再排期。
 */
export async function submitAnswer({ reviewId, correct, duration = 0 }) {
  // 多步写入必须原子：中途失败会留下"作答已记、排期没结"的脏数据
  return db.transaction('rw', db.reviews, db.attempts, db.problems, db.knowledgePoints, async () => {
    const review = await db.reviews.get(reviewId)
    if (!review) throw new Error('排期记录不存在')
    // 防止第二个标签页或旧页面重复提交同一条排期
    if (review.status === 'done') throw new Error('这条复习已经提交过了')

    const now = new Date()
    await db.attempts.add({ reviewId, correct, duration, createdAt: toISO(now) })
    await db.reviews.update(reviewId, { status: 'done', result: correct ? 'correct' : 'wrong' })

    const { stageIndex, dueDate } = nextDueDate({ stageIndex: review.stage ?? 0, correct, from: now })
    const mastered = correct && stageIndex === STAGES.length - 1

    if (!mastered) {
      await db.reviews.add({
        problemId: review.problemId,
        dueDate: toISO(dueDate),
        stage: stageIndex,
        status: 'pending',
        result: null,
        createdAt: toISO(now)
      })
    }

    const problem = await db.problems.get(review.problemId)
    if (mastered && problem) {
      await db.problems.update(problem.id, { status: 'mastered' })
    }

    let mastery = null
    if (problem?.knowledgePointId) {
      const kp = await db.knowledgePoints.get(problem.knowledgePointId)
      if (kp) {
        const stats = await loadKnowledgePointStats(kp.id)
        const parts = {
          recent: recentAccuracy(stats.attempts),
          completion: stats.totalReviews > 0 ? stats.doneReviews / stats.totalReviews : 0
        }
        // 刚复习完，距上次复习为 0，衰减项取满；R 与 C 存下来，
        // 读的时候用 masteryNow() 按当前时间重算衰减，避免存下来的数字"永不老化"
        mastery = calcMastery({
          recentAccuracy: parts.recent,
          completionRate: parts.completion,
          daysSinceReview: 0
        })
        await db.knowledgePoints.update(kp.id, {
          mastery,
          masteryParts: parts,
          masteryAt: toISO(now),
          lastReviewAt: toISO(now)
        })
      }
    }

    return { dueDate, mastered, mastery }
  })
}

/** 学生确认错因：落库、题目转 active、生成第一条排期 */
export async function confirmAttribution({ problemId, causes, knowledgePointId }) {
  // 归因、题目状态、首条排期三者要么一起写成，要么都不写
  return db.transaction('rw', db.attributions, db.problems, db.reviews, async () => {
    const now = new Date()
    const existing = await db.attributions.where('problemId').equals(problemId).first()
    const payload = {
      problemId,
      knowledgePointId,
      causes,
      confirmed: true,
      confirmedAt: toISO(now)
    }
    if (existing) await db.attributions.update(existing.id, payload)
    else await db.attributions.add({ ...payload, confidence: 0 })

    const problem = await db.problems.get(problemId)
    await db.problems.update(problemId, {
      status: 'active',
      knowledgePointId: knowledgePointId ?? problem?.knowledgePointId ?? null
    })

    const hasReview = await db.reviews.where('problemId').equals(problemId).first()
    const firstDue = addDays(startOfDay(now), STAGES[0])
    if (!hasReview) {
      await db.reviews.add({
        problemId,
        dueDate: toISO(firstDue),
        stage: 0,
        status: 'pending',
        result: null,
        createdAt: toISO(now)
      })
    }

    return { firstDueDate: firstDue }
  })
}

export async function countPendingConfirm() {
  return db.problems.filter((p) => p.status === 'pending_confirm').count()
}

export async function findPendingProblem() {
  return db.problems.filter((p) => p.status === 'pending_confirm').first()
}
