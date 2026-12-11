<script setup>
/**
 * 录题页（A 模块）：拍照 / 图片·粘贴 / 手动录入 三入口。
 * 链路：压缩(长边1280/JPEG0.8) → 可选框选裁剪 → identify → 确认表单 → db.problems。
 * 降级：identify 内部首发+重试共两次尝试，均失败（非 Key 问题）自动切手动粘贴；
 *       无 Key / Key 无效置顶引导卡与「去配置 Key」按钮。
 * 样式全部 scoped，不改全局 styles.css。
 */
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from 'vue'
import {
  identify,
  getApiKey,
  setApiKey,
  getEndpoint,
  setEndpoint,
  getModel,
  setModel,
  validateEndpoint,
  DEFAULT_PROVIDER,
  DEFAULT_MODEL,
  ERR,
  MODULES
} from '../../lib/ai.js'
import { compressImage, clampCropRect, imageFromClipboard } from '../../lib/image.js'
import { saveProblem, PROBLEM_TYPES } from './store.js'

const emit = defineEmits(['saved'])

// ---- 状态 ----
const mode = ref('album') // photo | album | manual
const stage = ref('capture') // capture | preview | confirm
const originalFile = ref(null)
const preview = ref(null) // { dataUrl, blob, width, height, sourceWidth, sourceHeight }
const identifying = ref(false)
const saving = ref(false)
const identifyError = ref(null)
const showKeyGuide = ref(!getApiKey())
const showSettings = ref(false)
const keyInput = ref('')
const endpointInput = ref('')
const modelInput = ref('')
const toast = ref(null)
let toastTimer = null

// 确认表单
const formStem = ref('')
const formAnswer = ref('')
const formModule = ref('')
const formType = ref('choice')
const formSource = ref('manual')
const formConfidence = ref(null)
const formKp = ref(null)
// 学生原答案（V7 表 4：详情页"我的答案"与归因 AI 输入需要）
const formStudentAnswer = ref('')
// 识题返回的原始题干（人工编辑前），入库为 rawText 供追溯
const formRawText = ref(null)
// 录入计时：拿到图片/开始手动录入的时刻，入库时算 captureMs（试点指标"单题录入耗时"）
let captureStartTs = null

// 相机
const videoEl = ref(null)
const cameraOn = ref(false)
const cameraError = ref('')
let stream = null
// 授权弹窗期间用户可能切走页面：卸载后再拿到 stream，必须自己关掉，否则摄像头一直亮着
let disposed = false

// 裁剪
const overlayEl = ref(null)
const fileInput = ref(null)
const cropRect = ref(null) // 显示坐标 {x,y,w,h}
let cropStart = null

const ERR_TEXT = {
  [ERR.INVALID_KEY]: 'Key 无效或未配置',
  [ERR.QUOTA]: '配额不足或请求过频',
  [ERR.TIMEOUT]: '请求超时（20 秒）',
  [ERR.BAD_JSON]: '模型未能识别图片内容',
  [ERR.NETWORK]: '网络或服务端点异常'
}

const lowConfidence = computed(
  () => formSource.value === 'ai' && (formConfidence.value == null || formConfidence.value < 0.6 || !formAnswer.value)
)

const cropStyle = computed(() =>
  cropRect.value
    ? {
        left: `${cropRect.value.x}px`,
        top: `${cropRect.value.y}px`,
        width: `${cropRect.value.w}px`,
        height: `${cropRect.value.h}px`
      }
    : null
)

function notify(msg, kind = 'info') {
  toast.value = { msg, kind }
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toast.value = null), 4000)
}

// ---- 图片获取 ----
async function handleFile(file) {
  if (!file || !(file.type || '').startsWith('image/')) {
    notify('请选择图片文件（截图可直接 Ctrl+V 粘贴）', 'warn')
    return
  }
  try {
    const out = await compressImage(file)
    originalFile.value = file
    preview.value = out
    cropRect.value = null
    identifyError.value = null
    stage.value = 'preview'
    captureStartTs = Date.now()
    if (mode.value === 'manual') mode.value = 'album'
    stopCamera()
  } catch {
    notify('图片读取失败，请换一张试试', 'err')
  }
}

