import { db, SCHEMA_VERSION } from './db.js'
import { addDays, buildDailyQueue, DEFAULT_DAILY_LIMIT, endOfDay, MAX_INTERVAL, REVEAL_STAGE_INDEX, startOfDay, STAGES, STALE_AFTER_DAYS, nextDueDate } from './schedule.js'
import { bandOf, calcMastery, masteryNow, recentAccuracy, stageProgressOf } from './mastery.js'
import { anchorKeyOf, buildGap, buildSnapshot, buildTrace, dedupeKeyOf, stageLabel, stepLabel, traceFromAnswer } from './guardrails.js'

const toISO = (d) => new Date(d).toISOString()

/** 某个知识点下的作答、排期完成情况，供掌握度计算 */
async function loadKnowledgePointStats(kpId, now = new Date()) {
  // 全部走索引：每次作答都整表 toArray，题量上来后提交会明显变慢
  const problems = await db.problems.where('knowledgePointId').equals(kpId).toArray()
  const pids = problems.map((p) => p.id)
  if (!pids.length) return { problems: [], reviews: [], attempts: [], totalReviews: 0, doneReviews: 0 }
  const reviews = await db.reviews.where('problemId').anyOf(pids).toArray()
  const rids = reviews.map((r) => r.id)
  const attempts = rids.length ? await db.attempts.where('reviewId').anyOf(rids).toArray() : []
  // 完成率只看"已经到期"的排期。把刚生成、还没到点的排期算进分母，
  // 会让完成率永久被拉低，掌握度也跟着偏低
  const dueReviews = reviews.filter((r) => new Date(r.dueDate) <= endOfDay(now))
  return {
    problems,
    reviews,
    attempts,
    totalReviews: dueReviews.length,
    doneReviews: dueReviews.filter((r) => r.status === 'done').length
  }
}

/** 每题当前所在的档位（取最新一条排期；同时间戳时取 id 大的，即刚写入的那条） */
function latestStageByProblem(reviews = []) {
  const latest = new Map()
  for (const r of reviews) {
    const prev = latest.get(r.problemId)
    if (!prev) {
      latest.set(r.problemId, r)
      continue
    }
    const a = new Date(r.createdAt).getTime()
    const b = new Date(prev.createdAt).getTime()
    if (a > b || (a === b && (r.id ?? 0) > (prev.id ?? 0))) latest.set(r.problemId, r)
  }
  const out = new Map()
  for (const [pid, r] of latest) out.set(pid, r.stage ?? 0)
  return out
}

/**
 * 知识点层面的档位进度与宽限期。
 *
 * 不能只看"最后答的那道题"：一个知识点下 A 题已掌握、B 题还在第 1 档，
 * 最后答 A 就会把整个知识点抬到 1.0、再给 30 天宽限，B 逾期了地图也不催；
 * 最后答 B 又会把已掌握的 A 拖到 0.25。档位取平均，宽限期取最近的一条待做排期。
 *
 * @param {{problems:Array, reviews:Array}} stats
 * @param {{problemId?:number, stageIndex?:number}} override 刚作答的那道题用哪个档位（作答前/后）
 * @param {Date} now 宽限期从哪一天算起（默认今天；回填旧数据时传 masteryAt）
 */
function stageAndGraceOf(stats, { problemId = null, stageIndex = null } = {}, now = new Date(), graceFrom = now) {
  const latest = latestStageByProblem(stats.reviews)
  const list = Array.isArray(stats.problems) ? stats.problems : []
  let sum = 0
  let count = 0
  for (const p of list) {
    const stage = p.id === problemId && stageIndex != null ? stageIndex : latest.get(p.id) ?? 0
    sum += stageProgressOf(stage)
    count++
  }
  const stageProgress = count ? sum / count : 1

  const pendings = stats.reviews.filter((r) => r.status !== 'done')
  let graceDays = 0
  if (pendings.length) {
    const nearest = pendings.reduce((min, r) => {
      const t = new Date(r.dueDate).getTime()
      return Number.isNaN(t) ? min : Math.min(min, t)
    }, Infinity)
    if (Number.isFinite(nearest)) {
      graceDays = Math.max(
        0,
        Math.round((startOfDay(new Date(nearest)) - startOfDay(graceFrom)) / 86400000)
      )
    }
  }
  return { stageProgress, graceDays }
}

