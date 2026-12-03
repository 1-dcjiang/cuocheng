import 'fake-indexeddb/auto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { db } from '../src/lib/db.js'
import { saveProblem } from '../src/pages/capture/store.js'
import { confirmAttribution, countPendingConfirm, listPendingProblems, submitAnswer } from '../src/lib/review-service.js'

const toISO = (d) => new Date(d).toISOString()

// 同一文件内共用一个库，每条用例前先清干净，断言才不会互相污染
async function resetDb() {
  await Promise.all([
    db.problems.clear(),
    db.attributions.clear(),
    db.knowledgePoints.clear(),
    db.reviews.clear(),
    db.attempts.clear(),
    db.meta.clear()
  ])
}

// 跨模块契约：录题页写库的 status 必须被今日复习的待确认入口认出来。
// 之前写成 'new'，两条模块各自单测都过，合起来新题永远进不了复习队列。

test('录题落库后，今日复习的待确认入口能看到这道题', async () => {
  await resetDb()
  await saveProblem({ stem: '解方程 2x = 4', answer: 'x = 2', module: '一元一次方程' })

  assert.equal(await countPendingConfirm(), 1)
  const ids = await listPendingProblems()
  assert.equal(ids.length, 1)
})

test('录题 → 确认错因 → 生成次日排期，闭环走得通', async () => {
  await resetDb()
  const kpId = await db.knowledgePoints.add({
    module: '一元一次方程',
    name: '移项与合并同类项',
    mastery: 0.4,
    masteryParts: { recent: 0.4, completion: 0 },
    masteryAt: toISO(new Date())
  })
  const saved = await saveProblem({ stem: '解方程 3x = 6', answer: 'x = 2', module: '一元一次方程' })

  await confirmAttribution({
    problemId: saved.id,
    causes: [{ type: 'calc', label: '运算失误', reason: '' }],
    knowledgePointId: kpId
  })

  const problem = await db.problems.get(saved.id)
  assert.equal(problem.status, 'active')
  assert.equal(problem.knowledgePointId, kpId)
  assert.equal(await countPendingConfirm(), 0)

  const review = await db.reviews.where('problemId').equals(saved.id).first()
  assert.ok(review, '应生成首条排期')
  assert.equal(review.stage, 0)

  const hoursToDue = (new Date(review.dueDate) - Date.now()) / 3600000
  assert.ok(hoursToDue > 0 && hoursToDue <= 48, '首条排期应落在次日附近')
})

// 跨模块契约：录题页只存 AI 给的知识点名（kpCandidates），knowledgePointId 入库时为 null。
// 确认错因时必须把名字落成 knowledgePoints.id 并回填到题目，否则真实录进来的题
// 永远"未标注知识点"：地图没有数据、掌握度无处更新，整个薄弱点闭环只剩示例数据能跑。

test('录题（带知识点候选）→ 按名字确认 → 题目挂到知识点，作答后掌握度有地方落', async () => {
  await resetDb()
  const saved = await saveProblem({
    stem: '解方程 2(x − 1) = 3x + 4',
    answer: 'x = −6',
    module: '一元一次方程（组）',
    kpCandidates: ['去括号与移项', '一元一次方程的解法']
  })
  assert.equal(saved.knowledgePointId, null, '录题入库时知识点还没定')

  await confirmAttribution({
    problemId: saved.id,
    causes: [{ type: 'calc', label: '运算失误', reason: '' }],
    knowledgePointName: '去括号与移项',
    module: '一元一次方程（组）'
  })

  const kps = await db.knowledgePoints.toArray()
  assert.equal(kps.length, 1)
  assert.equal(kps[0].name, '去括号与移项')
  assert.equal(kps[0].module, '一元一次方程（组）')
  assert.equal((await db.problems.get(saved.id)).knowledgePointId, kps[0].id, '题目必须回填知识点 id')

  const review = await db.reviews.where('problemId').equals(saved.id).first()
  await submitAnswer({ reviewId: review.id, correct: false })

  const kpAfter = await db.knowledgePoints.get(kps[0].id)
  assert.ok(kpAfter.masteryParts, '作答后掌握度的 R/C 要能落到这个知识点上')
  assert.equal(kpAfter.masteryParts.recent, 0, '答错一次，近三次正确率为 0')
})