function onFileInput(e) {
  handleFile(e.target.files?.[0])
  e.target.value = ''
}

function onDrop(e) {
  handleFile(e.dataTransfer?.files?.[0])
}

function onPaste(e) {
  if (showSettings.value) return
  const file = imageFromClipboard(e)
  if (file) {
    e.preventDefault()
    handleFile(file)
  }
}

// ---- 相机 ----
async function startCamera() {
  cameraError.value = ''
  if (!navigator.mediaDevices?.getUserMedia) {
    cameraError.value = '当前环境不支持相机（需 HTTPS 或原生 App），请改用「图片 / 粘贴」'
    return
  }
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
    if (disposed) {
      s.getTracks().forEach((t) => t.stop())
      return
    }
    stream = s
    cameraOn.value = true
    await nextTick()
    if (disposed) {
      stopCamera()
      return
    }
    if (videoEl.value) videoEl.value.srcObject = stream
  } catch {
    cameraError.value = '相机打开失败（可能未授权），请改用「图片 / 粘贴」'
  }
}

function stopCamera() {
  if (stream) {
    stream.getTracks().forEach((t) => t.stop())
    stream = null
  }
  cameraOn.value = false
}

function shoot() {
  const video = videoEl.value
  if (!video || !video.videoWidth) return
  const canvas = document.createElement('canvas')
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  canvas.getContext('2d').drawImage(video, 0, 0)
  canvas.toBlob((blob) => blob && handleFile(blob), 'image/jpeg', 0.9)
}

function switchMode(m) {
  if (m !== 'photo') stopCamera()
  mode.value = m
  if (m === 'manual') {
    identifyError.value = null
    openManual()
  } else if (m === 'photo') {
    stage.value = 'capture'
  } else {
    stage.value = preview.value && stage.value !== 'confirm' ? 'preview' : 'capture'
  }
}

// ---- 框选裁剪 ----
function relPoint(e) {
  const r = overlayEl.value.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top, W: r.width, H: r.height }
}

function onPointerDown(e) {
  if (!preview.value || !overlayEl.value) return
  e.preventDefault()
  overlayEl.value.setPointerCapture?.(e.pointerId)
  const p = relPoint(e)
  cropStart = p
  cropRect.value = { x: p.x, y: p.y, w: 0, h: 0 }
}

function onPointerMove(e) {
  if (!cropStart) return
  const p = relPoint(e)
  const x = Math.min(Math.max(Math.min(cropStart.x, p.x), 0), p.W)
  const y = Math.min(Math.max(Math.min(cropStart.y, p.y), 0), p.H)
  const x2 = Math.min(Math.max(Math.max(cropStart.x, p.x), 0), p.W)
  const y2 = Math.min(Math.max(Math.max(cropStart.y, p.y), 0), p.H)
  cropRect.value = { x, y, w: x2 - x, h: y2 - y }
}

function onPointerUp() {
  cropStart = null
  if (cropRect.value && (cropRect.value.w < 8 || cropRect.value.h < 8)) cropRect.value = null
}

