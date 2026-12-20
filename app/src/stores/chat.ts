import { computed, ref } from 'vue'
import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import { defineStore } from 'pinia'
import {
  Sharelib,
  type QUICChatReceivedEvent,
  type QUICFileReceivedEvent,
  type QUICTransferProgressEvent,
} from '@/plugins/sharelib'
import type {
  ChatMessage,
  ChatMessageType,
  ChatThreadMeta,
  DevicePlatform,
  PeerDevice,
} from '@/types/superlink'
import { formatHostPort, useDeviceStore } from '@/stores/device'
import { useCallStore } from '@/stores/call'
import { useUiStore } from '@/stores/ui'
import { parseStickerPayload, type BuiltinSticker } from '@/utils/stickers'

const STORAGE_KEY = 'superlink-app:chat:v1'
const ALERT_ENABLED_KEY = 'superlink-app:chat-alert:v1'
const MAX_MSGS_PER_PEER = 200

export interface MobileChatPopup {
  peerId: string
  senderName: string
  preview: string
  stickerEmoji?: string
  previewDataUrl?: string
  at: number
}

interface PersistedChatState {
  messagesByPeer: Record<string, ChatMessage[]>
  metaByPeer: Record<string, ChatThreadMeta>
}

export function extractChatFirstUrl(text: string): string | null {
  const m = text.match(/https?:\/\/[^\s"'<>]+/i)
  return m ? m[0] : null
}

export function classifyChatMessage(content: string): ChatMessageType {
  const trimmed = content.trim()
  if (/^https?:\/\/\S+$/i.test(trimmed) || extractChatFirstUrl(trimmed)) {
    return 'url'
  }
  if (
    trimmed.includes('\n') &&
    /[{}();=<>]|=>|\bfunc\b|\bconst\b|\bimport\b|\bdef\b|\bclass\b/.test(trimmed)
  ) {
    return 'code'
  }
  return 'text'
}

function normalizePlatform(raw?: string): DevicePlatform {
  const v = (raw || '').toLowerCase()
  if (v === 'android' || v === 'ios' || v === 'windows' || v === 'macos' || v === 'linux') {
    return v
  }
  if (v === 'darwin') return 'macos'
  return 'linux'
}

function extractIp(remoteAddr?: string): string {
  const raw = (remoteAddr || '').trim()
  if (!raw) return ''
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']')
    return end > 1 ? raw.slice(1, end) : raw
  }
  const idx = raw.lastIndexOf(':')
  return idx > 0 ? raw.slice(0, idx) : raw
}

function extractPort(remoteAddr?: string): number {
  const raw = (remoteAddr || '').trim()
  if (!raw) return 4433
  const idx = raw.lastIndexOf(':')
  if (idx > 0 && (!raw.startsWith('[') || raw.indexOf(']') < idx)) {
    const p = Number(raw.slice(idx + 1))
    if (Number.isFinite(p) && p > 0 && p <= 65535) return p
  }
  return 4433
}

function loadPersisted(): PersistedChatState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedChatState>
      return {
        messagesByPeer: parsed.messagesByPeer || {},
        metaByPeer: parsed.metaByPeer || {},
      }
    }
  } catch {
    // ignore
  }
  return { messagesByPeer: {}, metaByPeer: {} }
}

