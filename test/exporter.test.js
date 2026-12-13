import 'fake-indexeddb/auto'
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { db } from '../src/lib/db.js'
import { ARCHIVE_TABLES, clearAll, exportArchive, importArchive, readArchive } from '../src/lib/exporter.js'

const toISO = (d) => new Date(d).toISOString()

async function resetDb() {
  for (const t of ARCHIVE_TABLES) await db[t].clear()
}

async function seed() {
  const kpId = await db.knowledgePoints.add({ module: '测试', name: '移项', mastery: 0.5 })
  const problemId = await db.problems.add({
    createdAt: Date.now(),
    stem: '解方程 2x = 4',
    answer: 'x = 2',
    image: new Blob(['fake'], { type: 'image/jpeg' }),
    status: 'active'
  })
  await db.reviews.add({ problemId, dueDate: toISO(new Date()), stage: 0, status: 'pending', result: null })
  await db.attempts.add({
    reviewId: 1,
    correct: false,
    revealed: false,
    knowledgePointId: kpId,
    createdAt: toISO(new Date())
  })
  await db.meta.put({ key: 'daily_limit', value: 6 })
  await db.traces.add({
    anchorKind: 'problem',
    anchorKey: `problem:${problemId}`,
    recordKind: 'trace',
    createdAt: toISO(new Date()),
    expiresAt: toISO(new Date(Date.now() - 86400000))
  })
  return { kpId, problemId }
}

beforeEach(resetDb)

test('导出：七张表齐全，traces 在内，图片不进包', async () => {
  await seed()
  const blob = await exportArchive()
  const archive = JSON.parse(await blob.text())

  assert.equal(archive.data.traces.length, 1)
  assert.equal(archive.data.problems.length, 1)
  assert.equal(archive.data.problems[0].image, undefined, '图片是 Blob，不该塞进 JSON')
  for (const t of ARCHIVE_TABLES) {
    assert.ok(Array.isArray(archive.data[t]), `${t} 应在导出包里`)
  }
})

test('导入：{"data":{}} 这种空壳必须被拒绝，且不动现有数据', async () => {
  await seed()
  await assert.rejects(() => readArchive(null, { text: '{"data":{}}' }), /没有任何可导入的数据/)
  assert.equal(await db.problems.count(), 1)
  assert.equal(await db.traces.count(), 1)
})

test('导入：坏记录整包拒绝，现有数据保持不变', async () => {
  await seed()
  const bad = JSON.stringify({ schemaVersion: 2, data: { problems: [{ answer: '2' }] } })
  await assert.rejects(() => readArchive(null, { text: bad }), /缺少 stem/)
  assert.equal(await db.problems.count(), 1)
})

test('导入：不是 JSON 直接拒绝', async () => {
  await assert.rejects(() => readArchive(null, { text: 'not json' }), /JSON 解析失败/)
})

test('导入：高版本档案拒绝，提示先升级', async () => {
  const text = JSON.stringify({ schemaVersion: 99, data: { problems: [{ stem: 'a' }] } })
  await assert.rejects(() => readArchive(null, { text }), /更新的版本/)
})

test('导入：合法档案覆盖七张表，旧 traces 不会残留', async () => {
  await seed()
  const incoming = JSON.stringify({
    schemaVersion: 2,
    data: {
      problems: [{ id: 1, stem: '新题干', status: 'active' }],
      reviews: [{ id: 1, problemId: 1, dueDate: toISO(new Date()), stage: 0, status: 'pending' }],
      knowledgePoints: [{ id: 1, name: '去括号', module: '测试' }],
      traces: []
    }
  })
  const parsed = await readArchive(null, { text: incoming })
  assert.equal(parsed.total, 3)
  assert.deepEqual(parsed.counts.problems, 1)

  await importArchive(null, { parsed })

  assert.equal(await db.problems.count(), 1)
  assert.equal((await db.problems.get(1)).stem, '新题干')
  assert.equal(await db.traces.count(), 0, '旧库里的 traces 必须一起被清掉')
  assert.equal(await db.attempts.count(), 0)
})

