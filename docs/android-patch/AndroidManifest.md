# Android 打包补丁：Manifest 加固（去 DUMP 权限、关备份）

对应 APK 静态检查提出的两点。**这两条都改不了 JS 侧，只能在 `android/` 原生工程里改**——该目录不在仓库内，所以补丁以脚本形式提供。

## 最快路径

```bash
npx cap add android        # 已存在则跳过，直接 npx cap sync android
npm run android:patch-manifest        # 改 android/app/src/main/AndroidManifest.xml
npm run android:patch-manifest:check  # 复核；不合规退出码 1，可挂进出包流程
```

脚本幂等，重复跑不会重复改；改动前把原 manifest 备份到 `android/.manifest-backup/AndroidManifest.xml`（不在 `src/main/` 里，不会混进源码目录；已有备份时保留最早那份，不覆盖）。下面是它具体做什么、以及想手改时怎么改。

## 1. 去掉 `android.permission.DUMP`

`DUMP` 是系统级签名权限，普通应用申请了也拿不到，留着只会让应用商店审核和静态扫描反复提问。它**不是** Capacitor 带进来的：仓库 `node_modules` 里三个含 manifest 的包（`@capacitor/android`、`@capacitor/filesystem`、`@capacitor/share`）都没有声明它，所以大概率是手写进 `android/app/src/main/AndroidManifest.xml` 的。

### 定位来源

在 `android/` 目录跑一次构建，看合并报告：

```bash
./gradlew app:processDebugMainManifest
grep -n "DUMP" app/build/outputs/logs/manifest-merger-debug-report.txt
```

报告里会写清楚它是 `ADDED from ...`（哪个 manifest 带来的）。如果显示来自本工程的 `AndroidManifest.xml`，直接删那一行；如果来自某个依赖 AAR，用 `tools:node="remove"` 屏蔽：

```xml
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:tools="http://schemas.android.com/tools">

    <uses-permission android:name="android.permission.DUMP" tools:node="remove" />
```

### 预期保留的权限

只留这三条（INTERNET 来自 Capacitor，CAMERA 是录题拍照自己加的）：

```xml
<uses-permission android:name="android.permission.INTERNET" />
<uses-permission android:name="android.permission.CAMERA" />
<uses-feature android:name="android.hardware.camera" android:required="false" />
```

`uses-feature required="false"` 这句是为了不让"没有摄像头的设备"在应用商店里被判定为不兼容；录题页本身支持从相册选图，没有摄像头也能用。

## 2. 关掉备份：`android:allowBackup="false"`

这个 App 的本地库里存着学生的错题、作答记录，以及 **BYOK 的 API Key**（在 WebView 的 localStorage 里，属于应用数据目录）。`allowBackup` 默认是 `true`，意味着 `adb backup` 能把整个数据目录拉走——对存 Key 的应用是实打实的隐私口子。

在 `<application>` 上显式写死：

```xml
<application
    android:allowBackup="false"
    android:fullBackupContent="false"
    android:dataExtractionRules="@xml/data_extraction_rules"
    ...>
```

`allowBackup="false"` 覆盖 Android 11 及以下的自动备份与 `adb backup`。**Android 12+ 的"设备间直传"不受它控制**，要单独用 `dataExtractionRules` 关掉，否则换手机时数据仍可能被迁走。

### `android/app/src/main/res/xml/data_extraction_rules.xml`

```xml
<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
    <cloud-backup>
        <exclude domain="root" path="." />
        <exclude domain="file" path="." />
        <exclude domain="database" path="." />
        <exclude domain="sharedpref" path="." />
        <exclude domain="external" path="." />
    </cloud-backup>
    <device-transfer>
        <exclude domain="root" path="." />
        <exclude domain="file" path="." />
        <exclude domain="database" path="." />
        <exclude domain="sharedpref" path="." />
        <exclude domain="external" path="." />
    </device-transfer>
</data-extraction-rules>
```

只留 `allowBackup="false"` 也能过大多数检查，但加上这份规则才算把 12+ 的迁移通道也堵上。

## 改完怎么验

出包后（或直接对现成的 debug APK）跑：

```bash
# 权限清单里不应该再有 DUMP
aapt2 dump permissions app-debug.apk

# application 节点上 allowBackup 应为 false
aapt2 dump xmltree app-debug.apk --file AndroidManifest.xml | grep -i allowbackup
```

没有 aapt2 的话，`apkanalyzer manifest print app-debug.apk` 也行。

## 与代码侧的关系

- 关掉备份只是"数据不外流"这一半；**Key 仍以明文存在 WebView 的 localStorage 里**，拿到 root 或调试权限的设备依然能读。要再进一步，得把 Key 挪到原生 KeyStore（需要新写一个 Capacitor 插件，属独立任务）。
- 导出档案/PDF 走的是 `Filesystem` + `Share`（见 `src/lib/save-file.js`），文件写在 `Directory.Cache`，不进备份范围；分享出去后延迟删除，下次导出时再顺手清掉遗留的同类文件，避免整份错题记录长期躺在缓存里。

## 附录：`MainActivity.java` 不要再接管 WebChromeClient

早期补丁为了给拍照授权，覆盖了 WebView 的 `WebChromeClient`，有两个硬伤：

1. `WebView#getWebChromeClient()` 是 **API 26** 才有的方法，而 Capacitor 7 的 `minSdkVersion` 是 23，API 23–25 的设备一进 `onCreate` 就 `NoSuchMethodError`，启动即崩；
2. 用 `new WebChromeClient()` 顶替，会让 Capacitor 自带的 alert/confirm、`onShowFileChooser`（相册选图）、控制台日志、定位授权提示全部失效。

查 `@capacitor/android` 7 源码可知，`com.getcapacitor.BridgeWebChromeClient#onPermissionRequest` 已经为 `VIDEO_CAPTURE` 走运行时 `CAMERA` 权限申请，授予后 grant。**所以正确做法是零接管**——`docs/android-patch/MainActivity.java` 现在就是 `npx cap add android` 的原样模板。

只有将来某个 Capacitor 版本真的不处理 `onPermissionRequest` 时才需要补，且必须**继承**它、而不是换掉它：

```java
// 仅示意，当前不需要
@Override
public void onPermissionRequest(final PermissionRequest request) {
    // 只放行自家 WebView 的相机请求，别对任意 origin 一律 grant
    if (!request.getOrigin().toString().startsWith("https://localhost")) {
        request.deny();
        return;
    }
    super.onPermissionRequest(request);
}
```

改完务必在真机验一次：录题页点「拍照」应弹系统权限框，授权后能取到画面；同时确认相册选图、`alert/confirm` 仍正常。
