<script setup>
import { computed, onMounted, ref } from 'vue'
import TodayPage from './pages/today/TodayPage.vue'
import CapturePage from './pages/capture/CapturePage.vue'
import ProfilePage from './pages/profile/ProfilePage.vue'
import WeeklyPage from './pages/weekly/WeeklyPage.vue' 
import MapPage from './pages/map/MapPage.vue'
import { pruneExpired } from './lib/guardrail-service'
import { runDataMigrations } from './lib/review-service'
import { cleanupExportCache } from './lib/save-file'
import { installAiBridge } from './lib/ai-context'

const tabs = [
  { key: 'today', label: '今日复习', hint: '每天三到八道题，从已录错题里按到期与掌握度挑出来', todo: '今日队列与作答流程' },
  { key: 'capture', label: '录题', hint: '拍照或粘贴题干，识题后确认错因', todo: '拍照、裁剪、识题与归因确认' },
  { key: 'map', label: '薄弱点', hint: '按模块分组的掌握度，只给结论', todo: '知识点列表与三档配色' },
  { key: 'profile', label: '档案', hint: 'Key 与端点配置、导出导入、周报', todo: 'Key 配置、JSON 导出、周报 PDF' },
  { key: 'weekly', label: '周报', hint: '本周复习情况与下周重点', todo: '本周统计与周报导出' }
]

const active = ref('today')
const current = computed(() => tabs.find((t) => t.key === active.value))

// 启动时清一次过期的过程记录：缺 30 天、轨迹 90 天，清不动就留到下次，不打断打开应用
// 同时挂 window.cuocheng 桥：这是给 AI 用的前端，AI 必须能直接读到学生状态，而不是去抠界面
onMounted(() => {
  pruneExpired().catch(() => {})
  // 老版本升上来要补的东西都在这：回填 masteryParts 的档位/宽限期、
  // 给存量已掌握题补保持复查。按 meta.dataRev 判断，跑过一次就不再跑
  runDataMigrations().catch((e) => {
    // 失败不挡打开应用（dataRev 没写进去，下次启动会重试），但别静默吞掉
    console.warn('[cuocheng] 数据迁移未完成，下次启动会重试：', e?.message || e)
  })
  // 导出档案上次没删干净（App 被杀时定时器不跑），开机顺手扫一遍
  cleanupExportCache().catch(() => {})
  try {
    installAiBridge()
  } catch {
    // 桥挂不上不影响人用界面
  }
})
</script>

<template>
  <div class="app">
    <main class="page">
      <TodayPage v-if="active === 'today'" />

      <template v-else>
        <h1>{{ current.label }}</h1>
        <p class="hint">{{ current.hint }}</p>
        <CapturePage v-if="active === 'capture'" />
        <ProfilePage v-else-if="active === 'profile'" />
        <MapPage v-else-if="active === 'map'" />
        <WeeklyPage v-else-if="active === 'weekly'" />
        <div v-else class="card">
          <p class="card-title">待实现</p>
          <p class="card-body">{{ current.todo }}</p>
        </div>
      </template>
    </main>

    <nav class="tabs">
      <button
        v-for="t in tabs"
        :key="t.key"
        :class="{ on: t.key === active }"
        @click="active = t.key"
      >
        {{ t.label }}
      </button>
    </nav>
  </div>
</template>
