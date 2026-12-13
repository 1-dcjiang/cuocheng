<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { countPendingConfirm, ensureTodayProgress, listPendingProblems, loadTodayQueue, markAnsweredToday, submitAnswer } from '../../lib/review-service'
import { dueLabel } from '../../lib/schedule'
import { objectUrlOf, revokeObjectUrl } from '../../lib/image'
import { seedDemo } from './seed'
import DetailPage from '../detail/DetailPage.vue'

const loading = ref(true)
const firstLoad = ref(true)
const items = ref([])
const meta = ref({ overdueTotal: 0, carriedOver: 0, postponed: 0, totalDue: 0 })
const answered = ref(0)
const startTotal = ref(0)
const pendingCount = ref(0)
const pendingIds = ref([])
const detailId = ref(null)
const detailReadonly = ref(false)
const toast = ref('')
const revealed = ref({})
// 题面原图的 objectURL，按 reviewId 存；刷新与卸载都要回收，否则一直占内存
const imageUrls = ref({})
// 点过"看答案"的卡片：答案已经露给你了，这道题就不能再自证"做对了"
const peeked = ref({})
const busy = ref(false)
const loadError = ref('')

const progress = computed(() => (startTotal.value ? Math.round((answered.value / startTotal.value) * 100) : 0))
const hasItems = computed(() => items.value.length > 0)
// 队列空了有两种情况：本来就没事干，或者今天的事干完了——文案必须分开
const allDone = computed(() => startTotal.value > 0 && answered.value >= startTotal.value)

// 同一时刻只能有一个计时器：连着答两道时，上一道的计时器会把新提示清掉
let toastTimer = null
function showToast(msg) {
  toast.value = msg
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toast.value = ''), 2600)
}

async function refresh({ silent = false } = {}) {
  if (!silent) loading.value = true
  loadError.value = ''
  try {
    const res = await loadTodayQueue()
    items.value = res.items
    meta.value = res
    rebuildImageUrls(res.items)
    // 进度存在本地，跨刷新保持；分母是"今天一共要做的"，不是剩下几道
    const p = await ensureTodayProgress(res.items.length)
    startTotal.value = p.total
    answered.value = p.done
    pendingCount.value = await countPendingConfirm()
  } catch (e) {
    loadError.value = e?.message || '读取本地数据失败，请刷新重试'
  } finally {
    loading.value = false
    firstLoad.value = false
  }
}

onMounted(refresh)

/** 换一批卡就先把上一批的 objectURL 全放掉，再按当前队列重建 */
function rebuildImageUrls(list) {
  for (const url of Object.values(imageUrls.value)) revokeObjectUrl(url)
  const next = {}
  for (const it of list || []) {
    const url = objectUrlOf(it.problem?.image)
    if (url) next[it.reviewId] = url
  }
  imageUrls.value = next
}

onBeforeUnmount(() => {
  for (const url of Object.values(imageUrls.value)) revokeObjectUrl(url)
  imageUrls.value = {}
})

/**
 * 下次什么时候见：按服务端返回的真实到期日算，不要写死"明天"。
 * 排期是"档位 + 答错再顺延一天"——第 1 档答错其实是 2 天后，第 4 档答错是 8 天后。
 * 换算是纯函数，放 schedule.js 里，有单测兜着文案。
 */
const whenNext = dueLabel

async function answer(item, correct) {
  if (busy.value) return
  busy.value = true
  try {
    const r = await submitAnswer({ reviewId: item.reviewId, correct })
    // 作答已经落库；进度环只是展示，它写失败不能反过来让学生以为"没提交成功"
    try {
      const p = await markAnsweredToday()
      if (p) {
        startTotal.value = p.total
        answered.value = p.done
      }
    } catch { /* 进度写失败忽略，下次打开会按队列重算 */ }
    showToast(
      r.stale
        ? '这道欠了太久，从头重新排。'
        : item.kind === 'maintenance'
          ? correct
            ? '保持复查通过，仍是已掌握，30 天后再看一眼。'
            : '保持复查没做对，先退回上一档重新练。'
          : r.mastered
            ? '四档走满，这个知识点记为已掌握，30 天后会有一次保持复查。'
            : correct
              ? `已记录。${whenNext(r.dueDate)}再复习一次。`
              : `已记录。${whenNext(r.dueDate)}再来一次。`
    )
    await refresh({ silent: true })
  } catch (e) {
    showToast(e?.message || '提交失败，请重试')
  } finally {
    busy.value = false
  }
}

/**
 * 看答案 = 放弃这道题的自证。
 * 点了就把这条排期静默结掉、七天后重考，界面上不再给"做对了"——
 * 学生已经知道答案了，再点"做对了"只是自欺，而且会把掌握度算虚高。
 * 不弹提示、不解释规则：说破了变成了说教，这里只想让"看答案"这件事有代价。
 */
