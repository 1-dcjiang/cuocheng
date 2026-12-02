/**
 * BYOK 客户端：Key 与端点都由使用者提供，请求从设备直连服务商。
 * 我们没有后端，也不中转请求。
 *
 * 三个环节只接受 JSON 输出：字段缺失填 null，不允许自由发挥。
 */

const KEY_STORAGE = 'cuocheng.apiKey'
const ENDPOINT_STORAGE = 'cuocheng.endpoint'

export const DEFAULT_PROVIDER = {
  name: '智谱',
  endpoint: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  model: ''
}

export const REQUEST_TIMEOUT = 20000
export const MAX_RETRY = 1

/** 可区分的失败类型：文案要分开，不要统一报"请求失败" */
export const ERR = {
  INVALID_KEY: 'invalid_key',
  QUOTA: 'quota',
  TIMEOUT: 'timeout',
  BAD_JSON: 'bad_json',
  NETWORK: 'network'
}

export function getApiKey() {
  return localStorage.getItem(KEY_STORAGE) || ''
}

export function setApiKey(key) {
  if (key) localStorage.setItem(KEY_STORAGE, key)
  else localStorage.removeItem(KEY_STORAGE)
}

export function getEndpoint() {
  return localStorage.getItem(ENDPOINT_STORAGE) || DEFAULT_PROVIDER.endpoint
}

export function setEndpoint(url) {
  if (url) localStorage.setItem(ENDPOINT_STORAGE, url)
  else localStorage.removeItem(ENDPOINT_STORAGE)
}

export const PROMPTS = {
  identify:
    '你是初中数学题目识别器。只输出 JSON：{stem, answer, module, knowledgePointCandidates, confidence}。' +
    '无法确定的字段填 null，禁止编造答案，禁止输出 JSON 以外的任何文字。',
  attribute:
    '你是错因分析器。只输出 JSON：{causes:[{type, reason, knowledgePoint}]}，causes 最多两项。' +
    '无法判断时返回空数组，禁止编造理由。',
  weekly:
    '根据本周复习统计写一段三百字以内的评述与下周重点，不夸大效果，不给出提分承诺。'
}

/**
 * 发起一次 JSON 请求。TODO: 接入具体服务商的请求格式、超时与重试。
 * 注意：走 Web 时受同源策略约束，只对接支持浏览器直连的服务商；
 * 走 Capacitor 原生 HTTP 时由原生层发出，不受 CORS 限制。
 */
export async function requestJSON({ prompt, image }) {
  throw new Error('not implemented')
}

/**
 * 把模型返回的文本解析成对象。解析失败抛 BAD_JSON，由调用方降级。
 */
export function parseJSON(text) {
  try {
    return JSON.parse(text.replace(/^```(?:json)?/, '').replace(/```$/, '').trim())
  } catch {
    const err = new Error('模型未返回合法 JSON')
    err.code = ERR.BAD_JSON
    throw err
  }
}
