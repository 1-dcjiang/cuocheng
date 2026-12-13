import 'fake-indexeddb/auto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { db } from '../src/lib/db.js'
import {
  anchorKeyOf,
  buildGap,
  buildSnapshot,
  buildTrace,
  dedupeKeyOf,
  expiresAtFrom,
  filterRecords,
  isExpired,
  project,
  traceFromAnswer
} from '../src/lib/guardrails.js'
import {
  deleteRecord,
  listOpenGaps,
  listRecords,
  problemTimeline,
  pruneExpired,
  purgeAnchor,
  recordGap,
  recordSnapshot,
  recordTrace,
  resolveGaps
} from '../src/lib/guardrail-service.js'
import { confirmAttribution, submitAnswer } from '../src/lib/review-service.js'
import { addDays, startOfDay } from '../src/lib/schedule.js'

const toISO = (d) => new Date(d).toISOString()
const BASE = new Date('2026-12-02T00:00:00')
const TODAY = () => startOfDay(new Date())

async function clearAll() {
  await Promise.all([
    db.problems.clear(),
    db.attributions.clear(),
    db.knowledgePoints.clear(),
    db.reviews.clear(),
    db.attempts.clear(),
    db.traces.clear(),
    db.meta.clear()
  ])
}

async function makeProblem({ stage = 0, due = TODAY(), kp = true } = {}) {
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
    status: 'active'
  })
  const reviewId = await db.reviews.add({
    problemId,
    dueDate: toISO(due),
    stage,
    status: 'pending',
    result: null
  })
  return { problemId, reviewId, kpId }
}

test('轨迹：未知步骤直接拒绝，默认保留 90 天', () => {
  assert.throws(() => buildTrace({ anchorId: 1, step: 'whatever' }), /未知的轨迹步骤/)
  const rec = buildTrace({ anchorId: 1, step: 'wrong', now: BASE })
  assert.equal(rec.recordKind, 'trace')
  assert.equal(rec.anchorKey, 'problem:1')
  const days = Math.round((new Date(rec.expiresAt) - BASE) / 86400000)
  assert.equal(days, 90)
})

test('锚点：只认 problem / kp，id 必须是正整数', () => {
  assert.equal(anchorKeyOf('kp', 7), 'kp:7')
  assert.throws(() => anchorKeyOf('problem', 0), /正整数/)
  assert.throws(() => anchorKeyOf('user', 1), /锚点类型/)
  assert.throws(() => buildGap({ anchorId: 1, gapKind: 'xxx' }), /未知的缺口类型/)
})

test('缺口：source 被裁剪成单行摘要，原话不整段入库', () => {
  const rec = buildGap({
    anchorId: 3,
    gapKind: 'unattributed',
    note: '第一步就懵了',
    source: '我  当时\n把移项\n\n的符号搞反了' + '呀'.repeat(300),
    now: BASE
  })
  assert.ok(rec.source.length <= 160)
  assert.ok(!rec.source.includes('\n'))
  const days = Math.round((new Date(rec.expiresAt) - BASE) / 86400000)
  assert.equal(days, 30)
})

test('阶段快照：不设 TTL，去重键按锚点 + 阶段', () => {
  const rec = buildSnapshot({ anchorId: 2, stage: 'solid', now: BASE })
  assert.equal(rec.expiresAt, null)
  assert.equal(dedupeKeyOf(rec), 'kp:2|solid')
  assert.equal(dedupeKeyOf(buildTrace({ anchorId: 2, step: 'wrong', now: BASE })), null)
  assert.throws(() => buildSnapshot({ anchorId: 2, stage: 'legend' }), /未知的掌握阶段/)
})

test('摘要投影：默认不给原话，full 才带 source', () => {
  const rec = { ...buildGap({ anchorId: 5, note: '跳步', source: '把 2x 移项写成 -2x', now: BASE }), id: 9 }
  const brief = project(rec)
  assert.equal(brief.label, '错因没确认')
  assert.equal(brief.source, undefined)
  assert.equal(project(rec, { full: true }).source, '把 2x 移项写成 -2x')
  assert.equal(project(null), null)
})

