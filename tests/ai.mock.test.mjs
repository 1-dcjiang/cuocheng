import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import * as real from '../src/lib/ai.js'
import * as mock from '../src/lib/ai.mock.js'

const IMG = 'data:image/jpeg;base64,/9j/mock'

beforeEach(() => {
  mock.setMockScenario('ok')
  mock.setApiKey('mock-key')
})

test('导出面对齐：ai.js 的每个导出在 ai.mock.js 中都存在（B/C 可无缝切换）', () => {
  const realNames = Object.keys(real).sort()
  const mockNames = new Set(Object.keys(mock))
  const missing = realNames.filter((n) => !mockNames.has(n))
  assert.deepEqual(missing, [])
})

test('常量与真实现一致：ERR / MODULES / 超时 / 重试 / 默认端点', () => {
  assert.deepEqual(mock.ERR, real.ERR)
  assert.deepEqual(mock.MODULES, real.MODULES)
  assert.equal(mock.REQUEST_TIMEOUT, real.REQUEST_TIMEOUT)
  assert.equal(mock.MAX_RETRY, real.MAX_RETRY)
  assert.equal(mock.DEFAULT_PROVIDER.endpoint, real.DEFAULT_PROVIDER.endpoint)
})

test('identify ok 场景：契约五字段，module 在白名单内', async () => {
  const r = await mock.identify(IMG)
  assert.deepEqual(Object.keys(r).sort(), ['answer', 'confidence', 'kpCandidates', 'module', 'stem'])
  assert.ok(r.stem.length > 0)
  assert.ok(real.MODULES.includes(r.module))
  assert.ok(r.confidence > 0.5)
})

test('identify blurry 场景：answer/module/kpCandidates 为 null，低 confidence', async () => {
  mock.setMockScenario('blurry')
  const r = await mock.identify(IMG)
  assert.equal(r.answer, null)
  assert.equal(r.module, null)
  assert.equal(r.kpCandidates, null)
  assert.ok(r.confidence < 0.5)
  assert.ok(typeof r.stem === 'string')
})

test('identify fail 场景：抛 BAD_JSON 且 attempts=2（演练自动转手动）', async () => {
  mock.setMockScenario('fail')
  await assert.rejects(() => mock.identify(IMG), (e) => e.code === real.ERR.BAD_JSON && e.attempts === 2)
})

test('identify nokey 场景：抛 INVALID_KEY（演练引导按钮）', async () => {
  mock.setMockScenario('nokey')
  assert.equal(mock.getApiKey(), '')
  await assert.rejects(() => mock.identify(IMG), (e) => e.code === real.ERR.INVALID_KEY)
})

test('identify timeout 场景：抛 TIMEOUT', async () => {
  mock.setMockScenario('timeout')
  await assert.rejects(() => mock.identify(IMG), (e) => e.code === real.ERR.TIMEOUT)
})

test('identify 输入校验与真实现一致：非 dataURL 抛 TypeError', async () => {
  await assert.rejects(() => mock.identify('nope'), TypeError)
})

test('requestJSON：attribute 场景返回 ≤2 项 causes；weekly 返回评述结构', async () => {
  const attr = await mock.requestJSON({ prompt: mock.PROMPTS.attribute })
  assert.ok(Array.isArray(attr.causes) && attr.causes.length <= 2)
  const weekly = await mock.requestJSON({ prompt: mock.PROMPTS.weekly })
  assert.ok(typeof weekly.comment === 'string' && weekly.comment.length > 0)
})

test('mock 不污染真实 localStorage：Key 走内存', () => {
  const sentinel = { touched: false }
  const prev = globalThis.localStorage
  globalThis.localStorage = {
    getItem: () => { sentinel.touched = true; return null },
    setItem: () => { sentinel.touched = true },
    removeItem: () => { sentinel.touched = true }
  }
  try {
    mock.setApiKey('abc')
    assert.equal(mock.getApiKey(), 'abc')
    assert.equal(mock.getEndpoint(), mock.DEFAULT_PROVIDER.endpoint)
    assert.equal(sentinel.touched, false)
  } finally {
    if (prev === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prev
  }
})

test('setMockScenario：未知场景抛 TypeError', () => {
  assert.throws(() => mock.setMockScenario('whatever'), TypeError)
})
