package com.superlink.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.content.IntentCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "ShareReceive")
public class ShareReceivePlugin extends Plugin {

    private static final String EVENT_SHARE_RECEIVED = "shareReceived";
    private static final String CACHE_DIR_NAME = "shared_incoming";
    private static final long STALE_CACHE_MS = 24L * 60L * 60L * 1000L;
    private static final int COPY_BUFFER_SIZE = 16 * 1024;

    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();
    private final Object lock = new Object();

    @Nullable
    private JSObject pendingShare;

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent == null) {
            return;
        }

        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            return;
        }

        final String mimeType = intent.getType() != null ? intent.getType() : "*/*";
        final String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        final String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        final List<Uri> uris = extractUris(intent);

        // 重置 Activity 的 Intent，避免屏幕旋转或从最近任务返回时重复触发同一次分享
        Activity activity = getActivity();
        if (activity != null) {
            activity.setIntent(new Intent(Intent.ACTION_MAIN));
        }

        if (uris.isEmpty() && (text == null || text.trim().isEmpty())) {
            return;
        }

        final Context appContext = getContext().getApplicationContext();
        final String shortAction = Intent.ACTION_SEND_MULTIPLE.equals(action) ? "SEND_MULTIPLE" : "SEND";

        ioExecutor.execute(() -> {
            cleanupStaleCache(appContext);

            JSArray filesArray = new JSArray();
            for (Uri uri : uris) {
                JSObject fileObj = copyUriToCache(appContext, uri, mimeType);
                if (fileObj != null) {
                    filesArray.put(fileObj);
                }
            }

            if (filesArray.length() == 0 && (text == null || text.trim().isEmpty())) {
                return;
            }

            long now = System.currentTimeMillis();
            JSObject payload = new JSObject();
            payload.put("id", "share_" + now);
            payload.put("action", shortAction);
            payload.put("mimeType", mimeType);
            payload.put("subject", subject != null ? subject : "");
            payload.put("text", text != null ? text : "");
            payload.put("files", filesArray);
            payload.put("receivedAt", now);

            synchronized (lock) {
                pendingShare = payload;
            }

            notifyListeners(EVENT_SHARE_RECEIVED, payload, true);
        });
    }

    @PluginMethod
    public void getPendingShare(PluginCall call) {
        JSObject result = new JSObject();
        synchronized (lock) {
            result.put("payload", pendingShare);
        }
        call.resolve(result);
    }

    @PluginMethod
    public void clearPendingShare(PluginCall call) {
        synchronized (lock) {
            pendingShare = null;
        }
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        ioExecutor.shutdownNow();
        super.handleOnDestroy();
    }

    @NonNull
    private List<Uri> extractUris(@NonNull Intent intent) {
        Set<Uri> uniqueUris = new LinkedHashSet<>();
        String action = intent.getAction();

        if (Intent.ACTION_SEND.equals(action)) {
            Uri single = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri.class);
            if (single != null) {
                uniqueUris.add(single);
            }
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> multiple = IntentCompat.getParcelableArrayListExtra(
                intent,
                Intent.EXTRA_STREAM,
                Uri.class
            );
            if (multiple != null) {
                uniqueUris.addAll(multiple);
            }
        }

        // 兜底读取 ClipData（部分系统截屏浮窗或第三方应用通过 ClipData 传递 URI）
        if (uniqueUris.isEmpty()) {
            ClipData clipData = intent.getClipData();
            if (clipData != null) {
                for (int i = 0; i < clipData.getItemCount(); i++) {
                    Uri itemUri = clipData.getItemAt(i).getUri();
                    if (itemUri != null) {
                        uniqueUris.add(itemUri);
                    }
                }
            }
        }

        return new ArrayList<>(uniqueUris);
    }

    @Nullable
    private JSObject copyUriToCache(@NonNull Context context, @NonNull Uri uri, @NonNull String fallbackMime) {
        ContentResolver resolver = context.getContentResolver();
        String resolvedMime = resolver.getType(uri);
        if (resolvedMime == null || resolvedMime.isEmpty()) {
            resolvedMime = fallbackMime;
        }

        String displayName = queryDisplayName(resolver, uri);
        long declaredSize = queryFileSize(resolver, uri);

        if (displayName == null || displayName.trim().isEmpty()) {
            String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(resolvedMime);
            String prefix = resolvedMime.startsWith("image/") ? "screenshot_" : "shared_";
            displayName = prefix + System.currentTimeMillis() + (ext != null ? "." + ext : "");
        }

        String safeName = sanitizeFileName(displayName);
        File cacheDir = new File(context.getCacheDir(), CACHE_DIR_NAME);
        if (!cacheDir.exists() && !cacheDir.mkdirs()) {
            Logger.error("ShareReceive", "Failed to create cache dir: " + cacheDir.getAbsolutePath(), null);
            return null;
        }

        File outFile = new File(cacheDir, System.currentTimeMillis() + "_" + safeName);
        long copiedBytes = 0L;

        try (
            InputStream in = resolver.openInputStream(uri);
            OutputStream out = new FileOutputStream(outFile)
        ) {
            if (in == null) {
                return null;
            }
            byte[] buffer = new byte[COPY_BUFFER_SIZE];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
                copiedBytes += read;
            }
            out.flush();
        } catch (IOException | SecurityException e) {
            Logger.error("ShareReceive", "Failed to copy shared URI: " + uri, e);
            if (outFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                outFile.delete();
            }
            return null;
        }

        JSObject fileObj = new JSObject();
        fileObj.put("name", safeName);
        fileObj.put("size", copiedBytes > 0 ? copiedBytes : Math.max(0L, declaredSize));
        fileObj.put("mimeType", resolvedMime);
        fileObj.put("uri", uri.toString());
        fileObj.put("localPath", outFile.getAbsolutePath());
        return fileObj;
    }

    @Nullable
    private String queryDisplayName(@NonNull ContentResolver resolver, @NonNull Uri uri) {
        try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    return cursor.getString(idx);
                }
            }
        } catch (Exception ignored) {
            // Fall back to URI path segment
        }
        return uri.getLastPathSegment();
    }

    private long queryFileSize(@NonNull ContentResolver resolver, @NonNull Uri uri) {
        try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.SIZE }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (idx >= 0 && !cursor.isNull(idx)) {
                    return cursor.getLong(idx);
                }
            }
        } catch (Exception ignored) {
            // Size will be computed while copying stream
        }
        return -1L;
    }

    @NonNull
    private String sanitizeFileName(@NonNull String rawName) {
        String cleaned = rawName.replaceAll("[\\\\/:*?\"<>|\\r\\n]", "_").trim();
        while (cleaned.startsWith(".")) {
            cleaned = cleaned.substring(1);
        }
        return cleaned.isEmpty() ? ("shared_" + System.currentTimeMillis()) : cleaned;
    }

    private void cleanupStaleCache(@NonNull Context context) {
        File cacheDir = new File(context.getCacheDir(), CACHE_DIR_NAME);
        File[] files = cacheDir.listFiles();
        if (files == null) {
            return;
        }
        long cutoff = System.currentTimeMillis() - STALE_CACHE_MS;
        for (File file : files) {
            if (file.isFile() && file.lastModified() < cutoff) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
            }
        }
    }
}

