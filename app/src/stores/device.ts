import { computed, ref } from 'vue'
import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import { defineStore } from 'pinia'
import {
  Sharelib,
  type MDNSDevicePayload,
  type P2PConnectResult,
  type QUICSpeedProgressEvent,
  type QUICSpeedResult,
} from '@/plugins/sharelib'
import type {
  DeviceFormFactor,
  DevicePlatform,
  LocalDeviceInfo,
  PeerDevice,
  PeerFilterMode,
} from '@/types/superlink'
import { createShortId } from '@/utils/format'

export function formatHostPort(host: string, port: number): string {
  const clean = (host || '').trim()
  if (!clean) return `:${port}`
  if (clean.includes(':') && !clean.startsWith('[')) {
    return `[${clean}]:${port}`
  }
  return `${clean}:${port}`
}

const LOCAL_DEVICE_KEY = 'superlink:local-device:v1'
const TRUSTED_PEERS_KEY = 'superlink:trusted-peers:v1'

function detectPlatform(): DevicePlatform {
  const capPlatform = Capacitor.getPlatform()
  if (capPlatform === 'android' || capPlatform === 'ios') return capPlatform
  const ua = navigator.userAgent.toLowerCase()
  if (ua.includes('android')) return 'android'
  if (ua.includes('iphone') || ua.includes('ipad')) return 'ios'
  if (ua.includes('mac')) return 'macos'
  if (ua.includes('win')) return 'windows'
  return 'linux'
}

function detectFormFactor(platform: DevicePlatform): DeviceFormFactor {
  if (platform === 'android' || platform === 'ios') return 'phone'
  return 'laptop'
}

function defaultDeviceName(platform: DevicePlatform): string {
  switch (platform) {
    case 'android':
      return 'Android 手机'
    case 'ios':
      return 'iPhone'
    case 'windows':
      return 'Windows 工作站'
    case 'macos':
      return 'MacBook'
    case 'linux':
      return 'Linux 节点'
  }
}

function normalizePlatform(value?: string): DevicePlatform {
  switch ((value || '').toLowerCase()) {
    case 'android':
      return 'android'
    case 'ios':
      return 'ios'
    case 'windows':
      return 'windows'
    case 'macos':
    case 'darwin':
      return 'macos'
    default:
      return 'linux'
  }
}

function normalizeFormFactor(value?: string, platform?: DevicePlatform): DeviceFormFactor {
  switch ((value || '').toLowerCase()) {
    case 'phone':
      return 'phone'
    case 'tablet':
      return 'tablet'
    case 'laptop':
      return 'laptop'
    case 'desktop':
      return 'desktop'
    default:
      return platform === 'android' || platform === 'ios' ? 'phone' : 'desktop'
  }
}

function createFingerprint(): string {
  const hex = () => Math.floor(0x1000 + Math.random() * 0xefff).toString(16).toUpperCase()
  return `${hex()}-${hex()}`
}

function loadLocalDevice(): LocalDeviceInfo {
  const platform = detectPlatform()
  const fallback: LocalDeviceInfo = {
    id: createShortId('self'),
    name: defaultDeviceName(platform),
    deviceType: detectFormFactor(platform),
    platform,
    ip: Capacitor.isNativePlatform() ? '0.0.0.0' : '192.168.1.108',
    port: 4433,
    discoverable: true,
    fingerprint: createFingerprint(),
    networkName: 'LAN · Wi-Fi',
  }

  try {
    const raw = localStorage.getItem(LOCAL_DEVICE_KEY)
    if (!raw) {
      localStorage.setItem(LOCAL_DEVICE_KEY, JSON.stringify(fallback))
      return fallback
    }
    const parsed = JSON.parse(raw) as Partial<LocalDeviceInfo>
    return {
      ...fallback,
      ...parsed,
    }
  } catch {
    return fallback
  }
}

function loadTrustedIds(): Set<string> {
  try {
    const raw = localStorage.getItem(TRUSTED_PEERS_KEY)
    if (!raw) {
      return Capacitor.isNativePlatform()
        ? new Set()
        : new Set(['peer_macbook', 'peer_windows'])
    }
    return new Set(JSON.parse(raw) as string[])
  } catch {
    return new Set()
  }
}

