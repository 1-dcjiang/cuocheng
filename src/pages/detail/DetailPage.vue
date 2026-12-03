<script setup>
import { onMounted, ref } from 'vue'
import { db } from '../../lib/db'
import { CAUSE_TYPES, causeLabel, normalizeCauses, summarize } from '../../lib/attribute'
import { confirmAttribution } from '../../lib/review-service'

const props = defineProps({
  problemId: { type: Number, required: true },
  // 只读模式：从今日卡片的"题目详情"进来，只看不确认
  readonly: { type: Boolean, default: false }
})
const emit = defineEmits(['close', 'confirmed'])

const problem = ref(null)
const candidates = ref([])
const selected = ref('')
const saving = ref(false)
const error = ref('')
const kpName = ref('')
const causesText = ref('')

onMounted(async () => {
  problem.value = await db.problems.get(props.problemId)
  const kp = problem.value?.knowledgePointId
    ? await db.knowledgePoints.get(problem.value.knowledgePointId)
    : null
  kpName.value = kp?.name || ''
  const attr = await db.attributions.where('problemId').equals(props.problemId).first()
  const normalized = normalizeCauses(attr?.causes)
  causesText.value = normalized.length ? summarize(normalized) : ''
  candidates.value = normalized.length
    ? normalized
    : CAUSE_TYPES.map((t) => ({ type: t.key, label: t.label, reason: '' }))
  // 不预选：让学生真的想一遍错在哪，否则"确认"会退化成连点两下
  selected.value = ''
})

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
  try {
    await confirmAttribution({
      problemId: props.problemId,
      causes: [cause],
      knowledgePointId: problem.value?.knowledgePointId ?? cause.knowledgePointId ?? null
    })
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

      <template v-if="problem">
        <p class="stem">{{ problem.stem }}</p>
        <div class="rows">
          <p><span>我的答案</span>{{ problem.studentAnswer || '—' }}</p>
          <p><span>正确答案</span>{{ problem.answer || '未识别，待手动补' }}</p>
          <p v-if="kpName"><span>知识点</span>{{ kpName }}</p>
        </div>
      </template>

      <template v-if="readonly">
        <p class="label">解析</p>
        <p class="body">{{ problem?.analysis || '这题还没写解析，录题时可以补上' }}</p>
        <p class="label">当时判定的错因</p>
        <p class="body">{{ causesText || '尚未确认错因' }}</p>
        <div class="actions">
          <button class="ghost" @click="emit('close')">关闭</button>
        </div>
      </template>

      <template v-else>
        <p class="label">这次错在哪，选一个最像的</p>
        <div class="causes">
          <button
            v-for="c in candidates"
            :key="c.type"
            :class="{ on: selected === c.type }"
            @click="selected = c.type"
          >
            <strong>{{ c.label }}</strong>
            <em v-if="c.reason">{{ c.reason }}</em>
          </button>
        </div>

        <p v-if="error" class="error">{{ error }}</p>

        <div class="actions">
          <button class="ghost" @click="emit('close')">稍后</button>
          <button class="primary" :disabled="saving" @click="confirm">
            {{ saving ? '保存中…' : '确认，明天复习' }}
          </button>
        </div>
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
.causes em {
  color: var(--muted);
  font-size: 12px;
  font-style: normal;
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
