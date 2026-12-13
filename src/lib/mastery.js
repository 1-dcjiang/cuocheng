/**
 * 掌握度：按最近表现算，不按"做过几次"算。
 * m = 0.6 · R · p · d + 0.2 · C + 0.2 · d，d = e^(-t/35)
 *
 * R 近三次作答正确率，C 计划完成率，p 档位进度（走到第几档），t 已过复习期的天数。
 *
 * 三项各自的理由：
 * - 衰减乘在"记忆项 R"上，而不是只挂在它自己的 0.2 上：只要 R=C=1，
 *   旧写法 m = 0.6 + 0.2 + 0.2d 恒 ≥ 0.8，放六十天也不会掉出"已掌握"。
 * - p = (档位 + 1) / 4：不看档位的话，新题第 1 档（次日）答对一次就是 1.0，
 *   地图直接标"已掌握"，而走满四档才提示"记为已掌握"——两边自相矛盾。
 *   现在第 1 档满分只有 0.55，走到第三档（7 天）才是 0.85。
 * - t 从"该复习的那天"算起，不是从"上次复习那天"：τ=35 只决定忘了多快，
 *   到期之前不该扣分。否则保持复查的 30 天窗口里，第 16.5 天就跌破 0.7，
 *   地图开始催、周报开始喊，而今日队列里根本没有这道题（要等第 30 天）。
 *
 * τ=35 是照着排期定的，不是拍的：最长一档间隔 14 天，
 * 到期当天不扣分；逾期两周 d=0.67，逾期一个月 d=0.42，真的放生了才转红。
 * 权重与 τ 是工程先验；二十人一周的样本不足以严格校准，只做方向性粗调。
 */

export const WEIGHTS = { recent: 0.6, completion: 0.2, decay: 0.2 }

export const DECAY_DAYS = 35

/** 分档阈值。注意：与前后测判定"薄弱知识点"的原始正确率阈值（<60%）是两个口径 */
export const BANDS = { weak: 0.4, solid: 0.7 }

/** 档位进度：第 1 档 0.25，第 2 档 0.5，第 3 档 0.75，走满四档 1 */
export function stageProgressOf(stageIndex, stages = 4) {
  const n = Number(stages) > 0 ? Number(stages) : 4
  const i = Number.isFinite(stageIndex) ? Math.min(Math.max(0, Math.floor(stageIndex)), n - 1) : 0
  return (i + 1) / n
}

const clamp01 = (v) => Math.min(1, Math.max(0, v))

/** 近 n 次作答的正确率；没有作答记录时按 0.5 起步，避免新知识点直接判红 */
export function recentAccuracy(attempts, size = 3) {
  const list = [...attempts]
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, size)
  if (!list.length) return 0.5
  return list.filter((a) => a.correct).length / list.length
}

export function calcMastery({
  recentAccuracy = 0.5,
  completionRate = 0,
  daysSinceReview = 0,
  stageProgress = 1
}) {
  // 手改坏的档案会把 NaN 一路带到这里，NaN 落到分档里会变成"已掌握"。
  // 输入不合法就退回中性值，宁可显示得保守一点
  const r = Number.isFinite(recentAccuracy) ? clamp01(recentAccuracy) : 0.5
  const c = Number.isFinite(completionRate) ? clamp01(completionRate) : 0
  const p = Number.isFinite(stageProgress) ? clamp01(stageProgress) : 0
  const decay = Math.exp(-Math.max(0, Number(daysSinceReview) || 0) / DECAY_DAYS)
  return WEIGHTS.recent * r * p * decay + WEIGHTS.completion * c + WEIGHTS.decay * decay
}

/**
 * 由作答与排期完成情况推出新的掌握度。
 */
export function masteryFrom({
  attempts,
  doneReviews,
  totalReviews,
  lastReviewAt,
  stageIndex = 3,
  now = new Date()
}) {
  const completionRate = totalReviews > 0 ? doneReviews / totalReviews : 0
  const daysSinceReview = lastReviewAt
    ? (new Date(now) - new Date(lastReviewAt)) / (1000 * 60 * 60 * 24)
    : 0
  return calcMastery({
    recentAccuracy: recentAccuracy(attempts),
    completionRate,
    daysSinceReview,
    stageProgress: stageProgressOf(stageIndex)
  })
}

export function bandOf(mastery) {
  const m = Number(mastery)
  // 非数字按最保守的一档处理，别让坏数据被当成"已掌握"
  if (!Number.isFinite(m)) return 'weak'
  if (m < BANDS.weak) return 'weak'
  if (m < BANDS.solid) return 'consolidating'
  return 'solid'
}

/**
 * 读过一次没有：`masteryParts` 只在真正复习过之后才写入。
 * 没有它的知识点既不该算"掌握"，也不该被当成"薄弱"——
 * 它只是还没开始，硬塞进下周重点等于拿冷启动数据冒充诊断结论。
 */
export function isReviewed(kp) {
  return Boolean(kp?.masteryParts)
}

/**
 * 读取时的掌握度：用存下来的 R、C、p，按当前时间重算衰减。
 * 地图这类随时打开的页面必须用它，不能直接读库里那个数字——
 * 否则一个知识点放上一个月，颜色也不会变。
 *
 * graceDays：距下一次该复习还有几天。到期前不扣分（减掉这段），
 * 这样"保持复查 30 天后才该考"的知识点不会在窗口中途被标成待巩固。
 */
export function masteryNow(kp, now = new Date()) {
  const parts = kp?.masteryParts
  if (!parts) return kp?.mastery ?? 0.5
  const elapsed = kp.masteryAt ? (new Date(now) - new Date(kp.masteryAt)) / 86400000 : 0
  const grace = Number(parts.graceDays) > 0 ? Number(parts.graceDays) : 0
  return calcMastery({
    recentAccuracy: parts.recent,
    completionRate: parts.completion,
    stageProgress: parts.stageProgress ?? 1,
    daysSinceReview: Math.max(0, elapsed - grace)
  })
}
