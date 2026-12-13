import 'fake-indexeddb/auto'
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { db } from '../src/lib/db.js'
import {
  longestWrongStreak,
  rankStruggles,
  struggleContext,
  struggleOf
} from '../src/lib/struggle.js'
import { struggleForKnowledgePoint, struggleForProblem, topStruggles } from '../src/lib/struggle-service.js'
import { buildAiContext, CONTEXT_SCHEMA, exportAiContext, installAiBridge } from '../src/lib/ai-context.js'
import { PROMPTS, explainStruggle, normalizeStruggle } from '../src/lib/ai.js'

const toISO = (d) => new Date(d).toISOString()
const BASE = new Date('2026-11-20T00:00:00')
const day = (n) => toISO(new Date(BASE.getTime() + n * 86400000))

// ---- Node 环境下的 localStorage 垫片（ai.js 读 Key）----
const store = new Map()
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k)
}

function okResponse(content) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content } }] }),
    text: async () => content
  }
}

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

/** 造一个知识点 + n 轮作答；wrongFlags 决定每轮对错 */
async function seed({ name = '移项与合并同类项', wrongFlags = [false, false, false], revealedFlags = [] } = {}) {
  const kpId = await db.knowledgePoints.add({
    module: '一元一次方程（组）',
    name,
    mastery: 0.45,
    masteryParts: { recent: 0.33, completion: 0.5 },
    masteryAt: day(wrongFlags.length)
  })
  const problemId = await db.problems.add({
    createdAt: BASE,
    stem: '解方程 3x - 5 = 7',
    answer: 'x = 4',
    module: '一元一次方程（组）',
    knowledgePointId: kpId,
    status: 'active'
  })
  for (let i = 0; i < wrongFlags.length; i++) {
    const reviewId = await db.reviews.add({
      problemId,
      dueDate: day(i),
      stage: i,
      status: 'done',
      result: wrongFlags[i] ? 'wrong' : 'correct'
    })
    await db.attempts.add({
      reviewId,
      correct: !wrongFlags[i],
      createdAt: day(i),
      ...(revealedFlags[i] ? { revealed: true } : {})
    })
    if (wrongFlags[i]) {
      await db.traces.add({
        anchorKind: 'problem',
        anchorId: problemId,
        anchorKey: `problem:${problemId}`,
        recordKind: 'trace',
        step: 'demoted',
        createdAt: day(i),
        expiresAt: null
      })
    }
  }
  return { kpId, problemId }
}

beforeEach(() => {
  store.clear()
  store.set('cuocheng.apiKey', 'test-key')
})

test('最长连续答错：中间答对一次就重开', () => {
  const a = [{ correct: false }, { correct: false }, { correct: true }, { correct: false }]
  assert.equal(longestWrongStreak(a), 2)
  assert.equal(longestWrongStreak([]), 0)
})

test('反复判定：错两次、退档一次就到门槛，并给出可读证据', () => {
  const s = struggleOf({
    knowledgePointId: 1,
    name: '移项与合并同类项',
    attempts: [
      { correct: false, createdAt: day(0) },
      { correct: false, createdAt: day(2) },
      { correct: true, createdAt: day(5) }
    ],
    traces: [{ recordKind: 'trace', step: 'demoted' }],
    now: BASE
  })
  assert.equal(s.rounds, 3)
  assert.equal(s.wrong, 2)
  assert.equal(s.demotions, 1)
  assert.equal(s.wrongStreak, 2)
  assert.equal(s.needsRounds, true)
  assert.ok(s.evidence.includes('同一处答错 2 次'))
  assert.ok(s.evidence.includes('排期退档 1 次'))
  assert.ok(s.headline.includes('磨了 3 轮'))
})

test('没反复的点不算卡点：一轮答对就不该冒头', () => {
  const s = struggleOf({
    knowledgePointId: 2,
    name: '整式乘法',
    attempts: [{ correct: true, createdAt: day(0) }],
    now: BASE
  })
  assert.equal(s.needsRounds, false)
  assert.equal(s.evidence.length, 0)
})

test('四轮全对不算卡点：走完四档本来就是 4 轮', () => {
  const attempts = [0, 1, 2, 3].map((i) => ({ correct: true, createdAt: day(i) }))
  const s = struggleOf({ knowledgePointId: 3, name: '平方差公式', attempts, now: BASE })
  assert.equal(s.rounds, 4)
  assert.equal(s.wrong, 0)
  assert.equal(s.needsRounds, false, '全对走满四档不能判成"磨了 4 轮"')
  assert.ok(!s.evidence.includes('共复习 4 轮'))
  assert.ok(s.headline.includes('基本稳住'))
})

test('四轮里翻过车才把轮数算作证据', () => {
  const attempts = [
    { correct: false, createdAt: day(0) },
    { correct: true, createdAt: day(1) },
    { correct: true, createdAt: day(3) },
    { correct: true, createdAt: day(7) }
  ]
  const s = struggleOf({ knowledgePointId: 4, name: '一次函数', attempts, now: BASE })
  assert.equal(s.needsRounds, true)
  assert.ok(s.evidence.includes('共复习 4 轮'))
})

