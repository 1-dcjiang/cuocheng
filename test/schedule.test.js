import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDailyQueue, dueLabel, nextDueDate, nextStageIndex } from '../src/lib/schedule.js'

const BASE = new Date('2026-12-02T00:00:00')
const day = (offset) => {
  const d = new Date(BASE)
  d.setDate(d.getDate() + offset)
  return d
}
const mk = (dueDate, mastery = 0.5) => ({ dueDate, mastery })
const diffDays = (a, b) => Math.round((a - b) / 86400000)

test('逾期最多补三道，其余顺延', () => {
  const items = [mk(day(-5)), mk(day(-3)), mk(day(-2)), mk(day(-1)), mk(day(0))]
  const r = buildDailyQueue(items, { today: day(0), limit: 6 })
  assert.equal(r.overdueTotal, 4)
  assert.equal(r.carriedOver, 3)
  assert.equal(r.items.length, 4)
  assert.equal(r.postponed, 1)
})

test('每日上限截断，不因逾期无限加量', () => {
  const items = Array.from({ length: 10 }, (_, i) => mk(day(0), i / 10))
  const r = buildDailyQueue(items, { today: day(0), limit: 6 })
  assert.equal(r.items.length, 6)
  assert.equal(r.postponed, 4)
})

test('逾期名额按天计：今天已补过三道，剩下的逾期当天不再顶上来', () => {
  const items = [mk(day(-5)), mk(day(-3)), mk(day(-2)), mk(day(-1)), mk(day(0))]
  const r = buildDailyQueue(items, { today: day(0), limit: 6, overdueDone: 3 })
  assert.equal(r.overdueTotal, 4)
  assert.equal(r.carriedOver, 0)
  assert.equal(r.items.length, 1, '只剩今天到期的那道')
  assert.equal(r.postponed, 4)

  const half = buildDailyQueue(items, { today: day(0), limit: 6, overdueDone: 2 })
  assert.equal(half.carriedOver, 1, '补过两道就只剩一个名额')
})

test('未来任务不进今日队列', () => {
  const r = buildDailyQueue([mk(day(3)), mk(day(0))], { today: day(0) })
  assert.equal(r.items.length, 1)
})

test('逾期按最早到期优先，不按掌握度', () => {
  const r = buildDailyQueue([mk(day(-2), 0.1), mk(day(-5), 0.9)], { today: day(0) })
  assert.equal(r.items[0].due.getTime(), day(-5).getTime())
})

test('同一天到期时，掌握度低的先做', () => {
  const r = buildDailyQueue([mk(day(0), 0.6), mk(day(0), 0.2)], { today: day(0) })
  assert.equal(r.items[0].mastery, 0.2)
})

test('档位缺失时按第一档处理，不产生 NaN', () => {
  assert.equal(nextStageIndex(undefined, true), 1)
  assert.equal(nextStageIndex(null, false), 0)
})

test('答对升一档，走满四档后保持在最后一档', () => {
  assert.equal(nextStageIndex(0, true), 1)
  assert.equal(nextStageIndex(3, true), 3)
})

test('答错退回上一档', () => {
  assert.equal(nextStageIndex(2, false), 1)
  assert.equal(nextStageIndex(0, false), 0)
})

test('答对按档位排期，答错在档位基础上顺延一天', () => {
  const up = nextDueDate({ stageIndex: 2, correct: true, from: day(0) })
  assert.equal(up.stageIndex, 3)
  assert.equal(diffDays(up.dueDate, day(0)), 14)

  const down = nextDueDate({ stageIndex: 1, correct: false, from: day(0) })
  assert.equal(down.stageIndex, 0)
  assert.equal(diffDays(down.dueDate, day(0)), 2)
})

test('"下次什么时候见"跟着真实到期日走，不写死明天', () => {
  // 第 1 档答错 → 2 天后，不能提示"明天"
  const due = nextDueDate({ stageIndex: 0, correct: false, from: day(0) }).dueDate
  assert.equal(dueLabel(due, day(0)), '2 天后')
  assert.equal(dueLabel(day(0), day(0)), '今天')
  assert.equal(dueLabel(day(-2), day(0)), '今天', '逾期也说"今天"，别出现"-2 天后"')
  assert.equal(dueLabel(day(1), day(0)), '明天')
  assert.equal(dueLabel(day(14), day(0)), '14 天后')
  assert.equal(dueLabel('not-a-date', day(0)), '下次', '脏数据不能渲染成 NaN 天后')
  // 跨零点按自然日算：23:50 与次日 00:10 是两天
  const late = new Date('2026-12-02T23:50:00')
  const early = new Date('2026-12-03T00:10:00')
  assert.equal(dueLabel(early, late), '明天')
})
