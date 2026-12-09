import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildProblemRecord, saveProblem, PROBLEM_TYPES } from '../src/pages/capture/store.js'

const NOW = 1764600000000

test('buildProblemRecord：默认值与索引字段对齐 db.js', () => {
  const r = buildProblemRecord({ stem: ' 解方程 2x=4 ', now: NOW })
  assert.equal(r.createdAt, NOW)
  assert.equal(r.stem, '解方程 2x=4')
  assert.equal(r.module, null)
  assert.equal(r.knowledgePointId, null) // 归因确认后由 B 回填
  assert.equal(r.type, 'choice')
  assert.equal(r.status, 'pending_confirm')
  assert.equal(r.answer, null)
  assert.equal(r.studentAnswer, null)
  assert.equal(r.rawText, null)
  assert.equal(r.captureMs, null)
  assert.equal(r.image, null)
  assert.equal(r.source, 'manual')
  assert.equal(r.confidence, null)
  assert.equal(r.kpCandidates, null)
})

test('buildProblemRecord：AI 来源全字段透传，answer 去空白', () => {
  const blob = { size: 10, type: 'image/jpeg' }
  const r = buildProblemRecord({
    stem: '题干',
    answer: ' x=-4 ',
    module: '一元一次方程（组）',
    type: 'solution',
    imageBlob: blob,
    source: 'ai',
    confidence: 0.93,
    kpCandidates: ['去括号'],
    now: NOW
  })
  assert.equal(r.answer, 'x=-4')
  assert.equal(r.module, '一元一次方程（组）')
  assert.equal(r.type, 'solution')
  assert.equal(r.image, blob)
  assert.equal(r.source, 'ai')
  assert.equal(r.confidence, 0.93)
  assert.deepEqual(r.kpCandidates, ['去括号'])
})

test('buildProblemRecord：空题干 / 未知题型 / 未知来源抛 TypeError', () => {
  assert.throws(() => buildProblemRecord({ stem: '  ' }), TypeError)
  assert.throws(() => buildProblemRecord({ stem: '' }), TypeError)
  assert.throws(() => buildProblemRecord({}), TypeError)
  assert.throws(() => buildProblemRecord({ stem: 'x', type: 'essay' }), TypeError)
  assert.throws(() => buildProblemRecord({ stem: 'x', source: 'ocr' }), TypeError)
})

test('PROBLEM_TYPES 覆盖四种题型', () => {
  assert.deepEqual(PROBLEM_TYPES.map((t) => t.key), ['choice', 'fill', 'judge', 'solution'])
})

test('buildProblemRecord：V7 表4 新字段 studentAnswer/rawText/captureMs 透传与清洗', () => {
  const r = buildProblemRecord({
    stem: '题干',
    studentAnswer: ' x=3 ',
    rawText: ' 识题原始题干 ',
    captureMs: 12345.6,
    now: NOW
  })
  assert.equal(r.studentAnswer, 'x=3')
  assert.equal(r.rawText, '识题原始题干')
  assert.equal(r.captureMs, 12346)
  // 非法值清洗为 null
  const bad = buildProblemRecord({ stem: '题干', studentAnswer: '  ', rawText: 42, captureMs: -5, now: NOW })
  assert.equal(bad.studentAnswer, null)
  assert.equal(bad.rawText, null)
  assert.equal(bad.captureMs, null)
  const bad2 = buildProblemRecord({ stem: '题干', captureMs: NaN, now: NOW })
  assert.equal(bad2.captureMs, null)
})

test('saveProblem：写入注入的 problems 表并返回自增 id', async () => {
  const added = []
  const fakeDb = { problems: { add: async (rec) => { added.push(rec); return 7 } } }
  const r = await saveProblem({ stem: '题干', source: 'ai', now: NOW }, fakeDb)
  assert.equal(r.id, 7)
  assert.equal(added.length, 1)
  assert.equal(added[0].stem, '题干')
  assert.equal(added[0].status, 'pending_confirm')
  assert.equal(r.createdAt, NOW)
})

test('saveProblem：空题干在写库前被拦截', async () => {
  let calls = 0
  const fakeDb = { problems: { add: async () => { calls++; return 1 } } }
  await assert.rejects(() => saveProblem({ stem: '' }, fakeDb), TypeError)
  assert.equal(calls, 0)
})
