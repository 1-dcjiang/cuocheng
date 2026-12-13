import 'fake-indexeddb/auto'
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { db } from '../src/lib/db.js'
import { buildWeeklyReport } from '../src/lib/weekly.js'
import { startOfDay } from '../src/lib/schedule.js'

const toISO = (d) => new Date(d).toISOString()
const day = (n) => new Date(startOfDay(new Date()).getTime() + n * 86400000)

async function resetDb() {
  for (const t of ['problems', 'attributions', 'knowledgePoints', 'reviews', 'attempts', 'meta', 'traces']) {
    await db[t].clear()
  }
}

beforeEach(resetDb)

test('完成率：未来到期的排期不进分母', async () => {
  const kpId = await db.knowledgePoints.add({ module: '测试', name: '移项', mastery: 0.8 })
  const problemId = await db.problems.add({ createdAt: Date.now(), stem: 'a', knowledgePointId: kpId })
  // 今天该做、已做完
  await db.reviews.add({ problemId, dueDate: toISO(day(0)), stage: 1, status: 'done', result: 'correct' })
  // 作答后自动生成的未来排期：还没到点，不该算"没完成"
  await db.reviews.add({ problemId, dueDate: toISO(day(10)), stage: 2, status: 'pending', result: null })

  const r = await buildWeeklyReport()
  assert.equal(r.totalReviews, 1)
  assert.equal(r.doneReviews, 1)
  assert.equal(r.completionRate, 1)
})

test('薄弱点：按现在重算衰减，不直接读库里的旧数字', async () => {
  // 库里还写着 0.5（上周算的），但零件显示最近全对、计划全完成 → 现在是满分，不该算薄弱
  await db.knowledgePoints.add({
    module: '测试',
    name: '已经掌握的点',
    mastery: 0.5,
    masteryParts: { recent: 1, completion: 1 },
    masteryAt: toISO(new Date())
  })
  // 库里写着 0.9（很久以前），但已经 60 天没碰 → 衰减后接近 0，应该被找出来
  await db.knowledgePoints.add({
    module: '测试',
    name: '放生很久的点',
    mastery: 0.9,
    masteryParts: { recent: 0, completion: 0 },
    masteryAt: toISO(day(-60))
  })

  const r = await buildWeeklyReport()
  const names = r.weakPoints.map((p) => p.name)
  assert.ok(!names.includes('已经掌握的点'), '零件算出来是满分，不该出现在薄弱点里')
  assert.ok(names.includes('放生很久的点'), '衰减后接近 0，必须出现在薄弱点里')
  const stale = r.weakPoints.find((p) => p.name === '放生很久的点')
  assert.ok(stale.mastery < 0.1, `衰减后应远低于 0.1，实际 ${stale.mastery}`)
})

test('薄弱点：一次没复习过的点不进下周重点，只单列计数', async () => {
  await db.knowledgePoints.add({ module: '测试', name: '刚建的点', mastery: null, masteryParts: null, masteryAt: null })
  const r = await buildWeeklyReport()
  assert.equal(r.weakPoints.length, 0, '冷启动占位值不是诊断结论')
  assert.equal(r.unreviewedCount, 1)
})

test('薄弱点：真复习过但放久了的点仍会被找出来', async () => {
  await db.knowledgePoints.add({
    module: '测试',
    name: '复习过又放了很久',
    mastery: 0.9,
    masteryParts: { recent: 1, completion: 0 },
    masteryAt: toISO(day(-30))
  })
  const r = await buildWeeklyReport()
  assert.deepEqual(r.weakPoints.map((p) => p.name), ['复习过又放了很久'])
  assert.equal(r.unreviewedCount, 0)
})

test('周报：本周作答按 createdAt 归周，答案正确率对得上', async () => {
  const problemId = await db.problems.add({ createdAt: Date.now(), stem: 'a' })
  const reviewId = await db.reviews.add({
    problemId,
    dueDate: toISO(day(0)),
    stage: 0,
    status: 'pending',
    result: null
  })
  await db.attempts.add({ reviewId, correct: true, revealed: false, createdAt: toISO(new Date()) })
  await db.attempts.add({ reviewId, correct: false, revealed: false, createdAt: toISO(new Date()) })

  const r = await buildWeeklyReport()
  assert.equal(r.totalAttempts, 2)
  assert.equal(r.correctAttempts, 1)
  assert.equal(r.notMastered, 1)
})
