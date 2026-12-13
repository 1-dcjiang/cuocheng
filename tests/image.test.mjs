import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_EDGE,
  JPEG_QUALITY,
  computeTargetSize,
  clampCropRect,
  cropFromViewport,
  scaleRect,
  dataUrlToBlob,
  imageFromClipboard
} from '../src/lib/image.js'

test('常量符合冻结契约：长边 1280、JPEG 0.8', () => {
  assert.equal(MAX_EDGE, 1280)
  assert.equal(JPEG_QUALITY, 0.8)
})

test('computeTargetSize：横图 4000x3000 → 1280x960', () => {
  const r = computeTargetSize(4000, 3000)
  assert.equal(r.width, 1280)
  assert.equal(r.height, 960)
  assert.ok(Math.abs(r.scale - 0.32) < 1e-9)
})

test('computeTargetSize：竖图 3000x4000 → 960x1280', () => {
  const r = computeTargetSize(3000, 4000)
  assert.equal(r.width, 960)
  assert.equal(r.height, 1280)
})

test('computeTargetSize：小图不放大', () => {
  const r = computeTargetSize(800, 600)
  assert.deepEqual(r, { width: 800, height: 600, scale: 1 })
})

test('computeTargetSize：恰好 1280 不缩；超长边按比例', () => {
  assert.equal(computeTargetSize(1280, 720).scale, 1)
  const r = computeTargetSize(5000, 1000)
  assert.equal(r.width, 1280)
  assert.equal(r.height, 256)
})

test('computeTargetSize：极小图至少 1px；非法输入抛 TypeError', () => {
  assert.equal(computeTargetSize(2, 1, 1).width, 1)
  assert.throws(() => computeTargetSize(0, 100), TypeError)
  assert.throws(() => computeTargetSize(NaN, 100), TypeError)
  assert.throws(() => computeTargetSize(100, 100, 0), TypeError)
})

test('clampCropRect：框在图内原样返回（取整）', () => {
  const r = clampCropRect({ x: 10.4, y: 20.6, w: 100, h: 80 }, 1000, 800)
  assert.deepEqual(r, { x: 10, y: 21, w: 100, h: 80 })
})

test('clampCropRect：越界被夹回图片范围', () => {
  const r = clampCropRect({ x: -50, y: 700, w: 2000, h: 500 }, 1000, 800)
  assert.deepEqual(r, { x: 0, y: 700, w: 1000, h: 100 })
})

test('clampCropRect：反向拖拽（负宽高）被规范化', () => {
  const r = clampCropRect({ x: 300, y: 300, w: -100, h: -80 }, 1000, 800)
  assert.deepEqual(r, { x: 200, y: 220, w: 100, h: 80 })
})

test('clampCropRect：完全在图外 / 过小 / 非法 → null', () => {
  assert.equal(clampCropRect({ x: 2000, y: 0, w: 100, h: 100 }, 1000, 800), null)
  assert.equal(clampCropRect({ x: 0, y: 0, w: 8, h: 8 }, 1000, 800), null)
  assert.equal(clampCropRect(null, 1000, 800), null)
  assert.equal(clampCropRect({ x: 0, y: 0, w: NaN, h: 10 }, 1000, 800), null)
})

test('scaleRect：显示坐标换算到原始坐标', () => {
  const r = scaleRect({ x: 10, y: 20, w: 30, h: 40 }, 2, 2)
  assert.deepEqual(r, { x: 20, y: 40, w: 60, h: 80 })
})

test('cropFromViewport：整框选 = 整张原图', () => {
  const r = cropFromViewport(
    { x: 0, y: 0, w: 300, h: 200 },
    { width: 300, height: 200 },
    null,
    3000,
    2000
  )
  assert.deepEqual(r, { x: 0, y: 0, w: 3000, h: 2000 })
})

test('cropFromViewport：二次裁剪以上一次的 crop 为基准，不套整张原图', () => {
  // 原图 1000x1000；上次裁到 (200,300,400,400)，预览显示 200x200
  const base = { x: 200, y: 300, w: 400, h: 400 }
  // 在预览里选正中间的 100x100 方块
  const r = cropFromViewport(
    { x: 50, y: 50, w: 100, h: 100 },
    { width: 200, height: 200 },
    base,
    1000,
    1000
  )
  // 应落在原图 (300,400) 起的 200x200，而不是 (250,250)
  assert.deepEqual(r, { x: 300, y: 400, w: 200, h: 200 })
})

test('cropFromViewport：超出边界被裁齐，过小或非法 → null', () => {
  const r = cropFromViewport(
    { x: -50, y: -50, w: 150, h: 150 },
    { width: 100, height: 100 },
    null,
    500,
    500
  )
  // 从左边框外拖到预览正中：左边被夹到 0，右边界落到 50% 处
  assert.deepEqual(r, { x: 0, y: 0, w: 500, h: 500 })

  // 显示上 1px 的框在原图只占 5px，低于 16px 最小边 → 视为误触
  assert.equal(cropFromViewport({ x: 0, y: 0, w: 1, h: 1 }, { width: 100, height: 100 }, null, 500, 500), null)
  assert.equal(cropFromViewport(null, { width: 100, height: 100 }, null, 500, 500), null)
  assert.equal(cropFromViewport({ x: 0, y: 0, w: 10, h: 10 }, { width: 0, height: 100 }, null, 500, 500), null)
  assert.equal(cropFromViewport({ x: 0, y: 0, w: NaN, h: 10 }, { width: 100, height: 100 }, null, 500, 500), null)
})

test('dataUrlToBlob：base64 JPEG 头还原为 Blob', async () => {
  // 最小 JPEG 头（FFD8FF）
  const dataUrl = 'data:image/jpeg;base64,/9j/'
  const blob = dataUrlToBlob(dataUrl)
  assert.equal(blob.type, 'image/jpeg')
  const bytes = new Uint8Array(await blob.arrayBuffer())
  assert.deepEqual([...bytes], [0xff, 0xd8, 0xff])
})

test('dataUrlToBlob：非 base64 文本 dataURL；非法输入抛错', async () => {
  const blob = dataUrlToBlob('data:text/plain,hello%20world')
  assert.equal(blob.type, 'text/plain')
  assert.equal(await blob.text(), 'hello world')
  assert.throws(() => dataUrlToBlob('not-a-data-url'), TypeError)
})

test('imageFromClipboard：取第一张图片文件', () => {
  const file = { name: 'pasted.png', type: 'image/png' }
  const event = {
    clipboardData: {
      items: [
        { kind: 'string', type: 'text/plain', getAsFile: () => null },
        { kind: 'file', type: 'image/png', getAsFile: () => file },
        { kind: 'file', type: 'image/jpeg', getAsFile: () => ({ name: 'second.jpg' }) }
      ]
    }
  }
  assert.equal(imageFromClipboard(event), file)
})

test('imageFromClipboard：无图片 / 无 clipboardData → null', () => {
  assert.equal(imageFromClipboard({ clipboardData: { items: [{ kind: 'string', type: 'text/plain' }] } }), null)
  assert.equal(imageFromClipboard({}), null)
  assert.equal(imageFromClipboard(null), null)
})
