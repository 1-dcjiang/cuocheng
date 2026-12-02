import Dexie from 'dexie'

/**
 * 六张表，全部存在设备本地。字段与技术文档表 4 保持一致。
 * 注意：API Key 不进这张库，见 ai.js。
 */
export const SCHEMA_VERSION = 1

export const db = new Dexie('cuocheng')

db.version(1).stores({
  // 错题主记录；图片以 Blob 单独存放
  problems: '++id, createdAt, module, knowledgePointId, type, status',
  // 错因与知识点标签；confirmed 记录学生是否确认
  attributions: '++id, problemId, knowledgePointId, confirmed',
  // 知识点主数据与当前掌握度
  knowledgePoints: '++id, module, name, mastery, lastReviewAt',
  // 排期任务，一次复习一条
  reviews: '++id, problemId, dueDate, stage, status, result',
  // 作答明细，掌握度与周报的计算来源
  attempts: '++id, reviewId, createdAt',
  // 版本号、服务商端点与配置、掌握度权重
  meta: '&key'
})

// TODO: 导出时写 schemaVersion，导入时按版本逐级迁移，老档案不能因为升级打不开
export function readSchemaVersion() {
  return SCHEMA_VERSION
}