function createInitialPeers(trustedIds: Set<string>): PeerDevice[] {
  // 原生端使用真实 mDNS 发现，不注入模拟设备；Web 预览保留示例数据
  if (Capacitor.isNativePlatform()) {
    return []
  }
  const now = Date.now()
  return [
    {
      id: 'peer_macbook',
      name: 'MacBook Pro 14',
      deviceType: 'laptop',
      platform: 'macos',
      ip: '192.168.1.24',
      port: 4433,
      protocol: 'QUIC',
      latencyMs: 6,
      status: 'connected',
      trusted: trustedIds.has('peer_macbook'),
      pinned: true,
      fingerprint: '8A3C-41D9',
      lastSeen: now,
      source: 'mdns',
    },
    {
      id: 'peer_windows',
      name: 'Studio-PC (Win11)',
      deviceType: 'desktop',
      platform: 'windows',
      ip: '192.168.1.36',
      port: 4433,
      protocol: 'QUIC',
      latencyMs: 11,
      status: 'online',
      trusted: trustedIds.has('peer_windows'),
      pinned: false,
      fingerprint: '3E7B-902F',
      lastSeen: now - 12_000,
      source: 'mdns',
    },
    {
      id: 'peer_pad',
      name: '小米平板 6 Pro',
      deviceType: 'tablet',
      platform: 'android',
      ip: '192.168.1.57',
      port: 4433,
      protocol: 'QUIC',
      latencyMs: 18,
      status: 'online',
      trusted: trustedIds.has('peer_pad'),
      pinned: false,
      fingerprint: 'C512-7E4A',
      lastSeen: now - 25_000,
      source: 'mdns',
    },
    {
      id: 'peer_nas',
      name: 'Debian-HomeLab',
      deviceType: 'desktop',
      platform: 'linux',
      ip: '192.168.1.12',
      port: 4433,
      protocol: 'QUIC',
      status: 'offline',
      trusted: trustedIds.has('peer_nas'),
      pinned: false,
      fingerprint: '4D90-18BA',
      lastSeen: now - 3_600_000,
      source: 'history',
    },
  ]
}

