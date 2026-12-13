# Android 相机补丁（随 PR 提交的唯一原生改动）

`android/` 原生工程**不进仓库**：它由 `npx cap add android` 一键再生，
且含二进制资产（图标 PNG、gradle-wrapper.jar），不适合文本化提交。
A 对原生层的全部改动就是本目录两个文件，出包前按下面步骤套用：

```bash
npm install
npm run build
npx cap add android        # 已存在 android/ 则跳过，直接 npx cap sync android
```

1. 用 `MainActivity.java` 覆盖
   `android/app/src/main/java/com/cuocheng/app/MainActivity.java`
   （内容与 `npx cap add android` 生成的模板一致——即**不接管** WebChromeClient，
   相机授权交给 Capacitor 自带的 `BridgeWebChromeClient`；原因见 `AndroidManifest.md` 附录）
2. 把 `manifest-additions.xml` 里的两行追加到
   `android/app/src/main/AndroidManifest.xml` 的 `</manifest>` 之前
3. 跑一次 manifest 加固（幂等，可重复执行）：

   ```bash
   npm run android:patch-manifest        # 去 DUMP 权限、关备份、写 data_extraction_rules.xml
   npm run android:patch-manifest:check  # 只检查，不合规退出码 1
   ```

   细节与手工改法见 `AndroidManifest.md`
4. `npx cap sync android`，然后按 `docs/android-A.md` 出包

补丁内容说明：
- manifest 声明 CAMERA；WebView 的 `getUserMedia` 授权由 Capacitor 7 自带的
  `BridgeWebChromeClient#onPermissionRequest` 处理（会走运行时权限并正确转发
  `onShowFileChooser`、`alert/confirm`），**不要自己包一层 client**——
  `WebView#getWebChromeClient()` 是 API 26+，minSdk 23 上会启动即崩
- manifest 加固：删掉用不上的 `android.permission.DUMP`，`allowBackup="false"` 并禁用 Android 12+ 的设备间直传（本地库里有学生数据和 BYOK 的 Key）

已覆盖过旧版补丁（包 client 的那种）的 `android/` 目录，请**重新覆盖**本 `MainActivity.java` 并在真机验一次拍照。

升级 Capacitor 大版本后重查本补丁是否仍适用。
