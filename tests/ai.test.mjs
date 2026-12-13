import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_PROVIDER,
  DEFAULT_MODEL,
  REQUEST_TIMEOUT,
  MAX_RETRY,
  ERR,
  MODULES,
  PROMPTS,
  getApiKey,
  setApiKey,
  getEndpoint,
  setEndpoint,
  validateEndpoint,
  getModel,
  setModel,
  parseJSON,
  normalizeIdentify,
  requestJSON,
  identify
} from '../src/lib/ai.js'

// ---- Node 环境下的 localStorage 垫片 ----
const store = new Map()
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k)
}

const IMG = 'data:image/jpeg;base64,/9j/mock'

function okResponse(content, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({ choices: [{ message: { content } }] }),
    text: async () => content
  }
}

beforeEach(() => {
  store.clear()
  setApiKey('test-key')
})

test('冻结常量不变：超时 20s、重试 1 次、五类错误码、四模块', () => {
  assert.equal(REQUEST_TIMEOUT, 20000)
  assert.equal(MAX_RETRY, 1)
  assert.deepEqual(ERR, {
    INVALID_KEY: 'invalid_key',
    QUOTA: 'quota',
    TIMEOUT: 'timeout',
    BAD_JSON: 'bad_json',
    NETWORK: 'network'
  })
  assert.deepEqual(MODULES, ['有理数与运算', '一元一次方程（组）', '整式乘法与因式分解', '一次函数'])
  assert.equal(DEFAULT_PROVIDER.endpoint, 'https://open.bigmodel.cn/api/paas/v4/chat/completions')
})

test('Key/端点/模型存取：默认值与清空回退', () => {
  store.clear()
  assert.equal(getApiKey(), '')
  assert.equal(getEndpoint(), DEFAULT_PROVIDER.endpoint)
  assert.equal(getModel(), DEFAULT_MODEL)
  setApiKey('k1'); setEndpoint('https://example.com/v1/chat/completions'); setModel('m1')
  assert.equal(getApiKey(), 'k1')
  assert.equal(getEndpoint(), 'https://example.com/v1/chat/completions')
  assert.equal(getModel(), 'm1')
  setApiKey(''); setEndpoint(''); setModel('')
  assert.equal(getApiKey(), '')
  assert.equal(getEndpoint(), DEFAULT_PROVIDER.endpoint)
  assert.equal(getModel(), DEFAULT_MODEL)
})

test('parseJSON：纯 JSON / 围栏 / 前后夹杂 prose / 字符串内花括号', () => {
  assert.deepEqual(parseJSON('{"a":1}'), { a: 1 })
  assert.deepEqual(parseJSON('```json\n{"a":1}\n```'), { a: 1 })
  assert.deepEqual(parseJSON('好的，结果如下：\n{"a":"x{y}"}\n以上。'), { a: 'x{y}' })
})

test('parseJSON：非法输入抛 BAD_JSON', () => {
  for (const bad of ['不是 JSON', '{broken', '', null, 42]) {
    assert.throws(() => parseJSON(bad), (e) => e.code === ERR.BAD_JSON)
  }
})

test('normalizeIdentify：完整结果映射 knowledgePointCandidates → kpCandidates', () => {
  const r = normalizeIdentify({
    stem: ' 解方程 2x=4 ',
    answer: ' x=2 ',
    module: '一元一次方程（组）',
    knowledgePointCandidates: ['移项', '移项', '系数化为1', '', 3, 'a', 'b', 'c', 'd', 'e', 'f'],
    confidence: 0.9
  })
  assert.equal(r.stem, '解方程 2x=4')
  assert.equal(r.answer, 'x=2')
  assert.equal(r.module, '一元一次方程（组）')
  assert.deepEqual(r.kpCandidates, ['移项', '系数化为1', 'a', 'b', 'c']) // 去重去空、≤5
  assert.equal(r.confidence, 0.9)
})

test('normalizeIdentify：缺字段一律 null，绝不补造；module 白名单外为 null', () => {
  const r = normalizeIdentify({ stem: '题干', module: '几何' })
  assert.deepEqual(r, { stem: '题干', answer: null, module: null, kpCandidates: null, confidence: null })
  assert.deepEqual(normalizeIdentify(null), { stem: null, answer: null, module: null, kpCandidates: null, confidence: null })
  assert.deepEqual(normalizeIdentify({}), { stem: null, answer: null, module: null, kpCandidates: null, confidence: null })
})

