import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BANDS, bandOf, calcMastery, masteryFrom, masteryNow, recentAccuracy } from '../src/lib/mastery.js'

const BASE = new Date('2026-12-02T00:00:00')
const day = (offset) => {
  const d = new Date(BASE)
  d.setDate(d.getDate() + offset)
  return d
}

test('没有作答记录时从 0.5 起步，不直接判红', () => {
  const m = calcMastery({ recentAccuracy: 0.5, completionRate: 0, daysSinceReview: 0 })
  assert.ok(Math.abs(m - 0.5) < 1e-9)
  assert.equal(bandOf(m), 'consolidating')
})

test('久未复习会回落', () => {
  const fresh = masteryFrom({
    attempts: [],
    doneReviews: 3,
    totalReviews: 3,
    lastReviewAt: day(0),
    now: day(0)
  })
  const stale = masteryFrom({
    attempts: [],
    doneReviews: 3,
    totalReviews: 3,
    lastReviewAt: day(-30),
    now: day(0)
  })
  assert.ok(stale < fresh, `stale=${stale} should be < fresh=${fresh}`)
})

test('近三次作答的权重高于更早的记录', () => {
  const attempts = [
    { correct: true, createdAt: '2026-12-01' },
    { correct: false, createdAt: '2026-11-30' },
    { correct: false, createdAt: '2026-11-29' },
    { correct: true, createdAt: '2026-11-20' }
  ]
  assert.ok(Math.abs(recentAccuracy(attempts) - 1 / 3) < 1e-9)
})

test('分档阈值按 0.4 与 0.7', () => {
  assert.equal(bandOf(BANDS.weak - 0.01), 'weak')
  assert.equal(bandOf(BANDS.weak), 'consolidating')
  assert.equal(bandOf(BANDS.solid - 0.01), 'consolidating')
  assert.equal(bandOf(BANDS.solid), 'solid')
})

test('满分状态在最长一档（14 天）内不掉档，放一个月才转黄，两个月转红', () => {
  const kp = { masteryParts: { recent: 1, completion: 1 }, masteryAt: '2026-12-02T00:00:00' }
  assert.equal(bandOf(masteryNow(kp, new Date('2026-12-02T00:00:00'))), 'solid')

  // 认真按排期做的人，在第 14 天到期那一刻仍应是"已掌握"——
  // 早先 τ=14 时这里只有 0.49，地图在催一件还没到期的复习
  const atDue = masteryNow(kp, new Date('2026-12-16T00:00:00'))
  assert.ok(atDue >= BANDS.solid, `14 天应仍 ≥${BANDS.solid}，实际 ${atDue}`)

  const afterMonth = masteryNow(kp, new Date('2027-01-01T00:00:00'))
  assert.equal(bandOf(afterMonth), 'consolidating', `30 天应转"待巩固"，实际 ${afterMonth}`)

  const afterTwoMonths = masteryNow(kp, new Date('2027-01-31T00:00:00'))
  assert.equal(bandOf(afterTwoMonths), 'weak', `60 天应转"薄弱"，实际 ${afterTwoMonths}`)
  assert.ok(afterTwoMonths < afterMonth)
})

test('到期前不扣分：保持复查 30 天窗口里第 16 天仍是满分', () => {
  // graceDays = 30：第 30 天才该考，这之前地图不该催
  const kp = {
    masteryParts: { recent: 1, completion: 1, stageProgress: 1, graceDays: 30 },
    masteryAt: '2026-12-02T00:00:00'
  }
  assert.equal(masteryNow(kp, new Date('2026-12-02T00:00:00')), 1)
  const d16 = masteryNow(kp, new Date('2026-12-18T00:00:00'))
  assert.ok(Math.abs(d16 - 1) < 1e-9, `第 16 天不该衰减，实际 ${d16}`)
  assert.equal(bandOf(d16), 'solid')

  // 到期当天开始扣：逾期 14 天回到 0.736 附近
  const late14 = masteryNow(kp, new Date('2027-01-15T00:00:00'))
  assert.ok(Math.abs(late14 - 0.736) < 0.01, `逾期 14 天应 ≈0.736，实际 ${late14}`)
  assert.equal(bandOf(late14), 'solid')
})

test('掌握度含档位：第 1 档答对一次不是"已掌握"，走满四档才是满分', () => {
  const first = calcMastery({
    recentAccuracy: 1,
    completionRate: 1,
    daysSinceReview: 0,
    stageProgress: 0.25
  })
  assert.ok(Math.abs(first - 0.55) < 1e-9)
  assert.equal(bandOf(first), 'consolidating', '第 1 档满分也只有 0.55')

  const third = calcMastery({ recentAccuracy: 1, completionRate: 1, stageProgress: 0.75 })
  assert.ok(Math.abs(third - 0.85) < 1e-9)

  const full = calcMastery({ recentAccuracy: 1, completionRate: 1, stageProgress: 1 })
  assert.ok(Math.abs(full - 1) < 1e-9)
  assert.equal(bandOf(full), 'solid')
})

test('近期错过一次：第 7 天就跌破 0.7，第 14 天更低', () => {
  const r = 2 / 3
  const d7 = calcMastery({ recentAccuracy: r, completionRate: 1, stageProgress: 1, daysSinceReview: 7 })
  const d14 = calcMastery({ recentAccuracy: r, completionRate: 1, stageProgress: 1, daysSinceReview: 14 })
  assert.ok(d7 < BANDS.solid, `R=2/3 第 7 天应 <0.7，实际 ${d7}`)
  assert.ok(d14 < d7)
  assert.ok(d14 > BANDS.weak, `第 14 天还不该判薄弱，实际 ${d14}`)
})

test('坏数据不冒充成绩：NaN 分档为薄弱，非法分量退回中性值', () => {
  assert.equal(bandOf(NaN), 'weak')
  assert.equal(bandOf(undefined), 'weak')
  const m = calcMastery({ recentAccuracy: NaN, completionRate: 'x', stageProgress: NaN })
  assert.ok(Number.isFinite(m))
})
