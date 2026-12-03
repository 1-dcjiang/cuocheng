<template>
  <div style="padding: 20px;">
    <h2>设置与档案</h2>

    <div style="margin: 20px 0;">
      <button @click="onExport">导出档案</button>
    </div>

    <div style="margin: 20px 0;">
      <input type="file" accept=".json" @change="onImport" />
    </div>

    <div style="margin: 20px 0;">
      <button @click="onClear" style="color: red;">清空全部数据</button>
    </div>

    <p v-if="message" style="margin-top: 20px;">{{ message }}</p>
  </div>
</template>

<script setup>
import { ref } from 'vue'
import { downloadArchive, importArchive, clearAll } from '../../lib/exporter.js'

const message = ref('')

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
  event.target.value = ''
  if (!file) return
  // 导入是覆盖式：先清空再写入，不问一句就把现在的数据换掉了
  if (!confirm(`将用「${file.name}」里的档案替换本机现有全部数据（题目、复习记录、进度），确定？`)) return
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