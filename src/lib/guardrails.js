/**
 * 过程护栏：把"怎么错的、哪一步没真懂"留下来，和"对/错"的结果分开存。
 *
 * 灵感来自 N.E.K.O 的记忆护栏插件（process_trace / remember_gap / stage_snapshot），
 * 但错程没有记忆内核，这里不做侧车，直接内建三件东西：
 *
 * - trace：一次复习里发生了什么（答错、看答案、升退档、走满四档、确认错因）
 * - gap：没真正掌握的证据（错因没确认、靠看答案过关、归因含糊、长期没复习）
 * - snapshot：知识点的掌握阶段变迁（weak / consolidating / solid），同阶段只留最新
 *
 * 与既有数据的边界：
 * - attempts 记结果（对不对），这里只记过程与缺口，不重复算分
 * - mastery 记当前数值，snapshot 记它什么时候跨了档，两者不互相写
 * - 只存 id 与短摘要，不复制题干、答案原话，导出时摘要投影不含原话
 */

export const RECORD_KINDS = ['trace', 'gap', 'snapshot']

export const ANCHOR_KINDS = ['problem', 'kp']

/** 存活期（天）。缺口是短期的，轨迹留一季，阶段快照是长期档案 */
export const DEFAULT_TTL_DAYS = { trace: 90, gap: 30, snapshot: null }

export const MAX_STEPS = 20
export const MAX_SUMMARY = 120
export const MAX_NOTE = 200
export const MAX_SOURCE = 160
export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 100

/** 轨迹步骤。列在这里的才认，模型或调用方给别的值直接丢弃，不猜 */
export const TRACE_STEPS = [
  { key: 'wrong', label: '答错' },
  { key: 'revealed', label: '看过答案' },
  { key: 'stale', label: '逾期太久' },
  { key: 'promoted', label: '升档' },
  { key: 'demoted', label: '退档' },
  { key: 'mastered', label: '走满四档' },
  { key: 'maintained', label: '保持复查' },
  { key: 'attributed', label: '确认错因' }
]

export const GAP_KINDS = [
  { key: 'unattributed', label: '错因没确认' },
  { key: 'revealed', label: '靠看答案过关' },
  { key: 'shallow', label: '归因含糊' },
  { key: 'stale', label: '长期没复习' }
]

export const STAGE_LABELS = { weak: '薄弱', consolidating: '巩固中', solid: '扎实' }

export function stepLabel(key) {
  return TRACE_STEPS.find((s) => s.key === key)?.label || '过程'
}

export function gapLabel(key) {
  return GAP_KINDS.find((s) => s.key === key)?.label || '缺口'
}

export function stageLabel(stage) {
  return STAGE_LABELS[stage] || '未定档'
}

export function isValidStep(key) {
  return TRACE_STEPS.some((s) => s.key === key)
}

export function isValidGap(key) {
  return GAP_KINDS.some((s) => s.key === key)
}

const toISO = (d) => new Date(d).toISOString()

function trimText(v, max) {
  if (typeof v !== 'string') return ''
  // 换行折叠成空格：这些字段只做摘要，不该带进整段原话
  return v.replace(/\s+/g, ' ').trim().slice(0, max)
}

function requireAnchor(anchorKind, anchorId) {
  if (!ANCHOR_KINDS.includes(anchorKind)) {
    throw new Error(`锚点类型不认：${anchorKind}`)
  }
  const id = Number(anchorId)
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error('锚点 id 必须是正整数')
  }
  return id
}

/** 锚点的索引键。一题一知识点都只是 id，没有第二个用户，所以作用域退化为本机库 */
export function anchorKeyOf(anchorKind, anchorId) {
  return `${anchorKind}:${requireAnchor(anchorKind, anchorId)}`
}