async function applyCrop() {
  if (!cropRect.value || !originalFile.value || !preview.value) return
  const r = overlayEl.value.getBoundingClientRect()
  if (!r.width || !r.height) return
  // 当前显示的图可能已经被裁过一次：框选坐标要换算成"这张图对应的原图区域"里的相对位置，
  // 再用原图 + 绝对坐标去裁。直接按 originalFile 的原图尺寸换算，第二次裁剪必然裁错地方。
  const base = preview.value.crop || {
    x: 0,
    y: 0,
    w: preview.value.sourceWidth,
    h: preview.value.sourceHeight
  }
  const clamp01 = (v) => Math.min(Math.max(v, 0), 1)
  const fx0 = clamp01(cropRect.value.x / r.width)
  const fy0 = clamp01(cropRect.value.y / r.height)
  const fx1 = clamp01((cropRect.value.x + cropRect.value.w) / r.width)
  const fy1 = clamp01((cropRect.value.y + cropRect.value.h) / r.height)
  const crop = clampCropRect(
    {
      x: base.x + fx0 * base.w,
      y: base.y + fy0 * base.h,
      w: (fx1 - fx0) * base.w,
      h: (fy1 - fy0) * base.h
    },
    preview.value.sourceWidth,
    preview.value.sourceHeight
  )
  if (!crop) {
    notify('框选区域太小，换个大一点的框', 'warn')
    return
  }
  try {
    preview.value = await compressImage(originalFile.value, { crop })
    cropRect.value = null
    notify('已按框选区域裁剪并重新压缩', 'ok')
  } catch {
    notify('裁剪失败，请重试', 'err')
  }
}

// ---- 识别与降级 ----
function fillForm(r, source) {
  formStem.value = r.stem || ''
  formAnswer.value = r.answer || ''
  formModule.value = r.module || ''
  formConfidence.value = r.confidence
  formKp.value = r.kpCandidates
  formSource.value = source
  formStudentAnswer.value = ''
  formRawText.value = r.stem || null
}

function openManual() {
  formStem.value = ''
  formAnswer.value = ''
  formModule.value = ''
  formType.value = 'choice'
  formConfidence.value = null
  formKp.value = null
  formSource.value = 'manual'
  formStudentAnswer.value = ''
  formRawText.value = null
  if (!captureStartTs) captureStartTs = Date.now()
  stage.value = 'confirm'
}

async function doIdentify() {
  if (!preview.value || identifying.value) return
  if (!getApiKey()) {
    showKeyGuide.value = true
    notify('未配置 API Key：请先配置，或直接手动录入', 'warn')
    return
  }
  identifying.value = true
  identifyError.value = null
  try {
    const r = await identify(preview.value.dataUrl)
    fillForm(r, 'ai')
    stage.value = 'confirm'
    notify('识别完成，请核对后保存', 'ok')
  } catch (e) {
    identifyError.value = { code: e.code, message: e.message }
    if (e.code === ERR.INVALID_KEY) {
      showKeyGuide.value = true
      notify(ERR_TEXT[ERR.INVALID_KEY], 'warn')
    } else {
      // identify 内部已首发+重试共两次尝试；均失败 → 自动转手动粘贴，保留图片可重试
      openManual()
      notify(`识别失败（${ERR_TEXT[e.code] || '未知原因'}），已切换手动录入`, 'warn')
    }
  } finally {
    identifying.value = false
  }
}

// ---- 保存 ----
async function doSave() {
  if (!formStem.value.trim()) {
    notify('题干不能为空', 'warn')
    return
  }
  saving.value = true
  try {
    const record = await saveProblem({
      stem: formStem.value,
      answer: formAnswer.value,
      studentAnswer: formStudentAnswer.value,
      rawText: formRawText.value,
      module: formModule.value || null,
      type: formType.value,
      imageBlob: preview.value?.blob || null,
      source: formSource.value,
      confidence: formConfidence.value,
      // Vue 的 ref 会把数组包成响应式 Proxy，IndexedDB 无法结构化克隆 Proxy，
      // 必须摊平成普通数组再入库，否则 DataCloneError: [object Array] could not be cloned
      kpCandidates: Array.isArray(formKp.value) ? [...formKp.value] : null,
      captureMs: captureStartTs ? Date.now() - captureStartTs : null
    })
    emit('saved', record)
    notify('已入库，可在复习流程中继续归因', 'ok')
    resetAll()
  } catch (e) {
    notify(`保存失败：${e?.message || '本地存储异常'}`, 'err')
  } finally {
    saving.value = false
  }
}

function resetAll() {
  stage.value = 'capture'
  mode.value = 'album'
  preview.value = null
  originalFile.value = null
  cropRect.value = null
  identifyError.value = null
  formStem.value = ''
  formAnswer.value = ''
  formModule.value = ''
  formType.value = 'choice'
  formConfidence.value = null
  formKp.value = null
  formSource.value = 'manual'
  formStudentAnswer.value = ''
  formRawText.value = null
  captureStartTs = null
}

