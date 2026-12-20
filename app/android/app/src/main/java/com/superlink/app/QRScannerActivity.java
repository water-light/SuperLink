package com.superlink.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.RectF;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.util.Size;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.FocusMeteringAction;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.MeteringPoint;
import androidx.camera.core.Preview;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.view.PreviewView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

import com.google.common.util.concurrent.ListenableFuture;
import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.LuminanceSource;
import com.google.zxing.MultiFormatReader;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.Result;
import com.google.zxing.common.GlobalHistogramBinarizer;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

import java.io.InputStream;
import java.nio.ByteBuffer;
import java.util.Collections;
import java.util.EnumMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Full-screen high-resolution CameraX + ZXing 3.5.3 QR scanner.
 * Analyzes full-frame 1280x960 Y-plane luminance with TRY_HARDER + ALSO_INVERTED + dual binarizer,
 * supports tap-to-focus, 1.8x zoom toggle, flashlight torch, and offline gallery QR decoding.
 */
public class QRScannerActivity extends AppCompatActivity {
    public static final String EXTRA_QR_TEXT = "qr_text";
    private static final int REQ_CAMERA_PERMISSION = 9021;

    private PreviewView previewView;
    private TextView torchBtn;
    private TextView zoomBtn;
    private TextView statusLabel;

    @Nullable
    private Camera camera;
    private boolean torchOn = false;
    private boolean zoomedIn = false;
    private final AtomicBoolean finished = new AtomicBoolean(false);
    private final ExecutorService analysisExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService albumExecutor = Executors.newSingleThreadExecutor();

    private final QRCodeReader qrReader = new QRCodeReader();
    private final Map<DecodeHintType, Object> decodeHints = new EnumMap<>(DecodeHintType.class);
    private byte[] reusableYBuf = new byte[0];