/**
 * 今天已经补做了几道逾期题：今天的作答里，有几条对应的排期到期日在今天之前。
 * "逾期最多补三道"要按天算，不能每刷新一次就重新给三个名额——
 * 否则补完三道再刷新，第四道又顶上来，学生做完"今天的 5 道"还冒出第 6 道。
 */
async function countOverdueDoneToday(today) {
  const start = startOfDay(today)
  const todays = await db.attempts.where('createdAt').aboveOrEqual(toISO(start)).toArray()
  if (!todays.length) return 0
  const reviews = await db.reviews.bulkGet(todays.map((a) => a.reviewId))
  return reviews.filter((r) => r && new Date(r.dueDate) < start).length
}

/**
 * 今日队列。逾期优先、到期其次、掌握度低优先，逾期每天最多补三道（含今天已补的）。
 */
export async function loadTodayQueue({ limit = DEFAULT_DAILY_LIMIT, today = new Date() } = {}) {
  const reviews = await db.reviews.filter((r) => r.status !== 'done').toArray()
  const due = reviews.filter((r) => new Date(r.dueDate) <= endOfDay(today))

  const problems = await db.problems.bulkGet(due.map((r) => r.problemId))
  const problemById = new Map(problems.filter(Boolean).map((p) => [p.id, p]))

  const kps = await db.knowledgePoints.toArray()
  const kpById = new Map(kps.map((k) => [k.id, k]))

  const items = due
    .map((r) => {
      const p = problemById.get(r.problemId)
      const kp = p?.knowledgePointId ? kpById.get(p.knowledgePointId) : null
      return {
        reviewId: r.id,
        dueDate: r.dueDate,
        stage: r.stage,
        kind: r.kind ?? null,
        overdue: new Date(r.dueDate) < startOfDay(today),
        problem: p,
        kpName: kp?.name || '未标注知识点',
        module: p?.module || '未分类',
        // 排序用的是"此刻"的掌握度，不是库里存的那个数字
        mastery: kp ? masteryNow(kp, today) : 0.5
      }
    })
    .filter((it) => it.problem)

  const q = buildDailyQueue(items, { limit, today, overdueDone: await countOverdueDoneToday(today) })
  return { ...q, totalDue: items.length }
}

/**
 * 提交一次作答：记作答、结掉本条排期、按规则生成下一条。
 * 走到最后一档并答对，视为掌握，改排一道低频保持复查（MAX_INTERVAL 天后），不再逐档升。
 * 掌握只是"以后考得少了"，不是"从此不考"——屏幕上还在按时间衰减的数字，
 * 队列里必须有对应的事可做，否则地图与周报在催一件做不了的事。
 *
 * revealed=true：学生点过"看答案"。见过答案之后"做对了"说明不了什么，
 * 所以恒定记成未掌握，按第 3 档（7 天）重排——不退回明天，也不当场判掌握。
 */
