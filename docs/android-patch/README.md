# Android 相机补丁（随 PR 提交的唯一原生改动）

`android/` 原生工程**不进仓库**：它由 `npx cap add android` 一键再生，
且含二进制资产（图标 PNG、gradle-wrapper.jar），不适合文本化提交。
A 对原生层的全部改动就是本目录两个文件，出包前按下面步骤套用：

```bash
npm install
npm run build
npx cap add android        # 已存在 android/ 则跳过，直接 npx cap sync android
```

1. 用 `MainActivity.java` 整体覆盖
   `android/app/src/main/java/com/cuocheng/app/MainActivity.java`
2. 把 `manifest-additions.xml` 里的两行追加到
   `android/app/src/main/AndroidManifest.xml` 的 `</manifest>` 之前
3. `npx cap sync android`，然后按 `docs/android-A.md` 出包

补丁内容说明：
- 运行时申请 CAMERA 权限（拒绝后页面引导「图片 / 粘贴」，不崩溃）
- WebView `onPermissionRequest` 授予视频采集（getUserMedia 必需）
- 委托原 WebChromeClient 的 `onShowFileChooser`，保住「选择图片」文件选择能力

升级 Capacitor 大版本后重查本补丁是否仍适用。
