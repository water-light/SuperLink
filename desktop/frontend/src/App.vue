<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { Events } from '@wailsio/runtime'
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  CheckCircle2,
  Clipboard,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Gauge,
  Globe,
  HardDriveUpload,
  Image as ImageIcon,
  KeyRound,
  Laptop,
  Link2,
  MessageSquare,
  Monitor,
  Pin,
  Play,
  Plus,
  Radar,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings2,
  Shield,
  Smartphone,
  Square,
  Tablet,
  Terminal,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-vue-next'
import * as SharelibService from '../bindings/superlink_desktop/sharelibservice'
import * as AppEvents from '../bindings/events'
import type { MDNSDevice, QUICChatEvent, QUICTransferProgress } from '../bindings/share_lib/models'
import type {
  DesktopClipboardEvent,
  DesktopFileEvent,
  PickedFileInfo,
} from '../bindings/superlink_desktop/models'
import DesktopCallOverlay from './components/DesktopCallOverlay.vue'
import DesktopChatPanel from './components/DesktopChatPanel.vue'
import DesktopP2PPanel from './components/DesktopP2PPanel.vue'
import { useCallStore } from './stores/call'
import { useChatStore } from './stores/chat'
import { formatHostPort, useDeviceStore } from './stores/device'
import {
  isPopupAlertEnabled,
  isSoundAlertEnabled,
  playIncomingMessageChime,
} from './utils/notifySound'
import type {
  ClipboardItem,
  ClipboardItemType,
  DesktopTransferTask,
  PeerDevice,
  PeerFilterMode,
} from './types/superlink'

type NavTab = 'peers' | 'p2p' | 'chat' | 'transfers' | 'clipboard' | 'diagnostics'

const deviceStore = useDeviceStore()
const chatStore = useChatStore()
const callStore = useCallStore()
const activeTab = ref<NavTab>('peers')

watch(
  () => callStore.noticeToast,
  (msg) => {
    if (msg) {
      showToast(msg)
      callStore.noticeToast = ''
    }
  },
)
const mainScrollRef = ref<HTMLElement | null>(null)

function selectTab(tab: NavTab) {
  activeTab.value = tab
  chatStore.setChatTabActive(tab === 'chat')
  if (tab === 'clipboard') {
    unreadClipboardCount.value = 0
  }
  mainScrollRef.value?.scrollTo({ top: 0 })
}

function openPeerChat(peer: PeerDevice) {
  chatStore.openThread(peer.id)
  selectTab('chat')
}

function openPeerTransfers(peer: PeerDevice) {
  transferTargetPeerId.value = peer.id
  selectTab('transfers')
}

const toastMessage = ref('')
let toastTimer: ReturnType<typeof setTimeout> | null = null
function showToast(msg: string) {
  toastMessage.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastMessage.value = ''
  }, 2200)
}

interface IncomingChatPopup {
  peerId: string
  senderName: string
  preview: string
  stickerEmoji?: string
  previewDataUrl?: string
  at: number
}

const chatPopup = ref<IncomingChatPopup | null>(null)
let chatPopupTimer: ReturnType<typeof setTimeout> | null = null

function triggerIncomingChatAlert(popup: IncomingChatPopup) {
  const soundOn = isSoundAlertEnabled()
  const popupOn = isPopupAlertEnabled()

  if (soundOn) {
    playIncomingMessageChime()
  }

  // Trigger Windows taskbar flash + native Windows balloon toast when window is unfocused/minimized
  void SharelibService.NotifyDesktopMessage(
    `来自 ${popup.senderName} 的新消息`,
    popup.preview,
    soundOn,
    popupOn,
  ).catch(() => {})

  // Show sleek in-app floating popup banner whenever user isn't actively staring at that exact thread
  if (popupOn) {
    chatPopup.value = popup
    if (chatPopupTimer) clearTimeout(chatPopupTimer)
    chatPopupTimer = setTimeout(() => {
      chatPopup.value = null
    }, 4800)
  }
}

function openChatFromPopup() {
  if (!chatPopup.value) return
  const pid = chatPopup.value.peerId
  chatPopup.value = null
  chatStore.openThread(pid)
  selectTab('chat')
}

// 弹窗状态
const showManualModal = ref(false)
const manualIp = ref('')
const manualPort = ref(4433)
const manualName = ref('')

const showIdentityModal = ref(false)
const editName = ref('')
const editPort = ref(4433)
const editDiscoverable = ref(true)

// 高速文件传输队列状态
const transferTasks = ref<DesktopTransferTask[]>([])
const transferTargetPeerId = ref('')
const receiveDirPath = ref('')
const isDraggingFile = ref(false)
let dragCounter = 0

const runningTransfers = computed(() =>
  transferTasks.value.filter((t) => t.status === 'transferring' || t.status === 'queued'),
)
const completedTransfers = computed(() =>
  transferTasks.value.filter((t) => t.status !== 'transferring' && t.status !== 'queued'),
)

const effectiveTransferPeer = computed<PeerDevice | null>(() => {
  if (transferTargetPeerId.value) {
    const found = deviceStore.peers.find((p) => p.id === transferTargetPeerId.value)
    if (found) return found
  }
  return deviceStore.onlinePeers[0] ?? null
})

function formatSpeedBps(bps: number): string {
  if (!bps || bps <= 0) return '0 MB/s'
  const mbps = bps / (1024 * 1024)
  if (mbps >= 1) return `${mbps.toFixed(1)} MB/s`
  return `${(bps / 1024).toFixed(0)} KB/s`
}

function formatEta(sec?: number): string {
  if (!sec || sec <= 0) return ''
  if (sec < 60) return `剩余 ${sec}s`
  return `剩余 ${Math.floor(sec / 60)}m${sec % 60}s`
}

function applyTransferProgress(ev: QUICTransferProgress) {
  if (!ev?.transferId) return
  const existing = transferTasks.value.find((t) => t.id === ev.transferId)
  if (existing) {
    existing.transferredBytes = ev.transferredBytes
    if (ev.fileSize > 0) existing.fileSize = ev.fileSize
    existing.speedBytesPerSec = ev.status === 'transferring' ? ev.speedBytesPerSec : 0
    existing.avgMBps = ev.avgMBps
    existing.etaSeconds = ev.etaSeconds
    existing.progress = ev.progress
    existing.streams = ev.streams || existing.streams
    existing.status = ev.status as DesktopTransferTask['status']
    if (ev.savedPath) existing.savedPath = ev.savedPath
    if (ev.errorMessage) existing.errorMessage = ev.errorMessage
    return
  }

  transferTasks.value.unshift({
    id: ev.transferId,
    direction: ev.direction === 'send' ? 'send' : 'receive',
    peerName: ev.peerName || ev.remoteAddr || '局域网设备',
    peerAddr: ev.remoteAddr,
    fileName: ev.fileName || 'file',
    fileSize: ev.fileSize || 0,
    mimeType: ev.mimeType,
    transferredBytes: ev.transferredBytes || 0,
    speedBytesPerSec: ev.speedBytesPerSec || 0,
    avgMBps: ev.avgMBps || 0,
    etaSeconds: ev.etaSeconds || 0,
    progress: ev.progress || 0,
    streams: ev.streams || 1,
    status: (ev.status as DesktopTransferTask['status']) || 'transferring',
    savedPath: ev.savedPath,
    errorMessage: ev.errorMessage,
    createdAt: ev.timestampMs || Date.now(),
  })
  if (transferTasks.value.length > 100) transferTasks.value.length = 100
}

async function runBatchConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
) {
  let idx = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const cur = items[idx++]
      if (cur !== undefined) await worker(cur)
    }
  })
  await Promise.all(runners)
}

async function executeDesktopSendTask(task: DesktopTransferTask) {
  if (!task.peerAddr || !task.sourcePath) return
  const local = deviceStore.localDevice
  task.status = 'transferring'
  task.errorMessage = undefined
  try {
    const res = await SharelibService.QUICSendFile({
      addr: task.peerAddr,
      transferId: task.id,
      filePath: task.sourcePath,
      mimeType: task.mimeType || '',
      senderId: local.id,
      senderName: local.name,
      syncToClipboard: false,
    })
    task.transferredBytes = res.receivedBytes || task.fileSize
    task.avgMBps = res.avgMBps
    task.speedBytesPerSec = 0
    task.progress = 100
    task.etaSeconds = 0
    task.status = 'completed'
  } catch (err) {
    if ((task.status as string) !== 'cancelled') {
      task.status = 'failed'
      task.speedBytesPerSec = 0
      task.errorMessage = err instanceof Error ? err.message : String(err)
    }
  }
}

function enqueuePickedFilesToPeer(peer: PeerDevice, files: PickedFileInfo[]) {
  if (files.length === 0) return
  const addr = formatHostPort(peer.ip, peer.port)
  const now = Date.now()
  const created: DesktopTransferTask[] = files.map((f, i) => ({
    id: `tx_${now}_${i}_${Math.random().toString(36).slice(2, 6)}`,
    direction: 'send',
    peerName: peer.name,
    peerAddr: addr,
    fileName: f.name,
    fileSize: f.size,
    mimeType: f.mimeType,
    transferredBytes: 0,
    speedBytesPerSec: 0,
    avgMBps: 0,
    etaSeconds: 0,
    progress: 0,
    streams: f.size >= 16 * 1024 * 1024 ? 4 : 1,
    status: 'queued',
    sourcePath: f.path,
    createdAt: now + i,
  }))
  transferTasks.value.unshift(...created)
  activeTab.value = 'transfers'
  showToast(`开始高速发送 ${created.length} 个文件至 ${peer.name}`)
  void runBatchConcurrency(created, 3, executeDesktopSendTask)
}