    private final ActivityResultLauncher<Intent> albumPickerLauncher =
        registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), res -> {
            if (res.getResultCode() == RESULT_OK && res.getData() != null && res.getData().getData() != null) {
                decodeFromGalleryUri(res.getData().getData());
            }
        });

    @SuppressLint("ClickableViewAccessibility")
    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.BLACK);

        decodeHints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
        decodeHints.put(DecodeHintType.ALSO_INVERTED, Boolean.TRUE);
        decodeHints.put(DecodeHintType.POSSIBLE_FORMATS, Collections.singletonList(BarcodeFormat.QR_CODE));
        decodeHints.put(DecodeHintType.CHARACTER_SET, "UTF-8");

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        previewView = new PreviewView(this);
        previewView.setScaleType(PreviewView.ScaleType.FILL_CENTER);
        previewView.setImplementationMode(PreviewView.ImplementationMode.COMPATIBLE);
        previewView.setOnTouchListener((v, event) -> {
            if (event.getAction() == MotionEvent.ACTION_UP && camera != null) {
                MeteringPoint pt = previewView.getMeteringPointFactory().createPoint(event.getX(), event.getY());
                FocusMeteringAction action = new FocusMeteringAction.Builder(pt, FocusMeteringAction.FLAG_AF | FocusMeteringAction.FLAG_AE)
                    .setAutoCancelDuration(3, TimeUnit.SECONDS)
                    .build();
                camera.getCameraControl().startFocusAndMetering(action);
            }
            return true;
        });
        root.addView(previewView, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));

        // Translucent viewfinder overlay with crisp corner brackets
        root.addView(new ScanOverlayView(this), new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));

        // Top action bar: Close | Spacer | Zoom | Torch | Album
        LinearLayout topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        int padH = dp(14);
        topBar.setPadding(padH, dp(14), padH, dp(10));

        TextView closeBtn = createPillButton("关闭");
        closeBtn.setOnClickListener(v -> finishCancelled());

        View spacer = new View(this);
        LinearLayout.LayoutParams spacerLp = new LinearLayout.LayoutParams(0, 1, 1f);

        zoomBtn = createPillButton("1.0x");
        zoomBtn.setOnClickListener(v -> toggleZoom());
        LinearLayout.LayoutParams zoomLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        zoomLp.setMarginEnd(dp(8));

        torchBtn = createPillButton("手电筒");
        torchBtn.setOnClickListener(v -> toggleTorch());
        LinearLayout.LayoutParams torchLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        torchLp.setMarginEnd(dp(8));

        TextView albumBtn = createPillButton("相册");
        albumBtn.setOnClickListener(v -> openAlbum());

        topBar.addView(closeBtn);
        topBar.addView(spacer, spacerLp);
        topBar.addView(zoomBtn, zoomLp);
        topBar.addView(torchBtn, torchLp);
        topBar.addView(albumBtn);

        FrameLayout.LayoutParams topLp = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.TOP
        );
        root.addView(topBar, topLp);

        // Bottom hint label
        statusLabel = new TextView(this);
        statusLabel.setText("对准 SuperLink 二维码自动扫码 · 轻点屏幕可手动对焦");
        statusLabel.setTextColor(Color.WHITE);
        statusLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f);
        statusLabel.setGravity(Gravity.CENTER);
        statusLabel.setPadding(dp(18), dp(10), dp(18), dp(10));
        GradientDrawable hintBg = new GradientDrawable();
        hintBg.setColor(Color.argb(145, 0, 0, 0));
        hintBg.setCornerRadius(dp(18));
        statusLabel.setBackground(hintBg);

        FrameLayout.LayoutParams hintLp = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL
        );
        hintLp.bottomMargin = dp(48);
        root.addView(statusLabel, hintLp);

        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets sys = insets.getInsets(WindowInsetsCompat.Type.systemBars());
            topBar.setPadding(padH, sys.top + dp(12), padH, dp(10));
            hintLp.bottomMargin = sys.bottom + dp(40);
            statusLabel.setLayoutParams(hintLp);
            return insets;
        });

        setContentView(root);
        ensureCameraAndStart();
    }

    private TextView createPillButton(String text) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextColor(Color.WHITE);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f);
        tv.setPadding(dp(13), dp(8), dp(13), dp(8));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.argb(150, 0, 0, 0));
        bg.setCornerRadius(dp(18));
        bg.setStroke(dp(1), Color.argb(70, 255, 255, 255));
        tv.setBackground(bg);
        return tv;
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value,
            getResources().getDisplayMetrics()
        ));
    }

    private void toggleTorch() {
        if (camera == null || !camera.getCameraInfo().hasFlashUnit()) {
            return;
        }
        torchOn = !torchOn;
        camera.getCameraControl().enableTorch(torchOn);
        torchBtn.setText(torchOn ? "关手电" : "手电筒");
    }

    private void toggleZoom() {
        if (camera == null) {
            return;
        }
        zoomedIn = !zoomedIn;
        camera.getCameraControl().setZoomRatio(zoomedIn ? 1.8f : 1.0f);
        zoomBtn.setText(zoomedIn ? "1.8x" : "1.0x");
    }

    private void openAlbum() {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("image/*");
        albumPickerLauncher.launch(Intent.createChooser(intent, "选择包含二维码的图片"));
    }

    private void ensureCameraAndStart() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            bindCameraX();
        } else {
            ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.CAMERA}, REQ_CAMERA_PERMISSION);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_CAMERA_PERMISSION) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                bindCameraX();
            } else {
                statusLabel.setText("未授予相机权限，可点击右上角「相册」识别二维码");
            }
        }
    }

    @SuppressWarnings("deprecation")
    private void bindCameraX() {
        ListenableFuture<ProcessCameraProvider> future = ProcessCameraProvider.getInstance(this);
        future.addListener(() -> {
            try {
                ProcessCameraProvider provider = future.get();
                provider.unbindAll();

                Preview preview = new Preview.Builder().build();
                preview.setSurfaceProvider(previewView.getSurfaceProvider());

                ImageAnalysis analysis = new ImageAnalysis.Builder()
                    .setTargetResolution(new Size(1280, 960))
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build();

                analysis.setAnalyzer(analysisExecutor, this::analyzeFrame);

                camera = provider.bindToLifecycle(
                    this,
                    CameraSelector.DEFAULT_BACK_CAMERA,
                    preview,
                    analysis
                );
            } catch (Throwable t) {
                runOnUiThread(() -> statusLabel.setText("相机初始化失败，请点击右上角「相册」识别二维码"));
            }
        }, ContextCompat.getMainExecutor(this));
    }

    private void analyzeFrame(@NonNull ImageProxy image) {
        try {
            if (finished.get()) {
                return;
            }
            int width = image.getWidth();
            int height = image.getHeight();
            ImageProxy.PlaneProxy yPlane = image.getPlanes()[0];
            ByteBuffer buf = yPlane.getBuffer();
            int rowStride = yPlane.getRowStride();
            int pixelStride = yPlane.getPixelStride();

            int needed = width * height;
            if (reusableYBuf.length < needed) {
                reusableYBuf = new byte[needed];
            }

            if (pixelStride == 1 && rowStride == width) {
                buf.rewind();
                buf.get(reusableYBuf, 0, needed);
            } else {
                buf.rewind();
                for (int r = 0; r < height; r++) {
                    int rowStart = r * rowStride;
                    if (pixelStride == 1) {
                        buf.position(rowStart);
                        buf.get(reusableYBuf, r * width, width);
                    } else {
                        for (int c = 0; c < width; c++) {
                            reusableYBuf[r * width + c] = buf.get(rowStart + c * pixelStride);
                        }
                    }
                }
            }

            PlanarYUVLuminanceSource fullSource = new PlanarYUVLuminanceSource(
                reusableYBuf,
                width,
                height,
                0,
                0,
                width,
                height,
                false
            );

            String decoded = tryDecodeLuminance(fullSource);
            if (decoded == null && width > 400 && height > 400) {
                // Also try center 65% crop for distant/small QR codes on PC monitors
                int cw = (int) (width * 0.65f);
                int ch = (int) (height * 0.65f);
                int left = (width - cw) / 2;
                int top = (height - ch) / 2;
                PlanarYUVLuminanceSource centerSource = new PlanarYUVLuminanceSource(
                    reusableYBuf,
                    width,
                    height,
                    left,
                    top,
                    cw,
                    ch,
                    false
                );
                decoded = tryDecodeLuminance(centerSource);
            }

            if (decoded != null && !decoded.isEmpty()) {
                final String found = decoded;
                runOnUiThread(() -> {
                    previewView.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                    finishWithText(found);
                });
            }
        } catch (Throwable ignored) {
            // Skip malformed frame
        } finally {
            image.close();
        }
    }

    @Nullable
    private String tryDecodeLuminance(@NonNull LuminanceSource source) {
        try {
            Result res = qrReader.decode(new BinaryBitmap(new HybridBinarizer(source)), decodeHints);
            if (res != null && res.getText() != null && !res.getText().trim().isEmpty()) {
                return res.getText().trim();
            }
        } catch (Throwable ignored) {
            // Fallback to GlobalHistogramBinarizer (handles screen moire & glare better!)
        } finally {
            qrReader.reset();
        }

        try {
            Result res = qrReader.decode(new BinaryBitmap(new GlobalHistogramBinarizer(source)), decodeHints);
            if (res != null && res.getText() != null && !res.getText().trim().isEmpty()) {
                return res.getText().trim();
            }
        } catch (Throwable ignored) {
            // Not found in this frame
        } finally {
            qrReader.reset();
        }
        return null;
    }

    private void decodeFromGalleryUri(@NonNull Uri uri) {
        statusLabel.setText("正在识别相册二维码…");
        albumExecutor.execute(() -> {
            String decoded = null;
            try {
                Bitmap bmp = loadScaledBitmap(uri, 1600);
                if (bmp != null) {
                    decoded = decodeBitmapQR(bmp);
                    bmp.recycle();
                }
            } catch (Throwable ignored) {
                // Handled below
            }
            final String finalText = decoded;
            runOnUiThread(() -> {
                if (finalText != null && !finalText.isEmpty()) {
                    finishWithText(finalText);
                } else {
                    statusLabel.setText("未识别到二维码，请换一张清晰图片或直接对准扫码");
                    Toast.makeText(this, "未在所选图片中识别到二维码", Toast.LENGTH_SHORT).show();
                }
            });
        });
    }

    @Nullable
    private Bitmap loadScaledBitmap(@NonNull Uri uri, int maxSide) throws Exception {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        try (InputStream is = getContentResolver().openInputStream(uri)) {
            if (is == null) return null;
            BitmapFactory.decodeStream(is, null, bounds);
        }
        int sample = 1;
        int w = bounds.outWidth;
        int h = bounds.outHeight;
        while (w / sample > maxSide || h / sample > maxSide) {
            sample *= 2;
        }
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = Math.max(1, sample);
        opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
        try (InputStream is = getContentResolver().openInputStream(uri)) {
            if (is == null) return null;
            return BitmapFactory.decodeStream(is, null, opts);
        }
    }

    @Nullable
    private String decodeBitmapQR(@NonNull Bitmap bmp) {
        int width = bmp.getWidth();
        int height = bmp.getHeight();
        int[] pixels = new int[width * height];
        bmp.getPixels(pixels, 0, width, 0, 0, width, height);

        RGBLuminanceSource source = new RGBLuminanceSource(width, height, pixels);
        MultiFormatReader reader = new MultiFormatReader();
        reader.setHints(decodeHints);

        LuminanceSource[] sources = new LuminanceSource[]{source, source.invert()};
        for (LuminanceSource src : sources) {
            try {
                Result res = reader.decodeWithState(new BinaryBitmap(new HybridBinarizer(src)));
                if (res != null && res.getText() != null && !res.getText().trim().isEmpty()) {
                    return res.getText().trim();
                }
            } catch (Throwable ignored) {
                // Try next binarizer
            } finally {
                reader.reset();
            }

            try {
                Result res = reader.decodeWithState(new BinaryBitmap(new GlobalHistogramBinarizer(src)));
                if (res != null && res.getText() != null && !res.getText().trim().isEmpty()) {
                    return res.getText().trim();
                }
            } catch (Throwable ignored) {
                // Try next source
            } finally {
                reader.reset();
            }
        }
        return null;
    }

    private void finishWithText(@NonNull String text) {
        if (!finished.compareAndSet(false, true)) return;
        Intent out = new Intent();
        out.putExtra(EXTRA_QR_TEXT, text);
        setResult(RESULT_OK, out);
        finish();
    }

    private void finishCancelled() {
        if (!finished.compareAndSet(false, true)) return;
        setResult(RESULT_CANCELED);
        finish();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        analysisExecutor.shutdownNow();
        albumExecutor.shutdownNow();
    }

    private static final class ScanOverlayView extends View {
        private final Paint maskPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint clearPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint cornerPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF box = new RectF();

        ScanOverlayView(Context context) {
            super(context);
            setLayerType(LAYER_TYPE_SOFTWARE, null);
            maskPaint.setColor(Color.argb(128, 0, 0, 0));
            clearPaint.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.CLEAR));
            cornerPaint.setColor(Color.rgb(0, 122, 255));
            cornerPaint.setStyle(Paint.Style.STROKE);
            cornerPaint.setStrokeCap(Paint.Cap.ROUND);
            cornerPaint.setStrokeWidth(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, 3.5f, context.getResources().getDisplayMetrics()
            ));
        }

        @Override
        protected void onDraw(@NonNull Canvas canvas) {
            super.onDraw(canvas);
            float w = getWidth();
            float h = getHeight();
            float side = Math.min(w * 0.72f, h * 0.42f);
            float left = (w - side) / 2f;
            float top = (h - side) / 2f - side * 0.08f;
            float radius = side * 0.08f;
            box.set(left, top, left + side, top + side);

            canvas.drawRect(0, 0, w, h, maskPaint);
            canvas.drawRoundRect(box, radius, radius, clearPaint);

            float len = side * 0.14f;
            // Top-left
            canvas.drawLine(box.left, box.top + len, box.left, box.top + radius * 0.4f, cornerPaint);
            canvas.drawLine(box.left + radius * 0.4f, box.top, box.left + len, box.top, cornerPaint);
            // Top-right
            canvas.drawLine(box.right - len, box.top, box.right - radius * 0.4f, box.top, cornerPaint);
            canvas.drawLine(box.right, box.top + radius * 0.4f, box.right, box.top + len, cornerPaint);
            // Bottom-left
            canvas.drawLine(box.left, box.bottom - len, box.left, box.bottom - radius * 0.4f, cornerPaint);
            canvas.drawLine(box.left + radius * 0.4f, box.bottom, box.left + len, box.bottom, cornerPaint);
            // Bottom-right
            canvas.drawLine(box.right - len, box.bottom, box.right - radius * 0.4f, box.bottom, cornerPaint);
            canvas.drawLine(box.right, box.bottom - radius * 0.4f, box.right, box.bottom - len, cornerPaint);
        }
    }
}
