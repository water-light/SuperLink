import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'

export interface NativeWebRTCAvailableResult {
  available: boolean
  engine?: string
  videoCodecs?: string[]
  supportsAudioRed?: boolean
  error?: string
}

export interface NativeStartSessionOptions {
  callId: string
  video: boolean
  speaker: boolean
  codecStrategy?: 'weak_net' | 'power_save'
  iceServers?: RTCIceServer[]
}

export interface NativeStartSessionResult {
  hasAudio: boolean
  hasVideo: boolean
  facingMode: 'user' | 'environment'
}

export interface NativeSdpPayload {
  type: 'offer' | 'answer'
  sdp: string
}

export interface NativeIceCandidatePayload {
  candidate: string
  sdpMid?: string | null
  sdpMLineIndex?: number | null
}

export interface NativeIceCandidateEvent {
  callId: string
  candidate: string
  sdpMid: string
  sdpMLineIndex: number
}

export interface NativeConnectionStateEvent {
  callId: string
  iceState: string
  connectionState: string
}

export interface NativeRemoteVideoStateEvent {
  callId: string
  hasVideo: boolean
  width: number
  height: number
}

export interface NativeVideoLayoutOptions {
  visible: boolean
  showRemote: boolean
  showLocal: boolean
  topInsetPx?: number
  pipTop?: number
  pipRight?: number
  pipWidth?: number
  pipHeight?: number
}

export interface NativeQualityProfileOptions {
  maxBitrateBps: number
  maxFramerate: number
  scaleResolutionDownBy: number
  scalabilityMode?: string
  degradationPreference?: string
}

export interface NativeStatsResult {
  localCandidateType?: string
  remoteCandidateType?: string
  remoteAddress?: string
  rttMs?: number
  jitterMs?: number
  availableOutgoingKbps?: number
  bytesReceived?: number
  bytesSent?: number
  packetsReceived?: number
  packetsLost?: number
  remoteLossRatio?: number
  frameWidth?: number
  frameHeight?: number
  audioCodec?: string
  videoCodec?: string
  videoSvcMode?: string
  localAudioLevel?: number
  remoteAudioLevel?: number
}

export interface NativeWebRTCPlugin {
  isAvailable(): Promise<NativeWebRTCAvailableResult>
  startSession(options: NativeStartSessionOptions): Promise<NativeStartSessionResult>
  createOffer(): Promise<NativeSdpPayload>
  createAnswer(): Promise<NativeSdpPayload>
  setLocalDescription(options: NativeSdpPayload): Promise<{ ok: boolean }>
  setRemoteDescription(options: NativeSdpPayload): Promise<{ ok: boolean }>
  addIceCandidate(options: NativeIceCandidatePayload): Promise<{ ok: boolean }>
  setAudioMuted(options: { muted: boolean }): Promise<{ ok: boolean }>
  setVideoMuted(options: { muted: boolean }): Promise<{ ok: boolean }>
  setSpeaker(options: { speaker: boolean }): Promise<{ ok: boolean; speaker?: boolean }>
  switchCamera(): Promise<{ ok: boolean; facingMode: 'user' | 'environment' }>
  setVideoLayout(options: NativeVideoLayoutOptions): Promise<{ ok: boolean }>
  applyQualityProfile(options: NativeQualityProfileOptions): Promise<{ ok: boolean; svcMode?: string }>
  getStats(): Promise<NativeStatsResult>
  endSession(): Promise<{ ok: boolean }>

  addListener(
    eventName: 'iceCandidate',
    listenerFunc: (event: NativeIceCandidateEvent) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'connectionState',
    listenerFunc: (event: NativeConnectionStateEvent) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'remoteVideoState',
    listenerFunc: (event: NativeRemoteVideoStateEvent) => void,
  ): Promise<PluginListenerHandle>
}

export const NativeWebRTC = registerPlugin<NativeWebRTCPlugin>('NativeWebRTC')

