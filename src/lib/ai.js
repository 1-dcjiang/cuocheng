/**
 * BYOK 客户端：Key 与端点都由使用者提供，请求从设备直连服务商。
 * 我们没有后端，也不中转请求。
 *
 * 三个环节只接受 JSON 输出：字段缺失填 null，不允许自由发挥。
 *
 * A 模块实现版（12.2 契约）：
 *   identify(image) → { stem, answer, module, kpCandidates, confidence } | throw ERR
 * 既有导出（常量 / ERR / PROMPTS / Key 与端点存取 / requestJSON / parseJSON）全部保留，
 * B（归因）、C（周报）继续通过 requestJSON({ prompt, image? }) 复用超时与重试。
 */

import { getRuntimeFetch } from './native-http.js'

const KEY_STORAGE = 'cuocheng.apiKey'
const ENDPOINT_STORAGE = 'cuocheng.endpoint'
const MODEL_STORAGE = 'cuocheng.model'

export const DEFAULT_PROVIDER = {
  name: '智谱',
  endpoint: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  model: ''
}

/** 默认视觉模型：与智谱默认端点配套的免费视觉模型 */
export const DEFAULT_MODEL = 'glm-4v-flash'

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

/** 四个冻结模块名（本期范围：七上至八上代数）。识别结果不在白名单内一律 null。 */
export const MODULES = [
  '有理数与运算',
  '一元一次方程（组）',
  '整式乘法与因式分解',
  '一次函数'
]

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

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1', '[::1]']

/**
 * 端点校验：Key 会以 Bearer 头发往这个地址，必须是 https。
 * 只对本机调试地址放行 http——拼错的域名或被钓鱼的端点会把 Key 明文送出去。
 * @param {string} url 空串表示用默认端点
 * @returns {{ok:boolean, message:string}}
 */
export function validateEndpoint(url) {
  const text = String(url ?? '').trim()
  if (!text) return { ok: true, message: '' }
  let u
  try {
    u = new URL(text)
  } catch {
    return { ok: false, message: '端点不是完整网址，需要形如 https://…/chat/completions' }
  }
  if (u.protocol === 'https:') return { ok: true, message: '' }
  if (u.protocol === 'http:' && LOCAL_HOSTS.includes(u.hostname)) return { ok: true, message: '' }
  return { ok: false, message: '端点必须是 https（仅本机调试允许 http://localhost）' }
}


export function getModel() {
  return localStorage.getItem(MODEL_STORAGE) || DEFAULT_MODEL
}

export function setModel(model) {
  if (model) localStorage.setItem(MODEL_STORAGE, model)
  else localStorage.removeItem(MODEL_STORAGE)
}

export const PROMPTS = {
  identify:
    '你是初中数学题目识别器。只输出 JSON：{stem, answer, module, knowledgePointCandidates, confidence}。' +
    '无法确定的字段填 null，禁止编造答案，禁止输出 JSON 以外的任何文字。' +
    `module 只能取：${MODULES.join('、')}；图中没有印刷答案时 answer 必须为 null。` +
    'confidence 为 0 到 1 的小数，表示对题干识别的把握；图片模糊看不清时如实给低值。',
  attribute:
    '你是错因分析器。只输出 JSON：{causes:[{type, reason, knowledgePoint}]}，causes 最多两项。' +
    '无法判断时返回空数组，禁止编造理由。',
  struggle:
    '你是初中数学复习教练，正在看一个学生同一处的复习记录。只输出 JSON：' +
    '{observation, stuckAt, drill, retell}。' +
    'observation：用一句话说清他在这处反复了几轮、卡在哪种表现（答错 / 看答案 / 退档 / 放太久忘了），只陈述记录里有的，不要推测。' +
    'stuckAt：指出最可能卡住的环节，只能是"概念""符号与运算""步骤顺序""审题""调用条件"之一。' +
    'drill：给一道三分钟内能做完的具体小练，写清题面和检查点。' +
    'retell：让他合上书用自己的话复述的一句提问，要具体到这一步，不要"再复习一遍"这类空话。' +
    '不许承诺提分，不许编造记录里没有的数据，禁止输出 JSON 以外的任何文字。',
  weekly:
    '根据本周复习统计写一段三百字以内的评述与下周重点，不夸大效果，不给出提分承诺。'
}

