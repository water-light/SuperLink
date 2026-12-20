import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'

export interface SharelibMessageEvent {
  message: string
}

export interface SharelibErrorEvent {
  code: number
  error: string
}

export interface MDNSDevicePayload {
  id: string
  instance: string
  name: string
  host: string
  ip: string
  port: number
  platform: string
  deviceType: string
  fingerprint: string
  protocol: string
  version: string
  serviceType: string
  lastSeenMs: number
  ttl: number
}

export interface MDNSConfigOptions {
  deviceId?: string
  deviceName?: string
  platform?: string
  deviceType?: string
  fingerprint?: string
  protocol?: string
  port?: number
  serviceType?: string
  localIp?: string
  includeSelf?: boolean
}

export interface MDNSStartOptions extends MDNSConfigOptions {
  advertise?: boolean
  discover?: boolean
}

export interface MDNSUpdateConfigOptions extends MDNSConfigOptions {
  discoverable?: boolean
}

export interface MDNSScanOptions extends MDNSConfigOptions {
  timeoutMs?: number
}

export interface MDNSStatusResult {
  localIp: string
  advertising: boolean
  discovering: boolean
  serviceType?: string
}

export interface MDNSScanResult {
  devices: MDNSDevicePayload[]
  count: number
  localIp: string
}

export interface MDNSDevicesResult {
  devices: MDNSDevicePayload[]
  localIp: string
  advertising: boolean
  discovering: boolean
}

export interface MDNSDeviceLostEvent {
  id: string
}

export interface QUICStatusResult {
  running: boolean
  port: number
}

export interface QUICPingResult {
  addr: string
  rttMs: number
}

export interface QUICMessageResult {
  addr: string
  ack: string
}

export interface QUICSpeedProgressEvent {
  target: string
  phase: 'ping' | 'upload' | 'download' | 'done'
  instantMbps: number
  instantMBps: number
  avgMbps: number
  avgMBps: number
  bytesTransferred: number
  elapsedMs: number
  progress: number
  rttMs: number
}

export interface QUICSpeedResult {
  target: string
  direction: string
  rttMs: number
  uploadMbps: number
  uploadMBps: number
  uploadBytes: number
  downloadMbps: number
  downloadMBps: number
  downloadBytes: number
  streams: number
  durationMs: number
  timestampMs: number
}

export interface QUICPeerConnectedEvent {
  remoteAddr: string
}

export interface QUICIncomingMessageEvent {
  remoteAddr: string
  message: string
}

export interface QUICClipboardReceivedEvent {
  id: string
  remoteAddr: string
  senderId: string
  senderName: string
  content: string
  contentType: string
  openUrl: boolean
  autoCopy: boolean
  copiedToSystem: boolean
  openedInBrowser: boolean
  timestampMs: number
}

export interface QUICFileReceivedEvent {
  transferId: string
  remoteAddr: string
  senderId: string
  senderName: string
  fileName: string
  savedPath: string
  fileSize: number
  mimeType: string
  sha256: string
  syncToClipboard: boolean
  isImage: boolean
  timestampMs: number
}

export interface QUICFileSendResult {
  transferId: string
  fileName: string
  fileSize: number
  receivedBytes: number
  sha256: string
  avgMbps: number
  avgMBps: number
  elapsedMs: number
  ok: boolean
}

export interface QUICChatReceivedEvent {
  id: string
  remoteAddr: string
  senderId: string
  senderName: string
  senderPlatform: string
  content: string
  contentType: string
  replyToId?: string
  replyPreview?: string
  fileName?: string
  fileSize?: number
  mimeType?: string
  transferId?: string
  timestampMs: number
}

export interface QUICChatSendResult {
  id: string
  ok: boolean
  receivedAtMs: number
}

export interface P2PCandidate {
  t: 'lan' | 'ipv6' | 'upnp' | 'stun' | string
  a: string
  p: number
}

export interface P2PTicket {
  v: number
  id: string
  name: string
  pf: string
  fp: string
  nat: string
  port: number
  ts: number
  c: P2PCandidate[]
}

export interface P2PGatherResult {
  token: string
  ticket: P2PTicket
  localPort: number
  natType: string
  hasIpv6: boolean
  hasUpnp: boolean
  hasStun: boolean
  upnpExternal?: string
  stunMapped?: string[]
  publicIpv6Addrs?: string[]
  lanAddrs?: string[]
  keepaliveActive: boolean
  elapsedMs: number
}

export interface P2PConnectResult {
  ok: boolean
  deviceId: string
  deviceName: string
  platform: string
  certFp: string
  natType: string
  remoteAddr: string
  host: string
  port: number
  candidateType: string
  rttMs: number
  triedCount: number
  needsPunch?: boolean
  error?: string
}

export interface SystemClipboardChangedEvent {
  text: string
}

export interface PickedAndroidFile {
  uri: string
  name: string
  size: number
  mimeType: string
}

export interface QUICTransferProgressEvent {
  transferId: string
  direction: 'send' | 'receive'
  remoteAddr: string
  peerName: string
  fileName: string
  fileSize: number
  mimeType: string
  transferredBytes: number
  speedBytesPerSec: number
  avgMBps: number
  etaSeconds: number
  progress: number
  streams: number
  status: 'transferring' | 'completed' | 'failed' | 'cancelled'
  savedPath?: string
  errorMessage?: string
  syncToClipboard: boolean
  timestampMs: number
}

