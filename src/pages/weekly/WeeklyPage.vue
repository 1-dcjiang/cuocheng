<template>
  <div class="wk">
    <header class="wk-head">
      <h2>📘 本周学习报告</h2>
      <p class="wk-sub">看看这周的努力，找到下周的方向</p>
    </header>

    <section class="wk-card">
      <p class="wk-comment">{{ loadError || (report ? report.comment : '加载中...') }}</p>

      <div class="wk-stats" v-if="report">
        <div class="wk-stat">
          <div class="wk-num blue">{{ report.totalAttempts }}</div>
          <div class="wk-label">本周作答</div>
        </div>
        <div class="wk-stat">
          <div class="wk-num" :style="{ color: rateColor }">{{ correctRate }}%</div>
          <div class="wk-label">正确率</div>
        </div>
        <div class="wk-stat">
          <div class="wk-num blue">{{ completionPercent }}%</div>
          <div class="wk-label">计划完成率</div>
        </div>
        <div class="wk-stat">
          <div class="wk-num blue">{{ report.activeDays }}</div>
          <div class="wk-label">活跃天数</div>
        </div>
      </div>
    </section>

    <section class="wk-card">
      <h3>🔍 错因分析</h3>
      <p v-if="report && !report.causeStats.length" class="wk-empty">本周暂无可分析的错因数据</p>
      <div v-for="c in (report ? report.causeStats : [])" :key="c.key" class="wk-cause">
        <span class="wk-cause-label">{{ c.label }}</span>
        <div class="wk-bar">
          <div class="wk-bar-fill" :style="{ width: barWidth(c.count) }"></div>
        </div>
        <span class="wk-cause-count">{{ c.count }} 次</span>
      </div>
    </section>

    <section class="wk-card">
      <h3>📌 薄弱知识点</h3>
      <p v-if="report && !report.weakPoints.length" class="wk-empty">{{ report.unreviewedCount ? '暂无已复习的薄弱点，另有 ' + report.unreviewedCount + ' 个知识点还没开始复习。' : '暂无，继续保持！' }}</p>
      <div v-for="p in (report ? report.weakPoints : [])" :key="p.name" class="wk-point">
        <span class="wk-dot" :style="{ background: dotColor(p.mastery) }"></span>
        <span class="wk-point-name">{{ p.name }}</span>
        <span class="wk-point-tag" :style="{ color: dotColor(p.mastery) }">{{ labelOf(p.mastery) }}</span>
      </div>
    </section>

    <section class="wk-card wk-next">
      <h3>💡 下周建议</h3>
      <p>优先巩固：{{ (report && report.weakPoints.length) ? report.weakPoints.map(p => p.name).join('、') : '暂无' }}</p>
    </section>

    <div class="wk-actions">
      <button class="wk-btn" @click="onExportPdf" :disabled="exporting || !report">
        {{ exporting ? '导出中...' : '📄 导出 PDF' }}
      </button>
      <p v-if="exportMsg" class="wk-export-msg">{{ exportMsg }}</p>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, computed } from 'vue'
import { buildWeeklyReport } from '../../lib/weekly.js'
import { bandOf } from '../../lib/mastery.js'
import { saveBlob } from '../../lib/save-file.js'
import html2canvas from 'html2canvas'
import { jsPDF } from 'jspdf'

const report = ref(null)
const loadError = ref('')
const exporting = ref(false)
const exportMsg = ref('')

onMounted(async () => {
  try {
    report.value = await buildWeeklyReport()
  } catch (e) {
    // 不吞错：否则页面永远停在"加载中..."，学生以为是网络慢
    loadError.value = '周报读取失败：' + (e?.message || '本地数据异常') + '，请刷新重试'
  }
})

const correctRate = computed(() =>
  report.value && report.value.totalAttempts
    ? Math.round((report.value.correctAttempts / report.value.totalAttempts) * 100)
    : 0
)
const completionPercent = computed(() =>
  report.value ? Math.round(report.value.completionRate * 100) : 0
)
const rateColor = computed(() => {
  const r = correctRate.value
  if (r < 40) return '#e74c3c'
  if (r < 70) return '#f39c12'
  return '#27ae60'
})

// 分档口径只认 mastery.js 的 BANDS：写死 0.4/0.7 的话，
// 以后调阈值会出现"周报说已掌握、地图标待巩固"这种自相矛盾的画面
const BAND_COLORS = { weak: '#e74c3c', consolidating: '#f39c12', solid: '#27ae60' }
function labelOf(mastery) {
  const band = bandOf(mastery ?? 0)
  if (band === 'weak') return '薄弱'
  if (band === 'consolidating') return '待巩固'
  return '已掌握'
}
function dotColor(mastery) {
  return BAND_COLORS[bandOf(mastery ?? 0)]
}
function barWidth(count) {
  const list = report.value?.causeStats || []
  const max = Math.max(1, ...list.map((c) => c.count))
  return Math.round((count / max) * 100) + '%'
}

