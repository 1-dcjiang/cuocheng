<template>
  <div class="mp">
    <header class="mp-head">
      <h2>🗺️ 薄弱点地图</h2>
      <p class="mp-sub">按模块分组的掌握度，点一下看相关错题</p>
    </header>

    <p v-if="!modules.length" class="mp-empty">
      还没有数据，先去「录题」录入几道错题吧。
    </p>

    <section v-for="m in modules" :key="m.name" class="mp-card">
      <h3 class="mp-module">{{ m.name }}</h3>

      <div
        v-for="kp in m.points"
        :key="kp.id"
        class="mp-point"
        @click="openDetail(kp)"
      >
        <span class="mp-dot" :style="{ background: colorOf(kp) }"></span>
        <div class="mp-info">
          <span class="mp-name">{{ kp.name }}</span>
          <span class="mp-fresh" v-if="freshText(kp)">{{ freshText(kp) }}</span>
        </div>
        <span class="mp-tag" :style="{ color: colorOf(kp) }">{{ labelOf(kp) }}</span>
      </div>
    </section>

    <!-- 弹窗：该知识点下的错题 + 错因分布 -->
    <div v-if="active" class="mp-mask" @click.self="closeDetail">
      <div class="mp-modal">
        <div class="mp-modal-head">
          <h3>{{ active.name }}</h3>
          <button class="mp-close" @click="closeDetail">×</button>
        </div>
        <p class="mp-modal-sub">{{ active.label }} · 共 {{ active.problems.length }} 道错题</p>

        <div v-if="active.causeStats.length" class="mp-causes">
          <p class="mp-causes-title">🔍 错因分布</p>
          <div v-for="c in active.causeStats" :key="c.key" class="mp-cause-row">
            <span class="mp-cause-name">{{ c.label }}</span>
            <span class="mp-cause-bar">
              <i :style="{ width: c.pct + '%' }"></i>
            </span>
            <span class="mp-cause-count">{{ c.count }} 次</span>
          </div>
          <p class="mp-causes-tip" v-if="active.topCause">
            最该补的是「{{ active.topCause.label }}」，占了这个知识点错误的 {{ active.topCause.pct }}%。
          </p>
        </div>

        <p v-if="!active.problems.length" class="mp-modal-empty">这个知识点下还没有错题</p>

        <div v-for="p in active.problems" :key="p.id" class="mp-problem">
          <p class="mp-problem-stem">{{ p.stem }}</p>
          <p class="mp-problem-row"><span class="mp-key">我的答案</span>{{ p.studentAnswer || '（未记录）' }}</p>
          <p class="mp-problem-row"><span class="mp-key">正确答案</span>{{ p.answer || '（未记录）' }}</p>
          <p class="mp-problem-row" v-if="p.causeText"><span class="mp-key">错因</span>{{ p.causeText }}</p>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, computed } from 'vue'
import { db } from '../../lib/db.js'
import { bandOf, isReviewed, masteryNow } from '../../lib/mastery.js'
import { causeLabel } from '../../lib/attribute.js'

const points = ref([])
const active = ref(null)

onMounted(async () => {
  const rows = await db.knowledgePoints.toArray()
  // "已掌握"是题目层面的事实（走满四档），不是掌握度数字的别名：
  // 3 档答对一次也到 0.7 以上，那时还该叫"扎实"，不该叫"已掌握"
  const problems = await db.problems.toArray()
  const masteredKp = new Set(
    problems.filter((p) => p.status === 'mastered' && p.knowledgePointId != null).map((p) => p.knowledgePointId)
  )
  // 地图随时打开，颜色必须按"此刻"重算衰减；库里存的是上次作答时的数字
  const now = new Date()
  points.value = rows.map((kp) => ({
    ...kp,
    mastery: masteryNow(kp, now),
    reviewed: isReviewed(kp),
    mastered: masteredKp.has(kp.id)
  }))
})

const modules = computed(() => {
  const groups = {}
  for (const p of points.value) {
    const mod = p.module || '未分类'
    if (!groups[mod]) groups[mod] = []
    groups[mod].push(p)
  }
  return Object.keys(groups).map((name) => ({ name, points: groups[name] }))
})

// 没复习过的点单列一档灰色：masteryNow 给的是 0.5 的冷启动占位值，
// 按它染成"待巩固"等于骗人——它只是还没开始
function colorOf(kp) {
  if (!kp.reviewed) return '#95a5a6'
  const band = bandOf(kp.mastery ?? 0)
  if (band === 'weak') return '#e74c3c'
  if (band === 'consolidating') return '#f39c12'
  return '#27ae60'
}

function labelOf(kp) {
  if (!kp.reviewed) return '未复习'
  const band = bandOf(kp.mastery ?? 0)
  if (band === 'weak') return '薄弱'
  if (band === 'consolidating') return '待巩固'
  return kp.mastered ? '已掌握' : '扎实'
}

// 复习新鲜度：[3天前复习过] / [还没复习过]
function freshText(kp) {
  if (!kp.lastReviewAt) return '还没复习过'
  const days = Math.floor((Date.now() - new Date(kp.lastReviewAt).getTime()) / 86400000)
  if (days <= 0) return '今天复习过'
  return days + ' 天前复习过'
}

