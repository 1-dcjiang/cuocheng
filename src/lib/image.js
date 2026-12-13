/**
 * 图片工具：压缩、裁剪、粘贴取图。A 模块（录题识题）专用。
 *
 * 约定：送模型前统一压到长边 ≤1280、JPEG 质量 0.8（省流量、降时延，
 * 印刷体题目在该分辨率下识别足够）。裁剪在原始分辨率上做，再重压缩。
 *
 * 纯函数（computeTargetSize / clampCropRect / scaleRect / dataUrlToBlob /
 * imageFromClipboard）不依赖 DOM，可在 Node 单测；
 * 涉及 canvas / createImageBitmap 的函数只在浏览器（含 WebView）运行。
 */

export const MAX_EDGE = 1280
export const JPEG_QUALITY = 0.8

/** 裁剪框最小边长（原始像素），小于它视为误触 */
export const MIN_CROP_EDGE = 16

/**
 * 长边缩放到 maxEdge，只缩不放。返回目标尺寸与缩放比。
 * @param {number} width 原始宽
 * @param {number} height 原始高
 * @param {number} [maxEdge]
 * @returns {{width:number, height:number, scale:number}}
 */
export function computeTargetSize(width, height, maxEdge = MAX_EDGE) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new TypeError('computeTargetSize: 宽高必须为正数')
  }
  if (!Number.isFinite(maxEdge) || maxEdge <= 0) {
    throw new TypeError('computeTargetSize: maxEdge 必须为正数')
  }
  const longEdge = Math.max(width, height)
  const scale = longEdge > maxEdge ? maxEdge / longEdge : 1
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale
  }
}

/**
 * 把裁剪框约束到图片范围内。完全在图外或过小的框返回 null（视为不裁剪）。
 * @param {{x:number,y:number,w:number,h:number}} rect 原始像素坐标
 * @param {number} width 原始宽
 * @param {number} height 原始高
 * @returns {{x:number,y:number,w:number,h:number}|null}
 */
export function clampCropRect(rect, width, height) {
  if (!rect || ![rect.x, rect.y, rect.w, rect.h].every(Number.isFinite)) return null
  let { x, y, w, h } = rect
  // 允许反向拖拽（负宽高）：先规范化
  if (w < 0) { x += w; w = -w }
  if (h < 0) { y += h; h = -h }
  const x0 = Math.min(Math.max(x, 0), width)
  const y0 = Math.min(Math.max(y, 0), height)
  const x1 = Math.min(Math.max(x + w, 0), width)
  const y1 = Math.min(Math.max(y + h, 0), height)
  const cw = x1 - x0
  const ch = y1 - y0
  if (cw < MIN_CROP_EDGE || ch < MIN_CROP_EDGE) return null
  return { x: Math.round(x0), y: Math.round(y0), w: Math.round(cw), h: Math.round(ch) }
}

/**
 * 显示坐标 → 原始坐标的等比换算（框选裁剪用）。
 * @param {{x:number,y:number,w:number,h:number}} rect
 * @param {number} sx 横向比例（原始宽/显示宽）
 * @param {number} sy 纵向比例
 */
export function scaleRect(rect, sx, sy) {
  return { x: rect.x * sx, y: rect.y * sy, w: rect.w * sx, h: rect.h * sy }
}

/**
 * 框选（显示坐标）→ 原图像素坐标。二次裁剪的坑都在这里：
 * 预览图可能已经裁过一次，此时框选比例只能乘到"上次裁出的那块"上，
 * 而不是整张原图；否则第二次裁剪会稳定地裁错位置。
 *
 * @param {{x:number,y:number,w:number,h:number}} rect 框选，相对预览框左上角
 * @param {{width:number,height:number}} viewport 预览框的显示尺寸
 * @param {{x:number,y:number,w:number,h:number}} [base] 当前预览对应原图的区域
 * @param {number} sourceWidth 原图宽
 * @param {number} sourceHeight 原图高
 * @returns {{x:number,y:number,w:number,h:number}|null} 过小或非法返回 null
 */
export function cropFromViewport(rect, viewport, base, sourceWidth, sourceHeight) {
  if (!rect || !viewport) return null
  if (![rect.x, rect.y, rect.w, rect.h].every(Number.isFinite)) return null
  const vw = viewport.width
  const vh = viewport.height
  if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw <= 0 || vh <= 0) return null
  if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight)) return null

  const area = base || { x: 0, y: 0, w: sourceWidth, h: sourceHeight }
  const clamp01 = (v) => Math.min(Math.max(v, 0), 1)
  const fx0 = clamp01(rect.x / vw)
  const fy0 = clamp01(rect.y / vh)
  const fx1 = clamp01((rect.x + rect.w) / vw)
  const fy1 = clamp01((rect.y + rect.h) / vh)

  return clampCropRect(
    {
      x: area.x + fx0 * area.w,
      y: area.y + fy0 * area.h,
      w: (fx1 - fx0) * area.w,
      h: (fy1 - fy0) * area.h
    },
    sourceWidth,
    sourceHeight
  )
}

