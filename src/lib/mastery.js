/**
 * 掌握度：按最近表现算，不按"做过几次"算。
 * m = 0.6 · R · d + 0.2 · C + 0.2 · d,  d = e^(-t/14)
 *
 * R 近三次作答正确率，C 计划完成率，t 距上次复习天数。
 *
 * 衰减必须乘在"记忆项 R"上，而不是只挂在它自己的 0.2 上：只要 R=C=1，
 * 旧写法 m = 0.6 + 0.2 + 0.2d 恒 ≥ 0.8，放六十天也不会掉出"已掌握"，
 * 于是地图永远是绿的、周报永远不喊人复习。乘上去之后，
 * t=0 → 1.0，t=14 → ≈0.49，t=30 → ≈0.29，t=60 → ≈0.21，
 * 也就是"一个周期没碰就转黄，两个周期没碰就转红"。
 *
 * 权重与 14 天是工程先验，写在 meta 里可配置；二十人一周的样本不足以严格校准，
 * 只做方向性粗调。
 */

export const WEIGHTS = { recent: 0.6, completion: 0.2, decay: 0.2 }

export const DECAY_DAYS = 14

/** 分档阈值。注意：与前后测判定"薄弱知识点"的原始正确率阈值（<60%）是两个口径 */
export const BANDS = { weak: 0.4, solid: 0.7 }

/** 近 n 次作答的正确率；没有作答记录时按 0.5 起步，避免新知识点直接判红 */
export function recentAccuracy(attempts, size = 3) {
  const list = [...attempts]
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, size)
  if (!list.length) return 0.5
  return list.filter((a) => a.correct).length / list.length
}

export function calcMastery({ recentAccuracy = 0.5, completionRate = 0, daysSinceReview = 0 }) {
  const decay = Math.exp(-Math.max(0, daysSinceReview) / DECAY_DAYS)
  return (
    WEIGHTS.recent * recentAccuracy * decay +
    WEIGHTS.completion * completionRate +
    WEIGHTS.decay * decay
  )
}

/**
 * 由作答与排期完成情况推出新的掌握度。
 */
export function masteryFrom({ attempts, doneReviews, totalReviews, lastReviewAt, now = new Date() }) {
  const completionRate = totalReviews > 0 ? doneReviews / totalReviews : 0
  const daysSinceReview = lastReviewAt
    ? (new Date(now) - new Date(lastReviewAt)) / (1000 * 60 * 60 * 24)
    : 0
  return calcMastery({
    recentAccuracy: recentAccuracy(attempts),
    completionRate,
    daysSinceReview
  })
}

export function bandOf(mastery) {
  if (mastery < BANDS.weak) return 'weak'
  if (mastery < BANDS.solid) return 'consolidating'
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
 * 读取时的掌握度：用存下来的 R 与 C，按当前时间重算衰减。
 * 地图这类随时打开的页面必须用它，不能直接读库里那个数字——
 * 否则一个知识点放上一个月，颜色也不会变。
 */
export function masteryNow(kp, now = new Date()) {
  const parts = kp?.masteryParts
  if (!parts) return kp?.mastery ?? 0.5
  const days = kp.masteryAt ? (new Date(now) - new Date(kp.masteryAt)) / 86400000 : 0
  return calcMastery({
    recentAccuracy: parts.recent,
    completionRate: parts.completion,
    daysSinceReview: days
  })
}
