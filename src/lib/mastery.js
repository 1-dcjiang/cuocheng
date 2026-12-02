/**
 * 掌握度：按最近表现算，不按"做过几次"算。
 * m = 0.6 · R + 0.2 · C + 0.2 · e^(-t/14)
 *
 * R 近三次作答正确率，C 计划完成率，t 距上次复习天数。
 * 权重与 14 天是工程先验，写在 meta 里可配置；二十人一周的样本不足以严格校准，
 * 只做方向性粗调。
 */

export const WEIGHTS = { recent: 0.6, completion: 0.2, decay: 0.2 }

export const DECAY_DAYS = 14

/** 分档阈值。注意：与前后测判定"薄弱知识点"的原始正确率阈值（<60%）是两个口径 */
export const BANDS = { weak: 0.4, solid: 0.7 }

export function calcMastery({ recentAccuracy, completionRate, daysSinceReview }) {
  const decay = Math.exp(-daysSinceReview / DECAY_DAYS)
  return (
    WEIGHTS.recent * recentAccuracy +
    WEIGHTS.completion * completionRate +
    WEIGHTS.decay * decay
  )
}

export function bandOf(mastery) {
  if (mastery < BANDS.weak) return 'weak'
  if (mastery < BANDS.solid) return 'consolidating'
  return 'solid'
}
