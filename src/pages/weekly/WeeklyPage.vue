<template>
  <div style="padding: 20px;">
    <h2>本周周报</h2>

    <p v-if="report" style="color: #555; margin: 12px 0; line-height: 1.6;">
      {{ report.comment }}
    </p>

    <div v-if="report" style="margin-top: 20px;">
      <div style="display: flex; gap: 24px; flex-wrap: wrap;">
        <div>
          <div style="font-size: 24px; font-weight: bold;">{{ report.totalAttempts }}</div>
          <div style="color: #888; font-size: 13px;">本周作答</div>
        </div>
        <div>
          <div style="font-size: 24px; font-weight: bold;">{{ correctRate }}%</div>
          <div style="color: #888; font-size: 13px;">正确率</div>
        </div>
        <div>
          <div style="font-size: 24px; font-weight: bold;">{{ completionPercent }}%</div>
          <div style="color: #888; font-size: 13px;">计划完成率</div>
        </div>
        <div>
          <div style="font-size: 24px; font-weight: bold;">{{ report.activeDays }}</div>
          <div style="color: #888; font-size: 13px;">活跃天数</div>
        </div>
      </div>

      <h3 style="margin-top: 24px;">薄弱知识点</h3>
      <p v-if="!report.weakPoints.length" style="color: #888;">暂无</p>
      <div v-for="p in report.weakPoints" :key="p.name" style="margin: 6px 0;">
        {{ p.name }} —— {{ labelOf(p.mastery) }}
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, computed } from 'vue'
import { buildWeeklyReport } from '../../lib/weekly.js'

const report = ref(null)

onMounted(async () => {
  report.value = await buildWeeklyReport()
})

const correctRate = computed(() =>
  report.value && report.value.totalAttempts
    ? Math.round((report.value.correctAttempts / report.value.totalAttempts) * 100)
    : 0
)

const completionPercent = computed(() =>
  report.value ? Math.round(report.value.completionRate * 100) : 0
)

function labelOf(mastery) {
  if (mastery < 0.4) return '薄弱'
  if (mastery < 0.7) return '待巩固'
  return '已掌握'
}
</script>