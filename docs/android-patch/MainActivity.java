package com.cuocheng.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

/**
 * A 模块打包补丁：让 WebView 里的 getUserMedia（录题页「拍照」）能拿到相机权限。
 *
 * 关键点：不要把 Capacitor 自带的 WebChromeClient 换成一个空的 new WebChromeClient()。
 * 原实现就是这么写的，后果是
 *   1) JS 的 alert / confirm 不再弹窗（Capacitor 的 BridgeWebChromeClient 负责这些）；
 *   2) 「选择图片」的 onShowFileChooser 落到空实现，文件选择直接失效。
 * 这里改成"包一层 + 其余全部转发给原 client"。
 *
 * API < 26 上 WebView#getWebChromeClient() 不可用，拿不到原 client，此时宁可不接管
 * （保住文件选择与弹窗），相机权限交给 Capacitor 自身与运行时权限申请。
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
        final WebChromeClient original = webView.getWebChromeClient();
        if (original == null) {
            // API < 26：拿不到原 client，不做接管，保持 Capacitor 默认行为
            return;
        }

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                // 只给"视频采集"开口子，其余（音频、受保护媒体等）交回原 client 判断，
                // 一律 grant(request.getResources()) 等于对任意页面请求都放行
                boolean videoOnly = true;
                for (String r : request.getResources()) {
                    if (!PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) {
                        videoOnly = false;
                        break;
                    }
                }
                if (videoOnly && checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    runOnUiThread(() -> request.grant(new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE }));
                } else {
                    original.onPermissionRequest(request);
                }
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                return original.onShowFileChooser(view, callback, params);
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                return original.onJsAlert(view, url, message, result);
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                return original.onJsConfirm(view, url, message, result);
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, JsPromptResult result) {
                return original.onJsPrompt(view, url, message, defaultValue, result);
            }
        });
    }
}
