import { ref } from 'vue'
import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import { defineStore } from 'pinia'
import { Sharelib } from '@/plugins/sharelib'
import type { ClipboardContentType, ClipboardEntry, PeerDevice } from '@/types/superlink'
import { formatHostPort, useDeviceStore } from '@/stores/device'
import { useUiStore } from '@/stores/ui'
import { createShortId, detectClipboardType } from '@/utils/format'

const AUTO_SYNC_KEY = 'superlink:clipboard-autosync:v1'

export function extractFirstUrl(text: string): string | null {
  const m = text.match(/https?:\/\/[^\s"'<>]+/i)
  return m ? m[0] : null
}

export function extractOtpCode(text: string): string | null {
  if (!text || text.length > 180) return null
  const keywordMatch = text.match(/(?:验证码|校验码|动态码|口令|code|otp|pin)[^\dA-Za-z]{0,8}(\d{4,8})\b/i)
  if (keywordMatch?.[1]) return keywordMatch[1]
  if (/^\d{4,8}$/.test(text.trim())) return text.trim()
  return null
}

function classifyClipboardContent(text: string): {
  type: ClipboardContentType
  otpCode?: string
} {
  if (extractFirstUrl(text)) {
    return { type: 'url' }
  }
  const otp = extractOtpCode(text)
  if (otp) {
    return { type: 'otp', otpCode: otp }
  }
  return { type: detectClipboardType(text) }
}

function loadAutoSync(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_SYNC_KEY)
    if (raw === null) return true
    return raw === 'true'
  } catch {
    return true
  }
}