/** 带错误码的 Error；code ∈ ERR，UI 按码分文案 */
function makeError(code, message, extra = {}) {
  const err = new Error(message)
  err.code = code
  Object.assign(err, extra)
  return err
}

/** HTTP 状态 → 错误码与是否可重试 */
function classifyStatus(status, bodyText) {
  const snippet = String(bodyText || '').slice(0, 200)
  // 401/403 的响应体常把 Key 的前后几位回显出来，这段字会原样出现在界面上。
  // 认不出 Key 就够了，不把服务商的原话搬到屏幕上
  if (status === 401 || status === 403) {
    return { code: ERR.INVALID_KEY, retryable: false, message: `Key 无效或无权限（HTTP ${status}），请到「档案」页重新填一次` }
  }
  if (status === 402) {
    return { code: ERR.QUOTA, retryable: false, message: `账户余额或配额不足（HTTP 402）${snippet ? '：' + snippet : ''}` }
  }
  if (status === 429) {
    return { code: ERR.QUOTA, retryable: true, message: '请求过于频繁或配额受限（HTTP 429），稍后重试' }
  }
  if (status >= 500) {
    return { code: ERR.NETWORK, retryable: true, message: `服务商暂时不可用（HTTP ${status}）` }
  }
  return { code: ERR.NETWORK, retryable: false, message: `请求被拒绝（HTTP ${status}）${snippet ? '：' + snippet : ''}` }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 发起一次 JSON 请求：20s 超时（AbortController），失败重试一次（共最多两次尝试）。
 * 可重试：网络错误 / 超时 / 5xx / 429 / BAD_JSON；不重试：401/403/402/其他 4xx / 未配置 Key。
 *
 * 通道：浏览器走 fetch，受同源策略约束，只对接支持浏览器直连的服务商；
 * Capacitor App 内自动改走原生 HTTP（native-http.js），不受 CORS 限制——
 * 智谱的预检不放行 WebView 源，不接原生通道时手机上识题必然报"网络请求失败"。
 *
 * @param {{prompt:string, image?:string, model?:string,
 *          fetchImpl?:Function, timeoutMs?:number, retryDelayMs?:number,
 *          validate?:Function}} args
 *   image 为 JPEG dataURL；validate(obj) 返回 false 时按 BAD_JSON 处理（可重试）。
 * @returns {Promise<object>} 解析后的 JSON 对象
 */
export async function requestJSON({ prompt, image, model, fetchImpl, timeoutMs, retryDelayMs, validate } = {}) {
  const apiKey = getApiKey()
  if (!apiKey) {
    throw makeError(ERR.INVALID_KEY, '未配置 API Key：请先在档案页或录题页引导中填写 Key 与端点')
  }
  const endpoint = getEndpoint()
  // 端点不只在"保存时"校验：localStorage 可能被旧版本、手改或迁移脚本写脏，
  // 真发请求前再卡一次，免得把 Bearer Key 明文 POST 到 http 或拼错的域名上
  const endpointCheck = validateEndpoint(endpoint)
  if (!endpointCheck.ok) {
    throw makeError(
      ERR.NETWORK,
      `端点配置不合法：${endpointCheck.message}。请到「档案」页重新填写端点`
    )
  }
  // App 内走原生 HTTP（绕开 WebView 跨域限制），浏览器走原生 fetch；见 native-http.js
  const doFetch = fetchImpl || getRuntimeFetch()
  if (typeof doFetch !== 'function') {
    throw makeError(ERR.NETWORK, '当前环境不支持 fetch')
  }
  const limit = timeoutMs ?? REQUEST_TIMEOUT
  const delay = retryDelayMs ?? 400
  const attempts = MAX_RETRY + 1

  const content = image
    ? [
        { type: 'text', text: '请按系统指令处理这张题目图片，只输出 JSON。' },
        { type: 'image_url', image_url: { url: image } }
      ]
    : '请按系统指令输出。'
  const body = JSON.stringify({
    model: model || getModel(),
    messages: [
      { role: 'system', content: prompt },
      { role: 'user', content }
    ],
    temperature: 0
  })

  let lastErr = null
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), limit)
    try {
      return await attemptOnce({ doFetch, endpoint, apiKey, body, limit, controller, validate })
    } catch (e) {
      lastErr = e
      if (!e.retryable || attempt === attempts) break
      await sleep(delay)
    } finally {
      // 计时器要覆盖到"响应体读完"为止：只护住请求头的话，
      // 服务端发完头就不再吐字（尤其浏览器下的长响应），页面会一直停在"识别中..."
      clearTimeout(timer)
    }
  }
  lastErr.attempts = attempts
  throw lastErr
}

