<template>
  <div class="pf">
    <header class="pf-head">
      <h2>⚙️ 设置与档案</h2>
      <p class="pf-sub">配置 AI 服务、管理你的学习数据</p>
    </header>

    <section class="pf-card">
      <h3 class="pf-title">API 配置（BYOK）</h3>
      <p class="pf-note">
        Key 只保存在你自己的设备上，不上传服务器。默认引导智谱免费档。
      </p>

      <label class="pf-label">API Key</label>
      <input v-model="apiKey" type="password" autocomplete="off" class="pf-input" placeholder="粘贴你的 API Key" />

      <label class="pf-label">服务端点</label>
      <input v-model="endpoint" type="url" class="pf-input" placeholder="https://…/chat/completions" />

      <label class="pf-label">模型</label>
      <input v-model="model" type="text" class="pf-input" />

      <button class="pf-btn pf-btn-primary" @click="saveConfig">保存配置</button>
    </section>

    <section class="pf-card">
      <h3 class="pf-title">数据管理</h3>

      <div class="pf-row">
        <button class="pf-btn pf-btn-primary" @click="onExport">导出档案</button>
        <span class="pf-tip">导出文件不含 API Key，也不含题目原图</span>
      </div>

      <div class="pf-row">
        <input type="file" accept=".json" @change="onImport" class="pf-file" />
      </div>

      <!-- 导入二次确认：WebView 不弹 window.confirm，确认必须做在页面里 -->
      <div v-if="pendingImport" class="pf-confirm">
        <p class="pf-confirm-title">即将导入 {{ pendingSummary }}</p>
        <p class="pf-warn">导入会覆盖本机现有全部数据（题目、错因、排期、作答与过程记录），无法撤销。</p>
        <p class="pf-warn">档案里不含题目图片：换设备导入时，本机原有的题目原图会一并消失。同一台机器「导出后再导入」会自动按题目认回原图。</p>
        <div class="pf-row">
          <button class="pf-btn pf-btn-primary" :disabled="importing" @click="confirmImport">确认导入</button>
          <button class="pf-btn" :disabled="importing" @click="pendingImport = null">取消</button>
        </div>
      </div>

      <div class="pf-row">
        <button class="pf-btn pf-btn-danger" @click="confirmingClear = true">清空全部数据</button>
      </div>

      <div v-if="confirmingClear" class="pf-confirm">
        <p class="pf-confirm-title">确定清空全部数据？</p>
        <p class="pf-warn">将同时清除本机保存的 API Key 与端点配置。此操作不可恢复。</p>
        <div class="pf-row">
          <button class="pf-btn pf-btn-danger" :disabled="clearing" @click="doClear">确认清空</button>
          <button class="pf-btn" :disabled="clearing" @click="confirmingClear = false">取消</button>
        </div>
      </div>
    </section>

    <p v-if="message" class="pf-msg">{{ message }}</p>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { downloadArchive, importArchive, readArchive, clearAll, TABLE_LABELS } from '../../lib/exporter.js'
import { runDataMigrations } from '../../lib/review-service.js'
import {
  getApiKey, setApiKey, validateEndpoint,
  getEndpoint, setEndpoint,
  getModel, setModel
} from '../../lib/ai.js'

const message = ref('')
const apiKey = ref('')
const endpoint = ref('')
const model = ref('')
const pendingImport = ref(null)
const importing = ref(false)
const confirmingClear = ref(false)
const clearing = ref(false)

onMounted(() => {
  apiKey.value = getApiKey()
  endpoint.value = getEndpoint()
  model.value = getModel()
})

function saveConfig() {
  const check = validateEndpoint(endpoint.value)
  if (!check.ok) {
    message.value = '没保存：' + check.message
    return
  }
  setApiKey(apiKey.value.trim())
  setEndpoint(endpoint.value.trim())
  setModel(model.value.trim())
  message.value = '配置已保存到本机'
}

async function onExport() {
  try {
    const how = await downloadArchive()
    message.value =
      how === 'canceled'
        ? '已取消导出'
        : how === 'shared'
          ? '档案已生成，请在系统分享面板里选「保存到文件」'
          : '导出成功，请查看下载文件夹'
  } catch (e) {
    message.value = '导出失败：' + (e?.message || '未知原因')
  }
}

async function onImport(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  try {
    // 只解析校验，不动库；确认后才真正写入
    const parsed = await readArchive(file)
    pendingImport.value = { file, parsed }
    message.value = ''
  } catch (e) {
    pendingImport.value = null
    message.value = '导入失败：' + e.message
  }
}

const pendingSummary = computed(() => {
  const counts = pendingImport.value?.parsed?.counts || {}
  return Object.keys(counts)
    .filter((k) => counts[k] > 0)
    .map((k) => `${TABLE_LABELS[k] || k} ${counts[k]} 条`)
    .join('、') || '空档案'
})