// ---- Key 配置 ----
function openSettings() {
  keyInput.value = getApiKey()
  endpointInput.value = getEndpoint()
  modelInput.value = getModel()
  showSettings.value = true
}

function saveSettings() {
  const check = validateEndpoint(endpointInput.value)
  if (!check.ok) {
    notify('没保存：' + check.message, 'err')
    return
  }
  setApiKey(keyInput.value.trim())
  setEndpoint(endpointInput.value.trim())
  setModel(modelInput.value.trim())
  showKeyGuide.value = !getApiKey()
  showSettings.value = false
  notify(getApiKey() ? '已保存 Key 与端点' : '已保存端点；Key 仍为空', 'ok')
}

onMounted(() => {
  disposed = false
  window.addEventListener('paste', onPaste)
})
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('paste', onPaste)
  stopCamera()
  clearTimeout(toastTimer)
})
</script>

<template>
  <section class="capture">
    <!-- 无 Key 引导 -->
    <div v-if="showKeyGuide" class="key-guide">
      <p class="kg-title">还没有配置 AI 服务商</p>
      <p class="kg-body">
        错程不内置 Key：填写你自己的 API Key 与端点后，题目图片由设备直连服务商识别。
        不配置也可以手动录题，全程不外发。
      </p>
      <div class="row">
        <button class="primary" @click="openSettings">去配置 Key</button>
        <button class="ghost" @click="showKeyGuide = false">稍后再说</button>
      </div>
    </div>

    <!-- 入口切换 -->
    <div class="modes">
      <button :class="{ on: mode === 'photo' }" @click="switchMode('photo')">拍照</button>
      <button :class="{ on: mode === 'album' }" @click="switchMode('album')">图片 / 粘贴</button>
      <button :class="{ on: mode === 'manual' }" @click="switchMode('manual')">手动录入</button>
    </div>

    <!-- 获取图片 -->
    <template v-if="stage === 'capture'">
      <div v-if="mode === 'photo'" class="panel">
        <video v-show="cameraOn" ref="videoEl" class="camera" autoplay playsinline muted></video>
        <p v-if="cameraError" class="warn-text">{{ cameraError }}</p>
        <div class="row">
          <button v-if="!cameraOn" class="primary" @click="startCamera">打开相机</button>
          <button v-else class="primary" @click="shoot">拍摄</button>
          <button v-if="cameraOn" class="ghost" @click="stopCamera">关闭相机</button>
        </div>
      </div>
      <div
        v-else-if="mode === 'album'"
        class="panel drop"
        @dragover.prevent
        @drop.prevent="onDrop"
      >
        <p class="drop-title">选择、拖入或粘贴题目图片</p>
        <p class="drop-hint">截图后按 Ctrl+V 直接粘贴；支持拖拽。上传后自动压到长边 1280。拍照请框选题目区域，裁掉姓名学号栏。</p>
        <button class="primary" @click="fileInput?.click()">选择图片</button>
        <input ref="fileInput" type="file" accept="image/*" hidden @change="onFileInput" />
      </div>
    </template>

    <!-- 预览 + 框选裁剪 + 识别 -->
    <div v-if="stage === 'preview' && preview" class="panel">
      <div
        ref="overlayEl"
        class="preview-wrap"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <img :src="preview.dataUrl" alt="题目预览" draggable="false" />
        <div v-if="cropRect" class="crop-rect" :style="cropStyle"></div>
      </div>
      <p class="meta">
        {{ preview.width }}×{{ preview.height }} · 长边≤1280 · JPEG 0.8 · 拖动框选题目区域，裁掉姓名学号栏
      </p>
      <div class="row">
        <button v-if="cropRect" class="primary" @click="applyCrop">应用裁剪</button>
        <button v-if="cropRect" class="ghost" @click="cropRect = null">取消框选</button>
        <button class="ghost" @click="resetAll">换一张</button>
      </div>
      <div class="row">
        <button class="primary" :disabled="identifying" @click="doIdentify">
          {{ identifying ? '识别中…' : 'AI 识别' }}
        </button>
        <button class="ghost" :disabled="identifying" @click="openManual()">手动录入</button>
      </div>
      <p v-if="identifying" class="hint-text">
        最长 20 秒，失败自动重试一次；图片此刻直连你配置的服务商。
      </p>
    </div>

    <!-- 确认 / 手动录入表单 -->
    <div v-if="stage === 'confirm'" class="panel">
      <div v-if="identifyError" class="fail-banner">
        <p>识别失败：{{ identifyError.message }}</p>
        <p class="hint-text">已自动切换手动录入（内部已尝试两次）。可粘贴题干，或重试识别。</p>
        <button v-if="preview" class="ghost" :disabled="identifying" @click="doIdentify">
          {{ identifying ? '识别中…' : '重试识别' }}
        </button>
      </div>
      <p v-if="lowConfidence" class="warn-text">
        图片可能模糊或答案未印出：请人工核对补全；不确定就留空，不要猜。
      </p>
      <label class="field">
        <span>题干 *</span>
        <textarea v-model="formStem" rows="4" placeholder="识别结果可编辑；手动模式直接粘贴题干"></textarea>
      </label>
      <label class="field">
        <span>答案（可留空）</span>
        <input v-model="formAnswer" type="text" placeholder="图中没有答案就留空" />
      </label>
      <label class="field">
        <span>我的答案（选填）</span>
        <input v-model="formStudentAnswer" type="text" placeholder="当时做错的答案，归因分析要用" />
      </label>
      <div class="field-row">
        <label class="field">
          <span>模块</span>
          <select v-model="formModule">
            <option value="">未定</option>
            <option v-for="m in MODULES" :key="m" :value="m">{{ m }}</option>
          </select>
        </label>
        <label class="field">
          <span>题型</span>
          <select v-model="formType">
            <option v-for="t in PROBLEM_TYPES" :key="t.key" :value="t.key">{{ t.label }}</option>
          </select>
        </label>
      </div>
      <p v-if="formKp?.length" class="kp-line">
        知识点候选：
        <span v-for="k in formKp" :key="k" class="kp-chip">{{ k }}</span>
      </p>
      <p v-if="formConfidence != null" class="meta">识别置信度 {{ Math.round(formConfidence * 100) }}%</p>
      <div class="row">
        <button class="primary" :disabled="saving" @click="doSave">
          {{ saving ? '保存中…' : '保存入库' }}
        </button>
        <button class="ghost" @click="resetAll">取消</button>
      </div>
    </div>

    <!-- Key 配置对话框 -->
    <div v-if="showSettings" class="dialog-mask" @click.self="showSettings = false">
      <div class="dialog">
        <h2>配置 AI 服务商（BYOK）</h2>
        <p class="hint-text">
          Key 只保存在本机浏览器，不进数据库、不上传任何我们的服务器（本项目没有后端）。
          识题时图片直连你填写的服务商，是否留存按它的条款。
        </p>
        <label class="field">
          <span>API Key</span>
          <input v-model="keyInput" type="password" placeholder="必填，例如智谱开放平台的 Key" autocomplete="off" />
        </label>
        <label class="field">
          <span>端点（chat/completions 完整地址）</span>
          <input v-model="endpointInput" type="url" :placeholder="DEFAULT_PROVIDER.endpoint" />
        </label>
        <label class="field">
          <span>模型（需支持图片输入）</span>
          <input v-model="modelInput" type="text" :placeholder="DEFAULT_MODEL" />
        </label>
        <p class="hint-text">
          默认智谱：在 open.bigmodel.cn 注册并创建 Key，免费视觉模型 glm-4v-flash 即可识题。
          换其他服务商需支持 OpenAI 兼容格式；App 内不受跨域限制，浏览器版另需支持浏览器直连（CORS）。
        </p>
        <div class="row">
          <button class="primary" @click="saveSettings">保存</button>
          <button class="ghost" @click="showSettings = false">取消</button>
        </div>
      </div>
    </div>

    <div v-if="toast" :class="['toast', toast.kind]">{{ toast.msg }}</div>
  </section>