/**
 * 一次完整尝试：发请求 → 判状态码 → 读完响应体 → 解析 JSON → 可选校验。
 * 全程共用同一个 AbortController，所以超时能打断任何一段；
 * 抛出的错误一律带 retryable，重试策略由调用方统一决定。
 */
async function attemptOnce({ doFetch, endpoint, apiKey, body, limit, controller, validate }) {
  const seconds = Math.round(limit / 1000)
  const timeoutError = () =>
    makeError(ERR.TIMEOUT, `请求超过 ${seconds} 秒未完成（连接、传输或等待模型回复超时）`, {
      retryable: true
    })

  let res
  try {
    res = await doFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body,
      signal: controller.signal,
      // 原生通道不认 signal，靠这个数值设连接/读取超时（见 native-http.js）
      timeoutMs: limit
    })
  } catch (e) {
    if (controller.signal.aborted || e?.name === 'TimeoutError') throw timeoutError()
    throw makeError(ERR.NETWORK, '网络请求失败：请检查网络连接或服务商端点', {
      retryable: true,
      cause: e
    })
  }

  if (!res.ok) {
    let text = ''
    try {
      text = await res.text()
    } catch {
      if (controller.signal.aborted) throw timeoutError()
    }
    const c = classifyStatus(res.status, text)
    throw makeError(c.code, c.message, { status: res.status, retryable: c.retryable })
  }

  let data
  try {
    data = await res.json()
  } catch (e) {
    if (controller.signal.aborted || e?.name === 'AbortError') throw timeoutError()
    throw makeError(ERR.BAD_JSON, '模型返回内容读取失败（响应体不完整）', {
      retryable: true,
      cause: e
    })
  }

  let text = data?.choices?.[0]?.message?.content
  if (Array.isArray(text)) text = text.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('')
  if (typeof text !== 'string' || !text.trim()) {
    throw makeError(ERR.BAD_JSON, '模型未返回内容', { retryable: true })
  }
  let obj
  try {
    obj = parseJSON(text)
  } catch (e) {
    throw makeError(ERR.BAD_JSON, e?.message || '模型未返回合法 JSON', { retryable: true, cause: e })
  }
  if (validate && !validate(obj)) {
    throw makeError(ERR.BAD_JSON, '模型返回缺少必要字段（可能图片模糊无法识别）', {
      retryable: true
    })
  }
  return obj
}

/**
 * 把模型返回的文本解析成对象。解析失败抛 BAD_JSON，由调用方降级。
 * 容错：整体 JSON / ```json 围栏 / 前后夹杂说明文字时取第一个配平的花括号块。
 */
export function parseJSON(text) {
  const bad = () => {
    const err = new Error('模型未返回合法 JSON')
    err.code = ERR.BAD_JSON
    return err
  }
  if (typeof text !== 'string') throw bad()
  let s = text.trim()
  // 去掉围栏（允许 ```json 与 ``` 之间有换行）
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(s)
  if (fence) s = fence[1].trim()
  try {
    return JSON.parse(s)
  } catch { /* 继续尝试提取 */ }
  // 从第一个 { 起做字符串感知的括号配平
  const start = s.indexOf('{')
  if (start >= 0) {
    let depth = 0
    let inStr = false
    let esc = false
    for (let i = start; i < s.length; i++) {
      const ch = s[i]
      if (inStr) {
        if (esc) esc = false
        else if (ch === '\\') esc = true
        else if (ch === '"') inStr = false
        continue
      }
      if (ch === '"') inStr = true
      else if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          try {
            return JSON.parse(s.slice(start, i + 1))
          } catch {
            throw bad()
          }
        }
      }
    }
  }
  throw bad()
}

/**
 * 识别结果规范化：五字段恒在，缺字段/非法值一律 null，绝不补造。
 * 兼容模型输出 knowledgePointCandidates 或 kpCandidates 两种键名。
 * @param {object} raw parseJSON 的产物
 * @returns {{stem:string|null, answer:string|null, module:string|null, kpCandidates:string[]|null, confidence:number|null}}
 */