test('导入：只给部分表的档案被拒绝（否则会把其余表静默清空）', async () => {
  await seed()
  const onlyProblems = JSON.stringify({ schemaVersion: 2, data: { problems: [{ id: 1, stem: 'x' }] } })
  await assert.rejects(() => readArchive(null, { text: onlyProblems }), /缺少「排期」/)
  assert.equal(await db.problems.count(), 1, '现有数据一点没动')
})

test('导入：排期指向不存在的题 / 日期不合法，整包拒绝', async () => {
  const orphan = JSON.stringify({
    schemaVersion: 2,
    data: {
      problems: [{ id: 1, stem: 'x' }],
      reviews: [{ id: 1, problemId: 9, dueDate: toISO(new Date()), stage: 0, status: 'pending' }]
    }
  })
  await assert.rejects(() => readArchive(null, { text: orphan }), /指向不存在的题目 9/)

  const badDate = JSON.stringify({
    schemaVersion: 2,
    data: {
      problems: [{ id: 1, stem: 'x' }],
      reviews: [{ id: 1, problemId: 1, dueDate: '不是日期', stage: 0, status: 'pending' }]
    }
  })
  await assert.rejects(() => readArchive(null, { text: badDate }), /不是合法日期/)
})

test('导入：写入中途失败要整体回滚，不能留下半截数据', async () => {
  await seed()
  const [before] = await db.problems.toArray()
  const parsed = {
    archive: {
      schemaVersion: 2,
      data: {
        problems: [{ id: before.id, stem: '新题干' }],
        // 主键重复：第二次写入必然失败，用它触发事务回滚
        attempts: [
          { id: 1, reviewId: 1, createdAt: toISO(new Date()) },
          { id: 1, reviewId: 1, createdAt: toISO(new Date()) }
        ]
      }
    },
    counts: {}
  }
  await assert.rejects(() => importArchive(null, { parsed }))
  assert.equal((await db.problems.get(before.id)).stem, '解方程 2x = 4', '题目应回滚为导入前的数据')
  assert.equal(await db.attempts.count(), 1)
})

test('导入：宽限期越界 / 排期 kind 无法识别都整包拒绝', async () => {
  const base = (extra = {}) =>
    JSON.stringify({
      schemaVersion: 3,
      data: {
        problems: [{ id: 1, stem: 'x', knowledgePointId: 1 }],
        reviews: [{ id: 1, problemId: 1, dueDate: toISO(new Date()), stage: 0, status: 'pending', ...extra.review }],
        knowledgePoints: [{ id: 1, name: 'kp', masteryParts: { recent: 1, completion: 1, stageProgress: 1, ...extra.parts } }]
      }
    })

  // 宽限期被手改成极大值，掌握度就永不衰减
  await assert.rejects(() => readArchive(null, { text: base({ parts: { graceDays: 9999 } }) }), /宽限期/)
  await assert.rejects(() => readArchive(null, { text: base({ parts: { graceDays: -1 } }) }), /宽限期/)

  // 认不出的排期类型 / 越界档位
  await assert.rejects(() => readArchive(null, { text: base({ review: { kind: 'forever' } }) }), /kind/)
  await assert.rejects(() => readArchive(null, { text: base({ review: { stage: 7 } }) }), /档位/)

  // 合法的保持复查照常通过
  const ok = await readArchive(null, { text: base({ review: { kind: 'maintenance', stage: 3 } }) })
  assert.equal(ok.counts.reviews, 1)
})

test('清空：traces 一并清掉，表结构还在', async () => {
  await seed()
  await clearAll()
  for (const t of ARCHIVE_TABLES) {
    assert.equal(await db[t].count(), 0, `${t} 应被清空`)
  }
})
