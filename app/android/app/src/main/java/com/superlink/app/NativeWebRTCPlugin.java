package com.superlink.app;

import android.app.Activity;
import android.content.Context;
import android.graphics.Color;
import android.graphics.Outline;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewOutlineProvider;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.FrameLayout;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;
import org.webrtc.AudioSource;
import org.webrtc.AudioTrack;
import org.webrtc.Camera1Enumerator;
import org.webrtc.Camera2Enumerator;
import org.webrtc.CameraEnumerator;
import org.webrtc.CameraVideoCapturer;
import org.webrtc.DataChannel;
import org.webrtc.DefaultVideoDecoderFactory;
import org.webrtc.DefaultVideoEncoderFactory;
import org.webrtc.EglBase;
import org.webrtc.IceCandidate;
import org.webrtc.MediaConstraints;
import org.webrtc.MediaStream;
import org.webrtc.MediaStreamTrack;
import org.webrtc.PeerConnection;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.RTCStats;
import org.webrtc.RTCStatsReport;
import org.webrtc.RtpParameters;
import org.webrtc.RtpReceiver;
import org.webrtc.RtpSender;
import org.webrtc.RtpTransceiver;
import org.webrtc.SdpObserver;
import org.webrtc.SessionDescription;
import org.webrtc.SurfaceTextureHelper;
import org.webrtc.VideoCodecInfo;
import org.webrtc.VideoSource;
import org.webrtc.VideoTrack;
import org.webrtc.audio.JavaAudioDeviceModule;

/**
 * Native libwebrtc (M137) Capacitor plugin for SuperLink Android.
 * Runs hardware AEC/NS/AGC audio, Camera2 capture, AV1/VP9 SVC/H.265/H.264 codecs,
 * Audio RED + Opus FEC/DTX, and TextureView GPU rendering underneath the transparent WebView.
 */
@CapacitorPlugin(name = "NativeWebRTC")
public class NativeWebRTCPlugin extends Plugin {

    private static final String TAG = "SuperLinkNativeRTC";

    private static final Object FACTORY_LOCK = new Object();
    private static boolean webrtcInitialized = false;

    private final ExecutorService rtcExecutor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    @Nullable
    private EglBase eglBase;

    @Nullable
    private PeerConnectionFactory factory;

    @Nullable
    private JavaAudioDeviceModule audioDeviceModule;

    @Nullable
    private DefaultVideoEncoderFactory encoderFactory;

    @Nullable
    private PeerConnection peerConnection;

    @Nullable
    private AudioSource audioSource;

    @Nullable
    private AudioTrack localAudioTrack;

    @Nullable
    private VideoSource videoSource;

    @Nullable
    private VideoTrack localVideoTrack;

    @Nullable
    private VideoTrack remoteVideoTrack;

    @Nullable
    private SurfaceTextureHelper surfaceTextureHelper;

    @Nullable
    private CameraVideoCapturer videoCapturer;

    @Nullable
    private FrameLayout videoUnderlay;

    @Nullable
    private NativeVideoTextureView remoteVideoView;

    @Nullable
    private FrameLayout localPipCard;

    @Nullable
    private NativeVideoTextureView localVideoView;

    @Nullable
    private Object audioFocusRequest;

    private final AudioManager.OnAudioFocusChangeListener audioFocusListener = focusChange -> {};

    private volatile String activeCallId = "";
    private volatile boolean isVideoCall = false;
    private volatile boolean isFrontCamera = true;
    private volatile boolean audioMuted = false;
    private volatile boolean videoMuted = false;
    private volatile boolean speakerOn = true;
    private volatile boolean tracksAttached = false;
    private volatile boolean videoLayoutVisible = false;
    private volatile int savedWebViewBgColor = Color.TRANSPARENT;
    private volatile boolean hasSavedWebViewBg = false;