test('过滤：过期记录不返回，按时间倒序，分页口径稳定', () => {
  const now = new Date('2026-12-09T00:00:00')
  const rows = [
    { id: 1, recordKind: 'trace', anchorKey: 'problem:1', step: 'wrong', createdAt: '2026-12-01T00:00:00.000Z', expiresAt: '2027-03-01T00:00:00.000Z' },
    { id: 2, recordKind: 'trace', anchorKey: 'problem:1', step: 'promoted', createdAt: '2026-12-03T00:00:00.000Z', expiresAt: '2026-12-04T00:00:00.000Z' },
    { id: 3, recordKind: 'gap', anchorKey: 'problem:1', gapKind: 'revealed', createdAt: '2026-12-02T00:00:00.000Z', expiresAt: null },
    { id: 4, recordKind: 'trace', anchorKey: 'problem:2', step: 'wrong', createdAt: '2026-12-04T00:00:00.000Z', expiresAt: null }
  ]
  const all = filterRecords(rows, { anchorKind: 'problem', anchorId: 1, now })
  assert.deepEqual(all.items.map((r) => r.id), [3, 1], '过期的 2 不返回，按时间倒序')
  assert.equal(all.total, 2)
  const page = filterRecords(rows, { anchorKind: 'problem', anchorId: 1, now, limit: 1, offset: 1 })
  assert.deepEqual(page.items.map((r) => r.id), [1])
  const expired = filterRecords(rows, { now, includeExpired: true })
  assert.equal(expired.total, 4)
  assert.ok(isExpired(rows[1], now))
  assert.equal(expiresAtFrom(null, now), null)
  assert.throws(() => expiresAtFrom(-1, now), /非负/)
})

test('作答映射：看答案、答错、走满四档各自留下该留的记录', () => {
  const revealed = traceFromAnswer({ correct: true, revealed: true, stageIndex: 2 })
  assert.deepEqual(revealed.steps, ['revealed'])
  assert.equal(revealed.gaps[0].gapKind, 'revealed')

  const wrong = traceFromAnswer({ correct: false, prevStageIndex: 1, stageIndex: 0 })
  assert.deepEqual(wrong.steps, ['wrong', 'demoted'])
  assert.equal(wrong.gaps[0].gapKind, 'unattributed')

  const stale = traceFromAnswer({ correct: false, stale: true, prevStageIndex: 3, stageIndex: 0 })
  assert.equal(stale.gaps[0].gapKind, 'stale')

  const mastered = traceFromAnswer({ correct: true, mastered: true, prevStageIndex: 3, stageIndex: 3 })
  assert.deepEqual(mastered.steps, ['mastered'])
  assert.equal(mastered.gaps.length, 0)
})

test('服务层：写入按锚点查得回，跨锚点删除被拒', async () => {
  await clearAll()
  const { problemId } = await makeProblem()
  const a = await recordTrace({ anchorId: problemId, step: 'wrong', summary: '符号错了' })
  await recordGap({ anchorId: problemId, gapKind: 'unattributed', note: '没说明错在哪' })
  await recordTrace({ anchorId: 999, step: 'wrong' })

  const mine = await listRecords({ anchorKind: 'problem', anchorId: problemId })
  assert.equal(mine.total, 2)
  assert.ok(mine.items.every((r) => r.anchorId === problemId))

  await assert.rejects(() => deleteRecord(a.id, { anchorKind: 'problem', anchorId: 999 }), /不属于该题/)
  assert.equal((await deleteRecord(a.id, { anchorKind: 'problem', anchorId: problemId })).deleted, true)
  assert.equal((await listRecords({ anchorKind: 'problem', anchorId: problemId })).total, 1)
})

test('阶段快照：同知识点同阶段只留最新一条', async () => {
  await clearAll()
  const { kpId } = await makeProblem()
  await recordSnapshot({ anchorId: kpId, stage: 'weak', summary: '首次入档' })
  await recordSnapshot({ anchorId: kpId, stage: 'consolidating', summary: '巩固中' })
  const second = await recordSnapshot({ anchorId: kpId, stage: 'consolidating', summary: '再确认一次' })

  assert.equal(second.replaced, 1, '同阶段旧的被删掉')
  const rows = await listRecords({ anchorKind: 'kp', anchorId: kpId, recordKind: 'snapshot' })
  assert.equal(rows.total, 2, '跨档的两条都留着')
  assert.equal(rows.items[0].summary, '再确认一次')
})

test('缺口消解与清理：确认后收缺口，过期整条删掉', async () => {
  await clearAll()
  const { problemId } = await makeProblem()
  await recordGap({ anchorId: problemId, gapKind: 'unattributed', note: '错因待确认' })
  await recordGap({ anchorId: problemId, gapKind: 'revealed', note: '看答案' })
  assert.equal((await listOpenGaps({ anchorId: problemId })).length, 2)

  const r = await resolveGaps({ anchorId: problemId, gapKind: 'unattributed' })
  assert.equal(r.resolved, 1)
  assert.equal((await listOpenGaps({ anchorId: problemId })).length, 1)

  await db.traces.add(buildTrace({ anchorId: problemId, step: 'wrong', now: new Date(Date.now() - 200 * 86400000) }))
  const pruned = await pruneExpired()
  assert.equal(pruned.removed, 1, '200 天前的轨迹超过 90 天 TTL')

  const purged = await purgeAnchor({ anchorKind: 'problem', anchorId: problemId })
  assert.equal(purged.purged, 2)
  assert.equal((await problemTimeline(problemId)).total, 0)
})

