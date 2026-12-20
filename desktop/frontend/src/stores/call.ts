import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import * as SharelibService from '../../bindings/superlink_desktop/sharelibservice'
import type { PeerDevice } from '../types/superlink'
import { formatHostPort, useDeviceStore } from './device'
import { useChatStore } from './chat'
import {
  AdaptiveQualityController,
  applySenderQualityProfile,
  QUALITY_PROFILES,
  type QualityMode,
  type QualityTier,
} from '../utils/callAdaptive'
import {
  applyCodecPreferences,
  detectDeviceCodecCapabilities,
  enhanceSdpForWeakNetwork,
  inspectNegotiatedProtection,
  normalizeCodecShortName,
  type CodecStrategy,
  type DeviceCodecCapabilities,
} from '../utils/callCodecs'
import {
  playCallConnectedCue,
  playCallEndedCue,
  startIncomingRingtone,
  startOutgoingRingback,
  stopCallTone,
} from '../utils/callSound'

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

export interface MediaDeviceOption {
  deviceId: string
  label: string
}

export interface CustomRelayConfig {
  enabled: boolean
  urls: string
  username: string
  credential: string
}

const RELAY_STORAGE_KEY = 'superlink-desktop:rtc-relay:v1'
const CODEC_STRATEGY_STORAGE_KEY = 'superlink-desktop:rtc-codec-strategy:v1'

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

