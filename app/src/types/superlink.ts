export type DevicePlatform = 'android' | 'ios' | 'windows' | 'macos' | 'linux'

export type DeviceFormFactor = 'phone' | 'tablet' | 'laptop' | 'desktop'

export type PeerStatus = 'online' | 'connecting' | 'connected' | 'offline'

export type PeerSource = 'mdns' | 'manual' | 'p2p' | 'history'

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
  pinned?: boolean
  fingerprint: string
  lastSeen: number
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
  networkName: string
}

export type TransferDirection = 'send' | 'receive'

export type TransferStatus = 'queued' | 'transferring' | 'completed' | 'failed' | 'cancelled'

export interface TransferTask {
  id: string
  peerId: string
  peerName: string
  peerAddr?: string
  fileName: string
  fileSize: number
  mimeType?: string
  transferredBytes: number
  speedBytesPerSec: number
  avgMBps?: number
  etaSeconds?: number
  streams?: number
  savedPath?: string
  sourceUri?: string
  sourcePath?: string
  syncToClipboard?: boolean
  direction: TransferDirection
  status: TransferStatus
  createdAt: number
  errorMessage?: string
}

export type ClipboardContentType = 'text' | 'url' | 'code' | 'otp' | 'image' | 'file'

export interface ClipboardEntry {
  id: string
  content: string
  type: ClipboardContentType
  sourcePeerId?: string
  sourcePeerName: string
  direction: 'incoming' | 'outgoing'
  createdAt: number
  copiedToSystem?: boolean
  openedInBrowser?: boolean
  otpCode?: string
  fileName?: string
  fileSize?: number
  savedPath?: string
  mimeType?: string
}

export type ThemePreference = 'auto' | 'ios' | 'material'

export type PeerFilterMode = 'all' | 'online' | 'trusted'

export type ChatMessageType =
  | 'text'
  | 'url'
  | 'code'
  | 'image'
  | 'file'
  | 'sticker'
  | 'custom_sticker'
  | 'call'

export type ChatDeliveryStatus = 'sending' | 'delivered' | 'read' | 'failed'

export interface ChatMessage {
  id: string
  peerId: string
  direction: 'outgoing' | 'incoming'
  senderName: string
  type: ChatMessageType
  content: string
  createdAt: number
  status: ChatDeliveryStatus
  readAt?: number
  readReceiptSent?: boolean
  errorMessage?: string
  replyToId?: string
  replyPreview?: string
  stickerEmoji?: string
  stickerLabel?: string
  stickerBg?: string
  previewDataUrl?: string
  fileName?: string
  fileSize?: number
  mimeType?: string
  savedPath?: string
  sourceUri?: string
  transferId?: string
  progress?: number
}

export interface ChatThreadMeta {
  peerId: string
  name: string
  platform: DevicePlatform
  ip: string
  port: number
  lastMessage: string
  lastAt: number
}

