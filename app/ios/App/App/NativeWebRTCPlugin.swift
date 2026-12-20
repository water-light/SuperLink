import Foundation
import UIKit
import AVFoundation
import Capacitor
import WebRTC

/// Native libwebrtc (M137) Capacitor plugin for SuperLink iOS.
/// Uses Apple VoiceProcessingIO hardware AEC/NS/AGC, native RTCAudioSession speaker/earpiece/Bluetooth
/// routing, AVFoundation camera capture, AV1/VP9/H.265/H.264 codecs, Audio RED + Opus FEC/DTX,
/// and Metal (RTCMTLVideoView) GPU rendering underneath the transparent WKWebView.
@objc(NativeWebRTCPlugin)
public final class NativeWebRTCPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NativeWebRTCPlugin"
    public let jsName = "NativeWebRTC"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "createOffer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "createAnswer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setLocalDescription", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setRemoteDescription", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "addIceCandidate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAudioMuted", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setVideoMuted", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setSpeaker", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "switchCamera", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setVideoLayout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "applyQualityProfile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStats", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "endSession", returnType: CAPPluginReturnPromise)
    ]

    private static var sslInitialized = false
    private static let factoryLock = NSLock()
    private static var sharedFactory: RTCPeerConnectionFactory?
    private static var sharedEncoderFactory: RTCDefaultVideoEncoderFactory?

    private let rtcQueue = DispatchQueue(label: "com.superlink.nativewebrtc.queue")

    private var peerConnection: RTCPeerConnection?
    private var localAudioTrack: RTCAudioTrack?
    private var remoteAudioTrack: RTCAudioTrack?
    private var localVideoSource: RTCVideoSource?
    private var localVideoTrack: RTCVideoTrack?
    private var remoteVideoTrack: RTCVideoTrack?
    private var videoCapturer: RTCCameraVideoCapturer?

    private var videoUnderlay: UIView?
    private var underlayGradient: CAGradientLayer?
    private var remoteVideoView: RTCMTLVideoView?
    private var localPipContainer: UIView?
    private var localVideoView: RTCMTLVideoView?
    private var localPipTopConstraint: NSLayoutConstraint?
    private var localPipTrailingConstraint: NSLayoutConstraint?
    private var localPipWidthConstraint: NSLayoutConstraint?
    private var localPipHeightConstraint: NSLayoutConstraint?

    private var activeCallId: String = ""
    private var isVideoCall: Bool = false
    private var isFrontCamera: Bool = true
    private var audioMuted: Bool = false
    private var videoMuted: Bool = false
    private var speakerOn: Bool = true
    private var audioSessionActivated: Bool = false
    private var tracksAttached: Bool = false
    private var videoLayoutVisible: Bool = false
    private var lastReportedRemoteSize: CGSize = .zero

    private func updateWebRTCDefaultAudioConfig(speaker: Bool) {
        let session = RTCAudioSession.sharedInstance()
        session.ignoresPreferredAttributeConfigurationErrors = true
        var options: AVAudioSession.CategoryOptions = [.allowBluetooth]
        if speaker {
            options.insert(.defaultToSpeaker)
        }
        let rtcConfig = RTCAudioSessionConfiguration.webRTC()
        rtcConfig.category = AVAudioSession.Category.playAndRecord.rawValue
        rtcConfig.mode = AVAudioSession.Mode.voiceChat.rawValue
        rtcConfig.categoryOptions = options
    }

    private func ensureFactory() -> RTCPeerConnectionFactory {
        Self.factoryLock.lock()
        defer { Self.factoryLock.unlock() }
        if !Self.sslInitialized {
            _ = RTCInitializeSSL()
            Self.sslInitialized = true
        }
        // Always ensure gWebRTCConfiguration is PlayAndRecord + VoiceChat instead of
        // webrtc-sdk M137's default snapshot of SoloAmbient/Default.
        updateWebRTCDefaultAudioConfig(speaker: true)
        if let existing = Self.sharedFactory {
            return existing
        }
        let enc = RTCDefaultVideoEncoderFactory()
        let dec = RTCDefaultVideoDecoderFactory()
        Self.sharedEncoderFactory = enc
        let factory = RTCPeerConnectionFactory(encoderFactory: enc, decoderFactory: dec)
        Self.sharedFactory = factory
        return factory
    }

    @objc func isAvailable(_ call: CAPPluginCall) {
        rtcQueue.async { [weak self] in
            guard let self = self else { return }
            _ = self.ensureFactory()
            var found = Set<String>()
            if let enc = Self.sharedEncoderFactory {
                for info in enc.supportedCodecs() {
                    var name = info.name.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
                    if name == "HEVC" { name = "H265" }
                    if ["AV1", "VP9", "H265", "H264", "VP8"].contains(name) {
                        found.insert(name)
                    }
                }
            }
            let preferredOrder = ["AV1", "VP9", "H265", "H264", "VP8"]
            var ordered = preferredOrder.filter { found.contains($0) }
            if ordered.isEmpty {
                ordered = ["AV1", "VP9", "H264", "VP8"]
            }
            call.resolve([
                "available": true,
                "engine": "libwebrtc-ios-m137",
                "videoCodecs": ordered,
                "supportsAudioRed": true
            ])
        }
    }

    @objc func startSession(_ call: CAPPluginCall) {
        let callId = call.getString("callId") ?? ""
        let wantVideo = call.getBool("video") ?? false
        let wantSpeaker = call.getBool("speaker") ?? true
        let iceRaw = call.getArray("iceServers") ?? []

        rtcQueue.async { [weak self] in
            guard let self = self else { return }
            self.cleanupSessionInternal()
            let factory = self.ensureFactory()

            self.activeCallId = callId
            self.isVideoCall = wantVideo
            self.isFrontCamera = true
            self.audioMuted = false
            self.videoMuted = false
            self.speakerOn = wantSpeaker
            self.tracksAttached = false
            self.lastReportedRemoteSize = .zero

            self.configureAudioSessionInternal(active: true, speaker: wantSpeaker)

            // 1) Local Audio Track
            let audioConstraints = RTCMediaConstraints(
                mandatoryConstraints: [
                    "googEchoCancellation": "true",
                    "googAutoGainControl": "true",
                    "googNoiseSuppression": "true",
                    "googHighpassFilter": "true"
                ],
                optionalConstraints: nil
            )
            let audioSource = factory.audioSource(with: audioConstraints)
            let audioTrack = factory.audioTrack(with: audioSource, trackId: "ARDAMSa0")
            audioTrack.isEnabled = true
            self.localAudioTrack = audioTrack

            // 2) Local Video Track (AVFoundation Camera)
            var hasVideo = false
            if wantVideo {
                let videoSource = factory.videoSource()
                let capturer = RTCCameraVideoCapturer(delegate: videoSource)
                if self.startCameraCapture(capturer: capturer, position: .front) {
                    let vTrack = factory.videoTrack(with: videoSource, trackId: "ARDAMSv0")
                    vTrack.isEnabled = true
                    self.localVideoSource = videoSource
                    self.videoCapturer = capturer
                    self.localVideoTrack = vTrack
                    self.isFrontCamera = true
                    hasVideo = true
                } else {
                    self.videoMuted = true
                }
            }

            // 3) Create Unified Plan PeerConnection
            let config = RTCConfiguration()
            config.iceServers = self.parseIceServers(iceRaw)
            config.sdpSemantics = .unifiedPlan
            config.bundlePolicy = .maxBundle
            config.rtcpMuxPolicy = .require
            config.continualGatheringPolicy = .gatherContinually
            config.iceCandidatePoolSize = 4

            let pcConstraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
            guard let pc = factory.peerConnection(with: config, constraints: pcConstraints, delegate: self) else {
                self.cleanupSessionInternal()
                call.reject("原生 PeerConnection 创建失败")
                return
            }
            self.peerConnection = pc

            if wantVideo && hasVideo, let lv = self.localVideoTrack {
                DispatchQueue.main.async { [weak self] in
                    guard let self = self else { return }
                    self.ensureVideoUnderlayOnMain()
                    if let localView = self.localVideoView {
                        localView.transform = CGAffineTransform(scaleX: -1, y: 1)
                        lv.add(localView)
                    }
                }
            }

            call.resolve([
                "hasAudio": self.localAudioTrack != nil,
                "hasVideo": hasVideo,
                "facingMode": self.isFrontCamera ? "user" : "environment"
            ])
        }
    }

    private func startCameraCapture(capturer: RTCCameraVideoCapturer, position: AVCaptureDevice.Position) -> Bool {
        let devices = RTCCameraVideoCapturer.captureDevices()
        guard let device = devices.first(where: { $0.position == position }) ?? devices.first else {
            return false
        }
        let formats = RTCCameraVideoCapturer.supportedFormats(for: device)
        let targetWidth: Int32 = 1280
        let targetHeight: Int32 = 720
        var bestFormat: AVCaptureDevice.Format?
        var bestDiff = Int.max

        for fmt in formats {
            let dims = CMVideoFormatDescriptionGetDimensions(fmt.formatDescription)
            let diff = abs(Int(dims.width) - Int(targetWidth)) + abs(Int(dims.height) - Int(targetHeight))
            if diff < bestDiff {
                bestDiff = diff
                bestFormat = fmt
            }
        }
        guard let chosenFormat = bestFormat ?? formats.first else {
            return false
        }
        let maxFps = chosenFormat.videoSupportedFrameRateRanges.map { $0.maxFrameRate }.max() ?? 24.0
        let chosenFps = min(24, max(15, Int(maxFps)))
        capturer.startCapture(with: device, format: chosenFormat, fps: chosenFps)
        return true
    }

    private func attachLocalTracksIfNeeded(isOfferer: Bool) {
        guard let pc = peerConnection, !tracksAttached else { return }
        tracksAttached = true
        let streamIds = ["ARDAMS"]

        if let audio = localAudioTrack {
            _ = pc.add(audio, streamIds: streamIds)
        }
        if let video = localVideoTrack {
            _ = pc.add(video, streamIds: streamIds)
        } else if isOfferer && isVideoCall {
            let initObj = RTCRtpTransceiverInit()
            initObj.direction = .recvOnly
            _ = pc.addTransceiver(of: .video, init: initObj)
        }

        if !isOfferer {
            for t in pc.transceivers {
                if t.sender.track != nil && t.direction == .inactive {
                    var dirErr: NSError?
                    t.setDirection(.sendRecv, error: &dirErr)
                }
            }
        }
    }

    @objc func createOffer(_ call: CAPPluginCall) {
        rtcQueue.async { [weak self] in
            guard let self = self, let pc = self.peerConnection else {
                call.reject("PeerConnection 未初始化")
                return
            }
            self.attachLocalTracksIfNeeded(isOfferer: true)
            let constraints = RTCMediaConstraints(
                mandatoryConstraints: [
                    "OfferToReceiveAudio": "true",
                    "OfferToReceiveVideo": self.isVideoCall ? "true" : "false"
                ],
                optionalConstraints: nil
            )
            pc.offer(for: constraints) { sdp, error in
                if let error = error {
                    call.reject("createOffer 失败: \(error.localizedDescription)")
                    return
                }
                guard let sdp = sdp else {
                    call.reject("createOffer 返回空 SDP")
                    return
                }
                call.resolve(["type": "offer", "sdp": sdp.sdp])
            }
        }
    }

    @objc func createAnswer(_ call: CAPPluginCall) {
        rtcQueue.async { [weak self] in
            guard let self = self, let pc = self.peerConnection else {
                call.reject("PeerConnection 未初始化")
                return
            }
            self.attachLocalTracksIfNeeded(isOfferer: false)
            let constraints = RTCMediaConstraints(
                mandatoryConstraints: [
                    "OfferToReceiveAudio": "true",
                    "OfferToReceiveVideo": self.isVideoCall ? "true" : "false"
                ],
                optionalConstraints: nil
            )
            pc.answer(for: constraints) { sdp, error in
                if let error = error {
                    call.reject("createAnswer 失败: \(error.localizedDescription)")
                    return
                }
                guard let sdp = sdp else {
                    call.reject("createAnswer 返回空 SDP")
                    return
                }
                call.resolve(["type": "answer", "sdp": sdp.sdp])
            }
        }
    }

    @objc func setLocalDescription(_ call: CAPPluginCall) {
        let typeStr = (call.getString("type") ?? "offer").lowercased()
        let sdpStr = call.getString("sdp") ?? ""
        rtcQueue.async { [weak self] in
            guard let self = self, let pc = self.peerConnection else {
                call.reject("PeerConnection 未初始化")
                return
            }
            let sdpType: RTCSdpType = typeStr == "answer" ? .answer : .offer
            let desc = RTCSessionDescription(type: sdpType, sdp: sdpStr)
            pc.setLocalDescription(desc) { error in
                if let error = error {
                    call.reject("setLocalDescription 失败: \(error.localizedDescription)")
                } else {
                    call.resolve(["ok": true])
                }
            }
        }
    }

    @objc func setRemoteDescription(_ call: CAPPluginCall) {
        let typeStr = (call.getString("type") ?? "offer").lowercased()
        let sdpStr = call.getString("sdp") ?? ""
        rtcQueue.async { [weak self] in
            guard let self = self, let pc = self.peerConnection else {
                call.reject("PeerConnection 未初始化")
                return
            }
            let isOffer = typeStr == "offer"
            let sdpType: RTCSdpType = isOffer ? .offer : .answer
            let desc = RTCSessionDescription(type: sdpType, sdp: sdpStr)
            pc.setRemoteDescription(desc) { [weak self] error in
                if let error = error {
                    call.reject("setRemoteDescription 失败: \(error.localizedDescription)")
                    return
                }
                self?.rtcQueue.async {
                    guard let self = self else {
                        call.resolve(["ok": true])
                        return
                    }
                    if isOffer {
                        self.attachLocalTracksIfNeeded(isOfferer: false)
                    }
                    // Belt-and-suspenders: bind any receiver tracks already present on transceivers
                    if let curPc = self.peerConnection {
                        for t in curPc.transceivers {
                            self.handleRemoteTrack(t.receiver.track)
                        }
                    }
                    call.resolve(["ok": true])
                }
            }
        }
    }

    @objc func addIceCandidate(_ call: CAPPluginCall) {
        let candStr = call.getString("candidate") ?? ""
        let sdpMid = call.getString("sdpMid")
        let sdpMLineIndex = Int32(call.getInt("sdpMLineIndex") ?? 0)
        rtcQueue.async { [weak self] in
            guard let pc = self?.peerConnection, !candStr.isEmpty else {
                call.resolve(["ok": false])
                return
            }
            let ice = RTCIceCandidate(sdp: candStr, sdpMLineIndex: sdpMLineIndex, sdpMid: sdpMid)
            pc.add(ice) { error in
                call.resolve(["ok": error == nil])
            }
        }
    }

    @objc func setAudioMuted(_ call: CAPPluginCall) {
        let muted = call.getBool("muted") ?? false
        rtcQueue.async { [weak self] in
            guard let self = self else { return }
            self.audioMuted = muted
            self.localAudioTrack?.isEnabled = !muted
            call.resolve(["ok": true])
        }
    }

    @objc func setVideoMuted(_ call: CAPPluginCall) {
        let muted = call.getBool("muted") ?? false
        rtcQueue.async { [weak self] in
            guard let self = self else { return }
            self.videoMuted = muted
            self.localVideoTrack?.isEnabled = !muted
            DispatchQueue.main.async {
                self.localPipContainer?.isHidden = !(self.videoLayoutVisible && !muted && self.localVideoTrack != nil)
            }
            call.resolve(["ok": true])
        }
    }

    @objc func setSpeaker(_ call: CAPPluginCall) {
        let speaker = call.getBool("speaker") ?? true
        rtcQueue.async { [weak self] in
            guard let self = self else { return }
            self.speakerOn = speaker
            self.applySpeakerRouteOnlyInternal(speaker: speaker)
            call.resolve(["ok": true, "speaker": speaker])
        }
    }

    @objc func switchCamera(_ call: CAPPluginCall) {
        rtcQueue.async { [weak self] in
            guard let self = self, let capturer = self.videoCapturer else {
                call.reject("摄像头未启动")
                return
            }
            let nextFront = !self.isFrontCamera
            let nextPos: AVCaptureDevice.Position = nextFront ? .front : .back
            capturer.stopCapture { [weak self] in
                guard let self = self else { return }
                self.rtcQueue.async {
                    let ok = self.startCameraCapture(capturer: capturer, position: nextPos)
                    if ok {
                        self.isFrontCamera = nextFront
                        DispatchQueue.main.async {
                            self.localVideoView?.transform = nextFront ? CGAffineTransform(scaleX: -1, y: 1) : .identity
                        }
                        call.resolve(["ok": true, "facingMode": nextFront ? "user" : "environment"])
                    } else {
                        call.reject("切换摄像头失败")
                    }
                }
            }
        }
    }

    @objc func setVideoLayout(_ call: CAPPluginCall) {
        let visible = call.getBool("visible") ?? false
        let showRemote = call.getBool("showRemote") ?? false
        let showLocal = call.getBool("showLocal") ?? false
        let topInsetPx = call.getDouble("topInsetPx") ?? 0
        let pipTop = call.getDouble("pipTop") ?? 0
        let pipRight = call.getDouble("pipRight") ?? 0
        let pipWidth = call.getDouble("pipWidth") ?? 0
        let pipHeight = call.getDouble("pipHeight") ?? 0

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.videoLayoutVisible = visible
            if visible {
                self.ensureVideoUnderlayOnMain()
            }
            self.updateWebViewTransparencyOnMain(transparent: visible)
            self.videoUnderlay?.isHidden = !visible
            if let underlay = self.videoUnderlay {
                underlay.layoutIfNeeded()
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                self.underlayGradient?.frame = underlay.bounds
                CATransaction.commit()
            }
            self.remoteVideoView?.isHidden = !(visible && showRemote)
            if visible && showRemote {
                self.remoteVideoView?.isEnabled = true
                self.remoteVideoView?.setNeedsLayout()
            }
            if let topC = self.localPipTopConstraint {
                if pipTop > 0 {
                    topC.constant = CGFloat(pipTop)
                } else {
                    let safeTop = self.bridge?.webView?.window?.safeAreaInsets.top ?? 44
                    let baseTop = topInsetPx > 0 ? CGFloat(topInsetPx) : safeTop
                    topC.constant = baseTop + 72
                }
            }
            if let trailC = self.localPipTrailingConstraint, pipRight > 0 {
                trailC.constant = -CGFloat(pipRight)
            }
            if let wC = self.localPipWidthConstraint, pipWidth >= 60 {
                wC.constant = CGFloat(pipWidth)
            }
            if let hC = self.localPipHeightConstraint, pipHeight >= 80 {
                hC.constant = CGFloat(pipHeight)
            }
            self.localPipContainer?.isHidden = !(visible && showLocal && !self.videoMuted && self.localVideoTrack != nil)
            self.videoUnderlay?.layoutIfNeeded()
            call.resolve(["ok": true])
        }
    }

    @objc func applyQualityProfile(_ call: CAPPluginCall) {
        let maxBitrateBps = call.getInt("maxBitrateBps") ?? 1_200_000
        let maxFramerate = call.getInt("maxFramerate") ?? 24
        let scaleDownBy = call.getDouble("scaleResolutionDownBy") ?? 1.0
        let scalabilityMode = call.getString("scalabilityMode") ?? ""
        let degradation = call.getString("degradationPreference") ?? "balanced"

        rtcQueue.async { [weak self] in
            guard let pc = self?.peerConnection else {
                call.resolve(["ok": false, "svcMode": ""])
                return
            }
            var ok = false
            var appliedSvc = ""
            for sender in pc.senders {
                guard let track = sender.track, track.kind == "video" else {
                    continue
                }
                let params = sender.parameters
                if let enc = params.encodings.first {
                    enc.maxBitrateBps = NSNumber(value: maxBitrateBps)
                    enc.maxFramerate = NSNumber(value: maxFramerate)
                    enc.scaleResolutionDownBy = NSNumber(value: scaleDownBy)
                    if !scalabilityMode.isEmpty {
                        enc.scalabilityMode = scalabilityMode
                        enc.numTemporalLayers = NSNumber(value: 3)
                        appliedSvc = scalabilityMode
                    } else {
                        enc.scalabilityMode = nil
                        enc.numTemporalLayers = nil
                    }
                }
                switch degradation {
                case "maintain-resolution":
                    params.degradationPreference = NSNumber(value: RTCDegradationPreference.maintainResolution.rawValue)
                case "maintain-framerate":
                    params.degradationPreference = NSNumber(value: RTCDegradationPreference.maintainFramerate.rawValue)
                default:
                    params.degradationPreference = NSNumber(value: RTCDegradationPreference.balanced.rawValue)
                }
                sender.parameters = params
                ok = true
            }
            call.resolve(["ok": ok, "svcMode": appliedSvc])
        }
    }

    @objc func getStats(_ call: CAPPluginCall) {
        rtcQueue.async { [weak self] in
            guard let self = self, let pc = self.peerConnection else {
                call.resolve([:])
                return
            }
            pc.statistics { report in
                call.resolve(self.extractStatsReport(report))
            }
        }
    }

    @objc func endSession(_ call: CAPPluginCall) {
        rtcQueue.async { [weak self] in
            self?.cleanupSessionInternal()
            call.resolve(["ok": true])
        }
    }

    private func cleanupSessionInternal() {
        activeCallId = ""
        tracksAttached = false
        lastReportedRemoteSize = .zero

        let lv = localVideoTrack
        localVideoTrack = nil

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.videoLayoutVisible = false
            if let rv = self.remoteVideoTrack, let rView = self.remoteVideoView {
                rv.remove(rView)
            }
            self.remoteVideoTrack = nil
            if let lv = lv, let lView = self.localVideoView {
                lv.remove(lView)
            }
            self.remoteVideoView?.isHidden = true
            self.localPipContainer?.isHidden = true
            self.videoUnderlay?.isHidden = true
            self.updateWebViewTransparencyOnMain(transparent: false)
        }

        if let cap = videoCapturer {
            cap.stopCapture()
            videoCapturer = nil
        }
        if let pc = peerConnection {
            pc.delegate = nil
            pc.close()
            peerConnection = nil
        }
        localAudioTrack = nil
        remoteAudioTrack = nil
        localVideoSource = nil

        configureAudioSessionInternal(active: false, speaker: false)
    }

    private func applyAudioCategoryAndPortLocked(_ session: RTCAudioSession, speaker: Bool) {
        var options: AVAudioSession.CategoryOptions = [.allowBluetooth]
        if speaker {
            options.insert(.defaultToSpeaker)
        }
        do {
            try session.setCategory(.playAndRecord, mode: .voiceChat, options: options)
        } catch {
            // Fallback without Bluetooth HFP option if rejected by current route
            let fallbackOpts: AVAudioSession.CategoryOptions = speaker ? [.defaultToSpeaker] : []
            try? session.setCategory(.playAndRecord, with: fallbackOpts)
            try? session.setMode(.voiceChat)
        }
    }

    private func configureAudioSessionInternal(active: Bool, speaker: Bool) {
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = active
        }
        let session = RTCAudioSession.sharedInstance()
        session.ignoresPreferredAttributeConfigurationErrors = true
        if active {
            updateWebRTCDefaultAudioConfig(speaker: speaker)
        }

        session.lockForConfiguration()
        defer { session.unlockForConfiguration() }

        if active {
            applyAudioCategoryAndPortLocked(session, speaker: speaker)
            if !audioSessionActivated {
                if (try? session.setActive(true)) != nil {
                    audioSessionActivated = true
                }
            }
            try? session.overrideOutputAudioPort(speaker ? .speaker : .none)
        } else {
            try? session.overrideOutputAudioPort(.none)
            if audioSessionActivated {
                try? session.setActive(false)
                audioSessionActivated = false
            }
        }
    }

    private func applySpeakerRouteOnlyInternal(speaker: Bool) {
        guard !activeCallId.isEmpty else { return }
        updateWebRTCDefaultAudioConfig(speaker: speaker)
        let session = RTCAudioSession.sharedInstance()
        session.lockForConfiguration()
        defer { session.unlockForConfiguration() }
        applyAudioCategoryAndPortLocked(session, speaker: speaker)
        try? session.overrideOutputAudioPort(speaker ? .speaker : .none)
    }

    private func scheduleSpeakerRouteReassert() {
        let cid = activeCallId
        guard !cid.isEmpty else { return }
        rtcQueue.async { [weak self] in
            guard let self = self, self.activeCallId == cid else { return }
            self.applySpeakerRouteOnlyInternal(speaker: self.speakerOn)
        }
        rtcQueue.asyncAfter(deadline: .now() + 0.4) { [weak self] in
            guard let self = self, self.activeCallId == cid else { return }
            self.applySpeakerRouteOnlyInternal(speaker: self.speakerOn)
        }
    }

    private func ensureVideoUnderlayOnMain() {
        if videoUnderlay != nil { return }
        guard let webView = bridge?.webView, let hostView = webView.superview else { return }

        let container = UIView(frame: hostView.bounds)
        container.translatesAutoresizingMaskIntoConstraints = false
        container.clipsToBounds = true
        container.isUserInteractionEnabled = false
        container.backgroundColor = UIColor(red: 15.0 / 255.0, green: 23.0 / 255.0, blue: 42.0 / 255.0, alpha: 1.0)
        container.isHidden = true

        let grad = CAGradientLayer()
        grad.colors = [
            UIColor(red: 30.0 / 255.0, green: 41.0 / 255.0, blue: 59.0 / 255.0, alpha: 1.0).cgColor,
            UIColor(red: 15.0 / 255.0, green: 23.0 / 255.0, blue: 42.0 / 255.0, alpha: 1.0).cgColor,
            UIColor(red: 5.0 / 255.0, green: 7.0 / 255.0, blue: 13.0 / 255.0, alpha: 1.0).cgColor
        ]
        grad.frame = hostView.bounds
        container.layer.insertSublayer(grad, at: 0)
        underlayGradient = grad

        let rView = RTCMTLVideoView(frame: hostView.bounds)
        rView.translatesAutoresizingMaskIntoConstraints = false
        rView.clipsToBounds = true
        rView.videoContentMode = .scaleAspectFill
        rView.delegate = self
        rView.isHidden = true
        container.addSubview(rView)
        NSLayoutConstraint.activate([
            rView.topAnchor.constraint(equalTo: container.topAnchor),
            rView.bottomAnchor.constraint(equalTo: container.bottomAnchor),
            rView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            rView.trailingAnchor.constraint(equalTo: container.trailingAnchor)
        ])

        let pipBox = UIView()
        pipBox.translatesAutoresizingMaskIntoConstraints = false
        pipBox.clipsToBounds = true
        pipBox.isUserInteractionEnabled = false
        pipBox.backgroundColor = .black
        pipBox.layer.cornerRadius = 16
        pipBox.layer.masksToBounds = true
        pipBox.layer.borderWidth = 1
        pipBox.layer.borderColor = UIColor.white.withAlphaComponent(0.28).cgColor
        pipBox.isHidden = true
        container.addSubview(pipBox)

        let safeTop = webView.window?.safeAreaInsets.top ?? (hostView.safeAreaInsets.top > 0 ? hostView.safeAreaInsets.top : 44)
        let topConstraint = pipBox.topAnchor.constraint(equalTo: container.topAnchor, constant: safeTop + 72)
        let trailingConstraint = pipBox.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -16)
        let widthConstraint = pipBox.widthAnchor.constraint(equalToConstant: 104)
        let heightConstraint = pipBox.heightAnchor.constraint(equalToConstant: 148)
        NSLayoutConstraint.activate([
            topConstraint,
            trailingConstraint,
            widthConstraint,
            heightConstraint
        ])
        localPipTopConstraint = topConstraint
        localPipTrailingConstraint = trailingConstraint
        localPipWidthConstraint = widthConstraint
        localPipHeightConstraint = heightConstraint

        let lView = RTCMTLVideoView(frame: .zero)
        lView.translatesAutoresizingMaskIntoConstraints = false
        lView.clipsToBounds = true
        lView.videoContentMode = .scaleAspectFill
        lView.transform = CGAffineTransform(scaleX: -1, y: 1)
        pipBox.addSubview(lView)
        NSLayoutConstraint.activate([
            lView.topAnchor.constraint(equalTo: pipBox.topAnchor),
            lView.bottomAnchor.constraint(equalTo: pipBox.bottomAnchor),
            lView.leadingAnchor.constraint(equalTo: pipBox.leadingAnchor),
            lView.trailingAnchor.constraint(equalTo: pipBox.trailingAnchor)
        ])

        hostView.insertSubview(container, belowSubview: webView)
        NSLayoutConstraint.activate([
            container.topAnchor.constraint(equalTo: hostView.topAnchor),
            container.bottomAnchor.constraint(equalTo: hostView.bottomAnchor),
            container.leadingAnchor.constraint(equalTo: hostView.leadingAnchor),
            container.trailingAnchor.constraint(equalTo: hostView.trailingAnchor)
        ])
        hostView.layoutIfNeeded()
        grad.frame = container.bounds

        videoUnderlay = container
        remoteVideoView = rView
        localPipContainer = pipBox
        localVideoView = lView
    }

    private func updateWebViewTransparencyOnMain(transparent: Bool) {
        guard let webView = bridge?.webView else { return }
        if transparent {
            webView.isOpaque = false
            webView.backgroundColor = .clear
            webView.scrollView.backgroundColor = .clear
        } else {
            let bg = SuperLinkBridgeViewController.adaptiveBackgroundColor
            webView.isOpaque = true
            webView.backgroundColor = bg
            webView.scrollView.backgroundColor = bg
        }
    }

    private func parseIceServers(_ raw: [Any]) -> [RTCIceServer] {
        var result: [RTCIceServer] = []
        for item in raw {
            guard let dict = item as? [String: Any] else { continue }
            var urls: [String] = []
            if let s = dict["urls"] as? String, !s.isEmpty {
                urls.append(s)
            } else if let arr = dict["urls"] as? [String] {
                urls.append(contentsOf: arr.filter { !$0.isEmpty })
            }
            guard !urls.isEmpty else { continue }
            let username = dict["username"] as? String
            let credential = dict["credential"] as? String
            result.append(RTCIceServer(urlStrings: urls, username: username, credential: credential))
        }
        if result.isEmpty {
            result.append(RTCIceServer(urlStrings: ["stun:stun.miwifi.com:3478", "stun:stun.qq.com:3478"]))
        }
        return result
    }

    private func extractStatsReport(_ report: RTCStatisticsReport) -> [String: Any] {
        var codecs: [String: String] = [:]
        var candTypes: [String: String] = [:]
        var candAddrs: [String: String] = [:]

        var activeLocalCandId = ""
        var activeRemoteCandId = ""
        var rttSec: Double?
        var availOutBps: Double?

        var bytesRecv: Int64 = 0
        var bytesSent: Int64 = 0
        var packetsRecv: Int64 = 0
        var packetsLost: Int64 = 0
        var remoteLossRatio: Double = 0
        var maxJitterSec: Double = -1
        var frameWidth: Int = 0
        var frameHeight: Int = 0

        var inAudioCodecId = ""
        var inVideoCodecId = ""
        var outAudioCodecId = ""
        var outVideoCodecId = ""
        var svcMode = ""
        var localAudioLevel = 0
        var remoteAudioLevel = 0

        for (_, stat) in report.statistics {
            let type = stat.type
            let v = stat.values
            if type == "codec" {
                if let mime = v["mimeType"] as? String, !mime.isEmpty {
                    let shortRaw = mime.contains("/") ? String(mime.split(separator: "/").last ?? "") : mime
                    var shortName = shortRaw.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
                    if shortName == "HEVC" { shortName = "H265" }
                    codecs[stat.id] = shortName
                }
            } else if type == "local-candidate" || type == "remote-candidate" {
                candTypes[stat.id] = (v["candidateType"] as? String) ?? ""
                let addr = (v["address"] as? String) ?? (v["ip"] as? String) ?? ""
                candAddrs[stat.id] = addr
            } else if type == "candidate-pair" {
                let nominated = (v["nominated"] as? NSNumber)?.boolValue ?? false
                let succeeded = (v["state"] as? String) == "succeeded"
                if nominated || (succeeded && activeLocalCandId.isEmpty) {
                    activeLocalCandId = (v["localCandidateId"] as? String) ?? ""
                    activeRemoteCandId = (v["remoteCandidateId"] as? String) ?? ""
                    if let r = (v["currentRoundTripTime"] as? NSNumber)?.doubleValue { rttSec = r }
                    if let bw = (v["availableOutgoingBitrate"] as? NSNumber)?.doubleValue, bw > 0 { availOutBps = bw }
                }
            } else if type == "media-source", (v["kind"] as? String) == "audio" {
                if let lvl = (v["audioLevel"] as? NSNumber)?.doubleValue {
                    localAudioLevel = max(localAudioLevel, min(100, Int((lvl * 100.0).rounded())))
                }
            } else if type == "inbound-rtp" {
                bytesRecv += (v["bytesReceived"] as? NSNumber)?.int64Value ?? 0
                packetsRecv += (v["packetsReceived"] as? NSNumber)?.int64Value ?? 0
                let lost = (v["packetsLost"] as? NSNumber)?.int64Value ?? 0
                if lost > 0 { packetsLost += lost }
                if let j = (v["jitter"] as? NSNumber)?.doubleValue, j > maxJitterSec { maxJitterSec = j }

                let kind = (v["kind"] as? String) ?? (v["mediaType"] as? String) ?? ""
                if kind == "audio" {
                    if let cid = v["codecId"] as? String { inAudioCodecId = cid }
                    if let lvl = (v["audioLevel"] as? NSNumber)?.doubleValue {
                        remoteAudioLevel = max(remoteAudioLevel, min(100, Int((lvl * 100.0).rounded())))
                    }
                } else if kind == "video" {
                    if let cid = v["codecId"] as? String { inVideoCodecId = cid }
                    let fw = (v["frameWidth"] as? NSNumber)?.intValue ?? 0
                    let fh = (v["frameHeight"] as? NSNumber)?.intValue ?? 0
                    if fw > 0 && fh > 0 {
                        frameWidth = fw
                        frameHeight = fh
                    }
                }
            } else if type == "outbound-rtp" {
                bytesSent += (v["bytesSent"] as? NSNumber)?.int64Value ?? 0
                let kind = (v["kind"] as? String) ?? (v["mediaType"] as? String) ?? ""
                if kind == "audio" {
                    if let cid = v["codecId"] as? String { outAudioCodecId = cid }
                } else if kind == "video" {
                    if let cid = v["codecId"] as? String { outVideoCodecId = cid }
                    if let sc = v["scalabilityMode"] as? String, !sc.isEmpty { svcMode = sc }
                }
            } else if type == "remote-inbound-rtp" {
                if let fl = (v["fractionLost"] as? NSNumber)?.doubleValue, fl > remoteLossRatio {
                    remoteLossRatio = fl
                }
            }
        }

        var out: [String: Any] = [
            "localCandidateType": candTypes[activeLocalCandId] ?? "",
            "remoteCandidateType": candTypes[activeRemoteCandId] ?? "",
            "remoteAddress": candAddrs[activeRemoteCandId] ?? "",
            "bytesReceived": bytesRecv,
            "bytesSent": bytesSent,
            "packetsReceived": packetsRecv,
            "packetsLost": packetsLost,
            "remoteLossRatio": remoteLossRatio,
            "frameWidth": frameWidth,
            "frameHeight": frameHeight,
            "audioCodec": !inAudioCodecId.isEmpty ? (codecs[inAudioCodecId] ?? "") : (codecs[outAudioCodecId] ?? ""),
            "videoCodec": !inVideoCodecId.isEmpty ? (codecs[inVideoCodecId] ?? "") : (codecs[outVideoCodecId] ?? ""),
            "videoSvcMode": svcMode,
            "localAudioLevel": localAudioLevel,
            "remoteAudioLevel": remoteAudioLevel
        ]
        if let rttSec = rttSec { out["rttMs"] = max(1, Int((rttSec * 1000.0).rounded())) }
        if maxJitterSec >= 0 { out["jitterMs"] = Int((maxJitterSec * 1000.0).rounded()) }
        if let availOutBps = availOutBps { out["availableOutgoingKbps"] = Int((availOutBps / 1000.0).rounded()) }
        return out
    }

    private func iceStateName(_ state: RTCIceConnectionState) -> String {
        switch state {
        case .new: return "new"
        case .checking: return "checking"
        case .connected: return "connected"
        case .completed: return "completed"
        case .failed: return "failed"
        case .disconnected: return "disconnected"
        case .closed: return "closed"
        default: return "new"
        }
    }

    private func connStateName(_ state: RTCPeerConnectionState) -> String {
        switch state {
        case .new: return "new"
        case .connecting: return "connecting"
        case .connected: return "connected"
        case .disconnected: return "disconnected"
        case .failed: return "failed"
        case .closed: return "closed"
        @unknown default: return "new"
        }
    }
}