/** TTL 截止时间；days 为空表示不清理（阶段快照走这条路） */
export function expiresAtFrom(days, now = new Date()) {
  if (days == null) return null
  const n = Number(days)
  if (!Number.isFinite(n) || n < 0) throw new Error('TTL 必须是非负天数')
  return toISO(new Date(now).getTime() + n * 86400000)
}

export function isExpired(record, now = new Date()) {
  if (!record?.expiresAt) return false
  const t = new Date(record.expiresAt).getTime()
  if (Number.isNaN(t)) return true
  return t <= new Date(now).getTime()
}

/** 阶段快照的去重键：同一锚点的同一档只留最新一条 */
export function dedupeKeyOf(record) {
  if (record?.recordKind !== 'snapshot') return null
  return `${record.anchorKey}|${record.stage ?? ''}`
}

function baseFields({ anchorKind, anchorId, reviewId, knowledgePointId, now }) {
  const aid = requireAnchor(anchorKind, anchorId)
  return {
    anchorKind,
    anchorId: aid,
    anchorKey: `${anchorKind}:${aid}`,
    reviewId: Number.isInteger(Number(reviewId)) && Number(reviewId) > 0 ? Number(reviewId) : null,
    knowledgePointId:
      Number.isInteger(Number(knowledgePointId)) && Number(knowledgePointId) > 0
        ? Number(knowledgePointId)
        : null,
    resolvedAt: null,
    createdAt: toISO(now),
    expiresAt: null
  }
}

/** 一条过程轨迹。step 不合法直接报错，避免写进一堆认不出来的记录 */
export function buildTrace({
  anchorKind = 'problem',
  anchorId,
  reviewId = null,
  knowledgePointId = null,
  step,
  summary = '',
  emotion = '',
  now = new Date()
} = {}) {
  if (!isValidStep(step)) throw new Error(`未知的轨迹步骤：${step}`)
  const rec = {
    ...baseFields({ anchorKind, anchorId, reviewId, knowledgePointId, now }),
    recordKind: 'trace',
    step,
    summary: trimText(summary, MAX_SUMMARY),
    emotion: trimText(emotion, 16),
    expiresAt: expiresAtFrom(DEFAULT_TTL_DAYS.trace, now)
  }
  return rec
}

/** 一条缺口。source 只留一小段触发片段，够回想即可 */
export function buildGap({
  anchorKind = 'problem',
  anchorId,
  reviewId = null,
  knowledgePointId = null,
  gapKind = 'unattributed',
  note = '',
  source = '',
  ttlDays = DEFAULT_TTL_DAYS.gap,
  now = new Date()
} = {}) {
  if (!isValidGap(gapKind)) throw new Error(`未知的缺口类型：${gapKind}`)
  return {
    ...baseFields({ anchorKind, anchorId, reviewId, knowledgePointId, now }),
    recordKind: 'gap',
    gapKind,
    note: trimText(note, MAX_NOTE),
    source: trimText(source, MAX_SOURCE),
    expiresAt: expiresAtFrom(ttlDays, now)
  }
}

/** 阶段快照。metrics 只收数字，别把整张表塞进来 */
export function buildSnapshot({
  anchorKind = 'kp',
  anchorId,
  knowledgePointId = null,
  stage,
  summary = '',
  metrics = null,
  now = new Date()
} = {}) {
  const cleanStage = String(stage ?? '').trim()
  if (!STAGE_LABELS[cleanStage]) throw new Error(`未知的掌握阶段：${stage}`)
  return {
    ...baseFields({ anchorKind, anchorId, knowledgePointId, now }),
    recordKind: 'snapshot',
    stage: cleanStage,
    summary: trimText(summary, MAX_SUMMARY),
    metrics: sanitizeMetrics(metrics),
    expiresAt: expiresAtFrom(DEFAULT_TTL_DAYS.snapshot, now)
  }
}

function sanitizeMetrics(metrics) {
  if (!metrics || typeof metrics !== 'object') return null
  const out = {}
  for (const [k, v] of Object.entries(metrics)) {
    const n = Number(v)
    if (Number.isFinite(n)) out[String(k)] = Math.round(n * 1000) / 1000
  }
  return Object.keys(out).length ? out : null
}

