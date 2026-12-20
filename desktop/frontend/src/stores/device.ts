import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { Events } from '@wailsio/runtime'
import * as SharelibService from '../../bindings/superlink_desktop/sharelibservice'
import * as AppEvents from '../../bindings/events'
import type {
  MDNSDevice,
  P2PConnectResult,
  QUICSpeedProgress,
  QUICSpeedResult,
} from '../../bindings/share_lib/models'
import type {
  DeviceFormFactor,
  DevicePlatform,
  LocalDeviceInfo,
  PeerDevice,
  PeerFilterMode,
} from '../types/superlink'

const LOCAL_DEVICE_KEY = 'superlink-desktop:local-device:v1'
const TRUSTED_PEERS_KEY = 'superlink-desktop:trusted-peers:v1'

export function formatHostPort(host: string, port: number): string {
  const clean = (host || '').trim()
  if (!clean) return `:${port}`
  if (clean.includes(':') && !clean.startsWith('[')) {
    return `[${clean}]:${port}`
  }
  return `${clean}:${port}`
}

function createShortId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8)
  const ts = Date.now().toString(36).slice(-4)
  return `${prefix}_${ts}${rand}`
}

function createFingerprint(): string {
  const hex = () => Math.floor(0x1000 + Math.random() * 0xefff).toString(16).toUpperCase()
  return `${hex()}-${hex()}`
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

function loadLocalDevice(): LocalDeviceInfo {
  const fallback: LocalDeviceInfo = {
    id: createShortId('desktop'),
    name: 'SuperLink Desktop',
    deviceType: 'desktop',
    platform: 'windows',
    ip: '0.0.0.0',
    port: 4433,
    discoverable: true,
    fingerprint: createFingerprint(),
  }

  try {
    const raw = localStorage.getItem(LOCAL_DEVICE_KEY)
    if (!raw) {
      localStorage.setItem(LOCAL_DEVICE_KEY, JSON.stringify(fallback))
      return fallback
    }
    const parsed = JSON.parse(raw) as Partial<LocalDeviceInfo>
    return { ...fallback, ...parsed }
  } catch {
    return fallback
  }
}

function loadTrustedIds(): Set<string> {
  try {
    const raw = localStorage.getItem(TRUSTED_PEERS_KEY)
    if (!raw) return new Set()
    return new Set(JSON.parse(raw) as string[])
  } catch {
    return new Set()
  }
}

export const useDeviceStore = defineStore('device', () => {
  const trustedIds = loadTrustedIds()
  const localDevice = ref<LocalDeviceInfo>(loadLocalDevice())
  const peers = ref<PeerDevice[]>([])

  const isScanning = ref(false)
  const lastScanAt = ref<number>(Date.now())
  const searchQuery = ref('')
  const filterMode = ref<PeerFilterMode>('all')

  const mdnsReady = ref(false)
  const mdnsAdvertising = ref(false)
  const mdnsDiscovering = ref(false)
  const mdnsError = ref<string | null>(null)
  const includeSelf = ref(false)

  const quicServerRunning = ref(false)
  const quicServerPort = ref(0)
  const speedTesting = ref(false)
  const speedTargetPeerId = ref<string | null>(null)
  const speedProgress = ref<QUICSpeedProgress | null>(null)
  const speedResultByPeer = ref<Record<string, QUICSpeedResult>>({})

  const unsubscribers: Array<() => void> = []
  let initPromise: Promise<void> | null = null

  function saveLocalDevice() {
    try {
      localStorage.setItem(LOCAL_DEVICE_KEY, JSON.stringify(localDevice.value))
    } catch {
      // ignore storage errors
    }
  }

  function saveTrustedPeers() {
    try {
      const ids = peers.value.filter((p) => p.trusted).map((p) => p.id)
      localStorage.setItem(TRUSTED_PEERS_KEY, JSON.stringify(ids))
    } catch {
      // ignore storage errors
    }
  }

  function applyLocalIp(ip?: string) {
    if (!ip || ip === '0.0.0.0' || ip === '127.0.0.1') return
    if (localDevice.value.ip !== ip) {
      localDevice.value = { ...localDevice.value, ip }
      saveLocalDevice()
    }
  }

  function buildMdnsBaseConfig() {
    const d = localDevice.value
    return {
      deviceId: d.id,
      deviceName: d.name,
      platform: d.platform,
      deviceType: d.deviceType,
      fingerprint: d.fingerprint,
      protocol: 'QUIC',
      port: d.port,
      serviceType: '_superlink._udp',
      localIp: '',
      includeSelf: includeSelf.value,
    }
  }

  function upsertMdnsPeer(payload: MDNSDevice) {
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
      if (payload.fingerprint) existing.fingerprint = payload.fingerprint
      if (existing.status === 'offline') existing.status = 'online'
      existing.lastSeen = now
      existing.ttl = payload.ttl
      existing.source = 'mdns'
      return
    }

    peers.value.unshift({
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
      ttl: payload.ttl,
      source: 'mdns',
    })
  }

  function markPeerLost(peerId: string) {
    if (!peerId) return
    const target = peers.value.find((p) => p.id === peerId)
    if (target) {
      target.status = 'offline'
    }
  }

  async function initMdns(): Promise<void> {
    if (mdnsReady.value) return
    if (initPromise) return initPromise

    initPromise = (async () => {
      try {
        mdnsError.value = null

        const host = await SharelibService.GetHostInfo()
        const isDefaultName =
          !localDevice.value.name || localDevice.value.name === 'SuperLink Desktop'
        localDevice.value = {
          ...localDevice.value,
          name: isDefaultName && host.hostname ? host.hostname : localDevice.value.name,
          platform: normalizePlatform(host.platform),
          deviceType: normalizeFormFactor(host.deviceType, normalizePlatform(host.platform)),
          ip: host.localIp || localDevice.value.ip,
        }
        saveLocalDevice()

        if (unsubscribers.length === 0) {
          unsubscribers.push(
            Events.On(AppEvents.MdnsDeviceFound, (ev) => {
              const dev = ev.data as MDNSDevice
              upsertMdnsPeer(dev)
            }),
            Events.On(AppEvents.MdnsDeviceLost, (ev) => {
              const id = String(ev.data || '')
              markPeerLost(id)
            }),
            Events.On(AppEvents.MdnsError, (ev) => {
              const err = ev.data as { code?: number; error?: string }
              mdnsError.value = `(${err?.code ?? 0}) ${err?.error ?? ''}`
            }),
            Events.On(AppEvents.QuicSpeedProgress, (ev) => {
              speedProgress.value = ev.data as QUICSpeedProgress
            }),
          )
        }

        try {
          const qs = await SharelibService.QUICStartServer(localDevice.value.port)
          quicServerRunning.value = qs.running
          quicServerPort.value = qs.port
        } catch (qErr) {
          mdnsError.value = qErr instanceof Error ? qErr.message : String(qErr)
        }

        const status = await SharelibService.MDNSStart({
          ...buildMdnsBaseConfig(),
          advertise: localDevice.value.discoverable,
          discover: true,
        })
        applyLocalIp(status.localIp)
        mdnsAdvertising.value = status.advertising
        mdnsDiscovering.value = status.discovering
        mdnsReady.value = true

        const snapshot = await SharelibService.MDNSGetDevices()
        applyLocalIp(snapshot.localIp)
        for (const dev of snapshot.devices || []) {
          upsertMdnsPeer(dev)
        }
      } catch (err) {
        mdnsError.value = err instanceof Error ? err.message : String(err)
      } finally {
        initPromise = null
      }
    })()

    return initPromise
  }

  async function startScan() {
    if (isScanning.value) return
    isScanning.value = true
    mdnsError.value = null
    try {
      await initMdns()
      const res = await SharelibService.MDNSScan({
        ...buildMdnsBaseConfig(),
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
  }

  async function updateLocalDevice(
    patch: Partial<Pick<LocalDeviceInfo, 'name' | 'discoverable' | 'port'>>,
  ) {
    localDevice.value = { ...localDevice.value, ...patch }
    saveLocalDevice()

    try {
      if (patch.port !== undefined) {
        const qs = await SharelibService.QUICStartServer(localDevice.value.port)
        quicServerRunning.value = qs.running
        quicServerPort.value = qs.port
      }
      const status = await SharelibService.MDNSUpdateConfig({
        ...buildMdnsBaseConfig(),
        discoverable: localDevice.value.discoverable,
      })
      applyLocalIp(status.localIp)
      mdnsAdvertising.value = status.advertising
      mdnsDiscovering.value = status.discovering
    } catch (err) {
      mdnsError.value = err instanceof Error ? err.message : String(err)
    }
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
    const fpShort = res.certFp ? `${res.certFp.slice(0, 4)}-${res.certFp.slice(4, 8)}`.toUpperCase() : createFingerprint()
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

  async function toggleConnect(peerId: string) {
    const target = peers.value.find((p) => p.id === peerId)
    if (!target) return
    if (target.status === 'connected') {
      target.status = 'online'
      return
    }
    target.status = 'connecting'
    try {
      const res = await SharelibService.QUICPing(formatHostPort(target.ip, target.port), 3500)
      const cur = peers.value.find((p) => p.id === peerId)
      if (!cur) return
      cur.status = 'connected'
      cur.latencyMs = Math.max(1, Math.round(res.rttMs))
      cur.lastSeen = Date.now()
    } catch {
      const cur = peers.value.find((p) => p.id === peerId)
      if (cur) cur.status = 'offline'
    }
  }

  async function sendQuicMessage(peerId: string, message: string): Promise<string> {
    const target = peers.value.find((p) => p.id === peerId)
    if (!target) throw new Error('目标设备不存在')
    const res = await SharelibService.QUICSendMessage(formatHostPort(target.ip, target.port), message)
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
    if (!target) throw new Error('目标设备不存在')
    if (speedTesting.value) throw new Error('测速正在进行中')

    const addr = formatHostPort(target.ip, target.port)
    speedTesting.value = true
    speedTargetPeerId.value = peerId
    speedProgress.value = {
      target: addr,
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
      const res = await SharelibService.QUICSpeedTest({
        addr,
        direction,
        durationMs,
        streams,
      })
      speedResultByPeer.value = {
        ...speedResultByPeer.value,
        [peerId]: res,
      }
      target.status = 'connected'
      target.latencyMs = Math.max(1, Math.round(res.rttMs))
      target.lastSeen = Date.now()
      return res
    } finally {
      speedTesting.value = false
      speedTargetPeerId.value = null
    }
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

  function teardown() {
    while (unsubscribers.length > 0) {
      const off = unsubscribers.pop()
      off?.()
    }
  }

  const onlinePeers = computed(() => peers.value.filter((p) => p.status !== 'offline'))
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

    const weight = (s: PeerDevice['status']) =>
      s === 'connected' ? 3 : s === 'connecting' ? 2 : s === 'online' ? 1 : 0

    return [...list].sort((a, b) => {
      const pinDiff = Number(b.pinned) - Number(a.pinned)
      if (pinDiff !== 0) return pinDiff
      const statusDiff = weight(b.status) - weight(a.status)
      if (statusDiff !== 0) return statusDiff
      return b.lastSeen - a.lastSeen
    })
  })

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
    includeSelf,
    quicServerRunning,
    quicServerPort,
    speedTesting,
    speedTargetPeerId,
    speedProgress,
    speedResultByPeer,
    onlinePeers,
    onlineCount,
    filteredPeers,
    initMdns,
    startScan,
    updateLocalDevice,
    addManualPeer,
    addP2PPeer,
    toggleConnect,
    sendQuicMessage,
    runPeerSpeedTest,
    toggleTrust,
    togglePin,
    removePeer,
    teardown,
  }
})