async function confirmImport() {
  if (!pendingImport.value || importing.value) return
  importing.value = true
  try {
    const res = await importArchive(pendingImport.value.file, { parsed: pendingImport.value.parsed })
    // 老档案（v0.1.6 及以前）缺 mastered 的保持复查、缺 masteryParts 的档位与宽限期，
    // 导入后立刻补，别等下次打开应用才生效
    await runDataMigrations().catch((e) => {
      console.warn('[cuocheng] 导入后迁移未完成：', e?.message || e)
    })
    message.value = res.imagesKept
      ? `导入成功，已覆盖原有数据，并认回 ${res.imagesKept} 道题的原图`
      : '导入成功，已覆盖原有数据'
    pendingImport.value = null
  } catch (e) {
    message.value = '导入失败：' + e.message
  } finally {
    importing.value = false
  }
}

async function doClear() {
  if (clearing.value) return
  clearing.value = true
  try {
    await clearAll()
    // V7 计划 4.4：清空数据时一并清除 Key 与端点配置（Key 只在 localStorage，不在库里）
    setApiKey('')
    setEndpoint('')
    setModel('')
    apiKey.value = ''
    endpoint.value = getEndpoint()
    model.value = getModel()
    confirmingClear.value = false
    message.value = '已清空（含 API Key 与端点配置）'
  } catch (e) {
    message.value = '清空失败：' + e.message
  } finally {
    clearing.value = false
  }
}
</script>

<style scoped>
.pf {
  padding: 24px 20px 40px;
  background: linear-gradient(180deg, #f8fafd 0%, #f4f6fa 100%);
  min-height: 100%;
  font-size: 16px;
  color: #1f2d3d;
}
.pf-head h2 {
  margin: 0 0 4px;
  font-size: 26px;
}
.pf-sub {
  margin: 0 0 20px;
  color: #7a8899;
  font-size: 15px;
}
.pf-card {
  background: linear-gradient(180deg, #fefdfb 0%, #fbfaf7 100%);
  border: 1px solid #eef1f5;
  border-left: 4px solid #3b82f6;
  border-radius: 14px;
  padding: 20px;
  margin-bottom: 16px;
  box-shadow: 0 2px 10px rgba(31, 45, 61, 0.06);
}
.pf-title {
  margin: 0 0 12px;
  font-size: 19px;
  color: #1f2d3d;
  padding-left: 10px;
  border-left: 3px solid #3b82f6;
}
.pf-note {
  margin: 0 0 14px;
  color: #8a95a5;
  font-size: 14px;
  line-height: 1.6;
}
.pf-label {
  display: block;
  margin: 12px 0 6px;
  font-size: 15px;
  color: #39485a;
}
.pf-input {
  width: 100%;
  box-sizing: border-box;
  padding: 10px 12px;
  font-size: 15px;
  border: 1px solid #dde3ea;
  border-radius: 9px;
  background: #ffffff;
  color: #1f2d3d;
  transition: border-color 0.2s, box-shadow 0.2s;
}
.pf-input:focus {
  outline: none;
  border-color: #3b82f6;
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.15);
}
.pf-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 12px 0;
}
.pf-tip {
  color: #8a95a5;
  font-size: 14px;
}
.pf-file {
  font-size: 15px;
}
.pf-btn {
  font-size: 16px;
  padding: 10px 20px;
  border: 0;
  border-radius: 10px;
  cursor: pointer;
  transition: transform 0.1s, box-shadow 0.2s;
}
.pf-btn:active {
  transform: scale(0.98);
}
.pf-btn-primary {
  background: linear-gradient(135deg, #4f8ef7 0%, #3b82f6 100%);
  color: #fff;
  box-shadow: 0 2px 8px rgba(59, 130, 246, 0.28);
  margin-top: 16px;
}
.pf-btn-danger {
  background: linear-gradient(135deg, #f77b7b 0%, #e74c3c 100%);
  color: #fff;
  box-shadow: 0 2px 8px rgba(231, 76, 60, 0.25);
}
.pf-msg {
  margin-top: 20px;
  padding: 12px 16px;
  background: #eef5ff;
  border-radius: 10px;
  color: #2563c9;
  font-size: 15px;
}
.pf-confirm {
  margin: 12px 0;
  padding: 14px 16px;
  border: 1px solid #f3d3cf;
  border-radius: 12px;
  background: #fff7f6;
}
.pf-confirm-title {
  margin: 0 0 6px;
  font-weight: 600;
  color: #b03a2e;
}
.pf-warn {
  margin: 0 0 6px;
  font-size: 14px;
  line-height: 1.6;
  color: #a34a3f;
}
</style>