</template>

<style scoped>
.capture {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.key-guide {
  padding: 14px;
  border: 1px solid rgba(74, 158, 255, 0.4);
  border-radius: 12px;
  background: rgba(74, 158, 255, 0.08);
}
.kg-title {
  margin: 0 0 6px;
  font-size: 15px;
  font-weight: 600;
}
.kg-body {
  margin: 0 0 12px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
}
.modes {
  display: flex;
  gap: 6px;
}
.modes button {
  flex: 1;
  padding: 9px 6px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface);
  color: var(--muted);
  font-size: 13px;
  font-family: inherit;
}
.modes button.on {
  border-color: var(--accent);
  color: var(--accent);
  background: rgba(74, 158, 255, 0.12);
}
.panel {
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.drop {
  align-items: center;
  text-align: center;
  padding: 28px 14px;
  border-style: dashed;
}
.drop-title {
  margin: 0;
  font-size: 15px;
}
.drop-hint {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}
.camera {
  width: 100%;
  border-radius: 8px;
  background: #000;
}
.preview-wrap {
  position: relative;
  touch-action: none;
  user-select: none;
  cursor: crosshair;
}
.preview-wrap img {
  display: block;
  width: 100%;
  border-radius: 8px;
}
.crop-rect {
  position: absolute;
  border: 2px dashed var(--accent);
  background: rgba(74, 158, 255, 0.15);
  pointer-events: none;
}
.meta {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}
.row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
button.primary,
button.ghost {
  padding: 10px 16px;
  border-radius: 8px;
  font-size: 14px;
  font-family: inherit;
  border: 1px solid var(--line);
}
button.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #0b1016;
  font-weight: 600;
}
button.ghost {
  background: transparent;
  color: var(--text);
}
button:disabled {
  opacity: 0.55;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  color: var(--muted);
}
.field input,
.field textarea,
.field select {
  padding: 9px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--bg);
  color: var(--text);
  font-size: 14px;
  font-family: inherit;
}
.field textarea {
  resize: vertical;
}
.field-row {
  display: flex;
  gap: 10px;
}
.field-row .field {
  flex: 1;
}
.kp-line {
  margin: 0;
  font-size: 13px;
  color: var(--muted);
}
.kp-chip {
  display: inline-block;
  margin: 2px 4px 2px 0;
  padding: 3px 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  font-size: 12px;
  color: var(--text);
}
.warn-text {
  margin: 0;
  color: #e0b34a;
  font-size: 13px;
  line-height: 1.6;
}
.hint-text {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}
.fail-banner {
  padding: 10px;
  border: 1px solid rgba(224, 179, 74, 0.4);
  border-radius: 8px;
  background: rgba(224, 179, 74, 0.08);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.fail-banner p {
  margin: 0;
  font-size: 13px;
}
.dialog-mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  z-index: 30;
}
.dialog {
  width: 100%;
  max-width: 420px;
  max-height: 85vh;
  overflow-y: auto;
  padding: 18px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.dialog h2 {
  margin: 0;
  font-size: 17px;
}
.toast {
  position: fixed;
  left: 50%;
  bottom: calc(72px + env(safe-area-inset-bottom));
  transform: translateX(-50%);
  max-width: 86vw;
  padding: 10px 16px;
  border-radius: 8px;
  font-size: 13px;
  background: var(--surface);
  border: 1px solid var(--line);
  color: var(--text);
  z-index: 40;
}
.toast.ok {
  border-color: rgba(74, 158, 255, 0.5);
}
.toast.warn {
  border-color: rgba(224, 179, 74, 0.5);
}
.toast.err {
  border-color: rgba(224, 106, 106, 0.6);
}
</style>
