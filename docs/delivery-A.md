# A 模块交付清单（录题与识题）

> 交付形态：本地工作副本 + 提交至 fork 仓库 `hnwlion/cuocheng` 的 `feat/capture` 分支，
> 跨仓库 PR 至 `1-dcjiang/cuocheng:main`（A 负责合并）。
> 基线：`main@5693047`（12.2 上午定版）。工作副本：`cuocheng/`。

## 验证结果（本环境实测）

| 项 | 结果 |
| --- | --- |
| 单元测试 `node tests/run-all.mjs` | **51/51 通过**（image 15、ai 19、mock 11、store 6） |
| `vite build` | 通过，22 模块，产物 dist/（gzip 约 71 KB JS） |
| `cap sync android` | 通过，web 资产已进 `android/app/src/main/assets/public` |
| 越界校验（基线哈希对比） | **PASS**：db.js 零改动、styles.css 零改动、无删除、无越界修改 |
| App.vue | 仅 A 权限内最小挂载 diff（见下），PR 需单独复核 |
| APK | **未产出**（本环境无 Android SDK），出包步骤见 docs/android-A.md |

## 文件清单

**修改（3 个，均在 A 权限内）**

- `src/lib/ai.js`：骨架 → 完整实现（identify / requestJSON / parseJSON 增强 / normalizeIdentify / MODULES / getModel/setModel；既有导出全部保留）
- `package.json`：新增 Capacitor 三依赖与 `test`/`cap:sync`/`cap:open`/`android:debug` 脚本；`pnpm.onlyBuiltDependencies` 放行 esbuild
- `src/App.vue`：最小挂载，全部 diff 如下——

```diff
 import { computed, ref } from 'vue'
+import CapturePage from './pages/capture/CapturePage.vue'
 …
-      <div class="card">
+      <CapturePage v-if="active === 'capture'" />
+      <div v-else class="card">
```

**新增（A 目录内）**

- `src/lib/image.js`：压缩（长边 1280/JPEG 0.8）、框选裁剪、粘贴取图、dataURL↔Blob
- `src/lib/ai.mock.js`：B/C 并行替身（导出面对齐测试保证；ok/blurry/fail/nokey/timeout 五场景）
- `src/pages/capture/CapturePage.vue`：录题页（拍照/图片·粘贴/手动三入口，scoped 样式）
- `src/pages/capture/store.js`：buildProblemRecord / saveProblem（写 db.problems，表结构零改动）
- `tests/`：run-all.mjs + 4 个测试文件（零新增测试依赖，Node ≥18）
- `docs/`：plan-A-capture.md（规划）、acceptance-A.md（验收用例）、android-A.md（打包）、本文件
- `capacitor.config.json`
- `docs/android-patch/`：MainActivity.java 覆盖文件 + Manifest 追加片段（A 对原生层的全部改动）
- `android/`：Capacitor 7 原生工程（67 文件，含相机补丁）——**仅本地保留，不进仓库**：
  可由 `npx cap add android` 一键再生，且含二进制资产（PNG/jar）不适合文本提交；
  出包前套用 `docs/android-patch/` 即可（见该目录 README）

## 建议提交拆分（分支 `feat/capture`）

```bash
git checkout main && git pull
git checkout -b feat/capture
# 按拆分提交（信息符合仓库约定 类型(范围): 说明）：
git add src/lib/image.js tests/image.test.mjs
git commit -m "feat(capture): 图片压缩与裁剪工具 image.js"
git add src/lib/ai.js src/lib/ai.mock.js tests/ai.test.mjs tests/ai.mock.test.mjs
git commit -m "feat(capture): BYOK 识题 identify、20s 超时重试与 mock 替身"
git add src/pages/capture/ src/App.vue tests/store.test.mjs
git commit -m "feat(capture): 录题页（拍照/粘贴/裁剪/手动兜底）与 App 最小挂载"
git add capacitor.config.json package.json docs/android-A.md docs/android-patch/
git commit -m "feat(capture): Capacitor Android 打包配置与相机补丁"
git add docs/ tests/run-all.mjs
git commit -m "docs(capture): A 模块规划、验收用例与交付清单"
git push -u origin feat/capture
# GitHub 上开 PR：feat/capture → main；PR 描述里单独标注 App.vue 的两行挂载 diff
```

注意：`android/` 不进仓库（本地加进 `.git/info/exclude`）；`android/app/build/`、`*.apk`
已被 .gitignore 排除；**不要提交** Key、.env、真实学生数据。

## 给 B / C 的接口说明

- 真接口：`import { identify, requestJSON, ERR, PROMPTS, MODULES } from '../lib/ai.js'`
  - `identify(imageDataURL)` → `{ stem, answer, module, kpCandidates, confidence }`，失败 `err.code ∈ ERR`
  - 归因/周报继续 `requestJSON({ prompt: PROMPTS.attribute | PROMPTS.weekly, ... })`，超时重试已内置
- 替身：把路径换成 `'../lib/ai.mock.js'`，签名零差异；`setMockScenario('blurry'|'fail'|'nokey'|'timeout')` 演练降级
- 入库记录：`problems` 新记录 `status='new'`、`knowledgePointId=null`、`kpCandidates` 为候选数组，
  归因确认后由 B 回填 knowledgePointId 并写 attributions；页面 `emit('saved', record)` 可挂后续流程
- `db.js`、`styles.css` 本次零改动；B/C 无需 rebase 冲突处理

## 已知限制与环境备注

1. APK 未在本环境产出（无 Android SDK/Gradle）；接手人按 docs/android-A.md 出包并跑真机验收。
2. 浏览器相机需 HTTPS 或 localhost；不满足时页面自动引导「图片 / 粘贴」。
3. Web 直连受服务商 CORS 策略约束；失败归类 network → 重试一次 → 转手动，链路不断。
   原生 HTTP 逃生通道本期未接（见打包文档）。
4. 本沙箱环境 pnpm 需 `--node-linker=hoisted`（junction realpath 受限）；
   正常开发机 `npm install` / `pnpm install` 即可。`pnpm-lock.yaml` 仅本地保留、
   不进仓库（基线无 lockfile 约定，README 以 npm 为准）。
5. 手写体识别不在本期范围（冻结），模糊/手写图走降级路径。