export const useDeviceStore = defineStore('device', () => {
  const trustedIds = loadTrustedIds()
  const localDevice = ref<LocalDeviceInfo>(loadLocalDevice())
  const peers = ref<PeerDevice[]>(createInitialPeers(trustedIds))

  const isScanning = ref(false)
  const lastScanAt = ref<number>(Date.now())
  const searchQuery = ref('')
  const filterMode = ref<PeerFilterMode>('all')

  const mdnsReady = ref(false)
  const mdnsAdvertising = ref(false)
  const mdnsDiscovering = ref(false)
  const mdnsError = ref<string | null>(null)

  const quicServerRunning = ref(false)
  const quicServerPort = ref(0)
  const speedTesting = ref(false)
  const speedTargetPeerId = ref<string | null>(null)
  const speedProgress = ref<QUICSpeedProgressEvent | null>(null)
  const speedResultByPeer = ref<Record<string, QUICSpeedResult>>({})
  const lastQuicMessage = ref<{ remoteAddr: string; message: string; at: number } | null>(null)

  let scanTimer: ReturnType<typeof setTimeout> | null = null
  const mdnsListeners: PluginListenerHandle[] = []
  let mdnsInitPromise: Promise<void> | null = null

  function saveLocalDevice() {
    try {
      localStorage.setItem(LOCAL_DEVICE_KEY, JSON.stringify(localDevice.value))
    } catch {
      // Ignore storage failures
    }
  }

  function saveTrustedPeers() {
    try {
      const ids = peers.value.filter((p) => p.trusted).map((p) => p.id)
      localStorage.setItem(TRUSTED_PEERS_KEY, JSON.stringify(ids))
    } catch {
      // Ignore storage failures
    }
  }

  function buildMdnsOptions() {
    const dev = localDevice.value
    return {
      deviceId: dev.id,
      deviceName: dev.name,
      platform: dev.platform,
      deviceType: dev.deviceType,
      fingerprint: dev.fingerprint,
      protocol: 'QUIC',
      port: dev.port,
    }
  }

  function applyLocalIp(ip?: string) {
    if (!ip || ip === '0.0.0.0' || ip === '127.0.0.1') return
    if (localDevice.value.ip !== ip) {
      localDevice.value = {
        ...localDevice.value,
        ip,
      }
      saveLocalDevice()
    }
  }

  function upsertMdnsPeer(payload: MDNSDevicePayload) {
    if (!payload?.id || !payload.ip) return
    const now = payload.lastSeenMs || Date.now()
    const platform = normalizePlatform(payload.platform)
    const deviceType = normalizeFormFactor(payload.deviceType, platform)
    const protocol: 'QUIC' | 'TCP' =
      (payload.protocol || '').toUpperCase() === 'TCP' ? 'TCP' : 'QUIC'

    const existing = peers.value.find((p) => p.id === payload.id)
    if (existing) {
      existing.name = payload.name || existing.name
      existing.ip = payload.ip
      existing.port = payload.port || existing.port
      existing.platform = platform
      existing.deviceType = deviceType
      existing.protocol = protocol
      if (payload.fingerprint) {
        existing.fingerprint = payload.fingerprint
      }
      if (existing.status === 'offline') {
        existing.status = 'online'
      }
      existing.lastSeen = now
      existing.source = 'mdns'
      return
    }

    const created: PeerDevice = {
      id: payload.id,
      name: payload.name || payload.instance || `节点 (${payload.ip})`,
      deviceType,
      platform,
      ip: payload.ip,
      port: payload.port || 4433,
      protocol,
      status: 'online',
      trusted: trustedIds.has(payload.id),
      pinned: false,
      fingerprint: payload.fingerprint || '----',
      lastSeen: now,
      source: 'mdns',
    }
    peers.value.unshift(created)
  }

  function markMdnsPeerLost(peerId: string) {
    if (!peerId) return
    const target = peers.value.find((p) => p.id === peerId)
    if (!target) return
    target.status = 'offline'
  }

  async function initMdns(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return
    if (mdnsReady.value) return
    if (mdnsInitPromise) return mdnsInitPromise

    mdnsInitPromise = (async () => {
      try {
        mdnsError.value = null
        if (mdnsListeners.length === 0) {
          mdnsListeners.push(
            await Sharelib.addListener('mdnsDeviceFound', (device) => {
              upsertMdnsPeer(device)
            }),
            await Sharelib.addListener('mdnsDeviceLost', (event) => {
              markMdnsPeerLost(event.id)
            }),
            await Sharelib.addListener('mdnsError', (event) => {
              mdnsError.value = `(${event.code}) ${event.error}`
            }),
            await Sharelib.addListener('quicSpeedProgress', (progress) => {
              speedProgress.value = progress
            }),
            await Sharelib.addListener('quicMessage', (event) => {
              lastQuicMessage.value = {
                remoteAddr: event.remoteAddr,
                message: event.message,
                at: Date.now(),
              }
            }),
          )
        }

        // 启动本地 QUIC 服务端，随时响应同局域网设备的连接、消息与测速
        try {
          const quicStatus = await Sharelib.quicStartServer({ port: localDevice.value.port })
          quicServerRunning.value = quicStatus.running
          quicServerPort.value = quicStatus.port
        } catch (qErr) {
          mdnsError.value = qErr instanceof Error ? qErr.message : String(qErr)
        }

        const status = await Sharelib.mdnsStart({
          ...buildMdnsOptions(),
          advertise: localDevice.value.discoverable,
          discover: true,
        })
        applyLocalIp(status.localIp)
        mdnsAdvertising.value = status.advertising
        mdnsDiscovering.value = status.discovering
        mdnsReady.value = true

        const snapshot = await Sharelib.mdnsGetDevices()
        applyLocalIp(snapshot.localIp)
        for (const dev of snapshot.devices || []) {
          upsertMdnsPeer(dev)
        }
      } catch (err) {
        mdnsError.value = err instanceof Error ? err.message : String(err)
      } finally {
        mdnsInitPromise = null
      }
    })()

    return mdnsInitPromise
  }

  async function teardownMdns() {
    for (const handle of mdnsListeners) {
      void handle.remove()
    }
    mdnsListeners.length = 0
    if (Capacitor.isNativePlatform() && mdnsReady.value) {
      try {
        await Sharelib.mdnsStop({ stopAdvertise: true, stopDiscover: true })
        await Sharelib.quicStopServer()
      } catch {
        // Ignore stop failures on teardown
      }
    }
    mdnsReady.value = false
    mdnsAdvertising.value = false
    mdnsDiscovering.value = false
    quicServerRunning.value = false
    quicServerPort.value = 0
  }

  const onlinePeers = computed(() =>
    peers.value.filter((p) => p.status !== 'offline'),
  )

  const connectedPeers = computed(() =>
    peers.value.filter((p) => p.status === 'connected'),
  )

  const onlineCount = computed(() => onlinePeers.value.length)

  const filteredPeers = computed(() => {
    const q = searchQuery.value.trim().toLowerCase()
    const list = peers.value.filter((peer) => {
      if (filterMode.value === 'online' && peer.status === 'offline') return false
      if (filterMode.value === 'trusted' && !peer.trusted) return false
      if (!q) return true
      return (
        peer.name.toLowerCase().includes(q) ||
        peer.ip.toLowerCase().includes(q) ||
        peer.platform.toLowerCase().includes(q) ||
        peer.fingerprint.toLowerCase().includes(q)
      )
    })

    // 排序：置顶 > 已连接/在线 > 离线，同级按最后活跃时间降序
    const statusWeight = (status: PeerDevice['status']) => {
      if (status === 'connected') return 3
      if (status === 'connecting') return 2
      if (status === 'online') return 1
      return 0
    }

    return [...list].sort((a, b) => {
      const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
      if (pinDiff !== 0) return pinDiff
      const statusDiff = statusWeight(b.status) - statusWeight(a.status)
      if (statusDiff !== 0) return statusDiff
      return b.lastSeen - a.lastSeen
    })
  })

  function stopScan() {
    if (scanTimer) {
      clearTimeout(scanTimer)
      scanTimer = null
    }
    isScanning.value = false
  }

  /**
   * 触发局域网 mDNS 扫描：
   * - 原生端调用 sharelib.aar 的 mDNS 广播发现与主动查询；
   * - Web 浏览器保留模拟刷新便于界面预览。
   */
  async function startScan() {
    if (Capacitor.isNativePlatform()) {
      if (isScanning.value) return
      isScanning.value = true
      mdnsError.value = null
      try {
        await initMdns()
        const res = await Sharelib.mdnsScan({
          ...buildMdnsOptions(),
          timeoutMs: 2200,
        })
        applyLocalIp(res.localIp)
        const respondedIds = new Set<string>()
        for (const dev of res.devices || []) {
          respondedIds.add(dev.id)
          upsertMdnsPeer(dev)
        }
        for (const peer of peers.value) {
          if (peer.source === 'mdns' && peer.status !== 'offline' && !respondedIds.has(peer.id)) {
            peer.status = 'offline'
          }
        }
        lastScanAt.value = Date.now()
      } catch (err) {
        mdnsError.value = err instanceof Error ? err.message : String(err)
      } finally {
        isScanning.value = false
      }
      return
    }

    if (scanTimer) {
      clearTimeout(scanTimer)
      scanTimer = null
    }
    isScanning.value = true

    scanTimer = setTimeout(() => {
      const now = Date.now()
      peers.value = peers.value.map((peer) => {
        if (peer.status === 'offline') return peer
        return {
          ...peer,
          latencyMs: Math.max(2, (peer.latencyMs ?? 12) + Math.floor(Math.random() * 5 - 2)),
          lastSeen: now,
        }
      })
      lastScanAt.value = now
      isScanning.value = false
      scanTimer = null
    }, 1500)
  }

  async function connectPeer(peerId: string) {
    const target = peers.value.find((p) => p.id === peerId)
    if (!target || target.status === 'connected' || target.status === 'connecting') return
    target.status = 'connecting'

    if (Capacitor.isNativePlatform()) {
      try {
        const res = await Sharelib.quicPing({
          addr: formatHostPort(target.ip, target.port),
          timeoutMs: 3500,
        })
        const current = peers.value.find((p) => p.id === peerId)
        if (!current) return
        current.status = 'connected'
        current.latencyMs = Math.max(1, Math.round(res.rttMs))
        current.lastSeen = Date.now()
      } catch {
        const current = peers.value.find((p) => p.id === peerId)
        if (current) {
          current.status = 'offline'
        }
      }
      return
    }

    setTimeout(() => {
      const current = peers.value.find((p) => p.id === peerId)
      if (!current) return
      current.status = 'connected'
      current.latencyMs = current.latencyMs ?? 9
      current.lastSeen = Date.now()
    }, 550)
  }

  async function sendQuicText(peerId: string, text: string): Promise<string> {
    const target = peers.value.find((p) => p.id === peerId)
    if (!target) throw new Error('设备不存在')
    if (!Capacitor.isNativePlatform()) {
      return `ACK: ${text}`
    }
    const res = await Sharelib.quicSendMessage({
      addr: formatHostPort(target.ip, target.port),
      message: text,
    })
    target.status = 'connected'
    target.lastSeen = Date.now()
    return res.ack
  }

  async function runPeerSpeedTest(
    peerId: string,
    direction: 'both' | 'upload' | 'download' = 'both',
    durationMs = 3000,
    streams = 4,
  ): Promise<QUICSpeedResult> {
    const target = peers.value.find((p) => p.id === peerId)
    if (!target) throw new Error('设备不存在')
    if (!Capacitor.isNativePlatform()) {
      throw new Error('请在 Android 端运行原生 QUIC 测速')
    }
    if (speedTesting.value) {
      throw new Error('测速正在进行中')
    }

    speedTesting.value = true
    speedTargetPeerId.value = peerId
    speedProgress.value = {
      target: formatHostPort(target.ip, target.port),
      phase: 'ping',
      instantMbps: 0,
      instantMBps: 0,
      avgMbps: 0,
      avgMBps: 0,
      bytesTransferred: 0,
      elapsedMs: 0,
      progress: 5,
      rttMs: 0,
    }

    try {
      const result = await Sharelib.quicSpeedTest({
        addr: formatHostPort(target.ip, target.port),
        direction,
        durationMs,
        streams,
      })
      speedResultByPeer.value = {
        ...speedResultByPeer.value,
        [peerId]: result,
      }
      target.status = 'connected'
      target.latencyMs = Math.max(1, Math.round(result.rttMs))
      target.lastSeen = Date.now()
      return result
    } finally {
      speedTesting.value = false
      speedTargetPeerId.value = null
    }
  }

  function disconnectPeer(peerId: string) {
    const target = peers.value.find((p) => p.id === peerId)
    if (!target) return
    target.status = 'online'
  }

  function addManualPeer(payload: { ip: string; port: number; name?: string }): PeerDevice {
    const cleanIp = payload.ip.trim()
    const existing = peers.value.find((p) => p.ip === cleanIp && p.port === payload.port)
    const now = Date.now()

    if (existing) {
      if (payload.name?.trim()) existing.name = payload.name.trim()
      existing.status = 'connected'
      existing.lastSeen = now
      return existing
    }

    const created: PeerDevice = {
      id: createShortId('peer'),
      name: payload.name?.trim() || `直连节点 (${cleanIp})`,
      deviceType: 'desktop',
      platform: 'linux',
      ip: cleanIp,
      port: payload.port,
      protocol: 'QUIC',
      latencyMs: 8,
      status: 'connected',
      trusted: false,
      pinned: false,
      fingerprint: createFingerprint(),
      lastSeen: now,
      source: 'manual',
    }
    peers.value.unshift(created)
    return created
  }

  function addP2PPeer(res: P2PConnectResult): PeerDevice {
    const cleanHost = (res.host || '').trim()
    const port = res.port || 4433
    const platform = normalizePlatform(res.platform)
    const deviceType = normalizeFormFactor(undefined, platform)
    const fpShort = res.certFp
      ? `${res.certFp.slice(0, 4)}-${res.certFp.slice(4, 8)}`.toUpperCase()
      : createFingerprint()
    const now = Date.now()

    const existing = peers.value.find(
      (p) => (res.deviceId && p.id === res.deviceId) || (p.ip === cleanHost && p.port === port),
    )
    if (existing) {
      existing.name = res.deviceName || existing.name
      existing.ip = cleanHost || existing.ip
      existing.port = port
      existing.platform = platform
      existing.deviceType = deviceType
      existing.status = 'connected'
      existing.latencyMs = Math.max(1, Math.round(res.rttMs || 1))
      existing.fingerprint = fpShort
      existing.lastSeen = now
      existing.source = 'p2p'
      return existing
    }

    const created: PeerDevice = {
      id: res.deviceId || createShortId('p2p'),
      name: res.deviceName || `P2P 节点 (${cleanHost})`,
      deviceType,
      platform,
      ip: cleanHost,
      port,
      protocol: 'QUIC',
      latencyMs: Math.max(1, Math.round(res.rttMs || 1)),
      status: 'connected',
      trusted: false,
      pinned: false,
      fingerprint: fpShort,
      lastSeen: now,
      source: 'p2p',
    }
    peers.value.unshift(created)
    return created
  }

  function toggleTrust(peerId: string) {
    const target = peers.value.find((p) => p.id === peerId)
    if (!target) return
    target.trusted = !target.trusted
    saveTrustedPeers()
  }

  function togglePin(peerId: string) {
    const target = peers.value.find((p) => p.id === peerId)
    if (!target) return
    target.pinned = !target.pinned
  }

  function removePeer(peerId: string) {
    peers.value = peers.value.filter((p) => p.id !== peerId)
    saveTrustedPeers()
  }

  function updateLocalDevice(patch: Partial<Pick<LocalDeviceInfo, 'name' | 'discoverable' | 'port'>>) {
    localDevice.value = {
      ...localDevice.value,
      ...patch,
    }
    saveLocalDevice()

    if (Capacitor.isNativePlatform()) {
      if (patch.port !== undefined) {
        void Sharelib.quicStartServer({ port: localDevice.value.port })
          .then((qs) => {
            quicServerRunning.value = qs.running
            quicServerPort.value = qs.port
          })
          .catch(() => {})
      }
      void Sharelib.mdnsUpdateConfig({
        ...buildMdnsOptions(),
        discoverable: localDevice.value.discoverable,
      })
        .then((status) => {
          applyLocalIp(status.localIp)
          mdnsAdvertising.value = status.advertising
          mdnsDiscovering.value = status.discovering
        })
        .catch((err) => {
          mdnsError.value = err instanceof Error ? err.message : String(err)
        })
    }
  }

  function getPeerById(peerId: string): PeerDevice | undefined {
    return peers.value.find((p) => p.id === peerId)
  }

  return {
    localDevice,
    peers,
    isScanning,
    lastScanAt,
    searchQuery,
    filterMode,
    mdnsReady,
    mdnsAdvertising,
    mdnsDiscovering,
    mdnsError,
    quicServerRunning,
    quicServerPort,
    speedTesting,
    speedTargetPeerId,
    speedProgress,
    speedResultByPeer,
    lastQuicMessage,
    onlinePeers,
    connectedPeers,
    onlineCount,
    filteredPeers,
    initMdns,
    teardownMdns,
    startScan,
    stopScan,
    connectPeer,
    disconnectPeer,
    sendQuicText,
    runPeerSpeedTest,
    addManualPeer,
    addP2PPeer,
    toggleTrust,
    togglePin,
    removePeer,
    updateLocalDevice,
    getPeerById,
  }
})
