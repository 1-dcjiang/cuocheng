import 'fake-indexeddb/auto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { db } from '../src/lib/db.js'
import { confirmAttribution, ensureTodayProgress, markAnsweredToday, submitAnswer } from '../src/lib/review-service.js'
import { addDays, startOfDay } from '../src/lib/schedule.js'

const toISO = (d) => new Date(d).toISOString()
const BASE = new Date('2026-12-02T00:00:00')
// 排期从"今天零点"起算，测试的基准日期也必须跟着今天走，
// 否则换一天跑（或过了 14 天重置线）断言就会漂
const TODAY = () => startOfDay(new Date())
const dayDiff = (a, b) => Math.round((new Date(a) - new Date(b)) / 86400000)

async function makeProblem({ status = 'active', kp = true, due = TODAY(), stage = 0 } = {}) {
  let kpId = null
  if (kp) {
    kpId = await db.knowledgePoints.add({
      module: '测试',
      name: '测试知识点',
      mastery: 0.5,
      masteryParts: { recent: 0.5, completion: 0 },
      masteryAt: toISO(BASE)
    })
  }
  const problemId = await db.problems.add({
    createdAt: toISO(BASE),
    stem: '1 + 1 = ?',
    answer: '2',
    studentAnswer: '3',
    module: '测试',
    knowledgePointId: kpId,
    status
  })
  let reviewId = null
  if (status === 'active') {
    reviewId = await db.reviews.add({
      problemId,
      dueDate: toISO(due),
      stage,
      status: 'pending',
      result: null
    })
  }
  return { problemId, reviewId, kpId }
}

test('答对：结掉本条排期，按第二档生成新排期', async () => {
  const { reviewId, problemId } = await makeProblem()

  const r = await submitAnswer({ reviewId, correct: true })
  assert.equal(r.mastered, false)

  const old = await db.reviews.get(reviewId)
  assert.equal(old.status, 'done')
  assert.equal(old.result, 'correct')

  const next = await db.reviews
    .where('problemId')
    .equals(problemId)
    .filter((x) => x.status === 'pending')
    .first()
  assert.equal(next.stage, 1)
  assert.equal(dayDiff(next.dueDate, TODAY()), 3)
})

test('答错：退回第一档并顺延一天', async () => {
  const { reviewId, problemId } = await makeProblem({ stage: 2 })

  await submitAnswer({ reviewId, correct: false })

  const next = await db.reviews
    .where('problemId')
    .equals(problemId)
    .filter((x) => x.status === 'pending')
    .first()
  assert.equal(next.stage, 1)
  assert.equal(dayDiff(next.dueDate, TODAY()), 4)
})

test('同一条排期重复提交会被拒绝，不会多排一次', async () => {
  const { reviewId, problemId } = await makeProblem()

  await submitAnswer({ reviewId, correct: true })
  await assert.rejects(() => submitAnswer({ reviewId, correct: true }), /已经提交过/)

  const pending = await db.reviews.where('problemId').equals(problemId).filter((x) => x.status === 'pending').toArray()
  assert.equal(pending.length, 1)
  const attempts = await db.attempts.where('reviewId').equals(reviewId).toArray()
  assert.equal(attempts.length, 1)
})

test('提交后知识点掌握度带上 R/C 与时间戳', async () => {
  const { reviewId, kpId } = await makeProblem()

  await submitAnswer({ reviewId, correct: true })

  const kp = await db.knowledgePoints.get(kpId)
  assert.ok(kp.masteryParts, '应写入 masteryParts')
  assert.ok(kp.masteryAt, '应写入 masteryAt')
  assert.ok(kp.mastery > 0.5, '答对后掌握度应高于 0.5')
})

test('确认错因：题目转 active 并生成次日排期', async () => {
  const { problemId, kpId } = await makeProblem({ status: 'pending_confirm' })

  const res = await confirmAttribution({
    problemId,
    causes: [{ type: 'calc', label: '运算失误', reason: '' }],
    knowledgePointId: kpId
  })

  const expected = addDays(startOfDay(new Date()), 1)
  assert.equal(dayDiff(res.firstDueDate, expected), 0)

  const problem = await db.problems.get(problemId)
  assert.equal(problem.status, 'active')
  assert.equal(problem.knowledgePointId, kpId)

  const review = await db.reviews.where('problemId').equals(problemId).first()
  assert.equal(review.stage, 0)

  const attr = await db.attributions.where('problemId').equals(problemId).first()
  assert.equal(attr.confirmed, true)
})

test('逾期超过 14 天：答对也不升档，从第一档重排', async () => {
  const due = addDays(TODAY(), -20)
  const { reviewId, problemId } = await makeProblem({ due, stage: 3 })

  const r = await submitAnswer({ reviewId, correct: true })
  assert.equal(r.stale, true)
  assert.equal(r.mastered, false, '欠太久的题不能直接判掌握')

  const next = await db.reviews
    .where('problemId')
    .equals(problemId)
    .filter((x) => x.status === 'pending')
    .first()
  assert.equal(next.stage, 1)
})

test('完成率只统计已到期的排期，不被未来排期拉低', async () => {
  const { reviewId, kpId } = await makeProblem()

  await submitAnswer({ reviewId, correct: true })

  const kp = await db.knowledgePoints.get(kpId)
  // 到期 1 条、已完成 1 条；刚生成的未来排期不进分母
  assert.equal(kp.masteryParts.completion, 1)
  assert.ok(kp.mastery > 0.95, '全对且按时完成，掌握度应接近满分')
})

test('今日进度跨刷新保持，分母不因完成而缩水', async () => {
  const p0 = await ensureTodayProgress(5)
  assert.equal(p0.total, 5)
  assert.equal(p0.done, 0)

  const p1 = await markAnsweredToday()
  assert.equal(p1.done, 1)

  // 做完一道、队列剩四道时再打开页面
  const p2 = await ensureTodayProgress(4)
  assert.equal(p2.total, 5, '总量应保持为今天一开始的队列长度')
  assert.equal(p2.done, 1)

  // 顺延题被顶上队列，剩余数仍是 5：分母不能再涨
  const p3 = await ensureTodayProgress(5)
  assert.equal(p3.total, 5)
})

test('归因入参是响应式代理也能入库（写库前摊平成纯数据）', async () => {
  const { problemId, kpId } = await makeProblem({ status: 'pending_confirm' })
  const cause = new Proxy(
    { type: 'concept', label: '概念不清', reason: '去括号变了号', knowledgePointId: kpId },
    {}
  )

  await confirmAttribution({ problemId, causes: [cause], knowledgePointId: kpId })

  const attr = await db.attributions.where('problemId').equals(problemId).first()
  assert.equal(attr.causes[0].type, 'concept')
  assert.equal(Object.getPrototypeOf(attr.causes[0]) === Object.prototype, true, '入库的必须是普通对象')
})
