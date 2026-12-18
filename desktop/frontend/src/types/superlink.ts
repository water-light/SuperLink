export type DevicePlatform = 'android' | 'ios' | 'windows' | 'macos' | 'linux'

export type DeviceFormFactor = 'phone' | 'tablet' | 'laptop' | 'desktop'

export type PeerStatus = 'online' | 'connecting' | 'connected' | 'offline'

export type PeerSource = 'mdns' | 'manual' | 'history'

export type PeerFilterMode = 'all' | 'online' | 'trusted'

export interface PeerDevice {
  id: string
  name: string
  deviceType: DeviceFormFactor
  platform: DevicePlatform
  ip: string
  port: number
  protocol: 'QUIC' | 'TCP'
  latencyMs?: number
  status: PeerStatus
  trusted: boolean
  pinned: boolean
  fingerprint: string
  lastSeen: number
  ttl?: number
  source: PeerSource
}

export interface LocalDeviceInfo {
  id: string
  name: string
  deviceType: DeviceFormFactor
  platform: DevicePlatform
  ip: string
  port: number
  discoverable: boolean
  fingerprint: string
}

export type ClipboardItemType = 'text' | 'url' | 'code' | 'otp' | 'image' | 'file'

export interface ClipboardItem {
  id: string
  type: ClipboardItemType
  content: string
  targetName: string
  direction: 'incoming' | 'outgoing'
  createdAt: number
  copiedToSystem?: boolean
  copiedAsImage?: boolean
  openedInBrowser?: boolean
  otpCode?: string
  fileName?: string
  fileSize?: number
  savedPath?: string
  mimeType?: string
  previewDataUrl?: string
}

export type TransferStatus = 'queued' | 'transferring' | 'completed' | 'failed' | 'cancelled'

export interface DesktopTransferTask {
  id: string
  direction: 'send' | 'receive'
  peerName: string
  peerAddr?: string
  fileName: string
  fileSize: number
  mimeType?: string
  transferredBytes: number
  speedBytesPerSec: number
  avgMBps: number
  etaSeconds: number
  progress: number
  streams: number
  status: TransferStatus
  savedPath?: string
  sourcePath?: string
  errorMessage?: string
  createdAt: number
}

