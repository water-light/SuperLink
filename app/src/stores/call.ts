import { computed, ref, shallowRef } from 'vue'
import { Capacitor } from '@capacitor/core'
import { defineStore } from 'pinia'
import { Sharelib, type QUICChatReceivedEvent } from '@/plugins/sharelib'
import { NativeWebRTC } from '@/plugins/nativeWebrtc'
import type { PeerDevice } from '@/types/superlink'
import { formatHostPort, useDeviceStore } from '@/stores/device'
import { useChatStore } from '@/stores/chat'
import { useUiStore } from '@/stores/ui'
import {
  AdaptiveQualityController,
  applySenderQualityProfile,
  QUALITY_PROFILES,
  type QualityMode,
  type QualityTier,
} from '@/utils/callAdaptive'
import {
  applyCodecPreferences,
  detectDeviceCodecCapabilities,
  enhanceSdpForWeakNetwork,
  inspectNegotiatedProtection,
  isHighEfficiencyVideoCodec,
  normalizeCodecShortName,
  supportsSvcForCodec,
  type CodecStrategy,
  type DeviceCodecCapabilities,
} from '@/utils/callCodecs'
import {
  playCallConnectedCue,
  playCallEndedCue,
  startIncomingRingtone,
  startOutgoingRingback,
  stopCallTone,
} from '@/utils/callSound'

export type CallMediaType = 'audio' | 'video'
export type CallPhase = 'idle' | 'outgoing' | 'incoming' | 'connecting' | 'connected' | 'ended'
export type CallPathType = 'lan' | 'ipv6' | 'stun' | 'relay' | 'unknown'

export interface CallSignalPayload {
  kind:
    | 'invite'
    | 'ringing'
    | 'accept'
    | 'reject'
    | 'busy'
    | 'hangup'
    | 'offer'
    | 'answer'
    | 'ice'
    | 'media_state'
  callId: string
  mediaType?: CallMediaType
  sdp?: RTCSessionDescriptionInit
  candidate?: RTCIceCandidateInit
  reason?: string
  audioMuted?: boolean
  videoMuted?: boolean
}

export interface CallNetworkStats {
  pathType: CallPathType
  pathLabel: string
  rttMs: number | null
  packetLossPct: number
  jitterMs: number | null
  resolution: string
  bitrateKbps: number | null
  txBitrateKbps: number | null
  localAudioLevel: number
  remoteAudioLevel: number
  audioCodec: string
  videoCodec: string
  videoSvcMode: string
  audioRedEnabled: boolean
  audioFecEnabled: boolean
  audioDtxEnabled: boolean
  videoFecEnabled: boolean
  qualityTier: QualityTier
  qualityLabel: string
}

export interface CustomRelayConfig {
  enabled: boolean
  urls: string
  username: string
  credential: string
}

const RELAY_STORAGE_KEY = 'superlink-app:rtc-relay:v1'
const CODEC_STRATEGY_STORAGE_KEY = 'superlink-app:rtc-codec-strategy:v1'

function loadCodecStrategy(): CodecStrategy {
  try {
    const raw = localStorage.getItem(CODEC_STRATEGY_STORAGE_KEY)
    if (raw === 'power_save' || raw === 'weak_net') return raw
  } catch {
    // ignore
  }
  return 'weak_net'
}

const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.miwifi.com:3478' },
  { urls: 'stun:stun.qq.com:3478' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
]