/**
 * Blob → objectURL，给页面显示题目原图用。
 * 只建不回收会一直占着内存，调用方必须在换卡/卸载时 revokeObjectUrl。
 * @param {Blob} blob
 * @returns {string} 不可用时返回空串（页面按"没有图"处理）
 */
export function objectUrlOf(blob) {
  if (!blob || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return ''
  try {
    return URL.createObjectURL(blob)
  } catch {
    return ''
  }
}

export function revokeObjectUrl(url) {
  if (!url || typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return
  try {
    URL.revokeObjectURL(url)
  } catch {
    /* 已释放过就忽略 */
  }
}

/**
 * dataURL → Blob。Node 与浏览器通用（atob/Blob 两侧都有）。
 * @param {string} dataUrl
 * @returns {Blob}
 */
export function dataUrlToBlob(dataUrl) {
  const m = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(String(dataUrl))
  if (!m) throw new TypeError('dataUrlToBlob: 不是合法 dataURL')
  const mime = m[1] || 'application/octet-stream'
  const payload = m[3]
  let bytes
  if (m[2]) {
    const bin = atob(payload)
    bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(payload))
  }
  return new Blob([bytes], { type: mime })
}

/**
 * 从粘贴事件里取第一张图片文件；没有图片返回 null。
 * 只读 clipboardData.items，不触发任何权限请求。
 * @param {ClipboardEvent|{clipboardData?:{items?:Array}}} event
 * @returns {File|null}
 */
export function imageFromClipboard(event) {
  const items = event?.clipboardData?.items
  if (!items) return null
  for (const item of items) {
    if (item?.kind === 'file' && typeof item.type === 'string' && item.type.startsWith('image/')) {
      const file = item.getAsFile?.()
      if (file) return file
    }
  }
  return null
}

/**
 * 加载图片为可绘制对象。浏览器专用。
 * @param {File|Blob|string} source 文件、Blob 或 dataURL
 * @returns {Promise<{draw:CanvasImageSource, width:number, height:number, cleanup:Function}>}
 */
export async function loadImage(source) {
  if (typeof source === 'string') {
    const img = await new Promise((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('图片解码失败'))
      el.src = source
    })
    return { draw: img, width: img.naturalWidth, height: img.naturalHeight, cleanup: () => {} }
  }
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(source)
      return { draw: bitmap, width: bitmap.width, height: bitmap.height, cleanup: () => bitmap.close?.() }
    } catch {
      // 某些格式 createImageBitmap 不支持，退回 <img>
    }
  }
  const url = URL.createObjectURL(source)
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('图片解码失败'))
      el.src = url
    })
    return { draw: img, width: img.naturalWidth, height: img.naturalHeight, cleanup: () => URL.revokeObjectURL(url) }
  } catch (err) {
    URL.revokeObjectURL(url)
    throw err
  }
}

/**
 * 压缩（可选裁剪）为 JPEG dataURL + Blob。浏览器专用。
 * 裁剪框用原始像素坐标；先裁剪再按长边压缩，白底填充（JPEG 无透明）。
 *
 * @param {File|Blob|string|CanvasImageSource} source
 * @param {{maxEdge?:number, quality?:number, crop?:{x:number,y:number,w:number,h:number}|null}} [opts]
 * @returns {Promise<{dataUrl:string, blob:Blob, width:number, height:number,
 *   sourceWidth:number, sourceHeight:number,
 *   crop:{x:number,y:number,w:number,h:number}}>}
 *   sourceWidth/Height 是原图尺寸；crop 是这张结果对应原图的哪个区域（未裁剪即整张）。
 *   二次裁剪必须以上一次的 crop 为基准换算，否则会把"原图坐标"套到"裁过的图"上。
 */
export async function compressImage(source, opts = {}) {
  const maxEdge = opts.maxEdge ?? MAX_EDGE
  const quality = opts.quality ?? JPEG_QUALITY
  const loaded =
    source && typeof source === 'object' && 'draw' in source
      ? source
      : await loadImage(source)
  const { draw, width: sw, height: sh, cleanup } = loaded
  try {
    const crop = clampCropRect(opts.crop, sw, sh)
    const sx = crop ? crop.x : 0
    const sy = crop ? crop.y : 0
    const cw = crop ? crop.w : sw
    const ch = crop ? crop.h : sh
    const target = computeTargetSize(cw, ch, maxEdge)
    const canvas = document.createElement('canvas')
    canvas.width = target.width
    canvas.height = target.height
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(draw, sx, sy, cw, ch, 0, 0, target.width, target.height)
    const dataUrl = canvas.toDataURL('image/jpeg', quality)
    const blob = await new Promise((resolve) => {
      if (canvas.toBlob) canvas.toBlob((b) => resolve(b || dataUrlToBlob(dataUrl)), 'image/jpeg', quality)
      else resolve(dataUrlToBlob(dataUrl))
    })
    return {
      dataUrl,
      blob,
      width: target.width,
      height: target.height,
      sourceWidth: sw,
      sourceHeight: sh,
      crop: crop || { x: 0, y: 0, w: sw, h: sh }
    }
  } finally {
    cleanup?.()
  }
}

/**
 * Blob → dataURL（FileReader）。浏览器专用。
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(blob)
  })
}
