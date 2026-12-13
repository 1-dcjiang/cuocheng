<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { db } from '../../lib/db'
import { objectUrlOf, revokeObjectUrl } from '../../lib/image'
import { CAUSE_TYPES, causeLabel, normalizeCauses, summarize } from '../../lib/attribute'
import { confirmAttribution } from '../../lib/review-service'
import { problemTimeline } from '../../lib/guardrail-service'
import { struggleForProblem } from '../../lib/struggle-service'
import { struggleContext } from '../../lib/struggle'
import { explainStruggle } from '../../lib/ai'
import { ERR } from '../../lib/ai'

const props = defineProps({
  problemId: { type: Number, required: true },
  // 只读模式：从今日卡片的"题目详情"进来，只看不确认
  readonly: { type: Boolean, default: false }
})
const emit = defineEmits(['close', 'confirmed'])

const problem = ref(null)
const missing = ref(false)
const loadError = ref('')
// 题面原图（录题时拍的）：OCR 会漏行、漏条件，判错因时得能对回原图
const imageUrl = ref('')
// AI 给的候选（最多两个）：只用来排在前面、打个"AI 建议"的标，不限制选择
const suggested = ref([])
// 五类错因全量；AI 只给候选，学生认为不是那两类时必须能选别的
const candidates = ref([])
const selected = ref('')
const saving = ref(false)
const error = ref('')
const kpName = ref('')
const causesText = ref('')

// 知识点：库里已有的按模块分组；AI 识别出但库里没有的名字可以"新建"；也可以手动输入
const kpGroups = ref([])
const newKpNames = ref([])
const kpChoice = ref('')
const kpCustom = ref('')

const isAiSuggested = (type) => suggested.value.some((c) => c.type === type)
const normalizeName = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase()

// 这道题的过程记录：答错、看答案、升退档、确认错因，按时间倒序
const timeline = ref([])
// 这道题所属知识点的反复情况：磨了几轮、错几次
const struggle = ref(null)
const aiBusy = ref(false)
const aiError = ref('')
const aiResult = ref(null)

async function loadTimeline() {
  const { items } = await problemTimeline(props.problemId, { limit: 6 })
  timeline.value = items
}

async function loadStruggle() {
  struggle.value = await struggleForProblem(props.problemId)
}

/** 让 AI 指出卡在哪一步。只把记录里的证据发出去，不重新判掌握度 */
async function askAi() {
  if (!struggle.value) return
  aiBusy.value = true
  aiError.value = ''
  try {
    aiResult.value = await explainStruggle({
      pointName: struggle.value.name,
      evidence: struggle.value.evidence.join('，'),
      context: struggleContext(struggle.value),
      recentWrong: [problem.value?.stem || '']
    })
  } catch (e) {
    aiError.value =
      e?.code === ERR.INVALID_KEY
        ? '还没填 API Key，在「档案」里填好再用 AI 解释'
        : e?.message || 'AI 暂时没返回，稍后再试'
  } finally {
    aiBusy.value = false
  }
}

