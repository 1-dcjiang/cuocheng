package com.cuocheng.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

/**
 * A 模块打包补丁：
 * 1) 运行时申请相机权限（录题页「拍照」走 WebView getUserMedia）；
 * 2) 对 WebView 的 PermissionRequest 授予视频采集，同时保留 Capacitor
 *    原有 WebChromeClient 的文件选择能力（「选择图片」入口依赖它）。
 *
 * 用法：npx cap add android 之后，用本文件整体覆盖
 * android/app/src/main/java/com/cuocheng/app/MainActivity.java
 */
public class MainActivity extends BridgeActivity {
    private static final int CAMERA_PERMISSION_REQUEST = 1001;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { Manifest.permission.CAMERA }, CAMERA_PERMISSION_REQUEST);
        }

        WebView webView = getBridge().getWebView();
        final WebChromeClient original = Build.VERSION.SDK_INT >= 26 ? webView.getWebChromeClient() : null;
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> request.grant(request.getResources()));
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                return original != null && original.onShowFileChooser(view, callback, params);
            }
        });
    }
}
