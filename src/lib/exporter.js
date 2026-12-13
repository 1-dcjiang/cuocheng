import { db, SCHEMA_VERSION } from './db.js'
import { saveBlob } from './save-file.js'

/**
 * 档案 = 本地库的全部表。新增表只改这一处，导出、清空、导入三处一起生效。
 * traces 是 v2 新增的过程护栏表，漏了它就会出现"界面已清空、轨迹还在"。
 */
export const ARCHIVE_TABLES = [
  'problems',
  'attributions',
  'knowledgePoints',
  'reviews',
  'attempts',
  'meta',
  'traces'
]

/** 每张表至少要有这些字段，缺就认为不是本应用的档案，宁可拒绝也不半截导入 */
const REQUIRED_FIELDS = {
  problems: ['stem'],
  attributions: ['problemId'],
  knowledgePoints: ['name'],
  reviews: ['problemId', 'dueDate'],
  attempts: ['reviewId', 'createdAt'],
  meta: ['key'],
  traces: ['anchorKind', 'anchorKey', 'recordKind']
}

export const TABLE_LABELS = {
  problems: '题目',
  attributions: '错因',
  knowledgePoints: '知识点',
  reviews: '排期',
  attempts: '作答',
  meta: '配置',
  traces: '过程记录'
}

const isPlainObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v)

/**
 * 导出全部数据
 * 注意：image 是 Blob，默认不导出，避免 JSON 过大
 */
export async function exportArchive() {
  const [problems, attributions, knowledgePoints, reviews, attempts, meta, traces] = await Promise.all([
    db.problems.toArray(),
    db.attributions.toArray(),
    db.knowledgePoints.toArray(),
    db.reviews.toArray(),
    db.attempts.toArray(),
    db.meta.toArray(),
    db.traces.toArray()
  ])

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
      meta,
      // 过程记录只存 id 与短摘要，本来就没有题干原话，可以整表进档案
      traces
    }
  }

  const json = JSON.stringify(archive, null, 2)
  return new Blob([json], { type: 'application/json' })
}

/**
 * 保存档案文件。浏览器走下载；App 内走系统层写文件 + 分享（WebView 不处理 blob 下载）。
 * 返回 'downloaded' | 'shared'，调用方据此给文案，不要再无条件提示"导出成功"。
 */
export async function downloadArchive() {
  const blob = await exportArchive()
  const stamp = new Date().toISOString().slice(0, 10)
  return saveBlob(blob, `cuocheng-archive-${stamp}.json`)
}

/**
 * 解析并校验档案。不改库，供导入前预览与二次确认。
 * 校验口径：data 是对象、已知表必须是数组、每条记录是对象且带必要字段。
 * 任何一条不合格就整体拒绝——只检查 data 是否为真就清库，等于给一个 {"data":{}} 开了后门。
 *
 * @param {File|Blob} file
 * @param {{text?:string}} [opts] 测试可直接传入文本
 * @returns {Promise<{archive:object, counts:Record<string, number>, total:number}>}
 */
export async function readArchive(file, opts = {}) {
  const text = typeof opts.text === 'string' ? opts.text : await file.text()
  let archive
  try {
    archive = JSON.parse(text)
  } catch {
    throw new Error('不是有效的档案文件（JSON 解析失败），现有数据未动')
  }
  if (!isPlainObject(archive) || !isPlainObject(archive.data)) {
    throw new Error('档案格式不正确（缺少 data），现有数据未动')
  }
  const fileVersion = Number(archive.schemaVersion) || 1
  if (fileVersion > SCHEMA_VERSION) {
    throw new Error(`档案来自更新的版本（v${fileVersion}），请先更新「错程」再导入；现有数据未动`)
  }

  const { data } = archive
  const known = ARCHIVE_TABLES.filter((t) => data[t] !== undefined)
  if (!known.length) {
    throw new Error('档案里没有任何可导入的数据，现有数据未动')
  }

  const counts = {}
  let total = 0
  for (const table of known) {
    const rows = data[table]
    if (!Array.isArray(rows)) {
      throw new Error(`档案里的「${TABLE_LABELS[table] || table}」不是列表，现有数据未动`)
    }
    const need = REQUIRED_FIELDS[table] || []
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      if (!isPlainObject(row)) {
        throw new Error(`「${TABLE_LABELS[table] || table}」第 ${i + 1} 条不是有效记录，现有数据未动`)
      }
      const missing = need.filter((f) => row[f] === undefined || row[f] === null || row[f] === '')
      if (missing.length) {
        throw new Error(
          `「${TABLE_LABELS[table] || table}」第 ${i + 1} 条缺少 ${missing.join('、')}，现有数据未动`
        )
      }
    }
    counts[table] = rows.length
    total += rows.length
  }

  return { archive, counts, total }
}

/**
 * 导入档案（覆盖式）。先校验，再在一个事务里清旧表、写新表。
 * Dexie 的 rw 事务中途抛错会整体回滚，所以清空与写入不会只成功一半。
 *
 * 图片不随档案走（Blob 进 JSON 会让文件膨胀几十倍，现在的选择是导出时剔除）。
 * 但"导出→清空→再导入"这一趟如果连原图都丢了，等于导入把本机图库顺手删了。
 * 所以清表前先把本机的 id→(题干, 图片) 记下来，导入时按 id **且题干一致** 认回：
 * 同一台机器往返能完整保图；跨设备万一路径 id 撞车，题干不同就不会错挂，
 * 宁可不配图也不把 A 题的截图挂到 B 题上。
 */
export async function importArchive(file, opts = {}) {
  const { archive, counts } = opts.parsed || (await readArchive(file, opts))
  const { data } = archive

  let imagesKept = 0

  await db.transaction('rw', ARCHIVE_TABLES.map((t) => db[t]), async () => {
    const localImages = new Map()
    for (const p of await db.problems.toArray()) {
      if (p.image) localImages.set(p.id, { stem: p.stem, image: p.image })
    }

    for (const table of ARCHIVE_TABLES) await db[table].clear()

    for (const table of ARCHIVE_TABLES) {
      const rows = data[table]
      if (!Array.isArray(rows) || !rows.length) continue
      if (table !== 'problems') {
        await db[table].bulkAdd(rows)
        continue
      }
      const restored = rows.map((row) => {
        if (row.image) return row
        const hit = localImages.get(row.id)
        if (!hit || hit.stem !== row.stem) return row
        imagesKept++
        return { ...row, image: hit.image }
      })
      await db.problems.bulkAdd(restored)
    }
  })

  return { ok: true, counts, imagesKept }
}

/**
 * 清空全部数据（保留表结构）
 */
export async function clearAll() {
  await db.transaction('rw', ARCHIVE_TABLES.map((t) => db[t]), async () => {
    for (const table of ARCHIVE_TABLES) await db[table].clear()
  })
}