export interface SharelibPlugin {
  getVersion(): Promise<{ version: string }>
  greet(options: { name: string }): Promise<{ message: string }>
  connectClient(options: { endpoint: string }): Promise<{ endpoint: string }>
  echo(options: {
    text: string
    endpoint?: string
  }): Promise<{ echoed: string; byteLength: number; endpoint: string }>

  mdnsStart(options?: MDNSStartOptions): Promise<MDNSStatusResult>
  mdnsUpdateConfig(options?: MDNSUpdateConfigOptions): Promise<MDNSStatusResult>
  mdnsScan(options?: MDNSScanOptions): Promise<MDNSScanResult>
  mdnsTriggerQuery(): Promise<{ ok: boolean }>
  mdnsGetDevices(): Promise<MDNSDevicesResult>
  mdnsStop(options?: {
    stopAdvertise?: boolean
    stopDiscover?: boolean
  }): Promise<{ advertising: boolean; discovering: boolean }>

  quicStartServer(options?: { port?: number }): Promise<QUICStatusResult>
  quicStopServer(): Promise<{ running: boolean }>
  quicStatus(): Promise<QUICStatusResult>
  quicPing(options: { addr: string; timeoutMs?: number }): Promise<QUICPingResult>
  quicSendMessage(options: { addr: string; message: string }): Promise<QUICMessageResult>
  quicSendClipboard(options: {
    addr: string
    senderId?: string
    senderName?: string
    content: string
    contentType?: string
    openUrl?: boolean
    autoCopy?: boolean
  }): Promise<{ id: string; addr: string }>
  quicSendChat(options: {
    addr: string
    msgId?: string
    senderId?: string
    senderName?: string
    senderPlatform?: string
    content: string
    contentType?: string
    replyToId?: string
    replyPreview?: string
  }): Promise<QUICChatSendResult>
  pickFiles(options?: { mimeType?: string }): Promise<{ files: PickedAndroidFile[] }>
  quicSendFile(options: {
    addr: string
    transferId?: string
    filePath: string
    mimeType?: string
    senderId?: string
    senderName?: string
    syncToClipboard?: boolean
  }): Promise<QUICFileSendResult>
  quicSendUri(options: {
    addr: string
    uri: string
    transferId?: string
    fileName: string
    fileSize?: number
    mimeType?: string
    senderId?: string
    senderName?: string
    syncToClipboard?: boolean
  }): Promise<QUICFileSendResult>
  quicCancelTransfer(options: { transferId: string }): Promise<{ cancelled: boolean }>
  openLocalFile(options: { filePath: string; mimeType?: string }): Promise<{ ok: boolean }>
  setClipboardAutoSync(options: { enabled: boolean }): Promise<{ enabled: boolean }>
  getSystemClipboard(): Promise<{ text: string }>
  setSystemClipboard(options: { text: string }): Promise<{ ok: boolean }>
  openUrl(options: { url: string }): Promise<{ ok: boolean }>
  quicSpeedTest(options: {
    addr: string
    direction?: 'both' | 'upload' | 'download'
    durationMs?: number
    streams?: number
  }): Promise<QUICSpeedResult>

  p2pGatherTicket(options?: {
    deviceId?: string
    deviceName?: string
    platform?: string
    timeoutMs?: number
  }): Promise<P2PGatherResult>
  p2pStopKeepalive(): Promise<{ ok: boolean }>
  p2pParseTicket(options: { token: string }): Promise<P2PTicket>
  p2pConnect(options: { remoteToken: string; timeoutMs?: number }): Promise<P2PConnectResult>
  p2pPunch(options: { remoteToken: string; durationMs?: number }): Promise<P2PConnectResult>
  p2pCancelPunch(): Promise<{ cancelled: boolean }>
  scanQrCode(): Promise<{ text: string; cancelled: boolean }>
  notifyIncomingMessage(options: {
    title: string
    body: string
    playSound?: boolean
    showBanner?: boolean
  }): Promise<{ ok: boolean }>
  ensureMediaPermissions(options?: {
    video?: boolean
  }): Promise<{ granted: boolean; audio: boolean; video: boolean }>
  setCallAudioRoute(options: {
    active: boolean
    speaker: boolean
  }): Promise<{ ok: boolean; active?: boolean; speaker?: boolean; error?: string }>

  addListener(
    eventName: 'message',
    listenerFunc: (event: SharelibMessageEvent) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'error',
    listenerFunc: (event: SharelibErrorEvent) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'mdnsDeviceFound',
    listenerFunc: (event: MDNSDevicePayload) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'mdnsDeviceLost',
    listenerFunc: (event: MDNSDeviceLostEvent) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'mdnsError',
    listenerFunc: (event: SharelibErrorEvent) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'quicPeerConnected',
    listenerFunc: (event: QUICPeerConnectedEvent) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'quicMessage',
    listenerFunc: (event: QUICIncomingMessageEvent) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'quicError',
    listenerFunc: (event: SharelibErrorEvent) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'quicSpeedProgress',
    listenerFunc: (event: QUICSpeedProgressEvent) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'quicClipboardReceived',
    listenerFunc: (event: QUICClipboardReceivedEvent) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'quicFileReceived',
    listenerFunc: (event: QUICFileReceivedEvent) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'systemClipboardChanged',
    listenerFunc: (event: SystemClipboardChangedEvent) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'quicTransferProgress',
    listenerFunc: (event: QUICTransferProgressEvent) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'quicChatReceived',
    listenerFunc: (event: QUICChatReceivedEvent) => void,
  ): Promise<PluginListenerHandle>
}

export const Sharelib = registerPlugin<SharelibPlugin>('Sharelib')
