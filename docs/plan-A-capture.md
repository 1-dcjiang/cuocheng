# A 模块规划：录题与识题（入口链路）

> Owner：A ｜ 分支：`feat/capture` ｜ 基线：`main@5693047`（12.2 上午定版）
> 状态：实现随本文档同批交付；契约以 12.2 冻结版为准，本文档不新增契约。

## 1. 范围与边界

**A 负责（可写）**

- `src/pages/capture/`（新目录，整目录归 A）
- `src/lib/ai.js`（在既有骨架上实现，保留全部既有导出）
- `src/lib/image.js`（新文件）
- `src/lib/ai.mock.js`（新文件，供 B/C 并行开发的替身，导出面与 ai.js 对齐）
- `tests/`（新目录，A 的单元测试；B/C 追加自己的测试文件不冲突）
- `docs/`（新目录，本文档、验收用例、打包说明）
- `capacitor.config.json`、`package.json`（Capacitor 打包归 A，唯一构建流水线）
- `src/App.vue`：**最小挂载改动**（冻结文件定版后只由 A 改；本次仅 import + 录题 tab 的 `v-if` 渲染，diff 单独列出供 PR 复核）

**绝不触碰**

- `src/lib/db.js`（六张表结构，零改动）
- `src/styles.css`（零改动；录题页全部用 SFC scoped 样式，不追加全局类名）
- `src/lib/schedule.js`、`src/lib/mastery.js`（B 的领域）
- B/C 的页面目录（尚未创建，不代建）

## 2. 冻结契约（不变）

```
identify(image) → { stem, answer, module, kpCandidates, confidence } | throw ERR
```

- `image`：JPEG dataURL（长边 ≤1280、质量 0.8，由 image.js 产出）。
- 五字段恒在；模型没给出的字段为 `null`，**禁止编造答案**（prompt 约束 + 本地校验双保险）。
- `module` ∈ 四个冻结模块名，否则 `null`：
  `有理数与运算`、`一元一次方程（组）`、`整式乘法与因式分解`、`一次函数`
- `kpCandidates`：字符串数组（知识点候选，去重、≤5 个）或 `null`。
- `confidence`：[0,1] 数值或 `null`。
- 失败抛 `Error`，`err.code ∈ ERR`（沿用骨架五类）：
  `invalid_key` / `quota` / `timeout` / `bad_json` / `network`。
  未配置 Key 也归入 `invalid_key`（UI 据此出引导按钮）。

骨架既有导出全部保留：`DEFAULT_PROVIDER`、`REQUEST_TIMEOUT=20000`、`MAX_RETRY=1`、
`ERR`、`PROMPTS`、`getApiKey/setApiKey/getEndpoint/setEndpoint`、`requestJSON`、`parseJSON`。
B（归因）、C（周报）继续走 `requestJSON({ prompt, image? })`，本次一并实现。

## 3. 请求与重试策略

- 端点/Key：`localStorage['cuocheng.endpoint']` / `['cuocheng.apiKey']`（骨架既定）；
  新增模型名 `localStorage['cuocheng.model']`，默认 `glm-4v-flash`（与默认智谱端点配套，免费视觉模型）。
- OpenAI 兼容 `chat/completions` 格式，`image_url` 传 dataURL；`temperature: 0`。
- 每次请求 `AbortController` 20s 超时；**首发 + 重试一次 = 最多两次尝试**。
- 可重试：网络错误、超时、5xx、429、BAD_JSON（含"合法 JSON 但 stem 为空"）。
- 不重试：401/403（invalid_key）、402（quota）、其他 4xx。
- 两次均失败 → 抛最后一次错误；**页面收到非 invalid_key 的失败即自动切手动粘贴**，
  保留已拍图片，提供"重试识别"。invalid_key 则置顶引导卡 + 「去配置 Key」按钮。
- Web 直连受 CORS 约束，只对接支持浏览器直连的服务商（默认智谱）；
  Capacitor 原生 HTTP 不受 CORS 限制（见打包文档，本期仍走 WebView fetch）。

## 4. 数据流与入库

