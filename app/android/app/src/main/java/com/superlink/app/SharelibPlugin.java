package com.superlink.app;

import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.view.WindowManager;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import androidx.activity.result.ActivityResult;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Enumeration;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import sharelib.Client;
import sharelib.EventListener;
import sharelib.MDNSConfig;
import sharelib.MDNSListener;
import sharelib.MDNSManager;
import sharelib.QUICListener;
import sharelib.QUICNode;
import sharelib.QUICSpeedListener;
import sharelib.Sharelib;

@CapacitorPlugin(
    name = "Sharelib",
    permissions = {
        @Permission(
            strings = {
                android.Manifest.permission.RECORD_AUDIO,
                android.Manifest.permission.MODIFY_AUDIO_SETTINGS
            },
            alias = "microphone"
        ),
        @Permission(
            strings = { android.Manifest.permission.CAMERA },
            alias = "camera"
        )
    }
)
public class SharelibPlugin extends Plugin {

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Object clientLock = new Object();
    private final Object mdnsLock = new Object();
    private final Object quicLock = new Object();
    private final Object clipLock = new Object();

    @Nullable
    private Client client;

    @Nullable
    private MDNSManager mdnsManager;

    @Nullable
    private QUICNode quicNode;

    @Nullable
    private WifiManager.MulticastLock multicastLock;

    @Nullable
    private ConnectivityManager.NetworkCallback wifiNetworkCallback;

    private volatile boolean clipboardAutoSync = true;
    private String lastClipboardText = "";
    private long clipboardSuppressUntilMs = 0L;

    @Nullable
    private ClipboardManager.OnPrimaryClipChangedListener primaryClipListener;

    @Nullable
    private Object callAudioFocusRequest;

    private final AudioManager.OnAudioFocusChangeListener callAudioFocusListener = focusChange -> {
        // Keep WebRTC voice session active without forcibly tearing down AudioManager state
    };