export function normalizeIdentify(raw) {
  const o = raw && typeof raw === 'object' ? raw : {}
  const stem = typeof o.stem === 'string' && o.stem.trim() ? o.stem.trim() : null

  let answer = null
  if (typeof o.answer === 'string' && o.answer.trim()) answer = o.answer.trim()
  else if (typeof o.answer === 'number' && Number.isFinite(o.answer)) answer = String(o.answer)

  const module = MODULES.includes(o.module) ? o.module : null

  const rawKp = Array.isArray(o.knowledgePointCandidates) ? o.knowledgePointCandidates
    : Array.isArray(o.kpCandidates) ? o.kpCandidates : null
  let kpCandidates = null
  if (rawKp) {
    const list = [...new Set(rawKp.filter((k) => typeof k === 'string' && k.trim()).map((k) => k.trim()))].slice(0, 5)
    if (list.length) kpCandidates = list
  }

  let confidence = null
  if (typeof o.confidence === 'number' && Number.isFinite(o.confidence)) {
    confidence = Math.min(1, Math.max(0, o.confidence))
  }

  return { stem, answer, module, kpCandidates, confidence }
}

/**
 * 识题（冻结契约）：image 为 JPEG dataURL（长边 ≤1280、质量 0.8）。
 * 内部走 requestJSON：20s 超时、失败重试一次；两次均失败抛最后一次错误（err.code ∈ ERR）。
 * stem 为空的"合法 JSON"视为识别失败（BAD_JSON，可重试）——模糊图由此平滑降级。
 *
 * @param {string} image
 * @param {{fetchImpl?:Function, timeoutMs?:number, retryDelayMs?:number, model?:string}} [opts] 测试/调参注入
 * @returns {Promise<{stem:string|null, answer:string|null, module:string|null, kpCandidates:string[]|null, confidence:number|null}>}
 */
export async function identify(image, opts = {}) {
  if (typeof image !== 'string' || !image.startsWith('data:image/')) {
    throw new TypeError('identify(image): 需要图片 dataURL（先经 image.js 压缩）')
  }
  const raw = await requestJSON({
    prompt: PROMPTS.identify,
    image,
    validate: (o) => !!o && typeof o.stem === 'string' && !!o.stem.trim(),
    ...opts
  })
  return normalizeIdentify(raw)
}

/**
 * 让 AI 指出"这处为什么磨了好几轮"。
 *
 * 输入只放记录里已有的证据（轮数、错几次、看答案几次、退档几次），
 * 模型只做解释与出小练，不重新判定掌握度——掌握度由本地公式算，模型不参与。
 *
 * @param {{pointName?:string, evidence?:string, context?:string, recentWrong?:string[]}} payload
 * @param {{fetchImpl?:Function, timeoutMs?:number, retryDelayMs?:number, model?:string}} [opts]
 * @returns {Promise<{observation:string|null, stuckAt:string|null, drill:string|null, retell:string|null}>}
 */
export async function explainStruggle(payload = {}, opts = {}) {
  const { pointName = '', evidence = '', context = '', recentWrong = [] } = payload
  const user = [
    `知识点：${pointName || '未命名'}`,
    context ? `数据：${context}` : '',
    evidence ? `反复的证据：${evidence}` : '',
    recentWrong.length ? `最近答错的题：${recentWrong.slice(0, 3).join(' / ')}` : ''
  ]
    .filter(Boolean)
    .join('\n')
  const raw = await requestJSON({
    ...opts,
    // 系统指令 + 这名学生的记录合成一条 prompt 发出去；
    // 不把学生数据写进 PROMPTS 常量，免得被别处复用
    prompt: `${PROMPTS.struggle}\n\n【这名学生的记录】\n${user}`,
    validate: (o) => !!o && typeof o === 'object' && typeof o.observation === 'string' && !!o.observation.trim()
  })
  return normalizeStruggle(raw)
}

const STUCK_AT = ['概念', '符号与运算', '步骤顺序', '审题', '调用条件']

/** 归一化：四个字段恒在，缺就给 null，不替模型补话 */
export function normalizeStruggle(raw) {
  const o = raw && typeof raw === 'object' ? raw : {}
  const str = (v, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
  const stuck = typeof o.stuckAt === 'string' ? o.stuckAt.trim() : ''
  return {
    observation: str(o.observation, 200),
    stuckAt: STUCK_AT.find((s) => stuck.includes(s)) || null,
    drill: str(o.drill, 300),
    retell: str(o.retell, 160)
  }
}
