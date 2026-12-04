<template>
  <div style="padding: 24px; font-size: 16px; line-height: 1.8; color: #222;">
    <div style="display: flex; align-items: center; justify-content: space-between;">
      <h2 style="font-size: 26px; margin: 0;">本周周报</h2>
      <button
        @click="onExportPdf"
        :disabled="exporting"
        style="font-size: 16px; padding: 8px 16px; cursor: pointer;"
      >
        {{ exporting ? '导出中...' : '导出 PDF' }}
      </button>
    </div>

    <div ref="reportRef" style="background: #fff; padding: 20px; margin-top: 12px;">
      <p v-if="report" style="font-size: 17px; line-height: 1.9;">{{ report.comment }}</p>

      <div v-if="report" style="margin-top: 28px; display: flex; gap: 40px; flex-wrap: wrap;">
        <div>
          <div style="font-size: 32px; font-weight: bold;">{{ report.totalAttempts }}</div>
          <div style="color: #888; font-size: 15px;">本周作答</div>
        </div>
        <div>
          <div style="font-size: 32px; font-weight: bold;">{{ correctRate }}%</div>
          <div style="color: #888; font-size: 15px;">正确率</div>
        </div>
        <div>
          <div style="font-size: 32px; font-weight: bold;">{{ completionPercent }}%</div>
          <div style="color: #888; font-size: 15px;">计划完成率</div>
        </div>
        <div>
          <div style="font-size: 32px; font-weight: bold;">{{ report.activeDays }}</div>
          <div style="color: #888; font-size: 15px;">活跃天数</div>
        </div>
      </div>

      <h3 style="font-size: 20px; margin-top: 32px;">错因分析</h3>
      <p v-if="report && !report.causeStats.length" style="color: #888;">本周暂无可分析的错因数据</p>
      <div v-for="c in (report ? report.causeStats : [])" :key="c.key" style="margin: 8px 0;">
        <div style="display: flex; align-items: center; gap: 10px;">
          <span style="width: 90px; font-size: 16px;">{{ c.label }}</span>
          <div style="flex: 1; background: #eee; height: 14px; border-radius: 7px; overflow: hidden;">
            <div :style="{ width: barWidth(c.count), background: '#e74c3c', height: '100%' }"></div>
          </div>
          <span style="font-size: 15px; color: #666;">{{ c.count }} 次</span>
        </div>
      </div>

      <h3 style="font-size: 20px; margin-top: 32px;">薄弱知识点</h3>
      <p v-if="report && !report.weakPoints.length" style="color: #888;">暂无</p>
      <div v-for="p in (report ? report.weakPoints : [])" :key="p.name" style="margin: 6px 0; font-size: 16px;">
        {{ p.name }} —— {{ labelOf(p.mastery) }}
      </div>

      <h3 style="font-size: 20px; margin-top: 32px;">下周建议</h3>
      <p style="font-size: 16px;">
        优先巩固：{{ (report && report.weakPoints.length) ? report.weakPoints.map(p => p.name).join('、') : '暂无' }}
      </p>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, computed } from 'vue'
import { buildWeeklyReport } from '../../lib/weekly.js'
import html2canvas from 'html2canvas'
import { jsPDF } from 'jspdf'

const report = ref(null)
const reportRef = ref(null)
const exporting = ref(false)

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

function barWidth(count) {
  const list = report.value?.causeStats || []
  const max = Math.max(1, ...list.map((c) => c.count))
  return Math.round((count / max) * 100) + '%'
}

async function onExportPdf() {
  if (!reportRef.value) return
  exporting.value = true
  try {
    const canvas = await html2canvas(reportRef.value, { scale: 2 })
    const imgData = canvas.toDataURL('image/png')
    const pdf = new jsPDF('p', 'mm', 'a4')
    const pageWidth = pdf.internal.pageSize.getWidth()
    const imgHeight = (canvas.height * pageWidth) / canvas.width
    pdf.addImage(imgData, 'PNG', 0, 0, pageWidth, imgHeight)
    const stamp = new Date().toISOString().slice(0, 10)
    pdf.save(`cuocheng-weekly-${stamp}.pdf`)
  } catch (e) {
    alert('导出 PDF 失败：' + e.message)
  } finally {
    exporting.value = false
  }
}
</script>