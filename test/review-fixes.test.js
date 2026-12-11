import 'fake-indexeddb/auto'
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { db } from '../src/lib/db.js'
import { confirmAttribution, markAnsweredToday } from '../src/lib/review-service.js'
import { struggleOf } from '../src/lib/struggle.js'

const toISO = (d) => new Date(d).toISOString()
const dayStr = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const TABLES = ['problems', 'attributions', 'knowledgePoints', 'reviews', 'attempts', 'meta', 'traces']

beforeEach(async () => {
  for (const t of TABLES) await db[t].clear()
})

test('跨过午夜后的第一道：直接新建当天进度，不再返回 null', async () => {
  await db.meta.put({ key: 'todayProgress', date: '2000-01-01', total: 6, done: 6 })

  const p = await markAnsweredToday(new Date())
  assert.ok(p, '不能返回 null，否则这道题白做')
  assert.equal(p.done, 1)
  assert.equal(p.total, 1)

  const saved = await db.meta.get('todayProgress')
  assert.equal(saved.date, dayStr())
  assert.equal(saved.done, 1)
})

test('同一天内第二道：在已有进度上累加', async () => {
  await db.meta.put({ key: 'todayProgress', date: dayStr(), total: 6, done: 2 })

  const p = await markAnsweredToday(new Date())
  assert.equal(p.done, 3)
  assert.equal(p.total, 6, '分母不该被缩小')
})

test('知识点：显式名字命中已有知识点时以名字为准（改名不再被旧 id 覆盖）', async () => {
  const oldKp = await db.knowledgePoints.add({ module: '一元一次方程（组）', name: '旧名字', mastery: 0.5 })
  const named = await db.knowledgePoints.add({ module: '一元一次方程（组）', name: '移项与合并同类项', mastery: null })
  const problemId = await db.problems.add({
    createdAt: Date.now(),
    stem: '2x = 4',
    knowledgePointId: oldKp,
    status: 'pending_confirm'
  })

  await confirmAttribution({
    problemId,
    causes: [{ type: 'calc', reason: '移项忘变号', knowledgePointId: named }],
    knowledgePointId: oldKp,
    knowledgePointName: '移项与合并同类项'
  })

  const p = await db.problems.get(problemId)
  assert.equal(p.knowledgePointId, named, '应挂到学生指定的那个知识点上')
})

test('知识点：名字对不上任何已有点时退回 id，不制造近似重复', async () => {
  const kp = await db.knowledgePoints.add({ module: '一元一次方程（组）', name: '移项', mastery: null })
  const problemId = await db.problems.add({
    createdAt: Date.now(),
    stem: '2x = 4',
    knowledgePointId: kp,
    status: 'pending_confirm'
  })
  const before = await db.knowledgePoints.count()

  await confirmAttribution({
    problemId,
    causes: [{ type: 'calc', reason: '忘变号', knowledgePointId: kp }],
    knowledgePointId: kp,
    knowledgePointName: '移项与合并同类项'
  })

  const p = await db.problems.get(problemId)
  assert.equal(p.knowledgePointId, kp)
  assert.equal(await db.knowledgePoints.count(), before, '不该新建知识点')
})

test('卡点统计：看答案的作答只算"看答案"，不再重复算一次答错', () => {
  const now = new Date('2026-12-11T10:00:00')
  const at = (n) => toISO(new Date(now.getTime() - n * 3600000))
  const s = struggleOf({
    knowledgePointId: 1,
    name: '移项',
    now,
    attempts: [
      { reviewId: 1, correct: false, revealed: false, createdAt: at(5) },
      { reviewId: 1, correct: false, revealed: true, createdAt: at(4) },
      { reviewId: 1, correct: true, revealed: false, createdAt: at(3) }
    ],
    traces: []
  })
  assert.equal(s.rounds, 3)
  assert.equal(s.wrong, 1, '只有真正答错的那一次算错，看答案不算')
  assert.equal(s.revealed, 1)
})
