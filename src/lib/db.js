import Dexie from 'dexie'

/**
 * 七张表，全部存在设备本地。字段与技术文档表 4 保持一致。
 * 注意：API Key 不进这张库，见 ai.js。
 */
/**
 * 数据（档案）格式版本，和 Dexie 的表结构版本不是一回事：
 * - 这个数写进导出档案的 schemaVersion，也存进 meta 的 dataRev；
 *   启动时 dataRev < SCHEMA_VERSION 就依次跑迁移（见 review-service#runDataMigrations）。
 * - Dexie 的结构版本在下面 db.version(n) 里，v2 之后没再加表就一直是 2。
 * 升到 3 的原因：masteryParts 新增 stageProgress / graceDays，reviews 新增 kind。
 * 旧版 App 读到这里会拒绝导入新档案，而不是把保持复查当普通第 4 档处理。
 */
export const SCHEMA_VERSION = 3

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

/**
 * v2：加一张过程护栏表 traces。
 * 三类记录（trace / gap / snapshot）共用一张表，用 recordKind 区分——
 * 它们查询方式一致（按锚点、按类型、按时间），拆三张只会让事务列表变长。
 *
 * 老库升级不迁移数据：v1 没有过程记录，新建空表即可，原有六张表原样保留。
 */
db.version(2).stores({
  traces: '++id, anchorKey, recordKind, stage, createdAt, expiresAt'
})

// 老档案按 schemaVersion 判断能不能导入（版本更高就拒绝）；
// 库内的数据修订号存在 meta 的 dataRev 里，由 runDataMigrations 逐级补齐
export function readSchemaVersion() {
  return SCHEMA_VERSION
}