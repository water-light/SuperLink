package com.superlink.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import androidx.activity.EdgeToEdge;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import java.util.Arrays;
import java.util.List;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ShareReceivePlugin.class);
        registerPlugin(SharelibPlugin.class);
        registerPlugin(NativeWebRTCPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().getSettings().setMediaPlaybackRequiresUserGesture(false);
            // Grant WebRTC mic/camera requests immediately when Android runtime permissions
            // are already granted, avoiding Capacitor's RequestMultiplePermissions trampoline
            // which causes MIUI onPause/onResume hiccups mid-getUserMedia / switchCamera.
            getBridge().getWebView().setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    if (request == null) {
                        return;
                    }
                    Uri origin = request.getOrigin();
                    String host = origin != null ? origin.getHost() : null;
                    boolean localOrigin = "localhost".equalsIgnoreCase(host) || "127.0.0.1".equals(host);
                    if (localOrigin) {
                        List<String> resources = Arrays.asList(request.getResources());
                        boolean needCam = resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE);
                        boolean needMic = resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE);
                        boolean camOk = !needCam || ContextCompat.checkSelfPermission(
                            MainActivity.this,
                            Manifest.permission.CAMERA
                        ) == PackageManager.PERMISSION_GRANTED;
                        boolean micOk = !needMic || ContextCompat.checkSelfPermission(
                            MainActivity.this,
                            Manifest.permission.RECORD_AUDIO
                        ) == PackageManager.PERMISSION_GRANTED;
                        if (camOk && micOk) {
                            runOnUiThread(() -> request.grant(request.getResources()));
                            return;
                        }
                    }
                    super.onPermissionRequest(request);
                }
            });
        }
    }
}