// MARK: - RTCPeerConnectionDelegate & RTCVideoViewDelegate

extension NativeWebRTCPlugin: RTCPeerConnectionDelegate, RTCVideoViewDelegate {
    public func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}

    public func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {}

    public func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}

    public func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}

    public func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {
        let cid = activeCallId
        guard !cid.isEmpty else { return }
        if newState == .connected || newState == .completed {
            scheduleSpeakerRouteReassert()
        }
        notifyListeners("connectionState", data: [
            "callId": cid,
            "iceState": iceStateName(newState),
            "connectionState": connStateName(peerConnection.connectionState)
        ])
    }

    public func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCPeerConnectionState) {
        let cid = activeCallId
        guard !cid.isEmpty else { return }
        if newState == .connected {
            scheduleSpeakerRouteReassert()
        }
        notifyListeners("connectionState", data: [
            "callId": cid,
            "iceState": iceStateName(peerConnection.iceConnectionState),
            "connectionState": connStateName(newState)
        ])
    }

    public func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {}

    public func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {
        let cid = activeCallId
        guard !cid.isEmpty else { return }
        notifyListeners("iceCandidate", data: [
            "callId": cid,
            "candidate": candidate.sdp,
            "sdpMid": candidate.sdpMid ?? "",
            "sdpMLineIndex": Int(candidate.sdpMLineIndex)
        ])
    }

    public func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}

    public func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {}

    private func handleRemoteTrack(_ track: RTCMediaStreamTrack?) {
        if let audio = track as? RTCAudioTrack {
            audio.isEnabled = true
            audio.source.volume = 1.0
            remoteAudioTrack = audio
            scheduleSpeakerRouteReassert()
        } else if let video = track as? RTCVideoTrack {
            // CRITICAL: RTCRtpReceiver.track returns a brand-new ObjC RTCVideoTrack wrapper on every
            // call, and RTCVideoTrack.dealloc calls RemoveSink() for all attached renderers!
            // Therefore we MUST manage remoteVideoTrack strictly on the main thread and NEVER replace
            // an already-bound wrapper with a duplicate wrapper for the same trackId.
            DispatchQueue.main.async { [weak self] in
                guard let self = self, !self.activeCallId.isEmpty else { return }
                if let existing = self.remoteVideoTrack, existing.trackId == video.trackId {
                    existing.isEnabled = true
                    return
                }
                if let old = self.remoteVideoTrack, let rView = self.remoteVideoView {
                    old.remove(rView)
                }
                video.isEnabled = true
                self.remoteVideoTrack = video
                self.ensureVideoUnderlayOnMain()
                if let rView = self.remoteVideoView {
                    rView.isEnabled = true
                    video.add(rView)
                }
            }
        }
    }

    public func peerConnection(_ peerConnection: RTCPeerConnection, didStartReceivingOn transceiver: RTCRtpTransceiver) {
        handleRemoteTrack(transceiver.receiver.track)
    }

    public func peerConnection(_ peerConnection: RTCPeerConnection, didAdd rtpReceiver: RTCRtpReceiver, streams mediaStreams: [RTCMediaStream]) {
        handleRemoteTrack(rtpReceiver.track)
    }

    public func videoView(_ videoView: RTCVideoRenderer, didChangeVideoSize size: CGSize) {
        guard size.width > 0 && size.height > 0, !activeCallId.isEmpty else { return }
        if videoLayoutVisible {
            remoteVideoView?.isHidden = false
            remoteVideoView?.isEnabled = true
        }
        if size == lastReportedRemoteSize { return }
        lastReportedRemoteSize = size
        notifyListeners("remoteVideoState", data: [
            "callId": activeCallId,
            "hasVideo": true,
            "width": Int(size.width),
            "height": Int(size.height)
        ])
    }
}