test('作答后自动留下过程记录，确认错因后缺口消解', async () => {
  await clearAll()
  const { problemId, reviewId } = await makeProblem({ stage: 0 })
  await submitAnswer({ reviewId, correct: true })

  const timeline = await listRecords({ anchorKind: 'problem', anchorId: problemId })
  assert.equal(timeline.total, 1, '答对升档：一条轨迹，没有缺口')
  assert.equal(timeline.items[0].step, 'promoted')

  const wrongOne = await makeProblem({ stage: 1 })
  await submitAnswer({ reviewId: wrongOne.reviewId, correct: false })
  const gaps = await listOpenGaps({ anchorId: wrongOne.problemId })
  assert.equal(gaps.length, 1)
  assert.equal(gaps[0].gapKind, 'unattributed')

  await confirmAttribution({
    problemId: wrongOne.problemId,
    causes: [{ type: 'calc', label: '运算失误', reason: '移项忘了变号' }],
    knowledgePointId: wrongOne.kpId
  })
  assert.equal((await listOpenGaps({ anchorId: wrongOne.problemId })).length, 0, '确认后缺口收掉')
  const after = await listRecords({ anchorKind: 'problem', anchorId: wrongOne.problemId })
  assert.ok(after.items.some((r) => r.step === 'attributed'))
})

test('知识点跨档时留一条阶段快照，同档重复作答不再写', async () => {
  await clearAll()
  const { problemId, reviewId, kpId } = await makeProblem({ stage: 0 })
  // 先把知识点摆成"扎实"：最近全对、计划全做完，且刚刚复习过
  // （masteryAt 必须是"现在"：衰减作用在正确率上之后，11 天没碰已经不够 solid 了）
  await db.knowledgePoints.update(kpId, {
    masteryParts: { recent: 1, completion: 1 },
    masteryAt: toISO(new Date())
  })

  // 答错一次：最近正确率掉到 0，掌握度从 solid 落到 consolidating
  await submitAnswer({ reviewId, correct: false })
  let snaps = await listRecords({ anchorKind: 'kp', anchorId: kpId, recordKind: 'snapshot' })
  assert.equal(snaps.total, 1, '跨档留一条')
  assert.equal(snaps.items[0].stage, 'consolidating')

  // 再答错一次：仍在同一档，不该再堆一条
  const next = await db.reviews
    .where('problemId')
    .equals(problemId)
    .filter((r) => r.status === 'pending')
    .first()
  await submitAnswer({ reviewId: next.id, correct: false })
  snaps = await listRecords({ anchorKind: 'kp', anchorId: kpId, recordKind: 'snapshot' })
  assert.equal(snaps.total, 1, '同档不重复写')
})

test('题目被删时按锚点整体清空，不留孤儿记录', async () => {
  await clearAll()
  const { problemId } = await makeProblem()
  await recordTrace({ anchorId: problemId, step: 'wrong' })
  await recordGap({ anchorId: problemId, gapKind: 'unattributed' })
  await db.problems.delete(problemId)
  await purgeAnchor({ anchorKind: 'problem', anchorId: problemId })
  assert.equal((await problemTimeline(problemId)).total, 0)
  assert.equal((await db.traces.toArray()).length, 0)
})

test('同一锚点并发写两条不同记录，谁都不覆盖谁', async () => {
  await clearAll()
  const { problemId } = await makeProblem()
  await Promise.all([
    recordTrace({ anchorId: problemId, step: 'wrong' }),
    recordTrace({ anchorId: problemId, step: 'revealed' })
  ])
  const rows = await listRecords({ anchorKind: 'problem', anchorId: problemId })
  assert.equal(rows.total, 2)
  assert.deepEqual(new Set(rows.items.map((r) => r.step)), new Set(['wrong', 'revealed']))
})

test('排期仍然按原规则走：过程记录不影响下一条到期日', async () => {
  await clearAll()
  const { reviewId } = await makeProblem({ stage: 0, due: TODAY() })
  const r = await submitAnswer({ reviewId, correct: true })
  assert.equal(Math.round((new Date(r.dueDate) - addDays(TODAY(), 0)) / 86400000), 3, '第一档答对进第二档')
})