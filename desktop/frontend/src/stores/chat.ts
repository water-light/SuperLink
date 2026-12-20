import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import * as SharelibService from '../../bindings/superlink_desktop/sharelibservice'
import type { QUICChatEvent, QUICTransferProgress } from '../../bindings/share_lib/models'
import type { DesktopFileEvent, PickedFileInfo } from '../../bindings/superlink_desktop/models'
import type {
  ChatMessage,
  ChatMessageType,
  ChatThreadMeta,
  DevicePlatform,
  PeerDevice,
} from '../types/superlink'
import { formatHostPort, useDeviceStore } from './device'
import { useCallStore } from './call'
import { parseStickerPayload, type BuiltinSticker } from '../utils/stickers'

const STORAGE_KEY = 'superlink-desktop:chat:v1'
const MAX_MSGS_PER_PEER = 200

interface PersistedChatState {
  messagesByPeer: Record<string, ChatMessage[]>
  metaByPeer: Record<string, ChatThreadMeta>
}

export function extractFirstUrlFromText(text: string): string | null {
  const m = text.match(/https?:\/\/[^\s"'<>]+/i)
  return m ? m[0] : null
}

export function classifyChatContent(content: string): ChatMessageType {
  const trimmed = content.trim()
  if (/^https?:\/\/\S+$/i.test(trimmed) || extractFirstUrlFromText(trimmed)) {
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

function extractIP(remoteAddr?: string): string {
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
    // ignore corrupt storage
  }
  return { messagesByPeer: {}, metaByPeer: {} }
}

export const useChatStore = defineStore('desktop-chat', () => {
  const deviceStore = useDeviceStore()
  const initial = loadPersisted()

  const messagesByPeer = ref<Record<string, ChatMessage[]>>(initial.messagesByPeer)
  const metaByPeer = ref<Record<string, ChatThreadMeta>>(initial.metaByPeer)
  const unreadByPeer = ref<Record<string, number>>({})
  const activePeerId = ref<string>('')
  const isChatTabActive = ref<boolean>(false)

  function persist() {
    try {
      const trimmedMsgs: Record<string, ChatMessage[]> = {}
      for (const [pid, list] of Object.entries(messagesByPeer.value)) {
        trimmedMsgs[pid] = list.slice(-MAX_MSGS_PER_PEER).map((m) => ({
          ...m,
          // Keep storage light: omit huge inline base64 previews > 460KB
          previewDataUrl:
            m.previewDataUrl && m.previewDataUrl.length < 460_000 ? m.previewDataUrl : undefined,
        }))
      }
      const payload: PersistedChatState = {
        messagesByPeer: trimmedMsgs,
        metaByPeer: metaByPeer.value,
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
    } catch {
      // ignore quota errors
    }
  }

  const totalUnread = computed(() =>
    Object.values(unreadByPeer.value).reduce((sum, n) => sum + (n || 0), 0),
  )

  const activeMessages = computed<ChatMessage[]>(() =>
    activePeerId.value ? (messagesByPeer.value[activePeerId.value] ?? []) : [],
  )

  const activePeer = computed<PeerDevice | null>(() => {
    if (!activePeerId.value) return null
    const live = deviceStore.peers.find((p) => p.id === activePeerId.value)
    if (live) return live
    const meta = metaByPeer.value[activePeerId.value]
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
      pinned: false,
      fingerprint: '',
      lastSeen: meta.lastAt,
      source: 'history',
    }
  })

  // Unified conversation list: merges all discovered peers + historical chat peers
  const conversationList = computed(() => {
    const map = new Map<
      string,
      {
        peer: PeerDevice
        lastMessage: string
        lastAt: number
        unread: number
      }
    >()

    for (const peer of deviceStore.peers) {
      const msgs = messagesByPeer.value[peer.id] ?? []
      const last = msgs[msgs.length - 1]
      const meta = metaByPeer.value[peer.id]
      map.set(peer.id, {
        peer,
        lastMessage: last
          ? formatPreviewLine(last)
          : meta?.lastMessage || formatHostPort(peer.ip, peer.port),
        lastAt: last?.createdAt ?? meta?.lastAt ?? 0,
        unread: unreadByPeer.value[peer.id] ?? 0,
      })
    }

    for (const [pid, meta] of Object.entries(metaByPeer.value)) {
      if (map.has(pid)) continue
      const msgs = messagesByPeer.value[pid] ?? []
      const last = msgs[msgs.length - 1]
      map.set(pid, {
        peer: {
          id: pid,
          name: meta.name,
          deviceType: meta.platform === 'ios' || meta.platform === 'android' ? 'phone' : 'desktop',
          platform: meta.platform,
          ip: meta.ip,
          port: meta.port || 4433,
          protocol: 'QUIC',
          status: 'offline',
          trusted: false,
          pinned: false,
          fingerprint: '',
          lastSeen: meta.lastAt,
          source: 'history',
        },
        lastMessage: last ? formatPreviewLine(last) : meta.lastMessage,
        lastAt: last?.createdAt ?? meta.lastAt ?? 0,
        unread: unreadByPeer.value[pid] ?? 0,
      })
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.unread !== b.unread) return b.unread - a.unread
      if (a.lastAt !== b.lastAt) return b.lastAt - a.lastAt
      const aOnline = a.peer.status !== 'offline' ? 1 : 0
      const bOnline = b.peer.status !== 'offline' ? 1 : 0
      if (aOnline !== bOnline) return bOnline - aOnline
      return a.peer.name.localeCompare(b.peer.name)
    })
  })

  function formatPreviewLine(msg: ChatMessage): string {
    if (msg.type === 'image') return `[图片] ${msg.fileName || msg.content}`
    if (msg.type === 'file') return `[文件] ${msg.fileName || msg.content}`
    if (msg.type === 'sticker') return `[表情] ${msg.stickerLabel || msg.stickerEmoji || '贴纸'}`
    if (msg.type === 'custom_sticker') return '[自定义表情包]'
    return msg.content.replace(/\s+/g, ' ').slice(0, 60)
  }

  function resolvePeerId(senderId?: string, remoteAddr?: string, senderName?: string): string {
    const cleanId = (senderId || '').trim()
    if (cleanId) {
      const byId = deviceStore.peers.find((p) => p.id === cleanId)
      if (byId) return byId.id
    }
    const ip = extractIP(remoteAddr)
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
    lastMsg: string,
    lastAt: number,
  ) {
    metaByPeer.value[peerId] = {
      peerId,
      name: name || metaByPeer.value[peerId]?.name || ip || peerId,
      platform: platform || metaByPeer.value[peerId]?.platform || 'linux',
      ip: ip || metaByPeer.value[peerId]?.ip || '',
      port: port || metaByPeer.value[peerId]?.port || 4433,
      lastMessage: lastMsg,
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

  async function sendReadReceipt(peerId: string) {
    if (!peerId) return
    const list = messagesByPeer.value[peerId]
    if (!list || list.length === 0) return

    const unacked = list.filter((m) => m.direction === 'incoming' && !m.readReceiptSent)
    if (unacked.length === 0) return

    const live = deviceStore.peers.find((p) => p.id === peerId)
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
      await SharelibService.QUICSendChat({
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
      // Revert so next open/focus retries automatically when peer comes back online
      unacked.forEach((m) => {
        m.readReceiptSent = false
      })
    }
  }

  function setChatTabActive(active: boolean) {
    isChatTabActive.value = active
    if (active) {
      if (!activePeerId.value && conversationList.value.length > 0) {
        activePeerId.value = conversationList.value[0].peer.id
      }
      if (activePeerId.value) {
        unreadByPeer.value[activePeerId.value] = 0
        void sendReadReceipt(activePeerId.value)
      }
    }
  }

  function openThread(peerId: string) {
    activePeerId.value = peerId
    unreadByPeer.value[peerId] = 0
    void sendReadReceipt(peerId)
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
    const type = classifyChatContent(content)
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
      replyPreview: replyTo ? formatPreviewLine(replyTo).slice(0, 80) : undefined,
    }

    appendMessage(peer.id, msg)
    ensureMeta(peer.id, peer.name, peer.platform, peer.ip, peer.port, formatPreviewLine(msg), now)

    try {
      await SharelibService.QUICSendChat({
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
      updateMessageStatus(peer.id, msgId, 'delivered')
    } catch (err) {
      updateMessageStatus(
        peer.id,
        msgId,
        'failed',
        err instanceof Error ? err.message : String(err),
      )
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
      replyPreview: replyTo ? formatPreviewLine(replyTo).slice(0, 80) : undefined,
    }

    appendMessage(peer.id, msg)
    ensureMeta(peer.id, peer.name, peer.platform, peer.ip, peer.port, formatPreviewLine(msg), now)

    try {
      await SharelibService.QUICSendChat({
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
      updateMessageStatus(peer.id, msgId, 'delivered')
    } catch (err) {
      updateMessageStatus(
        peer.id,
        msgId,
        'failed',
        err instanceof Error ? err.message : String(err),
      )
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
      replyPreview: replyTo ? formatPreviewLine(replyTo).slice(0, 80) : undefined,
    }

    appendMessage(peer.id, msg)
    ensureMeta(peer.id, peer.name, peer.platform, peer.ip, peer.port, formatPreviewLine(msg), now)

    try {
      await SharelibService.QUICSendChat({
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
      updateMessageStatus(peer.id, msgId, 'delivered')
    } catch (err) {
      updateMessageStatus(
        peer.id,
        msgId,
        'failed',
        err instanceof Error ? err.message : String(err),
      )
    }

    return msg
  }

  async function retryMessage(peer: PeerDevice, msg: ChatMessage) {
    if (msg.type === 'image' || msg.type === 'file') {
      if (!msg.sourcePath) return
      const local = deviceStore.localDevice
      updateMessageStatus(peer.id, msg.id, 'sending')
      try {
        await SharelibService.QUICSendFile({
          addr: formatHostPort(peer.ip, peer.port),
          transferId: msg.transferId || msg.id,
          filePath: msg.sourcePath,
          mimeType: msg.mimeType || 'application/octet-stream',
          senderId: local.id,
          senderName: local.name,
          syncToClipboard: msg.type === 'image',
        })
        updateMessageStatus(peer.id, msg.id, 'delivered')
      } catch (err) {
        updateMessageStatus(
          peer.id,
          msg.id,
          'failed',
          err instanceof Error ? err.message : String(err),
        )
      }
      return
    }

    const local = deviceStore.localDevice
    updateMessageStatus(peer.id, msg.id, 'sending')
    try {
      await SharelibService.QUICSendChat({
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
      updateMessageStatus(peer.id, msg.id, 'delivered')
    } catch (err) {
      updateMessageStatus(
        peer.id,
        msg.id,
        'failed',
        err instanceof Error ? err.message : String(err),
      )
    }
  }

  async function sendFilesInChat(
    peer: PeerDevice,
    files: PickedFileInfo[],
    syncToClipboard = false,
  ) {
    const local = deviceStore.localDevice
    const addr = formatHostPort(peer.ip, peer.port)

    for (let i = 0; i < files.length; i++) {
      const f = files[i]
      if (!f) continue
      const now = Date.now()
      const transferId = `chatf_${now}_${i}_${Math.random().toString(36).slice(2, 6)}`
      const isImage =
        (f.mimeType || '').startsWith('image/') ||
        /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name)

      let previewDataUrl = ''
      if (isImage) {
        try {
          previewDataUrl = await SharelibService.BuildImagePreview(f.path, f.mimeType || 'image/png')
        } catch {
          previewDataUrl = ''
        }
      }

      const msg: ChatMessage = {
        id: transferId,
        peerId: peer.id,
        direction: 'outgoing',
        senderName: local.name,
        type: isImage ? 'image' : 'file',
        content: f.name,
        createdAt: now,
        status: 'sending',
        fileName: f.name,
        fileSize: f.size,
        mimeType: f.mimeType,
        sourcePath: f.path,
        savedPath: f.path,
        previewDataUrl: previewDataUrl || undefined,
        transferId,
        progress: 0,
      }

      appendMessage(peer.id, msg)
      ensureMeta(peer.id, peer.name, peer.platform, peer.ip, peer.port, formatPreviewLine(msg), now)

      try {
        await SharelibService.QUICSendFile({
          addr,
          transferId,
          filePath: f.path,
          mimeType: f.mimeType || 'application/octet-stream',
          senderId: local.id,
          senderName: local.name,
          syncToClipboard: syncToClipboard || isImage,
        })
        updateMessageProgress(peer.id, transferId, 100)
        updateMessageStatus(peer.id, transferId, 'delivered')
      } catch (err) {
        updateMessageStatus(
          peer.id,
          transferId,
          'failed',
          err instanceof Error ? err.message : String(err),
        )
      }
    }
  }

  function updateMessageStatus(
    peerId: string,
    msgId: string,
    status: ChatMessage['status'],
    errorMessage?: string,
  ) {
    const list = messagesByPeer.value[peerId]
    if (!list) return
    const target = list.find((m) => m.id === msgId)
    if (!target) return
    target.status = status
    target.errorMessage = errorMessage
    if (status === 'delivered') target.progress = 100
    persist()
  }

  function updateMessageProgress(peerId: string, transferId: string, progress: number) {
    const list = messagesByPeer.value[peerId]
    if (!list) return
    const target = list.find((m) => m.transferId === transferId || m.id === transferId)
    if (target) target.progress = progress
  }

  function handleTransferProgress(prog: QUICTransferProgress) {
    if (!prog?.transferId) return
    for (const [pid, list] of Object.entries(messagesByPeer.value)) {
      const target = list.find((m) => m.transferId === prog.transferId)
      if (target) {
        target.progress = prog.progress
        if (prog.status === 'completed') {
          target.status = 'delivered'
          target.progress = 100
        } else if (prog.status === 'failed' || prog.status === 'cancelled') {
          target.status = 'failed'
          target.errorMessage = prog.errorMessage || '传输已取消'
        }
        if (pid === activePeerId.value) break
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
      // ignore malformed payload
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

  function handleIncomingChat(ev: QUICChatEvent): { peerId: string; msg: ChatMessage } | null {
    if (!ev?.content) return null
    const peerId = resolvePeerId(ev.senderId, ev.remoteAddr, ev.senderName)
    if (ev.contentType === 'read_receipt') {
      applyReadReceipt(peerId, ev.content)
      return null
    }
    if (ev.contentType === 'call_signal') {
      const ip = extractIP(ev.remoteAddr)
      const live = deviceStore.peers.find((p) => p.id === peerId)
      const callPeer: PeerDevice = live || {
        id: peerId,
        name: ev.senderName || ip || '局域网设备',
        deviceType:
          normalizePlatform(ev.senderPlatform) === 'windows' ||
          normalizePlatform(ev.senderPlatform) === 'macos'
            ? 'desktop'
            : 'phone',
        platform: normalizePlatform(ev.senderPlatform),
        ip,
        port: extractPort(ev.remoteAddr),
        protocol: 'QUIC',
        status: 'online',
        trusted: false,
        pinned: false,
        fingerprint: '',
        lastSeen: Date.now(),
        source: 'p2p',
      }
      const callStore = useCallStore()
      void callStore.handleIncomingSignal(callPeer, ev.content)
      return null
    }

    const ip = extractIP(ev.remoteAddr)
    const live = deviceStore.peers.find((p) => p.id === peerId)
    const senderName = live?.name || ev.senderName || ip || '局域网设备'
    const platform = live?.platform || normalizePlatform(ev.senderPlatform)
    const port = live?.port || 4433
    const ts = ev.timestampMs || Date.now()

    let msgType: ChatMessageType = classifyChatContent(ev.content)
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
    ensureMeta(peerId, senderName, platform, ip || live?.ip || '', port, formatPreviewLine(msg), ts)

    const isViewingNow =
      isChatTabActive.value &&
      activePeerId.value === peerId &&
      (typeof document === 'undefined' || document.visibilityState === 'visible')

    if (isViewingNow) {
      void sendReadReceipt(peerId)
    } else {
      unreadByPeer.value[peerId] = (unreadByPeer.value[peerId] ?? 0) + 1
    }

    return { peerId, msg }
  }

  function handleIncomingFile(ev: DesktopFileEvent) {
    if (!ev?.fileName) return
    const peerId = resolvePeerId(ev.senderId, ev.remoteAddr, ev.senderName)
    const ip = extractIP(ev.remoteAddr)
    const live = deviceStore.peers.find((p) => p.id === peerId)
    const senderName = live?.name || ev.senderName || ip || '局域网设备'
    const platform = live?.platform || 'ios'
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
      previewDataUrl: ev.previewDataUrl || undefined,
      transferId: ev.transferId,
      progress: 100,
      copiedToSystem: ev.copiedToSystem,
    }

    appendMessage(peerId, msg)
    ensureMeta(peerId, senderName, platform, ip || live?.ip || '', port, formatPreviewLine(msg), ts)

    const isViewingNow =
      isChatTabActive.value &&
      activePeerId.value === peerId &&
      (typeof document === 'undefined' || document.visibilityState === 'visible')

    if (isViewingNow) {
      void sendReadReceipt(peerId)
    } else {
      unreadByPeer.value[peerId] = (unreadByPeer.value[peerId] ?? 0) + 1
    }
  }

  return {
    messagesByPeer,
    metaByPeer,
    unreadByPeer,
    activePeerId,
    activePeer,
    activeMessages,
    conversationList,
    totalUnread,
    setChatTabActive,
    openThread,
    sendReadReceipt,
    clearThread,
    sendText,
    sendSticker,
    sendCustomSticker,
    appendCallRecord,
    retryMessage,
    sendFilesInChat,
    handleTransferProgress,
    handleIncomingChat,
    handleIncomingFile,
  }
})

