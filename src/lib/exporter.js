import { db, SCHEMA_VERSION } from './db.js'

/**
 * 导出全部数据
 * 注意：image 是 Blob，默认不导出，避免 JSON 过大
 */
export async function exportArchive() {
  const problems = await db.problems.toArray()
  const attributions = await db.attributions.toArray()
  const knowledgePoints = await db.knowledgePoints.toArray()
  const reviews = await db.reviews.toArray()
  const attempts = await db.attempts.toArray()
  const meta = await db.meta.toArray()

  // 把 image 字段剔除掉（图片太重，不进导出包）
  const cleanProblems = problems.map((p) => {
    const { image, ...rest } = p
    return rest
  })

  const archive = {
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    data: {
      problems: cleanProblems,
      attributions,
      knowledgePoints,
      reviews,
      attempts,
      meta
    }
  }

  const json = JSON.stringify(archive, null, 2)
  return new Blob([json], { type: 'application/json' })
}

/**
 * 触发浏览器下载
 */
export function downloadArchive() {
  return exportArchive().then((blob) => {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    const stamp = new Date().toISOString().slice(0, 10)
    a.href = url
    a.download = `cuocheng-archive-${stamp}.json`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  })
}

/**
 * 从文件导入（第一版，先做最朴素的覆盖式导入）
 */
export async function importArchive(file) {
  const text = await file.text()
  const archive = JSON.parse(text)

  if (!archive || !archive.data) {
    throw new Error('档案格式不正确')
  }

  const { data } = archive

  await db.transaction('rw', db.problems, db.attributions, db.knowledgePoints, db.reviews, db.attempts, db.meta, async () => {
    await db.problems.clear()
    await db.attributions.clear()
    await db.knowledgePoints.clear()
    await db.reviews.clear()
    await db.attempts.clear()
    await db.meta.clear()

    if (data.problems?.length) await db.problems.bulkAdd(data.problems)
    if (data.attributions?.length) await db.attributions.bulkAdd(data.attributions)
    if (data.knowledgePoints?.length) await db.knowledgePoints.bulkAdd(data.knowledgePoints)
    if (data.reviews?.length) await db.reviews.bulkAdd(data.reviews)
    if (data.attempts?.length) await db.attempts.bulkAdd(data.attempts)
    if (data.meta?.length) await db.meta.bulkAdd(data.meta)
  })

  return true
}

/**
 * 清空全部数据（保留表结构）
 */
export async function clearAll() {
  await db.transaction('rw', db.problems, db.attributions, db.knowledgePoints, db.reviews, db.attempts, db.meta, async () => {
    await db.problems.clear()
    await db.attributions.clear()
    await db.knowledgePoints.clear()
    await db.reviews.clear()
    await db.attempts.clear()
    await db.meta.clear()
  })
}