test('排序：先看是否反复，再看分数', () => {
  const items = [
    { name: 'A', needsRounds: false, score: 9, rounds: 2 },
    { name: 'B', needsRounds: true, score: 4, rounds: 4 },
    { name: 'C', needsRounds: true, score: 7, rounds: 6 },
    { name: 'D', needsRounds: false, score: 1, rounds: 0 }
  ]
  assert.deepEqual(rankStruggles(items).map((i) => i.name), ['C', 'B', 'A'])
})

test('给 AI 的上下文只放证据，不放结论', () => {
  const text = struggleContext({
    name: '移项',
    rounds: 5,
    wrong: 3,
    revealed: 2,
    demotions: 1,
    wrongStreak: 2,
    days: 12
  })
  assert.ok(text.includes('复习轮数：5'))
  assert.ok(text.includes('答错：3 次'))
  assert.ok(!text.includes('掌握度'))
})

test('服务层：从四张表装配出卡点，题目也能反查所属知识点', async () => {
  await clearAll()
  const { kpId, problemId } = await seed({ wrongFlags: [false, true, true] })

  const byKp = await struggleForKnowledgePoint(kpId)
  assert.equal(byKp.rounds, 3)
  assert.equal(byKp.wrong, 2)
  assert.equal(byKp.needsRounds, true)

  const byProblem = await struggleForProblem(problemId)
  assert.equal(byProblem.knowledgePointId, kpId)

  const top = await topStruggles({ limit: 3 })
  assert.equal(top[0].knowledgePointId, kpId)
})

test('AI 上下文包：带 schema、薄弱点、卡点与政策边界', async () => {
  await clearAll()
  await seed({ wrongFlags: [false, true, true] })

  const ctx = await buildAiContext()
  assert.equal(ctx.schema, CONTEXT_SCHEMA)
  assert.ok(ctx.generatedAt)
  assert.equal(ctx.weakPoints.length, 1)
  assert.equal(ctx.struggles.length, 1)
  assert.equal(ctx.struggles[0].needsSeveralRounds, true)
  assert.ok(ctx.policy.some((p) => p.includes('AI 不参与打分')))

  const json = await exportAiContext()
  assert.equal(JSON.parse(json).schema, CONTEXT_SCHEMA)
})

test('桥：window.cuocheng 只给只读入口', async () => {
  await clearAll()
  const fakeWin = {}
  const bridge = installAiBridge(fakeWin)
  assert.equal(typeof bridge.context, 'function')
  assert.equal(typeof bridge.exportJson, 'function')
  assert.equal(fakeWin.cuocheng.schema, CONTEXT_SCHEMA)
  assert.equal(fakeWin.cuocheng.addRecord, undefined)
  const ctx = await fakeWin.cuocheng.context()
  assert.equal(ctx.schema, CONTEXT_SCHEMA)
})

test('卡点解释归一化：字段恒在，认不出的卡点归 null', () => {
  const r = normalizeStruggle({
    observation: '  你在这处复习了 5 轮，答错 3 次  ',
    stuckAt: '符号与运算这一环',
    drill: '解 -2(x-3)=8',
    retell: ''
  })
  assert.equal(r.observation, '你在这处复习了 5 轮，答错 3 次')
  assert.equal(r.stuckAt, '符号与运算')
  assert.equal(r.retell, null)
  assert.equal(normalizeStruggle({ stuckAt: '玄学' }).stuckAt, null)
  assert.equal(normalizeStruggle(null).observation, null)
})

test('explainStruggle：把证据拼进 prompt，只输出四字段', async () => {
  let seen = null
  const fetchImpl = async (url, init) => {
    seen = JSON.parse(init.body)
    return okResponse(
      JSON.stringify({
        observation: '你在这处复习了 4 轮，答错 3 次，两次都在去括号的符号上',
        stuckAt: '符号与运算',
        drill: '解 -2(x-3)=8，先只检查去括号后的符号',
        retell: '括号前是负号时，去括号后每一项为什么要变号？'
      })
    )
  }
  const r = await explainStruggle(
    {
      pointName: '移项与合并同类项',
      evidence: '同一处答错 3 次，排期退档 1 次',
      context: '复习轮数：4；答错：3 次',
      recentWrong: ['解方程 3x - 5 = 7']
    },
    { fetchImpl }
  )
  assert.ok(seen.messages[0].content.startsWith(PROMPTS.struggle))
  assert.ok(seen.messages[0].content.includes('同一处答错 3 次'))
  assert.equal(seen.messages[0].content.includes('去括号'), false, '不能把答案塞进指令里')
  assert.equal(r.stuckAt, '符号与运算')
  assert.ok(r.drill.includes('去括号'))
})