import { db } from '../../lib/db'
import { addDays, startOfDay } from '../../lib/schedule'
// 模块名必须和录题页的白名单一致，否则地图上"有理数"和"有理数与运算"会分成两组
import { MODULES } from '../../lib/ai'

const toISO = (d) => new Date(d).toISOString()
const M = { num: MODULES[0], eq: MODULES[1], poly: MODULES[2], fn: MODULES[3] }

/**
 * 仅供 B 模块自测：没有录题功能时先造一批数据，把今日队列、逾期合并、
 * 归因确认三条路径跑通。真数据接上后这套代码可以删。
 */
export async function seedDemo(now = new Date()) {
  if ((await db.problems.count()) > 0) return false

  const kpIds = []
  // parts 与展示值要自洽：地图按 masteryNow(kp) 重算，光给 mastery 数字会被覆盖掉
  const kps = [
    { module: M.eq, name: '移项与合并同类项', mastery: 0.32, parts: { recent: 0.2, completion: 0.2 } },
    { module: M.poly, name: '平方差公式', mastery: 0.45, parts: { recent: 0.4, completion: 0.2 } },
    { module: M.fn, name: '解析式与取值', mastery: 0.62, parts: { recent: 0.7, completion: 0.2 } },
    { module: M.num, name: '负数乘方', mastery: 0.28, parts: { recent: 0.1, completion: 0.2 } }
  ]
  for (const k of kps) {
    kpIds.push(
      await db.knowledgePoints.add({
        module: k.module,
        name: k.name,
        mastery: k.mastery,
        // 和真实写入保持一致：存 R/C 与时间戳，读时用 masteryNow 重算衰减
        masteryParts: k.parts,
        masteryAt: toISO(addDays(now, -3)),
        lastReviewAt: toISO(addDays(now, -3))
      })
    )
  }

  const today = startOfDay(now)

  const pros = [
    { module: M.eq, knowledgePointId: kpIds[0], stem: '解方程：3x − 5 = 2x + 4，求 x。', answer: 'x = 9', studentAnswer: 'x = 3', due: today },
    { module: M.poly, knowledgePointId: kpIds[1], stem: '计算：(x + 3)(x − 3)。', answer: 'x² − 9', studentAnswer: 'x² + 9', due: addDays(today, -2) },
    { module: M.fn, knowledgePointId: kpIds[2], stem: '已知一次函数 y = 2x + 1，当 x = 3 时 y 的值是多少？', answer: '7', studentAnswer: '5', due: today },
    { module: M.num, knowledgePointId: kpIds[3], stem: '计算：(−2)³ + 5。', answer: '−3', studentAnswer: '13', due: addDays(today, -5) },
    { module: M.num, knowledgePointId: kpIds[3], stem: '计算：−3² 的值。', answer: '−9', studentAnswer: '9', due: addDays(today, -6) },
    { module: M.poly, knowledgePointId: kpIds[1], stem: '计算：(2x + 3)(2x − 3)。', answer: '4x² − 9', studentAnswer: '4x² + 9', due: addDays(today, -8) }
  ]

  for (const p of pros) {
    const pid = await db.problems.add({
      // 与录题入库保持一致：problems.createdAt 是毫秒时间戳（索引字段混类型会让排序/范围查询失真）
      createdAt: addDays(now, -7).getTime(),
      rawText: p.stem,
      stem: p.stem,
      studentAnswer: p.studentAnswer,
      answer: p.answer,
      module: p.module,
      knowledgePointId: p.knowledgePointId,
      // 题型必须用 PROBLEM_TYPES 里的键；'解答' 不在白名单，详情页按类型展示会落到未知分支
      type: 'solution',
      status: 'active'
    })
    await db.reviews.add({
      problemId: pid,
      dueDate: toISO(p.due),
      stage: 0,
      status: 'pending',
      result: null,
      createdAt: toISO(addDays(now, -7))
    })
  }

  // 一道待确认错因的题，用来走归因链路
  const pendingId = await db.problems.add({
    createdAt: now.getTime(),
    rawText: '解方程：2(x − 1) = 3x + 4',
    stem: '解方程：2(x − 1) = 3x + 4，求 x。',
    studentAnswer: 'x = 2',
    answer: 'x = −6',
    module: M.eq,
    knowledgePointId: null,
    type: 'solution',
    status: 'pending_confirm'
  })

  await db.attributions.add({
    problemId: pendingId,
    knowledgePointId: kpIds[0],
    causes: [
      { type: 'calc', label: '运算失误', reason: '去括号后移项方向弄反', knowledgePointId: kpIds[0] },
      { type: 'concept', label: '概念不清', reason: '等式两边同加减的规则没吃透', knowledgePointId: kpIds[0] }
    ],
    confirmed: false,
    confidence: 0.72
  })

  return true
}