export async function submitAnswer({ reviewId, correct, duration = 0, revealed = false }) {
  // 多步写入必须原子：中途失败会留下"作答已记、排期没结"的脏数据
  return db.transaction('rw', db.reviews, db.attempts, db.problems, db.knowledgePoints, db.traces, async () => {
    const review = await db.reviews.get(reviewId)
    if (!review) throw new Error('排期记录不存在')
    // 防止第二个标签页或旧页面重复提交同一条排期
    if (review.status === 'done') throw new Error('这条复习已经提交过了')

    const now = new Date()
    const isCorrect = correct === true && !revealed
    await db.attempts.add({
      reviewId,
      correct: isCorrect,
      duration,
      ...(revealed ? { revealed: true } : {}),
      createdAt: toISO(now)
    })
    await db.reviews.update(reviewId, {
      status: 'done',
      result: revealed ? 'revealed' : isCorrect ? 'correct' : 'wrong'
    })

    // 欠太久（>14 天）说明已经忘了，不按原档位继续，回到第一档重排。
    // 保持复查例外：它本身就是 30 天一次，晚到两周做对了不该被判成"忘了重学"，
    // 晚到才做错的话，下面的答错分支自然会把档位退下来
    const isMaintenance = review.kind === 'maintenance'
    const overdueDays = Math.round((startOfDay(now) - startOfDay(review.dueDate)) / 86400000)
    const stale = !isMaintenance && overdueDays > STALE_AFTER_DAYS
    let stageIndex
    let dueDate
    if (revealed) {
      stageIndex = REVEAL_STAGE_INDEX
      dueDate = addDays(startOfDay(now), STAGES[REVEAL_STAGE_INDEX])
    } else {
      ;({ stageIndex, dueDate } = nextDueDate({
        stageIndex: stale ? 0 : (review.stage ?? 0),
        correct: isCorrect,
        from: now
      }))
    }
    // "走满四档"是在第四档（14 天）上答对，不是被升到第四档就算：
    // 原先按升档后的下标判，第三档答对就直接判掌握，14 天那一档从来没真考过
    const atLastStage = (review.stage ?? 0) >= STAGES.length - 1
    const mastered = isCorrect && !stale && atLastStage

    if (!mastered) {
      await db.reviews.add({
        problemId: review.problemId,
        dueDate: toISO(dueDate),
        stage: stageIndex,
        status: 'pending',
        result: null,
        createdAt: toISO(now)
      })
    } else {
      // 掌握不是终点，是"低频保持"。原先走满四档就不再生排期，
      // 但地图与周报照样按时间衰减：于是知识点在地图上转黄转红、周报喊"重点巩固"，
      // 今日队列里却永远没有这道题，学生看到提醒也无处可做。
      // 每 MAX_INTERVAL（30 天）复查一次：到期就出现在队列里，答对续期，答错退回第 3 档。
      await db.reviews.add({
        problemId: review.problemId,
        dueDate: toISO(addDays(startOfDay(now), MAX_INTERVAL)),
        stage: STAGES.length - 1,
        status: 'pending',
        result: null,
        createdAt: toISO(now),
        kind: 'maintenance'
      })
    }

    const problem = await db.problems.get(review.problemId)
    if (mastered && problem) {
      await db.problems.update(problem.id, { status: 'mastered' })
    } else if (problem?.status === 'mastered') {
      // 保持复查答错（或欠太久被重置）时，题目要回到"在学"，
      // 否则它带着 mastered 标记继续出现在队列里，状态自相矛盾
      await db.problems.update(problem.id, { status: 'active' })
    }

    // 过程护栏：结果已经记在 attempts 里，这里只补"怎么走到这一步"的过程与缺口，
    // 不重复算分、不改排期。写在同一事务里，避免答完题却丢了过程记录
    const prevStageIndex = review.stage ?? 0
    const { steps, gaps } = traceFromAnswer({
      correct: isCorrect,
      revealed: !!revealed,
      stale,
      mastered,
      maintenance: isMaintenance && isCorrect,
      prevStageIndex,
      stageIndex
    })
    const anchor = {
      anchorKind: 'problem',
      anchorId: review.problemId,
      reviewId,
      knowledgePointId: problem?.knowledgePointId ?? null,
      now
    }
    for (const step of steps) {
      await db.traces.add(
        buildTrace({
          ...anchor,
          step,
          summary: step === 'revealed' ? '看过答案再作答，做对也不算过关' : stepLabel(step)
        })
      )
    }
    for (const gap of gaps) {
      await db.traces.add(buildGap({ ...anchor, ...gap }))
    }

    let mastery = null
    if (problem?.knowledgePointId) {
      const kp = await db.knowledgePoints.get(problem.knowledgePointId)
      if (kp) {
        const stats = await loadKnowledgePointStats(kp.id, now)
        // 档位进度要算进掌握度：不然新题第 1 档答对一次就是满分，
        // 地图上写着"已掌握"，而按规则走满四档才算掌握。
        // 答对、没被重置时按"作答前"的档位算（那一档是这轮真正考过的档）；
        // 答错 / 看答案 / 逾期重置时按作答后的档位算——否则第 4 档答错被退回第 3 档，
        // p 还挂在 1.0 上，地图显示"扎实"，跟排期自相矛盾
        const answeredStage =
          isCorrect && !stale ? prevStageIndex : stageIndex
        const { stageProgress, graceDays } = stageAndGraceOf(
          stats,
          { problemId: review.problemId, stageIndex: answeredStage },
          now
        )
        const parts = {
          recent: recentAccuracy(stats.attempts),
          completion: stats.totalReviews > 0 ? stats.doneReviews / stats.totalReviews : 0,
          stageProgress,
          graceDays
        }
        // 刚复习完，距上次复习为 0，衰减项取满；R、C、p 与宽限期存下来，
        // 读的时候用 masteryNow() 按当前时间重算衰减，避免存下来的数字"永不老化"
        mastery = calcMastery({
          recentAccuracy: parts.recent,
          completionRate: parts.completion,
          stageProgress,
          daysSinceReview: 0
        })
        // 写之前先按"此刻"取一次旧档位：库里的 mastery 是不含衰减的旧值，
        // 直接拿它分档会在跨档边界上判错
        const prevBand = bandOf(masteryNow(kp, now))
        const nextBand = bandOf(mastery)
        await db.knowledgePoints.update(kp.id, {
          mastery,
          masteryParts: parts,
          masteryAt: toISO(now),
          lastReviewAt: toISO(now)
        })
        // 只有真的跨档才留阶段快照，同一档反复写只会把时间线刷成一堆重复
        if (prevBand !== nextBand) {
          const snapshot = buildSnapshot({
            anchorKind: 'kp',
            anchorId: kp.id,
            knowledgePointId: kp.id,
            stage: nextBand,
            summary: `${stageLabel(prevBand)} → ${stageLabel(nextBand)}`,
            metrics: { mastery },
            now
          })
          const snapshotId = await db.traces.add(snapshot)
          const stale_snapshots = await db.traces
            .where('anchorKey')
            .equals(snapshot.anchorKey)
            .filter((r) => dedupeKeyOf(r) === dedupeKeyOf(snapshot) && r.id !== snapshotId)
            .toArray()
          for (const r of stale_snapshots) await db.traces.delete(r.id).catch(() => {})
        }
      }
    }

    return { dueDate, mastered, mastery, stale, revealed: !!revealed }
  })
}