function dayLabel(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

onMounted(async () => {
  try {
    problem.value = await db.problems.get(props.problemId)
    if (!problem.value) {
      missing.value = true
      return
    }
    imageUrl.value = objectUrlOf(problem.value.image)
    await loadTimeline()
    await loadStruggle()

    const attr = await db.attributions.where('problemId').equals(props.problemId).first()
    const normalized = normalizeCauses(attr?.causes)
    suggested.value = normalized
    causesText.value = normalized.length ? summarize(normalized) : ''
    const rest = CAUSE_TYPES.filter((t) => !normalized.some((c) => c.type === t.key)).map((t) => ({
      type: t.key,
      label: t.label,
      reason: ''
    }))
    candidates.value = [...normalized, ...rest]
    // 不预选：让学生真的想一遍错在哪，否则"确认"会退化成连点两下
    selected.value = ''

    if (props.readonly) {
      const kp = problem.value.knowledgePointId
        ? await db.knowledgePoints.get(problem.value.knowledgePointId)
        : null
      kpName.value = kp?.name || ''
      return
    }
    await buildKpOptions(attr)
  } catch (e) {
    // 以前这里出错就是一片白屏，学生只能干看着
    missing.value = true
    loadError.value = e?.message || '这道题读取失败'
  }
})

onBeforeUnmount(() => revokeObjectUrl(imageUrl.value))

async function buildKpOptions(attr) {  const all = (await db.knowledgePoints.toArray()).slice()
  const groups = new Map()
  for (const k of all) {
    const m = k.module || '未分类'
    if (!groups.has(m)) groups.set(m, [])
    groups.get(m).push({ id: k.id, name: k.name })
  }
  kpGroups.value = [...groups.entries()]
    .sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'zh'))
    .map(([module, points]) => ({
      module,
      points: points.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh'))
    }))

  const have = new Set(all.map((k) => normalizeName(k.name)))
  newKpNames.value = (problem.value.kpCandidates || [])
    .filter((n) => typeof n === 'string' && n.trim() && !have.has(normalizeName(n)))
    .map((n) => n.trim())

  const fromCause = attr?.causes?.find((c) => c?.knowledgePointId != null)?.knowledgePointId
  // 默认值：题目已挂的知识点 > 归因里带的 > AI 识别的第一个候选；都不然就留空，不逼学生选
  kpChoice.value =
    problem.value.knowledgePointId != null
      ? `${problem.value.knowledgePointId}`
      : fromCause != null
        ? `${fromCause}`
        : newKpNames.value.length
          ? `new:${newKpNames.value[0]}`
          : ''
}

// 下拉里选了已有知识点就用 id；选了"AI 识别（新建）"或手动输入了名字，就按名字去找/建
function resolveKpChoice() {
  const custom = kpCustom.value.trim()
  if (custom) return { id: null, name: custom }
  const v = kpChoice.value
  if (!v) return { id: null, name: '' }
  if (v.startsWith('new:')) return { id: null, name: v.slice(4) }
  return { id: Number(v), name: '' }
}

