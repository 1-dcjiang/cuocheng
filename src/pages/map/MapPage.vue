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
        <span class="mp-dot" :style="{ background: colorOf(kp.mastery) }"></span>
        <div class="mp-info">
          <span class="mp-name">{{ kp.name }}</span>
          <span class="mp-fresh" v-if="freshText(kp)">{{ freshText(kp) }}</span>
        </div>
        <span class="mp-tag" :style="{ color: colorOf(kp.mastery) }">{{ labelOf(kp.mastery) }}</span>
      </div>
    </section>

    <!-- 弹窗：该知识点下的错题 -->
    <div v-if="active" class="mp-mask" @click.self="closeDetail">
      <div class="mp-modal">
        <div class="mp-modal-head">
          <h3>{{ active.name }}</h3>
          <button class="mp-close" @click="closeDetail">×</button>
        </div>
        <p class="mp-modal-sub">{{ active.label }} · 共 {{ active.problems.length }} 道错题</p>

        <p v-if="!active.problems.length" class="mp-modal-empty">这个知识点下还没有错题</p>

        <div v-for="p in active.problems" :key="p.id" class="mp-problem">
          <p class="mp-problem-stem">{{ p.stem }}</p>
          <p class="mp-problem-row"><span class="mp-key">我的答案</span>{{ p.studentAnswer || '（未记录）' }}</p>
          <p class="mp-problem-row"><span class="mp-key">正确答案</span>{{ p.answer || '（未记录）' }}</p>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, computed } from 'vue'
import { db } from '../../lib/db.js'
import { bandOf } from '../../lib/mastery.js'

const points = ref([])
const active = ref(null)

onMounted(async () => {
  points.value = await db.knowledgePoints.toArray()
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

function colorOf(mastery) {
  const band = bandOf(mastery ?? 0)
  if (band === 'weak') return '#e74c3c'
  if (band === 'consolidating') return '#f39c12'
  return '#27ae60'
}

function labelOf(mastery) {
  const band = bandOf(mastery ?? 0)
  if (band === 'weak') return '薄弱'
  if (band === 'consolidating') return '待巩固'
  return '已掌握'
}

// 复习新鲜度：「3 天前复习过」/「还没复习过」
function freshText(kp) {
  if (!kp.lastReviewAt) return '还没复习过'
  const days = Math.floor((Date.now() - new Date(kp.lastReviewAt).getTime()) / 86400000)
  if (days <= 0) return '今天复习过'
  return days + ' 天前复习过'
}

// 点击知识点：查出挂在该知识点下的错题
async function openDetail(kp) {
  const problems = await db.problems.where('knowledgePointId').equals(kp.id).toArray()
  active.value = {
    name: kp.name,
    label: labelOf(kp.mastery),
    problems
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
  font-size: 15px;
}
.mp-empty {
  color: #8a95a5;
  margin-top: 20px;
}
.mp-card {
  background: linear-gradient(180deg, #fefdfb 0%, #fbfaf7 100%);
  border: 1px solid #eef1f5;
  border-left: 4px solid #3b82f6;
  border-radius: 14px;
  padding: 18px 20px;
  margin-bottom: 16px;
  box-shadow: 0 2px 10px rgba(31, 45, 61, 0.06);
}
.mp-module {
  margin: 0 0 12px;
  font-size: 19px;
  padding-left: 10px;
  border-left: 3px solid #3b82f6;
}
.mp-point {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 0;
  border-bottom: 1px solid #f1f4f8;
  cursor: pointer;
  transition: background 0.15s;
}
.mp-point:hover {
  background: #f7faff;
}
.mp-point:last-child {
  border-bottom: 0;
}
.mp-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  flex-shrink: 0;
}
.mp-info {
  flex: 1;
  display: flex;
  flex-direction: column;
}
.mp-name {
  font-size: 16px;
}
.mp-fresh {
  font-size: 13px;
  color: #9aa6b5;
  margin-top: 2px;
}
.mp-tag {
  font-size: 14px;
  font-weight: 500;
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
  border: 0;
  background: #f1f4f8;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  font-size: 18px;
  cursor: pointer;
  color: #7a8899;
}
.mp-modal-sub {
  color: #8a95a5;
  font-size: 14px;
  margin: 6px 0 16px;
}
.mp-modal-empty {
  color: #9aa6b5;
}
.mp-problem {
  border: 1px solid #eef1f5;
  border-radius: 10px;
  padding: 12px 14px;
  margin-bottom: 10px;
  background: #fdfcf9;
}
.mp-problem-stem {
  margin: 0 0 8px;
  font-size: 15px;
  line-height: 1.6;
}
.mp-problem-row {
  margin: 4px 0;
  font-size: 14px;
  color: #4a5766;
}
.mp-key {
  display: inline-block;
  width: 68px;
  color: #8a95a5;
}
</style>