const normalizeName = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase()

/**
 * 把"知识点"落到一条 knowledgePoints 记录上：优先用 id；只给名字时复用同名的，没有就新建。
 * 录题页只存了 AI 给的知识点名（kpCandidates），knowledgePointId 入库时是 null——
 * 如果不在这里落成 id，题目永远挂不到知识点上，薄弱点地图与掌握度统计就全是空的。
 * 必须在 confirmAttribution 的事务内调用（读-判重-写要么都成，要么都不成）。
 */
async function resolveKnowledgePoint({ id, name, module }) {
  const clean = typeof name === 'string' ? name.trim() : ''
  const n = Number(id)
  const hasId = id != null && id !== '' && Number.isInteger(n) && n >= 0
  // 显式给了名字、且这个名字确实是库里已有的知识点，就以名字为准：
  // 否则学生把题改挂到"移项"上，却因为题目已带旧 id 而被忽略，等于白改。
  // 名字对不上任何已有知识点时退回 id：AI 建议的名字常和库里差一两个字，
  // 一律按新名字建点会让地图上长出一堆近似重复的知识点。
  if (clean) {
    const all = await db.knowledgePoints.toArray()
    const key = normalizeName(clean)
    const mod = module || null
    // 先找同模块同名的，再放宽到同名；初中数学同名知识点极少，宁可合并也不要"移项"建出三条
    const found =
      all.find((k) => normalizeName(k.name) === key && (k.module || null) === mod) ||
      all.find((k) => normalizeName(k.name) === key)
    if (found) return found
  }
  if (hasId) {
    const kp = await db.knowledgePoints.get(n)
    if (kp) return kp
  }
  if (!clean) return null
  const mod = module || null
  const newId = await db.knowledgePoints.add({
    module: mod || '未分类',
    name: clean,
    mastery: null,
    masteryParts: null,
    masteryAt: null,
    lastReviewAt: null
  })
  return { id: newId, name: clean, module: mod || '未分类' }
}

