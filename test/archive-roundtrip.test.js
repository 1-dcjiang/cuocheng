import 'fake-indexeddb/auto'
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { db } from '../src/lib/db.js'
import { ARCHIVE_TABLES, exportArchive, importArchive } from '../src/lib/exporter.js'

/**
 * 报告点名的：导入会清空本机全部图片，而档案里本来就不带图。
 * 这里守两件事：
 *   1) 同一台机器「导出 → 导入」必须把原图认回来（否则备份等于毁图库）
 *   2) 跨设备 id 撞车但题干不同，绝不能把别人的图挂到这道题上
 */

async function resetDb() {
  for (const t of ARCHIVE_TABLES) await db[t].clear()
}

const img = (text) => new Blob([text], { type: 'image/jpeg' })

beforeEach(resetDb)

test('导出再导入：按 id + 题干认回原图', async () => {
  const id = await db.problems.add({
    createdAt: Date.now(),
    stem: '解方程 2x = 4',
    answer: 'x = 2',
    image: img('original'),
    status: 'active'
  })
  await db.knowledgePoints.add({ module: '测试', name: '移项', mastery: 0.5 })

  const blob = await exportArchive()

  const res = await importArchive(blob)

  assert.equal(res.ok, true)
  assert.equal(res.imagesKept, 1, '应认回 1 张图')
  const row = await db.problems.get(id)
  assert.ok(row.image instanceof Blob, '导入后原图应还在')
  assert.equal(await row.image.text(), 'original')
  assert.equal(await db.knowledgePoints.count(), 1)
})

test('题干对不上时不认图（跨设备 id 撞车）', async () => {
  const id = await db.problems.add({
    createdAt: Date.now(),
    stem: '本机的旧题',
    answer: '1',
    image: img('mine'),
    status: 'active'
  })
  const blob = await exportArchive()

  // 模拟另一台设备：同 id，不同题干
  await db.problems.clear()
  await db.problems.add({
    id,
    createdAt: Date.now(),
    stem: '别人的新题',
    answer: '2',
    status: 'active'
  })

  const res = await importArchive(blob)
  assert.equal(res.imagesKept, 0)
  const row = await db.problems.get(id)
  assert.equal(row.stem, '本机的旧题')
  assert.equal(row.image, undefined, '题干不同就不该带图，宁缺勿错挂')
})

test('导入包里自带 image 字段时以包内为准', async () => {
  await db.problems.add({
    createdAt: Date.now(),
    stem: '同题',
    answer: '1',
    image: img('local'),
    status: 'active'
  })
  const blob = await exportArchive()
  const archive = JSON.parse(await blob.text())
  archive.data.problems[0].image = 'data:image/jpeg;base64,AAAA'

  await importArchive(null, { parsed: { archive, counts: { problems: 1 } } })
  const row = (await db.problems.toArray())[0]
  assert.equal(row.image, 'data:image/jpeg;base64,AAAA')
})
