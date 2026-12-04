<template>
  <div class="mp">
    <header class="mp-head">
      <h2>🗺️ 薄弱点地图</h2>
      <p class="mp-sub">按模块分组的掌握度，一眼看出该补哪里</p>
    </header>

    <p v-if="!modules.length" class="mp-empty">
      还没有数据，先去「录题」录入几道错题吧。
    </p>

    <section v-for="m in modules" :key="m.name" class="mp-card">
      <h3 class="mp-module">{{ m.name }}</h3>

      <div v-for="kp in m.points" :key="kp.id" class="mp-point">
        <span class="mp-dot" :style="{ background: colorOf(kp.mastery) }"></span>
        <span class="mp-name">{{ kp.name }}</span>
        <span class="mp-tag" :style="{ color: colorOf(kp.mastery) }">{{ labelOf(kp.mastery) }}</span>
      </div>
    </section>
  </div>
</template>

<script setup>
import { ref, onMounted, computed } from 'vue'
import { db } from '../../lib/db.js'
import { bandOf } from '../../lib/mastery.js'

const points = ref([])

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
  padding: 8px 0;
  border-bottom: 1px solid #f1f4f8;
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
.mp-name {
  flex: 1;
}
.mp-tag {
  font-size: 14px;
  font-weight: 500;
}
</style>