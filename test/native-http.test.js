import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createNativeFetch, getRuntimeFetch, isNativeApp } from '../src/lib/native-http.js'
import { ERR, requestJSON, setApiKey } from '../src/lib/ai.js'

// Node 没有 localStorage，Key 的存取在 ai.js 里走它，垫一个内存版
const store = new Map()
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k)
}

// 用假的"原生层"替代 CapacitorHttp.request，只验证适配器自己的约定
function fakeNative(handler) {
  const calls = []
  const request = async (opts) => {
    calls.push(opts)
    return handler(opts)
  }
  return { calls, fetch: createNativeFetch(request) }
}

test('App 内才启用原生通道；浏览器与 Node 仍是原生 fetch', () => {
  assert.equal(isNativeApp(), false)
  assert.equal(getRuntimeFetch(), globalThis.fetch, '非 App 环境不能动 fetch')
})

test('把 fetch 的调用翻译成 CapacitorHttp 的参数：头展平、JSON 字符串原样当请求体', async () => {
  const { calls, fetch } = fakeNative(() => ({ status: 200, data: { ok: 1 }, headers: {} }))
  await fetch('https://example.com/v1/chat', {
    method: 'POST',
    headers: new Headers({ 'Content-Type': 'application/json', Authorization: 'Bearer k' }),
    body: '{"model":"m"}',
    signal: new AbortController().signal,
    timeoutMs: 20000
  })

  assert.equal(calls.length, 1)
  const c = calls[0]
  assert.equal(c.url, 'https://example.com/v1/chat')
  assert.equal(c.method, 'POST')
  assert.deepEqual(c.headers, { 'content-type': 'application/json', authorization: 'Bearer k' })
  assert.equal(typeof c.data, 'string')
  assert.deepEqual(JSON.parse(c.data), { model: 'm' }, '请求体必须是原始 JSON 字符串，不能被二次转义')
  assert.equal(c.connectTimeout, 20000)
  assert.equal(c.readTimeout, 20000)
})

test('返回值和 fetch 一致：ok / status / text() / json()', async () => {
  const ok = fakeNative(() => ({ status: 200, data: { choices: [{ message: { content: 'hi' } }] } }))
  const r1 = await ok.fetch('https://x.test', { method: 'POST', body: '{}', timeoutMs: 1000 })
  assert.equal(r1.ok, true)
  assert.equal(r1.status, 200)
  assert.equal((await r1.json()).choices[0].message.content, 'hi')
  assert.equal(await r1.text(), JSON.stringify({ choices: [{ message: { content: 'hi' } }] }))

  const textBody = fakeNative(() => ({ status: 502, data: '<html>bad gateway</html>', headers: { server: 'gw' } }))
  const r2 = await textBody.fetch('https://x.test', { method: 'POST', body: '{}', timeoutMs: 1000 })
  assert.equal(r2.ok, false)
  assert.equal(r2.status, 502)
  assert.equal(await r2.text(), '<html>bad gateway</html>')
  assert.equal(r2.headers.get('server'), 'gw')
})

test('原生层的超时与上层取消都归为 TimeoutError', async () => {
  const slow = fakeNative(() => Promise.reject(new Error('SocketTimeoutException: timeout')))
  await assert.rejects(
    () => slow.fetch('https://x.test', { method: 'POST', body: '{}', timeoutMs: 1000 }),
    (e) => e.name === 'TimeoutError' && /1 秒/.test(e.message)
  )

  const ctrl = new AbortController()
  const pending = fakeNative(() => new Promise(() => {}))
  const p = pending.fetch('https://x.test', { method: 'POST', body: '{}', signal: ctrl.signal, timeoutMs: 1000 })
  ctrl.abort()
  await assert.rejects(() => p, (e) => e.name === 'TimeoutError')

  const pre = new AbortController()
  pre.abort()
  await assert.rejects(
    () => pending.fetch('https://x.test', { method: 'POST', body: '{}', signal: pre.signal }),
    (e) => e.name === 'TimeoutError'
  )
})

test('非字符串请求体直接拒绝，不悄悄改写', async () => {
  const { fetch } = fakeNative(() => ({ status: 200 }))
  await assert.rejects(() => fetch('https://x.test', { method: 'POST', body: { a: 1 } }), TypeError)
})

test('其他原生错误原样抛出，不被误判为超时', async () => {
  const down = fakeNative(() => Promise.reject(new Error('Unable to resolve host "open.bigmodel.cn"')))
  await assert.rejects(
    () => down.fetch('https://x.test', { method: 'POST', body: '{}', timeoutMs: 1000 }),
    (e) => e.name !== 'TimeoutError' && /resolve host/.test(e.message)
  )
})

// requestJSON 是识题/归因/周报共用的入口，必须确认它拿到适配器后整条链路还成立

test('requestJSON 走原生通道：401 归类为 Key 无效，且不重试', async () => {
  setApiKey('test-key')
  const { calls, fetch } = fakeNative(() => ({
    status: 401,
    data: { error: { message: 'Header中未收到Authorization参数' } }
  }))
  try {
    await assert.rejects(
      () => requestJSON({ prompt: 'p', fetchImpl: fetch, timeoutMs: 500, retryDelayMs: 1 }),
      (e) => e.code === ERR.INVALID_KEY && /HTTP 401/.test(e.message)
    )
  } finally {
    setApiKey('')
  }
  assert.equal(calls.length, 1, 'Key 无效不该重试')
  assert.equal(calls[0].headers.authorization, 'Bearer test-key')
})

test('requestJSON 走原生通道：成功时读到模型输出并解析成对象', async () => {
  setApiKey('test-key')
  const { fetch } = fakeNative(() => ({
    status: 200,
    data: { choices: [{ message: { content: '```json\n{"stem":"1+1=?","answer":"2"}\n```' } }] }
  }))
  try {
    const obj = await requestJSON({ prompt: 'p', fetchImpl: fetch, timeoutMs: 500 })
    assert.deepEqual(obj, { stem: '1+1=?', answer: '2' })
  } finally {
    setApiKey('')
  }
})

test('requestJSON 走原生通道：原生超时归类为 TIMEOUT，并按规则重试一次', async () => {
  setApiKey('test-key')
  const { calls, fetch } = fakeNative(() => Promise.reject(new Error('timeout')))
  try {
    await assert.rejects(
      () => requestJSON({ prompt: 'p', fetchImpl: fetch, timeoutMs: 300, retryDelayMs: 1 }),
      (e) => e.code === ERR.TIMEOUT
    )
  } finally {
    setApiKey('')
  }
  assert.equal(calls.length, 2, '超时可重试，共两次尝试')
})
