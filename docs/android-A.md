# Android 打包说明（Capacitor，归 A 维护）

> 唯一构建流水线归 A，不拆分。本文档对应 Capacitor 7（@capacitor/core/cli/android 7.6.x）。
> 本环境已生成 `android/` 原生工程并打好相机补丁；**APK 需要在装有 Android SDK 的机器上出**
> （本工作区无 Android SDK/Gradle 运行环境，未产出 APK，如实说明）。

## 已就位的配置

| 文件 | 内容 |
| --- | --- |
| `capacitor.config.json` | appId `com.cuocheng.app`，appName 错程，webDir `dist`，androidScheme `https`，禁混合内容 |
| `package.json` | 新增 `@capacitor/core`、`@capacitor/android`、`@capacitor/cli`；脚本 `test` / `cap:sync` / `cap:open` / `android:debug` |
| `android/` | `cap add android` 生成的原生工程（**本地保留、不进仓库**：可一键再生且含二进制资产；相机补丁以 `docs/android-patch/` 随 PR 提交，套用步骤见该目录 README） |
| `docs/android-patch/` | MainActivity.java 覆盖文件 + Manifest 追加片段（A 对原生层的全部改动） |

## 出包步骤（有 Android Studio / SDK 的机器）

前置：JDK 21（Capacitor 7 要求）、Android SDK（API 35）、Android Studio 可选。

```bash
npm install            # 或 pnpm install
npm run build          # 产出 dist/
npx cap add android    # 首次：生成原生工程；随后套用 docs/android-patch/ 两个补丁
npx cap sync android   # 复制 web 资产 + 同步插件（= npm run cap:sync）
```

调试包（两种方式任选）：

```bash
npx cap open android   # Android Studio 里 Run
# 或命令行：
cd android
./gradlew assembleDebug          # macOS/Linux
.\gradlew.bat assembleDebug      # Windows PowerShell
```

产物：`android/app/build/outputs/apk/debug/app-debug.apk`，可直接装真机。

发布包：Android Studio → Build → Generate Signed Bundle/APK，按向导建 keystore；
keystore 与密码**不进仓库**。

## 日常迭代

改了 web 代码后只需 `npm run cap:sync` 再出包；改了 `capacitor.config.json`
后同样 sync。`android/` 不进仓库（本地再生），`android/app/build/`、`*.apk`、
`*.aab` 另被 .gitignore 排除。建议本地把 `android/` 加进 `.git/info/exclude`。

## 真机注意事项（与 A 模块链路相关）

1. **相机**：首次进入「拍照」会弹系统相机授权；拒绝后页面给出文案并引导
   「图片 / 粘贴」，不崩溃。WebView 的 getUserMedia 依赖 MainActivity 补丁，
   升级 Capacitor 大版本时重查该补丁。
2. **BYOK 直连与 CORS**：App 内识题请求走 Capacitor 原生 HTTP（`src/lib/native-http.js`，
   用 `@capacitor/core` 自带的 `CapacitorHttp`，无需新增插件或改原生工程），不受 CORS
   限制，智谱可直接用。浏览器版仍走 WebView/浏览器 fetch，若服务商 CORS 不放行该源，
   错误会归类为 `network`，页面按既定策略重试一次后转手动录入——链路不中断。
   改动 `src/lib/ai.js` 的请求通道后，须重新 `npx cap sync android` 才会进包。
3. **隐私口径**：与 README 一致——学习数据只存本机；启用 AI 时题目图片在调用
   那一刻直连用户自选服务商，我们不中转、不留存。相机权限仅用于录题取景。
4. **Key 存储**：localStorage（WebView 持久化），不进 IndexedDB、不进仓库；
   清除应用数据会同时清掉 Key 与学习数据，导出档案（C 模块）是备份通道。

## 本环境已验证 / 未验证

- 已验证：`cap add android` 成功、web 资产已复制进 `android/app/src/main/assets/public`、
  相机补丁已写入、`vite build` 通过。
- 未验证：Gradle 编译与真机安装（无 SDK）。接手人按上面步骤出包后，
  按 `docs/acceptance-A.md` 第三节跑真机验收。
