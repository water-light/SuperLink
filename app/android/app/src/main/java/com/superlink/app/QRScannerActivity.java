package com.superlink.app;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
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
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.MultiFormatReader;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.Result;
import com.google.zxing.ResultPoint;
import com.google.zxing.common.GlobalHistogramBinarizer;
import com.google.zxing.common.HybridBinarizer;
import com.journeyapps.barcodescanner.BarcodeCallback;
import com.journeyapps.barcodescanner.BarcodeResult;
import com.journeyapps.barcodescanner.DecoratedBarcodeView;
import com.journeyapps.barcodescanner.DefaultDecoderFactory;

import java.io.InputStream;
import java.util.Collections;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class QRScannerActivity extends AppCompatActivity {
    public static final String EXTRA_QR_TEXT = "qr_text";
    private static final int REQ_CAMERA_PERMISSION = 9021;

    private DecoratedBarcodeView barcodeView;
    private TextView torchBtn;
    private TextView statusLabel;
    private boolean torchOn = false;
    private boolean cameraActive = false;
    private boolean finished = false;
    private final ExecutorService decodeExecutor = Executors.newSingleThreadExecutor();

    private final ActivityResultLauncher<Intent> albumPickerLauncher =
        registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), res -> {
            if (res.getResultCode() == RESULT_OK && res.getData() != null && res.getData().getData() != null) {
                decodeFromGalleryUri(res.getData().getData());
            }
        });

    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.BLACK);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        barcodeView = new DecoratedBarcodeView(this);
        barcodeView.setStatusText("");
        barcodeView.getBarcodeView().setDecoderFactory(
            new DefaultDecoderFactory(Collections.singletonList(BarcodeFormat.QR_CODE))
        );
        barcodeView.setTorchListener(new DecoratedBarcodeView.TorchListener() {
            @Override
            public void onTorchOn() {
                torchOn = true;
                updateTorchLabel();
            }

            @Override
            public void onTorchOff() {
                torchOn = false;
                updateTorchLabel();
            }
        });
        root.addView(barcodeView, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));

        // Top action bar: Close | Spacer | Torch | Album
        LinearLayout topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        int padH = dp(16);
        topBar.setPadding(padH, dp(14), padH, dp(10));

        TextView closeBtn = createPillButton("关闭");
        closeBtn.setOnClickListener(v -> finishCancelled());

        View spacer = new View(this);
        LinearLayout.LayoutParams spacerLp = new LinearLayout.LayoutParams(0, 1, 1f);

        torchBtn = createPillButton("手电筒");
        torchBtn.setOnClickListener(v -> toggleTorch());
        LinearLayout.LayoutParams torchLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        torchLp.setMarginEnd(dp(10));

        TextView albumBtn = createPillButton("相册");
        albumBtn.setOnClickListener(v -> openAlbum());

        topBar.addView(closeBtn);
        topBar.addView(spacer, spacerLp);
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
        statusLabel.setText("将 SuperLink P2P 二维码放入框内，自动扫码直连");
        statusLabel.setTextColor(Color.WHITE);
        statusLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
        statusLabel.setGravity(Gravity.CENTER);
        statusLabel.setPadding(dp(20), dp(10), dp(20), dp(10));
        GradientDrawable hintBg = new GradientDrawable();
        hintBg.setColor(Color.argb(135, 0, 0, 0));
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
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
        tv.setPadding(dp(15), dp(8), dp(15), dp(8));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.argb(145, 0, 0, 0));
        bg.setCornerRadius(dp(18));
        bg.setStroke(dp(1), Color.argb(65, 255, 255, 255));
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

    private void updateTorchLabel() {
        if (torchBtn != null) {
            torchBtn.setText(torchOn ? "关手电" : "手电筒");
        }
    }

    private void toggleTorch() {
        if (!cameraActive) {
            return;
        }
        try {
            if (torchOn) {
                barcodeView.setTorchOff();
            } else {
                barcodeView.setTorchOn();
            }
        } catch (Throwable ignored) {
            // Device may lack flash hardware
        }
    }

    private void openAlbum() {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("image/*");
        albumPickerLauncher.launch(Intent.createChooser(intent, "选择包含二维码的图片"));
    }

    private void ensureCameraAndStart() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            startScanning();
        } else {
            ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.CAMERA}, REQ_CAMERA_PERMISSION);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_CAMERA_PERMISSION) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                startScanning();
            } else {
                statusLabel.setText("未授予相机权限，可点击右上角「相册」识别二维码");
            }
        }
    }

    private void startScanning() {
        cameraActive = true;
        barcodeView.decodeSingle(new BarcodeCallback() {
            @Override
            public void barcodeResult(BarcodeResult result) {
                if (result != null && result.getText() != null && !result.getText().trim().isEmpty()) {
                    barcodeView.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                    finishWithText(result.getText().trim());
                } else {
                    barcodeView.decodeSingle(this);
                }
            }

            @Override
            public void possibleResultPoints(List<ResultPoint> resultPoints) {
                // No-op
            }
        });
        barcodeView.resume();
    }

    private void decodeFromGalleryUri(@NonNull Uri uri) {
        statusLabel.setText("正在识别相册二维码…");
        decodeExecutor.execute(() -> {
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
        Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
        hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
        hints.put(DecodeHintType.POSSIBLE_FORMATS, Collections.singletonList(BarcodeFormat.QR_CODE));
        hints.put(DecodeHintType.CHARACTER_SET, "UTF-8");

        MultiFormatReader reader = new MultiFormatReader();
        reader.setHints(hints);

        com.google.zxing.LuminanceSource[] sources = new com.google.zxing.LuminanceSource[]{
            source,
            source.invert()
        };
        for (com.google.zxing.LuminanceSource src : sources) {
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
        if (finished) return;
        finished = true;
        Intent out = new Intent();
        out.putExtra(EXTRA_QR_TEXT, text);
        setResult(RESULT_OK, out);
        finish();
    }

    private void finishCancelled() {
        if (finished) return;
        finished = true;
        setResult(RESULT_CANCELED);
        finish();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (cameraActive) {
            barcodeView.resume();
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (cameraActive) {
            barcodeView.pause();
        }
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        decodeExecutor.shutdownNow();
    }
}
