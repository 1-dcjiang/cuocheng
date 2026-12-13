/**
 * 卡点识别：同一个地方到底要反复几次才懂。
 *
 * 掌握度只回答"现在几分"，回答不了"这个点磨了几轮"。这里从
 * attempts（对错明细）、reviews（排期档位）、traces（过程与缺口）里
 * 把"反复"这件事算出来，供三处使用：
 *
 * - 详情页：告诉学生"这个知识点你已经复习 5 轮、答错 3 次、退档 2 次"
 * - AI 教练：把这几条证据交给模型，让它指出反复卡在哪一步，而不是泛泛说"多练"
 * - 周报：挑出本周最费劲的两三个点，写进下周重点
 *
 * 全是纯函数，不碰数据库，口径可单测。
 */

/** 判定"需要好几次才懂"的门槛。数值是工程先验，不是考试标准 */
export const STRUGGLE_THRESHOLDS = {
  wrong: 2,
  revealed: 1,
  demotions: 1,
  // 轮数门槛必须伴随"翻过车"，见 struggleOf：四档走完本来就是 4 轮
  rounds: 4,
  wrongStreak: 2
}

const DAY = 86400000

function chronological(attempts) {
  return [...(Array.isArray(attempts) ? attempts : [])]
    .filter((a) => a && a.createdAt)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
}

/** 最长连续答错。中间答对一次就重开，衡量的是"卡住不断"。入参需已按时间排好 */
export function longestWrongStreak(attempts) {
  let cur = 0
  let max = 0
  for (const a of Array.isArray(attempts) ? attempts : []) {
    if (!a) continue
    if (a.correct === true) cur = 0
    else {
      cur += 1
      if (cur > max) max = cur
    }
  }
  return max
}

/**
 * 单个知识点的反复情况。
 *
 * @param {{knowledgePointId:number, name?:string, attempts:Array, traces?:Array, now?:Date}} input
 *   attempts：该知识点下所有作答（含 correct / createdAt / revealed）
 *   traces：该知识点相关的过程记录（取 demoted / stale 计数）
 * @returns {{needsRounds:boolean, rounds:number, wrong:number, revealed:number,
 *            demotions:number, stale:number, wrongStreak:number, days:number,
 *            score:number, evidence:string[], headline:string}}
 */
export function struggleOf({ knowledgePointId = null, name = '', attempts = [], traces = [], now = new Date() } = {}) {
  const list = chronological(attempts)
  const rounds = list.length
  // 看答案的作答在库里也记成 correct=false，但它单独算"看答案"，不能同时再算一次"答错"，
  // 否则同一轮会在证据与排序分里被数两遍
  const wrong = list.filter((a) => a.correct !== true && a.revealed !== true).length
  const revealed = list.filter((a) => a.revealed === true).length
  const traceList = Array.isArray(traces) ? traces : []
  const demotions = traceList.filter((t) => t.recordKind === 'trace' && t.step === 'demoted').length
  const stale = traceList.filter((t) => t.recordKind === 'trace' && t.step === 'stale').length
  const wrongStreak = longestWrongStreak(list)

  let days = 0
  if (rounds >= 2) {
    days = Math.max(0, Math.round((new Date(list[rounds - 1].createdAt) - new Date(list[0].createdAt)) / DAY))
  } else if (rounds === 1) {
    days = Math.max(0, Math.round((new Date(now) - new Date(list[0].createdAt)) / DAY))
  }

  const evidence = []
  if (wrong >= STRUGGLE_THRESHOLDS.wrong) evidence.push(`同一处答错 ${wrong} 次`)
  if (revealed >= STRUGGLE_THRESHOLDS.revealed) evidence.push(`看答案 ${revealed} 次`)
  if (demotions >= STRUGGLE_THRESHOLDS.demotions) evidence.push(`排期退档 ${demotions} 次`)
  if (stale > 0) evidence.push(`有 ${stale} 次是放太久忘了`)
  if (wrongStreak >= STRUGGLE_THRESHOLDS.wrongStreak) evidence.push(`连续答错 ${wrongStreak} 次`)

  // 轮数本身不说明"磨"：一道题走完四档正好 4 轮，全是答对也会凑够门槛，
  // 于是周报对着一个已经掌握的点说"先讲透、别加新题"。轮数只在伴随翻车时才作数
  const stumbled = wrong > 0 || revealed > 0 || demotions > 0 || stale > 0
  if (rounds >= STRUGGLE_THRESHOLDS.rounds && stumbled) evidence.push(`共复习 ${rounds} 轮`)

  const needsRounds =
    wrong >= STRUGGLE_THRESHOLDS.wrong ||
    revealed >= STRUGGLE_THRESHOLDS.revealed ||
    demotions >= STRUGGLE_THRESHOLDS.demotions ||
    (rounds >= STRUGGLE_THRESHOLDS.rounds && stumbled) ||
    wrongStreak >= STRUGGLE_THRESHOLDS.wrongStreak

  // 排序分：错和看答案最费劲，退档次之，轮数与跨度作为长期证据
  const score = wrong * 2 + revealed * 2 + demotions + rounds * 0.5 + Math.min(days, 30) * 0.1

  const headline = rounds === 0
    ? '还没复习过'
    : needsRounds
      ? `${name || '这个知识点'}：磨了 ${rounds} 轮才走到这一步${evidence.length ? `（${evidence.join('，')}）` : ''}`
      : `${name || '这个知识点'}：${rounds} 轮内基本稳住了`

  return {
    knowledgePointId,
    name,
    needsRounds,
    rounds,
    wrong,
    revealed,
    demotions,
    stale,
    wrongStreak,
    days,
    score: Math.round(score * 100) / 100,
    evidence,
    headline
  }
}

/** 多知识点排序：先看"是否反复"，再看分数 */
export function rankStruggles(items = []) {
  return [...items]
    .filter((it) => it && it.rounds > 0)
    .sort((a, b) => Number(b.needsRounds) - Number(a.needsRounds) || b.score - a.score)
}

/**
 * 给 AI 的上下文：只说证据，不给结论。
 * 题干与错因可以发（归因本来就要发），但不带学生姓名、不带整段原话。
 */
export function struggleContext(item) {
  if (!item) return ''
  const parts = [
    `知识点：${item.name || '未命名'}`,
    `复习轮数：${item.rounds}`,
    `答错：${item.wrong} 次`,
    `看答案：${item.revealed} 次`,
    `退档：${item.demotions} 次`,
    `最长连续答错：${item.wrongStreak} 次`,
    `跨度：${item.days} 天`
  ]
  return parts.join('；')
}