async function pickAndSendToPeer(peer?: PeerDevice | null, mode: 'all' | 'media' = 'all') {
  const target = peer ?? effectiveTransferPeer.value
  if (!target) {
    showToast('当前无在线目标设备，请先确认手机已连接局域网')
    return
  }
  try {
    const picked = await SharelibService.PickFiles(mode)
    if (picked && picked.length > 0) {
      enqueuePickedFilesToPeer(target, picked)
    }
  } catch (err) {
    showToast(`选择文件失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function cancelDesktopTransfer(task: DesktopTransferTask) {
  task.status = 'cancelled'
  task.speedBytesPerSec = 0
  try {
    await SharelibService.QUICCancelTransfer(task.id)
  } catch {
    // ignore
  }
}

function retryDesktopTransfer(task: DesktopTransferTask) {
  task.transferredBytes = 0
  task.progress = 0
  task.speedBytesPerSec = 0
  task.errorMessage = undefined
  void executeDesktopSendTask(task)
}

async function openReceiveFolder() {
  try {
    await SharelibService.OpenReceiveDir()
  } catch {
    showToast('无法打开接收目录')
  }
}

function onWindowDragEnter(e: DragEvent) {
  if (e.dataTransfer?.types?.includes('Files')) {
    dragCounter++
    isDraggingFile.value = true
  }
}
function onWindowDragLeave() {
  dragCounter = Math.max(0, dragCounter - 1)
  if (dragCounter === 0) isDraggingFile.value = false
}
function onWindowDrop() {
  dragCounter = 0
  isDraggingFile.value = false
}

// 剪贴板实时同步与历史
const CLIP_AUTOSYNC_KEY = 'superlink-desktop:clipboard-autosync:v1'
const clipboardAutoSync = ref(localStorage.getItem(CLIP_AUTOSYNC_KEY) !== 'false')
const clipboardText = ref('')
const clipboardTargetId = ref('')
const clipboardFilter = ref<'all' | 'url' | 'media' | 'otp'>('all')
const clipboardHistory = ref<ClipboardItem[]>([])
const unreadClipboardCount = ref(0)

// 新剪贴板同步弹窗提醒（支持文本、图片缩略图、文件直粘提示）
interface SyncBannerState {
  title: string
  subtitle: string
  content: string
  previewDataUrl?: string
  savedPath?: string
  isImage?: boolean
  isUrl?: boolean
}
const syncBanner = ref<SyncBannerState | null>(null)
let bannerTimer: ReturnType<typeof setTimeout> | null = null

function showSyncBanner(banner: SyncBannerState) {
  syncBanner.value = banner
  if (bannerTimer) clearTimeout(bannerTimer)
  bannerTimer = setTimeout(() => {
    syncBanner.value = null
  }, 6500)
}

function extractFirstUrl(text: string): string | null {
  const m = text.match(/https?:\/\/[^\s"'<>]+/i)
  return m ? m[0] : null
}

function extractOtpCode(text: string): string | null {
  if (!text || text.length > 180) return null
  const m = text.match(/(?:验证码|校验码|动态码|口令|code|otp|pin)[^\dA-Za-z]{0,8}(\d{4,8})\b/i)
  if (m?.[1]) return m[1]
  if (/^\d{4,8}$/.test(text.trim())) return text.trim()
  return null
}

function classifyText(text: string): { type: ClipboardItemType; otpCode?: string } {
  if (extractFirstUrl(text)) return { type: 'url' }
  const otp = extractOtpCode(text)
  if (otp) return { type: 'otp', otpCode: otp }
  if (text.includes('\n') || /[{}();=<>]/.test(text)) return { type: 'code' }
  return { type: 'text' }
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

const draftUrl = computed(() => extractFirstUrl(clipboardText.value))

const filteredClipboardHistory = computed(() => {
  if (clipboardFilter.value === 'all') return clipboardHistory.value
  if (clipboardFilter.value === 'url') {
    return clipboardHistory.value.filter((i) => i.type === 'url')
  }
  if (clipboardFilter.value === 'media') {
    return clipboardHistory.value.filter((i) => i.type === 'image' || i.type === 'file')
  }
  return clipboardHistory.value.filter((i) => i.type === 'otp' || Boolean(i.otpCode))
})

function prependClipboardItem(item: ClipboardItem) {
  const top = clipboardHistory.value[0]
  if (
    top &&
    top.content === item.content &&
    top.direction === item.direction &&
    item.createdAt - top.createdAt < 3500
  ) {
    return
  }
  clipboardHistory.value.unshift(item)
  if (clipboardHistory.value.length > 80) clipboardHistory.value.length = 80
}

// share_lib 基础测试
const sharelibTesting = ref(false)
const sharelibLogs = ref<string[]>([])

// mDNS 联调测试状态
const mdnsBusy = ref(false)
const mdnsScanning = ref(false)
const mdnsIncludeSelf = ref(true)
const mdnsTestDevices = ref<MDNSDevice[]>([])
const mdnsLogs = ref<string[]>([])
const diagUnsubs: Array<() => void> = []

function appendMdnsLog(line: string) {
  const time = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  mdnsLogs.value.unshift(`[${time}] ${line}`)
  if (mdnsLogs.value.length > 40) mdnsLogs.value.length = 40
}

function upsertTestDevice(dev: MDNSDevice) {
  if (!dev?.id) return
  const idx = mdnsTestDevices.value.findIndex((d) => d.id === dev.id)
  if (idx >= 0) {
    mdnsTestDevices.value[idx] = dev
  } else {
    mdnsTestDevices.value.unshift(dev)
  }
}

const filterTabs = computed<{ value: PeerFilterMode; label: string }[]>(() => [
  { value: 'all', label: `全部 · ${deviceStore.peers.length}` },
  { value: 'online', label: `在线 · ${deviceStore.onlineCount}` },
  {
    value: 'trusted',
    label: `已信任 · ${deviceStore.peers.filter((p) => p.trusted).length}`,
  },
])

function peerIcon(peer: PeerDevice) {
  if (peer.deviceType === 'phone') return Smartphone
  if (peer.deviceType === 'tablet') return Tablet
  if (peer.deviceType === 'laptop') return Laptop
  return Monitor
}

function openIdentityModal() {
  editName.value = deviceStore.localDevice.name
  editPort.value = deviceStore.localDevice.port
  editDiscoverable.value = deviceStore.localDevice.discoverable
  showIdentityModal.value = true
}

async function saveIdentity() {
  await deviceStore.updateLocalDevice({
    name: editName.value.trim() || deviceStore.localDevice.name,
    port: Number(editPort.value) || 4433,
    discoverable: editDiscoverable.value,
  })
  showIdentityModal.value = false
  showToast('本机节点信息已更新并重新广播')
}

async function toggleDiscoverable() {
  const next = !deviceStore.localDevice.discoverable
  await deviceStore.updateLocalDevice({ discoverable: next })
  showToast(next ? '已开启局域网 mDNS 广播' : '已关闭局域网 mDNS 广播')
}

function submitManualPeer() {
  const ip = manualIp.value.trim()
  if (!ip) {
    showToast('请输入目标 IP 地址')
    return
  }
  const peer = deviceStore.addManualPeer({
    ip,
    port: Number(manualPort.value) || 4433,
    name: manualName.value.trim() || undefined,
  })
  manualIp.value = ''
  manualName.value = ''
  showManualModal.value = false
  showToast(`已添加直连节点 ${peer.name}`)
}

async function copyText(value: string, label: string) {
  try {
    await SharelibService.WriteSystemClipboardText(value)
    showToast(`已写入系统剪贴板：${label}`)
  } catch {
    try {
      await navigator.clipboard.writeText(value)
      showToast(`已复制${label}`)
    } catch {
      showToast(`${label}: ${value}`)
    }
  }
}

async function copyFileToSystemClipboard(filePath: string, isImage: boolean) {
  try {
    const ok = await SharelibService.WriteSystemClipboardFile(filePath, isImage)
    showToast(ok ? '已写入系统剪贴板，可直接 Ctrl+V 粘贴' : '写入系统剪贴板失败')
  } catch (err) {
    showToast(`写入失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function readSystemClipToDraft() {
  try {
    const text = await SharelibService.ReadSystemClipboard()
    if (text?.trim()) {
      clipboardText.value = text
      showToast('已读取系统剪贴板')
    } else {
      showToast('系统剪贴板暂无文字内容')
    }
  } catch {
    showToast('读取系统剪贴板失败')
  }
}

async function toggleClipboardAutoSync() {
  const next = !clipboardAutoSync.value
  clipboardAutoSync.value = next
  localStorage.setItem(CLIP_AUTOSYNC_KEY, String(next))
  await SharelibService.SetClipboardAutoSync(next)
  showToast(next ? '已开启跨设备实时剪贴板同步（监听 Ctrl+C）' : '已暂停实时同步')
}

async function sendClipboard(openUrlOnPeer = false, overrideText?: string, silent = false) {
  const content = (overrideText ?? clipboardText.value).trim()
  if (!content) return
  const targets = clipboardTargetId.value
    ? deviceStore.peers.filter((p) => p.id === clipboardTargetId.value)
    : deviceStore.onlinePeers

  if (targets.length === 0) {
    if (!silent) showToast('当前没有在线的目标设备')
    return
  }

  const classified = classifyText(content)
  const payloadContent = openUrlOnPeer ? (extractFirstUrl(content) ?? content) : content
  const local = deviceStore.localDevice

  let okCount = 0
  await Promise.all(
    targets.map(async (target) => {
      try {
        await SharelibService.QUICSendClipboard({
          addr: formatHostPort(target.ip, target.port),
          senderId: local.id,
          senderName: local.name,
          content: payloadContent,
          contentType: classified.type,
          openUrl: openUrlOnPeer,
          autoCopy: true,
        })
        okCount++
      } catch {
        // ignore individual peer failure
      }
    }),
  )

  const label =
    targets.length === 1 ? `${targets[0].name}` : `${okCount}/${targets.length} 台设备`
  prependClipboardItem({
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type: classified.type,
    otpCode: classified.otpCode,
    content,
    targetName: openUrlOnPeer ? `对方浏览器打开 → ${label}` : `同步至 ${label}`,
    direction: 'outgoing',
    openedInBrowser: openUrlOnPeer,
    createdAt: Date.now(),
  })

  if (!overrideText) clipboardText.value = ''
  if (!silent) {
    if (okCount === 0) {
      showToast('QUIC 同步失败，请确认对方设备在线')
    } else if (openUrlOnPeer) {
      showToast(`已在 ${label} 浏览器打开链接`)
    } else {
      showToast(`已同步剪贴板至 ${label}`)
    }
  }
}

async function openUrlLocally(raw: string) {
  const url = extractFirstUrl(raw) || raw.trim()
  if (!url) return
  try {
    await SharelibService.OpenURL(url)
  } catch (err) {
    showToast(`打开链接失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function openUrlOnPeer(raw: string) {
  const url = extractFirstUrl(raw)
  if (!url) return
  await sendClipboard(true, url, false)
}

async function revealLocalFile(filePath: string) {
  try {
    await SharelibService.RevealFile(filePath)
  } catch {
    showToast('打开文件夹失败')
  }
}

async function openReceivedFile(filePath: string) {
  try {
    await SharelibService.OpenFile(filePath)
  } catch {
    showToast('打开文件失败')
  }
}

async function handlePeerSpeedTest(peer: PeerDevice) {
  try {
    const res = await deviceStore.runPeerSpeedTest(peer.id, 'both', 3000, 4)
    showToast(
      `${peer.name} 测速完成：上行 ${res.uploadMBps.toFixed(1)} MB/s · 下行 ${res.downloadMBps.toFixed(1)} MB/s`,
    )
  } catch (err) {
    showToast(`测速失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function runSharelibTest() {
  sharelibTesting.value = true
  sharelibLogs.value = []
  try {
    const ver = await SharelibService.GetVersion()
    sharelibLogs.value.push(`Version() => ${ver}`)

    const greetRes = await SharelibService.Greet(deviceStore.localDevice.name)
    sharelibLogs.value.push(`Greet() => ${greetRes}`)

    const endpoint = `${deviceStore.localDevice.ip}:${deviceStore.localDevice.port}`
    const connected = await SharelibService.ConnectClient(endpoint)
    sharelibLogs.value.push(`NewClient() => ${connected}`)

    const echoRes = await SharelibService.Echo('Hello from SuperLink Desktop (Wails v3)!', endpoint)
    sharelibLogs.value.push(
      `Echo() => "${echoRes.echoed}" (${echoRes.byteLength} bytes)`,
    )
    showToast('share_lib 调用测试通过')
  } catch (err) {
    sharelibLogs.value.push(`调用失败: ${err instanceof Error ? err.message : String(err)}`)
    showToast('share_lib 调用失败')
  } finally {
    sharelibTesting.value = false
  }
}

function buildDiagMdnsConfig() {
  const d = deviceStore.localDevice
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
    includeSelf: mdnsIncludeSelf.value,
  }
}

async function startMdnsDiag() {
  mdnsBusy.value = true
  try {
    const status = await SharelibService.MDNSStart({
      ...buildDiagMdnsConfig(),
      advertise: true,
      discover: true,
    })
    deviceStore.mdnsAdvertising = status.advertising
    deviceStore.mdnsDiscovering = status.discovering
    appendMdnsLog(
      `MDNSStart() => ip=${status.localIp}, adv=${status.advertising}, disc=${status.discovering}, self=${mdnsIncludeSelf.value}`,
    )
    showToast('mDNS 广播与监听已启动')
  } catch (err) {
    appendMdnsLog(`MDNSStart 失败: ${err instanceof Error ? err.message : String(err)}`)
    showToast('mDNS 启动失败')
  } finally {
    mdnsBusy.value = false
  }
}

async function runMdnsScanDiag() {
  mdnsScanning.value = true
  try {
    appendMdnsLog('开始 2.5s mDNS 局域网扫描…')
    const res = await SharelibService.MDNSScan({
      ...buildDiagMdnsConfig(),
      timeoutMs: 2500,
    })
    mdnsTestDevices.value = [...(res.devices || [])]
    appendMdnsLog(`MDNSScan() 完成 => 发现 ${res.count} 台设备 (本机 IP: ${res.localIp})`)
    showToast(`mDNS 扫描完成，发现 ${res.count} 台设备`)
  } catch (err) {
    appendMdnsLog(`MDNSScan 失败: ${err instanceof Error ? err.message : String(err)}`)
    showToast('mDNS 扫描失败')
  } finally {
    mdnsScanning.value = false
  }
}

async function stopMdnsDiag() {
  mdnsBusy.value = true
  try {
    const status = await SharelibService.MDNSStop(true, true)
    deviceStore.mdnsAdvertising = status.advertising
    deviceStore.mdnsDiscovering = status.discovering
    appendMdnsLog('MDNSStop() => 已停止广播与发现并发送 Goodbye 包')
    showToast('mDNS 已停止')
  } catch (err) {
    appendMdnsLog(`MDNSStop 失败: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    mdnsBusy.value = false
  }
}

onMounted(async () => {
  diagUnsubs.push(
    Events.On(AppEvents.MdnsDeviceFound, (ev) => {
      const dev = ev.data as MDNSDevice
      upsertTestDevice(dev)
      appendMdnsLog(`Found: ${dev.name} (${dev.ip}:${dev.port}) [${dev.platform}]`)
    }),
    Events.On(AppEvents.MdnsDeviceLost, (ev) => {
      const id = String(ev.data || '')
      mdnsTestDevices.value = mdnsTestDevices.value.filter((d) => d.id !== id)
      appendMdnsLog(`Lost: ${id}`)
    }),
    Events.On(AppEvents.MdnsError, (ev) => {
      const err = ev.data as { code?: number; error?: string }
      appendMdnsLog(`Error (${err?.code ?? 0}): ${err?.error ?? ''}`)
    }),
    Events.On(AppEvents.SharelibMessage, (ev) => {
      sharelibLogs.value.push(`[Event:onMessage] ${String(ev.data || '')}`)
    }),
    Events.On(AppEvents.SharelibError, (ev) => {
      const err = ev.data as { code?: number; error?: string }
      sharelibLogs.value.push(`[Event:onError] (${err?.code ?? 0}) ${err?.error ?? ''}`)
    }),
    Events.On(AppEvents.QuicMessage, (ev) => {
      const incoming = ev.data as { remoteAddr?: string; message?: string }
      if (incoming?.message) {
        const classified = classifyText(incoming.message)
        prependClipboardItem({
          id: String(Date.now()),
          type: classified.type,
          otpCode: classified.otpCode,
          content: incoming.message,
          targetName: `来自 ${incoming.remoteAddr || '局域网设备'}`,
          direction: 'incoming',
          createdAt: Date.now(),
        })
        showToast(`收到 QUIC 消息：${incoming.message.slice(0, 32)}`)
      }
    }),
    Events.On(AppEvents.ClipboardReceived, (ev) => {
      const data = ev.data as DesktopClipboardEvent
      if (!data?.content) return
      const classified = classifyText(data.content)
      const sender = data.senderName || data.remoteAddr || '局域网设备'
      prependClipboardItem({
        id: data.id || String(Date.now()),
        type: classified.type,
        otpCode: classified.otpCode,
        content: data.content,
        targetName: `来自 ${sender}`,
        direction: 'incoming',
        createdAt: data.timestampMs || Date.now(),
        copiedToSystem: data.copiedToSystem,
        openedInBrowser: data.openedInBrowser,
      })
      if (activeTab.value !== 'clipboard') {
        unreadClipboardCount.value++
      }
      showSyncBanner({
        title: data.openedInBrowser
          ? `已在浏览器打开来自 ${sender} 的链接`
          : `有新的剪贴板同步 · 来自 ${sender}`,
        subtitle: data.copiedToSystem
          ? '已自动写入系统剪贴板，可直接 Ctrl+V 粘贴'
          : '点击下方按钮可一键复制到剪贴板',
        content: data.content,
        isUrl: classified.type === 'url',
      })
    }),
    Events.On(AppEvents.ClipboardFileReceived, (ev) => {
      const data = ev.data as DesktopFileEvent
      if (!data?.fileName) return
      const sender = data.senderName || data.remoteAddr || '局域网设备'
      prependClipboardItem({
        id: data.transferId || String(Date.now()),
        type: data.isImage ? 'image' : 'file',
        content: data.fileName,
        fileName: data.fileName,
        fileSize: data.fileSize,
        savedPath: data.savedPath,
        mimeType: data.mimeType,
        previewDataUrl: data.previewDataUrl,
        copiedToSystem: data.copiedToSystem,
        copiedAsImage: data.copiedAsImage,
        targetName: `来自 ${sender}`,
        direction: 'incoming',
        createdAt: data.timestampMs || Date.now(),
      })
      if (activeTab.value !== 'clipboard') {
        unreadClipboardCount.value++
      }
      chatStore.handleIncomingFile(data)
      if (isSoundAlertEnabled()) {
        playIncomingMessageChime()
      }
      void SharelibService.NotifyDesktopMessage(
        `收到来自 ${sender} 的${data.isImage ? '图片' : '文件'}`,
        `${data.fileName} (${formatBytes(data.fileSize)})`,
        false,
        isPopupAlertEnabled(),
      ).catch(() => {})
      showSyncBanner({
        title: `有新的剪贴板同步 · 来自 ${sender}`,
        subtitle: data.copiedAsImage
          ? '图片已写入系统剪贴板，可直接 Ctrl+V 粘贴到微信/文档/画图！'
          : data.copiedToSystem
            ? '文件已写入系统剪贴板，可直接 Ctrl+V 粘贴！'
            : `文件已保存至 ${data.savedPath}`,
        content: `${data.fileName} (${formatBytes(data.fileSize)})`,
        previewDataUrl: data.previewDataUrl,
        savedPath: data.savedPath,
        isImage: data.isImage,
      })
    }),
    Events.On(AppEvents.ClipboardLocalChanged, (ev) => {
      const text = String(ev.data || '').trim()
      if (!clipboardAutoSync.value || !text || deviceStore.onlinePeers.length === 0) return
      void sendClipboard(false, text, true).then(() => {
        showToast(`已实时同步剪贴板到 ${deviceStore.onlinePeers.length} 台设备`)
      })
    }),
    Events.On(AppEvents.QuicTransferProgress, (ev) => {
      const prog = ev.data as QUICTransferProgress
      const prevStatus = transferTasks.value.find((t) => t.id === prog.transferId)?.status
      applyTransferProgress(prog)
      chatStore.handleTransferProgress(prog)
      if (prog.direction === 'receive' && prog.status === 'completed' && prevStatus !== 'completed') {
        showToast(`接收完成：${prog.fileName} (${prog.avgMBps.toFixed(1)} MB/s)`)
      }
    }),
    Events.On(AppEvents.ChatReceived, (ev) => {
      const incoming = ev.data as QUICChatEvent
      const handled = chatStore.handleIncomingChat(incoming)
      if (!handled) return
      const m = handled.msg
      const preview =
        m.type === 'sticker'
          ? `[表情] ${m.stickerLabel || m.stickerEmoji || '贴纸'}`
          : m.type === 'custom_sticker'
            ? '[自定义表情包]'
            : m.content.slice(0, 60)

      const viewingSameThread =
        activeTab.value === 'chat' &&
        chatStore.activePeerId === handled.peerId &&
        document.hasFocus() &&
        document.visibilityState === 'visible'

      if (viewingSameThread) {
        if (isSoundAlertEnabled()) {
          playIncomingMessageChime()
        }
      } else {
        triggerIncomingChatAlert({
          peerId: handled.peerId,
          senderName: m.senderName,
          preview,
          stickerEmoji: m.type === 'sticker' ? m.stickerEmoji : undefined,
          previewDataUrl: m.type === 'custom_sticker' ? m.previewDataUrl : undefined,
          at: m.createdAt,
        })
      }
    }),
    Events.On(AppEvents.FilesDropped, async (ev) => {
      dragCounter = 0
      isDraggingFile.value = false
      const paths = (ev.data as string[]) || []
      if (paths.length === 0) return
      const target =
        activeTab.value === 'chat' && chatStore.activePeer && chatStore.activePeer.status !== 'offline'
          ? chatStore.activePeer
          : effectiveTransferPeer.value
      if (!target) {
        showToast('请先打开手机端 SuperLink，再拖入文件发送')
        return
      }
      const inspected = await SharelibService.InspectFiles(paths)
      if (inspected && inspected.length > 0) {
        if (activeTab.value === 'chat') {
          void chatStore.sendFilesInChat(target, inspected, false)
        } else {
          enqueuePickedFilesToPeer(target, inspected)
        }
      }
    }),
  )

  await deviceStore.initMdns()
  await SharelibService.SetClipboardAutoSync(clipboardAutoSync.value)
  receiveDirPath.value = await SharelibService.GetReceiveDir()
  await deviceStore.startScan()
})

onUnmounted(() => {
  while (diagUnsubs.length > 0) {
    diagUnsubs.pop()?.()
  }
  deviceStore.teardown()
})
</script>

<template>
  <div
    class="layout"
    data-file-drop-target
    @dragenter.prevent="onWindowDragEnter"
    @dragover.prevent
    @dragleave="onWindowDragLeave"
    @drop.prevent="onWindowDrop"
  >
    <!-- 左侧导航栏 -->
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-icon">
          <ArrowLeftRight :size="20" />
        </div>
        <div>
          <div class="brand-title">SuperLink</div>
          <div class="brand-sub">Desktop · Wails v3</div>
        </div>
      </div>

      <nav class="nav-list">
        <button
          type="button"
          class="nav-item"
          draggable="false"
          :class="{ active: activeTab === 'peers' }"
          @pointerdown.left="selectTab('peers')"
          @click="selectTab('peers')"
        >
          <Radar :size="17" />
          <span>附近设备</span>
          <span class="nav-badge">{{ deviceStore.onlineCount }}</span>
        </button>

        <button
          type="button"
          class="nav-item"
          draggable="false"
          :class="{ active: activeTab === 'chat' }"
          @pointerdown.left="selectTab('chat')"
          @click="selectTab('chat')"
        >
          <MessageSquare :size="17" />
          <span>局域网聊天</span>
          <span
            v-if="chatStore.totalUnread > 0"
            class="nav-badge"
            style="background: var(--danger); color: #fff;"
          >
            {{ chatStore.totalUnread > 99 ? '99+' : chatStore.totalUnread }}
          </span>
        </button>

        <button
          type="button"
          class="nav-item"
          draggable="false"
          :class="{ active: activeTab === 'p2p' }"
          @pointerdown.left="selectTab('p2p')"
          @click="selectTab('p2p')"
        >
          <Globe :size="17" />
          <span>远程 P2P 直连</span>
        </button>

        <button
          type="button"
          class="nav-item"
          draggable="false"
          :class="{ active: activeTab === 'transfers' }"
          @pointerdown.left="selectTab('transfers')"
          @click="selectTab('transfers')"
        >
          <HardDriveUpload :size="17" />
          <span>文件传输</span>
          <span v-if="runningTransfers.length > 0" class="nav-badge">
            {{ runningTransfers.length }}
          </span>
        </button>

        <button
          type="button"
          class="nav-item"
          draggable="false"
          :class="{ active: activeTab === 'clipboard' }"
          @pointerdown.left="selectTab('clipboard')"
          @click="selectTab('clipboard')"
        >
          <Clipboard :size="17" />
          <span>剪贴板互传</span>
          <span v-if="unreadClipboardCount > 0" class="nav-badge">{{ unreadClipboardCount }}</span>
        </button>

        <button
          type="button"
          class="nav-item"
          draggable="false"
          :class="{ active: activeTab === 'diagnostics' }"
          @pointerdown.left="selectTab('diagnostics')"
          @click="selectTab('diagnostics')"
        >
          <Terminal :size="17" />
          <span>关于与 mDNS 测试</span>
        </button>
      </nav>

      <div class="sidebar-footer">
        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px;">
          <span style="font-weight: 600;">{{ deviceStore.localDevice.name }}</span>
          <span
            class="pill"
            :class="deviceStore.mdnsAdvertising ? 'pill-success' : ''"
          >
            {{ deviceStore.mdnsAdvertising ? '广播中' : '未广播' }}
          </span>
        </div>
        <div class="mono" style="color: var(--text-muted); font-size: 11.5px;">
          {{ deviceStore.localDevice.ip }}:{{ deviceStore.localDevice.port }}
        </div>
        <div class="mono" style="color: var(--text-muted); font-size: 11px; margin-top: 3px;">
          校验码: {{ deviceStore.localDevice.fingerprint }}
        </div>
      </div>
    </aside>

    <!-- 主内容区 -->
    <main ref="mainScrollRef" class="main" :class="{ 'is-chat-mode': activeTab === 'chat' }">
      <!-- Tab: 局域网聊天 -->
      <DesktopChatPanel v-if="activeTab === 'chat'" @toast="showToast" />

      <!-- Tab: 远程 P2P 直连 -->
      <DesktopP2PPanel
        v-if="activeTab === 'p2p'"
        @toast="showToast"
        @open-chat="openPeerChat"
        @open-files="openPeerTransfers"
      />

      <!-- Tab 1: 附近设备 -->
      <section v-if="activeTab === 'peers'">
        <div class="page-header">
          <div>
            <h1 class="page-title">局域网附近设备</h1>
            <div class="page-sub">
              基于 share_lib mDNS（_superlink._udp）自动定时发现同局域网设备
            </div>
          </div>
          <div style="display: flex; gap: 8px;">
            <button type="button" class="btn" @click="openIdentityModal">
              <Settings2 :size="15" />
              <span>本机节点</span>
            </button>
            <button type="button" class="btn" @click="showManualModal = true">
              <Plus :size="15" />
              <span>手动直连</span>
            </button>
            <button
              type="button"
              class="btn btn-primary"
              :disabled="deviceStore.isScanning"
              @click="deviceStore.startScan()"
            >
              <RefreshCw :size="15" />
              <span>{{ deviceStore.isScanning ? '扫描中…' : '立即扫描' }}</span>
            </button>
          </div>
        </div>

        <!-- 本机雷达卡片 -->
        <div class="card radar-card">
          <div style="display: flex; align-items: center; gap: 14px;">
            <div class="radar-ring" :class="{ spinning: deviceStore.isScanning }">
              <Radar :size="24" />
            </div>
            <div>
              <div style="display: flex; align-items: center; gap: 8px;">
                <span style="font-size: 15px; font-weight: 700;">
                  {{ deviceStore.localDevice.name }}
                </span>
                <span class="pill pill-primary">
                  {{ deviceStore.quicServerRunning ? `QUIC :${deviceStore.quicServerPort}` : 'QUIC 未启动' }}
                </span>
                <span
                  class="pill"
                  :class="deviceStore.mdnsDiscovering ? 'pill-success' : ''"
                >
                  {{ deviceStore.mdnsDiscovering ? '每 6s 自动发现中' : '发现已暂停' }}
                </span>
              </div>
              <div class="mono" style="font-size: 12px; color: var(--text-muted); margin-top: 4px;">
                本机地址 {{ deviceStore.localDevice.ip }}:{{ deviceStore.localDevice.port }} · 校验码
                {{ deviceStore.localDevice.fingerprint }} · 当前在线 {{ deviceStore.onlineCount }} 台
              </div>
            </div>
          </div>

          <div style="display: flex; align-items: center; gap: 10px;">
            <span style="font-size: 12.5px; color: var(--text-muted);">允许附近发现</span>
            <label class="switch">
              <input
                type="checkbox"
                :checked="deviceStore.localDevice.discoverable"
                @change="toggleDiscoverable"
              />
              <span class="slider" />
            </label>
          </div>
        </div>

        <!-- 筛选与搜索栏 -->
        <div class="toolbar">
          <div class="segmented">
            <button
              v-for="tab in filterTabs"
              :key="tab.value"
              type="button"
              :class="{ active: deviceStore.filterMode === tab.value }"
              @click="deviceStore.filterMode = tab.value"
            >
              {{ tab.label }}
            </button>
          </div>

          <div style="position: relative; display: flex; align-items: center;">
            <Search
              :size="14"
              style="position: absolute; left: 10px; color: var(--text-muted); pointer-events: none;"
            />
            <input
              v-model="deviceStore.searchQuery"
              type="text"
              class="input"
              placeholder="搜索设备名、IP 或校验码…"
              style="padding-left: 30px; width: 240px;"
            />
          </div>
        </div>

        <!-- 设备列表 -->
        <div v-if="deviceStore.filteredPeers.length > 0" class="peer-grid">
          <div
            v-for="peer in deviceStore.filteredPeers"
            :key="peer.id"
            class="card peer-card"
          >
            <div style="display: flex; align-items: flex-start; justify-content: space-between; gap: 10px;">
              <div style="display: flex; align-items: center; gap: 12px; min-width: 0;">
                <div class="radar-ring" style="width: 42px; height: 42px; border-radius: 12px;">
                  <component :is="peerIcon(peer)" :size="20" />
                </div>
                <div style="min-width: 0;">
                  <div style="font-weight: 700; font-size: 14px; display: flex; align-items: center; gap: 6px;">
                    <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                      {{ peer.name }}
                    </span>
                    <Pin v-if="peer.pinned" :size="13" style="color: var(--primary); flex-shrink: 0;" />
                  </div>
                  <div class="mono" style="font-size: 12px; color: var(--text-muted); margin-top: 2px;">
                    {{ peer.ip }}:{{ peer.port }}
                  </div>
                </div>
              </div>

              <span
                class="pill"
                :class="
                  peer.status === 'connected'
                    ? 'pill-primary'
                    : peer.status === 'online'
                      ? 'pill-success'
                      : ''
                "
              >
                {{
                  peer.status === 'connected'
                    ? '已连接'
                    : peer.status === 'connecting'
                      ? '连接中'
                      : peer.status === 'online'
                        ? '在线'
                        : '离线'
                }}
              </span>
            </div>

            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
              <span class="pill">{{ peer.platform }}</span>
              <span class="pill">{{ peer.protocol }}</span>
              <span v-if="peer.latencyMs" class="pill pill-primary mono">{{ peer.latencyMs }} ms</span>
              <span class="pill mono">{{ peer.fingerprint }}</span>
              <span v-if="peer.trusted" class="pill pill-success">
                <Shield :size="11" /> 已信任
              </span>
            </div>

            <!-- QUIC 实时测速进度 / 结果 -->
            <div
              v-if="
                (deviceStore.speedTesting && deviceStore.speedTargetPeerId === peer.id) ||
                deviceStore.speedResultByPeer[peer.id]
              "
              style="padding: 10px 12px; border-radius: 12px; background: var(--surface-muted); font-size: 12px;"
            >
              <template v-if="deviceStore.speedTesting && deviceStore.speedTargetPeerId === peer.id">
                <div style="display: flex; justify-content: space-between; margin-bottom: 6px;">
                  <span style="font-weight: 600;">
                    {{
                      deviceStore.speedProgress?.phase === 'upload'
                        ? '上行测速中…'
                        : deviceStore.speedProgress?.phase === 'download'
                          ? '下行测速中…'
                          : 'QUIC 握手中…'
                    }}
                  </span>
                  <span class="mono" style="color: var(--primary); font-weight: 700;">
                    {{ (deviceStore.speedProgress?.instantMbps ?? 0).toFixed(1) }} Mbps
                    ({{ (deviceStore.speedProgress?.instantMBps ?? 0).toFixed(1) }} MB/s)
                  </span>
                </div>
                <div style="height: 5px; border-radius: 999px; background: var(--border); overflow: hidden;">
                  <div
                    style="height: 100%; background: var(--primary); transition: width 0.2s;"
                    :style="{ width: `${deviceStore.speedProgress?.progress ?? 10}%` }"
                  />
                </div>
              </template>

              <template v-else-if="deviceStore.speedResultByPeer[peer.id]">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                  <span style="display: inline-flex; align-items: center; gap: 4px;" class="mono">
                    <ArrowUp :size="13" style="color: var(--success);" />
                    <strong>{{ deviceStore.speedResultByPeer[peer.id].uploadMbps.toFixed(1) }}</strong> Mbps
                    <span style="color: var(--text-muted);">
                      ({{ deviceStore.speedResultByPeer[peer.id].uploadMBps.toFixed(1) }} MB/s)
                    </span>
                  </span>
                  <span style="display: inline-flex; align-items: center; gap: 4px;" class="mono">
                    <ArrowDown :size="13" style="color: var(--primary);" />
                    <strong>{{ deviceStore.speedResultByPeer[peer.id].downloadMbps.toFixed(1) }}</strong> Mbps
                    <span style="color: var(--text-muted);">
                      ({{ deviceStore.speedResultByPeer[peer.id].downloadMBps.toFixed(1) }} MB/s)
                    </span>
                  </span>
                </div>
              </template>
            </div>

            <div style="display: flex; align-items: center; gap: 6px; padding-top: 4px; border-top: 1px solid var(--border); flex-wrap: wrap;">
              <button
                type="button"
                class="btn btn-sm btn-primary"
                @click="openPeerChat(peer)"
              >
                <MessageSquare :size="13" />
                <span>聊天</span>
              </button>
              <button
                type="button"
                class="btn btn-sm btn-tonal"
                :disabled="peer.status === 'offline'"
                @click="pickAndSendToPeer(peer, 'all')"
              >
                <Send :size="13" />
                <span>发文件</span>
              </button>
              <button
                type="button"
                class="btn btn-sm btn-tonal"
                :disabled="deviceStore.speedTesting || peer.status === 'offline'"
                @click="handlePeerSpeedTest(peer)"
              >
                <Gauge :size="13" />
                <span>
                  {{
                    deviceStore.speedTesting && deviceStore.speedTargetPeerId === peer.id
                      ? '测速中…'
                      : '测速'
                  }}
                </span>
              </button>
              <button
                type="button"
                class="btn btn-sm"
                @click="deviceStore.toggleConnect(peer.id)"
              >
                <Link2 :size="13" />
                <span>{{ peer.status === 'connected' ? '断开' : '连接' }}</span>
              </button>
              <button
                type="button"
                class="btn btn-sm"
                @click="copyText(`${peer.ip}:${peer.port}`, '节点地址')"
              >
                <Copy :size="13" />
              </button>
              <button
                type="button"
                class="btn btn-sm"
                title="信任/取消信任"
                @click="deviceStore.toggleTrust(peer.id)"
              >
                <Shield :size="13" />
              </button>
              <button
                type="button"
                class="btn btn-sm"
                title="置顶/取消置顶"
                @click="deviceStore.togglePin(peer.id)"
              >
                <Pin :size="13" />
              </button>
              <button
                type="button"
                class="btn btn-sm btn-danger"
                style="margin-left: auto;"
                title="移除设备"
                @click="deviceStore.removePeer(peer.id)"
              >
                <Trash2 :size="13" />
              </button>
            </div>
          </div>
        </div>

        <!-- 空状态 -->
        <div
          v-else
          class="card"
          style="text-align: center; padding: 48px 24px;"
        >
          <div class="radar-ring" style="margin: 0 auto 14px;">
            <Radar :size="26" />
          </div>
          <div style="font-size: 15px; font-weight: 700;">暂未发现局域网设备</div>
          <div style="font-size: 12.5px; color: var(--text-muted); margin-top: 6px; max-width: 380px; margin-inline: auto;">
            请确保手机（如 Redmi）与当前电脑在同一 Wi-Fi/局域网下并打开 SuperLink；也可以前往「关于与 mDNS 测试」开启单机自测。
          </div>
          <div style="display: flex; justify-content: center; gap: 10px; margin-top: 18px;">
            <button type="button" class="btn btn-primary" @click="deviceStore.startScan()">
              <RefreshCw :size="14" />
              <span>重新扫描</span>
            </button>
            <button type="button" class="btn" @click="showManualModal = true">
              <Link2 :size="14" />
              <span>手动直连</span>
            </button>
          </div>
        </div>
      </section>

      <!-- Tab: 高速文件传输 -->
      <section v-if="activeTab === 'transfers'">
        <div class="page-header">
          <div>
            <h1 class="page-title">高速文件传输</h1>
            <div class="page-sub">
              基于 QUIC 零拷贝裸流传输，大文件（≥16 MB）自动启用 4 流并行加速 · 支持直接拖拽到窗口发送
            </div>
          </div>
          <div style="display: flex; gap: 8px;">
            <button type="button" class="btn" @click="openReceiveFolder">
              <FolderOpen :size="15" />
              <span>打开接收目录</span>
            </button>
            <button
              v-if="completedTransfers.length > 0"
              type="button"
              class="btn btn-danger"
              @click="transferTasks = transferTasks.filter((t) => t.status === 'transferring' || t.status === 'queued'); showToast('已清空已完成记录')"
            >
              <Trash2 :size="14" />
              <span>清理记录</span>
            </button>
          </div>
        </div>

        <!-- 快捷发送 & 拖拽投放卡 -->
        <div class="card" style="margin-bottom: 18px;">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; flex-wrap: wrap;">
            <div style="display: flex; align-items: center; gap: 10px;">
              <span style="font-size: 13px; font-weight: 600;">目标设备</span>
              <select v-model="transferTargetPeerId" class="input" style="min-width: 240px;">
                <option value="">
                  {{
                    deviceStore.onlinePeers[0]
                      ? `自动选择 · ${deviceStore.onlinePeers[0].name} (${deviceStore.onlinePeers[0].ip})`
                      : '暂无在线设备'
                  }}
                </option>
                <option v-for="p in deviceStore.onlinePeers" :key="p.id" :value="p.id">
                  {{ p.name }} ({{ p.ip }}:{{ p.port }})
                </option>
              </select>
            </div>
            <div class="mono" style="font-size: 11.5px; color: var(--text-muted);">
              保存位置：{{ receiveDirPath || '~/Downloads/SuperLink' }}
            </div>
          </div>

          <div class="drop-zone" :class="{ 'is-dragover': isDraggingFile }" data-file-drop-target>
            <div class="radar-ring" style="margin: 0 auto 10px;">
              <HardDriveUpload :size="24" />
            </div>
            <div style="font-size: 15px; font-weight: 700;">
              拖拽任意文件到此窗口，即可秒速传至
              {{ effectiveTransferPeer ? effectiveTransferPeer.name : '局域网设备' }}
            </div>
            <div style="font-size: 12px; color: var(--text-muted); margin-top: 4px;">
              支持多文件并发传输 · 大文件自动 4 流并行 QUIC · 传输完成自动 SHA-256 校验
            </div>
            <div style="display: flex; justify-content: center; gap: 10px; margin-top: 16px;">
              <button
                type="button"
                class="btn btn-primary"
                :disabled="!effectiveTransferPeer"
                @click="pickAndSendToPeer(effectiveTransferPeer, 'all')"
              >
                <Upload :size="14" />
                <span>选择文件发送</span>
              </button>
              <button
                type="button"
                class="btn btn-tonal"
                :disabled="!effectiveTransferPeer"
                @click="pickAndSendToPeer(effectiveTransferPeer, 'media')"
              >
                <ImageIcon :size="14" />
                <span>发送图片 / 视频</span>
              </button>
            </div>
          </div>
        </div>

        <!-- 正在传输 -->
        <template v-if="runningTransfers.length > 0">
          <div style="font-size: 12.5px; font-weight: 700; color: var(--text-muted); margin-bottom: 8px;">
            正在传输（{{ runningTransfers.length }} 项）
          </div>
          <div style="display: flex; flex-direction: column; gap: 10px; margin-bottom: 18px;">
            <div v-for="task in runningTransfers" :key="task.id" class="card" style="border-color: var(--primary);">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px;">
                <div style="display: flex; align-items: center; gap: 12px; min-width: 0; flex: 1;">
                  <div class="radar-ring" style="width: 40px; height: 40px; border-radius: 12px;">
                    <Upload v-if="task.direction === 'send'" :size="18" />
                    <Download v-else :size="18" />
                  </div>
                  <div style="min-width: 0; flex: 1;">
                    <div style="display: flex; align-items: center; gap: 6px;">
                      <span style="font-weight: 700; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                        {{ task.fileName }}
                      </span>
                      <span v-if="task.streams > 1" class="pill pill-primary">
                        <Zap :size="11" /> {{ task.streams }} 流并行 QUIC
                      </span>
                    </div>
                    <div class="mono" style="font-size: 12px; color: var(--text-muted); margin-top: 2px;">
                      {{ task.direction === 'send' ? '发送至' : '接收自' }} {{ task.peerName }} ·
                      {{ formatBytes(task.transferredBytes) }} / {{ formatBytes(task.fileSize) }}
                    </div>
                  </div>
                </div>

                <button type="button" class="btn btn-sm btn-danger" @click="cancelDesktopTransfer(task)">
                  <X :size="13" />
                  <span>取消</span>
                </button>
              </div>

              <div class="progress-track" style="margin-top: 12px;">
                <div class="progress-fill" :style="{ width: `${task.progress}%` }" />
              </div>
              <div
                class="mono"
                style="display: flex; justify-content: space-between; font-size: 12px; color: var(--text-muted); margin-top: 6px;"
              >
                <span>
                  <strong style="color: var(--primary);">{{ formatSpeedBps(task.speedBytesPerSec) }}</strong>
                  <span v-if="task.etaSeconds > 0"> · {{ formatEta(task.etaSeconds) }}</span>
                </span>
                <span style="font-weight: 700; color: var(--primary);">{{ task.progress }}%</span>
              </div>
            </div>
          </div>
        </template>

        <!-- 传输历史 -->
        <div style="font-size: 12.5px; font-weight: 700; color: var(--text-muted); margin-bottom: 8px;">
          传输记录（{{ completedTransfers.length }} 条）
        </div>
        <div v-if="completedTransfers.length > 0" style="display: flex; flex-direction: column; gap: 10px;">
          <div v-for="task in completedTransfers" :key="task.id" class="card">
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;">
              <div style="display: flex; align-items: center; gap: 12px; min-width: 0; flex: 1;">
                <div
                  class="radar-ring"
                  style="width: 40px; height: 40px; border-radius: 12px;"
                  :style="
                    task.status === 'completed'
                      ? 'background: var(--success-soft); color: var(--success);'
                      : 'background: rgba(245,158,11,0.16); color: #f59e0b;'
                  "
                >
                  <CheckCircle2 v-if="task.status === 'completed'" :size="19" />
                  <Upload v-else-if="task.direction === 'send'" :size="18" />
                  <Download v-else :size="18" />
                </div>
                <div style="min-width: 0; flex: 1;">
                  <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                    <span style="font-weight: 700; font-size: 14px;">{{ task.fileName }}</span>
                    <span
                      class="pill"
                      :class="task.status === 'completed' ? 'pill-success' : 'pill-amber'"
                    >
                      {{
                        task.status === 'completed'
                          ? '已完成'
                          : task.status === 'cancelled'
                            ? '已取消'
                            : '失败'
                      }}
                    </span>
                    <span
                      v-if="task.status === 'completed' && task.avgMBps > 0"
                      class="pill pill-primary mono"
                    >
                      <Zap :size="11" /> {{ task.avgMBps.toFixed(1) }} MB/s
                    </span>
                  </div>
                  <div class="mono" style="font-size: 12px; color: var(--text-muted); margin-top: 2px;">
                    {{ task.direction === 'send' ? '发送至' : '接收自' }} {{ task.peerName }} ·
                    {{ formatBytes(task.fileSize) }}
                    <span v-if="task.errorMessage" style="color: var(--danger);"> · {{ task.errorMessage }}</span>
                  </div>
                </div>
              </div>

              <div style="display: flex; gap: 6px;">
                <template v-if="task.status === 'completed' && task.savedPath">
                  <button
                    type="button"
                    class="btn btn-sm btn-primary"
                    @click="copyFileToSystemClipboard(task.savedPath, Boolean(task.mimeType?.startsWith('image/')))"
                  >
                    <Copy :size="13" />
                    <span>写入剪贴板</span>
                  </button>
                  <button type="button" class="btn btn-sm btn-tonal" @click="openReceivedFile(task.savedPath)">
                    <ExternalLink :size="13" />
                    <span>打开</span>
                  </button>
                  <button type="button" class="btn btn-sm" @click="revealLocalFile(task.savedPath)">
                    <FolderOpen :size="13" />
                    <span>目录</span>
                  </button>
                </template>
                <button
                  v-else-if="task.status !== 'completed' && task.sourcePath"
                  type="button"
                  class="btn btn-sm btn-tonal"
                  @click="retryDesktopTransfer(task)"
                >
                  <RotateCcw :size="13" />
                  <span>重试</span>
                </button>
              </div>
            </div>
          </div>
        </div>
        <div v-else class="card" style="text-align: center; padding: 36px; color: var(--text-muted); font-size: 13px;">
          暂无传输记录 · 直接拖拽文件到窗口或点击上方按钮即可高速互传
        </div>
      </section>

      <!-- Tab 2: 剪贴板互传 -->
      <section v-if="activeTab === 'clipboard'">
        <div class="page-header">
          <div>
            <h1 class="page-title">跨设备剪贴板</h1>
            <div class="page-sub">
              支持双向自动同步文字、在对方浏览器打开 URL，以及手机分享图片/文件直接 Ctrl+V 粘贴
            </div>
          </div>
          <button
            v-if="clipboardHistory.length > 0"
            type="button"
            class="btn btn-danger"
            @click="clipboardHistory = []; showToast('已清空剪贴板记录')"
          >
            <Trash2 :size="14" />
            <span>清空记录</span>
          </button>
        </div>

        <!-- 实时同步控制卡 -->
        <div class="card radar-card" style="margin-bottom: 16px;">
          <div style="display: flex; align-items: center; gap: 14px;">
            <div class="radar-ring">
              <Clipboard :size="22" />
            </div>
            <div>
              <div style="display: flex; align-items: center; gap: 8px;">
                <span style="font-size: 15px; font-weight: 700;">实时同步系统剪贴板</span>
                <span class="pill" :class="clipboardAutoSync ? 'pill-success' : ''">
                  {{ clipboardAutoSync ? '监听 Ctrl+C 中' : '已暂停' }}
                </span>
              </div>
              <div style="font-size: 12px; color: var(--text-muted); margin-top: 3px;">
                本机复制文字自动推送至在线手机；收到手机文字、图片、文件直接写入 Windows 系统剪贴板（可 Ctrl+V）
              </div>
            </div>
          </div>

          <label class="switch">
            <input
              type="checkbox"
              :checked="clipboardAutoSync"
              @change="toggleClipboardAutoSync"
            />
            <span class="slider" />
          </label>
        </div>

        <!-- 发送与远程开网页输入卡 -->
        <div class="card" style="margin-bottom: 16px;">
          <div style="display: flex; gap: 10px; margin-bottom: 10px; flex-wrap: wrap;">
            <select v-model="clipboardTargetId" class="input" style="min-width: 210px;">
              <option value="">全部在线设备 ({{ deviceStore.onlinePeers.length }})</option>
              <option v-for="p in deviceStore.onlinePeers" :key="p.id" :value="p.id">
                {{ p.name }} ({{ p.ip }})
              </option>
            </select>
            <button type="button" class="btn" @click="readSystemClipToDraft">
              <Clipboard :size="14" />
              <span>读取系统剪贴板</span>
            </button>
          </div>

          <textarea
            v-model="clipboardText"
            rows="3"
            class="input"
            style="width: 100%; resize: vertical; font-family: inherit;"
            placeholder="输入或粘贴网址、验证码、代码片段…（识别到 http/https 链接时可一键在手机浏览器打开）"
            @keydown.ctrl.enter="sendClipboard(false)"
          />

          <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px;">
            <button
              v-if="draftUrl"
              type="button"
              class="btn btn-tonal"
              @click="sendClipboard(true)"
            >
              <ExternalLink :size="14" />
              <span>用对方浏览器打开</span>
            </button>
            <button
              type="button"
              class="btn btn-primary"
              :disabled="!clipboardText.trim()"
              @click="sendClipboard(false)"
            >
              <Send :size="14" />
              <span>同步到对方剪贴板</span>
            </button>
          </div>
        </div>

        <!-- 分类筛选 -->
        <div class="toolbar">
          <div class="segmented">
            <button
              v-for="tab in [
                { id: 'all', label: `全部 · ${clipboardHistory.length}` },
                { id: 'url', label: '网址链接' },
                { id: 'media', label: '图片与文件' },
                { id: 'otp', label: '验证码' },
              ] as const"
              :key="tab.id"
              type="button"
              :class="{ active: clipboardFilter === tab.id }"
              @click="clipboardFilter = tab.id"
            >
              {{ tab.label }}
            </button>
          </div>
        </div>

        <!-- 剪贴板记录流 -->
        <div v-if="filteredClipboardHistory.length > 0" style="display: flex; flex-direction: column; gap: 10px;">
          <div v-for="item in filteredClipboardHistory" :key="item.id" class="card">
            <div style="display: flex; gap: 14px; align-items: flex-start;">
              <!-- 图片缩略图预览 -->
              <img
                v-if="item.type === 'image' && item.previewDataUrl"
                :src="item.previewDataUrl"
                :alt="item.fileName || 'preview'"
                class="clip-thumb"
              />
              <div
                v-else
                class="radar-ring"
                style="width: 40px; height: 40px; border-radius: 12px;"
              >
                <Link2 v-if="item.type === 'url'" :size="18" />
                <KeyRound v-else-if="item.type === 'otp'" :size="18" />
                <ImageIcon v-else-if="item.type === 'image'" :size="18" />
                <FileText v-else :size="18" />
              </div>

              <div style="flex: 1; min-width: 0;">
                <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                  <span class="pill pill-primary">{{ item.targetName }}</span>
                  <span v-if="item.copiedToSystem" class="pill pill-success">
                    <CheckCircle2 :size="11" />
                    {{ item.copiedAsImage ? '图片已写入剪贴板 (可 Ctrl+V)' : '已写入系统剪贴板 (可 Ctrl+V)' }}
                  </span>
                  <span v-if="item.openedInBrowser" class="pill pill-primary">
                    <Globe :size="11" /> 浏览器已打开
                  </span>
                </div>

                <div
                  style="margin-top: 8px; font-size: 13.5px; word-break: break-all; line-height: 1.5; user-select: text;"
                >
                  {{ item.content }}
                </div>

                <div
                  v-if="item.fileSize"
                  class="mono"
                  style="margin-top: 4px; font-size: 11.5px; color: var(--text-muted);"
                >
                  {{ formatBytes(item.fileSize) }}
                  <span v-if="item.savedPath"> · {{ item.savedPath }}</span>
                </div>

                <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 10px;">
                  <!-- 图片 / 文件快捷按钮 -->
                  <template v-if="item.savedPath">
                    <button
                      type="button"
                      class="btn btn-sm btn-primary"
                      @click="copyFileToSystemClipboard(item.savedPath, item.type === 'image')"
                    >
                      <Copy :size="13" />
                      <span>写入剪贴板 (Ctrl+V)</span>
                    </button>
                    <button
                      type="button"
                      class="btn btn-sm btn-tonal"
                      @click="openReceivedFile(item.savedPath)"
                    >
                      <ExternalLink :size="13" />
                      <span>打开</span>
                    </button>
                    <button
                      type="button"
                      class="btn btn-sm"
                      @click="revealLocalFile(item.savedPath)"
                    >
                      <FolderOpen :size="13" />
                      <span>打开目录</span>
                    </button>
                  </template>

                  <!-- 文本快捷按钮 -->
                  <template v-else>
                    <button
                      type="button"
                      class="btn btn-sm"
                      @click="copyText(item.content, '文本')"
                    >
                      <Copy :size="13" />
                      <span>复制文字</span>
                    </button>

                    <button
                      v-if="item.otpCode"
                      type="button"
                      class="btn btn-sm pill-amber"
                      @click="copyText(item.otpCode, `验证码 ${item.otpCode}`)"
                    >
                      <KeyRound :size="13" />
                      <span>复制验证码 {{ item.otpCode }}</span>
                    </button>

                    <template v-if="extractFirstUrl(item.content)">
                      <button
                        type="button"
                        class="btn btn-sm btn-primary"
                        @click="openUrlOnPeer(item.content)"
                      >
                        <ExternalLink :size="13" />
                        <span>对方浏览器打开</span>
                      </button>
                      <button
                        type="button"
                        class="btn btn-sm btn-tonal"
                        @click="openUrlLocally(item.content)"
                      >
                        <Globe :size="13" />
                        <span>本机打开</span>
                      </button>
                    </template>
                  </template>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div v-else class="card" style="text-align: center; padding: 40px; color: var(--text-muted); font-size: 13px;">
          暂无剪贴板同步记录 · 在手机复制文字、分享图片，或在电脑按 Ctrl+C 即可实时同步
        </div>
      </section>

      <!-- Tab 3: 关于与 mDNS 测试 -->
      <section v-if="activeTab === 'diagnostics'">
        <div class="page-header">
          <div>
            <h1 class="page-title">关于与 mDNS 联调测试</h1>
            <div class="page-sub">
              直接调用本地 Go 核心库 share_lib，验证与移动端（Android / iOS）同协议互通
            </div>
          </div>
        </div>

        <!-- share_lib 基础测试 -->
        <div class="card" style="margin-bottom: 16px;">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px;">
            <div style="display: flex; align-items: center; gap: 12px;">
              <div class="radar-ring" style="width: 40px; height: 40px; border-radius: 12px;">
                <Terminal :size="18" />
              </div>
              <div>
                <div style="font-weight: 700; font-size: 14px;">share_lib 基础调用测试</div>
                <div style="font-size: 12px; color: var(--text-muted);">
                  依次测试 Version / Greet / ConnectClient / Echo 及 Wails v3 事件回调
                </div>
              </div>
            </div>
            <button
              type="button"
              class="btn btn-primary"
              :disabled="sharelibTesting"
              @click="runSharelibTest"
            >
              <Play :size="14" />
              <span>{{ sharelibTesting ? '测试中…' : '运行测试' }}</span>
            </button>
          </div>

          <div v-if="sharelibLogs.length > 0" class="log-box">
            <div v-for="(line, idx) in sharelibLogs" :key="idx">{{ line }}</div>
          </div>
        </div>

        <!-- mDNS 局域网发现测试 -->
        <div class="card">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px;">
            <div style="display: flex; align-items: center; gap: 12px;">
              <div class="radar-ring" style="width: 40px; height: 40px; border-radius: 12px; background: var(--success-soft); color: var(--success);">
                <Radar :size="18" />
              </div>
              <div>
                <div style="font-weight: 700; font-size: 14px;">
                  局域网 mDNS 设备发现测试（_superlink._udp）
                </div>
                <div class="mono" style="font-size: 12px; color: var(--text-muted);">
                  224.0.0.251:5353 · 本机 IP: {{ deviceStore.localDevice.ip }}
                </div>
              </div>
            </div>

            <span
              class="pill"
              :class="deviceStore.mdnsAdvertising || deviceStore.mdnsDiscovering ? 'pill-success' : ''"
            >
              {{ deviceStore.mdnsAdvertising || deviceStore.mdnsDiscovering ? '运行中' : '未启动' }}
            </span>
          </div>

          <div
            style="display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; border-radius: 12px; background: var(--surface-muted); margin-bottom: 12px;"
          >
            <div>
              <div style="font-size: 12.5px; font-weight: 600;">包含本机（单机自测模式）</div>
              <div style="font-size: 11.5px; color: var(--text-muted);">
                开启后可验证本机多播发包与回环收包；与 Redmi 手机互测时可保持开启或关闭
              </div>
            </div>
            <label class="switch">
              <input v-model="mdnsIncludeSelf" type="checkbox" />
              <span class="slider" />
            </label>
          </div>

          <div style="display: flex; gap: 8px; flex-wrap: wrap;">
            <button type="button" class="btn btn-primary" :disabled="mdnsBusy" @click="startMdnsDiag">
              <Radio :size="14" />
              <span>启动广播与监听</span>
            </button>
            <button
              type="button"
              class="btn btn-tonal"
              :disabled="mdnsScanning"
              @click="runMdnsScanDiag"
            >
              <Radar :size="14" />
              <span>{{ mdnsScanning ? '扫描中…' : '扫描 2.5s' }}</span>
            </button>
            <button type="button" class="btn" :disabled="mdnsBusy" @click="stopMdnsDiag">
              <Square :size="13" />
              <span>停止 mDNS</span>
            </button>
          </div>

          <div v-if="mdnsTestDevices.length > 0" style="margin-top: 14px;">
            <div style="font-size: 12px; font-weight: 600; color: var(--text-muted); margin-bottom: 8px;">
              已发现设备（{{ mdnsTestDevices.length }} 台）
            </div>
            <div style="display: flex; flex-direction: column; gap: 8px;">
              <div
                v-for="dev in mdnsTestDevices"
                :key="dev.id"
                style="display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; border-radius: 12px; background: var(--surface-muted);"
              >
                <div>
                  <div style="font-size: 13px; font-weight: 600;">
                    {{ dev.name }}
                    <span style="font-weight: 400; color: var(--text-muted);">({{ dev.platform }})</span>
                  </div>
                  <div class="mono" style="font-size: 11.5px; color: var(--text-muted);">
                    {{ dev.ip }}:{{ dev.port }} · {{ dev.protocol }}
                    <span v-if="dev.fingerprint"> · {{ dev.fingerprint }}</span>
                  </div>
                </div>
                <span class="pill mono">TTL {{ dev.ttl }}s</span>
              </div>
            </div>
          </div>

          <div v-if="mdnsLogs.length > 0" class="log-box">
            <div v-for="(line, idx) in mdnsLogs" :key="idx">{{ line }}</div>
          </div>
        </div>
      </section>
    </main>

    <!-- 手动直连弹窗 -->
    <div v-if="showManualModal" class="modal-mask" @click.self="showManualModal = false">
      <div class="modal-card">
        <div style="font-size: 16px; font-weight: 700; margin-bottom: 14px;">手动 IP 直连</div>
        <div style="display: flex; flex-direction: column; gap: 10px;">
          <input v-model="manualIp" type="text" class="input" placeholder="目标 IP（例如 192.168.50.102）" />
          <input v-model.number="manualPort" type="number" class="input" placeholder="端口（默认 4433）" />
          <input v-model="manualName" type="text" class="input" placeholder="设备备注名（可选）" />
        </div>
        <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px;">
          <button type="button" class="btn" @click="showManualModal = false">取消</button>
          <button type="button" class="btn btn-primary" @click="submitManualPeer">连接</button>
        </div>
      </div>
    </div>

    <!-- 本机节点信息弹窗 -->
    <div v-if="showIdentityModal" class="modal-mask" @click.self="showIdentityModal = false">
      <div class="modal-card">
        <div style="font-size: 16px; font-weight: 700; margin-bottom: 14px;">编辑本机节点信息</div>
        <div style="display: flex; flex-direction: column; gap: 10px;">
          <input v-model="editName" type="text" class="input" placeholder="本机设备名称" />
          <input v-model.number="editPort" type="number" class="input" placeholder="监听端口（默认 4433）" />
          <div style="display: flex; align-items: center; justify-content: space-between; padding: 6px 2px;">
            <span style="font-size: 13px;">允许附近设备发现（mDNS 广播）</span>
            <label class="switch">
              <input v-model="editDiscoverable" type="checkbox" />
              <span class="slider" />
            </label>
          </div>
        </div>
        <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px;">
          <button type="button" class="btn" @click="showIdentityModal = false">取消</button>
          <button type="button" class="btn btn-primary" @click="saveIdentity">保存</button>
        </div>
      </div>
    </div>

    <!-- 全窗口文件拖拽高亮浮层 -->
    <div v-if="isDraggingFile" class="drop-overlay">
      <HardDriveUpload :size="48" style="margin-bottom: 12px;" />
      <div style="font-size: 20px; font-weight: 700;">
        松开鼠标，立即极速发送至 {{ effectiveTransferPeer ? effectiveTransferPeer.name : '局域网设备' }}
      </div>
      <div style="font-size: 13px; opacity: 0.85; margin-top: 6px;">
        QUIC 零拷贝传输 · 大文件自动 4 流并行加速
      </div>
    </div>

    <!-- 新聊天消息悬浮弹窗（任意页面可见，支持一键直达回复） -->
    <div v-if="chatPopup" class="chat-notify-popup" @click="openChatFromPopup">
      <div class="chat-notify-avatar">
        <img
          v-if="chatPopup.previewDataUrl"
          :src="chatPopup.previewDataUrl"
          alt="sticker"
          style="width: 100%; height: 100%; object-fit: cover; border-radius: 11px;"
        />
        <span v-else-if="chatPopup.stickerEmoji" style="font-size: 24px; line-height: 1;">
          {{ chatPopup.stickerEmoji }}
        </span>
        <MessageSquare v-else :size="19" />
      </div>
      <div style="flex: 1; min-width: 0;">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
          <span style="font-size: 13px; font-weight: 700; color: var(--text);">
            {{ chatPopup.senderName }}
          </span>
          <span style="font-size: 11px; color: var(--primary); font-weight: 600;">新消息 · 点击回复</span>
        </div>
        <div
          style="font-size: 12.5px; color: var(--text-muted); margin-top: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;"
        >
          {{ chatPopup.preview }}
        </div>
      </div>
      <button
        type="button"
        style="border: none; background: transparent; color: var(--text-muted); cursor: pointer; padding: 4px; align-self: flex-start;"
        @click.stop="chatPopup = null"
      >
        <X :size="14" />
      </button>
    </div>

    <!-- 新剪贴板同步悬浮提示横幅（任意页面可见） -->
    <div v-if="syncBanner" class="sync-banner">
      <div style="display: flex; align-items: flex-start; gap: 12px;">
        <img
          v-if="syncBanner.previewDataUrl"
          :src="syncBanner.previewDataUrl"
          alt="clipboard preview"
          class="clip-thumb"
          style="width: 58px; height: 58px;"
        />
        <div style="flex: 1; min-width: 0;">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
            <span style="font-size: 13px; font-weight: 700; color: var(--primary);">
              {{ syncBanner.title }}
            </span>
            <button
              type="button"
              style="border: none; background: transparent; color: var(--text-muted); cursor: pointer; padding: 2px;"
              @click="syncBanner = null"
            >
              <X :size="14" />
            </button>
          </div>
          <div style="font-size: 11.5px; color: var(--success); font-weight: 600; margin-top: 2px;">
            {{ syncBanner.subtitle }}
          </div>
          <div
            style="font-size: 12px; color: var(--text-muted); margin-top: 5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;"
          >
            {{ syncBanner.content }}
          </div>
          <div style="display: flex; gap: 6px; margin-top: 10px; flex-wrap: wrap;">
            <button
              v-if="syncBanner.savedPath"
              type="button"
              class="btn btn-sm btn-primary"
              @click="copyFileToSystemClipboard(syncBanner.savedPath, Boolean(syncBanner.isImage))"
            >
              <Copy :size="12" /> 再次写入剪贴板
            </button>
            <button
              v-else
              type="button"
              class="btn btn-sm btn-primary"
              @click="copyText(syncBanner.content, '内容')"
            >
              <Copy :size="12" /> 复制
            </button>
            <button
              v-if="syncBanner.savedPath"
              type="button"
              class="btn btn-sm"
              @click="revealLocalFile(syncBanner.savedPath)"
            >
              <FolderOpen :size="12" /> 打开目录
            </button>
            <button
              v-if="syncBanner.isUrl"
              type="button"
              class="btn btn-sm btn-tonal"
              @click="openUrlLocally(syncBanner.content)"
            >
              <Globe :size="12" /> 打开网页
            </button>
            <button
              type="button"
              class="btn btn-sm"
              @click="activeTab = 'clipboard'; unreadClipboardCount = 0; syncBanner = null"
            >
              查看全部
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- 音视频通话浮层 -->
    <DesktopCallOverlay />

    <!-- Toast -->
    <div v-if="toastMessage" class="toast">{{ toastMessage }}</div>
  </div>
</template>