async function confirm() {
  if (!selected.value) {
    error.value = '先选一个错因'
    return
  }
  saving.value = true
  error.value = ''
  const cause = candidates.value.find((c) => c.type === selected.value) || {
    type: selected.value,
    label: causeLabel(selected.value),
    reason: ''
  }
  const kp = resolveKpChoice()
  try {
    await confirmAttribution({
      problemId: props.problemId,
      causes: [cause],
      knowledgePointId: kp.id,
      knowledgePointName: kp.name,
      module: problem.value?.module ?? null
    })
    await loadTimeline()
    emit('confirmed')
  } catch (e) {
    error.value = e?.message || '确认失败，请重试'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="overlay" @click.self="emit('close')">
    <section class="sheet">
      <p class="eyebrow">{{ readonly ? '错题详情' : '错因确认' }}</p>

      <template v-if="missing">
        <p class="body">{{ loadError || '这道题不存在或已经被删除。' }}</p>
        <div class="actions">
          <button class="ghost" @click="emit('close')">关闭</button>
        </div>
      </template>

      <template v-else-if="problem">
        <img v-if="imageUrl" :src="imageUrl" class="d-img" alt="题目原图" />
        <p class="stem">{{ problem.stem }}</p>
        <div class="rows">
          <p><span>我的答案</span>{{ problem.studentAnswer || '—' }}</p>
          <p><span>正确答案</span>{{ problem.answer || '未识别，待手动补' }}</p>
          <p v-if="kpName"><span>知识点</span>{{ kpName }}</p>
        </div>
      </template>

      <template v-if="readonly && !missing">
        <!-- 目前没有任何入口写入 analysis（录题页不采集），空着就整块不显示，
             免得学生看到"还没写解析"以为是自己的数据丢了 -->
        <template v-if="problem?.analysis">
          <p class="label">解析</p>
          <p class="body">{{ problem.analysis }}</p>
        </template>
        <p class="label">当时判定的错因</p>
        <p class="body">{{ causesText || '尚未确认错因' }}</p>
        <div class="actions">
          <button class="ghost" @click="emit('close')">关闭</button>
        </div>
      </template>

      <template v-else-if="!missing">
        <p class="label">这次错在哪，选一个最像的</p>
        <div class="causes">
          <button
            v-for="c in candidates"
            :key="c.type"
            :class="{ on: selected === c.type }"
            @click="selected = c.type"
          >
            <strong>
              {{ c.label }}
              <span v-if="isAiSuggested(c.type)" class="ai-tag">AI 建议</span>
            </strong>
            <em v-if="c.reason">{{ c.reason }}</em>
          </button>
        </div>

        <p class="label">这题考的是哪个知识点</p>
        <select v-model="kpChoice" class="kp-select">
          <option value="">不标注</option>
          <optgroup v-for="g in kpGroups" :key="g.module" :label="g.module">
            <option v-for="p in g.points" :key="p.id" :value="`${p.id}`">{{ p.name }}</option>
          </optgroup>
          <optgroup v-if="newKpNames.length" label="AI 识别的知识点">
            <option v-for="n in newKpNames" :key="n" :value="`new:${n}`">{{ n }}</option>
          </optgroup>
        </select>
        <input v-model="kpCustom" class="kp-custom" type="text" placeholder="列表里没有？直接输入知识点名" />
        <p class="hint">知识点用来统计薄弱点地图，不确定就按 AI 给的来，也可以不标。</p>

        <p v-if="error" class="error">{{ error }}</p>

        <div class="actions">
          <button class="ghost" @click="emit('close')">稍后</button>
          <button class="primary" :disabled="saving" @click="confirm">
            {{ saving ? '保存中…' : '确认，明天复习' }}
          </button>
        </div>
      </template>

      <template v-if="struggle && struggle.rounds">
        <p class="label">这处磨了几轮</p>
        <div class="struggle" :class="{ hard: struggle.needsRounds }">
          <p class="st-head">{{ struggle.headline }}</p>
          <p v-if="struggle.evidence.length" class="st-body">{{ struggle.evidence.join(' · ') }}</p>
          <button class="st-btn" :disabled="aiBusy" @click="askAi">
            {{ aiBusy ? 'AI 正在看记录…' : aiResult ? '再问一次 AI' : '让 AI 说说卡在哪' }}
          </button>
          <p v-if="aiError" class="error">{{ aiError }}</p>
          <div v-if="aiResult" class="ai-box">
            <p v-if="aiResult.observation" class="ai-line"><span>记录</span>{{ aiResult.observation }}</p>
            <p v-if="aiResult.stuckAt" class="ai-line"><span>卡点</span>{{ aiResult.stuckAt }}</p>
            <p v-if="aiResult.drill" class="ai-line"><span>小练</span>{{ aiResult.drill }}</p>
            <p v-if="aiResult.retell" class="ai-line"><span>复述</span>{{ aiResult.retell }}</p>
          </div>
        </div>
      </template>

      <template v-if="timeline.length">
        <p class="label">过程记录</p>
        <ul class="timeline">
          <li v-for="t in timeline" :key="t.id">
            <i :class="t.recordKind"></i>
            <div>
              <p class="tl-top">
                <strong>{{ t.label }}</strong>
                <em>{{ dayLabel(t.createdAt) }}</em>
              </p>
              <p v-if="t.summary || t.note" class="tl-body">{{ t.summary || t.note }}</p>
              <p v-else-if="t.resolvedAt" class="tl-body">已消解</p>
            </div>
          </li>
        </ul>
        <p class="hint">这里只记过程，不参与掌握度和排期的计算。</p>
      </template>
    </section>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  z-index: 20;
  display: flex;
  align-items: flex-end;
  background: rgba(6, 9, 13, 0.72);
}
.sheet {
  width: 100%;
  max-height: 88vh;
  overflow-y: auto;
  padding: 22px 20px calc(24px + env(safe-area-inset-bottom));
  border-radius: 18px 18px 0 0;
  background: var(--surface);
  border-top: 1px solid var(--line);
}
.eyebrow {
  margin: 0 0 14px;
  color: var(--muted);
  font-size: 12px;
  letter-spacing: 0.08em;
}
.stem {
  margin: 0;
  font-size: 15px;
  line-height: 1.7;
}
.d-img {
  display: block;
  width: 100%;
  max-height: 300px;
  object-fit: contain;
  margin-bottom: 12px;
  border-radius: 10px;
  background: #f4f6f9;
}
.rows {
  margin: 12px 0 0;
  padding: 12px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.03);
}
.rows p {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  margin: 0 0 6px;
  font-size: 13px;
}
.rows p:last-child {
  margin-bottom: 0;
}
.rows span {
  color: var(--muted);
  flex: none;
}
.label {
  margin: 20px 0 10px;
  color: var(--muted);
  font-size: 12px;
}
.body {
  margin: 0 0 4px;
  color: var(--text);
  font-size: 13px;
  line-height: 1.7;
}
.causes {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.causes button {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  text-align: left;
}
.causes button.on {
  border-color: var(--accent);
  background: rgba(74, 158, 255, 0.1);
}
.causes strong {
  font-size: 14px;
  font-weight: 600;
}
.ai-tag {
  margin-left: 8px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(74, 158, 255, 0.14);
  color: var(--accent);
  font-size: 11px;
  font-weight: 500;
}
.causes em {
  color: var(--muted);
  font-size: 12px;
  font-style: normal;
}
.kp-select,
.kp-custom {
  width: 100%;
  padding: 11px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--bg);
  color: var(--text);
  font-size: 14px;
  font-family: inherit;
}
.kp-custom {
  margin-top: 8px;
}
.kp-custom::placeholder {
  color: var(--muted);
}
.hint {
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}
.error {
  margin: 12px 0 0;
  color: #ff8a5c;
  font-size: 12px;
}
.actions {
  display: flex;
  gap: 8px;
  margin-top: 18px;
}
.actions button {
  flex: 1;
  padding: 12px 0;
  border-radius: 10px;
  border: 1px solid transparent;
  font-size: 14px;
  font-family: inherit;
}
.timeline {
  list-style: none;
  margin: 0;
  padding: 0;
}
.struggle {
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.03);
}
.struggle.hard {
  border-color: rgba(255, 138, 92, 0.45);
}
.st-head {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
}
.st-body {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}
.st-btn {
  margin-top: 10px;
  width: 100%;
  padding: 10px 0;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: transparent;
  color: var(--text);
  font-size: 13px;
  font-family: inherit;
}
.st-btn:disabled {
  opacity: 0.6;
}
.ai-box {
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: 9px;
  background: rgba(74, 158, 255, 0.08);
}
.ai-line {
  display: flex;
  gap: 8px;
  margin: 0 0 6px;
  font-size: 12px;
  line-height: 1.7;
}
.ai-line:last-child {
  margin-bottom: 0;
}
.ai-line span {
  flex: none;
  color: var(--accent);
}
.timeline li {
  display: flex;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid var(--line);
}
.timeline li:last-child {
  border-bottom: none;
}
.timeline i {
  flex: none;
  width: 7px;
  height: 7px;
  margin-top: 6px;
  border-radius: 50%;
  background: var(--muted);
}
.timeline i.gap {
  background: #ff8a5c;
}
.timeline i.snapshot {
  background: var(--accent);
}
.tl-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin: 0;
  font-size: 13px;
}
.tl-top strong {
  font-weight: 600;
}
.tl-top em {
  color: var(--muted);
  font-size: 11px;
  font-style: normal;
}
.tl-body {
  margin: 3px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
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
.primary:disabled {
  opacity: 0.6;
}
</style>