```
拍照/上传/粘贴 → image.js 压缩(1280/JPEG0.8) → [可选框选裁剪→重压缩]
  → identify(dataUrl) → 结果确认表单（可编辑、缺字段留空提示人工补全）
  → store.saveProblem() → db.problems（Dexie，图片 Blob 随记录存放）
手动粘贴：同一表单，source='manual'，不调 AI、全程不外发。
```

`problems` 记录字段（与 db.js 索引对齐，不改表结构）：

| 字段 | 说明 |
| --- | --- |
| id | Dexie 自增 |
| createdAt | 毫秒时间戳（索引） |
| module | 四模块之一或 null（索引） |
| knowledgePointId | 入库时 null，归因确认后由 B 回填（索引） |
| type | choice / fill / judge / solution，UI 选择，默认 choice（索引） |
| status | 'new'（待归因）；后续状态由 B 定义（索引） |
| stem / answer | 题干 / 答案文本，answer 可为 null |
| image | JPEG Blob（不索引，"图片以 Blob 单独存放"） |
| source | 'ai' / 'manual' |
| confidence | 数值或 null |
| kpCandidates | 字符串数组或 null，供 B 归因确认用 |

页面 `emit('saved', record)`，App 壳后续可把 B 的归因流程接在保存之后（本期不接）。

## 5. Mock 策略（B/C 不等 A）

`src/lib/ai.mock.js`：导出面与 ai.js 完全一致（有契约对齐测试保证）。

- `identify()` 返回固定印刷选择题样例（module=一元一次方程（组），confidence 0.93）。
- `setMockScenario('ok' | 'blurry' | 'fail' | 'nokey')`：B/C 可演练模糊降级、两次失败转手动、无 Key 引导。
- `requestJSON()` 按 PROMPTS.attribute / weekly 返回 canned JSON / 文本。
- 切换方式：import 路径换成 `../lib/ai.mock.js` 即可，函数签名零差异；A 接口就位后换回。

## 6. 测试与验收

- 单元测试：`node --test tests/`（零新增测试依赖，Node ≥18 自带 test runner）。
  - image：目标尺寸计算、裁剪框约束、dataURL→Blob、粘贴事件取图。
  - ai：parseJSON 容错（围栏/前后缀 prose）、normalize 缺字段→null、module 白名单、
    超时→重试→抛码、401 不重试、429/5xx 重试、两次失败抛最后一次错误、无 Key 抛 invalid_key。
  - mock：导出面对齐、契约形状、场景切换。
  - store：buildProblemRecord 字段与默认值。
- 浏览器侧（canvas/getUserMedia/Dexie）无法在 Node 单测：以 `vite build` 编译验证 +
  人工验收用例（docs/acceptance-A.md）覆盖，验收三条硬指标：
  1. 印刷体选择题两次尝试内出题干与答案；
  2. 模糊图平滑降级（null 字段 + 人工补全提示 / 两次失败自动转手动）；
  3. 无 Key 时出现可点击的配置引导。

## 7. 交付与 PR

- 本地交付，不直接推远端。建议提交拆分（均只碰 A 的文件）：
  1. `feat(capture): 图片压缩与裁剪工具 image.js`
  2. `feat(capture): BYOK 识题 identify 与请求重试、mock 替身`
  3. `feat(capture): 录题页（拍照/粘贴/裁剪/手动兜底）与 App 最小挂载`
  4. `feat(capture): Capacitor Android 打包配置与文档`
  5. `test(capture): A 模块单元测试与验收用例`
- 越界校验：基线哈希清单对比（冻结文件零改动；App.vue 最小 diff 单独复核）。

## 8. 风险与口径

- 隐私口径沿用 README：识题图片在调用那一刻发给用户自选服务商，不中转不留存；
  手动录题全程不外发。Key 只存 localStorage，不进 IndexedDB、不进仓库。
- 手写体本期不做（范围冻结），模糊/手写图走降级路径而非硬识别。
- 智谱端点若调整 CORS 政策，Web 直连可能失败：错误分类会落到 network，
  页面引导换端点或转手动；Capacitor 原生 HTTP 为后续逃生通道。