test('normalizeIdentify：confidence 夹到 [0,1]；数字答案转字符串；kpCandidates 键名兼容', () => {
  assert.equal(normalizeIdentify({ confidence: 1.7 }).confidence, 1)
  assert.equal(normalizeIdentify({ confidence: -0.2 }).confidence, 0)
  assert.equal(normalizeIdentify({ confidence: 'high' }).confidence, null)
  assert.equal(normalizeIdentify({ answer: 42 }).answer, '42')
  assert.deepEqual(normalizeIdentify({ kpCandidates: ['x'] }).kpCandidates, ['x'])
  assert.equal(normalizeIdentify({ knowledgePointCandidates: 'not-array' }).kpCandidates, null)
})

test('identify：非 dataURL 输入抛 TypeError', async () => {
  await assert.rejects(() => identify('not-an-image'), TypeError)
  await assert.rejects(() => identify(null), TypeError)
})

test('requestJSON：未配置 Key → INVALID_KEY，且不发起请求', async () => {
  setApiKey('')
  let calls = 0
  await assert.rejects(
    () => requestJSON({ prompt: 'p', fetchImpl: async () => { calls++; return okResponse('{}') } }),
    (e) => e.code === ERR.INVALID_KEY
  )
  assert.equal(calls, 0)
})

test('requestJSON：首发成功；请求体含模型/系统指令/图片，Bearer 头正确', async () => {
  let seen = null
  const fetchImpl = async (url, init) => {
    seen = { url, init }
    return okResponse('{"ok":true}')
  }
  const r = await requestJSON({ prompt: PROMPTS.identify, image: IMG, fetchImpl })
  assert.deepEqual(r, { ok: true })
  assert.equal(seen.url, DEFAULT_PROVIDER.endpoint)
  assert.equal(seen.init.headers.Authorization, 'Bearer test-key')
  const body = JSON.parse(seen.init.body)
  assert.equal(body.model, DEFAULT_MODEL)
  assert.equal(body.messages[0].content, PROMPTS.identify)
  assert.equal(body.messages[1].content[1].image_url.url, IMG)
  assert.equal(body.temperature, 0)
})

test('requestJSON：网络失败一次 → 重试成功（共两次尝试）', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls++
    if (calls === 1) throw new Error('connection reset')
    return okResponse('{"ok":true}')
  }
  const r = await requestJSON({ prompt: 'p', fetchImpl, retryDelayMs: 1 })
  assert.deepEqual(r, { ok: true })
  assert.equal(calls, 2)
})

test('requestJSON：两次均超时 → 抛 TIMEOUT，attempts=2', async () => {
  let calls = 0
  const fetchImpl = (url, { signal }) => {
    calls++
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')))
    })
  }
  await assert.rejects(
    () => requestJSON({ prompt: 'p', fetchImpl, timeoutMs: 30, retryDelayMs: 1 }),
    (e) => e.code === ERR.TIMEOUT && e.attempts === 2
  )
  assert.equal(calls, 2)
})

test('requestJSON：响应头已到、响应体卡住 → 同样按超时收口，不会一直"识别中"', async () => {
  let calls = 0
  const fetchImpl = async (url, { signal }) => {
    calls++
    return {
      ok: true,
      status: 200,
      text: async () => '',
      json: () =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          )
        })
    }
  }
  await assert.rejects(
    () => requestJSON({ prompt: 'p', fetchImpl, timeoutMs: 30, retryDelayMs: 1 }),
    (e) => e.code === ERR.TIMEOUT && e.attempts === 2
  )
  assert.equal(calls, 2)
})

test('requestJSON：库里的端点不是 https（也不是本机）→ 拒绝发请求，Key 不外送', async () => {
  setEndpoint('http://example.com/v1/chat/completions')
  let calls = 0
  await assert.rejects(
    () =>
      requestJSON({
        prompt: 'p',
        fetchImpl: async () => {
          calls++
          return okResponse('{}')
        }
      }),
    (e) => e.code === ERR.NETWORK && /端点配置不合法/.test(e.message)
  )
  assert.equal(calls, 0, '不合法端点上一个请求都不该发')
})

test('validateEndpoint：https 放行，仅本机允许 http，其余一律拒绝', () => {
  assert.equal(validateEndpoint('https://open.bigmodel.cn/api/paas/v4/chat/completions').ok, true)
  assert.equal(validateEndpoint('http://localhost:8787/v1/chat/completions').ok, true)
  assert.equal(validateEndpoint('http://127.0.0.1:8787/v1/chat/completions').ok, true)
  // 空值代表"用默认端点"，不算错误
  assert.equal(validateEndpoint('').ok, true)
  assert.equal(validateEndpoint(null).ok, true)

  // 关键：把 localhost 塞进域名里不能骗过检查（否则 http 明文就能把 Key 送出去）
  assert.equal(validateEndpoint('http://localhost.evil.com/v1/chat/completions').ok, false)
  assert.equal(validateEndpoint('http://example.com/v1/chat/completions').ok, false)
  assert.equal(validateEndpoint('javascript:alert(1)').ok, false)
  assert.equal(validateEndpoint('not-a-url').ok, false)
  assert.match(validateEndpoint('http://example.com/x').message, /https/)
})

