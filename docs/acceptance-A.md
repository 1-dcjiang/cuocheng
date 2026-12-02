# A 模块验收用例：录题与识题

> 三条硬指标（冻结）：
> ① 一张印刷体选择题**两次尝试内**出题干与答案；
> ② 模糊图**平滑降级**；③ 无 Key 时给出**可点击的引导**。
>
> 自动化部分：`node tests/run-all.mjs`（51 例，零额外依赖）。
> 浏览器/真机部分：`npm run dev` 后按下列步骤人工执行；Android 包按 docs/android-A.md。

## 一、自动化用例（已随代码交付，Node ≥18 直接跑）

| 文件 | 覆盖 | 关键断言 |
| --- | --- | --- |
| tests/image.test.mjs（15 例） | 压缩/裁剪/粘贴纯函数 | 4000×3000→1280×960；小图不放大；越界裁剪夹回；反向拖拽规范化；dataURL→Blob 字节一致；粘贴事件取第一张图 |
| tests/ai.test.mjs（19 例） | 契约与请求链路 | 五字段恒在、缺字段 null、module 白名单、禁止编造（answer null 透传）；20s 超时常量；首发+重试=2 次；401 不重试、429/5xx/网络/坏 JSON 重试；两次失败抛最后一次错误且 attempts=2；无 Key 不发请求直接 invalid_key |
| tests/ai.mock.test.mjs（11 例） | B/C 替身 | 导出面与真 ai.js 对齐；ok/blurry/fail/nokey/timeout 五场景；不污染真实 localStorage |
| tests/store.test.mjs（6 例） | 入库 | 记录字段与 db.js 索引对齐；knowledgePointId=null 待 B 回填；空题干写库前拦截；注入 fake db 返回自增 id |

## 二、浏览器人工验收（npm run dev）

### AC-1 印刷选择题两次内出结果（硬指标①）
1. 档案/引导中配置有效 Key（默认智谱端点 + glm-4v-flash）。
2. 录题 tab →「图片 / 粘贴」→ 上传一张印刷体选择题照片（或截图 Ctrl+V）。
3. 预览显示尺寸 ≤1280 长边；点「AI 识别」。
4. **通过**：≤40 秒（20s×2 尝试）内进入确认表单，题干与答案非空且与图片一致；
   网络正常时通常一次成功（抓包可见至多 2 次请求）。
5. 核对后「保存入库」→ toast 成功；DevTools → IndexedDB → cuocheng → problems
   出现记录：status='new'、source='ai'、image 为 Blob、knowledgePointId=null。

### AC-2 模糊图平滑降级（硬指标②）
- 路径 A（部分可读）：上传轻微模糊/缺答案的图 → 识别返回 answer=null 或低 confidence
  → 确认表单出现黄色提示「请人工核对补全；不确定就留空，不要猜」，空字段可编辑。
- 路径 B（完全不可读）：上传纯噪声/严重模糊图 → 两次尝试均失败
  → **自动切换手动录入表单**，顶部横幅说明失败原因（按 ERR 码分文案），
  已拍图片保留，可「重试识别」；直接粘贴题干也能保存（source='manual'）。
- **通过**：无白屏、无卡死、无编造答案；两条路径都能完成入库。

### AC-3 无 Key 引导（硬指标③）
1. 清空 localStorage 的 `cuocheng.apiKey`，刷新进入录题 tab。
2. **通过**：页面顶部出现引导卡，「去配置 Key」按钮可点击 → 弹出配置对话框
   （Key/端点/模型三项，含智谱申请指引与隐私说明）；保存后引导消失。
3. 无 Key 直接点「AI 识别」→ 不发任何网络请求，toast 提示并再次置顶引导。
4. 「稍后再说」可关闭引导，手动录入全程可用且不外发。

### AC-4 拍照与裁剪
1. 「拍照」→ 授权相机 → 取景 →「拍摄」→ 进入预览（HTTPS 或 localhost 才可用；
   不支持时给出文案并引导用图片/粘贴，不报错崩溃）。
2. 预览图上拖动框选 → 「应用裁剪」→ 图片按框选区域重压缩（仍 ≤1280/0.8）；
   「取消框选」恢复；框选过小（<8px 显示尺寸）自动忽略。
3. 离开页面/切换入口后相机指示灯熄灭（轨道已 stop）。

### AC-5 错误文案分类
| 场景 | 期望码 | 期望行为 |
| --- | --- | --- |
| Key 错（401/403） | invalid_key | 不重试；引导卡置顶 |
| 余额不足（402） | quota | 不重试；提示配额 |
| 限流（429） | quota | 重试一次 |
| 断网/端点错 | network | 重试一次后转手动 |
| 服务端 5xx | network | 重试一次 |
| 模型输出非 JSON | bad_json | 重试一次后转手动 |
| 20s 无响应 | timeout | 重试一次后转手动 |

## 三、Android 真机验收（打包后，见 docs/android-A.md）

- AC-1/2/3 在真机 WebView 复测一遍；相机走 WebView getUserMedia，
  需 MainActivity 授予 PermissionRequest（打包文档已含补丁）。
- 飞行模式下手动录题可完整入库（纯本地路径）。
- 识题请求由设备直连服务商，抓包确认无我方中转。

## 四、边界验收（每次提交前跑）

- `db.js` 哈希与基线一致（零改动）；`styles.css` 零改动（页面全 scoped）。
- `App.vue` 仅两处最小 diff（import + v-if 挂载），A 权限内，PR 单独复核。
- 其余新增文件全部落在 A 的目录：`src/pages/capture/`、`src/lib/ai.js`、
  `src/lib/image.js`、`src/lib/ai.mock.js`、`tests/`、`docs/`、Capacitor 配置。
