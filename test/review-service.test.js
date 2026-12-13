import 'fake-indexeddb/auto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { db } from '../src/lib/db.js'
import { confirmAttribution, ensureMaintenanceSchedules, ensureTodayProgress, loadTodayQueue, markAnsweredToday, runDataMigrations, submitAnswer } from '../src/lib/review-service.js'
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

test('完成率只统计已到期的排期；第 1 档答对不算"已掌握"', async () => {
  const { reviewId, kpId } = await makeProblem()

  await submitAnswer({ reviewId, correct: true })

  const kp = await db.knowledgePoints.get(kpId)
  // 到期 1 条、已完成 1 条；刚生成的未来排期不进分母
  assert.equal(kp.masteryParts.completion, 1)
  // 档位进度也算进掌握度：第 1 档答对一次满分只有 0.55，
  // 否则新题做对一次地图就标"已掌握"，和"走满四档才算掌握"自相矛盾
  assert.equal(kp.masteryParts.stageProgress, 0.25)
  assert.ok(Math.abs(kp.mastery - 0.55) < 1e-9, `第 1 档应为 0.55，实际 ${kp.mastery}`)
  assert.ok(kp.masteryParts.graceDays >= 1, '存下距下次到期的天数，到期前不扣分')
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

test('确认时只给知识点名：同名已存在就复用，不存在才新建，并把题目挂上去', async () => {
  const before = await db.knowledgePoints.count()
  const a = await makeProblem({ status: 'pending_confirm', kp: false })
  const b = await makeProblem({ status: 'pending_confirm', kp: false })

  const r1 = await confirmAttribution({
    problemId: a.problemId,
    causes: [{ type: 'calc', label: '运算失误', reason: '' }],
    knowledgePointName: ' 绝对值 ',
    module: '有理数与运算'
  })
  const created = await db.knowledgePoints.get(r1.knowledgePointId)
  assert.equal(created.name, '绝对值', '名字要去掉首尾空格')
  assert.equal(created.module, '有理数与运算')
  assert.equal((await db.problems.get(a.problemId)).knowledgePointId, created.id)
  assert.equal(await db.knowledgePoints.count(), before + 1)

  // 第二道题只差空格和大小写，必须复用同一条，不能又建一个
  const r2 = await confirmAttribution({
    problemId: b.problemId,
    causes: [{ type: 'calc', label: '运算失误', reason: '' }],
    knowledgePointName: '绝对 值',
    module: '有理数与运算'
  })
  assert.equal(r2.knowledgePointId, created.id, '同名知识点应复用')
  assert.equal(await db.knowledgePoints.count(), before + 1, '不能重复建知识点')
  assert.equal((await db.problems.get(b.problemId)).knowledgePointId, created.id)
})

test('确认时既不给 id 也不给名字：题目保持未标注，不乱建知识点', async () => {
  const before = await db.knowledgePoints.count()
  const { problemId } = await makeProblem({ status: 'pending_confirm', kp: false })

  const r = await confirmAttribution({
    problemId,
    causes: [{ type: 'reading', label: '审题偏差', reason: '' }]
  })
  assert.equal(r.knowledgePointId, null)
  assert.equal((await db.problems.get(problemId)).knowledgePointId, null)
  assert.equal(await db.knowledgePoints.count(), before)
})

test('第四档答对算掌握，并留一道 30 天保持复查；重新确认错因把它拉回第一档', async () => {
  const { problemId, kpId } = await makeProblem()
  const nextPending = () =>
    db.reviews.where('problemId').equals(problemId).filter((x) => x.status === 'pending').first()

  for (let i = 0; i < 3; i++) {
    const r = await nextPending()
    await submitAnswer({ reviewId: r.id, correct: true })
  }
  // 三次答对：1 → 3 → 7 天档做完，必须真的排一次 14 天档，不能提前判掌握
  assert.equal((await db.problems.get(problemId)).status, 'active')
  const third = await nextPending()
  assert.equal(third.stage, 3)
  assert.equal(dayDiff(third.dueDate, TODAY()), 14, '第四档间隔 14 天')

  const last = await submitAnswer({ reviewId: third.id, correct: true })
  assert.equal(last.mastered, true)
  assert.equal((await db.problems.get(problemId)).status, 'mastered')

  // 掌握不是终点：屏幕上的掌握度会随时间衰减，队列里就必须留一件对应的事可做
  const keep = await nextPending()
  assert.ok(keep, '掌握后应有一条低频保持复查')
  assert.equal(keep.kind, 'maintenance')
  assert.equal(dayDiff(keep.dueDate, TODAY()), 30)

  // 已掌握的题又被重新确认错因：不能只留一条 30 天后的复查，要重新从第一档开始
  await confirmAttribution({ problemId, causes: [{ type: 'calc', label: '运算失误', reason: '' }], knowledgePointId: kpId })

  assert.equal((await db.problems.get(problemId)).status, 'active')
  const again = await nextPending()
  assert.ok(again, '重新确认后必须有一条待做排期')
  assert.equal(again.stage, 0)
  assert.equal(dayDiff(again.dueDate, TODAY()), 1)
  assert.notEqual(again.kind, 'maintenance')
  assert.equal(
    await db.reviews.where('problemId').equals(problemId).filter((x) => x.status === 'pending').count(),
    1,
    '不能既留复查又排第一档'
  )
})

test('保持复查答错：退回第三档并取消 mastered 标记', async () => {
  // pending_confirm 状态的题不会有别的排期，正好只留这一条保持复查
  const { problemId } = await makeProblem({ status: 'pending_confirm' })
  const due = addDays(TODAY(), -1)
  await db.problems.update(problemId, { status: 'mastered' })
  const keepId = await db.reviews.add({
    problemId,
    dueDate: toISO(due),
    stage: 3,
    status: 'pending',
    result: null,
    kind: 'maintenance'
  })

  await submitAnswer({ reviewId: keepId, correct: false })

  const problem = await db.problems.get(problemId)
  assert.equal(problem.status, 'active', '答错就该回到在学状态')
  const next = await db.reviews.where('problemId').equals(problemId).filter((x) => x.status === 'pending').first()
  assert.equal(next.stage, 2)
  assert.equal(dayDiff(next.dueDate, TODAY()), 8)
})

test('保持复查逾期 20 天做对：按续期处理，不判"忘了重学"', async () => {
  const { problemId } = await makeProblem({ status: 'pending_confirm' })
  await db.problems.update(problemId, { status: 'mastered' })
  const keepId = await db.reviews.add({
    problemId,
    dueDate: toISO(addDays(TODAY(), -20)),
    stage: 3,
    status: 'pending',
    result: null,
    kind: 'maintenance'
  })

  const r = await submitAnswer({ reviewId: keepId, correct: true })
  assert.equal(r.stale, false, '保持复查间隔本来就是 30 天，晚到不等于忘了')
  assert.equal(r.mastered, true)
  assert.equal((await db.problems.get(problemId)).status, 'mastered')

  const next = await db.reviews.where('problemId').equals(problemId).filter((x) => x.status === 'pending').first()
  assert.equal(next.kind, 'maintenance')
  assert.equal(dayDiff(next.dueDate, TODAY()), 30)

  // 轨迹记的是"保持复查"，不是又走满一次四档
  const steps = await db.traces.where('anchorKey').equals(`problem:${problemId}`).toArray()
  assert.ok(steps.some((t) => t.step === 'maintained'), '应留一条保持复查轨迹')
  assert.ok(!steps.some((t) => t.step === 'mastered'), '续期不该重复记"走满四档"')
})

test('存量迁移：已掌握但没有待做排期的题，启动时补一条保持复查（幂等）', async () => {
  // 模拟 v0.1.4 留下来的数据：status = mastered，四档已做完，没有任何 pending
  const { problemId } = await makeProblem()
  const old = await db.reviews.where('problemId').equals(problemId).first()
  await db.reviews.update(old.id, { status: 'done', result: 'correct' })
  await db.problems.update(problemId, { status: 'mastered' })

  const added = await ensureMaintenanceSchedules()
  assert.ok(added >= 1)

  const keep = await db.reviews.where('problemId').equals(problemId).filter((x) => x.status === 'pending').first()
  assert.ok(keep, '补出来的排期必须真的存在')
  assert.equal(keep.kind, 'maintenance')
  assert.equal(keep.stage, 3)
  assert.equal(dayDiff(keep.dueDate, TODAY()), 30)

  assert.equal(await ensureMaintenanceSchedules(), 0, '已有待做排期就不再补')
})

test('档位进度按"这一轮真正考过的档"：降级路径不能虚高', async () => {
  // 逾期重置：原第 4 档的题欠 20 天，答对也只是重新从第 2 档起，
  // p 不能还挂在 1.0 上显示"扎实"
  const reset = await makeProblem({ due: addDays(TODAY(), -20), stage: 3 })
  const r1 = await submitAnswer({ reviewId: reset.reviewId, correct: true })
  assert.equal(r1.stale, true)
  const kp1 = await db.knowledgePoints.get(reset.kpId)
  assert.equal(kp1.masteryParts.stageProgress, 0.5, '重置到第 2 档后 p 应为 0.5')
  assert.ok(kp1.mastery < 0.75)

  // 第 4 档答错：退回第 3 档，p 回到 0.75
  const wrong = await makeProblem({ stage: 3 })
  await submitAnswer({ reviewId: wrong.reviewId, correct: false })
  const kp2 = await db.knowledgePoints.get(wrong.kpId)
  assert.equal(kp2.masteryParts.stageProgress, 0.75, '退档后 p 必须跟着降')
  assert.ok(kp2.mastery < 0.75)

  // 看答案：按重排后的第 3 档（7 天）算
  const peek = await makeProblem()
  await submitAnswer({ reviewId: peek.reviewId, correct: false, revealed: true })
  const kp3 = await db.knowledgePoints.get(peek.kpId)
  assert.equal(kp3.masteryParts.stageProgress, 0.75)
})

test('知识点档位取各题平均：一道已掌握的题不会把第 1 档的兄弟题抬满', async () => {
  const kpId = await db.knowledgePoints.add({
    module: '测试',
    name: '同一知识点',
    mastery: 0.5,
    masteryParts: { recent: 0.5, completion: 0 },
    masteryAt: toISO(BASE)
  })
  const aId = await db.problems.add({
    createdAt: toISO(BASE), stem: 'A', module: '测试', knowledgePointId: kpId, status: 'mastered'
  })
  await db.reviews.add({
    problemId: aId, dueDate: toISO(addDays(TODAY(), 30)), stage: 3, status: 'pending', result: null,
    createdAt: toISO(BASE), kind: 'maintenance'
  })
  const bId = await db.problems.add({
    createdAt: toISO(BASE), stem: 'B', module: '测试', knowledgePointId: kpId, status: 'active'
  })
  const bReview = await db.reviews.add({
    problemId: bId, dueDate: toISO(TODAY()), stage: 0, status: 'pending', result: null, createdAt: toISO(BASE)
  })

  await submitAnswer({ reviewId: bReview, correct: true })

  const kp = await db.knowledgePoints.get(kpId)
  // A 在最末档（1.0）、B 刚答对的是第 1 档（0.25），平均 0.625
  assert.ok(Math.abs(kp.masteryParts.stageProgress - 0.625) < 1e-9)
  assert.ok(kp.mastery < 0.8, `不能被已掌握的 A 抬到满分，实际 ${kp.mastery}`)
  // 宽限期取最近的一条待做排期（B 的 3 天后），不是 A 的 30 天后
  assert.equal(kp.masteryParts.graceDays, 3)
})

test('迁移：v0.1.5 的 masteryParts 缺档位与宽限期，启动时回填', async () => {
  // 模拟旧格式：只有 recent / completion，masteryAt 在 10 天前，
  // 排期停在第 3 档、4 天后到期 → 档位 0.75、宽限期 14 天
  const kpId = await db.knowledgePoints.add({
    module: '测试',
    name: '旧格式知识点',
    mastery: 0.9,
    masteryParts: { recent: 1, completion: 1 },
    masteryAt: toISO(addDays(TODAY(), -10))
  })
  const pid = await db.problems.add({
    createdAt: toISO(BASE), stem: '旧题', module: '测试', knowledgePointId: kpId, status: 'active'
  })
  await db.reviews.add({
    problemId: pid, dueDate: toISO(addDays(TODAY(), 4)), stage: 2, status: 'pending', result: null, createdAt: toISO(BASE)
  })
  await db.meta.delete('dataRev')

  const res = await runDataMigrations()
  assert.ok(res.filled >= 1)

  const kp = await db.knowledgePoints.get(kpId)
  assert.equal(kp.masteryParts.stageProgress, 0.75, '档位应由第 3 档推出')
  assert.equal(kp.masteryParts.graceDays, 14, '宽限期 = 到期日 - masteryAt')

  // 第二遍不再重复处理
  const again = await runDataMigrations()
  assert.equal(again.filled, 0)

  // 旧格式读出的掌握度也不该再是满分
  const { masteryNow } = await import('../src/lib/mastery.js')
  const now = new Date()
  assert.ok(masteryNow(kp, now) < 1)
})

test('补保持复查以最后作答为基准：两个月前掌握的题补成今天到期', async () => {
  const { problemId } = await makeProblem({ status: 'pending_confirm' })
  const doneId = await db.reviews.add({
    problemId,
    dueDate: toISO(addDays(TODAY(), -60)),
    stage: 3,
    status: 'done',
    result: 'correct',
    createdAt: toISO(addDays(TODAY(), -60))
  })
  await db.attempts.add({ reviewId: doneId, correct: true, createdAt: toISO(addDays(TODAY(), -60)) })
  await db.problems.update(problemId, { status: 'mastered' })

  await ensureMaintenanceSchedules()

  const keep = await db.reviews.where('problemId').equals(problemId).filter((x) => x.status === 'pending').first()
  assert.ok(keep)
  assert.equal(keep.kind, 'maintenance')
  assert.equal(dayDiff(keep.dueDate, TODAY()), 0, '早该复查的题应当今天就能做，不再等 30 天')
})

test('确认不存在的题目：抛错，不写任何东西', async () => {
  const before = await db.attributions.count()
  await assert.rejects(
    () => confirmAttribution({ problemId: 999999, causes: [{ type: 'calc', label: '运算失误', reason: '' }] }),
    /不存在/
  )
  assert.equal(await db.attributions.count(), before)
})

test('看答案后提交：记成没掌握，排到七天后，不在当天或次日重考', async () => {
  const { reviewId, problemId, kpId } = await makeProblem()

  const r = await submitAnswer({ reviewId, correct: false, revealed: true })
  assert.equal(r.mastered, false)
  assert.equal(r.revealed, true)

  const old = await db.reviews.get(reviewId)
  assert.equal(old.result, 'revealed')

  const next = await db.reviews.where('problemId').equals(problemId).filter((x) => x.status === 'pending').first()
  assert.equal(next.stage, 2, '按第三档（7 天）重排')
  assert.equal(dayDiff(next.dueDate, TODAY()), 7)

  // 和"直接答错"对比：同为没做出来，看答案的间隔必须更长——
  // 答案已经露过，隔两天再考一次说明不了记住没记住
  const wrongOne = await makeProblem({ stage: 0 })
  await submitAnswer({ reviewId: wrongOne.reviewId, correct: false })
  const wrongNext = await db.reviews
    .where('problemId')
    .equals(wrongOne.problemId)
    .filter((x) => x.status === 'pending')
    .first()
  assert.ok(
    dayDiff(next.dueDate, TODAY()) > dayDiff(wrongNext.dueDate, TODAY()),
    `看答案 ${dayDiff(next.dueDate, TODAY())} 天应长于答错 ${dayDiff(wrongNext.dueDate, TODAY())} 天`
  )

  const attempt = await db.attempts.where('reviewId').equals(reviewId).first()
  assert.equal(attempt.correct, false, '看过答案的作答不能算对')
  assert.equal(attempt.revealed, true)

  const kp = await db.knowledgePoints.get(kpId)
  assert.equal(kp.masteryParts.recent, 0, '掌握度要按"没做出来"记，不能虚高')
})

test('看答案后即使错传 correct=true 也不判掌握', async () => {
  const { problemId } = await makeProblem({ stage: 3 })
  const reviewId = await db.reviews
    .where('problemId')
    .equals(problemId)
    .filter((x) => x.status === 'pending')
    .first()
    .then((r) => r.id)

  const r = await submitAnswer({ reviewId, correct: true, revealed: true })
  assert.equal(r.mastered, false)
  assert.equal((await db.problems.get(problemId)).status, 'active')
})

test('逾期补做名额按天算：补完三道后，第四道逾期当天不再顶上来', async () => {
  // 这条用例对"今天已补做过几道"敏感，前面用例留下的作答会算进来，先清库
  await Promise.all([
    db.problems.clear(),
    db.attributions.clear(),
    db.knowledgePoints.clear(),
    db.reviews.clear(),
    db.attempts.clear(),
    db.meta.clear()
  ])
  const overdueIds = []
  for (let i = 0; i < 4; i++) {
    const { reviewId } = await makeProblem({ due: addDays(TODAY(), -(i + 2)) })
    overdueIds.push(reviewId)
  }
  await makeProblem({ due: TODAY() })

  let q = await loadTodayQueue({ limit: 6 })
  assert.equal(q.overdueTotal, 4)
  assert.equal(q.carriedOver, 3)
  assert.equal(q.items.length, 4, '三道逾期 + 一道今天到期')

  // 队列按最早到期挑了三道（−5、−4、−3 天），把它们做掉；−2 天那道本来就该顺延
  for (const id of overdueIds.slice(1)) await submitAnswer({ reviewId: id, correct: true })

  q = await loadTodayQueue({ limit: 6 })
  assert.equal(q.overdueTotal, 1, '还剩一道逾期')
  assert.equal(q.carriedOver, 0, '今天的三个补做名额已经用完')
  assert.equal(q.items.length, 1, '队列里只剩今天到期的那道，不能冒出第六道')
  assert.equal(q.postponed, 1)
})