    @PluginMethod
    public void getVersion(PluginCall call) {
        executor.execute(() -> {
            try {
                String version = Sharelib.version();
                JSObject result = new JSObject();
                result.put("version", version != null ? version : "");
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("Sharelib.version() 调用失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void greet(PluginCall call) {
        final String name = call.getString("name", "SuperLink");
        executor.execute(() -> {
            try {
                String message = Sharelib.greet(name);
                JSObject result = new JSObject();
                result.put("message", message != null ? message : "");
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("Sharelib.greet() 调用失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void connectClient(PluginCall call) {
        final String endpoint = call.getString("endpoint", "127.0.0.1:4433");
        executor.execute(() -> {
            try {
                Client created = Sharelib.newClient(endpoint);
                created.setListener(new EventListener() {
                    @Override
                    public void onMessage(String msg) {
                        JSObject event = new JSObject();
                        event.put("message", msg != null ? msg : "");
                        notifyListeners("message", event);
                    }

                    @Override
                    public void onError(long code, String err) {
                        JSObject event = new JSObject();
                        event.put("code", code);
                        event.put("error", err != null ? err : "");
                        notifyListeners("error", event);
                    }
                });

                synchronized (clientLock) {
                    client = created;
                }

                JSObject result = new JSObject();
                result.put("endpoint", created.endpoint());
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("Sharelib.newClient() 调用失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void echo(PluginCall call) {
        final String text = call.getString("text", "");
        final String fallbackEndpoint = call.getString("endpoint", "127.0.0.1:4433");

        executor.execute(() -> {
            try {
                Client current;
                synchronized (clientLock) {
                    if (client == null) {
                        client = Sharelib.newClient(fallbackEndpoint);
                    }
                    current = client;
                }

                byte[] input = text.getBytes(StandardCharsets.UTF_8);
                byte[] output = current.echo(input);
                String echoed = output != null ? new String(output, StandardCharsets.UTF_8) : "";

                JSObject result = new JSObject();
                result.put("echoed", echoed);
                result.put("byteLength", output != null ? output.length : 0);
                result.put("endpoint", current.endpoint());
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("Client.echo() 调用失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void mdnsStart(PluginCall call) {
        final MDNSConfig cfg = buildMDNSConfig(call);
        final boolean advertise = call.getBoolean("advertise", true);
        final boolean discover = call.getBoolean("discover", true);

        executor.execute(() -> {
            try {
                acquireMulticastLock();
                registerWifiNetworkCallback();
                MDNSManager mgr = getOrCreateMDNSManager(cfg);

                if (advertise) {
                    mgr.startAdvertise();
                } else {
                    mgr.stopAdvertise();
                }
                if (discover) {
                    mgr.startDiscovery();
                } else {
                    mgr.stopDiscovery();
                }

                if (!mgr.isAdvertising() && !mgr.isDiscovering()) {
                    releaseMulticastLock();
                }

                JSObject result = new JSObject();
                result.put("localIp", mgr.getLocalIP());
                result.put("advertising", mgr.isAdvertising());
                result.put("discovering", mgr.isDiscovering());
                result.put("serviceType", cfg.getServiceType());
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("mDNS 启动失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void mdnsUpdateConfig(PluginCall call) {
        final MDNSConfig cfg = buildMDNSConfig(call);
        final Boolean discoverable = call.getBoolean("discoverable");

        executor.execute(() -> {
            try {
                MDNSManager mgr = getOrCreateMDNSManager(cfg);
                if (discoverable != null) {
                    if (discoverable) {
                        acquireMulticastLock();
                        mgr.startAdvertise();
                    } else {
                        mgr.stopAdvertise();
                        if (!mgr.isDiscovering()) {
                            releaseMulticastLock();
                        }
                    }
                }

                JSObject result = new JSObject();
                result.put("localIp", mgr.getLocalIP());
                result.put("advertising", mgr.isAdvertising());
                result.put("discovering", mgr.isDiscovering());
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("mDNS 配置更新失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void mdnsScan(PluginCall call) {
        final int timeoutMs = call.getInt("timeoutMs", 2500);
        final MDNSConfig cfg = buildMDNSConfig(call);

        executor.execute(() -> {
            boolean tempLock = false;
            try {
                synchronized (mdnsLock) {
                    if (multicastLock == null || !multicastLock.isHeld()) {
                        acquireMulticastLock();
                        tempLock = true;
                    }
                }

                MDNSManager mgr = getOrCreateMDNSManager(cfg);
                String json = mgr.scanOnce(timeoutMs);
                JSArray devices = parseDevicesArray(json);

                JSObject result = new JSObject();
                result.put("devices", devices);
                result.put("count", devices.length());
                result.put("localIp", mgr.getLocalIP());
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("mDNS 扫描失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            } finally {
                if (tempLock) {
                    synchronized (mdnsLock) {
                        if (mdnsManager == null || (!mdnsManager.isAdvertising() && !mdnsManager.isDiscovering())) {
                            releaseMulticastLock();
                        }
                    }
                }
            }
        });
    }

    @PluginMethod
    public void mdnsTriggerQuery(PluginCall call) {
        executor.execute(() -> {
            try {
                MDNSManager mgr;
                synchronized (mdnsLock) {
                    mgr = mdnsManager;
                }
                if (mgr == null) {
                    call.reject("mDNS 服务尚未启动");
                    return;
                }
                mgr.triggerQuery();
                JSObject result = new JSObject();
                result.put("ok", true);
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("mDNS 发送查询失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void mdnsGetDevices(PluginCall call) {
        executor.execute(() -> {
            try {
                MDNSManager mgr;
                synchronized (mdnsLock) {
                    mgr = mdnsManager;
                }
                JSObject result = new JSObject();
                if (mgr == null) {
                    result.put("devices", new JSArray());
                    result.put("localIp", detectLocalIPv4());
                    result.put("advertising", false);
                    result.put("discovering", false);
                } else {
                    result.put("devices", parseDevicesArray(mgr.getDevicesJSON()));
                    result.put("localIp", mgr.getLocalIP());
                    result.put("advertising", mgr.isAdvertising());
                    result.put("discovering", mgr.isDiscovering());
                }
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("获取 mDNS 设备列表失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void mdnsStop(PluginCall call) {
        final boolean stopAdvertise = call.getBoolean("stopAdvertise", true);
        final boolean stopDiscover = call.getBoolean("stopDiscover", true);

        executor.execute(() -> {
            try {
                MDNSManager mgr;
                synchronized (mdnsLock) {
                    mgr = mdnsManager;
                }
                if (mgr != null) {
                    if (stopAdvertise) {
                        mgr.stopAdvertise();
                    }
                    if (stopDiscover) {
                        mgr.stopDiscovery();
                    }
                    if (!mgr.isAdvertising() && !mgr.isDiscovering()) {
                        releaseMulticastLock();
                    }
                } else {
                    releaseMulticastLock();
                }

                JSObject result = new JSObject();
                result.put("advertising", mgr != null && mgr.isAdvertising());
                result.put("discovering", mgr != null && mgr.isDiscovering());
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("停止 mDNS 失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void quicStartServer(PluginCall call) {
        final int port = call.getInt("port", 4433);
        executor.execute(() -> {
            try {
                QUICNode node = getOrCreateQUICNode();
                long boundPort = node.startServer(port);
                JSObject result = new JSObject();
                result.put("running", node.isServerRunning());
                result.put("port", boundPort);
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("QUIC 服务启动失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void quicStopServer(PluginCall call) {
        executor.execute(() -> {
            try {
                QUICNode node;
                synchronized (quicLock) {
                    node = quicNode;
                }
                if (node != null) {
                    node.stopServer();
                }
                JSObject result = new JSObject();
                result.put("running", node != null && node.isServerRunning());
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("QUIC 服务停止失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void quicStatus(PluginCall call) {
        executor.execute(() -> {
            QUICNode node;
            synchronized (quicLock) {
                node = quicNode;
            }
            JSObject result = new JSObject();
            result.put("running", node != null && node.isServerRunning());
            result.put("port", node != null ? node.serverPort() : 0);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void quicPing(PluginCall call) {
        final String addr = call.getString("addr", "");
        final int timeoutMs = call.getInt("timeoutMs", 3000);
        if (addr == null || addr.trim().isEmpty()) {
            call.reject("目标地址 addr 不能为空");
            return;
        }
        executor.execute(() -> {
            try {
                QUICNode node = getOrCreateQUICNode();
                double rttMs = node.ping(addr.trim(), timeoutMs);
                JSObject result = new JSObject();
                result.put("addr", addr.trim());
                result.put("rttMs", rttMs);
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("QUIC Ping 失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void quicSendMessage(PluginCall call) {
        final String addr = call.getString("addr", "");
        final String message = call.getString("message", "");
        if (addr == null || addr.trim().isEmpty()) {
            call.reject("目标地址 addr 不能为空");
            return;
        }
        executor.execute(() -> {
            try {
                QUICNode node = getOrCreateQUICNode();
                String ack = node.sendMessage(addr.trim(), message != null ? message : "");
                JSObject result = new JSObject();
                result.put("addr", addr.trim());
                result.put("ack", ack != null ? ack : "");
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("QUIC 发送消息失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void quicSpeedTest(PluginCall call) {
        final String addr = call.getString("addr", "");
        final String direction = call.getString("direction", "both");
        final int durationMs = call.getInt("durationMs", 3000);
        final int streams = call.getInt("streams", 4);
        if (addr == null || addr.trim().isEmpty()) {
            call.reject("测速目标地址 addr 不能为空");
            return;
        }
        executor.execute(() -> {
            try {
                QUICNode node = getOrCreateQUICNode();
                String resJSON = node.runSpeedTest(addr.trim(), direction, durationMs, streams, new QUICSpeedListener() {
                    @Override
                    public void onProgress(String progressJSON) {
                        try {
                            JSObject ev = new JSObject(progressJSON);
                            notifyListeners("quicSpeedProgress", ev);
                        } catch (JSONException ignored) {
                            // Ignore malformed progress JSON
                        }
                    }
                });
                JSObject result = new JSObject(resJSON);
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("QUIC 测速失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void quicSendClipboard(PluginCall call) {
        final String addr = call.getString("addr", "");
        final String senderId = call.getString("senderId", "");
        final String senderName = call.getString("senderName", Build.MODEL != null ? Build.MODEL : "Android");
        final String content = call.getString("content", "");
        final String contentType = call.getString("contentType", "text");
        final boolean openUrl = call.getBoolean("openUrl", false);
        final boolean autoCopy = call.getBoolean("autoCopy", true);

        if (addr == null || addr.trim().isEmpty()) {
            call.reject("目标地址 addr 不能为空");
            return;
        }
        executor.execute(() -> {
            try {
                QUICNode node = getOrCreateQUICNode();
                String id = node.sendClipboard(
                    addr.trim(),
                    senderId != null ? senderId : "",
                    senderName != null ? senderName : "",
                    content != null ? content : "",
                    contentType != null ? contentType : "text",
                    openUrl,
                    autoCopy
                );
                JSObject result = new JSObject();
                result.put("id", id != null ? id : "");
                result.put("addr", addr.trim());
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("QUIC 剪贴板同步失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void quicSendChat(PluginCall call) {
        final String addr = call.getString("addr", "");
        final String msgId = call.getString("msgId", "");
        final String senderId = call.getString("senderId", "");
        final String senderName = call.getString("senderName", Build.MODEL != null ? Build.MODEL : "Android");
        final String senderPlatform = call.getString("senderPlatform", "android");
        final String content = call.getString("content", "");
        final String contentType = call.getString("contentType", "text");
        final String replyToId = call.getString("replyToId", "");
        final String replyPreview = call.getString("replyPreview", "");

        if (addr == null || addr.trim().isEmpty()) {
            call.reject("目标地址 addr 不能为空");
            return;
        }
        executor.execute(() -> {
            try {
                QUICNode node = getOrCreateQUICNode();
                String resJSON = node.sendChat(
                    addr.trim(),
                    msgId != null ? msgId : "",
                    senderId != null ? senderId : "",
                    senderName != null ? senderName : "",
                    senderPlatform != null ? senderPlatform : "android",
                    content != null ? content : "",
                    contentType != null ? contentType : "text",
                    replyToId != null ? replyToId : "",
                    replyPreview != null ? replyPreview : ""
                );
                JSObject result = new JSObject(resJSON);
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("QUIC 聊天发送失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void pickFiles(PluginCall call) {
        final String mimeType = call.getString("mimeType", "*/*");
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mimeType != null && !mimeType.trim().isEmpty() ? mimeType : "*/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivityForResult(call, intent, "handlePickFilesResult");
    }

    @ActivityCallback
    private void handlePickFilesResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        JSArray files = new JSArray();
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            Intent data = result.getData();
            Context ctx = getContext();
            if (ctx != null) {
                ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        Uri u = clip.getItemAt(i).getUri();
                        if (u != null) {
                            files.put(describeUri(ctx, u));
                        }
                    }
                } else if (data.getData() != null) {
                    files.put(describeUri(ctx, data.getData()));
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("files", files);
        call.resolve(ret);
    }

    @PluginMethod
    public void ensureMediaPermissions(PluginCall call) {
        final boolean needVideo = call.getBoolean("video", false);
        boolean micGranted = getPermissionState("microphone") == PermissionState.GRANTED;
        boolean camGranted = !needVideo || getPermissionState("camera") == PermissionState.GRANTED;
        if (micGranted && camGranted) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            ret.put("audio", true);
            ret.put("video", needVideo);
            call.resolve(ret);
            return;
        }
        String[] aliases = needVideo
            ? new String[] { "microphone", "camera" }
            : new String[] { "microphone" };
        requestPermissionForAliases(aliases, call, "handleMediaPermissionsCallback");
    }

    @PermissionCallback
    private void handleMediaPermissionsCallback(PluginCall call) {
        if (call == null) {
            return;
        }
        boolean needVideo = call.getBoolean("video", false);
        boolean micGranted = getPermissionState("microphone") == PermissionState.GRANTED;
        boolean camGranted = getPermissionState("camera") == PermissionState.GRANTED;
        JSObject ret = new JSObject();
        ret.put("granted", micGranted && (!needVideo || camGranted));
        ret.put("audio", micGranted);
        ret.put("video", camGranted);
        call.resolve(ret);
    }

    @PluginMethod
    public void setCallAudioRoute(PluginCall call) {
        final boolean active = call.getBoolean("active", false);
        final boolean speaker = call.getBoolean("speaker", false);
        // Keep window flag & hardware volume stream binding on UI thread; run blocking
        // AudioManager Binder calls off the main thread so MIUI does not stall AudioRecord.
        mainHandler.post(() -> {
            try {
                Activity act = getActivity();
                if (act != null) {
                    act.setVolumeControlStream(
                        active ? AudioManager.STREAM_VOICE_CALL : AudioManager.USE_DEFAULT_STREAM_TYPE
                    );
                    if (act.getWindow() != null) {
                        if (active) {
                            act.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                        } else {
                            act.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                        }
                    }
                }
            } catch (Throwable ignored) {
                // ignore window flag error
            }
        });
        executor.execute(() -> {
            try {
                int mode = AudioManager.MODE_NORMAL;
                boolean actualSpeaker = false;
                int voiceVol = -1;
                int voiceMax = -1;
                Context ctx = getContext();
                if (ctx != null) {
                    AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
                    if (am != null) {
                        if (active) {
                            requestCallAudioFocus(am);
                            if (am.getMode() != AudioManager.MODE_IN_COMMUNICATION) {
                                am.setMode(AudioManager.MODE_IN_COMMUNICATION);
                            }
                            am.setSpeakerphoneOn(speaker);
                            voiceVol = am.getStreamVolume(AudioManager.STREAM_VOICE_CALL);
                            voiceMax = am.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL);
                        } else {
                            am.setSpeakerphoneOn(false);
                            if (am.getMode() != AudioManager.MODE_NORMAL) {
                                am.setMode(AudioManager.MODE_NORMAL);
                            }
                            abandonCallAudioFocus(am);
                        }
                        mode = am.getMode();
                        actualSpeaker = am.isSpeakerphoneOn();
                    }
                }
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("active", active);
                ret.put("speaker", actualSpeaker);
                ret.put("mode", mode);
                ret.put("voiceVol", voiceVol);
                ret.put("voiceMax", voiceMax);
                call.resolve(ret);
            } catch (Throwable t) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("error", t.getMessage() != null ? t.getMessage() : "audio route error");
                call.resolve(ret);
            }
        });
    }

    @SuppressWarnings("deprecation")
    private void requestCallAudioFocus(@NonNull AudioManager am) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (callAudioFocusRequest == null) {
                    AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build();
                    AudioFocusRequest req = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                        .setAudioAttributes(attrs)
                        .setOnAudioFocusChangeListener(callAudioFocusListener)
                        .build();
                    callAudioFocusRequest = req;
                }
                am.requestAudioFocus((AudioFocusRequest) callAudioFocusRequest);
            } else {
                am.requestAudioFocus(
                    callAudioFocusListener,
                    AudioManager.STREAM_VOICE_CALL,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
                );
            }
        } catch (Throwable ignored) {
            // ignore focus failure
        }
    }

    @SuppressWarnings("deprecation")
    private void abandonCallAudioFocus(@NonNull AudioManager am) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (callAudioFocusRequest instanceof AudioFocusRequest) {
                    am.abandonAudioFocusRequest((AudioFocusRequest) callAudioFocusRequest);
                }
                callAudioFocusRequest = null;
            } else {
                am.abandonAudioFocus(callAudioFocusListener);
            }
        } catch (Throwable ignored) {
            // ignore focus failure
        }
    }

    @PluginMethod
    public void scanQrCode(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Android Context 不可用");
            return;
        }
        Intent intent = new Intent(ctx, QRScannerActivity.class);
        startActivityForResult(call, intent, "handleQrScanResult");
    }

    @ActivityCallback
    private void handleQrScanResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        JSObject ret = new JSObject();
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            String text = result.getData().getStringExtra(QRScannerActivity.EXTRA_QR_TEXT);
            if (text != null && !text.trim().isEmpty()) {
                ret.put("text", text.trim());
                ret.put("cancelled", false);
                call.resolve(ret);
                return;
            }
        }
        ret.put("text", "");
        ret.put("cancelled", true);
        call.resolve(ret);
    }

    private static final String CHAT_NOTIFY_CHANNEL_ID = "superlink_chat_messages";

    @PluginMethod
    public void notifyIncomingMessage(PluginCall call) {
        final String title = call.getString("title", "SuperLink 新消息");
        final String body = call.getString("body", "");
        final boolean playSound = call.getBoolean("playSound", true);
        final boolean showBanner = call.getBoolean("showBanner", true);

        mainHandler.post(() -> {
            try {
                Context ctx = getContext();
                if (ctx == null) {
                    call.resolve();
                    return;
                }

                if (playSound) {
                    try {
                        Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                        if (uri != null) {
                            Ringtone ringtone = RingtoneManager.getRingtone(ctx, uri);
                            if (ringtone != null) {
                                ringtone.play();
                            }
                        }
                    } catch (Throwable ignored) {
                        // Ignore ringtone restriction
                    }
                }

                if (showBanner) {
                    boolean canPost = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
                        || ContextCompat.checkSelfPermission(ctx, android.Manifest.permission.POST_NOTIFICATIONS)
                            == PackageManager.PERMISSION_GRANTED;
                    if (canPost) {
                        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
                        if (nm != null) {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                                NotificationChannel ch = new NotificationChannel(
                                    CHAT_NOTIFY_CHANNEL_ID,
                                    "SuperLink 消息提醒",
                                    NotificationManager.IMPORTANCE_HIGH
                                );
                                ch.enableVibration(true);
                                nm.createNotificationChannel(ch);
                            }

                            Intent launch = new Intent(ctx, MainActivity.class);
                            launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                                piFlags |= PendingIntent.FLAG_IMMUTABLE;
                            }
                            PendingIntent pi = PendingIntent.getActivity(ctx, 2048, launch, piFlags);

                            NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, CHAT_NOTIFY_CHANNEL_ID)
                                .setSmallIcon(ctx.getApplicationInfo().icon)
                                .setContentTitle(title != null ? title : "SuperLink 新消息")
                                .setContentText(body != null ? body : "")
                                .setPriority(NotificationCompat.PRIORITY_HIGH)
                                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                                .setAutoCancel(true)
                                .setContentIntent(pi);

                            nm.notify((int) (System.currentTimeMillis() & 0x7fff), builder.build());
                        }
                    }
                }
            } catch (Throwable ignored) {
                // Never fail chat flow on notification errors
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    private JSObject describeUri(@NonNull Context ctx, @NonNull Uri uri) {
        ContentResolver cr = ctx.getContentResolver();
        String name = "";
        long size = 0L;
        String mime = cr.getType(uri);
        if (mime == null || mime.isEmpty()) {
            mime = "application/octet-stream";
        }
        try (Cursor cursor = cr.query(uri, new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                    name = cursor.getString(nameIdx);
                }
                int sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                    size = cursor.getLong(sizeIdx);
                }
            }
        } catch (Throwable ignored) {
            // Fallback below
        }
        if (name == null || name.trim().isEmpty()) {
            String last = uri.getLastPathSegment();
            name = last != null ? last : ("file_" + System.currentTimeMillis());
        }
        JSObject obj = new JSObject();
        obj.put("uri", uri.toString());
        obj.put("name", name);
        obj.put("size", Math.max(0L, size));
        obj.put("mimeType", mime);
        return obj;
    }

    @PluginMethod
    public void quicSendFile(PluginCall call) {
        final String addr = call.getString("addr", "");
        final String transferId = call.getString("transferId", "");
        final String filePath = call.getString("filePath", "");
        final String mimeType = call.getString("mimeType", "application/octet-stream");
        final String senderId = call.getString("senderId", "");
        final String senderName = call.getString("senderName", Build.MODEL != null ? Build.MODEL : "Android");
        final boolean syncToClipboard = call.getBoolean("syncToClipboard", false);

        if (addr == null || addr.trim().isEmpty() || filePath == null || filePath.trim().isEmpty()) {
            call.reject("addr 和 filePath 不能为空");
            return;
        }
        executor.execute(() -> {
            try {
                QUICNode node = getOrCreateQUICNode();
                String resJSON = node.sendFileWithID(
                    addr.trim(),
                    transferId != null ? transferId : "",
                    filePath.trim(),
                    mimeType != null ? mimeType : "application/octet-stream",
                    senderId != null ? senderId : "",
                    senderName != null ? senderName : "",
                    syncToClipboard,
                    null
                );
                JSObject result = new JSObject(resJSON);
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("QUIC 文件发送失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void quicSendUri(PluginCall call) {
        final String addr = call.getString("addr", "");
        final String uriStr = call.getString("uri", "");
        final String transferId = call.getString("transferId", "");
        final String fileName = call.getString("fileName", "");
        final long fileSize = call.getLong("fileSize", 0L);
        final String mimeType = call.getString("mimeType", "application/octet-stream");
        final String senderId = call.getString("senderId", "");
        final String senderName = call.getString("senderName", Build.MODEL != null ? Build.MODEL : "Android");
        final boolean syncToClipboard = call.getBoolean("syncToClipboard", false);

        if (addr == null || addr.trim().isEmpty() || uriStr == null || uriStr.trim().isEmpty()) {
            call.reject("addr 和 uri 不能为空");
            return;
        }
        executor.execute(() -> {
            ParcelFileDescriptor pfd = null;
            try {
                Context ctx = getContext();
                if (ctx == null) {
                    call.reject("Android Context 不可用");
                    return;
                }
                Uri uri = Uri.parse(uriStr.trim());
                pfd = ctx.getContentResolver().openFileDescriptor(uri, "r");
                if (pfd == null) {
                    call.reject("无法打开文件句柄: " + uriStr);
                    return;
                }
                long statSize = fileSize > 0 ? fileSize : Math.max(0L, pfd.getStatSize());
                int fd = pfd.detachFd();
                pfd = null; // Go SendFileFD now owns and closes fd

                QUICNode node = getOrCreateQUICNode();
                String resJSON = node.sendFileFD(
                    addr.trim(),
                    fd,
                    transferId != null ? transferId : "",
                    fileName != null && !fileName.trim().isEmpty() ? fileName.trim() : ("file_" + System.currentTimeMillis()),
                    statSize,
                    mimeType != null ? mimeType : "application/octet-stream",
                    senderId != null ? senderId : "",
                    senderName != null ? senderName : "",
                    syncToClipboard,
                    null
                );
                JSObject result = new JSObject(resJSON);
                call.resolve(result);
            } catch (Throwable t) {
                if (pfd != null) {
                    try {
                        pfd.close();
                    } catch (Throwable ignored) {
                        // Ignore
                    }
                }
                call.reject("QUIC 零拷贝发送失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void quicCancelTransfer(PluginCall call) {
        final String transferId = call.getString("transferId", "");
        executor.execute(() -> {
            QUICNode node;
            synchronized (quicLock) {
                node = quicNode;
            }
            boolean cancelled = node != null && transferId != null && !transferId.isEmpty() && node.cancelTransfer(transferId);
            JSObject ret = new JSObject();
            ret.put("cancelled", cancelled);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void p2pGatherTicket(PluginCall call) {
        final String deviceId = call.getString("deviceId", "");
        final String deviceName = call.getString("deviceName", Build.MODEL != null ? Build.MODEL : "Android");
        final String platform = call.getString("platform", "android");
        final int timeoutMs = call.getInt("timeoutMs", 3500);
        executor.execute(() -> {
            try {
                QUICNode node = getOrCreateQUICNode();
                String resJSON = node.gatherP2PTicket(
                    deviceId != null ? deviceId : "",
                    deviceName != null ? deviceName : "Android",
                    platform != null ? platform : "android",
                    timeoutMs
                );
                call.resolve(new JSObject(resJSON));
            } catch (Throwable t) {
                call.reject("生成 P2P 连接码失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void p2pStopKeepalive(PluginCall call) {
        executor.execute(() -> {
            QUICNode node;
            synchronized (quicLock) {
                node = quicNode;
            }
            if (node != null) {
                node.stopP2PKeepalive();
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void p2pParseTicket(PluginCall call) {
        final String token = call.getString("token", "");
        if (token == null || token.trim().isEmpty()) {
            call.reject("连接码不能为空");
            return;
        }
        executor.execute(() -> {
            try {
                QUICNode node = getOrCreateQUICNode();
                String resJSON = node.parseP2PTicket(token.trim());
                call.resolve(new JSObject(resJSON));
            } catch (Throwable t) {
                call.reject("连接码格式无效: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void p2pConnect(PluginCall call) {
        final String remoteToken = call.getString("remoteToken", "");
        final int timeoutMs = call.getInt("timeoutMs", 6000);
        if (remoteToken == null || remoteToken.trim().isEmpty()) {
            call.reject("对方连接码不能为空");
            return;
        }
        executor.execute(() -> {
            try {
                QUICNode node = getOrCreateQUICNode();
                String resJSON = node.connectP2P(remoteToken.trim(), timeoutMs);
                call.resolve(new JSObject(resJSON));
            } catch (Throwable t) {
                call.reject("P2P 直连失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void p2pPunch(PluginCall call) {
        final String remoteToken = call.getString("remoteToken", "");
        final int durationMs = call.getInt("durationMs", 25000);
        if (remoteToken == null || remoteToken.trim().isEmpty()) {
            call.reject("对方连接码不能为空");
            return;
        }
        executor.execute(() -> {
            try {
                QUICNode node = getOrCreateQUICNode();
                String resJSON = node.punchP2P(remoteToken.trim(), durationMs);
                call.resolve(new JSObject(resJSON));
            } catch (Throwable t) {
                call.reject("P2P 双向打洞失败: " + t.getMessage(), t instanceof Exception ? (Exception) t : null);
            }
        });
    }

    @PluginMethod
    public void p2pCancelPunch(PluginCall call) {
        executor.execute(() -> {
            QUICNode node;
            synchronized (quicLock) {
                node = quicNode;
            }
            boolean cancelled = node != null && node.cancelP2PPunch();
            JSObject ret = new JSObject();
            ret.put("cancelled", cancelled);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void openLocalFile(PluginCall call) {
        final String filePath = call.getString("filePath", "");
        final String mimeHint = call.getString("mimeType", "");
        if (filePath == null || filePath.trim().isEmpty()) {
            call.reject("filePath 不能为空");
            return;
        }
        mainHandler.post(() -> {
            try {
                Context ctx = getContext();
                if (ctx == null) {
                    call.reject("Context 不可用");
                    return;
                }
                File file = new File(filePath.trim());
                if (!file.exists()) {
                    call.reject("文件不存在");
                    return;
                }
                Uri contentUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", file);
                String mime = mimeHint;
                if (mime == null || mime.trim().isEmpty() || "*/*".equals(mime)) {
                    String ext = MimeTypeMap.getFileExtensionFromUrl(Uri.fromFile(file).toString());
                    if (ext != null && !ext.isEmpty()) {
                        mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase());
                    }
                }
                if (mime == null || mime.isEmpty()) {
                    mime = "*/*";
                }
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(contentUri, mime);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                call.resolve(ret);
            } catch (Throwable t) {
                call.reject("无法打开文件: " + t.getMessage());
            }
        });
    }

    @PluginMethod
    public void setClipboardAutoSync(PluginCall call) {
        final boolean enabled = call.getBoolean("enabled", true);
        clipboardAutoSync = enabled;
        mainHandler.post(() -> {
            if (enabled) {
                registerPrimaryClipListener();
            } else {
                unregisterPrimaryClipListener();
            }
        });
        JSObject result = new JSObject();
        result.put("enabled", clipboardAutoSync);
        call.resolve(result);
    }

    @PluginMethod
    public void getSystemClipboard(PluginCall call) {
        mainHandler.post(() -> {
            try {
                String text = readSystemClipboardInternal();
                JSObject result = new JSObject();
                result.put("text", text != null ? text : "");
                call.resolve(result);
            } catch (Throwable t) {
                call.reject("读取系统剪贴板失败: " + t.getMessage());
            }
        });
    }

    @PluginMethod
    public void setSystemClipboard(PluginCall call) {
        final String text = call.getString("text", "");
        mainHandler.post(() -> {
            boolean ok = writeSystemClipboardInternal(text != null ? text : "");
            JSObject result = new JSObject();
            result.put("ok", ok);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void openUrl(PluginCall call) {
        final String url = call.getString("url", "");
        mainHandler.post(() -> {
            boolean ok = openUrlInBrowserInternal(url);
            if (ok) {
                JSObject result = new JSObject();
                result.put("ok", true);
                call.resolve(result);
            } else {
                call.reject("无法在浏览器中打开该链接");
            }
        });
    }

    private QUICNode getOrCreateQUICNode() {
        synchronized (quicLock) {
            if (quicNode == null) {
                QUICNode created = Sharelib.newQUICNode();
                File recvDir = resolveReceiveDir();
                if (recvDir != null) {
                    created.setReceiveDir(recvDir.getAbsolutePath());
                }
                created.setListener(new QUICListener() {
                    @Override
                    public void onPeerConnected(String remoteAddr) {
                        JSObject ev = new JSObject();
                        ev.put("remoteAddr", remoteAddr != null ? remoteAddr : "");
                        notifyListeners("quicPeerConnected", ev);
                    }

                    @Override
                    public void onMessage(String remoteAddr, String message) {
                        JSObject ev = new JSObject();
                        ev.put("remoteAddr", remoteAddr != null ? remoteAddr : "");
                        ev.put("message", message != null ? message : "");
                        notifyListeners("quicMessage", ev);
                    }

                    @Override
                    public void onClipboardReceived(String clipboardJSON) {
                        try {
                            JSObject ev = new JSObject(clipboardJSON);
                            final String content = ev.optString("content", "");
                            final boolean openUrl = ev.optBoolean("openUrl", false);
                            final boolean autoCopy = ev.optBoolean("autoCopy", false);

                            mainHandler.post(() -> {
                                boolean opened = false;
                                boolean copied = false;
                                if (openUrl && !content.trim().isEmpty()) {
                                    opened = openUrlInBrowserInternal(content.trim());
                                }
                                if ((autoCopy || clipboardAutoSync) && !content.trim().isEmpty()) {
                                    copied = writeSystemClipboardInternal(content);
                                }
                                ev.put("openedInBrowser", opened);
                                ev.put("copiedToSystem", copied);
                                notifyListeners("quicClipboardReceived", ev);
                            });
                        } catch (JSONException ignored) {
                            // Ignore malformed clipboard JSON
                        }
                    }

                    @Override
                    public void onFileReceived(String fileJSON) {
                        try {
                            JSObject ev = new JSObject(fileJSON);
                            notifyListeners("quicFileReceived", ev);
                        } catch (JSONException ignored) {
                            // Ignore malformed file JSON
                        }
                    }

                    @Override
                    public void onTransferProgress(String progressJSON) {
                        try {
                            JSObject ev = new JSObject(progressJSON);
                            notifyListeners("quicTransferProgress", ev);
                        } catch (JSONException ignored) {
                            // Ignore malformed progress JSON
                        }
                    }

                    @Override
                    public void onChatReceived(String chatJSON) {
                        try {
                            JSObject ev = new JSObject(chatJSON);
                            notifyListeners("quicChatReceived", ev);
                        } catch (JSONException ignored) {
                            // Ignore malformed chat JSON
                        }
                    }

                    @Override
                    public void onError(long code, String message) {
                        JSObject ev = new JSObject();
                        ev.put("code", code);
                        ev.put("error", message != null ? message : "");
                        notifyListeners("quicError", ev);
                    }
                });
                quicNode = created;
            }
            return quicNode;
        }
    }

    @Nullable
    private File resolveReceiveDir() {
        Context ctx = getContext();
        if (ctx == null) {
            return null;
        }
        File base = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (base == null) {
            base = ctx.getFilesDir();
        }
        File dir = new File(base, "SuperLink");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    private boolean openUrlInBrowserInternal(@Nullable String rawUrl) {
        if (rawUrl == null) {
            return false;
        }
        String trimmed = rawUrl.trim();
        if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
            return false;
        }
        try {
            Context ctx = getContext();
            if (ctx == null) {
                return false;
            }
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(trimmed));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private boolean writeSystemClipboardInternal(@NonNull String text) {
        try {
            Context ctx = getContext();
            if (ctx == null) {
                return false;
            }
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null) {
                return false;
            }
            synchronized (clipLock) {
                lastClipboardText = text;
                clipboardSuppressUntilMs = System.currentTimeMillis() + 1800L;
            }
            cm.setPrimaryClip(ClipData.newPlainText("SuperLink", text));
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    @Nullable
    private String readSystemClipboardInternal() {
        try {
            Context ctx = getContext();
            if (ctx == null) {
                return null;
            }
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null || !cm.hasPrimaryClip()) {
                return null;
            }
            ClipData clip = cm.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) {
                return null;
            }
            CharSequence seq = clip.getItemAt(0).coerceToText(ctx);
            return seq != null ? seq.toString() : null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private void registerPrimaryClipListener() {
        Context ctx = getContext();
        if (ctx == null) {
            return;
        }
        ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm == null) {
            return;
        }
        synchronized (clipLock) {
            if (primaryClipListener != null) {
                return;
            }
            primaryClipListener = this::checkAndEmitSystemClipboardChange;
            try {
                cm.addPrimaryClipChangedListener(primaryClipListener);
            } catch (Throwable ignored) {
                primaryClipListener = null;
            }
        }
    }

    private void unregisterPrimaryClipListener() {
        Context ctx = getContext();
        if (ctx == null) {
            return;
        }
        ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
        synchronized (clipLock) {
            if (primaryClipListener != null && cm != null) {
                try {
                    cm.removePrimaryClipChangedListener(primaryClipListener);
                } catch (Throwable ignored) {
                    // Ignore
                }
            }
            primaryClipListener = null;
        }
    }

    private void checkAndEmitSystemClipboardChange() {
        if (!clipboardAutoSync) {
            return;
        }
        long now = System.currentTimeMillis();
        synchronized (clipLock) {
            if (now < clipboardSuppressUntilMs) {
                return;
            }
        }
        String text = readSystemClipboardInternal();
        if (text == null || text.trim().isEmpty()) {
            return;
        }
        synchronized (clipLock) {
            if (text.trim().equals(lastClipboardText.trim())) {
                return;
            }
            lastClipboardText = text;
        }
        JSObject ev = new JSObject();
        ev.put("text", text);
        notifyListeners("systemClipboardChanged", ev);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (clipboardAutoSync) {
            // Android 10+ 仅允许应用获得窗口焦点后读取系统剪贴板，延迟 350ms 捕获回到前台时新复制的文本
            mainHandler.postDelayed(this::checkAndEmitSystemClipboardChange, 350L);
        }
    }

    private MDNSConfig buildMDNSConfig(PluginCall call) {
        MDNSConfig cfg = new MDNSConfig();
        cfg.setDeviceID(call.getString("deviceId", ""));
        cfg.setDeviceName(call.getString("deviceName", Build.MODEL != null ? Build.MODEL : "Android Device"));
        cfg.setPlatform(call.getString("platform", "android"));
        cfg.setDeviceType(call.getString("deviceType", "phone"));
        cfg.setFingerprint(call.getString("fingerprint", ""));
        cfg.setProtocol(call.getString("protocol", "QUIC"));
        cfg.setPort(call.getInt("port", 4433));
        cfg.setServiceType(call.getString("serviceType", Sharelib.DefaultMDNSServiceType));
        cfg.setIncludeSelf(call.getBoolean("includeSelf", false));

        String explicitIp = call.getString("localIp", "");
        if (explicitIp != null && !explicitIp.trim().isEmpty()) {
            cfg.setLocalIP(explicitIp.trim());
        } else {
            cfg.setLocalIP(detectLocalIPv4());
        }
        return cfg;
    }

    private MDNSManager getOrCreateMDNSManager(MDNSConfig cfg) {
        synchronized (mdnsLock) {
            if (mdnsManager == null) {
                MDNSManager created = Sharelib.newMDNSManager(cfg);
                created.setListener(new MDNSListener() {
                    @Override
                    public void onDeviceFound(String deviceJSON) {
                        try {
                            JSObject event = new JSObject(deviceJSON);
                            notifyListeners("mdnsDeviceFound", event);
                        } catch (JSONException e) {
                            JSObject fallback = new JSObject();
                            fallback.put("raw", deviceJSON);
                            notifyListeners("mdnsDeviceFound", fallback);
                        }
                    }

                    @Override
                    public void onDeviceLost(String deviceID) {
                        JSObject event = new JSObject();
                        event.put("id", deviceID != null ? deviceID : "");
                        notifyListeners("mdnsDeviceLost", event);
                    }

                    @Override
                    public void onError(long code, String message) {
                        JSObject event = new JSObject();
                        event.put("code", code);
                        event.put("error", message != null ? message : "");
                        notifyListeners("mdnsError", event);
                    }
                });
                mdnsManager = created;
            } else {
                mdnsManager.updateConfig(cfg);
            }
            return mdnsManager;
        }
    }

    private JSArray parseDevicesArray(@Nullable String json) {
        JSArray arr = new JSArray();
        if (json == null || json.trim().isEmpty()) {
            return arr;
        }
        try {
            JSONArray parsed = new JSONArray(json);
            for (int i = 0; i < parsed.length(); i++) {
                JSONObject item = parsed.optJSONObject(i);
                if (item != null) {
                    arr.put(JSObject.fromJSONObject(item));
                }
            }
        } catch (JSONException ignored) {
            // Return empty array on malformed JSON
        }
        return arr;
    }

    private void acquireMulticastLock() {
        synchronized (mdnsLock) {
            try {
                if (multicastLock == null) {
                    Context ctx = getContext();
                    if (ctx == null) {
                        return;
                    }
                    WifiManager wifi = (WifiManager) ctx.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                    if (wifi != null) {
                        multicastLock = wifi.createMulticastLock("superlink_mdns_lock");
                        multicastLock.setReferenceCounted(false);
                    }
                }
                if (multicastLock != null && !multicastLock.isHeld()) {
                    multicastLock.acquire();
                }
            } catch (Throwable ignored) {
                // Ignore if device has no Wi-Fi service or denies multicast lock
            }
        }
    }

    private void releaseMulticastLock() {
        synchronized (mdnsLock) {
            try {
                if (multicastLock != null && multicastLock.isHeld()) {
                    multicastLock.release();
                }
            } catch (Throwable ignored) {
                // Ignore release errors
            }
        }
    }

    private void registerWifiNetworkCallback() {
        synchronized (mdnsLock) {
            if (wifiNetworkCallback != null) {
                return;
            }
            try {
                Context ctx = getContext();
                if (ctx == null) {
                    return;
                }
                ConnectivityManager cm = (ConnectivityManager) ctx.getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm == null) {
                    return;
                }
                NetworkRequest request = new NetworkRequest.Builder()
                    .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                    .build();
                ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
                    @Override
                    public void onLost(@NonNull Network network) {
                        executor.execute(() -> {
                            MDNSManager mgr;
                            synchronized (mdnsLock) {
                                mgr = mdnsManager;
                            }
                            if (mgr != null) {
                                mgr.clearDevices();
                            }
                        });
                    }

                    @Override
                    public void onLinkPropertiesChanged(@NonNull Network network, @NonNull LinkProperties linkProperties) {
                        executor.execute(() -> {
                            String ip = extractIPv4(linkProperties);
                            MDNSManager mgr;
                            synchronized (mdnsLock) {
                                mgr = mdnsManager;
                            }
                            if (mgr != null && !ip.isEmpty()) {
                                try {
                                    acquireMulticastLock();
                                    mgr.refreshNetwork(ip);
                                } catch (Throwable ignored) {
                                    // Ignore transient refresh errors
                                }
                            }
                        });
                    }
                };
                cm.registerNetworkCallback(request, cb);
                wifiNetworkCallback = cb;
            } catch (Throwable ignored) {
                // Ignore if system denies network callback registration
            }
        }
    }

    private void unregisterWifiNetworkCallback() {
        synchronized (mdnsLock) {
            if (wifiNetworkCallback == null) {
                return;
            }
            try {
                Context ctx = getContext();
                if (ctx != null) {
                    ConnectivityManager cm = (ConnectivityManager) ctx.getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
                    if (cm != null) {
                        cm.unregisterNetworkCallback(wifiNetworkCallback);
                    }
                }
            } catch (Throwable ignored) {
                // Ignore unregister errors
            } finally {
                wifiNetworkCallback = null;
            }
        }
    }

    private String extractIPv4(@Nullable LinkProperties lp) {
        if (lp == null) {
            return "";
        }
        for (LinkAddress la : lp.getLinkAddresses()) {
            InetAddress addr = la.getAddress();
            if (addr instanceof Inet4Address && !addr.isLoopbackAddress() && !addr.isLinkLocalAddress()) {
                String ip = addr.getHostAddress();
                if (ip != null && !ip.isEmpty()) {
                    return ip;
                }
            }
        }
        return "";
    }

    private String detectLocalIPv4() {
        try {
            Context ctx = getContext();
            if (ctx != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                ConnectivityManager cm = (ConnectivityManager) ctx.getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    Network active = cm.getActiveNetwork();
                    if (active != null) {
                        LinkProperties lp = cm.getLinkProperties(active);
                        if (lp != null) {
                            for (LinkAddress la : lp.getLinkAddresses()) {
                                InetAddress addr = la.getAddress();
                                if (addr instanceof Inet4Address && !addr.isLoopbackAddress() && !addr.isLinkLocalAddress()) {
                                    String ip = addr.getHostAddress();
                                    if (ip != null && !ip.isEmpty()) {
                                        return ip;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
            // Fall through to NetworkInterface enumeration
        }

        try {
            String fallback = "";
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            if (ifaces != null) {
                for (NetworkInterface nif : Collections.list(ifaces)) {
                    if (!nif.isUp() || nif.isLoopback()) {
                        continue;
                    }
                    String name = nif.getName() != null ? nif.getName().toLowerCase() : "";
                    for (InetAddress addr : Collections.list(nif.getInetAddresses())) {
                        if (addr instanceof Inet4Address && !addr.isLoopbackAddress() && !addr.isLinkLocalAddress()) {
                            String ip = addr.getHostAddress();
                            if (ip == null || ip.isEmpty()) {
                                continue;
                            }
                            if (name.startsWith("wlan") || name.startsWith("eth")) {
                                return ip;
                            }
                            if (fallback.isEmpty()) {
                                fallback = ip;
                            }
                        }
                    }
                }
            }
            return fallback;
        } catch (Throwable ignored) {
            return "";
        }
    }

    @Override
    protected void handleOnDestroy() {
        mainHandler.post(() -> {
            try {
                Context ctx = getContext();
                if (ctx != null) {
                    AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
                    if (am != null) {
                        am.setSpeakerphoneOn(false);
                        am.setMode(AudioManager.MODE_NORMAL);
                    }
                }
            } catch (Throwable ignored) {
                // Ignore audio cleanup errors
            }
        });
        unregisterWifiNetworkCallback();
        mainHandler.post(this::unregisterPrimaryClipListener);
        synchronized (quicLock) {
            if (quicNode != null) {
                try {
                    quicNode.close();
                } catch (Throwable ignored) {
                    // Ignore close errors
                }
                quicNode = null;
            }
        }
        synchronized (mdnsLock) {
            if (mdnsManager != null) {
                try {
                    mdnsManager.close();
                } catch (Throwable ignored) {
                    // Ignore close errors
                }
                mdnsManager = null;
            }
            releaseMulticastLock();
        }
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