/**
 * 学生确认错因：落库、题目转 active、生成第一条排期。
 * knowledgePointId 与 knowledgePointName 二选一（都没有则沿用题目原有的），见 resolveKnowledgePoint。
 */
export async function confirmAttribution({
  problemId,
  causes,
  knowledgePointId = null,
  knowledgePointName = '',
  module = null
}) {
  // 归因、题目状态、首条排期三者要么一起写成，要么都不写
  return db.transaction('rw', db.attributions, db.problems, db.reviews, db.knowledgePoints, db.traces, async () => {
    const now = new Date()
    const problem = await db.problems.get(problemId)
    if (!problem) throw new Error('题目不存在或已被删除')

    const existing = await db.attributions.where('problemId').equals(problemId).first()
    // 调用方传进来的可能是 Vue 的响应式对象（Proxy），IndexedDB 无法结构化克隆，
    // 必须在写库前摊平成纯数据
    const plainCauses = (Array.isArray(causes) ? causes : []).map((c) => ({
      type: c.type,
      label: c.label ?? '',
      reason: typeof c.reason === 'string' ? c.reason : '',
      knowledgePointId: c.knowledgePointId ?? null
    }))
    const kp = await resolveKnowledgePoint({
      id: knowledgePointId ?? problem.knowledgePointId ?? plainCauses[0]?.knowledgePointId ?? null,
      name: knowledgePointName,
      module: module ?? problem.module ?? null
    })
    const kpId = kp?.id ?? null
    const payload = {
      problemId,
      knowledgePointId: kpId,
      causes: plainCauses,
      confirmed: true,
      confirmedAt: toISO(now)
    }
    if (existing) await db.attributions.update(existing.id, payload)
    else await db.attributions.add({ ...payload, confidence: 0 })

    await db.problems.update(problemId, { status: 'active', knowledgePointId: kpId })

    // 只看还没做的排期：题目若已走完四档（mastered）又被重新确认，
    // 必须重新排第一档，否则会留下一道 active 却永远不再出现在队列里的题。
    // 现在掌握的题会挂着一条 30 天保持复查，那种也要被拉回第一档——
    // 光有"待做"不够，档位也得重来，不然一个月后才考，等于没重学
    const wasMastered = problem.status === 'mastered'
    const pendingReview = await db.reviews
      .where('problemId')
      .equals(problemId)
      .filter((r) => r.status !== 'done')
      .first()
    const firstDue = addDays(startOfDay(now), STAGES[0])
    if (!pendingReview) {
      await db.reviews.add({
        problemId,
        dueDate: toISO(firstDue),
        stage: 0,
        status: 'pending',
        result: null,
        createdAt: toISO(now)
      })
    } else if (wasMastered) {
      await db.reviews.update(pendingReview.id, {
        stage: 0,
        dueDate: toISO(firstDue),
        kind: null
      })
      // 学生自己说"这题我还是不会"：掌握度里的档位与宽限期也得一起退回，
      // 否则地图上还挂着"已掌握 + 30 天后才复查"的旧口径
      if (kpId != null) {
        const kp = await db.knowledgePoints.get(kpId)
        if (kp?.masteryParts) {
          await db.knowledgePoints.update(kpId, {
            masteryParts: {
              ...kp.masteryParts,
              stageProgress: stageProgressOf(0),
              graceDays: STAGES[0]
            },
            masteryAt: toISO(now)
          })
        }
      }
    }

    // 确认错因本身就是一次学习动作：记一条轨迹，并把"错因没确认"的缺口收掉。
    // 缺口留着只会让"今天该补什么"越堆越多，学生说清了就该消解
    await db.traces.add(
      buildTrace({
        anchorKind: 'problem',
        anchorId: problemId,
        knowledgePointId: kpId,
        step: 'attributed',
        summary: `确认错因：${plainCauses.map((c) => c.label).filter(Boolean).join(' + ') || '未标注'}`,
        now
      })
    )
    const openGaps = await db.traces
      .where('anchorKey')
      .equals(anchorKeyOf('problem', problemId))
      .filter((r) => r.recordKind === 'gap' && !r.resolvedAt && r.gapKind === 'unattributed')
      .toArray()
    for (const g of openGaps) await db.traces.update(g.id, { resolvedAt: toISO(now) })

    return { firstDueDate: firstDue, knowledgePointId: kpId, knowledgePointName: kp?.name ?? '' }
  })
}