test('requestJSON：401 → INVALID_KEY 且不重试', async () => {
  let calls = 0
  const fetchImpl = async () => { calls++; return okResponse('unauthorized', 401) }
  await assert.rejects(
    () => requestJSON({ prompt: 'p', fetchImpl, retryDelayMs: 1 }),
    (e) => e.code === ERR.INVALID_KEY && e.status === 401
  )
  assert.equal(calls, 1)
})

test('requestJSON：402 → QUOTA 不重试；429 → QUOTA 重试一次', async () => {
  let calls = 0
  const fetchImpl = async () => { calls++; return okResponse('no balance', 402) }
  await assert.rejects(
    () => requestJSON({ prompt: 'p', fetchImpl, retryDelayMs: 1 }),
    (e) => e.code === ERR.QUOTA
  )
  assert.equal(calls, 1)

  calls = 0
  const fetch429 = async () => { calls++; return okResponse('rate limit', 429) }
  await assert.rejects(
    () => requestJSON({ prompt: 'p', fetchImpl: fetch429, retryDelayMs: 1 }),
    (e) => e.code === ERR.QUOTA && e.attempts === 2
  )
  assert.equal(calls, 2)
})

test('requestJSON：500 一次后成功；400 不重试', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls++
    return calls === 1 ? okResponse('boom', 500) : okResponse('{"ok":1}')
  }
  assert.deepEqual(await requestJSON({ prompt: 'p', fetchImpl, retryDelayMs: 1 }), { ok: 1 })
  assert.equal(calls, 2)

  calls = 0
  const fetch400 = async () => { calls++; return okResponse('bad request', 400) }
  await assert.rejects(
    () => requestJSON({ prompt: 'p', fetchImpl: fetch400, retryDelayMs: 1 }),
    (e) => e.code === ERR.NETWORK
  )
  assert.equal(calls, 1)
})

test('requestJSON：首发返回 prose → BAD_JSON 重试后成功', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls++
    return okResponse(calls === 1 ? '我不会输出 JSON' : '{"ok":1}')
  }
  assert.deepEqual(await requestJSON({ prompt: 'p', fetchImpl, retryDelayMs: 1 }), { ok: 1 })
  assert.equal(calls, 2)
})

test('identify：印刷选择题一次成功，五字段契约形状', async () => {
  const modelOut = JSON.stringify({
    stem: '解方程：2(x-3)=4x+2。',
    answer: 'x=-4',
    module: '一元一次方程（组）',
    knowledgePointCandidates: ['去括号解一元一次方程'],
    confidence: 0.93
  })
  const r = await identify(IMG, { fetchImpl: async () => okResponse(modelOut) })
  assert.deepEqual(Object.keys(r).sort(), ['answer', 'confidence', 'kpCandidates', 'module', 'stem'])
  assert.equal(r.stem, '解方程：2(x-3)=4x+2。')
  assert.equal(r.answer, 'x=-4')
  assert.equal(r.module, '一元一次方程（组）')
  assert.deepEqual(r.kpCandidates, ['去括号解一元一次方程'])
  assert.equal(r.confidence, 0.93)
})

test('identify：模糊图（stem 为空）→ 重试一次后抛 BAD_JSON，共两次尝试', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls++
    return okResponse('{"stem":null,"answer":null,"module":null,"knowledgePointCandidates":null,"confidence":0.1}')
  }
  await assert.rejects(
    () => identify(IMG, { fetchImpl, retryDelayMs: 1 }),
    (e) => e.code === ERR.BAD_JSON && e.attempts === 2
  )
  assert.equal(calls, 2)
})

test('identify：图中无印刷答案 → answer 为 null，不编造', async () => {
  const modelOut = '{"stem":"计算：(-2)^3","answer":null,"module":"有理数与运算","knowledgePointCandidates":["乘方"],"confidence":0.9}'
  const r = await identify(IMG, { fetchImpl: async () => okResponse(modelOut) })
  assert.equal(r.answer, null)
  assert.equal(r.module, '有理数与运算')
})
