import { Capacitor, CapacitorHttp } from '@capacitor/core'

/**
 * App 内的请求通道：原生层直发，绕开 WebView 的跨域限制。
 *
 * 背景（2026-12-05 实测）：智谱 chat/completions 对预检 OPTIONS 返回 200，
 * 但不带任何 Access-Control-Allow-* 头。Key 必须走 Authorization，预检绕不开，
 * 所以浏览器 fetch 在预检阶段就被拦下，报"网络请求失败"——这不是包的 bug，
 * 也不是 Key 的问题，手机上没有代理可绕。
 *
 * 做法：App 内只把 AI 请求交给 Capacitor 自带的 CapacitorHttp（原生层发请求，
 * 不受 CORS 约束）。不去全局接管 window.fetch——那会让 AbortController 超时、
 * Blob、流式响应这些行为悄悄变化，问题更难查。浏览器里仍然走原生 fetch。
 */

/** 当前是否跑在 Capacitor 打包的 App 里 */
export function isNativeApp() {
  return Capacitor.isNativePlatform()
}

/** 原生层因连接/读取超时拒绝时，插件抛出的错误文案里会带这些词 */
const TIMEOUT_WORDS = /timeout|timed out|time out|超时/i

/**
 * 把 CapacitorHttp.request 包成 fetch 同款签名，返回 { ok, status, headers, text(), json() }。
 * 纯函数版（request 可注入），便于在 Node 里单测；真实调用见 getRuntimeFetch。
 *
 * @param {(opts: object) => Promise<{data:*, status:number, headers?:object}>} request
 */
export function createNativeFetch(request = (opts) => CapacitorHttp.request(opts)) {
  return async function nativeFetch(url, init = {}) {
    const method = String(init.method || 'GET').toUpperCase()
    const headers = {}
    // init.headers 可能是普通对象、数组或 Headers 实例，统一成扁平键值
    new Headers(init.headers || {}).forEach((v, k) => {
      headers[k] = v
    })

    const hasBody = init.body !== undefined && init.body !== null && method !== 'GET' && method !== 'HEAD'
    let data
    if (hasBody) {
      if (typeof init.body !== 'string') {
        throw new TypeError('nativeFetch 目前只支持字符串请求体（AI 请求都是 JSON 字符串）')
      }
      data = init.body
    }

    const timeoutMs = Number(init.timeoutMs) > 0 ? Number(init.timeoutMs) : 20000
    const signal = init.signal
    if (signal?.aborted) {
      const t = new Error('请求发起前已被取消')
      t.name = 'TimeoutError'
      throw t
    }

    const call = request({
      url: String(url),
      method,
      headers,
      ...(hasBody ? { data } : {}),
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs
    })

    // 注意：CapacitorHttp 没有取消能力。这里的"取消"只是让上层尽快拿到失败、
    // 不再等结果；原生请求本身会在后台跑完（服务端仍可能计费、仍会返回）。
    // 所以超时后如果触发重试，网络上实际是两次请求——不要靠取消来做"防重复提交"。
    let onAbort
    const aborted = new Promise((_, reject) => {
      onAbort = () => {
        const e = new Error('请求已被取消')
        e.name = 'AbortError'
        reject(e)
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
    })

    let res
    try {
      res = await Promise.race([call, aborted])
    } catch (e) {
      // 原生层的超时和上层的取消都归为"超时"，交给 requestJSON 归类
      if (e?.name === 'AbortError') {
        const t = new Error(`请求超过 ${Math.round(timeoutMs / 1000)} 秒未响应`)
        t.name = 'TimeoutError'
        throw t
      }
      if (TIMEOUT_WORDS.test(String(e?.message || ''))) {
        const t = new Error(`请求超过 ${Math.round(timeoutMs / 1000)} 秒未响应`)
        t.name = 'TimeoutError'
        throw t
      }
      throw e
    } finally {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
    }

    const status = Number(res?.status) || 0
    // JSON 响应原生层已解析成对象，其余是字符串；统一成文本，交给上层按需解析
    let text = ''
    if (typeof res?.data === 'string') text = res.data
    else if (res?.data !== undefined && res?.data !== null) text = JSON.stringify(res.data)

    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(res?.headers || {}),
      url: String(url),
      text: async () => text,
      json: async () => JSON.parse(text)
    }
  }
}

let cached = null

/**
 * 运行时该用哪个 fetch：App 内用原生通道，浏览器保持原生 fetch。
 * 结果缓存，避免每次请求都重复判断平台。
 */
export function getRuntimeFetch() {
  if (!cached) cached = isNativeApp() ? createNativeFetch() : null
  return cached || globalThis.fetch
}