function loadRelayConfig(): CustomRelayConfig {
  try {
    const raw = localStorage.getItem(RELAY_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CustomRelayConfig>
      return {
        enabled: Boolean(parsed.enabled),
        urls: String(parsed.urls || ''),
        username: String(parsed.username || ''),
        credential: String(parsed.credential || ''),
      }
    }
  } catch {
    // ignore
  }
  return { enabled: false, urls: '', username: '', credential: '' }
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const mm = String(Math.floor(s / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

function isIPv6Address(ip?: string): boolean {
  return Boolean(ip && ip.includes(':') && !ip.startsWith('fe80:'))
}

function classifyCandidatePath(localType?: string, remoteType?: string, remoteAddr?: string): {
  pathType: CallPathType
  pathLabel: string
} {
  if (localType === 'relay' || remoteType === 'relay') {
    return { pathType: 'relay', pathLabel: '中继转发' }
  }
  if (localType === 'srflx' || remoteType === 'srflx' || localType === 'prflx' || remoteType === 'prflx') {
    return { pathType: 'stun', pathLabel: 'P2P 穿透' }
  }
  if (localType === 'host' && remoteType === 'host') {
    if (isIPv6Address(remoteAddr)) {
      return { pathType: 'ipv6', pathLabel: 'IPv6 直连' }
    }
    return { pathType: 'lan', pathLabel: '局域网直连' }
  }
  return { pathType: 'unknown', pathLabel: 'P2P 直连' }
}

function emptyCallStats(): CallNetworkStats {
  return {
    pathType: 'unknown',
    pathLabel: '准备连接',
    rttMs: null,
    packetLossPct: 0,
    jitterMs: null,
    resolution: '',
    bitrateKbps: null,
    txBitrateKbps: null,
    localAudioLevel: 0,
    remoteAudioLevel: 0,
    audioCodec: '',
    videoCodec: '',
    videoSvcMode: '',
    audioRedEnabled: false,
    audioFecEnabled: false,
    audioDtxEnabled: false,
    videoFecEnabled: false,
    qualityTier: 'high',
    qualityLabel: QUALITY_PROFILES.high.shortLabel,
  }
}

export const useCallStore = defineStore('call', () => {
  const deviceStore = useDeviceStore()
  const chatStore = useChatStore()
  const uiStore = useUiStore()

  const phase = ref<CallPhase>('idle')
  const callId = ref<string>('')
  const mediaType = ref<CallMediaType>('audio')
  const direction = ref<'outgoing' | 'incoming'>('outgoing')
  const activePeer = ref<PeerDevice | null>(null)
  const statusText = ref<string>('')
  const minimized = ref<boolean>(false)

  const audioMuted = ref<boolean>(false)
  const videoMuted = ref<boolean>(false)
  const speakerOn = ref<boolean>(false)
  const facingMode = ref<'user' | 'environment'>('user')
  const remoteAudioMuted = ref<boolean>(false)
  const remoteVideoMuted = ref<boolean>(false)
  const durationSeconds = ref<number>(0)

  const localStream = shallowRef<MediaStream | null>(null)
  const remoteStream = shallowRef<MediaStream | null>(null)
  const usingNativeEngine = ref<boolean>(false)
  const nativeEngineLabel = ref<string>('')
  const nativeHasLocalVideo = ref<boolean>(false)
  const nativeHasRemoteVideo = ref<boolean>(false)
  const stats = ref<CallNetworkStats>(emptyCallStats())
  const qualityMode = ref<QualityMode>('auto')
  const codecStrategy = ref<CodecStrategy>(loadCodecStrategy())
  const deviceCodecs = ref<DeviceCodecCapabilities>(detectDeviceCodecCapabilities())
  const relayConfig = ref<CustomRelayConfig>(loadRelayConfig())

  const adaptiveCtrl = new AdaptiveQualityController()
  let pc: RTCPeerConnection | null = null
  let nativeListenersBound = false
  let nativeProbePromise: Promise<boolean> | null = null
  let nativeRemoteDescSet = false
  let activeNegotiatedSdp = ''
  let pendingIce: RTCIceCandidateInit[] = []
  let ringTimeout: ReturnType<typeof setTimeout> | null = null
  let connectTimeout: ReturnType<typeof setTimeout> | null = null
  let endedResetTimer: ReturnType<typeof setTimeout> | null = null
  let durationTimer: ReturnType<typeof setInterval> | null = null
  let statsTimer: ReturnType<typeof setInterval> | null = null
  let lastBytesReceived = 0
  let lastBytesSent = 0
  let lastPacketsRecv = 0
  let lastPacketsLost = 0
  let lastStatsTs = 0
  let hasConnected = false
  let initialProfileApplied = false
  let appliedSvcMode = ''
  let lastAppliedVideoCodec = ''

  const isInCall = computed(() => phase.value !== 'idle' && phase.value !== 'ended')
  const formattedDuration = computed(() => formatDuration(durationSeconds.value))

  async function ensureNativeEngineReady(): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) {
      usingNativeEngine.value = false
      return false
    }
    if (nativeProbePromise) {
      return nativeProbePromise
    }
    nativeProbePromise = (async () => {
      try {
        const res = await NativeWebRTC.isAvailable()
        if (res?.available) {
          usingNativeEngine.value = true
          nativeEngineLabel.value = res.engine || 'libwebrtc-m137'
          const vCodecs = Array.isArray(res.videoCodecs) && res.videoCodecs.length > 0
            ? res.videoCodecs
            : ['AV1', 'VP9', 'H264', 'VP8']
          deviceCodecs.value = {
            videoCodecs: vCodecs,
            supportsAv1: vCodecs.includes('AV1'),
            supportsVp9: vCodecs.includes('VP9'),
            supportsH265: vCodecs.includes('H265'),
            supportsH264: vCodecs.includes('H264'),
            supportsAudioRed: res.supportsAudioRed !== false,
            supportsVideoFec: true,
          }
          if (!nativeListenersBound) {
            nativeListenersBound = true
            void NativeWebRTC.addListener('iceCandidate', (ev) => {
              if (!ev || ev.callId !== callId.value || !activePeer.value) return
              void sendSignal(activePeer.value, {
                kind: 'ice',
                callId: ev.callId,
                candidate: {
                  candidate: ev.candidate,
                  sdpMid: ev.sdpMid,
                  sdpMLineIndex: ev.sdpMLineIndex,
                },
              })
            })
            void NativeWebRTC.addListener('connectionState', (ev) => {
              if (!ev || ev.callId !== callId.value) return
              const ice = (ev.iceState || '').toLowerCase()
              const st = (ev.connectionState || '').toLowerCase()
              if (ice === 'connected' || ice === 'completed' || st === 'connected') {
                startConnectedTimers()
              } else if (ice === 'failed' || st === 'failed') {
                finalizeCall(
                  'P2P 媒体通道建立失败（需中继服务器）',
                  `${mediaType.value === 'video' ? '📹 视频通话' : '📞 语音通话'} · 网络未打通`,
                )
                uiStore.showToast('当前双端 NAT 无法直连，后续可配置中继服务器穿透', 3500)
              } else if (ice === 'disconnected' && hasConnected) {
                statusText.value = '网络波动，正在重连…'
              } else if (ice === 'closed' && hasConnected) {
                finalizeCall(
                  '通话已结束',
                  `${mediaType.value === 'video' ? '📹 视频通话' : '📞 语音通话'} ${formatDuration(durationSeconds.value)}`,
                )
              }
            })
            void NativeWebRTC.addListener('remoteVideoState', (ev) => {
              if (!ev || ev.callId !== callId.value) return
              nativeHasRemoteVideo.value = Boolean(ev.hasVideo)
              if (ev.width > 0 && ev.height > 0) {
                stats.value = { ...stats.value, resolution: `${ev.width}×${ev.height}` }
              }
            })
          }
          return true
        }
      } catch {
        // Fallback to WebView WebRTC
      }
      usingNativeEngine.value = false
      return false
    })()
    return nativeProbePromise
  }

  // Probe native libwebrtc capability lazily on startup so deviceCodecs UI reflects M137 immediately
  if (Capacitor.isNativePlatform()) {
    void ensureNativeEngineReady()
  }

  function saveRelayConfig(next: CustomRelayConfig) {
    relayConfig.value = { ...next }
    try {
      localStorage.setItem(RELAY_STORAGE_KEY, JSON.stringify(relayConfig.value))
    } catch {
      // ignore
    }
  }

  function buildIceServers(): RTCIceServer[] {
    const servers: RTCIceServer[] = [...DEFAULT_STUN_SERVERS]
    const rc = relayConfig.value
    if (rc.enabled && rc.urls.trim()) {
      const urls = rc.urls
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      if (urls.length > 0) {
        const entry: RTCIceServer = { urls }
        if (rc.username.trim()) entry.username = rc.username.trim()
        if (rc.credential.trim()) entry.credential = rc.credential.trim()
        servers.push(entry)
      }
    }
    return servers
  }

  async function sendSignal(peer: PeerDevice, signal: CallSignalPayload): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) {
      return false
    }
    const local = deviceStore.localDevice
    try {
      await Sharelib.quicSendChat({
        addr: formatHostPort(peer.ip, peer.port),
        msgId: `sig_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        senderId: local.id,
        senderName: local.name,
        senderPlatform: local.platform,
        content: JSON.stringify(signal),
        contentType: 'call_signal',
      })
      return true
    } catch {
      return false
    }
  }

  async function applyNativeAudioRoute(active: boolean, speaker: boolean) {
    if (!Capacitor.isNativePlatform()) return
    try {
      await Sharelib.setCallAudioRoute({ active, speaker })
    } catch {
      // ignore
    }
  }

  async function acquireLocalMedia(wantVideo: boolean): Promise<MediaStream> {
    if (Capacitor.isNativePlatform()) {
      const perm = await Sharelib.ensureMediaPermissions({ video: wantVideo })
      if (!perm.audio) {
        throw new Error('未获得麦克风权限，请在系统设置中允许 SuperLink 使用麦克风')
      }
      if (wantVideo && !perm.video) {
        uiStore.showToast('未获得相机权限，本端将仅发送语音并接收对方画面')
        wantVideo = false
        videoMuted.value = true
      }
    }

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      throw new Error('当前环境不支持 WebRTC 媒体采集')
    }

    const audioConstraints: MediaTrackConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    }

    if (wantVideo) {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: audioConstraints,
          video: {
            facingMode: facingMode.value,
            width: { ideal: 960, max: 1280 },
            height: { ideal: 540, max: 720 },
            frameRate: { ideal: 24, max: 30 },
          },
        })
      } catch {
        try {
          return await navigator.mediaDevices.getUserMedia({
            audio: audioConstraints,
            video: true,
          })
        } catch {
          uiStore.showToast('本机相机打开失败，将仅发送语音并接收对方画面')
          videoMuted.value = true
        }
      }
    }

    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      })
    } catch {
      return await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false,
      })
    }
  }

  function clearTimers() {
    if (ringTimeout) {
      clearTimeout(ringTimeout)
      ringTimeout = null
    }
    if (connectTimeout) {
      clearTimeout(connectTimeout)
      connectTimeout = null
    }
    if (endedResetTimer) {
      clearTimeout(endedResetTimer)
      endedResetTimer = null
    }
    if (durationTimer) {
      clearInterval(durationTimer)
      durationTimer = null
    }
    if (statsTimer) {
      clearInterval(statsTimer)
      statsTimer = null
    }
  }

  function stopMediaAndPeerConnection() {
    if (usingNativeEngine.value) {
      void NativeWebRTC.endSession().catch(() => {})
    }
    if (pc) {
      try {
        pc.onicecandidate = null
        pc.ontrack = null
        pc.oniceconnectionstatechange = null
        pc.onconnectionstatechange = null
        pc.close()
      } catch {
        // ignore
      }
      pc = null
    }
    if (localStream.value) {
      localStream.value.getTracks().forEach((t) => {
        try {
          t.stop()
        } catch {
          // ignore
        }
      })
      localStream.value = null
    }
    remoteStream.value = null
    nativeHasLocalVideo.value = false
    nativeHasRemoteVideo.value = false
    nativeRemoteDescSet = false
    activeNegotiatedSdp = ''
    pendingIce = []
    lastBytesReceived = 0
    lastBytesSent = 0
    lastPacketsRecv = 0
    lastPacketsLost = 0
    lastStatsTs = 0
    initialProfileApplied = false
    appliedSvcMode = ''
    lastAppliedVideoCodec = ''
    adaptiveCtrl.reset('high')
  }

  function recordCallHistory(summary: string) {
    const peer = activePeer.value
    if (!peer) return
    chatStore.appendCallRecord(peer, direction.value, summary)
  }

  function finalizeCall(reasonText: string, historySummary?: string) {
    if (phase.value === 'idle' || phase.value === 'ended') return
    clearTimers()
    stopCallTone()
    playCallEndedCue()
    stopMediaAndPeerConnection()
    void applyNativeAudioRoute(false, false)

    if (historySummary) {
      recordCallHistory(historySummary)
    }

    phase.value = 'ended'
    statusText.value = reasonText
    minimized.value = false

    endedResetTimer = setTimeout(() => {
      phase.value = 'idle'
      callId.value = ''
      activePeer.value = null
      statusText.value = ''
      durationSeconds.value = 0
      audioMuted.value = false
      videoMuted.value = false
      remoteAudioMuted.value = false
      remoteVideoMuted.value = false
      hasConnected = false
      stats.value = emptyCallStats()
      qualityMode.value = 'auto'
    }, 1500)
  }

  function setCodecStrategy(next: CodecStrategy) {
    codecStrategy.value = next
    try {
      localStorage.setItem(CODEC_STRATEGY_STORAGE_KEY, next)
    } catch {
      // ignore
    }
    uiStore.showToast(
      next === 'weak_net'
        ? '已切换为弱网超清编码（AV1 / VP9 SVC），下次通话生效'
        : '已切换为硬编省电模式（H.265 / H.264），下次通话生效',
      2200,
    )
  }

  function applyActiveQualityProfile(tier: QualityTier, videoCodec: string) {
    const prof = QUALITY_PROFILES[tier]
    const wantSvc = codecStrategy.value === 'weak_net' && supportsSvcForCodec(videoCodec)
    if (usingNativeEngine.value) {
      const highEff = isHighEfficiencyVideoCodec(videoCodec)
      let maxBitrateBps = prof.videoMaxBitrate
      let scaleResolutionDownBy = prof.videoScaleDownBy
      let maxFramerate = prof.videoMaxFramerate
      if (highEff) {
        if (tier === 'medium') {
          scaleResolutionDownBy = 1.25
          maxFramerate = 20
          maxBitrateBps = 460_000
        } else if (tier === 'low') {
          scaleResolutionDownBy = 1.75
          maxFramerate = 15
          maxBitrateBps = 220_000
        }
      }
      void NativeWebRTC.applyQualityProfile({
        maxBitrateBps,
        maxFramerate,
        scaleResolutionDownBy,
        scalabilityMode: wantSvc ? 'L1T3' : '',
        degradationPreference: prof.degradationPreference,
      })
        .then((res) => {
          if (res?.svcMode) appliedSvcMode = res.svcMode
        })
        .catch(() => {})
      return
    }
    if (pc) {
      void applySenderQualityProfile(pc, prof, {
        videoCodec,
        enableSvc: codecStrategy.value === 'weak_net',
      }).then((res) => {
        if (res.svcMode) appliedSvcMode = res.svcMode
      })
    }
  }

  function setQualityMode(mode: QualityMode) {
    qualityMode.value = mode
    const targetTier: QualityTier = mode === 'auto' ? adaptiveCtrl.tier : mode
    adaptiveCtrl.reset(targetTier)
    const prof = QUALITY_PROFILES[targetTier]
    stats.value = {
      ...stats.value,
      qualityTier: targetTier,
      qualityLabel: prof.shortLabel,
    }
    applyActiveQualityProfile(targetTier, stats.value.videoCodec)
    uiStore.showToast(
      mode === 'auto' ? '已切换为智能自适应音画质' : `已切换为${prof.label}模式`,
      1800,
    )
  }

  function startConnectedTimers() {
    if (hasConnected) return
    hasConnected = true
    if (connectTimeout) {
      clearTimeout(connectTimeout)
      connectTimeout = null
    }
    phase.value = 'connected'
    statusText.value = '通话中'
    playCallConnectedCue()
    // Sync initial local mute/camera state so peer knows immediately if camera is unavailable
    if (activePeer.value && callId.value) {
      void sendSignal(activePeer.value, {
        kind: 'media_state',
        callId: callId.value,
        audioMuted: audioMuted.value,
        videoMuted: videoMuted.value,
        mediaType: mediaType.value,
      })
    }
    if (usingNativeEngine.value) {
      void NativeWebRTC.setSpeaker({ speaker: speakerOn.value }).catch(() => {})
    } else {
      // Re-assert speakerphone route after Chromium initializes its WebRTC output sink
      void applyNativeAudioRoute(true, speakerOn.value)
      setTimeout(() => {
        if (hasConnected && phase.value === 'connected') {
          void applyNativeAudioRoute(true, speakerOn.value)
        }
      }, 750)
    }

    durationSeconds.value = 0
    if (durationTimer) clearInterval(durationTimer)
    durationTimer = setInterval(() => {
      durationSeconds.value += 1
    }, 1000)

    if (statsTimer) clearInterval(statsTimer)
    statsTimer = setInterval(() => {
      void pollStats()
    }, 1500)
  }

  async function pollNativeStats() {
    try {
      const s = await NativeWebRTC.getStats()
      if (!s || phase.value === 'idle' || phase.value === 'ended') return
      const bytesRecv = Number(s.bytesReceived || 0)
      const bytesSent = Number(s.bytesSent || 0)
      const packetsRecv = Number(s.packetsReceived || 0)
      const packetsLost = Number(s.packetsLost || 0)
      const remoteLossRatio = Number(s.remoteLossRatio || 0)

      let bitrateKbps = stats.value.bitrateKbps
      let txBitrateKbps = stats.value.txBitrateKbps
      let packetLossPct = stats.value.packetLossPct
      const now = Date.now()
      if (lastStatsTs > 0) {
        const dtSec = (now - lastStatsTs) / 1000
        if (dtSec > 0.2) {
          if (bytesRecv >= lastBytesReceived) {
            bitrateKbps = Math.round(((bytesRecv - lastBytesReceived) * 8) / dtSec / 1000)
          }
          if (bytesSent >= lastBytesSent) {
            txBitrateKbps = Math.round(((bytesSent - lastBytesSent) * 8) / dtSec / 1000)
          }
        }
        const dRecv = Math.max(0, packetsRecv - lastPacketsRecv)
        const dLost = Math.max(0, packetsLost - lastPacketsLost)
        const localLossPct = dRecv + dLost > 0 ? (dLost / (dRecv + dLost)) * 100 : 0
        packetLossPct = Math.round(Math.max(localLossPct, remoteLossRatio * 100) * 10) / 10
      }
      lastBytesReceived = bytesRecv
      lastBytesSent = bytesSent
      lastPacketsRecv = packetsRecv
      lastPacketsLost = packetsLost
      lastStatsTs = now

      const classified =
        s.localCandidateType || s.remoteCandidateType
          ? classifyCandidatePath(s.localCandidateType, s.remoteCandidateType, s.remoteAddress)
          : { pathType: stats.value.pathType, pathLabel: stats.value.pathLabel }
      const rttMs = typeof s.rttMs === 'number' ? s.rttMs : stats.value.rttMs
      const maxJitterMs = typeof s.jitterMs === 'number' ? s.jitterMs : stats.value.jitterMs
      const availOutKbps =
        typeof s.availableOutgoingKbps === 'number' && s.availableOutgoingKbps > 0
          ? s.availableOutgoingKbps
          : null

      const rawAudioCodec = s.audioCodec || stats.value.audioCodec || 'OPUS'
      const rawVideoCodec = s.videoCodec || stats.value.videoCodec || ''
      const prot = inspectNegotiatedProtection(activeNegotiatedSdp)

      if (!initialProfileApplied) {
        initialProfileApplied = true
        const startTier: QualityTier =
          qualityMode.value !== 'auto'
            ? qualityMode.value
            : classified.pathType === 'lan'
              ? 'ultra'
              : 'high'
        adaptiveCtrl.reset(startTier)
        lastAppliedVideoCodec = rawVideoCodec
        applyActiveQualityProfile(startTier, rawVideoCodec)
      } else {
        const decision = adaptiveCtrl.step(
          {
            rttMs,
            packetLossPct,
            jitterMs: maxJitterMs,
            availableOutgoingKbps: availOutKbps,
            isLan: classified.pathType === 'lan',
            hasVideo: mediaType.value === 'video',
          },
          qualityMode.value,
        )
        const codecNewlyDetected = Boolean(rawVideoCodec && rawVideoCodec !== lastAppliedVideoCodec)
        if (decision.changed || codecNewlyDetected) {
          lastAppliedVideoCodec = rawVideoCodec
          applyActiveQualityProfile(decision.tier, rawVideoCodec)
        }
      }

      const activeTier = adaptiveCtrl.tier
      const displayAudioCodec = rawAudioCodec === 'RED' ? 'OPUS' : rawAudioCodec
      const w = Number(s.frameWidth || 0)
      const h = Number(s.frameHeight || 0)
      if (mediaType.value === 'video' && !remoteVideoMuted.value && w > 0 && h > 0 && !nativeHasRemoteVideo.value) {
        nativeHasRemoteVideo.value = true
      }
      stats.value = {
        pathType: classified.pathType,
        pathLabel: classified.pathLabel,
        rttMs,
        packetLossPct,
        jitterMs: maxJitterMs,
        resolution: w > 0 && h > 0 ? `${w}×${h}` : stats.value.resolution,
        bitrateKbps,
        txBitrateKbps,
        localAudioLevel: Number(s.localAudioLevel || 0),
        remoteAudioLevel: Number(s.remoteAudioLevel || 0),
        audioCodec: displayAudioCodec,
        videoCodec: rawVideoCodec || (mediaType.value === 'video' ? 'VP9' : ''),
        videoSvcMode: s.videoSvcMode || appliedSvcMode,
        audioRedEnabled: prot.audioRed || rawAudioCodec === 'RED',
        audioFecEnabled: prot.audioFec,
        audioDtxEnabled: prot.audioDtx,
        videoFecEnabled: prot.videoFec || prot.videoRtx,
        qualityTier: activeTier,
        qualityLabel: QUALITY_PROFILES[activeTier].shortLabel,
      }
    } catch {
      // ignore native stats error
    }
  }

  async function pollStats() {
    if (usingNativeEngine.value) {
      await pollNativeStats()
      return
    }
    if (!pc) return
    try {
      const report = await pc.getStats()
      const candidates = new Map<string, { candidateType?: string; address?: string; ip?: string }>()
      const codecs = new Map<string, string>()
      let activePair: {
        localCandidateId?: string
        remoteCandidateId?: string
        currentRoundTripTime?: number
        availableOutgoingBitrate?: number
      } | null = null
      let bytesRecv = 0
      let bytesSent = 0
      let packetsRecv = 0
      let packetsLost = 0
      let remoteLossRatio = 0
      let maxJitterMs: number | null = null
      let width = 0
      let height = 0
      let audioCodecId = ''
      let videoCodecId = ''
      let outAudioCodecId = ''
      let outVideoCodecId = ''
      let observedSvcMode = ''
      let localAudioLevel = 0
      let remoteAudioLevel = 0

      report.forEach((stat: Record<string, unknown>) => {
        const type = String(stat.type || '')
        if (type === 'codec') {
          const mime = String(stat.mimeType || '')
          const shortName = normalizeCodecShortName(mime)
          if (shortName) codecs.set(String(stat.id || ''), shortName)
        } else if (type === 'media-source' && stat.kind === 'audio') {
          if (typeof stat.audioLevel === 'number') {
            localAudioLevel = Math.min(100, Math.round(stat.audioLevel * 100))
          }
        } else if (type === 'track' && stat.kind === 'audio' && typeof stat.audioLevel === 'number') {
          const lvl = Math.min(100, Math.round(stat.audioLevel * 100))
          if (stat.remoteSource === true) {
            remoteAudioLevel = Math.max(remoteAudioLevel, lvl)
          } else {
            localAudioLevel = Math.max(localAudioLevel, lvl)
          }
        } else if (type === 'local-candidate' || type === 'remote-candidate') {
          candidates.set(String(stat.id || ''), {
            candidateType: String(stat.candidateType || ''),
            address: String(stat.address || stat.ip || ''),
          })
        } else if (type === 'candidate-pair') {
          if (stat.nominated === true || (stat.state === 'succeeded' && !activePair)) {
            activePair = {
              localCandidateId: String(stat.localCandidateId || ''),
              remoteCandidateId: String(stat.remoteCandidateId || ''),
              currentRoundTripTime:
                typeof stat.currentRoundTripTime === 'number'
                  ? stat.currentRoundTripTime
                  : undefined,
              availableOutgoingBitrate:
                typeof stat.availableOutgoingBitrate === 'number'
                  ? stat.availableOutgoingBitrate
                  : undefined,
            }
          }
        } else if (type === 'inbound-rtp') {
          if (typeof stat.bytesReceived === 'number') bytesRecv += stat.bytesReceived
          if (typeof stat.packetsReceived === 'number') packetsRecv += stat.packetsReceived
          if (typeof stat.packetsLost === 'number' && stat.packetsLost > 0) {
            packetsLost += stat.packetsLost
          }
          if (typeof stat.jitter === 'number') {
            const jm = Math.round(stat.jitter * 1000)
            maxJitterMs = maxJitterMs === null ? jm : Math.max(maxJitterMs, jm)
          }
          const kind = String(stat.kind || stat.mediaType || '')
          if (kind === 'audio') {
            if (typeof stat.codecId === 'string') audioCodecId = stat.codecId
            if (typeof stat.audioLevel === 'number') {
              remoteAudioLevel = Math.max(remoteAudioLevel, Math.min(100, Math.round(stat.audioLevel * 100)))
            }
          } else if (kind === 'video') {
            if (typeof stat.codecId === 'string') videoCodecId = stat.codecId
            if (typeof stat.frameWidth === 'number' && stat.frameWidth > 0) {
              width = stat.frameWidth
              height = typeof stat.frameHeight === 'number' ? stat.frameHeight : 0
            }
          }
        } else if (type === 'outbound-rtp') {
          if (typeof stat.bytesSent === 'number') bytesSent += stat.bytesSent
          const kind = String(stat.kind || stat.mediaType || '')
          if (kind === 'audio' && typeof stat.codecId === 'string') {
            outAudioCodecId = stat.codecId
          } else if (kind === 'video') {
            if (typeof stat.codecId === 'string') outVideoCodecId = stat.codecId
            if (typeof stat.scalabilityMode === 'string' && stat.scalabilityMode) {
              observedSvcMode = stat.scalabilityMode
            }
          }
        } else if (type === 'remote-inbound-rtp') {
          if (typeof stat.fractionLost === 'number' && stat.fractionLost > remoteLossRatio) {
            remoteLossRatio = stat.fractionLost
          }
        }
      })

      let bitrateKbps = stats.value.bitrateKbps
      let txBitrateKbps = stats.value.txBitrateKbps
      let packetLossPct = stats.value.packetLossPct
      const now = Date.now()
      if (lastStatsTs > 0) {
        const dtSec = (now - lastStatsTs) / 1000
        if (dtSec > 0.2) {
          if (bytesRecv >= lastBytesReceived) {
            bitrateKbps = Math.round(((bytesRecv - lastBytesReceived) * 8) / dtSec / 1000)
          }
          if (bytesSent >= lastBytesSent) {
            txBitrateKbps = Math.round(((bytesSent - lastBytesSent) * 8) / dtSec / 1000)
          }
        }
        const dRecv = Math.max(0, packetsRecv - lastPacketsRecv)
        const dLost = Math.max(0, packetsLost - lastPacketsLost)
        const localLossPct = dRecv + dLost > 0 ? (dLost / (dRecv + dLost)) * 100 : 0
        packetLossPct = Math.round(Math.max(localLossPct, remoteLossRatio * 100) * 10) / 10
      }
      lastBytesReceived = bytesRecv
      lastBytesSent = bytesSent
      lastPacketsRecv = packetsRecv
      lastPacketsLost = packetsLost
      lastStatsTs = now

      let pathType = stats.value.pathType
      let pathLabel = stats.value.pathLabel
      let rttMs = stats.value.rttMs
      let availOutKbps: number | null = null

      if (activePair) {
        const pair = activePair as {
          localCandidateId?: string
          remoteCandidateId?: string
          currentRoundTripTime?: number
          availableOutgoingBitrate?: number
        }
        const loc = pair.localCandidateId ? candidates.get(pair.localCandidateId) : undefined
        const rem = pair.remoteCandidateId ? candidates.get(pair.remoteCandidateId) : undefined
        const classified = classifyCandidatePath(loc?.candidateType, rem?.candidateType, rem?.address)
        pathType = classified.pathType
        pathLabel = classified.pathLabel
        if (typeof pair.currentRoundTripTime === 'number') {
          rttMs = Math.max(1, Math.round(pair.currentRoundTripTime * 1000))
        }
        if (typeof pair.availableOutgoingBitrate === 'number' && pair.availableOutgoingBitrate > 0) {
          availOutKbps = Math.round(pair.availableOutgoingBitrate / 1000)
        }
      }

      const rawAudioCodec =
        (audioCodecId && codecs.get(audioCodecId)) ||
        (outAudioCodecId && codecs.get(outAudioCodecId)) ||
        stats.value.audioCodec ||
        'OPUS'
      const rawVideoCodec =
        (videoCodecId && codecs.get(videoCodecId)) ||
        (outVideoCodecId && codecs.get(outVideoCodecId)) ||
        stats.value.videoCodec ||
        ''
      const prot = inspectNegotiatedProtection(
        pc.remoteDescription?.sdp || pc.localDescription?.sdp,
      )

      // First connected tick: jump straight to LAN ultra or P2P high
      if (!initialProfileApplied) {
        initialProfileApplied = true
        const startTier: QualityTier =
          qualityMode.value !== 'auto'
            ? qualityMode.value
            : pathType === 'lan'
              ? 'ultra'
              : 'high'
        adaptiveCtrl.reset(startTier)
        lastAppliedVideoCodec = rawVideoCodec
        void applySenderQualityProfile(pc, QUALITY_PROFILES[startTier], {
          videoCodec: rawVideoCodec,
          enableSvc: codecStrategy.value === 'weak_net',
        }).then((res) => {
          if (res.svcMode) appliedSvcMode = res.svcMode
        })
      } else {
        const decision = adaptiveCtrl.step(
          {
            rttMs,
            packetLossPct,
            jitterMs: maxJitterMs,
            availableOutgoingKbps: availOutKbps,
            isLan: pathType === 'lan',
            hasVideo: mediaType.value === 'video',
          },
          qualityMode.value,
        )
        const codecNewlyDetected = Boolean(rawVideoCodec && rawVideoCodec !== lastAppliedVideoCodec)
        if (decision.changed || codecNewlyDetected) {
          lastAppliedVideoCodec = rawVideoCodec
          const prof = QUALITY_PROFILES[decision.tier]
          void applySenderQualityProfile(pc, prof, {
            videoCodec: rawVideoCodec,
            enableSvc: codecStrategy.value === 'weak_net',
          }).then((res) => {
            if (res.svcMode) appliedSvcMode = res.svcMode
          })
        }
      }

      const activeTier = adaptiveCtrl.tier
      const displayAudioCodec = rawAudioCodec === 'RED' ? 'OPUS' : rawAudioCodec
      stats.value = {
        pathType,
        pathLabel,
        rttMs,
        packetLossPct,
        jitterMs: maxJitterMs,
        resolution: width > 0 && height > 0 ? `${width}×${height}` : stats.value.resolution,
        bitrateKbps,
        txBitrateKbps,
        localAudioLevel,
        remoteAudioLevel,
        audioCodec: displayAudioCodec,
        videoCodec: rawVideoCodec || (mediaType.value === 'video' ? 'VP9' : ''),
        videoSvcMode: observedSvcMode || appliedSvcMode,
        audioRedEnabled: prot.audioRed || rawAudioCodec === 'RED',
        audioFecEnabled: prot.audioFec,
        audioDtxEnabled: prot.audioDtx,
        videoFecEnabled: prot.videoFec || prot.videoRtx,
        qualityTier: activeTier,
        qualityLabel: QUALITY_PROFILES[activeTier].shortLabel,
      }
    } catch {
      // ignore stats errors
    }
  }

  function attachLocalTracks(conn: RTCPeerConnection, isOfferer: boolean) {
    const stream = localStream.value
    const hasLocalVideo = Boolean(stream && stream.getVideoTracks().length > 0)
    if (stream) {
      for (const track of stream.getTracks()) {
        const alreadyAdded = conn.getSenders().some((s) => s.track && s.track.id === track.id)
        if (!alreadyAdded) {
          conn.addTrack(track, stream)
        }
      }
    }
    // If offerer is in a video call without a local camera (e.g. camera denied), add a recvonly
    // video transceiver so we can still receive the peer's camera stream.
    if (isOfferer && mediaType.value === 'video' && !hasLocalVideo) {
      const hasVideoTransceiver = conn.getTransceivers().some(
        (t) => t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video',
      )
      if (!hasVideoTransceiver) {
        conn.addTransceiver('video', { direction: 'recvonly' })
      }
    }
    if (!isOfferer) {
      for (const t of conn.getTransceivers()) {
        if (t.sender?.track && t.direction === 'inactive') {
          t.direction = 'sendrecv'
        }
      }
    } else {
      applyCodecPreferences(conn, codecStrategy.value)
    }
  }

  function createPeerConnection(
    peer: PeerDevice,
    currentCallId: string,
    attachNow: boolean,
  ): RTCPeerConnection {
    const conn = new RTCPeerConnection({
      iceServers: buildIceServers(),
      iceCandidatePoolSize: 4,
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    })

    const remote = new MediaStream()

    const publishRemoteTracks = () => {
      const tracks = remote.getTracks().filter((t) => t.readyState !== 'ended')
      remoteStream.value = tracks.length > 0 ? new MediaStream(tracks) : null
    }

    conn.ontrack = (ev) => {
      const incomingTracks: MediaStreamTrack[] = []
      if (ev.track) incomingTracks.push(ev.track)
      if (ev.streams && ev.streams[0]) {
        for (const t of ev.streams[0].getTracks()) {
          if (!incomingTracks.some((x) => x.id === t.id)) {
            incomingTracks.push(t)
          }
        }
      }
      for (const track of incomingTracks) {
        if (!remote.getTracks().some((t) => t.id === track.id)) {
          remote.addTrack(track)
        }
        track.onunmute = () => {
          if (callId.value === currentCallId) {
            publishRemoteTracks()
          }
        }
        track.onmute = () => {
          if (callId.value === currentCallId) {
            publishRemoteTracks()
          }
        }
        if (track.kind === 'audio') {
          setTimeout(() => {
            if (callId.value === currentCallId && phase.value !== 'idle' && phase.value !== 'ended') {
              void applyNativeAudioRoute(true, speakerOn.value)
            }
          }, 450)
        }
      }
      publishRemoteTracks()
    }

    conn.onicecandidate = (ev) => {
      if (ev.candidate && callId.value === currentCallId) {
        void sendSignal(peer, {
          kind: 'ice',
          callId: currentCallId,
          candidate: ev.candidate.toJSON(),
        })
      }
    }

    const handleStateChange = () => {
      if (callId.value !== currentCallId) return
      const ice = conn.iceConnectionState
      const state = conn.connectionState
      if (ice === 'connected' || ice === 'completed' || state === 'connected') {
        startConnectedTimers()
      } else if (ice === 'failed' || state === 'failed') {
        finalizeCall(
          'P2P 媒体通道建立失败（需中继服务器）',
          `${mediaType.value === 'video' ? '📹 视频通话' : '📞 语音通话'} · 网络未打通`,
        )
        uiStore.showToast('当前双端 NAT 无法直连，后续可配置中继服务器穿透', 3500)
      } else if (ice === 'disconnected' && hasConnected) {
        statusText.value = '网络波动，正在重连…'
      } else if (ice === 'closed' && hasConnected) {
        finalizeCall(
          '通话已结束',
          `${mediaType.value === 'video' ? '📹 视频通话' : '📞 语音通话'} ${formatDuration(durationSeconds.value)}`,
        )
      }
    }

    conn.oniceconnectionstatechange = handleStateChange
    conn.onconnectionstatechange = handleStateChange

    if (attachNow) {
      attachLocalTracks(conn, true)
    }

    if (connectTimeout) clearTimeout(connectTimeout)
    connectTimeout = setTimeout(() => {
      if (callId.value === currentCallId && !hasConnected) {
        void sendSignal(peer, { kind: 'hangup', callId: currentCallId, reason: 'ice_timeout' })
        finalizeCall(
          '媒体通道连接超时',
          `${mediaType.value === 'video' ? '📹 视频通话' : '📞 语音通话'} · 连接超时`,
        )
      }
    }, 24000)

    return conn
  }

  async function flushPendingIce() {
    if (usingNativeEngine.value) {
      if (!nativeRemoteDescSet) return
      const list = pendingIce
      pendingIce = []
      for (const cand of list) {
        if (!cand.candidate) continue
        try {
          await NativeWebRTC.addIceCandidate({
            candidate: cand.candidate,
            sdpMid: cand.sdpMid ?? '',
            sdpMLineIndex: cand.sdpMLineIndex ?? 0,
          })
        } catch {
          // ignore stale candidate
        }
      }
      return
    }
    if (!pc || !pc.remoteDescription) return
    const list = pendingIce
    pendingIce = []
    for (const cand of list) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand))
      } catch {
        // ignore stale candidate
      }
    }
  }

  function armConnectTimeout(peer: PeerDevice, currentCallId: string) {
    if (connectTimeout) clearTimeout(connectTimeout)
    connectTimeout = setTimeout(() => {
      if (callId.value === currentCallId && !hasConnected) {
        void sendSignal(peer, { kind: 'hangup', callId: currentCallId, reason: 'ice_timeout' })
        finalizeCall(
          '媒体通道连接超时',
          `${mediaType.value === 'video' ? '📹 视频通话' : '📞 语音通话'} · 连接超时`,
        )
      }
    }, 24000)
  }

  async function startCall(peer: PeerDevice, type: CallMediaType) {
    if (isInCall.value) {
      uiStore.showToast('当前正在通话中')
      return
    }
    if (peer.status === 'offline') {
      uiStore.showToast(`${peer.name} 当前离线，请先确认在线或完成 P2P 直连`)
      return
    }

    clearTimers()
    const newId = `call_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    callId.value = newId
    mediaType.value = type
    direction.value = 'outgoing'
    activePeer.value = peer
    phase.value = 'outgoing'
    statusText.value = '正在准备麦克风与摄像头…'
    minimized.value = false
    audioMuted.value = false
    videoMuted.value = false
    remoteAudioMuted.value = false
    remoteVideoMuted.value = false
    speakerOn.value = true
    hasConnected = false

    const useNative = await ensureNativeEngineReady()
    if (callId.value !== newId) return

    try {
      if (useNative) {
        const perm = await Sharelib.ensureMediaPermissions({ video: type === 'video' })
        if (!perm.audio) {
          throw new Error('未获得麦克风权限，请在系统设置中允许 SuperLink 使用麦克风')
        }
        const wantCam = type === 'video' && perm.video
        if (type === 'video' && !perm.video) {
          uiStore.showToast('未获得相机权限，本端将仅发送语音并接收对方画面')
        }
        const res = await NativeWebRTC.startSession({
          callId: newId,
          video: wantCam,
          speaker: speakerOn.value,
          codecStrategy: codecStrategy.value,
          iceServers: buildIceServers(),
        })
        if (callId.value !== newId) {
          void NativeWebRTC.endSession().catch(() => {})
          return
        }
        nativeHasLocalVideo.value = Boolean(res.hasVideo)
        facingMode.value = res.facingMode || 'user'
        videoMuted.value = type === 'video' && !res.hasVideo
      } else {
        const stream = await acquireLocalMedia(type === 'video')
        if (callId.value !== newId) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        localStream.value = stream
        await applyNativeAudioRoute(true, speakerOn.value)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '无法开启麦克风/摄像头'
      uiStore.showToast(msg, 3000)
      phase.value = 'idle'
      callId.value = ''
      activePeer.value = null
      return
    }

    statusText.value = '正在呼叫对方…'
    // On native mobile WebViews, never open Web Audio AudioContext concurrently with
    // an active getUserMedia microphone stream (causes MediaTek/iOS HAL contention).
    if (!Capacitor.isNativePlatform()) {
      startOutgoingRingback()
    }

    const ok = await sendSignal(peer, {
      kind: 'invite',
      callId: newId,
      mediaType: mediaType.value,
    })
    if (!ok) {
      finalizeCall(
        '无法连接到对方设备',
        `${mediaType.value === 'video' ? '📹 视频通话' : '📞 语音通话'} · 呼叫失败`,
      )
      return
    }

    ringTimeout = setTimeout(() => {
      if (callId.value === newId && phase.value === 'outgoing') {
        void sendSignal(peer, { kind: 'hangup', callId: newId, reason: 'no_answer' })
        finalizeCall(
          '对方无应答',
          `${mediaType.value === 'video' ? '📹 视频通话' : '📞 语音通话'} · 对方无应答`,
        )
      }
    }, 42000)
  }

  async function acceptIncomingCall(overrideType?: CallMediaType) {
    if (phase.value !== 'incoming' || !activePeer.value || !callId.value) return
    const peer = activePeer.value
    const curId = callId.value
    const chosenType = overrideType || mediaType.value
    mediaType.value = chosenType
    speakerOn.value = true
    await stopCallTone()
    if (Capacitor.getPlatform() === 'ios') {
      // Allow WebKit's out-of-process audio unit to release AVAudioSession cleanly
      await new Promise<void>((resolve) => setTimeout(resolve, 120))
    }
    if (ringTimeout) {
      clearTimeout(ringTimeout)
      ringTimeout = null
    }
    phase.value = 'connecting'
    statusText.value = '正在建立加密媒体流…'

    const useNative = await ensureNativeEngineReady()
    if (callId.value !== curId) return

    try {
      if (useNative) {
        const perm = await Sharelib.ensureMediaPermissions({ video: chosenType === 'video' })
        if (!perm.audio) {
          throw new Error('未获得麦克风权限，请在系统设置中允许 SuperLink 使用麦克风')
        }
        const wantCam = chosenType === 'video' && perm.video
        if (chosenType === 'video' && !perm.video) {
          uiStore.showToast('未获得相机权限，本端将仅发送语音并接收对方画面')
        }
        const res = await NativeWebRTC.startSession({
          callId: curId,
          video: wantCam,
          speaker: speakerOn.value,
          codecStrategy: codecStrategy.value,
          iceServers: buildIceServers(),
        })
        if (callId.value !== curId) {
          void NativeWebRTC.endSession().catch(() => {})
          return
        }
        nativeHasLocalVideo.value = Boolean(res.hasVideo)
        facingMode.value = res.facingMode || 'user'
        videoMuted.value = chosenType === 'video' && !res.hasVideo
      } else {
        const stream = await acquireLocalMedia(chosenType === 'video')
        if (callId.value !== curId) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        localStream.value = stream
        await applyNativeAudioRoute(true, speakerOn.value)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '无法开启麦克风/摄像头'
      uiStore.showToast(msg, 3000)
      void sendSignal(peer, { kind: 'reject', callId: curId, reason: 'media_denied' })
      finalizeCall('未授予音视频权限', `${chosenType === 'video' ? '📹 视频通话' : '📞 语音通话'} · 未接听`)
      return
    }

    // Do NOT create RTCPeerConnection or addTrack() yet — wait for Offer so Unified Plan
    // binds local tracks directly onto the Offer's transceivers without creating orphan tracks.
    await sendSignal(peer, {
      kind: 'accept',
      callId: curId,
      mediaType: mediaType.value,
    })
  }

  function rejectIncomingCall() {
    if (phase.value !== 'incoming' || !activePeer.value || !callId.value) return
    const peer = activePeer.value
    const curId = callId.value
    void sendSignal(peer, { kind: 'reject', callId: curId, reason: 'declined' })
    finalizeCall(
      '已拒绝通话',
      `${mediaType.value === 'video' ? '📹 视频通话' : '📞 语音通话'} · 已拒绝`,
    )
  }

  function hangup() {
    if (phase.value === 'idle' || phase.value === 'ended') return
    const peer = activePeer.value
    const curId = callId.value
    const label = mediaType.value === 'video' ? '📹 视频通话' : '📞 语音通话'
    const summary = hasConnected
      ? `${label} ${formatDuration(durationSeconds.value)}`
      : direction.value === 'outgoing'
        ? `${label} · 已取消`
        : `${label} · 已挂断`

    if (peer && curId) {
      void sendSignal(peer, { kind: 'hangup', callId: curId, reason: 'hangup' })
    }
    finalizeCall('通话已结束', summary)
  }

  function toggleMute() {
    if (!usingNativeEngine.value && !localStream.value) return
    audioMuted.value = !audioMuted.value
    if (usingNativeEngine.value) {
      void NativeWebRTC.setAudioMuted({ muted: audioMuted.value }).catch(() => {})
    } else if (localStream.value) {
      for (const t of localStream.value.getAudioTracks()) {
        t.enabled = !audioMuted.value
      }
    }
    if (activePeer.value && callId.value) {
      void sendSignal(activePeer.value, {
        kind: 'media_state',
        callId: callId.value,
        audioMuted: audioMuted.value,
        videoMuted: videoMuted.value,
        mediaType: mediaType.value,
      })
    }
  }

  function toggleCamera() {
    if (usingNativeEngine.value) {
      if (!nativeHasLocalVideo.value) {
        uiStore.showToast('当前为纯语音通话模式')
        return
      }
      videoMuted.value = !videoMuted.value
      void NativeWebRTC.setVideoMuted({ muted: videoMuted.value }).catch(() => {})
    } else {
      if (!localStream.value) return
      const tracks = localStream.value.getVideoTracks()
      if (tracks.length === 0) {
        uiStore.showToast('当前为纯语音通话模式')
        return
      }
      videoMuted.value = !videoMuted.value
      for (const t of tracks) {
        t.enabled = !videoMuted.value
      }
    }
    if (activePeer.value && callId.value) {
      void sendSignal(activePeer.value, {
        kind: 'media_state',
        callId: callId.value,
        audioMuted: audioMuted.value,
        videoMuted: videoMuted.value,
        mediaType: mediaType.value,
      })
    }
  }

  async function toggleSpeaker() {
    speakerOn.value = !speakerOn.value
    if (usingNativeEngine.value) {
      try {
        await NativeWebRTC.setSpeaker({ speaker: speakerOn.value })
      } catch {
        // ignore
      }
    } else {
      await applyNativeAudioRoute(true, speakerOn.value)
    }
  }

  async function switchCamera() {
    if (usingNativeEngine.value) {
      if (!nativeHasLocalVideo.value) return
      try {
        const res = await NativeWebRTC.switchCamera()
        if (res?.facingMode) facingMode.value = res.facingMode
      } catch {
        uiStore.showToast('切换摄像头失败')
      }
      return
    }
    if (!localStream.value || !pc) return
    const oldVideo = localStream.value.getVideoTracks()[0]
    if (!oldVideo) return
    const nextFacing = facingMode.value === 'user' ? 'environment' : 'user'
    try {
      oldVideo.stop()
      const fresh = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: nextFacing,
          width: { ideal: 960, max: 1280 },
          height: { ideal: 540, max: 720 },
          frameRate: { ideal: 24, max: 30 },
        },
        audio: false,
      })
      const newTrack = fresh.getVideoTracks()[0]
      if (!newTrack) return
      newTrack.enabled = !videoMuted.value
      facingMode.value = nextFacing

      const sender = pc.getSenders().find((s) => s.track?.kind === 'video')
      if (sender) {
        await sender.replaceTrack(newTrack)
      }
      localStream.value.removeTrack(oldVideo)
      localStream.value.addTrack(newTrack)
      localStream.value = new MediaStream(localStream.value.getTracks())
    } catch {
      uiStore.showToast('切换摄像头失败')
    }
  }

  async function handleIncomingSignal(peer: PeerDevice, rawContent: string, ev?: QUICChatReceivedEvent) {
    let sig: CallSignalPayload | null = null
    try {
      sig = JSON.parse(rawContent) as CallSignalPayload
    } catch {
      return
    }
    if (!sig?.kind || !sig.callId) return

    if (sig.kind === 'invite') {
      if (isInCall.value) {
        if (callId.value === sig.callId) return
        void sendSignal(peer, { kind: 'busy', callId: sig.callId })
        return
      }
      clearTimers()
      callId.value = sig.callId
      mediaType.value = sig.mediaType === 'video' ? 'video' : 'audio'
      direction.value = 'incoming'
      activePeer.value = peer
      phase.value = 'incoming'
      statusText.value = mediaType.value === 'video' ? '邀请你进行视频通话' : '邀请你进行语音通话'
      minimized.value = false
      audioMuted.value = false
      videoMuted.value = false
      remoteAudioMuted.value = false
      remoteVideoMuted.value = false
      hasConnected = false

      startIncomingRingtone()
      if (Capacitor.isNativePlatform()) {
        const inBackground = document.visibilityState !== 'visible'
        void Sharelib.notifyIncomingMessage({
          title: `${peer.name} 来电`,
          body: mediaType.value === 'video' ? '邀请你进行加密视频通话' : '邀请你进行加密语音通话',
          playSound: inBackground,
          showBanner: inBackground,
        }).catch(() => {})
      }

      void sendSignal(peer, { kind: 'ringing', callId: sig.callId })

      ringTimeout = setTimeout(() => {
        if (callId.value === sig?.callId && phase.value === 'incoming') {
          finalizeCall(
            '未接来电',
            `${mediaType.value === 'video' ? '📹 未接视频通话' : '📞 未接语音通话'}`,
          )
        }
      }, 45000)
      return
    }

    // All subsequent signals must match current callId
    if (sig.callId !== callId.value) return

    if (sig.kind === 'ringing') {
      if (phase.value === 'outgoing') {
        statusText.value = '对方手机响铃中…'
      }
      return
    }

    if (sig.kind === 'busy') {
      finalizeCall(
        '对方正在通话中',
        `${mediaType.value === 'video' ? '📹 视频通话' : '📞 语音通话'} · 对方忙线`,
      )
      return
    }

    if (sig.kind === 'reject') {
      finalizeCall(
        '对方已拒绝通话',
        `${mediaType.value === 'video' ? '📹 视频通话' : '📞 语音通话'} · 对方已拒绝`,
      )
      return
    }

    if (sig.kind === 'hangup') {
      const label = mediaType.value === 'video' ? '📹 视频通话' : '📞 语音通话'
      const summary = hasConnected
        ? `${label} ${formatDuration(durationSeconds.value)}`
        : direction.value === 'incoming'
          ? `${mediaType.value === 'video' ? '📹 未接视频通话' : '📞 未接语音通话'}`
          : `${label} · 对方已挂断`
      finalizeCall('对方已挂断', summary)
      return
    }

    if (sig.kind === 'media_state') {
      if (typeof sig.audioMuted === 'boolean') remoteAudioMuted.value = sig.audioMuted
      if (typeof sig.videoMuted === 'boolean') remoteVideoMuted.value = sig.videoMuted
      if (sig.mediaType === 'audio') {
        remoteVideoMuted.value = true
      }
      return
    }

    if (sig.kind === 'accept' && phase.value === 'outgoing') {
      await stopCallTone()
      if (ringTimeout) {
        clearTimeout(ringTimeout)
        ringTimeout = null
      }
      // If callee accepted a video call in audio-only mode, downgrade gracefully
      if (sig.mediaType === 'audio' && mediaType.value === 'video') {
        mediaType.value = 'audio'
        videoMuted.value = true
        if (usingNativeEngine.value) {
          nativeHasLocalVideo.value = false
          await NativeWebRTC.startSession({
            callId: sig.callId,
            video: false,
            speaker: speakerOn.value,
            codecStrategy: codecStrategy.value,
            iceServers: buildIceServers(),
          })
        } else if (localStream.value) {
          localStream.value.getVideoTracks().forEach((t) => {
            t.stop()
            localStream.value?.removeTrack(t)
          })
        }
      }
      phase.value = 'connecting'
      statusText.value = '对方已接听，正在打通媒体流…'

      try {
        const target = activePeer.value || peer
        if (usingNativeEngine.value) {
          armConnectTimeout(target, sig.callId)
          const offer = await NativeWebRTC.createOffer()
          const enhancedOfferSdp = enhanceSdpForWeakNetwork(offer.sdp, {
            strategy: codecStrategy.value,
            reorderVideo: true,
            isLan: !target.ip.includes(':'),
          })
          let chosenSdp = enhancedOfferSdp
          try {
            await NativeWebRTC.setLocalDescription({ type: 'offer', sdp: enhancedOfferSdp })
          } catch {
            chosenSdp = offer.sdp
            await NativeWebRTC.setLocalDescription({ type: 'offer', sdp: offer.sdp })
          }
          activeNegotiatedSdp = chosenSdp
          await sendSignal(target, {
            kind: 'offer',
            callId: sig.callId,
            sdp: { type: 'offer', sdp: chosenSdp },
          })
        } else {
          pc = createPeerConnection(target, sig.callId, true)
          const offer = await pc.createOffer({
            offerToReceiveAudio: true,
            offerToReceiveVideo: mediaType.value === 'video',
          })
          const enhancedOfferSdp = offer.sdp
            ? enhanceSdpForWeakNetwork(offer.sdp, {
                strategy: codecStrategy.value,
                reorderVideo: true,
                isLan: !target.ip.includes(':'),
              })
            : offer.sdp
          try {
            await pc.setLocalDescription({ type: offer.type, sdp: enhancedOfferSdp })
          } catch {
            await pc.setLocalDescription(offer)
          }
          await sendSignal(target, {
            kind: 'offer',
            callId: sig.callId,
            sdp: pc.localDescription?.toJSON() || offer,
          })
        }
      } catch (err) {
        uiStore.showToast(`建立连接失败: ${err instanceof Error ? err.message : String(err)}`)
        hangup()
      }
      return
    }

    if (sig.kind === 'offer' && sig.sdp) {
      try {
        const target = activePeer.value || peer
        if (usingNativeEngine.value) {
          armConnectTimeout(target, sig.callId)
          await NativeWebRTC.setRemoteDescription({
            type: 'offer',
            sdp: sig.sdp.sdp || '',
          })
          nativeRemoteDescSet = true
          await flushPendingIce()
          const answer = await NativeWebRTC.createAnswer()
          const enhancedAnswerSdp = enhanceSdpForWeakNetwork(answer.sdp, {
            strategy: codecStrategy.value,
            reorderVideo: false,
            isLan: !target.ip.includes(':'),
          })
          let chosenSdp = enhancedAnswerSdp
          try {
            await NativeWebRTC.setLocalDescription({ type: 'answer', sdp: enhancedAnswerSdp })
          } catch {
            chosenSdp = answer.sdp
            await NativeWebRTC.setLocalDescription({ type: 'answer', sdp: answer.sdp })
          }
          activeNegotiatedSdp = chosenSdp
          await sendSignal(target, {
            kind: 'answer',
            callId: sig.callId,
            sdp: { type: 'answer', sdp: chosenSdp },
          })
        } else {
          if (!pc) {
            pc = createPeerConnection(target, sig.callId, false)
          }
          await pc.setRemoteDescription(new RTCSessionDescription(sig.sdp))
          attachLocalTracks(pc, false)
          await flushPendingIce()
          const answer = await pc.createAnswer()
          const enhancedAnswerSdp = answer.sdp
            ? enhanceSdpForWeakNetwork(answer.sdp, {
                strategy: codecStrategy.value,
                reorderVideo: false,
                isLan: !target.ip.includes(':'),
              })
            : answer.sdp
          try {
            await pc.setLocalDescription({ type: answer.type, sdp: enhancedAnswerSdp })
          } catch {
            await pc.setLocalDescription(answer)
          }
          await sendSignal(target, {
            kind: 'answer',
            callId: sig.callId,
            sdp: pc.localDescription?.toJSON() || answer,
          })
        }
      } catch (err) {
        uiStore.showToast(`应答失败: ${err instanceof Error ? err.message : String(err)}`)
        hangup()
      }
      return
    }

    if (sig.kind === 'answer' && sig.sdp) {
      if (usingNativeEngine.value) {
        try {
          await NativeWebRTC.setRemoteDescription({
            type: 'answer',
            sdp: sig.sdp.sdp || '',
          })
          activeNegotiatedSdp = sig.sdp.sdp || activeNegotiatedSdp
          nativeRemoteDescSet = true
          await flushPendingIce()
        } catch {
          // ignore duplicate answer
        }
        return
      }
      if (pc) {
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(sig.sdp))
          await flushPendingIce()
        } catch {
          // ignore duplicate answer
        }
      }
      return
    }

    if (sig.kind === 'ice' && sig.candidate) {
      if (usingNativeEngine.value) {
        if (nativeRemoteDescSet && sig.candidate.candidate) {
          try {
            await NativeWebRTC.addIceCandidate({
              candidate: sig.candidate.candidate,
              sdpMid: sig.candidate.sdpMid ?? '',
              sdpMLineIndex: sig.candidate.sdpMLineIndex ?? 0,
            })
          } catch {
            // ignore invalid candidate
          }
        } else {
          pendingIce.push(sig.candidate)
        }
        void ev
        return
      }
      if (pc && pc.remoteDescription) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(sig.candidate))
        } catch {
          // ignore invalid candidate
        }
      } else {
        pendingIce.push(sig.candidate)
      }
      void ev
    }
  }

  return {
    phase,
    callId,
    mediaType,
    direction,
    activePeer,
    statusText,
    minimized,
    audioMuted,
    videoMuted,
    speakerOn,
    facingMode,
    remoteAudioMuted,
    remoteVideoMuted,
    durationSeconds,
    formattedDuration,
    localStream,
    remoteStream,
    usingNativeEngine,
    nativeEngineLabel,
    nativeHasLocalVideo,
    nativeHasRemoteVideo,
    stats,
    qualityMode,
    codecStrategy,
    deviceCodecs,
    relayConfig,
    isInCall,
    setQualityMode,
    setCodecStrategy,
    saveRelayConfig,
    startCall,
    acceptIncomingCall,
    rejectIncomingCall,
    hangup,
    toggleMute,
    toggleCamera,
    toggleSpeaker,
    switchCamera,
    handleIncomingSignal,
  }
})