/**
 * 摘要投影：默认不含 note / source 原话，只给"发生了什么"。
 * 导出与列表默认走这条，避免把学生原话顺手带到周报里。
 */
export function project(record, { full = false } = {}) {
  if (!record) return null
  const base = {
    id: record.id ?? null,
    anchorKind: record.anchorKind,
    anchorId: record.anchorId,
    recordKind: record.recordKind,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt ?? null,
    resolvedAt: record.resolvedAt ?? null
  }
  if (record.recordKind === 'trace') {
    base.step = record.step
    base.label = stepLabel(record.step)
    base.summary = record.summary || ''
    base.emotion = record.emotion || ''
  } else if (record.recordKind === 'gap') {
    base.gapKind = record.gapKind
    base.label = gapLabel(record.gapKind)
    base.note = record.note || ''
    if (full) base.source = record.source || ''
  } else if (record.recordKind === 'snapshot') {
    base.stage = record.stage
    base.label = stageLabel(record.stage)
    base.summary = record.summary || ''
    base.metrics = record.metrics || null
  }
  return base
}

/** 过滤 + 排序 + 分页。纯函数，服务层与测试共用一套口径 */
export function filterRecords(records, opts = {}) {
  const {
    anchorKind = null,
    anchorId = null,
    recordKind = null,
    stage = null,
    includeExpired = false,
    now = new Date(),
    limit = DEFAULT_LIMIT,
    offset = 0
  } = opts
  const key = anchorKind != null && anchorId != null ? anchorKeyOf(anchorKind, anchorId) : null
  const list = (Array.isArray(records) ? records : [])
    .filter((r) => r && RECORD_KINDS.includes(r.recordKind))
    .filter((r) => (key ? r.anchorKey === key : true))
    .filter((r) => (recordKind ? r.recordKind === recordKind : true))
    .filter((r) => (stage ? r.stage === stage : true))
    .filter((r) => (includeExpired ? true : !isExpired(r, now)))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt) || (b.id ?? 0) - (a.id ?? 0))
  const size = Math.min(Math.max(Number(limit) || DEFAULT_LIMIT, 1), MAX_LIMIT)
  const from = Math.max(Number(offset) || 0, 0)
  return { total: list.length, items: list.slice(from, from + size) }
}

/**
 * 一次作答该留下什么：轨迹 + 必要的缺口。只返回描述，不碰数据库，
 * 好在 Node 里单独测；真正的写入由 review-service 的事务负责。
 */
export function traceFromAnswer({
  correct,
  revealed = false,
  stale = false,
  mastered = false,
  maintenance = false,
  prevStageIndex = 0,
  stageIndex = 0
} = {}) {
  const steps = []
  // 保持复查答对是"续期"，不是又一次"走满四档"——
  // 每 30 天都记一条 mastered，时间线会变成一串重复的里程碑
  if (revealed) steps.push('revealed')
  else if (correct) steps.push(maintenance ? 'maintained' : mastered ? 'mastered' : 'promoted')
  else steps.push('wrong')
  if (stale) steps.push('stale')
  if (!revealed && !correct && stageIndex < prevStageIndex) steps.push('demoted')

  const gaps = []
  if (revealed) {
    gaps.push({
      gapKind: 'revealed',
      note: '看过答案后作答，做对也算没过',
      source: '作答时点开过答案'
    })
  } else if (!correct && stale) {
    gaps.push({
      gapKind: 'stale',
      note: '距上次复习太久，等于重新学一遍',
      source: '逾期超过 14 天'
    })
  } else if (!correct) {
    gaps.push({
      gapKind: 'unattributed',
      note: '答错但还没说清错在哪一步',
      source: '作答答错'
    })
  }
  return { steps, gaps }
}