/**
 * 给"已掌握但没有待做排期"的题补一条保持复查。
 *
 * v0.1.4 及以前走满四档就不再生成排期，从那个版本升上来、或导入那时导出的档案，
 * 会留下一批 status === 'mastered' 却永远不进队列的题——地图照样按时间转黄，
 * 学生却无事可做。这里不区分来源，缺就补，补过了就是幂等的（有待做排期就跳过）。
 *
 * 基准取"这题最后一次作答"和"今天"里较晚的那个：一道三个月前就掌握的题，
 * 升上来不该再等满 30 天才复查
 */
async function addMissingMaintenance(today = new Date()) {
  const mastered = await db.problems.where('status').equals('mastered').toArray()
  if (!mastered.length) return 0
  let added = 0
  for (const p of mastered) {
    const pending = await db.reviews
      .where('problemId')
      .equals(p.id)
      .filter((r) => r.status !== 'done')
      .count()
    if (pending) continue
    const base = await lastAnsweredAt(p.id, today)
    // 到期日 = max(今天, 最后作答 + 30)：三个月前掌握的题，升上来应当今天就该复查，
    // 而不是再等满 30 天；刚掌握、只是缺排期的题，才按 30 天后算
    const due = new Date(
      Math.max(
        startOfDay(today).getTime(),
        addDays(startOfDay(base), MAX_INTERVAL).getTime()
      )
    )
    await db.reviews.add({
      problemId: p.id,
      dueDate: toISO(due),
      stage: STAGES.length - 1,
      status: 'pending',
      result: null,
      createdAt: toISO(today),
      kind: 'maintenance'
    })
    added++
  }
  return added
}

export async function ensureMaintenanceSchedules(today = new Date()) {
  return db.transaction('rw', db.problems, db.reviews, db.attempts, () =>
    addMissingMaintenance(today)
  )
}

/** 该题最后一次作答时间；没有任何作答就退回传进来的兜底值 */
async function lastAnsweredAt(problemId, fallback) {
  const reviews = await db.reviews.where('problemId').equals(problemId).toArray()
  const rids = reviews.map((r) => r.id).filter((id) => id != null)
  if (!rids.length) return fallback
  const attempts = await db.attempts.where('reviewId').anyOf(rids).toArray()
  let max = 0
  for (const a of attempts) {
    const t = new Date(a.createdAt).getTime()
    if (Number.isFinite(t) && t > max) max = t
  }
  return max ? new Date(max) : fallback
}

/**
 * 回填 v0.1.5 及以前的 masteryParts。
 *
 * 那时只存了 recent / completion，读的时候 stageProgress 默认 1、graceDays 默认 0：
 * 于是一个"第 1 档只答对过一次"的知识点，升级后照样显示满分；
 * 已掌握的点也没有宽限期，30 天窗口里提前转黄。
 * 缺哪个补哪个，两个都在就跳过（幂等判据）。
 *
 * @returns {Promise<number>} 补了几个知识点
 */
