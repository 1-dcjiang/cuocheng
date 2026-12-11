import { db } from './db.js'
import { anchorKeyOf } from './guardrails.js'
import { rankStruggles, struggleOf } from './struggle.js'

/**
 * 卡点的数据装配层：把分散在四张表里的证据拼成 struggleOf 需要的形状。
 * 计算全在 struggle.js，这里只负责取数与作用域收敛。
 */

function groupAttemptsByProblem(reviews, attempts) {
  const reviewToProblem = new Map()
  for (const r of reviews) reviewToProblem.set(r.id, r.problemId)
  const byProblem = new Map()
  for (const a of attempts) {
    const pid = reviewToProblem.get(a.reviewId)
    if (pid == null) continue
    if (!byProblem.has(pid)) byProblem.set(pid, [])
    byProblem.get(pid).push(a)
  }
  return byProblem
}

function tracesByProblem(traces) {
  const map = new Map()
  for (const t of traces) {
    if (t.anchorKind !== 'problem') continue
    if (!map.has(t.anchorId)) map.set(t.anchorId, [])
    map.get(t.anchorId).push(t)
  }
  return map
}

/**
 * 一个知识点的反复情况。没有作答记录时返回 rounds=0，不报错。
 * @param {number} kpId
 */
export async function struggleForKnowledgePoint(kpId, { now = new Date() } = {}) {
  const kp = await db.knowledgePoints.get(Number(kpId))
  if (!kp) return null
  const problems = await db.problems.where('knowledgePointId').equals(kp.id).toArray()
  const pids = problems.map((p) => p.id)
  if (!pids.length) return struggleOf({ knowledgePointId: kp.id, name: kp.name, attempts: [], traces: [], now })
  // 索引取数，别整表拉；卡点详情是每次打开详情页都会调的
  const reviews = await db.reviews.where('problemId').anyOf(pids).toArray()
  const rids = reviews.map((r) => r.id)
  const attempts = rids.length ? await db.attempts.where('reviewId').anyOf(rids).toArray() : []
  const traces = await db.traces
    .where('anchorKey')
    .anyOf(pids.map((id) => anchorKeyOf('problem', id)))
    .toArray()
  return struggleOf({ knowledgePointId: kp.id, name: kp.name, attempts, traces, now })
}

/** 单道题所属知识点的反复情况：详情页用它挂"磨了几轮"的提示 */
export async function struggleForProblem(problemId, { now = new Date() } = {}) {
  const problem = await db.problems.get(Number(problemId))
  if (!problem?.knowledgePointId) return null
  return struggleForKnowledgePoint(problem.knowledgePointId, { now })
}

/**
 * 最费劲的几个点：先挑"反复过"的，再按分数排。
 * 周报与薄弱点地图都从这里取，避免两处口径不一致。
 */
export async function topStruggles({ limit = 3, now = new Date() } = {}) {
  const [kps, problems, reviews, attempts, traces] = await Promise.all([
    db.knowledgePoints.toArray(),
    db.problems.toArray(),
    db.reviews.toArray(),
    db.attempts.toArray(),
    db.traces.toArray()
  ])
  const attemptsByProblem = groupAttemptsByProblem(reviews, attempts)
  const tracesByProblemId = tracesByProblem(traces)

  const items = kps.map((kp) => {
    const own = problems.filter((p) => p.knowledgePointId === kp.id)
    const kpAttempts = own.flatMap((p) => attemptsByProblem.get(p.id) || [])
    const kpTraces = own.flatMap((p) => tracesByProblemId.get(p.id) || [])
    return struggleOf({ knowledgePointId: kp.id, name: kp.name, attempts: kpAttempts, traces: kpTraces, now })
  })

  return rankStruggles(items).slice(0, Math.max(1, Number(limit) || 3))
}