async function toggleAnswer(item) {
  if (revealed.value[item.reviewId]) {
    revealed.value[item.reviewId] = false
    return
  }
  revealed.value[item.reviewId] = true
  if (peeked.value[item.reviewId]) return
  peeked.value[item.reviewId] = true
  try {
    await submitAnswer({ reviewId: item.reviewId, correct: false, revealed: true })
    try {
      const p = await markAnsweredToday()
      if (p) {
        startTotal.value = p.total
        answered.value = p.done
      }
    } catch { /* 进度写失败忽略 */ }
  } catch (e) {
    // 另一个标签页已经提交过：不打扰，直接按"看过了"处理
    if (/已经提交过/.test(e?.message || '')) return
    // 真的没提交成功：把"已看过"的状态退回来，否则卡片只剩"下一道"，
    // 这条排期其实还是 pending，学生刷新前再也作不了答
    peeked.value[item.reviewId] = false
    revealed.value[item.reviewId] = false
    showToast(e?.message || '读取答案失败，请刷新重试')
  }
}

async function loadDemo() {
  const seeded = await seedDemo()
  showToast(seeded ? '已载入示例数据' : '已有数据，不重复载入')
  await refresh()
}

async function openPending() {
  pendingIds.value = await listPendingProblems()
  detailReadonly.value = false
  detailId.value = pendingIds.value.shift() ?? null
}

async function onConfirmed() {
  detailId.value = null
  showToast('已确认错因，明天进入今日复习')
  await refresh({ silent: true })
  // 还有待确认的，接着弹下一道，不用学生再点一次
  if (pendingIds.value.length) {
    detailReadonly.value = false
    detailId.value = pendingIds.value.shift()
  }
}

function openProblem(item) {
  detailReadonly.value = true
  detailId.value = item.problem.id
}
</script>

<template>
  <div class="today">
    <header class="head">
      <div>
        <h1>今日复习</h1>
        <p class="sub">{{ startTotal ? `${answered} / ${startTotal} 道` : '还没有任务' }}</p>
      </div>
      <div class="ring" :style="{ '--p': progress + '%' }">
        <span>{{ progress }}%</span>
      </div>
    </header>

    <p v-if="meta.overdueTotal > meta.carriedOver" class="notice">
      <template v-if="meta.carriedOver === 0">
        还有 {{ meta.overdueTotal }} 道逾期，今天的补做名额已经用完，明天接着补——不让任务一次压垮你。
      </template>
      <template v-else>
        有 {{ meta.overdueTotal }} 道逾期，今天只补 {{ meta.carriedOver }} 道，其余顺延——不让任务一次压垮你。
      </template>
    </p>
    <p v-else-if="meta.overdueTotal > 0" class="notice">
      先清掉 {{ meta.overdueTotal }} 道欠账。
    </p>

    <button v-if="pendingCount > 0" class="pending" @click="openPending">
      有 {{ pendingCount }} 道新题待确认错因，点这里确认
    </button>

    <p v-if="loadError" class="notice error">{{ loadError }}</p>

    <p v-if="loading && firstLoad" class="empty">读取中…</p>

    <template v-else-if="hasItems">
      <article v-for="item in items" :key="item.reviewId" class="q">
        <div class="q-top">
          <span class="tag">{{ item.module }}</span>
          <span v-if="item.overdue" class="tag warn">逾期</span>
          <!-- 保持复查和普通四档任务长得一样，不标出来学生会以为又是"第 4 档"在重复 -->
          <span v-if="item.kind === 'maintenance'" class="tag keep">保持复查</span>
          <span v-else class="stage">第 {{ item.stage + 1 }} 档</span>
        </div>
        <img
          v-if="imageUrls[item.reviewId]"
          :src="imageUrls[item.reviewId]"
          class="q-img"
          alt="题目原图"
          @click="openProblem(item)"
        />
        <p class="stem">{{ item.problem.stem }}</p>
        <p class="kp">{{ item.kpName }}<span v-if="item.problem.studentAnswer"> · 我当时填：{{ item.problem.studentAnswer }}</span></p>

        <div class="links">
          <button class="link" @click="toggleAnswer(item)">
            {{ revealed[item.reviewId] ? '收起答案' : '看答案' }}
          </button>
          <button class="link" @click="openProblem(item)">题目详情</button>
        </div>
        <p v-if="revealed[item.reviewId]" class="answer">正确答案：{{ item.problem.answer || '未识别到，请手动补' }}</p>

        <div v-if="!peeked[item.reviewId]" class="actions">
          <button class="ghost" :disabled="busy" @click="answer(item, false)">没做对</button>
          <button class="primary" :disabled="busy" @click="answer(item, true)">做对了</button>
        </div>
        <button v-else class="primary wide" @click="refresh()">下一道</button>
      </article>
    </template>

    <div v-else class="empty-box">
      <p class="empty-title">{{ allDone ? '今天的任务做完了' : '今天没有到期任务' }}</p>
      <p class="empty-body">
        {{ allDone
          ? '明天再来，下次的间隔按你今天的表现自动排。'
          : pendingCount
            ? '上面还有新题等确认错因，确认后明天进复习。'
            : '等明天，或者先看看示例数据长什么样。' }}
      </p>
      <button v-if="!allDone && !pendingCount" class="primary wide" @click="loadDemo">载入示例数据</button>
    </div>

    <transition name="fade">
      <p v-if="toast" class="toast">{{ toast }}</p>
    </transition>

    <DetailPage
      v-if="detailId"
      :problem-id="detailId"
      :readonly="detailReadonly"
      @close="detailId = null"
      @confirmed="onConfirmed"
    />
  </div>
