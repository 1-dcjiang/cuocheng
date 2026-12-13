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
