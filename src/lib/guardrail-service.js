import { db } from './db.js'
import {
  DEFAULT_LIMIT,
  anchorKeyOf,
  buildGap,
  buildSnapshot,
  buildTrace,
  dedupeKeyOf,
  filterRecords,
  isExpired,
  project
} from './guardrails.js'

const toISO = (d) => new Date(d).toISOString()

/**
 * 过程护栏的读写层。
 *
 * 写入都走事务：一条记录一个键，不做整表重写，
 * 所以并发写下两条不同记录不会互相覆盖（只有阶段快照会主动删旧的）。
 * 读失败时抛错，不降级成空列表——空列表再被写回，等于把过程记录抹掉。
 */

export async function recordTrace(input = {}) {
  const record = buildTrace(input)
  return db.transaction('rw', db.traces, async () => {
    const id = await db.traces.add(record)
    return { id, record: { ...record, id } }
  })
}

export async function recordGap(input = {}) {
  const record = buildGap(input)
  return db.transaction('rw', db.traces, async () => {
    const id = await db.traces.add(record)
    return { id, record: { ...record, id } }
  })
}

/**
 * 阶段快照：同一锚点同一档只留最新一条。
 * 先写新、成功后再删旧的——反过来一旦中途失败，旧快照也一起丢了。
 */
export async function recordSnapshot(input = {}) {
  const record = buildSnapshot(input)
  const key = dedupeKeyOf(record)
  return db.transaction('rw', db.traces, async () => {
    const id = await db.traces.add(record)
    const stale = await db.traces
      .where('anchorKey')
      .equals(record.anchorKey)
      .filter((r) => dedupeKeyOf(r) === key && r.id !== id)
      .toArray()
    for (const old of stale) {
      await db.traces.delete(old.id).catch(() => {})
    }
    return { id, record: { ...record, id }, replaced: stale.length }
  })
}

/** 一次事务里写多条：作答后往往既有轨迹又有缺口，中途失败不该只落一半 */
export async function recordBatch(entries = []) {
  const records = entries.map((entry) => {
    if (entry.recordKind === 'gap') return buildGap(entry)
    if (entry.recordKind === 'snapshot') return buildSnapshot(entry)
    return buildTrace(entry)
  })
  if (!records.length) return []
  return db.transaction('rw', db.traces, async () => {
    const ids = await db.traces.bulkAdd(records, { allKeys: true })
    return records.map((r, i) => ({ ...r, id: ids[i] }))
  })
}

export async function listRecords(opts = {}) {
  const rows = opts.anchorKind != null && opts.anchorId != null
    ? await db.traces.where('anchorKey').equals(anchorKeyOf(opts.anchorKind, opts.anchorId)).toArray()
    : await db.traces.toArray()
  const { total, items } = filterRecords(rows, { limit: DEFAULT_LIMIT, ...opts })
  return { total, items: items.map((r) => project(r, { full: !!opts.full })) }
}

/** 该锚点上还没消解的缺口，按时间倒序 */
export async function listOpenGaps({ anchorKind = 'problem', anchorId }) {
  const { items } = await listRecords({ anchorKind, anchorId, recordKind: 'gap', limit: 100 })
  return items.filter((r) => !r.resolvedAt)
}

export async function deleteRecord(id, opts = {}) {
  const n = Number(id)
  if (!Number.isInteger(n) || n <= 0) throw new Error('记录 id 不合法')
  return db.transaction('rw', db.traces, async () => {
    const rec = await db.traces.get(n)
    if (!rec) return { deleted: false }
    // 带锚点时必须对得上，防止传错 id 删掉别的题的记录
    if (opts.anchorKind != null && opts.anchorId != null) {
      if (rec.anchorKey !== anchorKeyOf(opts.anchorKind, opts.anchorId)) {
        throw new Error('这条记录不属于该题，拒绝删除')
      }
    }
    await db.traces.delete(n)
    return { deleted: true }
  })
}

/** 清空某锚点：题目被删或知识点合并时用 */
export async function purgeAnchor({ anchorKind, anchorId }) {
  const key = anchorKeyOf(anchorKind, anchorId)
  return db.transaction('rw', db.traces, async () => {
    const rows = await db.traces.where('anchorKey').equals(key).toArray()
    if (!rows.length) return { purged: 0 }
    await db.traces.bulkDelete(rows.map((r) => r.id))
    return { purged: rows.length }
  })
}

/**
 * 把缺口标记为已消解。确认错因后调用：学生说清了错在哪，
 * 这条"错因没确认"的缺口就该收掉，而不是留到 TTL 自己过期。
 */
export async function resolveGaps({ anchorKind = 'problem', anchorId, gapKind = null, now = new Date() }) {
  const key = anchorKeyOf(anchorKind, anchorId)
  return db.transaction('rw', db.traces, async () => {
    const rows = await db.traces
      .where('anchorKey')
      .equals(key)
      .filter((r) => r.recordKind === 'gap' && !r.resolvedAt && (gapKind ? r.gapKind === gapKind : true))
      .toArray()
    for (const r of rows) {
      await db.traces.update(r.id, { resolvedAt: toISO(now) })
    }
    return { resolved: rows.length }
  })
}

/**
 * 清理过期记录。单条坏记录跳过并继续，不中断整轮；
 * 一次最多删 limit 条，避免启动时长时间卡在学生面前。
 */
export async function pruneExpired({ now = new Date(), limit = 500 } = {}) {
  // 走 expiresAt 索引，只取该清的那几条；整表 toArray 在记录多时会把启动拖慢。
  // 索引里没有 null（阶段快照不过期，本来就不该被扫到），再按 isExpired 兜一次坏数据
  const size = Math.max(1, Number(limit) || 500)
  const candidates = await db.traces
    .where('expiresAt')
    .belowOrEqual(toISO(now))
    .limit(size)
    .toArray()
  const dead = candidates.filter((r) => isExpired(r, now))
  let removed = 0
  for (const r of dead) {
    try {
      await db.traces.delete(r.id)
      removed += 1
    } catch {
      // 单条删不掉就留着，下一轮再试
    }
  }
  return { removed, remaining: (await db.traces.count()) }
}

/** 某题的过程时间线，供详情页展示；默认不含原话片段 */
export async function problemTimeline(problemId, { limit = 10, full = false } = {}) {
  return listRecords({ anchorKind: 'problem', anchorId: problemId, limit, full })
}