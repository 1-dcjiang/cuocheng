/**
 * 录题入库：把确认后的题目写入 db.problems（表结构冻结，见 src/lib/db.js）。
 * buildProblemRecord 是纯函数，可在 Node 单测；saveProblem 默认用真 db，测试可注入。
 */
import { db } from '../../lib/db.js'

/** 题型选项（problems.type 索引字段） */
export const PROBLEM_TYPES = [
  { key: 'choice', label: '选择题' },
  { key: 'fill', label: '填空题' },
  { key: 'judge', label: '判断题' },
  { key: 'solution', label: '解答题' }
]

/**
 * 组装 problems 记录。字段与 db.js 索引对齐：
 * createdAt / module / knowledgePointId / type / status 为索引字段；
 * image 以 Blob 随记录存放（不索引）；knowledgePointId 入库时为 null，归因确认后由 B 回填。
 *
 * status 必须是 pending_confirm：状态机是
 * pending_identify → pending_confirm → active → mastered。
 * 写成 'new' 会让今日复习的待确认入口（只扫 pending_confirm）看不到这道题，
 * 录完永远进不了复习队列。
 *
 * @param {{stem:string, answer?:string|null, studentAnswer?:string|null, rawText?:string|null,
 *          module?:string|null, type?:string,
 *          imageBlob?:Blob|null, source?:'ai'|'manual', confidence?:number|null,
 *          kpCandidates?:string[]|null, captureMs?:number|null, now?:number}} input
 */
export function buildProblemRecord(input) {
  const {
    stem,
    answer = null,
    studentAnswer = null,
    rawText = null,
    module = null,
    type = 'choice',
    imageBlob = null,
    source = 'manual',
    confidence = null,
    kpCandidates = null,
    captureMs = null,
    now = Date.now()
  } = input || {}
  if (typeof stem !== 'string' || !stem.trim()) {
    throw new TypeError('题干不能为空')
  }
  if (!PROBLEM_TYPES.some((t) => t.key === type)) {
    throw new TypeError(`未知题型: ${type}`)
  }
  if (!['ai', 'manual'].includes(source)) {
    throw new TypeError(`未知来源: ${source}`)
  }
  const answerText = typeof answer === 'string' && answer.trim() ? answer.trim() : null
  // studentAnswer：学生原答案（详情页"我的答案"、归因 AI 输入都要它，V7 表 4）
  const studentAnswerText = typeof studentAnswer === 'string' && studentAnswer.trim() ? studentAnswer.trim() : null
  // rawText：识题返回的原始题干（人工编辑前），供追溯；手动录入为 null
  const rawTextVal = typeof rawText === 'string' && rawText.trim() ? rawText.trim() : null
  // captureMs：从拿到图片到入库的耗时（毫秒），试点指标"单题录入耗时"的来源
  const captureMsVal = typeof captureMs === 'number' && Number.isFinite(captureMs) && captureMs >= 0 ? Math.round(captureMs) : null
  return {
    createdAt: now,
    module: module ?? null,
    knowledgePointId: null,
    type,
    status: 'pending_confirm',
    stem: stem.trim(),
    answer: answerText,
    studentAnswer: studentAnswerText,
    rawText: rawTextVal,
    image: imageBlob ?? null,
    source,
    confidence: confidence ?? null,
    kpCandidates: kpCandidates ?? null,
    captureMs: captureMsVal
  }
}

/**
 * 写入 problems 表，返回含自增 id 的记录。
 * @param {object} input buildProblemRecord 的入参
 * @param {{problems:{add:Function}}} [database] 测试注入用，默认真 db
 */
export async function saveProblem(input, database = db) {
  const record = buildProblemRecord(input)
  const id = await database.problems.add(record)
  return { ...record, id }
}
