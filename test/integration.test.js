import 'fake-indexeddb/auto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { db } from '../src/lib/db.js'
import { saveProblem } from '../src/pages/capture/store.js'
import { confirmAttribution, countPendingConfirm, listPendingProblems } from '../src/lib/review-service.js'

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
