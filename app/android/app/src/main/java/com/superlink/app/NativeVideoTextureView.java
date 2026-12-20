package com.superlink.app;

import android.content.Context;
import android.graphics.SurfaceTexture;
import android.view.TextureView;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.webrtc.EglBase;
import org.webrtc.EglRenderer;
import org.webrtc.GlRectDrawer;
import org.webrtc.VideoFrame;
import org.webrtc.VideoSink;

/**
 * Hardware-accelerated TextureView backed by org.webrtc.EglRenderer.
 * Unlike SurfaceViewRenderer, TextureView composes cleanly inside the standard View
 * hierarchy behind a transparent WebView and supports crisp rounded corners on Android 10+.
 */
public class NativeVideoTextureView extends TextureView implements TextureView.SurfaceTextureListener, VideoSink {

    public interface FrameSizeListener {
        void onFirstFrame(int width, int height);
    }

    private final EglRenderer eglRenderer;
    private boolean initialized = false;
    private boolean firstFrameReported = false;
    private int lastFrameWidth = 0;
    private int lastFrameHeight = 0;

    @Nullable
    private FrameSizeListener frameSizeListener;

    public NativeVideoTextureView(@NonNull Context context, @NonNull String name) {
        super(context);
        this.eglRenderer = new EglRenderer(name);
        setOpaque(false);
        setSurfaceTextureListener(this);
    }

    public void init(@NonNull EglBase.Context sharedContext) {
        if (initialized) {
            return;
        }
        initialized = true;
        eglRenderer.init(sharedContext, EglBase.CONFIG_PLAIN, new GlRectDrawer());
        if (isAvailable() && getSurfaceTexture() != null) {
            eglRenderer.createEglSurface(getSurfaceTexture());
            updateAspectRatio(getWidth(), getHeight());
        }
    }

    public void setFrameSizeListener(@Nullable FrameSizeListener listener) {
        this.frameSizeListener = listener;
    }

    public void resetFrameState() {
        firstFrameReported = false;
        lastFrameWidth = 0;
        lastFrameHeight = 0;
    }

    public void setMirror(boolean mirror) {
        eglRenderer.setMirror(mirror);
    }

    public void clearImage() {
        if (initialized) {
            eglRenderer.clearImage();
        }
    }

    public void release() {
        if (!initialized) {
            return;
        }
        initialized = false;
        frameSizeListener = null;
        eglRenderer.release();
    }

    private void updateAspectRatio(int width, int height) {
        if (width > 0 && height > 0) {
            eglRenderer.setLayoutAspectRatio(width / (float) height);
        }
    }

    @Override
    public void onFrame(VideoFrame frame) {
        if (!initialized || frame == null) {
            return;
        }
        int w = frame.getRotatedWidth();
        int h = frame.getRotatedHeight();
        if (w > 0 && h > 0 && (!firstFrameReported || w != lastFrameWidth || h != lastFrameHeight)) {
            firstFrameReported = true;
            lastFrameWidth = w;
            lastFrameHeight = h;
            FrameSizeListener listener = this.frameSizeListener;
            if (listener != null) {
                listener.onFirstFrame(w, h);
            }
        }
        eglRenderer.onFrame(frame);
    }

    @Override
    public void onSurfaceTextureAvailable(@NonNull SurfaceTexture surface, int width, int height) {
        if (initialized) {
            eglRenderer.createEglSurface(surface);
            updateAspectRatio(width, height);
        }
    }

    @Override
    public void onSurfaceTextureSizeChanged(@NonNull SurfaceTexture surface, int width, int height) {
        if (initialized) {
            updateAspectRatio(width, height);
        }
    }

    @Override
    public boolean onSurfaceTextureDestroyed(@NonNull SurfaceTexture surface) {
        if (initialized) {
            CountDownLatch latch = new CountDownLatch(1);
            eglRenderer.releaseEglSurface(latch::countDown);
            try {
                latch.await(450, TimeUnit.MILLISECONDS);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
        return true;
    }

    @Override
    public void onSurfaceTextureUpdated(@NonNull SurfaceTexture surface) {
        // No-op
    }
}