export const useClipboardStore = defineStore('clipboard', () => {
  const autoSync = ref(loadAutoSync())
  const items = ref<ClipboardEntry[]>(
    Capacitor.isNativePlatform()
      ? []
      : [
          {
            id: 'clip_1',
            content: 'https://developer.android.com/develop/ui/views/layout/edge-to-edge',
            type: 'url',
            sourcePeerId: 'peer_macbook',
            sourcePeerName: 'MacBook Pro 14',
            direction: 'incoming',
            createdAt: Date.now() - 180_000,
            copiedToSystem: true,
          },
          {
            id: 'clip_2',
            content: '【SuperLink】您的登录验证码为 583920，5分钟内有效。',
            type: 'otp',
            otpCode: '583920',
            sourcePeerId: 'peer_windows',
            sourcePeerName: 'Studio-PC (Win11)',
            direction: 'incoming',
            createdAt: Date.now() - 900_000,
          },
        ],
  )

  const listeners: PluginListenerHandle[] = []
  let initialized = false

  function prependEntry(entry: ClipboardEntry) {
    // 避免短时间内完全相同内容的重复刷屏
    const first = items.value[0]
    if (
      first &&
      first.content === entry.content &&
      first.direction === entry.direction &&
      entry.createdAt - first.createdAt < 4000
    ) {
      return
    }
    items.value.unshift(entry)
    if (items.value.length > 60) {
      items.value.length = 60
    }
  }

  async function setAutoSync(enabled: boolean) {
    autoSync.value = enabled
    try {
      localStorage.setItem(AUTO_SYNC_KEY, String(enabled))
    } catch {
      // Ignore storage error
    }
    if (Capacitor.isNativePlatform()) {
      try {
        await Sharelib.setClipboardAutoSync({ enabled })
      } catch {
        // Ignore bridge failure
      }
    }
  }

  async function copyToSystem(text: string): Promise<boolean> {
    if (!text) return false
    if (Capacitor.isNativePlatform()) {
      try {
        const res = await Sharelib.setSystemClipboard({ text })
        if (res.ok) return true
      } catch {
        // Fall through to web clipboard API
      }
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        return true
      }
    } catch {
      // Ignore
    }
    return false
  }

  async function readFromSystem(): Promise<string> {
    if (Capacitor.isNativePlatform()) {
      try {
        const res = await Sharelib.getSystemClipboard()
        if (res.text) return res.text
      } catch {
        // Fall through
      }
    }
    try {
      if (navigator.clipboard?.readText) {
        return await navigator.clipboard.readText()
      }
    } catch {
      // Ignore
    }
    return ''
  }

  async function openUrlLocally(url: string): Promise<boolean> {
    const clean = extractFirstUrl(url) || url.trim()
    if (!clean) return false
    if (Capacitor.isNativePlatform()) {
      try {
        const res = await Sharelib.openUrl({ url: clean })
        return res.ok
      } catch {
        return false
      }
    }
    window.open(clean, '_blank', 'noopener,noreferrer')
    return true
  }

  async function sendText(
    content: string,
    targetPeer?: PeerDevice,
    options?: { openUrl?: boolean; autoCopy?: boolean; silent?: boolean },
  ): Promise<{ entry: ClipboardEntry | null; delivered: number; total: number }> {
    const trimmed = content.trim()
    if (!trimmed) return { entry: null, delivered: 0, total: 0 }

    const deviceStore = useDeviceStore()
    const classified = classifyClipboardContent(trimmed)
    const openUrl = Boolean(options?.openUrl)
    const autoCopy = options?.autoCopy ?? true

    const targets = targetPeer ? [targetPeer] : deviceStore.onlinePeers
    let delivered = 0

    if (Capacitor.isNativePlatform() && targets.length > 0) {
      const local = deviceStore.localDevice
      await Promise.all(
        targets.map(async (peer) => {
          try {
            await Sharelib.quicSendClipboard({
              addr: formatHostPort(peer.ip, peer.port),
              senderId: local.id,
              senderName: local.name,
              content: openUrl ? (extractFirstUrl(trimmed) ?? trimmed) : trimmed,
              contentType: classified.type,
              openUrl,
              autoCopy,
            })
            delivered++
          } catch {
            // Skip unreachable peer
          }
        }),
      )
    } else if (!Capacitor.isNativePlatform()) {
      delivered = targets.length
    }

    const actionPrefix = openUrl ? '对方浏览器打开 · ' : '发送至 '
    const entry: ClipboardEntry = {
      id: createShortId('clip'),
      content: trimmed,
      type: classified.type,
      otpCode: classified.otpCode,
      sourcePeerId: targetPeer?.id,
      sourcePeerName: targetPeer
        ? `${actionPrefix}${targetPeer.name}`
        : openUrl
          ? `广播至对方浏览器 (${delivered}/${targets.length})`
          : `广播至在线设备 (${delivered}/${targets.length})`,
      direction: 'outgoing',
      openedInBrowser: openUrl,
      createdAt: Date.now(),
    }
    prependEntry(entry)
    return { entry, delivered, total: targets.length }
  }

  async function sendFileToPeer(
    file: { name: string; localPath: string; mimeType: string; size: number },
    peer: PeerDevice,
    syncToClipboard: boolean,
  ) {
    const deviceStore = useDeviceStore()
    const local = deviceStore.localDevice
    const res = await Sharelib.quicSendFile({
      addr: formatHostPort(peer.ip, peer.port),
      filePath: file.localPath,
      mimeType: file.mimeType,
      senderId: local.id,
      senderName: local.name,
      syncToClipboard,
    })

    const isImg = file.mimeType.startsWith('image/')
    prependEntry({
      id: createShortId('clip'),
      content: file.name,
      type: isImg ? 'image' : 'file',
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.mimeType,
      sourcePeerId: peer.id,
      sourcePeerName: syncToClipboard
        ? `同步至 ${peer.name} 剪贴板 (${res.avgMBps.toFixed(1)} MB/s)`
        : `已发送至 ${peer.name} (${res.avgMBps.toFixed(1)} MB/s)`,
      direction: 'outgoing',
      createdAt: Date.now(),
    })
    return res
  }

  async function init(): Promise<() => void> {
    if (!Capacitor.isNativePlatform() || initialized) {
      return () => {}
    }
    initialized = true
    const uiStore = useUiStore()
    const deviceStore = useDeviceStore()

    try {
      await Sharelib.setClipboardAutoSync({ enabled: autoSync.value })

      listeners.push(
        await Sharelib.addListener('quicClipboardReceived', (ev) => {
          const text = (ev.content || '').trim()
          if (!text) return
          const classified = classifyClipboardContent(text)
          prependEntry({
            id: ev.id || createShortId('clip'),
            content: text,
            type: classified.type,
            otpCode: classified.otpCode,
            sourcePeerId: ev.senderId,
            sourcePeerName: ev.senderName || ev.remoteAddr || '局域网设备',
            direction: 'incoming',
            createdAt: ev.timestampMs || Date.now(),
            copiedToSystem: ev.copiedToSystem,
            openedInBrowser: ev.openedInBrowser,
          })

          if (ev.openedInBrowser) {
            uiStore.showToast(`已在浏览器打开来自 ${ev.senderName || '对方'} 的链接`, 2600)
          } else if (ev.copiedToSystem) {
            uiStore.showToast(`新剪贴板同步（来自 ${ev.senderName || '对方'}），已写入系统剪贴板`, 2600)
          } else {
            uiStore.showToast(`收到来自 ${ev.senderName || '对方'} 的新剪贴板内容`, 2600)
          }
        }),

        await Sharelib.addListener('quicFileReceived', (ev) => {
          prependEntry({
            id: ev.transferId || createShortId('clip'),
            content: ev.fileName,
            type: ev.isImage ? 'image' : 'file',
            fileName: ev.fileName,
            fileSize: ev.fileSize,
            savedPath: ev.savedPath,
            mimeType: ev.mimeType,
            sourcePeerId: ev.senderId,
            sourcePeerName: ev.senderName || ev.remoteAddr || '局域网设备',
            direction: 'incoming',
            createdAt: ev.timestampMs || Date.now(),
          })
          uiStore.showToast(`收到来自 ${ev.senderName || '对方'} 的文件：${ev.fileName}`, 2800)
        }),

        await Sharelib.addListener('systemClipboardChanged', (ev) => {
          if (!autoSync.value) return
          const text = (ev.text || '').trim()
          if (!text || deviceStore.onlinePeers.length === 0) return
          void sendText(text, undefined, { autoCopy: true, openUrl: false, silent: true }).then(
            ({ delivered }) => {
              if (delivered > 0) {
                uiStore.showToast(`已实时同步剪贴板到 ${delivered} 台设备`, 1800)
              }
            },
          )
        }),
      )
    } catch {
      // Ignore bridge init errors
    }

    return () => {
      for (const h of listeners) {
        void h.remove()
      }
      listeners.length = 0
      initialized = false
    }
  }

  function removeItem(id: string) {
    items.value = items.value.filter((item) => item.id !== id)
  }

  function clearAll() {
    items.value = []
  }

  return {
    autoSync,
    items,
    setAutoSync,
    copyToSystem,
    readFromSystem,
    openUrlLocally,
    sendText,
    sendFileToPeer,
    init,
    removeItem,
    clearAll,
  }
})