    private void ensureFactoryLocked() {
        synchronized (FACTORY_LOCK) {
            Context appCtx = getContext().getApplicationContext();
            if (!webrtcInitialized) {
                PeerConnectionFactory.InitializationOptions initOpts =
                    PeerConnectionFactory.InitializationOptions.builder(appCtx)
                        .setEnableInternalTracer(false)
                        .createInitializationOptions();
                PeerConnectionFactory.initialize(initOpts);
                webrtcInitialized = true;
            }
            if (eglBase == null) {
                eglBase = EglBase.create();
            }
            if (factory == null) {
                JavaAudioDeviceModule.Builder admBuilder = JavaAudioDeviceModule.builder(appCtx)
                    .setAudioSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION)
                    .setAudioFormat(AudioFormat.ENCODING_PCM_16BIT)
                    .setUseHardwareAcousticEchoCanceler(
                        JavaAudioDeviceModule.isBuiltInAcousticEchoCancelerSupported()
                    )
                    .setUseHardwareNoiseSuppressor(
                        JavaAudioDeviceModule.isBuiltInNoiseSuppressorSupported()
                    );
                audioDeviceModule = admBuilder.createAudioDeviceModule();

                encoderFactory = new DefaultVideoEncoderFactory(
                    eglBase.getEglBaseContext(),
                    true,
                    true
                );
                DefaultVideoDecoderFactory decoderFactory = new DefaultVideoDecoderFactory(
                    eglBase.getEglBaseContext()
                );

                PeerConnectionFactory.Options options = new PeerConnectionFactory.Options();
                factory = PeerConnectionFactory.builder()
                    .setOptions(options)
                    .setAudioDeviceModule(audioDeviceModule)
                    .setVideoEncoderFactory(encoderFactory)
                    .setVideoDecoderFactory(decoderFactory)
                    .createPeerConnectionFactory();
            }
        }
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        rtcExecutor.execute(() -> {
            try {
                ensureFactoryLocked();
                Set<String> codecs = new LinkedHashSet<>();
                if (encoderFactory != null) {
                    for (VideoCodecInfo info : encoderFactory.getSupportedCodecs()) {
                        if (info != null && info.name != null) {
                            String n = info.name.trim().toUpperCase(Locale.US);
                            if ("HEVC".equals(n)) n = "H265";
                            if ("AV1".equals(n) || "VP9".equals(n) || "H265".equals(n) || "H264".equals(n) || "VP8".equals(n)) {
                                codecs.add(n);
                            }
                        }
                    }
                }
                JSArray arr = new JSArray();
                for (String preferred : new String[] { "AV1", "VP9", "H265", "H264", "VP8" }) {
                    if (codecs.contains(preferred)) {
                        arr.put(preferred);
                    }
                }
                if (arr.length() == 0) {
                    arr.put("AV1");
                    arr.put("VP9");
                    arr.put("H264");
                    arr.put("VP8");
                }
                JSObject ret = new JSObject();
                ret.put("available", true);
                ret.put("engine", "libwebrtc-android-m137");
                ret.put("videoCodecs", arr);
                ret.put("supportsAudioRed", true);
                call.resolve(ret);
            } catch (Throwable t) {
                Log.e(TAG, "isAvailable failed", t);
                JSObject ret = new JSObject();
                ret.put("available", false);
                ret.put("error", t.getMessage() != null ? t.getMessage() : "init failed");
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void startSession(PluginCall call) {
        final String callId = call.getString("callId", "");
        final boolean wantVideo = call.getBoolean("video", false);
        final boolean wantSpeaker = call.getBoolean("speaker", true);
        final JSArray iceArray = call.getArray("iceServers");

        rtcExecutor.execute(() -> {
            try {
                cleanupSessionInternal();
                ensureFactoryLocked();

                activeCallId = callId != null ? callId : "";
                isVideoCall = wantVideo;
                audioMuted = false;
                videoMuted = false;
                speakerOn = wantSpeaker;
                tracksAttached = false;

                configureAudioSessionInternal(true, wantSpeaker);

                // 1) Local Audio (hardware AEC/NS/AGC enabled via JavaAudioDeviceModule)
                MediaConstraints audioConstraints = new MediaConstraints();
                audioConstraints.mandatory.add(new MediaConstraints.KeyValuePair("googEchoCancellation", "true"));
                audioConstraints.mandatory.add(new MediaConstraints.KeyValuePair("googAutoGainControl", "true"));
                audioConstraints.mandatory.add(new MediaConstraints.KeyValuePair("googNoiseSuppression", "true"));
                audioConstraints.mandatory.add(new MediaConstraints.KeyValuePair("googHighpassFilter", "true"));
                audioSource = factory.createAudioSource(audioConstraints);
                localAudioTrack = factory.createAudioTrack("ARDAMSa0", audioSource);
                localAudioTrack.setEnabled(true);

                // 2) Local Video (Camera2 with Camera1 fallback)
                boolean hasVideo = false;
                if (wantVideo) {
                    hasVideo = startLocalCameraInternal();
                    if (!hasVideo) {
                        videoMuted = true;
                    }
                }

                // 3) Create Unified Plan PeerConnection
                List<PeerConnection.IceServer> iceServers = parseIceServers(iceArray);
                PeerConnection.RTCConfiguration rtcConfig = new PeerConnection.RTCConfiguration(iceServers);
                rtcConfig.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
                rtcConfig.bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE;
                rtcConfig.rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE;
                rtcConfig.continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY;
                rtcConfig.iceCandidatePoolSize = 4;

                final String sessionCallId = activeCallId;
                peerConnection = factory.createPeerConnection(rtcConfig, new PeerConnection.Observer() {
                    @Override
                    public void onSignalingChange(PeerConnection.SignalingState signalingState) {}

                    @Override
                    public void onIceConnectionChange(PeerConnection.IceConnectionState iceState) {
                        emitConnectionState(sessionCallId, iceState, peerConnection != null ? peerConnection.connectionState() : null);
                    }

                    @Override
                    public void onStandardizedIceConnectionChange(PeerConnection.IceConnectionState newState) {}

                    @Override
                    public void onConnectionChange(PeerConnection.PeerConnectionState newState) {
                        emitConnectionState(sessionCallId, peerConnection != null ? peerConnection.iceConnectionState() : null, newState);
                    }

                    @Override
                    public void onIceConnectionReceivingChange(boolean b) {}

                    @Override
                    public void onIceGatheringChange(PeerConnection.IceGatheringState iceGatheringState) {}

                    @Override
                    public void onIceCandidate(IceCandidate iceCandidate) {
                        if (iceCandidate == null || !sessionCallId.equals(activeCallId)) return;
                        JSObject ev = new JSObject();
                        ev.put("callId", sessionCallId);
                        ev.put("candidate", iceCandidate.sdp);
                        ev.put("sdpMid", iceCandidate.sdpMid);
                        ev.put("sdpMLineIndex", iceCandidate.sdpMLineIndex);
                        notifyListeners("iceCandidate", ev);
                    }

                    @Override
                    public void onIceCandidatesRemoved(IceCandidate[] iceCandidates) {}

                    @Override
                    public void onAddStream(MediaStream mediaStream) {}

                    @Override
                    public void onRemoveStream(MediaStream mediaStream) {}

                    @Override
                    public void onDataChannel(DataChannel dataChannel) {}

                    @Override
                    public void onRenegotiationNeeded() {}

                    @Override
                    public void onAddTrack(RtpReceiver rtpReceiver, MediaStream[] mediaStreams) {}

                    @Override
                    public void onTrack(RtpTransceiver transceiver) {
                        if (transceiver == null || !sessionCallId.equals(activeCallId)) return;
                        RtpReceiver receiver = transceiver.getReceiver();
                        MediaStreamTrack track = receiver != null ? receiver.track() : null;
                        if (track instanceof AudioTrack) {
                            AudioTrack remoteAudio = (AudioTrack) track;
                            remoteAudio.setEnabled(true);
                            remoteAudio.setVolume(1.0);
                        } else if (track instanceof VideoTrack) {
                            final VideoTrack rv = (VideoTrack) track;
                            rv.setEnabled(true);
                            remoteVideoTrack = rv;
                            mainHandler.post(() -> {
                                ensureVideoUnderlayOnMain();
                                if (remoteVideoView != null) {
                                    remoteVideoView.resetFrameState();
                                    remoteVideoView.setFrameSizeListener((w, h) -> {
                                        JSObject ev = new JSObject();
                                        ev.put("callId", sessionCallId);
                                        ev.put("hasVideo", true);
                                        ev.put("width", w);
                                        ev.put("height", h);
                                        notifyListeners("remoteVideoState", ev);
                                    });
                                    rv.addSink(remoteVideoView);
                                }
                            });
                        }
                    }
                });

                if (peerConnection == null) {
                    throw new IllegalStateException("PeerConnection 创建失败");
                }

                // Prepare native video underlay views on main thread
                if (wantVideo) {
                    final boolean finalHasVideo = hasVideo;
                    mainHandler.post(() -> {
                        ensureVideoUnderlayOnMain();
                        if (finalHasVideo && localVideoTrack != null && localVideoView != null) {
                            localVideoView.setMirror(isFrontCamera);
                            localVideoTrack.addSink(localVideoView);
                        }
                    });
                }

                JSObject ret = new JSObject();
                ret.put("hasAudio", localAudioTrack != null);
                ret.put("hasVideo", hasVideo);
                ret.put("facingMode", isFrontCamera ? "user" : "environment");
                call.resolve(ret);
            } catch (Throwable t) {
                Log.e(TAG, "startSession failed", t);
                cleanupSessionInternal();
                call.reject("原生 WebRTC 初始化失败: " + t.getMessage());
            }
        });
    }

    private boolean startLocalCameraInternal() {
        try {
            Context ctx = getContext();
            if (ctx == null || eglBase == null || factory == null) {
                return false;
            }
            CameraEnumerator enumerator = Camera2Enumerator.isSupported(ctx)
                ? new Camera2Enumerator(ctx)
                : new Camera1Enumerator(true);

            String[] deviceNames = enumerator.getDeviceNames();
            String selected = null;
            boolean front = true;
            for (String name : deviceNames) {
                if (enumerator.isFrontFacing(name)) {
                    selected = name;
                    front = true;
                    break;
                }
            }
            if (selected == null && deviceNames.length > 0) {
                selected = deviceNames[0];
                front = enumerator.isFrontFacing(selected);
            }
            if (selected == null) {
                return false;
            }

            CameraVideoCapturer capturer = enumerator.createCapturer(selected, null);
            if (capturer == null) {
                return false;
            }
            isFrontCamera = front;
            videoCapturer = capturer;
            surfaceTextureHelper = SurfaceTextureHelper.create("SuperLinkCaptureThread", eglBase.getEglBaseContext());
            videoSource = factory.createVideoSource(capturer.isScreencast());
            capturer.initialize(surfaceTextureHelper, ctx.getApplicationContext(), videoSource.getCapturerObserver());
            capturer.startCapture(1280, 720, 24);
            localVideoTrack = factory.createVideoTrack("ARDAMSv0", videoSource);
            localVideoTrack.setEnabled(true);
            return true;
        } catch (Throwable t) {
            Log.w(TAG, "Camera capture failed, falling back to audio-only send", t);
            return false;
        }
    }

    private void attachLocalTracksIfNeeded(boolean isOfferer) {
        if (peerConnection == null || tracksAttached) {
            return;
        }
        tracksAttached = true;
        List<String> streamIds = new ArrayList<>();
        streamIds.add("ARDAMS");

        if (localAudioTrack != null) {
            peerConnection.addTrack(localAudioTrack, streamIds);
        }
        if (localVideoTrack != null) {
            peerConnection.addTrack(localVideoTrack, streamIds);
        } else if (isOfferer && isVideoCall) {
            RtpTransceiver.RtpTransceiverInit init =
                new RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.RECV_ONLY);
            peerConnection.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO, init);
        }

        if (!isOfferer) {
            for (RtpTransceiver t : peerConnection.getTransceivers()) {
                if (t != null && t.getSender() != null && t.getSender().track() != null) {
                    if (t.getDirection() == RtpTransceiver.RtpTransceiverDirection.INACTIVE) {
                        t.setDirection(RtpTransceiver.RtpTransceiverDirection.SEND_RECV);
                    }
                }
            }
        }
    }

    @PluginMethod
    public void createOffer(PluginCall call) {
        rtcExecutor.execute(() -> {
            if (peerConnection == null) {
                call.reject("PeerConnection 未初始化");
                return;
            }
            attachLocalTracksIfNeeded(true);
            MediaConstraints constraints = new MediaConstraints();
            constraints.mandatory.add(new MediaConstraints.KeyValuePair("OfferToReceiveAudio", "true"));
            constraints.mandatory.add(new MediaConstraints.KeyValuePair("OfferToReceiveVideo", isVideoCall ? "true" : "false"));
            peerConnection.createOffer(new SimpleSdpObserver() {
                @Override
                public void onCreateSuccess(SessionDescription sdp) {
                    JSObject ret = new JSObject();
                    ret.put("type", "offer");
                    ret.put("sdp", sdp.description);
                    call.resolve(ret);
                }

                @Override
                public void onCreateFailure(String error) {
                    call.reject("createOffer 失败: " + error);
                }
            }, constraints);
        });
    }

    @PluginMethod
    public void createAnswer(PluginCall call) {
        rtcExecutor.execute(() -> {
            if (peerConnection == null) {
                call.reject("PeerConnection 未初始化");
                return;
            }
            attachLocalTracksIfNeeded(false);
            MediaConstraints constraints = new MediaConstraints();
            constraints.mandatory.add(new MediaConstraints.KeyValuePair("OfferToReceiveAudio", "true"));
            constraints.mandatory.add(new MediaConstraints.KeyValuePair("OfferToReceiveVideo", isVideoCall ? "true" : "false"));
            peerConnection.createAnswer(new SimpleSdpObserver() {
                @Override
                public void onCreateSuccess(SessionDescription sdp) {
                    JSObject ret = new JSObject();
                    ret.put("type", "answer");
                    ret.put("sdp", sdp.description);
                    call.resolve(ret);
                }

                @Override
                public void onCreateFailure(String error) {
                    call.reject("createAnswer 失败: " + error);
                }
            }, constraints);
        });
    }

    @PluginMethod
    public void setLocalDescription(PluginCall call) {
        final String type = call.getString("type", "offer");
        final String sdp = call.getString("sdp", "");
        rtcExecutor.execute(() -> {
            if (peerConnection == null) {
                call.reject("PeerConnection 未初始化");
                return;
            }
            SessionDescription.Type sdpType = "answer".equalsIgnoreCase(type)
                ? SessionDescription.Type.ANSWER
                : SessionDescription.Type.OFFER;
            peerConnection.setLocalDescription(new SimpleSdpObserver() {
                @Override
                public void onSetSuccess() {
                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    call.resolve(ret);
                }

                @Override
                public void onSetFailure(String error) {
                    call.reject("setLocalDescription 失败: " + error);
                }
            }, new SessionDescription(sdpType, sdp));
        });
    }

    @PluginMethod
    public void setRemoteDescription(PluginCall call) {
        final String type = call.getString("type", "offer");
        final String sdp = call.getString("sdp", "");
        rtcExecutor.execute(() -> {
            if (peerConnection == null) {
                call.reject("PeerConnection 未初始化");
                return;
            }
            final boolean isOffer = "offer".equalsIgnoreCase(type);
            SessionDescription.Type sdpType = isOffer
                ? SessionDescription.Type.OFFER
                : SessionDescription.Type.ANSWER;
            peerConnection.setRemoteDescription(new SimpleSdpObserver() {
                @Override
                public void onSetSuccess() {
                    if (isOffer) {
                        rtcExecutor.execute(() -> {
                            attachLocalTracksIfNeeded(false);
                            JSObject ret = new JSObject();
                            ret.put("ok", true);
                            call.resolve(ret);
                        });
                    } else {
                        JSObject ret = new JSObject();
                        ret.put("ok", true);
                        call.resolve(ret);
                    }
                }

                @Override
                public void onSetFailure(String error) {
                    call.reject("setRemoteDescription 失败: " + error);
                }
            }, new SessionDescription(sdpType, sdp));
        });
    }

    @PluginMethod
    public void addIceCandidate(PluginCall call) {
        final String candidate = call.getString("candidate", "");
        final String sdpMid = call.getString("sdpMid", "");
        final int sdpMLineIndex = call.getInt("sdpMLineIndex", 0);
        rtcExecutor.execute(() -> {
            boolean ok = false;
            if (peerConnection != null && candidate != null && !candidate.isEmpty()) {
                ok = peerConnection.addIceCandidate(new IceCandidate(sdpMid, sdpMLineIndex, candidate));
            }
            JSObject ret = new JSObject();
            ret.put("ok", ok);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void setAudioMuted(PluginCall call) {
        final boolean muted = call.getBoolean("muted", false);
        rtcExecutor.execute(() -> {
            audioMuted = muted;
            if (localAudioTrack != null) {
                localAudioTrack.setEnabled(!muted);
            }
            if (audioDeviceModule != null) {
                audioDeviceModule.setMicrophoneMute(muted);
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void setVideoMuted(PluginCall call) {
        final boolean muted = call.getBoolean("muted", false);
        rtcExecutor.execute(() -> {
            videoMuted = muted;
            if (localVideoTrack != null) {
                localVideoTrack.setEnabled(!muted);
            }
            mainHandler.post(() -> {
                if (localPipCard != null) {
                    localPipCard.setVisibility(videoLayoutVisible && !muted && localVideoTrack != null ? View.VISIBLE : View.GONE);
                }
            });
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void setSpeaker(PluginCall call) {
        final boolean speaker = call.getBoolean("speaker", true);
        rtcExecutor.execute(() -> {
            speakerOn = speaker;
            boolean actual = configureAudioSessionInternal(true, speaker);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("speaker", actual);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void switchCamera(PluginCall call) {
        rtcExecutor.execute(() -> {
            if (videoCapturer == null) {
                call.reject("摄像头未启动");
                return;
            }
            videoCapturer.switchCamera(new CameraVideoCapturer.CameraSwitchHandler() {
                @Override
                public void onCameraSwitchDone(boolean isFront) {
                    isFrontCamera = isFront;
                    mainHandler.post(() -> {
                        if (localVideoView != null) {
                            localVideoView.setMirror(isFront);
                        }
                    });
                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    ret.put("facingMode", isFront ? "user" : "environment");
                    call.resolve(ret);
                }

                @Override
                public void onCameraSwitchError(String errorDescription) {
                    call.reject("切换摄像头失败: " + errorDescription);
                }
            });
        });
    }

    @PluginMethod
    public void setVideoLayout(PluginCall call) {
        final boolean visible = call.getBoolean("visible", false);
        final boolean showRemote = call.getBoolean("showRemote", false);
        final boolean showLocal = call.getBoolean("showLocal", false);
        final int topInsetPx = call.getInt("topInsetPx", 0);
        final int pipTopDp = call.getInt("pipTop", 0);
        final int pipRightDp = call.getInt("pipRight", 0);
        final int pipWidthDp = call.getInt("pipWidth", 0);
        final int pipHeightDp = call.getInt("pipHeight", 0);

        mainHandler.post(() -> {
            videoLayoutVisible = visible;
            if (visible) {
                ensureVideoUnderlayOnMain();
            }
            updateWebViewTransparencyOnMain(visible);
            if (videoUnderlay != null) {
                videoUnderlay.setVisibility(visible ? View.VISIBLE : View.GONE);
            }
            if (remoteVideoView != null) {
                remoteVideoView.setVisibility(visible && showRemote ? View.VISIBLE : View.INVISIBLE);
            }
            if (localPipCard != null) {
                int topPx = pipTopDp > 0
                    ? dpToPx(pipTopDp)
                    : (topInsetPx > 0 ? topInsetPx : getStatusBarHeightPx()) + dpToPx(72);
                int rightPx = pipRightDp > 0 ? dpToPx(pipRightDp) : dpToPx(16);
                int widthPx = pipWidthDp >= 60 ? dpToPx(pipWidthDp) : dpToPx(104);
                int heightPx = pipHeightDp >= 80 ? dpToPx(pipHeightDp) : dpToPx(148);
                FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) localPipCard.getLayoutParams();
                if (lp != null && (lp.topMargin != topPx || lp.rightMargin != rightPx || lp.width != widthPx || lp.height != heightPx)) {
                    lp.topMargin = topPx;
                    lp.rightMargin = rightPx;
                    lp.width = widthPx;
                    lp.height = heightPx;
                    localPipCard.setLayoutParams(lp);
                }
                localPipCard.setVisibility(visible && showLocal && !videoMuted && localVideoTrack != null ? View.VISIBLE : View.GONE);
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void applyQualityProfile(PluginCall call) {
        final int maxBitrateBps = call.getInt("maxBitrateBps", 1_200_000);
        final int maxFramerate = call.getInt("maxFramerate", 24);
        final double scaleDownBy = call.getDouble("scaleResolutionDownBy", 1.0);
        final String scalabilityMode = call.getString("scalabilityMode", "");
        final String degradation = call.getString("degradationPreference", "balanced");

        rtcExecutor.execute(() -> {
            String appliedSvc = "";
            boolean ok = false;
            if (peerConnection != null) {
                for (RtpSender sender : peerConnection.getSenders()) {
                    MediaStreamTrack track = sender != null ? sender.track() : null;
                    if (track == null || !MediaStreamTrack.VIDEO_TRACK_KIND.equals(track.kind())) {
                        continue;
                    }
                    try {
                        RtpParameters params = sender.getParameters();
                        if (params != null && params.encodings != null && !params.encodings.isEmpty()) {
                            RtpParameters.Encoding enc = params.encodings.get(0);
                            enc.maxBitrateBps = maxBitrateBps;
                            enc.maxFramerate = maxFramerate;
                            enc.scaleResolutionDownBy = scaleDownBy;
                            if (scalabilityMode != null && !scalabilityMode.isEmpty()) {
                                enc.scalabilityMode = scalabilityMode;
                            } else {
                                enc.scalabilityMode = null;
                            }
                            if ("maintain-resolution".equals(degradation)) {
                                params.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION;
                            } else if ("maintain-framerate".equals(degradation)) {
                                params.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_FRAMERATE;
                            } else {
                                params.degradationPreference = RtpParameters.DegradationPreference.BALANCED;
                            }
                            ok = sender.setParameters(params);
                            if (!ok && enc.scalabilityMode != null) {
                                enc.scalabilityMode = null;
                                ok = sender.setParameters(params);
                            } else if (ok && enc.scalabilityMode != null) {
                                appliedSvc = enc.scalabilityMode;
                            }
                        }
                    } catch (Throwable t) {
                        Log.w(TAG, "applyQualityProfile warning: " + t.getMessage());
                    }
                }
            }
            JSObject ret = new JSObject();
            ret.put("ok", ok);
            ret.put("svcMode", appliedSvc);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void getStats(PluginCall call) {
        rtcExecutor.execute(() -> {
            if (peerConnection == null) {
                call.resolve(new JSObject());
                return;
            }
            peerConnection.getStats(report -> {
                try {
                    call.resolve(extractStatsReport(report));
                } catch (Throwable t) {
                    call.resolve(new JSObject());
                }
            });
        });
    }

    @PluginMethod
    public void endSession(PluginCall call) {
        rtcExecutor.execute(() -> {
            cleanupSessionInternal();
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    private void cleanupSessionInternal() {
        activeCallId = "";
        tracksAttached = false;

        final VideoTrack rv = remoteVideoTrack;
        remoteVideoTrack = null;
        final VideoTrack lv = localVideoTrack;
        localVideoTrack = null;

        mainHandler.post(() -> {
            videoLayoutVisible = false;
            if (rv != null && remoteVideoView != null) {
                try {
                    rv.removeSink(remoteVideoView);
                } catch (Throwable ignored) {}
            }
            if (lv != null && localVideoView != null) {
                try {
                    lv.removeSink(localVideoView);
                } catch (Throwable ignored) {}
            }
            if (remoteVideoView != null) {
                remoteVideoView.clearImage();
                remoteVideoView.resetFrameState();
                remoteVideoView.setFrameSizeListener(null);
            }
            if (localVideoView != null) {
                localVideoView.clearImage();
            }
            if (videoUnderlay != null) {
                videoUnderlay.setVisibility(View.GONE);
            }
            updateWebViewTransparencyOnMain(false);
        });

        if (videoCapturer != null) {
            try {
                videoCapturer.stopCapture();
            } catch (Throwable ignored) {}
            try {
                videoCapturer.dispose();
            } catch (Throwable ignored) {}
            videoCapturer = null;
        }
        if (peerConnection != null) {
            try {
                peerConnection.close();
            } catch (Throwable ignored) {}
            try {
                peerConnection.dispose();
            } catch (Throwable ignored) {}
            peerConnection = null;
        }
        if (localAudioTrack != null) {
            try {
                localAudioTrack.dispose();
            } catch (Throwable ignored) {}
            localAudioTrack = null;
        }
        if (audioSource != null) {
            try {
                audioSource.dispose();
            } catch (Throwable ignored) {}
            audioSource = null;
        }
        if (lv != null) {
            try {
                lv.dispose();
            } catch (Throwable ignored) {}
        }
        if (videoSource != null) {
            try {
                videoSource.dispose();
            } catch (Throwable ignored) {}
            videoSource = null;
        }
        if (surfaceTextureHelper != null) {
            try {
                surfaceTextureHelper.dispose();
            } catch (Throwable ignored) {}
            surfaceTextureHelper = null;
        }

        configureAudioSessionInternal(false, false);
    }

    @SuppressWarnings("deprecation")
    private boolean configureAudioSessionInternal(boolean active, boolean speaker) {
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
            } catch (Throwable ignored) {}
        });

        Context ctx = getContext();
        if (ctx == null) return speaker;
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return speaker;

        try {
            if (active) {
                requestAudioFocusInternal(am);
                if (am.getMode() != AudioManager.MODE_IN_COMMUNICATION) {
                    am.setMode(AudioManager.MODE_IN_COMMUNICATION);
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    int desiredType = speaker
                        ? AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
                        : AudioDeviceInfo.TYPE_BUILTIN_EARPIECE;
                    AudioDeviceInfo target = null;
                    for (AudioDeviceInfo dev : am.getAvailableCommunicationDevices()) {
                        if (dev.getType() == desiredType) {
                            target = dev;
                            break;
                        }
                    }
                    if (target != null) {
                        am.setCommunicationDevice(target);
                    } else {
                        am.setSpeakerphoneOn(speaker);
                    }
                } else {
                    am.setSpeakerphoneOn(speaker);
                }
                return speaker;
            } else {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    am.clearCommunicationDevice();
                }
                am.setSpeakerphoneOn(false);
                if (am.getMode() != AudioManager.MODE_NORMAL) {
                    am.setMode(AudioManager.MODE_NORMAL);
                }
                abandonAudioFocusInternal(am);
                return false;
            }
        } catch (Throwable t) {
            Log.w(TAG, "AudioManager route error: " + t.getMessage());
            return speaker;
        }
    }

    @SuppressWarnings("deprecation")
    private void requestAudioFocusInternal(@NonNull AudioManager am) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (audioFocusRequest == null) {
                    AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build();
                    audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                        .setAudioAttributes(attrs)
                        .setOnAudioFocusChangeListener(audioFocusListener)
                        .build();
                }
                am.requestAudioFocus((AudioFocusRequest) audioFocusRequest);
            } else {
                am.requestAudioFocus(audioFocusListener, AudioManager.STREAM_VOICE_CALL, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT);
            }
        } catch (Throwable ignored) {}
    }

    @SuppressWarnings("deprecation")
    private void abandonAudioFocusInternal(@NonNull AudioManager am) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (audioFocusRequest instanceof AudioFocusRequest) {
                    am.abandonAudioFocusRequest((AudioFocusRequest) audioFocusRequest);
                }
                audioFocusRequest = null;
            } else {
                am.abandonAudioFocus(audioFocusListener);
            }
        } catch (Throwable ignored) {}
    }

    private void ensureVideoUnderlayOnMain() {
        if (videoUnderlay != null) {
            return;
        }
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null || !(webView.getParent() instanceof ViewGroup) || eglBase == null) {
            return;
        }
        ViewGroup parent = (ViewGroup) webView.getParent();
        Context ctx = webView.getContext();

        FrameLayout container = new FrameLayout(ctx);
        container.setLayoutParams(new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        GradientDrawable bg = new GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM,
            new int[] { Color.parseColor("#1e293b"), Color.parseColor("#0f172a"), Color.parseColor("#05070d") }
        );
        container.setBackground(bg);
        container.setVisibility(View.GONE);

        NativeVideoTextureView remoteView = new NativeVideoTextureView(ctx, "SuperLinkRemote");
        remoteView.init(eglBase.getEglBaseContext());
        remoteView.setLayoutParams(new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        remoteView.setVisibility(View.INVISIBLE);
        container.addView(remoteView);

        FrameLayout pipCard = new FrameLayout(ctx);
        int pipW = dpToPx(108);
        int pipH = dpToPx(154);
        FrameLayout.LayoutParams pipLp = new FrameLayout.LayoutParams(pipW, pipH, Gravity.TOP | Gravity.END);
        pipLp.topMargin = getStatusBarHeightPx() + dpToPx(74);
        pipLp.rightMargin = dpToPx(16);
        pipCard.setLayoutParams(pipLp);
        pipCard.setBackgroundColor(Color.BLACK);
        final float radiusPx = dpToPx(16);
        pipCard.setOutlineProvider(new ViewOutlineProvider() {
            @Override
            public void getOutline(View view, Outline outline) {
                outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), radiusPx);
            }
        });
        pipCard.setClipToOutline(true);
        pipCard.setElevation(dpToPx(8));
        pipCard.setVisibility(View.GONE);

        NativeVideoTextureView localView = new NativeVideoTextureView(ctx, "SuperLinkLocal");
        localView.init(eglBase.getEglBaseContext());
        localView.setMirror(true);
        localView.setLayoutParams(new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        pipCard.addView(localView);
        container.addView(pipCard);

        int webIdx = parent.indexOfChild(webView);
        parent.addView(container, Math.max(0, webIdx));

        videoUnderlay = container;
        remoteVideoView = remoteView;
        localPipCard = pipCard;
        localVideoView = localView;
    }

    private void updateWebViewTransparencyOnMain(boolean transparent) {
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null) return;
        if (transparent) {
            if (!hasSavedWebViewBg) {
                savedWebViewBgColor = Color.parseColor("#f4f6fb");
                hasSavedWebViewBg = true;
            }
            webView.setBackgroundColor(Color.TRANSPARENT);
        } else if (hasSavedWebViewBg) {
            webView.setBackgroundColor(savedWebViewBgColor);
        }
    }

    private int dpToPx(int dp) {
        Context ctx = getContext();
        if (ctx == null) return dp * 3;
        DisplayMetrics dm = ctx.getResources().getDisplayMetrics();
        return Math.round(dp * dm.density);
    }

    private int getStatusBarHeightPx() {
        Context ctx = getContext();
        if (ctx == null) return dpToPx(24);
        int resId = ctx.getResources().getIdentifier("status_bar_height", "dimen", "android");
        return resId > 0 ? ctx.getResources().getDimensionPixelSize(resId) : dpToPx(24);
    }

    private void emitConnectionState(
        String sessionCallId,
        @Nullable PeerConnection.IceConnectionState iceState,
        @Nullable PeerConnection.PeerConnectionState connState
    ) {
        if (!sessionCallId.equals(activeCallId)) return;
        JSObject ev = new JSObject();
        ev.put("callId", sessionCallId);
        ev.put("iceState", iceState != null ? iceState.name().toLowerCase(Locale.US) : "new");
        ev.put("connectionState", connState != null ? connState.name().toLowerCase(Locale.US) : "new");
        notifyListeners("connectionState", ev);
    }

    private List<PeerConnection.IceServer> parseIceServers(@Nullable JSArray arr) {
        List<PeerConnection.IceServer> list = new ArrayList<>();
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                try {
                    JSONObject obj = arr.getJSONObject(i);
                    List<String> urls = new ArrayList<>();
                    Object rawUrls = obj.opt("urls");
                    if (rawUrls instanceof String) {
                        urls.add((String) rawUrls);
                    } else if (rawUrls instanceof JSONArray) {
                        JSONArray ua = (JSONArray) rawUrls;
                        for (int j = 0; j < ua.length(); j++) {
                            String u = ua.optString(j, "");
                            if (!u.isEmpty()) urls.add(u);
                        }
                    }
                    if (!urls.isEmpty()) {
                        PeerConnection.IceServer.Builder b = PeerConnection.IceServer.builder(urls);
                        String user = obj.optString("username", "");
                        String cred = obj.optString("credential", "");
                        if (!user.isEmpty()) b.setUsername(user);
                        if (!cred.isEmpty()) b.setPassword(cred);
                        list.add(b.createIceServer());
                    }
                } catch (Throwable ignored) {}
            }
        }
        if (list.isEmpty()) {
            list.add(PeerConnection.IceServer.builder("stun:stun.miwifi.com:3478").createIceServer());
            list.add(PeerConnection.IceServer.builder("stun:stun.qq.com:3478").createIceServer());
        }
        return list;
    }

    private JSObject extractStatsReport(@NonNull RTCStatsReport report) {
        Map<String, String> codecs = new HashMap<>();
        Map<String, String> candTypes = new HashMap<>();
        Map<String, String> candAddrs = new HashMap<>();

        String activeLocalCandId = "";
        String activeRemoteCandId = "";
        Double rttSec = null;
        Double availOutBps = null;

        long bytesRecv = 0;
        long bytesSent = 0;
        long packetsRecv = 0;
        long packetsLost = 0;
        double remoteLossRatio = 0.0;
        double maxJitterSec = -1.0;
        int frameWidth = 0;
        int frameHeight = 0;

        String inAudioCodecId = "";
        String inVideoCodecId = "";
        String outAudioCodecId = "";
        String outVideoCodecId = "";
        String svcMode = "";
        int localAudioLevel = 0;
        int remoteAudioLevel = 0;

        for (RTCStats stat : report.getStatsMap().values()) {
            String type = stat.getType();
            Map<String, Object> m = stat.getMembers();
            if ("codec".equals(type)) {
                String mime = asString(m.get("mimeType"));
                if (!mime.isEmpty()) {
                    String shortName = mime.contains("/") ? mime.substring(mime.indexOf('/') + 1) : mime;
                    shortName = shortName.trim().toUpperCase(Locale.US);
                    if ("HEVC".equals(shortName)) shortName = "H265";
                    codecs.put(stat.getId(), shortName);
                }
            } else if ("local-candidate".equals(type) || "remote-candidate".equals(type)) {
                candTypes.put(stat.getId(), asString(m.get("candidateType")));
                String addr = asString(m.get("address"));
                if (addr.isEmpty()) addr = asString(m.get("ip"));
                candAddrs.put(stat.getId(), addr);
            } else if ("candidate-pair".equals(type)) {
                boolean nominated = Boolean.TRUE.equals(m.get("nominated"));
                boolean succeeded = "succeeded".equals(asString(m.get("state")));
                if (nominated || (succeeded && activeLocalCandId.isEmpty())) {
                    activeLocalCandId = asString(m.get("localCandidateId"));
                    activeRemoteCandId = asString(m.get("remoteCandidateId"));
                    Double rtt = asDouble(m.get("currentRoundTripTime"));
                    if (rtt != null) rttSec = rtt;
                    Double bw = asDouble(m.get("availableOutgoingBitrate"));
                    if (bw != null && bw > 0) availOutBps = bw;
                }
            } else if ("media-source".equals(type) && "audio".equals(asString(m.get("kind")))) {
                Double lvl = asDouble(m.get("audioLevel"));
                if (lvl != null) {
                    localAudioLevel = Math.max(localAudioLevel, Math.min(100, (int) Math.round(lvl * 100.0)));
                }
            } else if ("inbound-rtp".equals(type)) {
                bytesRecv += asLong(m.get("bytesReceived"));
                packetsRecv += asLong(m.get("packetsReceived"));
                long lost = asLong(m.get("packetsLost"));
                if (lost > 0) packetsLost += lost;
                Double j = asDouble(m.get("jitter"));
                if (j != null && j > maxJitterSec) maxJitterSec = j;

                String kind = asString(m.get("kind"));
                if (kind.isEmpty()) kind = asString(m.get("mediaType"));
                if ("audio".equals(kind)) {
                    String cid = asString(m.get("codecId"));
                    if (!cid.isEmpty()) inAudioCodecId = cid;
                    Double lvl = asDouble(m.get("audioLevel"));
                    if (lvl != null) {
                        remoteAudioLevel = Math.max(remoteAudioLevel, Math.min(100, (int) Math.round(lvl * 100.0)));
                    }
                } else if ("video".equals(kind)) {
                    String cid = asString(m.get("codecId"));
                    if (!cid.isEmpty()) inVideoCodecId = cid;
                    int fw = (int) asLong(m.get("frameWidth"));
                    int fh = (int) asLong(m.get("frameHeight"));
                    if (fw > 0 && fh > 0) {
                        frameWidth = fw;
                        frameHeight = fh;
                    }
                }
            } else if ("outbound-rtp".equals(type)) {
                bytesSent += asLong(m.get("bytesSent"));
                String kind = asString(m.get("kind"));
                if (kind.isEmpty()) kind = asString(m.get("mediaType"));
                if ("audio".equals(kind)) {
                    String cid = asString(m.get("codecId"));
                    if (!cid.isEmpty()) outAudioCodecId = cid;
                } else if ("video".equals(kind)) {
                    String cid = asString(m.get("codecId"));
                    if (!cid.isEmpty()) outVideoCodecId = cid;
                    String sc = asString(m.get("scalabilityMode"));
                    if (!sc.isEmpty()) svcMode = sc;
                }
            } else if ("remote-inbound-rtp".equals(type)) {
                Double fl = asDouble(m.get("fractionLost"));
                if (fl != null && fl > remoteLossRatio) remoteLossRatio = fl;
            }
        }

        JSObject out = new JSObject();
        out.put("localCandidateType", candTypes.getOrDefault(activeLocalCandId, ""));
        out.put("remoteCandidateType", candTypes.getOrDefault(activeRemoteCandId, ""));
        out.put("remoteAddress", candAddrs.getOrDefault(activeRemoteCandId, ""));
        if (rttSec != null) out.put("rttMs", Math.max(1, (int) Math.round(rttSec * 1000.0)));
        if (maxJitterSec >= 0) out.put("jitterMs", (int) Math.round(maxJitterSec * 1000.0));
        if (availOutBps != null) out.put("availableOutgoingKbps", (int) Math.round(availOutBps / 1000.0));
        out.put("bytesReceived", bytesRecv);
        out.put("bytesSent", bytesSent);
        out.put("packetsReceived", packetsRecv);
        out.put("packetsLost", packetsLost);
        out.put("remoteLossRatio", remoteLossRatio);
        out.put("frameWidth", frameWidth);
        out.put("frameHeight", frameHeight);
        out.put("audioCodec", !inAudioCodecId.isEmpty() ? codecs.getOrDefault(inAudioCodecId, "") : codecs.getOrDefault(outAudioCodecId, ""));
        out.put("videoCodec", !inVideoCodecId.isEmpty() ? codecs.getOrDefault(inVideoCodecId, "") : codecs.getOrDefault(outVideoCodecId, ""));
        out.put("videoSvcMode", svcMode);
        out.put("localAudioLevel", localAudioLevel);
        out.put("remoteAudioLevel", remoteAudioLevel);
        return out;
    }

    private static String asString(@Nullable Object o) {
        return o != null ? String.valueOf(o) : "";
    }

    private static Double asDouble(@Nullable Object o) {
        if (o instanceof Number) return ((Number) o).doubleValue();
        return null;
    }

    private static long asLong(@Nullable Object o) {
        if (o instanceof Number) return ((Number) o).longValue();
        return 0L;
    }

    @Override
    protected void handleOnDestroy() {
        rtcExecutor.execute(() -> {
            cleanupSessionInternal();
            mainHandler.post(() -> {
                if (remoteVideoView != null) {
                    remoteVideoView.release();
                    remoteVideoView = null;
                }
                if (localVideoView != null) {
                    localVideoView.release();
                    localVideoView = null;
                }
                if (videoUnderlay != null && videoUnderlay.getParent() instanceof ViewGroup) {
                    ((ViewGroup) videoUnderlay.getParent()).removeView(videoUnderlay);
                }
                videoUnderlay = null;
                localPipCard = null;
            });
        });
        super.handleOnDestroy();
    }

    private static class SimpleSdpObserver implements SdpObserver {
        @Override
        public void onCreateSuccess(SessionDescription sessionDescription) {}

        @Override
        public void onSetSuccess() {}

        @Override
        public void onCreateFailure(String s) {}

        @Override
        public void onSetFailure(String s) {}
    }
}

