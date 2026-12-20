export type DevicePlatform = 'android' | 'ios' | 'windows' | 'macos' | 'linux'

export type DeviceFormFactor = 'phone' | 'tablet' | 'laptop' | 'desktop'

export type PeerStatus = 'online' | 'connecting' | 'connected' | 'offline'

export type PeerSource = 'mdns' | 'manual' | 'p2p' | 'history'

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
  fileName?: string
  fileSize?: number
  mimeType?: string
  savedPath?: string
  sourcePath?: string
  previewDataUrl?: string
  transferId?: string
  progress?: number
  copiedToSystem?: boolean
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

