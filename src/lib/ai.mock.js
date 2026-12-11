/**
 * ai.js 的 mock 替身 —— 供 B（归因/复习）、C（档案/周报）并行开发。
 *
 * 用法：把 `import … from '../lib/ai.js'` 换成 `'../lib/ai.mock.js'`，签名零差异；
 * A 的真接口就位后换回即可。导出面与 ai.js 对齐（有契约对齐测试）。
 *
 * 场景切换（mock 独有）：
 *   setMockScenario('ok')      默认：印刷选择题，字段齐全
 *   setMockScenario('blurry')  模糊图：answer/module/kpCandidates 为 null，低 confidence
 *   setMockScenario('fail')    两次尝试均失败 → throw ERR.BAD_JSON（演练自动转手动）
 *   setMockScenario('nokey')   未配置 Key → throw ERR.INVALID_KEY（演练引导按钮）
 *   setMockScenario('timeout') 超时 → throw ERR.TIMEOUT
 *
 * 不发出任何网络请求；Key/端点存取走内存，不污染真实 localStorage。
 */

import { parseJSON as realParseJSON, normalizeIdentify as realNormalize, normalizeStruggle as realNormalizeStruggle, PROMPTS as REAL_PROMPTS } from './ai.js'

// 端点校验是纯函数（只看字符串，不发请求），mock 里没必要再写一份，直接转出去即可
export { validateEndpoint } from './ai.js'

export const DEFAULT_PROVIDER = {
  name: '智谱',
  endpoint: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  model: ''
}

export const DEFAULT_MODEL = 'glm-4v-flash'
export const REQUEST_TIMEOUT = 20000
export const MAX_RETRY = 1

export const ERR = {
  INVALID_KEY: 'invalid_key',
  QUOTA: 'quota',
  TIMEOUT: 'timeout',
  BAD_JSON: 'bad_json',
  NETWORK: 'network'
}

export const MODULES = [
  '有理数与运算',
  '一元一次方程（组）',
  '整式乘法与因式分解',
  '一次函数'
]

export const PROMPTS = {
  identify:
    '你是初中数学题目识别器。只输出 JSON：{stem, answer, module, knowledgePointCandidates, confidence}。' +
    '无法确定的字段填 null，禁止编造答案，禁止输出 JSON 以外的任何文字。',
  attribute:
    '你是错因分析器。只输出 JSON：{causes:[{type, reason, knowledgePoint}]}，causes 最多两项。' +
    '无法判断时返回空数组，禁止编造理由。',
  // 卡点解释的提示词与真实现共用一份，避免 mock 承诺的结构与线上不一致
  struggle: REAL_PROMPTS.struggle,
  weekly:
    '根据本周复习统计写一段三百字以内的评述与下周重点，不夸大效果，不给出提分承诺。'
}

// ---- mock 状态（内存，不落 localStorage） ----
let scenario = 'ok'
let memKey = 'mock-key'
let memEndpoint = DEFAULT_PROVIDER.endpoint
let memModel = DEFAULT_MODEL

export function setMockScenario(name) {
  if (!['ok', 'blurry', 'fail', 'nokey', 'timeout'].includes(name)) {
    throw new TypeError(`未知 mock 场景: ${name}`)
  }
  scenario = name
}

export function getMockScenario() {
  return scenario
}

export function getApiKey() {
  return scenario === 'nokey' ? '' : memKey
}
export function setApiKey(key) {
  memKey = key || 'mock-key'
}
export function getEndpoint() {
  return memEndpoint
}
export function setEndpoint(url) {
  memEndpoint = url || DEFAULT_PROVIDER.endpoint
}
export function getModel() {
  return memModel
}
export function setModel(model) {
  memModel = model || DEFAULT_MODEL
}

export const parseJSON = realParseJSON
export const normalizeIdentify = realNormalize

const MOCK_IDENTIFY_OK = {
  stem: '解方程：2(x - 3) = 4x + 2。',
  answer: 'x = -4',
  module: '一元一次方程（组）',
  knowledgePointCandidates: ['去括号解一元一次方程', '移项与合并同类项'],
  confidence: 0.93
}