export const useChatStore = defineStore('chat', () => {
  const deviceStore = useDeviceStore()
  const uiStore = useUiStore()
  const initial = loadPersisted()

  const messagesByPeer = ref<Record<string, ChatMessage[]>>(initial.messagesByPeer)
  const metaByPeer = ref<Record<string, ChatThreadMeta>>(initial.metaByPeer)
  const unreadByPeer = ref<Record<string, number>>({})
  const activeDetailPeerId = ref<string | null>(null)
  const alertEnabled = ref<boolean>(
    (() => {
      try {
        return localStorage.getItem(ALERT_ENABLED_KEY) !== 'false'
      } catch {
        return true
      }
    })(),
  )
  const incomingPopup = ref<MobileChatPopup | null>(null)
  let popupTimer: ReturnType<typeof setTimeout> | null = null

  function toggleAlertEnabled(): boolean {
    alertEnabled.value = !alertEnabled.value
    try {
      localStorage.setItem(ALERT_ENABLED_KEY, String(alertEnabled.value))
    } catch {
      // ignore
    }
    return alertEnabled.value
  }

  function dismissIncomingPopup() {
    incomingPopup.value = null
    if (popupTimer) {
      clearTimeout(popupTimer)
      popupTimer = null
    }
  }

  function notifyNewIncoming(popup: MobileChatPopup, isViewingNow: boolean) {
    if (!alertEnabled.value) return

    if (Capacitor.isNativePlatform()) {
      void Sharelib.notifyIncomingMessage({
        title: `来自 ${popup.senderName} 的新消息`,
        body: popup.preview,
        playSound: true,
        showBanner: !isViewingNow,
      }).catch(() => {})
    }

    if (!isViewingNow) {
      incomingPopup.value = popup
      if (popupTimer) clearTimeout(popupTimer)
      popupTimer = setTimeout(() => {
        incomingPopup.value = null
      }, 4200)
    }
  }

  function persist() {
    try {
      const trimmed: Record<string, ChatMessage[]> = {}
      for (const [pid, list] of Object.entries(messagesByPeer.value)) {
        trimmed[pid] = list.slice(-MAX_MSGS_PER_PEER).map((m) => ({
          ...m,
          previewDataUrl:
            m.previewDataUrl && m.previewDataUrl.length < 460_000 ? m.previewDataUrl : undefined,
        }))
      }
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ messagesByPeer: trimmed, metaByPeer: metaByPeer.value }),
      )
    } catch {
      // ignore quota error
    }
  }

  const totalUnread = computed(() =>
    Object.values(unreadByPeer.value).reduce((sum, n) => sum + (n || 0), 0),
  )

  function formatPreview(msg: ChatMessage): string {
    if (msg.type === 'image') return `[图片] ${msg.fileName || msg.content}`
    if (msg.type === 'file') return `[文件] ${msg.fileName || msg.content}`
    if (msg.type === 'sticker') return `[表情] ${msg.stickerLabel || msg.stickerEmoji || '贴纸'}`
    if (msg.type === 'custom_sticker') return '[自定义表情包]'
    return msg.content.replace(/\s+/g, ' ').slice(0, 60)
  }

  function getPeerOrFallback(peerId: string): PeerDevice | null {
    const live = deviceStore.getPeerById(peerId)
    if (live) return live
    const meta = metaByPeer.value[peerId]
    if (!meta) return null
    return {
      id: meta.peerId,
      name: meta.name,
      deviceType: meta.platform === 'ios' || meta.platform === 'android' ? 'phone' : 'desktop',
      platform: meta.platform,
      ip: meta.ip,
      port: meta.port || 4433,
      protocol: 'QUIC',
      status: 'offline',
      trusted: false,
      fingerprint: '',
      lastSeen: meta.lastAt,
      source: 'history',
    }
  }

  function getMessages(peerId: string): ChatMessage[] {
    return messagesByPeer.value[peerId] ?? []
  }

  const conversationList = computed(() => {
    const map = new Map<
      string,
      { peer: PeerDevice; lastMessage: string; lastAt: number; unread: number }
    >()

    for (const peer of deviceStore.peers) {
      const msgs = messagesByPeer.value[peer.id] ?? []
      const last = msgs[msgs.length - 1]
      const meta = metaByPeer.value[peer.id]
      map.set(peer.id, {
        peer,
        lastMessage: last ? formatPreview(last) : meta?.lastMessage || formatHostPort(peer.ip, peer.port),
        lastAt: last?.createdAt ?? meta?.lastAt ?? 0,
        unread: unreadByPeer.value[peer.id] ?? 0,
      })
    }

    for (const [pid, meta] of Object.entries(metaByPeer.value)) {
      if (map.has(pid)) continue
      const peer = getPeerOrFallback(pid)
      if (!peer) continue
      const msgs = messagesByPeer.value[pid] ?? []
      const last = msgs[msgs.length - 1]
      map.set(pid, {
        peer,
        lastMessage: last ? formatPreview(last) : meta.lastMessage,
        lastAt: last?.createdAt ?? meta.lastAt ?? 0,
        unread: unreadByPeer.value[pid] ?? 0,
      })
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.unread !== b.unread) return b.unread - a.unread
      if (a.lastAt !== b.lastAt) return b.lastAt - a.lastAt
      const aOn = a.peer.status !== 'offline' ? 1 : 0
      const bOn = b.peer.status !== 'offline' ? 1 : 0
      if (aOn !== bOn) return bOn - aOn
      return a.peer.name.localeCompare(b.peer.name)
    })
  })

  function resolvePeerId(senderId?: string, remoteAddr?: string, senderName?: string): string {
    const cleanId = (senderId || '').trim()
    if (cleanId && deviceStore.getPeerById(cleanId)) {
      return cleanId
    }
    const ip = extractIp(remoteAddr)
    if (ip) {
      const byIp = deviceStore.peers.find((p) => p.ip === ip)
      if (byIp) return byIp.id
    }
    if (cleanId) return cleanId
    if (ip) return `peer_${ip}`
    return `peer_${senderName || 'unknown'}`
  }

  function ensureMeta(
    peerId: string,
    name: string,
    platform: DevicePlatform,
    ip: string,
    port: number,
    lastMessage: string,
    lastAt: number,
  ) {
    metaByPeer.value[peerId] = {
      peerId,
      name: name || metaByPeer.value[peerId]?.name || ip || peerId,
      platform: platform || metaByPeer.value[peerId]?.platform || 'linux',
      ip: ip || metaByPeer.value[peerId]?.ip || '',
      port: port || metaByPeer.value[peerId]?.port || 4433,
      lastMessage,
      lastAt,
    }
  }

  function appendMessage(peerId: string, msg: ChatMessage) {
    const list = messagesByPeer.value[peerId] ?? []
    if (list.some((m) => m.id === msg.id)) return
    const next = [...list, msg]
    if (next.length > MAX_MSGS_PER_PEER) {
      next.splice(0, next.length - MAX_MSGS_PER_PEER)
    }
    messagesByPeer.value[peerId] = next
    persist()
  }

  function updateStatus(
    peerId: string,
    msgId: string,
    status: ChatMessage['status'],
    errorMessage?: string,
  ) {
    const list = messagesByPeer.value[peerId]
    if (!list) return
    const found = list.find((m) => m.id === msgId)
    if (!found) return
    found.status = status
    found.errorMessage = errorMessage
    if (status === 'delivered') found.progress = 100
    persist()
  }

  async function sendReadReceipt(peerId: string) {
    if (!peerId || !Capacitor.isNativePlatform()) return
    const list = messagesByPeer.value[peerId]
    if (!list || list.length === 0) return

    const unacked = list.filter((m) => m.direction === 'incoming' && !m.readReceiptSent)
    if (unacked.length === 0) return

    const live = deviceStore.getPeerById(peerId)
    const meta = metaByPeer.value[peerId]
    const ip = live?.ip || meta?.ip
    const port = live?.port || meta?.port || 4433
    if (!ip) return

    const ids = unacked.map((m) => m.id)
    unacked.forEach((m) => {
      m.readReceiptSent = true
    })
    persist()

    const local = deviceStore.localDevice
    try {
      await Sharelib.quicSendChat({
        addr: formatHostPort(ip, port),
        msgId: `rr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        senderId: local.id,
        senderName: local.name,
        senderPlatform: local.platform,
        content: JSON.stringify({ messageIds: ids, readAtMs: Date.now() }),
        contentType: 'read_receipt',
        replyToId: '',
        replyPreview: '',
      })
    } catch {
      unacked.forEach((m) => {
        m.readReceiptSent = false
      })
    }
  }

  function enterDetail(peerId: string) {
    activeDetailPeerId.value = peerId
    unreadByPeer.value[peerId] = 0
    void sendReadReceipt(peerId)
  }

  function leaveDetail(peerId: string) {
    if (activeDetailPeerId.value === peerId) {
      activeDetailPeerId.value = null
    }
  }

  function clearThread(peerId: string) {
    messagesByPeer.value[peerId] = []
    unreadByPeer.value[peerId] = 0
    if (metaByPeer.value[peerId]) {
      metaByPeer.value[peerId].lastMessage = ''
    }
    persist()
  }

  async function sendText(
    peer: PeerDevice,
    rawContent: string,
    replyTo?: ChatMessage | null,
  ): Promise<ChatMessage> {
    const content = rawContent.trim()
    const now = Date.now()
    const msgId = `chat_${now}_${Math.random().toString(36).slice(2, 6)}`
    const type = classifyChatMessage(content)
    const local = deviceStore.localDevice

    const msg: ChatMessage = {
      id: msgId,
      peerId: peer.id,
      direction: 'outgoing',
      senderName: local.name,
      type,
      content,
      createdAt: now,
      status: 'sending',
      replyToId: replyTo?.id,
      replyPreview: replyTo ? formatPreview(replyTo).slice(0, 80) : undefined,
    }

    appendMessage(peer.id, msg)
    ensureMeta(peer.id, peer.name, peer.platform, peer.ip, peer.port, formatPreview(msg), now)

    if (!Capacitor.isNativePlatform()) {
      updateStatus(peer.id, msgId, 'delivered')
      return msg
    }

    try {
      await Sharelib.quicSendChat({
        addr: formatHostPort(peer.ip, peer.port),
        msgId,
        senderId: local.id,
        senderName: local.name,
        senderPlatform: local.platform,
        content,
        contentType: type,
        replyToId: msg.replyToId || '',
        replyPreview: msg.replyPreview || '',
      })
      updateStatus(peer.id, msgId, 'delivered')
    } catch (err) {
      updateStatus(peer.id, msgId, 'failed', err instanceof Error ? err.message : String(err))
    }

    return msg
  }

  async function sendSticker(
    peer: PeerDevice,
    sticker: BuiltinSticker,
    replyTo?: ChatMessage | null,
  ): Promise<ChatMessage> {
    const now = Date.now()
    const msgId = `st_${now}_${Math.random().toString(36).slice(2, 6)}`
    const local = deviceStore.localDevice
    const payload = JSON.stringify(sticker)

    const msg: ChatMessage = {
      id: msgId,
      peerId: peer.id,
      direction: 'outgoing',
      senderName: local.name,
      type: 'sticker',
      content: payload,
      stickerEmoji: sticker.emoji,
      stickerLabel: sticker.label,
      stickerBg: sticker.bg,
      createdAt: now,
      status: 'sending',
      replyToId: replyTo?.id,
      replyPreview: replyTo ? formatPreview(replyTo).slice(0, 80) : undefined,
    }

    appendMessage(peer.id, msg)
    ensureMeta(peer.id, peer.name, peer.platform, peer.ip, peer.port, formatPreview(msg), now)

    if (!Capacitor.isNativePlatform()) {
      updateStatus(peer.id, msgId, 'delivered')
      return msg
    }

    try {
      await Sharelib.quicSendChat({
        addr: formatHostPort(peer.ip, peer.port),
        msgId,
        senderId: local.id,
        senderName: local.name,
        senderPlatform: local.platform,
        content: payload,
        contentType: 'sticker',
        replyToId: msg.replyToId || '',
        replyPreview: msg.replyPreview || '',
      })
      updateStatus(peer.id, msgId, 'delivered')
    } catch (err) {
      updateStatus(peer.id, msgId, 'failed', err instanceof Error ? err.message : String(err))
    }

    return msg
  }

  async function sendCustomSticker(
    peer: PeerDevice,
    dataUrl: string,
    replyTo?: ChatMessage | null,
  ): Promise<ChatMessage> {
    const now = Date.now()
    const msgId = `cst_${now}_${Math.random().toString(36).slice(2, 6)}`
    const local = deviceStore.localDevice

    const msg: ChatMessage = {
      id: msgId,
      peerId: peer.id,
      direction: 'outgoing',
      senderName: local.name,
      type: 'custom_sticker',
      content: dataUrl,
      previewDataUrl: dataUrl,
      createdAt: now,
      status: 'sending',
      replyToId: replyTo?.id,
      replyPreview: replyTo ? formatPreview(replyTo).slice(0, 80) : undefined,
    }

    appendMessage(peer.id, msg)
    ensureMeta(peer.id, peer.name, peer.platform, peer.ip, peer.port, formatPreview(msg), now)

    if (!Capacitor.isNativePlatform()) {
      updateStatus(peer.id, msgId, 'delivered')
      return msg
    }

    try {
      await Sharelib.quicSendChat({
        addr: formatHostPort(peer.ip, peer.port),
        msgId,
        senderId: local.id,
        senderName: local.name,
        senderPlatform: local.platform,
        content: dataUrl,
        contentType: 'custom_sticker',
        replyToId: msg.replyToId || '',
        replyPreview: msg.replyPreview || '',
      })
      updateStatus(peer.id, msgId, 'delivered')
    } catch (err) {
      updateStatus(peer.id, msgId, 'failed', err instanceof Error ? err.message : String(err))
    }

    return msg
  }

  async function retryMessage(peer: PeerDevice, msg: ChatMessage) {
    const local = deviceStore.localDevice
    updateStatus(peer.id, msg.id, 'sending')
    try {
      if ((msg.type === 'image' || msg.type === 'file') && msg.sourceUri) {
        await Sharelib.quicSendUri({
          addr: formatHostPort(peer.ip, peer.port),
          uri: msg.sourceUri,
          transferId: msg.transferId || msg.id,
          fileName: msg.fileName || msg.content,
          fileSize: msg.fileSize || 0,
          mimeType: msg.mimeType || 'application/octet-stream',
          senderId: local.id,
          senderName: local.name,
          syncToClipboard: msg.type === 'image',
        })
      } else {
        await Sharelib.quicSendChat({
          addr: formatHostPort(peer.ip, peer.port),
          msgId: msg.id,
          senderId: local.id,
          senderName: local.name,
          senderPlatform: local.platform,
          content: msg.content,
          contentType: msg.type,
          replyToId: msg.replyToId || '',
          replyPreview: msg.replyPreview || '',
        })
      }
      updateStatus(peer.id, msg.id, 'delivered')
    } catch (err) {
      updateStatus(peer.id, msg.id, 'failed', err instanceof Error ? err.message : String(err))
    }
  }

  async function pickAndSendFiles(peer: PeerDevice, mimeFilter = '*/*') {
    if (!Capacitor.isNativePlatform()) {
      uiStore.showToast('请在 Android / iOS 真机上选择本地文件')
      return
    }
    const res = await Sharelib.pickFiles({ mimeType: mimeFilter })
    const picked = res?.files ?? []
    if (picked.length === 0) return

    const local = deviceStore.localDevice
    const addr = formatHostPort(peer.ip, peer.port)

    for (let i = 0; i < picked.length; i++) {
      const file = picked[i]!
      const now = Date.now()
      const transferId = `chatf_${now}_${i}_${Math.random().toString(36).slice(2, 6)}`
      const isImg =
        (file.mimeType || '').startsWith('image/') ||
        /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name)
      const localFilePath = file.uri.startsWith('file://')
        ? decodeURIComponent(file.uri.replace(/^file:\/\//, ''))
        : undefined

      const msg: ChatMessage = {
        id: transferId,
        peerId: peer.id,
        direction: 'outgoing',
        senderName: local.name,
        type: isImg ? 'image' : 'file',
        content: file.name,
        createdAt: now,
        status: 'sending',
        fileName: file.name,
        fileSize: file.size,
        mimeType: file.mimeType,
        sourceUri: file.uri,
        savedPath: localFilePath,
        transferId,
        progress: 0,
      }

      appendMessage(peer.id, msg)
      ensureMeta(peer.id, peer.name, peer.platform, peer.ip, peer.port, formatPreview(msg), now)

      try {
        await Sharelib.quicSendUri({
          addr,
          uri: file.uri,
          transferId,
          fileName: file.name,
          fileSize: file.size,
          mimeType: file.mimeType || 'application/octet-stream',
          senderId: local.id,
          senderName: local.name,
          syncToClipboard: isImg,
        })
        updateStatus(peer.id, transferId, 'delivered')
      } catch (err) {
        updateStatus(
          peer.id,
          transferId,
          'failed',
          err instanceof Error ? err.message : String(err),
        )
      }
    }
  }

  function applyReadReceipt(peerId: string, rawPayload: string) {
    let messageIds: string[] = []
    let readAtMs = Date.now()
    try {
      const parsed = JSON.parse(rawPayload) as { messageIds?: string[]; readAtMs?: number }
      if (Array.isArray(parsed.messageIds)) messageIds = parsed.messageIds
      if (typeof parsed.readAtMs === 'number' && parsed.readAtMs > 0) readAtMs = parsed.readAtMs
    } catch {
      // ignore
    }

    const list = messagesByPeer.value[peerId]
    if (!list || list.length === 0) return
    const idSet = new Set(messageIds)
    let changed = false
    for (const m of list) {
      if (m.direction !== 'outgoing' || m.status === 'failed' || m.status === 'read') continue
      const matched =
        idSet.size > 0
          ? idSet.has(m.id) || (m.transferId ? idSet.has(m.transferId) : false)
          : m.createdAt <= readAtMs
      if (matched) {
        m.status = 'read'
        m.readAt = readAtMs
        changed = true
      }
    }
    if (changed) persist()
  }

  function appendCallRecord(peer: PeerDevice, dir: 'outgoing' | 'incoming', summary: string) {
    const ts = Date.now()
    const msg: ChatMessage = {
      id: `call_${ts}_${Math.random().toString(36).slice(2, 6)}`,
      peerId: peer.id,
      direction: dir,
      senderName: dir === 'outgoing' ? deviceStore.localDevice.name : peer.name,
      type: 'call',
      content: summary,
      createdAt: ts,
      status: 'delivered',
    }
    appendMessage(peer.id, msg)
    ensureMeta(peer.id, peer.name, peer.platform, peer.ip, peer.port, summary, ts)
  }

  function handleIncomingChat(ev: QUICChatReceivedEvent) {
    if (!ev?.content) return
    const peerId = resolvePeerId(ev.senderId, ev.remoteAddr, ev.senderName)
    if (ev.contentType === 'read_receipt') {
      applyReadReceipt(peerId, ev.content)
      return
    }
    if (ev.contentType === 'call_signal') {
      const ip = extractIp(ev.remoteAddr)
      const live = deviceStore.getPeerById(peerId)
      const callPeer: PeerDevice = live || {
        id: peerId,
        name: ev.senderName || ip || '局域网设备',
        deviceType: normalizePlatform(ev.senderPlatform) === 'windows' || normalizePlatform(ev.senderPlatform) === 'macos' ? 'desktop' : 'phone',
        platform: normalizePlatform(ev.senderPlatform),
        ip,
        port: extractPort(ev.remoteAddr),
        protocol: 'QUIC',
        status: 'online',
        trusted: false,
        fingerprint: '',
        lastSeen: Date.now(),
        source: 'p2p',
      }
      const callStore = useCallStore()
      void callStore.handleIncomingSignal(callPeer, ev.content, ev)
      return
    }

    const ip = extractIp(ev.remoteAddr)
    const live = deviceStore.getPeerById(peerId)
    const senderName = live?.name || ev.senderName || ip || '局域网设备'
    const platform = live?.platform || normalizePlatform(ev.senderPlatform)
    const port = live?.port || 4433
    const ts = ev.timestampMs || Date.now()

    let msgType: ChatMessageType = classifyChatMessage(ev.content)
    let stickerEmoji: string | undefined
    let stickerLabel: string | undefined
    let stickerBg: string | undefined
    let previewDataUrl: string | undefined

    if (ev.contentType === 'url' || ev.contentType === 'code') {
      msgType = ev.contentType
    } else if (ev.contentType === 'sticker') {
      const st = parseStickerPayload(ev.content)
      if (st) {
        msgType = 'sticker'
        stickerEmoji = st.emoji
        stickerLabel = st.label
        stickerBg = st.bg
      }
    } else if (ev.contentType === 'custom_sticker' && ev.content.startsWith('data:image/')) {
      msgType = 'custom_sticker'
      previewDataUrl = ev.content
    }

    const msg: ChatMessage = {
      id: ev.id || `in_${ts}_${Math.random().toString(36).slice(2, 6)}`,
      peerId,
      direction: 'incoming',
      senderName,
      type: msgType,
      content: ev.content,
      stickerEmoji,
      stickerLabel,
      stickerBg,
      previewDataUrl,
      createdAt: ts,
      status: 'delivered',
      replyToId: ev.replyToId || undefined,
      replyPreview: ev.replyPreview || undefined,
    }

    appendMessage(peerId, msg)
    ensureMeta(peerId, senderName, platform, ip || live?.ip || '', port, formatPreview(msg), ts)

    const isViewingNow =
      activeDetailPeerId.value === peerId &&
      (typeof document === 'undefined' || document.visibilityState === 'visible')

    if (isViewingNow) {
      void sendReadReceipt(peerId)
    } else {
      unreadByPeer.value[peerId] = (unreadByPeer.value[peerId] ?? 0) + 1
    }
    notifyNewIncoming(
      {
        peerId,
        senderName,
        preview: formatPreview(msg),
        stickerEmoji: msg.type === 'sticker' ? msg.stickerEmoji : undefined,
        previewDataUrl: msg.type === 'custom_sticker' ? msg.previewDataUrl : undefined,
        at: ts,
      },
      isViewingNow,
    )
  }

  function handleIncomingFile(ev: QUICFileReceivedEvent) {
    if (!ev?.fileName) return
    const peerId = resolvePeerId(ev.senderId, ev.remoteAddr, ev.senderName)
    const ip = extractIp(ev.remoteAddr)
    const live = deviceStore.getPeerById(peerId)
    const senderName = live?.name || ev.senderName || ip || '局域网设备'
    const platform = live?.platform || 'windows'
    const port = live?.port || 4433
    const ts = ev.timestampMs || Date.now()

    const msg: ChatMessage = {
      id: ev.transferId || `file_${ts}_${Math.random().toString(36).slice(2, 6)}`,
      peerId,
      direction: 'incoming',
      senderName,
      type: ev.isImage ? 'image' : 'file',
      content: ev.fileName,
      createdAt: ts,
      status: 'delivered',
      fileName: ev.fileName,
      fileSize: ev.fileSize,
      mimeType: ev.mimeType,
      savedPath: ev.savedPath,
      transferId: ev.transferId,
      progress: 100,
    }

    appendMessage(peerId, msg)
    ensureMeta(peerId, senderName, platform, ip || live?.ip || '', port, formatPreview(msg), ts)

    const isViewingNow =
      activeDetailPeerId.value === peerId &&
      (typeof document === 'undefined' || document.visibilityState === 'visible')

    if (isViewingNow) {
      void sendReadReceipt(peerId)
    } else {
      unreadByPeer.value[peerId] = (unreadByPeer.value[peerId] ?? 0) + 1
    }
    notifyNewIncoming(
      {
        peerId,
        senderName,
        preview: formatPreview(msg),
        at: ts,
      },
      isViewingNow,
    )
  }

  function handleTransferProgress(prog: QUICTransferProgressEvent) {
    if (!prog?.transferId) return
    for (const list of Object.values(messagesByPeer.value)) {
      const target = list.find((m) => m.transferId === prog.transferId)
      if (target) {
        target.progress = prog.progress
        if (prog.status === 'completed') {
          target.status = 'delivered'
          target.progress = 100
        } else if (prog.status === 'failed' || prog.status === 'cancelled') {
          target.status = 'failed'
          target.errorMessage = prog.errorMessage || '传输失败'
        }
        break
      }
    }
  }

  async function init(): Promise<() => void> {
    if (!Capacitor.isNativePlatform()) {
      return () => {}
    }
    const handles: PluginListenerHandle[] = []
    try {
      handles.push(await Sharelib.addListener('quicChatReceived', handleIncomingChat))
      handles.push(await Sharelib.addListener('quicFileReceived', handleIncomingFile))
      handles.push(await Sharelib.addListener('quicTransferProgress', handleTransferProgress))
    } catch {
      // ignore
    }
    return () => {
      handles.forEach((h) => void h.remove())
    }
  }

  return {
    messagesByPeer,
    metaByPeer,
    unreadByPeer,
    totalUnread,
    alertEnabled,
    incomingPopup,
    toggleAlertEnabled,
    dismissIncomingPopup,
    conversationList,
    getPeerOrFallback,
    getMessages,
    enterDetail,
    leaveDetail,
    sendReadReceipt,
    clearThread,
    sendText,
    sendSticker,
    sendCustomSticker,
    appendCallRecord,
    retryMessage,
    pickAndSendFiles,
    init,
  }
})

