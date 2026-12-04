<template>
  <div style="padding: 24px; font-size: 16px; line-height: 1.8; color: #222;">
    <h2 style="font-size: 26px; margin: 0 0 16px;">设置与档案</h2>

    <!-- API 配置 -->
    <section style="border: 1px solid #ddd; border-radius: 8px; padding: 16px; margin-bottom: 20px;">
      <h3 style="font-size: 19px; margin: 0 0 12px;">API 配置（BYOK）</h3>
      <p style="color: #888; font-size: 14px; margin: 0 0 12px;">
        Key 只保存在你自己的设备上，不上传服务器。默认引导智谱免费档。
      </p>

      <div style="margin-bottom: 10px;">
        <label style="display: block; margin-bottom: 4px;">API Key</label>
        <input
          v-model="apiKey"
          type="text"
          placeholder="粘贴你的 API Key"
          style="width: 100%; padding: 8px; font-size: 15px; box-sizing: border-box;"
        />
      </div>

      <div style="margin-bottom: 10px;">
        <label style="display: block; margin-bottom: 4px;">服务端点</label>
        <input
          v-model="endpoint"
          type="text"
          style="width: 100%; padding: 8px; font-size: 15px; box-sizing: border-box;"
        />
      </div>

      <div style="margin-bottom: 12px;">
        <label style="display: block; margin-bottom: 4px;">模型</label>
        <input
          v-model="model"
          type="text"
          style="width: 100%; padding: 8px; font-size: 15px; box-sizing: border-box;"
        />
      </div>

      <button @click="saveConfig" style="font-size: 16px; padding: 8px 18px; cursor: pointer;">
        保存配置
      </button>
    </section>

    <!-- 数据管理 -->
    <section style="border: 1px solid #ddd; border-radius: 8px; padding: 16px;">
      <h3 style="font-size: 19px; margin: 0 0 12px;">数据管理</h3>

      <div style="margin-bottom: 12px;">
        <button @click="onExport" style="font-size: 16px; padding: 8px 18px; cursor: pointer;">
          导出档案
        </button>
        <span style="color: #888; font-size: 14px; margin-left: 8px;">导出文件不含 API Key</span>
      </div>

      <div style="margin-bottom: 12px;">
        <input type="file" accept=".json" @change="onImport" style="font-size: 15px;" />
      </div>

      <div>
        <button @click="onClear" style="font-size: 16px; padding: 8px 18px; cursor: pointer; color: #d33;">
          清空全部数据
        </button>
      </div>
    </section>

    <p v-if="message" style="margin-top: 20px; font-size: 16px;">{{ message }}</p>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue'
import { downloadArchive, importArchive, clearAll } from '../../lib/exporter.js'
import {
  getApiKey, setApiKey,
  getEndpoint, setEndpoint,
  getModel, setModel
} from '../../lib/ai.js'

const message = ref('')
const apiKey = ref('')
const endpoint = ref('')
const model = ref('')

onMounted(() => {
  apiKey.value = getApiKey()
  endpoint.value = getEndpoint()
  model.value = getModel()
})

function saveConfig() {
  setApiKey(apiKey.value.trim())
  setEndpoint(endpoint.value.trim())
  setModel(model.value.trim())
  message.value = '配置已保存到本机'
}

async function onExport() {
  try {
    await downloadArchive()
    message.value = '导出成功，请查看下载文件夹'
  } catch (e) {
    message.value = '导出失败：' + e.message
  }
}

async function onImport(event) {
  const file = event.target.files?.[0]
  if (!file) return
  try {
    await importArchive(file)
    message.value = '导入成功'
  } catch (e) {
    message.value = '导入失败：' + e.message
  }
}

async function onClear() {
  if (!confirm('确定要清空全部数据吗？此操作不可恢复。')) return
  try {
    await clearAll()
    message.value = '已清空'
  } catch (e) {
    message.value = '清空失败：' + e.message
  }
}
</script>