function classifyCandidatePath(
  localType?: string,
  remoteType?: string,
  remoteAddr?: string,
): { pathType: CallPathType; pathLabel: string } {
  if (localType === 'relay' || remoteType === 'relay') {
    return { pathType: 'relay', pathLabel: '中继转发' }
  }
  if (
    localType === 'srflx' ||
    remoteType === 'srflx' ||
    localType === 'prflx' ||
    remoteType === 'prflx'
  ) {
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

export const useCallStore = defineStore('desktop-call', () => {
  const deviceStore = useDeviceStore()
  const chatStore = useChatStore()

  const phase = ref<CallPhase>('idle')
  const callId = ref<string>('')
  const mediaType = ref<CallMediaType>('audio')
  const direction = ref<'outgoing' | 'incoming'>('outgoing')
  const activePeer = ref<PeerDevice | null>(null)
  const statusText = ref<string>('')
  const minimized = ref<boolean>(false)
  const noticeToast = ref<string>('')

  const audioMuted = ref<boolean>(false)
  const videoMuted = ref<boolean>(false)
  const remoteAudioMuted = ref<boolean>(false)
  const remoteVideoMuted = ref<boolean>(false)
  const durationSeconds = ref<number>(0)

  const localStream = shallowRef<MediaStream | null>(null)
  const remoteStream = shallowRef<MediaStream | null>(null)
  const stats = ref<CallNetworkStats>(emptyCallStats())
  const qualityMode = ref<QualityMode>('auto')
  const codecStrategy = ref<CodecStrategy>(loadCodecStrategy())
  const deviceCodecs = ref<DeviceCodecCapabilities>(detectDeviceCodecCapabilities())
  const audioInputDevices = ref<MediaDeviceOption[]>([])
  const audioOutputDevices = ref<MediaDeviceOption[]>([])
  const selectedMicId = ref<string>('')
  const selectedSpeakerId = ref<string>('')
  const relayConfig = ref<CustomRelayConfig>(loadRelayConfig())

  const adaptiveCtrl = new AdaptiveQualityController()
  let pc: RTCPeerConnection | null = null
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

  function emitNotice(msg: string) {
    noticeToast.value = msg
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
    const local = deviceStore.localDevice
    try {
      await SharelibService.QUICSendChat({
        addr: formatHostPort(peer.ip, peer.port),
        msgId: `sig_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        senderId: local.id,
        senderName: local.name,
        senderPlatform: local.platform,
        content: JSON.stringify(signal),
        contentType: 'call_signal',
        replyToId: '',
        replyPreview: '',
      })
      return true
    } catch {
      return false
    }
  }

  async function refreshMediaDevices() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') {
      return
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      audioInputDevices.value = devices
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `麦克风 ${idx + 1}`,
        }))
      audioOutputDevices.value = devices
        .filter((d) => d.kind === 'audiooutput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `扬声器 ${idx + 1}`,
        }))
      if (!selectedMicId.value && audioInputDevices.value.length > 0) {
        selectedMicId.value = audioInputDevices.value[0]!.deviceId
      }
      if (!selectedSpeakerId.value && audioOutputDevices.value.length > 0) {
        selectedSpeakerId.value = audioOutputDevices.value[0]!.deviceId
      }
    } catch {
      // ignore
    }
  }

  async function switchMicrophone(deviceId: string) {
    selectedMicId.value = deviceId
    if (!localStream.value || !pc) return
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      })
      const newTrack = fresh.getAudioTracks()[0]
      if (!newTrack) return
      newTrack.enabled = !audioMuted.value
      const oldTrack = localStream.value.getAudioTracks()[0]
      const sender = pc.getSenders().find((s) => s.track?.kind === 'audio')
      if (sender) {
        await sender.replaceTrack(newTrack)
      }
      if (oldTrack) {
        oldTrack.stop()
        localStream.value.removeTrack(oldTrack)
      }
      localStream.value.addTrack(newTrack)
      localStream.value = new MediaStream(localStream.value.getTracks())
      emitNotice('已切换麦克风设备')
    } catch {
      emitNotice('切换麦克风失败')
    }
  }

  function setSpeakerDevice(deviceId: string) {
    selectedSpeakerId.value = deviceId
    emitNotice('已切换播放设备')
  }

  async function acquireLocalMedia(wantVideo: boolean): Promise<MediaStream> {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      throw new Error('当前桌面环境不支持 WebRTC 麦克风/摄像头采集')
    }
    const audioConstraints: MediaTrackConstraints = {
      deviceId: selectedMicId.value ? { ideal: selectedMicId.value } : undefined,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    }
    if (wantVideo) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraints,
          video: {
            width: { ideal: 1280, max: 1280 },
            height: { ideal: 720, max: 720 },
            frameRate: { ideal: 24, max: 30 },
          },
        })
        void refreshMediaDevices()
        return s
      } catch {
        // Keep mediaType = 'video' so desktop without a webcam still receives phone's camera video!
        emitNotice('本机未检测到摄像头，将仅发送语音并接收对方视频画面')
        videoMuted.value = true
      }
    }
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      })
      void refreshMediaDevices()
      return s
    } catch {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false,
      })
      void refreshMediaDevices()
      return s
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

  function finalizeCall(reasonText: string, historySummary?: string) {
    if (phase.value === 'idle' || phase.value === 'ended') return
    clearTimers()
    stopCallTone()
    playCallEndedCue()
    stopMediaAndPeerConnection()

    if (historySummary && activePeer.value) {
      chatStore.appendCallRecord(activePeer.value, direction.value, historySummary)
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
    emitNotice(
      next === 'weak_net'
        ? '已切换为弱网超清编码（AV1 / VP9 SVC），下次通话生效'
        : '已切换为硬编省电模式（H.265 / H.264），下次通话生效',
    )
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
    if (pc) {
      void applySenderQualityProfile(pc, prof, {
        videoCodec: stats.value.videoCodec,
        enableSvc: codecStrategy.value === 'weak_net',
      }).then((res) => {
        if (res.svcMode) appliedSvcMode = res.svcMode
      })
    }
    emitNotice(mode === 'auto' ? '已切换为智能自适应音画质' : `已切换为${prof.label}模式`)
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
    void refreshMediaDevices()
    // Sync initial local mute/camera state so peer knows immediately if desktop has no webcam
    if (activePeer.value && callId.value) {
      void sendSignal(activePeer.value, {
        kind: 'media_state',
        callId: callId.value,
        audioMuted: audioMuted.value,
        videoMuted: videoMuted.value,
        mediaType: mediaType.value,
      })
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

  async function pollStats() {
    if (!pc) return
    try {
      const report = await pc.getStats()
      const candidates = new Map<string, { candidateType?: string; address?: string }>()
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
      // ignore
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
        emitNotice('当前双端 NAT 无法直连，后续可配置中继服务器穿透')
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
    if (!pc || !pc.remoteDescription) return
    const list = pendingIce
    pendingIce = []
    for (const cand of list) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand))
      } catch {
        // ignore
      }
    }
  }

  async function startCall(peer: PeerDevice, type: CallMediaType) {
    if (isInCall.value) {
      emitNotice('当前正在通话中')
      return
    }
    if (peer.status === 'offline') {
      emitNotice(`${peer.name} 当前离线，请先确认对方在线`)
      return
    }

    clearTimers()
    const newId = `call_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    callId.value = newId
    mediaType.value = type
    direction.value = 'outgoing'
    activePeer.value = peer
    phase.value = 'outgoing'
    statusText.value = '正在打开麦克风与摄像头…'
    minimized.value = false
    audioMuted.value = false
    videoMuted.value = false
    remoteAudioMuted.value = false
    remoteVideoMuted.value = false
    hasConnected = false

    try {
      const stream = await acquireLocalMedia(type === 'video')
      if (callId.value !== newId) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      localStream.value = stream
    } catch (err) {
      emitNotice(err instanceof Error ? err.message : '无法开启麦克风/摄像头')
      phase.value = 'idle'
      callId.value = ''
      activePeer.value = null
      return
    }

    statusText.value = '正在呼叫对方…'
    startOutgoingRingback()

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
    stopCallTone()
    if (ringTimeout) {
      clearTimeout(ringTimeout)
      ringTimeout = null
    }
    phase.value = 'connecting'
    statusText.value = '正在建立加密媒体流…'

    try {
      const stream = await acquireLocalMedia(chosenType === 'video')
      if (callId.value !== curId) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      localStream.value = stream
    } catch (err) {
      emitNotice(err instanceof Error ? err.message : '无法开启麦克风/摄像头')
      void sendSignal(peer, { kind: 'reject', callId: curId, reason: 'media_denied' })
      finalizeCall('未授予音视频权限', `${chosenType === 'video' ? '📹 视频通话' : '📞 语音通话'} · 未接听`)
      return
    }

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
    if (!localStream.value) return
    audioMuted.value = !audioMuted.value
    for (const t of localStream.value.getAudioTracks()) {
      t.enabled = !audioMuted.value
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
    if (!localStream.value) return
    const tracks = localStream.value.getVideoTracks()
    if (tracks.length === 0) {
      emitNotice('当前为纯语音通话模式')
      return
    }
    videoMuted.value = !videoMuted.value
    for (const t of tracks) {
      t.enabled = !videoMuted.value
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

  async function handleIncomingSignal(peer: PeerDevice, rawContent: string) {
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
      void SharelibService.NotifyDesktopMessage(
        `${peer.name} 来电`,
        mediaType.value === 'video' ? '邀请你进行端到端加密视频通话' : '邀请你进行端到端加密语音通话',
        false,
        true,
      ).catch(() => {})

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

    if (sig.callId !== callId.value) return

    if (sig.kind === 'ringing') {
      if (phase.value === 'outgoing') {
        statusText.value = '对方设备响铃中…'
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
      if (sig.mediaType === 'audio') remoteVideoMuted.value = true
      return
    }

    if (sig.kind === 'accept' && phase.value === 'outgoing') {
      stopCallTone()
      if (ringTimeout) {
        clearTimeout(ringTimeout)
        ringTimeout = null
      }
      if (sig.mediaType === 'audio' && mediaType.value === 'video') {
        mediaType.value = 'audio'
        if (localStream.value) {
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
      } catch (err) {
        emitNotice(`建立连接失败: ${err instanceof Error ? err.message : String(err)}`)
        hangup()
      }
      return
    }

    if (sig.kind === 'offer' && sig.sdp) {
      try {
        const target = activePeer.value || peer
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
      } catch (err) {
        emitNotice(`应答失败: ${err instanceof Error ? err.message : String(err)}`)
        hangup()
      }
      return
    }

    if (sig.kind === 'answer' && sig.sdp && pc) {
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(sig.sdp))
        await flushPendingIce()
      } catch {
        // ignore
      }
      return
    }

    if (sig.kind === 'ice' && sig.candidate) {
      if (pc && pc.remoteDescription) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(sig.candidate))
        } catch {
          // ignore
        }
      } else {
        pendingIce.push(sig.candidate)
      }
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
    noticeToast,
    audioMuted,
    videoMuted,
    remoteAudioMuted,
    remoteVideoMuted,
    durationSeconds,
    formattedDuration,
    localStream,
    remoteStream,
    stats,
    qualityMode,
    codecStrategy,
    deviceCodecs,
    audioInputDevices,
    audioOutputDevices,
    selectedMicId,
    selectedSpeakerId,
    relayConfig,
    isInCall,
    setQualityMode,
    setCodecStrategy,
    refreshMediaDevices,
    switchMicrophone,
    setSpeakerDevice,
    saveRelayConfig,
    startCall,
    acceptIncomingCall,
    rejectIncomingCall,
    hangup,
    toggleMute,
    toggleCamera,
    handleIncomingSignal,
  }
})
