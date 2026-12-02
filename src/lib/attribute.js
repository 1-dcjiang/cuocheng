/**
 * 归因：AI 只给候选，学生确认才入库。
 * 确认这个动作本身就是学习——它迫使学生回想当时为什么错。
 */

export const CAUSE_TYPES = [
  { key: 'concept', label: '概念不清' },
  { key: 'formula', label: '公式记错' },
  { key: 'calc', label: '运算失误' },
  { key: 'reading', label: '审题偏差' },
  { key: 'method', label: '思路缺失' }
]

export const MAX_CANDIDATES = 2

export function causeLabel(key) {
  return CAUSE_TYPES.find((t) => t.key === key)?.label || '未归类'
}

export function isValidCause(key) {
  return CAUSE_TYPES.some((t) => t.key === key)
}

/**
 * 合并模型输出与本地兜底，保证最多两个、类型合法、不重复。
 * 模型给了不认识的类型就直接丢弃，不猜。
 */
export function normalizeCauses(raw) {
  const list = Array.isArray(raw) ? raw : []
  const out = []
  for (const item of list) {
    if (!item || !isValidCause(item.type)) continue
    if (out.some((c) => c.type === item.type)) continue
    out.push({
      type: item.type,
      label: causeLabel(item.type),
      reason: typeof item.reason === 'string' ? item.reason.slice(0, 60) : '',
      knowledgePointId: item.knowledgePointId ?? null
    })
    if (out.length >= MAX_CANDIDATES) break
  }
  return out
}

/**
 * 降级路径：模型不可用时，学生从五类里自选。
 */
export function fallbackCauses() {
  return CAUSE_TYPES.map((t) => ({ type: t.key, label: t.label, reason: '' }))
}

export function summarize(causes) {
  if (!causes?.length) return '未归因'
  return causes.map((c) => c.label).join(' + ')
}