async function backfillMasteryParts(now = new Date()) {
  const kps = await db.knowledgePoints.toArray()
  let filled = 0
  for (const kp of kps) {
    const parts = kp.masteryParts
    if (!parts) continue
    const hasStage = Number.isFinite(parts.stageProgress)
    const hasGrace = Number.isFinite(parts.graceDays)
    if (hasStage && hasGrace) continue
    const stats = await loadKnowledgePointStats(kp.id, now)
    if (!stats.reviews.length) continue
    const at = kp.masteryAt ? new Date(kp.masteryAt) : now
    const computed = stageAndGraceOf(stats, {}, now, at)
    await db.knowledgePoints.update(kp.id, {
      masteryParts: {
        ...parts,
        stageProgress: hasStage ? parts.stageProgress : computed.stageProgress,
        graceDays: hasGrace ? parts.graceDays : computed.graceDays
      }
    })
    filled++
  }
  return filled
}

const DATA_REV_KEY = 'dataRev'

/**
 * 数据迁移：meta.dataRev 小于 SCHEMA_VERSION 时依次补齐。
 *
 * 只改派生字段与缺失的排期行，不动作答与归档数据：
 * - v3：masteryParts 回填 stageProgress / graceDays；给存量已掌握题补保持复查
 *
 * 启动时跑一次、导入档案后跑一次。失败不影响打开应用，下次启动会重试
 * （dataRev 只在全部步骤成功后才写）。
 */
export async function runDataMigrations(now = new Date()) {
  return db.transaction(
    'rw',
    [db.problems, db.reviews, db.attempts, db.knowledgePoints, db.meta],
    async () => {
      const rec = await db.meta.get(DATA_REV_KEY)
      const applied = Number(rec?.value) || 0
      if (applied >= SCHEMA_VERSION) return { from: applied, filled: 0, scheduled: 0 }
      const filled = await backfillMasteryParts(now)
      const scheduled = await addMissingMaintenance(now)
      await db.meta.put({ key: DATA_REV_KEY, value: SCHEMA_VERSION })
      return { from: applied, filled, scheduled }
    }
  )
}

export async function countPendingConfirm() {
  return db.problems.filter((p) => p.status === 'pending_confirm').count()
}

/** 待确认错因的题目列表（按创建先后），用于逐道确认 */
export async function listPendingProblems() {
  const list = await db.problems.filter((p) => p.status === 'pending_confirm').toArray()
  return list.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)).map((p) => p.id)
}

/**
 * 今日进度。存在 meta 里，跨刷新保持——
 * 否则关掉页面再进来，进度环回到 0%，学生会以为白做了。
 */
const PROGRESS_KEY = 'todayProgress'

function dayKey(date = new Date()) {
  const d = startOfDay(date)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export async function ensureTodayProgress(queueSize, today = new Date()) {
  return db.transaction('rw', db.meta, async () => {
    const key = dayKey(today)
    const rec = await db.meta.get(PROGRESS_KEY)
    if (!rec || rec.date !== key) {
      const fresh = { key: PROGRESS_KEY, date: key, total: queueSize, done: 0 }
      await db.meta.put(fresh)
      return fresh
    }
    // 同一天再次打开：队列因完成而变短，总量应保持不变。
    // 注意不能用 done + queueSize：顺延题被顶上队列后会被算两遍，分母越滚越大
    const total = Math.max(rec.total, rec.done, queueSize)
    if (total !== rec.total) await db.meta.put({ ...rec, total })
    return { total, done: rec.done }
  })
}

export async function markAnsweredToday(today = new Date()) {
  return db.transaction('rw', db.meta, async () => {
    const key = dayKey(today)
    const rec = await db.meta.get(PROGRESS_KEY)
    if (!rec || rec.date !== key) {
      // 跨过零点后的第一道：进度记录还是昨天的，不能返回 null 让这道白做
      const fresh = { key: PROGRESS_KEY, date: key, total: 1, done: 1 }
      await db.meta.put(fresh)
      return fresh
    }
    const done = rec.done + 1
    const total = Math.max(rec.total, done)
    await db.meta.put({ ...rec, done, total })
    return { total, done }
  })
}