</template>

<style scoped>
.today {
  position: relative;
  min-height: 100%;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.head h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 600;
}
.sub {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 13px;
}
.ring {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  background: conic-gradient(var(--accent) var(--p, 0%), var(--line) 0);
  position: relative;
}
.ring::after {
  content: '';
  position: absolute;
  inset: 6px;
  border-radius: 50%;
  background: var(--bg);
}
.ring span {
  position: relative;
  z-index: 1;
  font-size: 12px;
  color: var(--muted);
}
.notice {
  margin: 14px 0 0;
  padding: 10px 12px;
  border-left: 2px solid var(--accent);
  background: rgba(74, 158, 255, 0.08);
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
  border-radius: 0 8px 8px 0;
}
.notice.error {
  border-left-color: #ff8a5c;
  background: rgba(255, 138, 92, 0.1);
  color: #ff8a5c;
}
.pending {
  width: 100%;
  margin-top: 12px;
  padding: 12px;
  border: 1px dashed var(--line);
  border-radius: 10px;
  background: transparent;
  color: var(--accent);
  font-size: 13px;
  font-family: inherit;
  text-align: left;
}
.q {
  margin-top: 14px;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
}
.q-top {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tag {
  padding: 2px 8px;
  border-radius: 6px;
  background: rgba(74, 158, 255, 0.12);
  color: var(--accent);
  font-size: 11px;
}
.tag.warn {
  background: rgba(255, 138, 92, 0.14);
  color: #ff8a5c;
}
.tag.keep {
  margin-left: auto;
  background: rgba(39, 174, 96, 0.14);
  color: #27ae60;
}
.stage {
  margin-left: auto;
  color: var(--muted);
  font-size: 11px;
}
.stem {
  margin: 12px 0 6px;
  font-size: 15px;
  line-height: 1.7;
}
/* 录题时拍的题面：文字识别可能漏条件，原图始终是准的 */
.q-img {
  display: block;
  width: 100%;
  max-height: 260px;
  object-fit: contain;
  margin-top: 10px;
  border-radius: 10px;
  background: #f4f6f9;
  cursor: zoom-in;
}
.kp {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}
.link {
  margin-top: 8px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font-size: 12px;
  font-family: inherit;
}
.links {
  display: flex;
  gap: 18px;
}
.answer {
  margin: 6px 0 0;
  color: var(--text);
  font-size: 13px;
}
.actions {
  display: flex;
  gap: 8px;
  margin-top: 14px;
}
.actions button,
.wide {
  flex: 1;
  padding: 11px 0;
  border-radius: 10px;
  font-size: 14px;
  font-family: inherit;
  border: 1px solid transparent;
}
.actions button:disabled {
  opacity: 0.55;
}
.ghost {
  background: transparent;
  border-color: var(--line);
  color: var(--muted);
}
.primary {
  background: var(--accent);
  color: #08121f;
  font-weight: 600;
}
.wide {
  width: 100%;
  margin-top: 14px;
}
.empty,
.empty-box {
  margin-top: 40px;
  text-align: center;
}
.empty {
  color: var(--muted);
  font-size: 13px;
}
.empty-box {
  padding: 28px 18px;
  border: 1px dashed var(--line);
  border-radius: 12px;
}
.empty-title {
  margin: 0;
  font-size: 15px;
}
.empty-body {
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 13px;
}
.toast {
  position: fixed;
  left: 50%;
  bottom: 92px;
  transform: translateX(-50%);
  padding: 10px 16px;
  border-radius: 999px;
  background: rgba(26, 32, 40, 0.95);
  border: 1px solid var(--line);
  color: var(--text);
  font-size: 13px;
  white-space: nowrap;
}
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
