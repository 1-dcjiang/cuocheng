/**
 * 给 AI 读的上下文包。
 *
 * 错程是给 AI 用的前端：界面是给人看的，AI 需要的是"这名学生现在是什么状态、
 * 哪个点反复磨了几轮、哪些缺口还没补"。这个模块把本地库整理成一份稳定的 JSON，
 * 供三种接入方式共用：
 *
 * 1. 页面内的 AI（同源脚本 / 嵌入式助手）走 window.cuocheng.context()
 * 2. 打包成 App 后由原生桥接取同一份结构
 * 3. 需要带走时直接序列化，格式带 schema 版本，方便以后加字段不破坏调用方
 *
 * 只读，不写库；默认不带题干原话，需要原话由调用方自己按 problemId 去取。
 */

import { db } from './db.js'
import { bandOf, masteryNow } from './mastery.js'
import { listOpenGaps } from './guardrail-service.js'
import { topStruggles } from './struggle-service.js'

export const CONTEXT_SCHEMA = 'cuocheng/ai-context@1'

const toISO = (d) => new Date(d).toISOString()

/**
 * 组装上下文。
 *
 * @param {{now?:Date, struggleLimit?:number, weakLimit?:number}} opts
 * @returns {Promise<{schema:string, generatedAt:string, moduleScope:string[],
 *   weakPoints:Array, struggles:Array, gaps:Array, policy:Array}>}
 */
export async function buildAiContext({ now = new Date(), struggleLimit = 3, weakLimit = 5 } = {}) {
  const [kps, struggles, problems] = await Promise.all([
    db.knowledgePoints.toArray(),
    topStruggles({ limit: struggleLimit, now }),
    db.problems.toArray()
  ])

  const weakPoints = kps
    .map((kp) => {
      const mastery = masteryNow(kp, now)
      return { id: kp.id, name: kp.name, module: kp.module || '未分类', mastery, band: bandOf(mastery) }
    })
    .filter((kp) => kp.band !== 'solid')
    .sort((a, b) => a.mastery - b.mastery)
    .slice(0, Math.max(1, Number(weakLimit) || 5))

  // 未消解的缺口：按题聚合，只给 id 和类型，不带触发原话
  const openByProblem = []
  for (const p of problems) {
    if (!p?.id) continue
    const gaps = await listOpenGaps({ anchorKind: 'problem', anchorId: p.id })
    if (!gaps.length) continue
    openByProblem.push({
      problemId: p.id,
      knowledgePointId: p.knowledgePointId ?? null,
      kinds: [...new Set(gaps.map((g) => g.gapKind))]
    })
  }

  const bandById = new Map(
    kps.map((kp) => [kp.id, { band: bandOf(masteryNow(kp, now)), name: kp.name }])
  )

  return {
    schema: CONTEXT_SCHEMA,
    generatedAt: toISO(now),
    moduleScope: ['有理数与运算', '一元一次方程（组）', '整式乘法与因式分解', '一次函数'],
    weakPoints,
    struggles: struggles.map((s) => ({
      knowledgePointId: s.knowledgePointId,
      name: s.name,
      stage: bandById.get(s.knowledgePointId)?.band ?? null,
      rounds: s.rounds,
      wrong: s.wrong,
      revealed: s.revealed,
      demotions: s.demotions,
      wrongStreak: s.wrongStreak,
      days: s.days,
      needsSeveralRounds: s.needsRounds,
      evidence: s.evidence
    })),
    gaps: openByProblem.slice(0, 20),
    policy: [
      '掌握度与排期由本地确定性公式计算，AI 不参与打分，也不得改写排期',
      '反复 ≥4 轮或退档 ≥1 次的点，先讲透再出新题，不要靠加量',
      '有未消解缺口时，先让学生自己说清错在哪一步，再给结论',
      '不承诺提分，不编造记录里没有的数据'
    ]
  }
}

/** 给调用方直接拿走的一串 JSON；带缩进，方便贴进对话或存文件 */
export async function exportAiContext(opts = {}) {
  return JSON.stringify(await buildAiContext(opts), null, 2)
}

/**
 * 页面内挂桥：window.cuocheng。
 * 只暴露只读入口，不提供写库方法——写操作必须走页面自己的流程（事务与校验都在服务层）。
 */
export function installAiBridge(target = typeof window !== 'undefined' ? window : null) {
  if (!target) return null
  const bridge = {
    schema: CONTEXT_SCHEMA,
    context: (opts) => buildAiContext(opts),
    struggles: (opts) => topStruggles(opts),
    exportJson: (opts) => exportAiContext(opts)
  }
  target.cuocheng = bridge
  return bridge
}