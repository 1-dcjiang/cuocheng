package com.cuocheng.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

/**
 * A 模块原生补丁：**故意什么都不接管**。
 *
 * 这里曾经覆盖 WebView 的 WebChromeClient 来给 getUserMedia 发相机权限，带来三个问题：
 *   1) WebView#getWebChromeClient() 是 API 26 才有的方法，minSdk 23 的设备上一调就
 *      NoSuchMethodError，启动即崩；
 *   2) 换成 new WebChromeClient() 之后，Capacitor 原本的能力（JS alert/confirm、
 *      「选择图片」的文件选择、控制台日志、定位授权提示）全部退化成空实现；
 *   3) 对任意来源的 PermissionRequest 一律 grant，范围过宽。
 *
 * 查过 @capacitor/android 7 的实现（com.getcapacitor.BridgeWebChromeClient#onPermissionRequest）：
 * 它本身就会在页面请求 VIDEO_CAPTURE 时走运行时权限申请，授予后 grant、拒绝则 deny。
 * 也就是说，只要 AndroidManifest 里声明了 CAMERA（见 manifest-additions.xml），
 * 拍照这条链路不需要任何自定义 WebChromeClient。
 *
 * 所以本文件保持与 `npx cap add android` 生成的模板一致。
 * 若将来某个 Capacitor 版本又退化，请**继承** BridgeWebChromeClient 只覆盖 onPermissionRequest，
 * 不要 new 一个空的 WebChromeClient 再手动转发——详见 AndroidManifest.md 的附录。
 *
 * 用法：npx cap add android 之后，用本文件覆盖
 * android/app/src/main/java/com/cuocheng/app/MainActivity.java
 */
public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
    }
}