const MOCK_IDENTIFY_BLURRY = {
  stem: '解方程：2(x - 3) = …（后半部分模糊无法辨认）',
  answer: null,
  module: null,
  knowledgePointCandidates: null,
  confidence: 0.25
}

const MOCK_ATTRIBUTE = {
  causes: [
    { type: 'concept', reason: '去括号时漏乘常数项', knowledgePoint: '去括号解一元一次方程' },
    // 必须用 CAUSE_TYPES 里真实存在的键：'careless' 不在白名单，会被 normalizeCauses 丢掉，
    // mock 就变成了"两个候选只回来一个"，演练不了真实链路
    { type: 'calc', reason: '移项未变号', knowledgePoint: '移项与合并同类项' }
  ]
}

const MOCK_STRUGGLE = {
  observation: '这个知识点你复习了 5 轮，其中答错 3 次、看答案 2 次，两次都是同一处卡住。',
  stuckAt: '符号与运算',
  drill: '解方程 -2(x - 3) = 8，做完先只检查"去括号后每一项的符号"这一件事。',
  retell: '合上书说一下：括号前是负号时，去掉括号后每一项为什么要变号？'
}

const MOCK_WEEKLY = {
  comment: '本周完成 12 次复习，正确率 67%。一元一次方程模块进步明显，整式乘法仍不稳定。',
  nextFocus: '下周优先巩固平方差公式与完全平方公式的辨析，每日队列保持 6 题上限。'
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function mockError(code, message) {
  const err = new Error(message)
  err.code = code
  err.attempts = MAX_RETRY + 1
  return err
}

/**
 * 与真 requestJSON 同签名。按 prompt 匹配返回 canned JSON；
 * fail/timeout/nokey 场景抛对应 ERR 码。模拟 300ms 时延供 loading 态联调。
 */
export async function requestJSON({ prompt, image } = {}) {
  await sleep(300)
  if (scenario === 'nokey' || !getApiKey()) {
    throw mockError(ERR.INVALID_KEY, '未配置 API Key（mock）')
  }
  if (scenario === 'timeout') throw mockError(ERR.TIMEOUT, '请求超过 20 秒未响应（mock）')
  if (scenario === 'fail') throw mockError(ERR.BAD_JSON, '模型未返回合法 JSON（mock，两次尝试均失败）')

  if (prompt === PROMPTS.identify) {
    return scenario === 'blurry' ? { ...MOCK_IDENTIFY_BLURRY } : { ...MOCK_IDENTIFY_OK }
  }
  if (prompt === PROMPTS.attribute) return JSON.parse(JSON.stringify(MOCK_ATTRIBUTE))
  // 卡点解释的 prompt 带着这名学生的记录，用前缀匹配
  if (typeof prompt === 'string' && prompt.startsWith(PROMPTS.struggle)) {
    return JSON.parse(JSON.stringify(MOCK_STRUGGLE))
  }
  if (prompt === PROMPTS.weekly) return JSON.parse(JSON.stringify(MOCK_WEEKLY))
  // 其他 prompt：回显结构，便于 B/C 自定义流程联调
  return { mock: true, prompt: String(prompt ?? ''), hasImage: !!image }
}

/**
 * 与真 identify 同契约：
 *   identify(image) → { stem, answer, module, kpCandidates, confidence } | throw ERR
 */
export async function identify(image, opts = {}) {
  if (typeof image !== 'string' || !image.startsWith('data:image/')) {
    throw new TypeError('identify(image): 需要图片 dataURL（先经 image.js 压缩）')
  }
  const raw = await requestJSON({ prompt: PROMPTS.identify, image, ...opts })
  return normalizeIdentify(raw)
}

/** 卡点解释的 mock：与真 explainStruggle 同签名，返回固定四字段 */
export const normalizeStruggle = realNormalizeStruggle

export async function explainStruggle(payload = {}, opts = {}) {
  const raw = await requestJSON({ prompt: PROMPTS.struggle, ...opts })
  return normalizeStruggle(raw)
}
