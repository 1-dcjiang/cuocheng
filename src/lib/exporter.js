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
    dataRev: SCHEMA_VERSION,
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

  // 导入是"整库覆盖"：只给一张表的档案会把其余表清空，
  // {"data":{"problems":[{"stem":"x"}]}} 就成了"顺手清掉全部排期与作答"的合法输入。
  // 题目与排期是这套数据的最小闭环，缺一个就不是备份，是半成品
  const lacking = ['problems', 'reviews'].filter((t) => !Array.isArray(data[t]))
  if (lacking.length) {
    throw new Error(
      `档案缺少「${lacking.map((t) => TABLE_LABELS[t] || t).join('、')}」——导入会覆盖整库，` +
        '至少要有题目与排期两份数据。现有数据未动'
    )
  }

  // 外键：排期指向不存在的题，导入后就是永远不进队列的孤儿行
  const problemIds = new Set()
  for (let i = 0; i < data.problems.length; i++) {
    const p = data.problems[i]
    if (!Number.isFinite(p.id)) {
      throw new Error(`「题目」第 ${i + 1} 条缺少数字 id，排期无法对上；现有数据未动`)
    }
    problemIds.add(p.id)
  }
  for (let i = 0; i < data.reviews.length; i++) {
    const r = data.reviews[i]
    if (!problemIds.has(r.problemId)) {
      throw new Error(`「排期」第 ${i + 1} 条指向不存在的题目 ${r.problemId}，现有数据未动`)
    }
    // 到期日解析不了，这条排期永远不会进今日队列，等于静默丢失
    if (Number.isNaN(new Date(r.dueDate).getTime())) {
      throw new Error(`「排期」第 ${i + 1} 条的到期日不是合法日期，现有数据未动`)
    }
  }
  const reviewIds = new Set(data.reviews.map((r) => r.id))
  for (const table of ['attempts', 'attributions']) {
    const rows = data[table]
    if (!Array.isArray(rows)) continue
    const key = table === 'attempts' ? 'reviewId' : 'problemId'
    const valid = table === 'attempts' ? reviewIds : problemIds
    for (let i = 0; i < rows.length; i++) {
      const ref = rows[i][key]
      // 允许空引用（例如手工整理的错因），但填了就必须指得到
      if (ref !== undefined && ref !== null && !valid.has(ref)) {
        throw new Error(
          `「${TABLE_LABELS[table] || table}」第 ${i + 1} 条的 ${key} ${ref} 找不到对应记录，现有数据未动`
        )
      }
    }
  }

  // 知识点引用：挂不上的题永远不会进薄弱点地图，这里拦下来比导进去后"莫名消失"好
  const kpRows = Array.isArray(data.knowledgePoints) ? data.knowledgePoints : null
  const kpIds = new Set(kpRows ? kpRows.map((k) => k.id) : [])
  if (kpRows) {
    for (let i = 0; i < data.problems.length; i++) {
      const ref = data.problems[i].knowledgePointId
      if (ref !== undefined && ref !== null && !kpIds.has(ref)) {
        throw new Error(
          `「题目」第 ${i + 1} 条的知识点 ${ref} 找不到对应记录，现有数据未动`
        )
      }
    }
    // 掌握度分量必须都是 [0,1] 里的数：手改坏一个字段，calcMastery 会算出 NaN，
    // 而 NaN 一路走到分档里就成了"已掌握"——坏数据被当成好成绩
    for (let i = 0; i < kpRows.length; i++) {
      const parts = kpRows[i].masteryParts
      if (parts === undefined || parts === null) continue
      if (!isPlainObject(parts)) {
        throw new Error(`「知识点」第 ${i + 1} 条的掌握度分量不是对象，现有数据未动`)
      }
      for (const key of ['recent', 'completion', 'stageProgress']) {
        const v = parts[key]
        if (v === undefined || v === null) continue
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) {
          throw new Error(
            `「知识点」第 ${i + 1} 条的掌握度分量 ${key} 不是 0~1 的数字，现有数据未动`
          )
        }
      }
      // 手改成一个极大的宽限期，掌握度就永远不衰减了
      const grace = parts.graceDays
      if (grace !== undefined && grace !== null) {
        if (typeof grace !== 'number' || !Number.isFinite(grace) || grace < 0 || grace > 400) {
          throw new Error(
            `「知识点」第 ${i + 1} 条的宽限期不是 0~400 的数字，现有数据未动`
          )
        }
      }
    }
  }

  // 排期只有两种：普通四档任务与掌握后的保持复查；档位只能是 0~3
  for (let i = 0; i < data.reviews.length; i++) {
    const r = data.reviews[i]
    const kind = r.kind
    if (kind !== undefined && kind !== null && kind !== 'maintenance') {
      throw new Error(`「排期」第 ${i + 1} 条的 kind 无法识别（${kind}），现有数据未动`)
    }
    if (r.stage !== undefined && r.stage !== null) {
      if (!Number.isInteger(r.stage) || r.stage < 0 || r.stage > 3) {
        throw new Error(`「排期」第 ${i + 1} 条的档位不是 0~3 的整数，现有数据未动`)
      }
    }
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
