<template>
  <div style="padding: 20px;">
    <h2>薄弱点地图</h2>

    <p v-if="!modules.length" style="color: #888; margin-top: 20px;">
      还没有数据，先去「录题」录入几道错题吧。
    </p>

    <div v-for="m in modules" :key="m.name" style="margin-top: 24px;">
      <h3 style="margin-bottom: 8px;">{{ m.name }}</h3>

      <div v-for="kp in m.points" :key="kp.id" style="margin: 8px 0; display: flex; align-items: center; gap: 8px;">
        <span :style="{ display: 'inline-block', width: '10px', height: '10px', borderRadius: '50%', background: colorOf(kp.display) }"></span>
        <span style="flex: 1;">{{ kp.name }}</span>
        <span style="color: #888; font-size: 13px;">{{ labelOf(kp.display) }}</span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, computed } from 'vue'
import { db } from '../../lib/db.js'
import { bandOf, masteryNow } from '../../lib/mastery.js'

const points = ref([])

onMounted(async () => {
  points.value = await db.knowledgePoints.toArray()
})

const modules = computed(() => {
  const groups = {}
  for (const p of points.value) {
    const mod = p.module || '未分类'
    if (!groups[mod]) groups[mod] = []
    // 必须用 masteryNow 按当前时间重算衰减，不能读库里存的 old 值，
    // 否则一个知识点放上一个月，颜色也不会变
    groups[mod].push({ ...p, display: masteryNow(p) })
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