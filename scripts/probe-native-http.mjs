// 一次性探测脚本：适配器 → 智谱真实端点。Node 没有 CORS，等价于"原生层发请求"的处境。
// 不入库、不进测试集；只用来看真实服务端的响应能否被正确分类。
import { createNativeFetch } from '../src/lib/native-http.js'
import { ERR, identify, setApiKey, setEndpoint } from '../src/lib/ai.js'

const store = new Map()
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k)
}

// "原生层"用 Node 的 fetch 代替：同样不受 CORS 约束
const nativeLike = createNativeFetch((opts) =>
  fetch(opts.url, {
    method: opts.method,
    headers: opts.headers,
    body: opts.data,
    signal: AbortSignal.timeout(opts.readTimeout)
  }).then(async (r) => ({ status: r.status, headers: Object.fromEntries(r.headers), data: await r.text() }))
)

const img = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k='

async function run(label, key) {
  setApiKey(key)
  const t0 = Date.now()
  try {
    const r = await identify(img, { fetchImpl: nativeLike, timeoutMs: 15000, retryDelayMs: 200 })
    console.log(label, 'OK', JSON.stringify(r).slice(0, 160), `${Date.now() - t0}ms`)
  } catch (e) {
    console.log(label, 'ERR', `code=${e.code}`, `status=${e.status ?? '-'}`, `attempts=${e.attempts}`, `${Date.now() - t0}ms`, '|', e.message.slice(0, 140))
  }
}

setEndpoint('https://open.bigmodel.cn/api/paas/v4/chat/completions')
await run('无 Key      ', '')
await run('假 Key      ', 'fake-key-for-probe')
console.log('ERR 表:', Object.keys(ERR).join(', '))
process.exit(0)