// 点击知识点：查出挂在该知识点下的错题 + 错因分布
async function openDetail(kp) {
  const problems = await db.problems.where('knowledgePointId').equals(kp.id).toArray()

  // 取归因表
  const attributions = await db.attributions.toArray()
  const attrByProblem = {}
  for (const a of attributions) attrByProblem[a.problemId] = a

  // 统计错因
  const causeCount = {}
  for (const p of problems) {
    const attr = attrByProblem[p.id]
    if (!attr || !Array.isArray(attr.causes)) continue
    for (const c of attr.causes) {
      const key = c.type || c.key
      if (!key) continue
      causeCount[key] = (causeCount[key] || 0) + 1
    }
  }

  const totalCause = Object.values(causeCount).reduce((s, n) => s + n, 0)
  const causeStats = Object.keys(causeCount)
    .map((key) => ({
      key,
      label: causeLabel(key),
      count: causeCount[key],
      pct: totalCause ? Math.round((causeCount[key] / totalCause) * 100) : 0
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5)

  // 给每道错题加一句错因文字
  for (const p of problems) {
    const attr = attrByProblem[p.id]
    if (attr && Array.isArray(attr.causes) && attr.causes.length) {
      p.causeText = attr.causes.map((c) => causeLabel(c.type || c.key)).join('、')
    }
  }

  active.value = {
    name: kp.name,
    label: labelOf(kp),
    problems,
    causeStats,
    topCause: causeStats[0] || null
  }
}

function closeDetail() {
  active.value = null
}
</script>

<style scoped>
.mp {
  padding: 24px 20px 40px;
  background: linear-gradient(180deg, #f8fafd 0%, #f4f6fa 100%);
  min-height: 100%;
  font-size: 16px;
  color: #1f2d3d;
}
.mp-head h2 {
  margin: 0 0 4px;
  font-size: 26px;
}
.mp-sub {
  margin: 0 0 20px;
  color: #7a8899;
}
.mp-empty {
  color: #7a8899;
  padding: 40px 0;
  text-align: center;
}
.mp-card {
  background: #fff;
  border-radius: 16px;
  padding: 16px 16px 8px;
  margin-bottom: 16px;
  box-shadow: 0 4px 16px rgba(31, 45, 61, 0.06);
}
.mp-module {
  margin: 0 0 10px;
  font-size: 18px;
}
.mp-point {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 8px;
  border-radius: 10px;
  cursor: pointer;
  transition: background 0.15s;
}
.mp-point:hover {
  background: #f4f7fb;
}
.mp-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex: none;
}
.mp-info {
  flex: 1;
  display: flex;
  flex-direction: column;
}
.mp-name {
  font-weight: 500;
}
.mp-fresh {
  font-size: 12px;
  color: #95a5a6;
}
.mp-tag {
  font-size: 13px;
  font-weight: 600;
  flex: none;
}

/* 弹窗 */
.mp-mask {
  position: fixed;
  inset: 0;
  background: rgba(20, 30, 45, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  z-index: 100;
}
.mp-modal {
  background: #fff;
  border-radius: 16px;
  width: 100%;
  max-width: 460px;
  max-height: 80vh;
  overflow-y: auto;
  padding: 20px;
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.2);
}
.mp-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.mp-modal-head h3 {
  margin: 0;
  font-size: 20px;
}
.mp-close {
  border: none;
  background: transparent;
  font-size: 22px;
  line-height: 1;
  cursor: pointer;
  color: #95a5a6;
}
.mp-modal-sub {
  margin: 6px 0 12px;
  color: #7a8899;
  font-size: 14px;
}
.mp-modal-empty {
  color: #95a5a6;
  padding: 20px 0;
  text-align: center;
}
.mp-problem {
  border-top: 1px solid #eef2f6;
  padding: 12px 0;
}
.mp-problem-stem {
  margin: 0 0 8px;
  font-weight: 500;
}
.mp-problem-row {
  margin: 4px 0;
  font-size: 14px;
  color: #5b6b7c;
}
.mp-key {
  display: inline-block;
  width: 68px;
  color: #95a5a6;
}

/* 错因分布 */
.mp-causes {
  margin: 12px 0 4px;
  padding: 12px 14px;
  background: #f4f7fb;
  border-radius: 12px;
}
.mp-causes-title {
  margin: 0 0 8px;
  font-weight: 600;
  font-size: 15px;
}
.mp-cause-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 6px 0;
  font-size: 14px;
}
.mp-cause-name {
  width: 84px;
  flex: none;
  color: #34495e;
}
.mp-cause-bar {
  flex: 1;
  height: 8px;
  background: #e2e8f0;
  border-radius: 4px;
  overflow: hidden;
}
.mp-cause-bar i {
  display: block;
  height: 100%;
  background: #e74c3c;
  border-radius: 4px;
}
.mp-cause-count {
  width: 40px;
  flex: none;
  text-align: right;
  color: #95a5a6;
}
.mp-causes-tip {
  margin: 10px 0 0;
  font-size: 13px;
  color: #e67e22;
}
</style>