async function onExportPdf() {
  const el = document.querySelector('.wk')
  if (!el) return
  exporting.value = true
  exportMsg.value = ''
  try {
    const canvas = await html2canvas(el, { scale: 2, backgroundColor: '#ffffff' })
    const pdf = new jsPDF('p', 'mm', 'a4')
    const pageWidth = pdf.internal.pageSize.getWidth()
    const pageHeight = pdf.internal.pageSize.getHeight()
    const fullHeight = (canvas.height * pageWidth) / canvas.width

    if (fullHeight <= pageHeight) {
      pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, pageWidth, fullHeight)
    } else {
      // 超过一页要按页高切片：addImage 不会自动分页，之前第二页以后的内容直接被截掉
      const sliceH = Math.floor((canvas.width * pageHeight) / pageWidth)
      let y = 0
      let first = true
      while (y < canvas.height) {
        const h = Math.min(sliceH, canvas.height - y)
        const slice = document.createElement('canvas')
        slice.width = canvas.width
        slice.height = h
        slice.getContext('2d').drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h)
        if (!first) pdf.addPage()
        pdf.addImage(slice.toDataURL('image/png'), 'PNG', 0, 0, pageWidth, (h * pageWidth) / canvas.width)
        y += h
        first = false
      }
    }

    const stamp = new Date().toISOString().slice(0, 10)
    const how = await saveBlob(pdf.output('blob'), `cuocheng-weekly-${stamp}.pdf`)
    exportMsg.value =
      how === 'canceled'
        ? '已取消导出'
        : how === 'shared'
          ? '已生成，请在分享面板里选「保存到文件」'
          : '已导出到下载文件夹'
  } catch (e) {
    exportMsg.value = '导出 PDF 失败：' + (e?.message || '未知原因')
  } finally {
    exporting.value = false
  }
}
</script>

<style scoped>
.wk {
  padding: 24px 20px 40px;
  background: #f4f7fb;
  min-height: 100%;
  font-size: 16px;
  color: #1f2d3d;
}
.wk-head h2 {
  margin: 0 0 4px;
  font-size: 26px;
  color: #1f2d3d;
}
.wk-sub {
  margin: 0 0 20px;
  color: #7a8899;
  font-size: 15px;
}
.wk-card {
  background: #ffffff;
  border-radius: 14px;
  padding: 20px;
  margin-bottom: 16px;
  box-shadow: 0 2px 10px rgba(31, 45, 61, 0.08);
}
.wk-card h3 {
  margin: 0 0 14px;
  font-size: 19px;
  color: #1f2d3d;
}
.wk-comment {
  margin: 0 0 18px;
  line-height: 1.8;
  color: #39485a;
}
.wk-stats {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}
.wk-stat {
  flex: 1;
  min-width: 70px;
  text-align: center;
}
.wk-num {
  font-size: 30px;
  font-weight: bold;
}
.wk-num.blue {
  color: #3b82f6;
}
.wk-label {
  color: #8895a7;
  font-size: 14px;
  margin-top: 4px;
}
.wk-empty {
  color: #98a5b5;
  margin: 0;
}
.wk-cause {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 10px 0;
}
.wk-cause-label {
  width: 84px;
  font-size: 15px;
}
.wk-bar {
  flex: 1;
  background: #eef2f7;
  height: 14px;
  border-radius: 7px;
  overflow: hidden;
}
.wk-bar-fill {
  background: linear-gradient(90deg, #ff8a65, #e74c3c);
  height: 100%;
  border-radius: 7px;
}
.wk-cause-count {
  font-size: 14px;
  color: #7a8899;
  width: 48px;
  text-align: right;
}
.wk-point {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 10px 0;
  font-size: 16px;
}
.wk-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
}
.wk-point-name {
  flex: 1;
}
.wk-point-tag {
  font-size: 14px;
  font-weight: 500;
}
.wk-next p {
  margin: 0;
  line-height: 1.8;
  color: #39485a;
}
.wk-actions {
  text-align: center;
  margin-top: 8px;
}
.wk-btn {
  font-size: 16px;
  padding: 12px 28px;
  border: 0;
  border-radius: 10px;
  background: #3b82f6;
  color: #fff;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(59, 130, 246, 0.3);
}
.wk-btn:disabled {
  opacity: 0.6;
}
.wk-export-msg {
  margin: 10px 0 0;
  font-size: 14px;
  color: #5b6b7c;
}
</style>