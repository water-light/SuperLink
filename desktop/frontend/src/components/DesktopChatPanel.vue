<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Clipboard,
  Copy,
  CornerUpLeft,
  ExternalLink,
  FileText,
  FolderOpen,
  Globe,
  Heart,
  Image as ImageIcon,
  Laptop,
  MessageSquare,
  Monitor,
  Paperclip,
  Phone,
  Plus,
  RotateCcw,
  Send,
  Smartphone,
  Smile,
  Sparkles,
  Tablet,
  Trash2,
  Video,
  X,
} from 'lucide-vue-next'
import * as SharelibService from '../../bindings/superlink_desktop/sharelibservice'
import { useCallStore } from '../stores/call'
import { extractFirstUrlFromText, useChatStore } from '../stores/chat'
import { formatHostPort } from '../stores/device'
import type { ChatMessage, PeerDevice } from '../types/superlink'
import {
  BUILTIN_STICKERS,
  EMOJI_CATEGORIES,
  encodeImageFileToStickerDataUrl,
  loadCustomStickers,
  loadRecentEmojis,
  recordRecentEmoji,
  saveCustomStickers,
  type BuiltinSticker,
  type CustomSticker,
} from '../utils/stickers'
import {
  isPopupAlertEnabled,
  isSoundAlertEnabled,
  playIncomingMessageChime,
  setPopupAlertEnabled,
  setSoundAlertEnabled,
} from '../utils/notifySound'

const emit = defineEmits<{
  toast: [message: string]
}>()

const chatStore = useChatStore()
const callStore = useCallStore()
const draftText = ref('')
const replyTo = ref<ChatMessage | null>(null)
const messageListRef = ref<HTMLElement | null>(null)
const composerInputRef = ref<HTMLTextAreaElement | null>(null)

// 表情包面板状态
const showStickerPicker = ref(false)
const stickerTab = ref<'emoji' | 'stickers' | 'custom'>('stickers')
const activeEmojiCat = ref(EMOJI_CATEGORIES[0]!.id)
const recentEmojis = ref<string[]>(loadRecentEmojis())
const customStickers = ref<CustomSticker[]>(loadCustomStickers())
const customStickerInputRef = ref<HTMLInputElement | null>(null)
const alertEnabled = ref(isSoundAlertEnabled() || isPopupAlertEnabled())
const pastingFiles = ref(false)

function toggleMessageAlerts() {
  const next = !alertEnabled.value
  alertEnabled.value = next
  setSoundAlertEnabled(next)
  setPopupAlertEnabled(next)
  if (next) {
    playIncomingMessageChime()
    emit('toast', '已开启新消息声音与弹窗提醒')
  } else {
    emit('toast', '已静音新消息声音与弹窗提醒')
  }
}

function handleStartCall(type: 'audio' | 'video') {
  const peer = chatStore.activePeer
  if (!peer) return
  void callStore.startCall(peer, type)
}

async function tryPasteClipboardFiles(e?: ClipboardEvent): Promise<boolean> {
  const peer = chatStore.activePeer
  if (!peer) return false
  if (pastingFiles.value) return false

  // If clipboard has plain text, let standard text paste run normally.
  const plainText = e?.clipboardData?.getData('text/plain') || ''
  if (plainText.trim().length > 0) {
    return false
  }

  pastingFiles.value = true
  try {
    const pastedFiles = await SharelibService.ReadSystemClipboardFiles()
    if (!pastedFiles || pastedFiles.length === 0) {
      return false
    }
    e?.preventDefault()
    if (peer.status === 'offline') {
      emit('toast', `${peer.name} 当前离线，无法发送粘贴的文件`)
      return true
    }
    const isAllImages = pastedFiles.every((f) => (f.mimeType || '').startsWith('image/'))
    void chatStore.sendFilesInChat(peer, pastedFiles, isAllImages)
    void scrollToBottom(true)
    const label =
      pastedFiles.length === 1
        ? pastedFiles[0]!.name
        : `${pastedFiles[0]!.name} 等 ${pastedFiles.length} 个文件`
    emit('toast', `Ctrl+V 已粘贴并开始发送：${label}`)
    return true
  } catch (err) {
    emit('toast', `粘贴文件失败: ${err instanceof Error ? err.message : String(err)}`)
    return false
  } finally {
    pastingFiles.value = false
  }
}

async function handleComposerPaste(e: ClipboardEvent) {
  await tryPasteClipboardFiles(e)
}

function handleGlobalChatKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
    const active = document.activeElement
    // If textarea is focused, its native @paste handler runs automatically.
    if (active === composerInputRef.value || active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA') {
      return
    }
    void tryPasteClipboardFiles()
  }
}

function handleVisibilityOrFocus() {
  if (document.visibilityState === 'visible' && chatStore.activePeerId) {
    void chatStore.sendReadReceipt(chatStore.activePeerId)
  }
}

onMounted(() => {
  window.addEventListener('focus', handleVisibilityOrFocus)
  window.addEventListener('keydown', handleGlobalChatKeydown)
  document.addEventListener('visibilitychange', handleVisibilityOrFocus)
  if (chatStore.activePeerId) {
    void chatStore.sendReadReceipt(chatStore.activePeerId)
  }
})

onUnmounted(() => {
  window.removeEventListener('focus', handleVisibilityOrFocus)
  window.removeEventListener('keydown', handleGlobalChatKeydown)
  document.removeEventListener('visibilitychange', handleVisibilityOrFocus)
})

function insertEmoji(emoji: string) {
  const el = composerInputRef.value
  if (el) {
    const start = el.selectionStart ?? draftText.value.length
    const end = el.selectionEnd ?? draftText.value.length
    draftText.value = draftText.value.slice(0, start) + emoji + draftText.value.slice(end)
    nextTick(() => {
      el.focus()
      const pos = start + emoji.length
      el.setSelectionRange(pos, pos)
    })
  } else {
    draftText.value += emoji
  }
  recentEmojis.value = recordRecentEmoji(emoji)
}

async function handleSendSticker(sticker: BuiltinSticker) {
  const peer = chatStore.activePeer
  if (!peer) return
  const quoted = replyTo.value
  replyTo.value = null
  showStickerPicker.value = false
  await chatStore.sendSticker(peer, sticker, quoted)
  void scrollToBottom(true)
}

async function handleSendCustomSticker(sticker: CustomSticker) {
  const peer = chatStore.activePeer
  if (!peer) return
  const quoted = replyTo.value
  replyTo.value = null
  showStickerPicker.value = false
  await chatStore.sendCustomSticker(peer, sticker.dataUrl, quoted)
  void scrollToBottom(true)
}

function triggerAddCustomSticker() {
  customStickerInputRef.value?.click()
}

async function handleCustomStickerPicked(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (files.length === 0) return

  let added = 0
  for (const f of files) {
    try {
      const dataUrl = await encodeImageFileToStickerDataUrl(f)
      if (!dataUrl.startsWith('data:image/')) continue
      if (customStickers.value.some((s) => s.dataUrl === dataUrl)) continue
      customStickers.value.unshift({
        id: `cst_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        dataUrl,
        label: f.name,
        createdAt: Date.now(),
      })
      added++
    } catch {
      // skip invalid file
    }
  }
  if (added > 0) {
    saveCustomStickers(customStickers.value)
    emit('toast', `已收藏 ${added} 个自定义表情包`)
  }
}

function saveDataUrlAsSticker(dataUrl?: string) {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) return
  if (customStickers.value.some((s) => s.dataUrl === dataUrl)) {
    emit('toast', '该表情已在你的收藏夹中')
    return
  }
  customStickers.value.unshift({
    id: `cst_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    dataUrl,
    createdAt: Date.now(),
  })
  saveCustomStickers(customStickers.value)
  emit('toast', '已添加到「收藏表情包」')
}

function deleteCustomSticker(id: string) {
  customStickers.value = customStickers.value.filter((s) => s.id !== id)
  saveCustomStickers(customStickers.value)
}

function peerIcon(peer: PeerDevice) {
  if (peer.deviceType === 'phone') return Smartphone
  if (peer.deviceType === 'tablet') return Tablet
  if (peer.deviceType === 'laptop') return Laptop
  return Monitor
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let val = bytes
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx++
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`
}

function formatTime(ts?: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const now = new Date()
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `${hh}:${mm}`
  }
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`
}

async function scrollToBottom(smooth = false) {
  await nextTick()
  const el = messageListRef.value
  if (!el) return
  el.scrollTo({
    top: el.scrollHeight,
    behavior: smooth ? 'smooth' : 'auto',
  })
}

watch(
  () => [chatStore.activePeerId, chatStore.activeMessages.length],
  () => {
    void scrollToBottom(false)
  },
  { immediate: true },
)

async function handleSend() {
  const peer = chatStore.activePeer
  const text = draftText.value.trim()
  if (!peer || !text) return
  const quoted = replyTo.value
  draftText.value = ''
  replyTo.value = null
  await chatStore.sendText(peer, text, quoted)
  void scrollToBottom(true)
}

function handleKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    void handleSend()
  }
}

async function handlePickFiles(mode: 'all' | 'media') {
  const peer = chatStore.activePeer
  if (!peer) {
    emit('toast', '请先选择左侧设备')
    return
  }
  if (peer.status === 'offline') {
    emit('toast', `${peer.name} 当前离线，请先确认对方已打开 SuperLink`)
    return
  }
  try {
    const picked = await SharelibService.PickFiles(mode)
    if (picked && picked.length > 0) {
      void chatStore.sendFilesInChat(peer, picked, mode === 'media')
      void scrollToBottom(true)
    }
  } catch (err) {
    emit('toast', `选择文件失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function insertSystemClipboard() {
  try {
    const text = await SharelibService.ReadSystemClipboard()
    if (!text.trim()) {
      emit('toast', '系统剪贴板为空')
      return
    }
    draftText.value = draftText.value ? `${draftText.value}\n${text}` : text
    composerInputRef.value?.focus()
  } catch {
    emit('toast', '无法读取系统剪贴板')
  }
}

async function copyText(text: string) {
  try {
    await SharelibService.WriteSystemClipboardText(text)
    emit('toast', '已复制到系统剪贴板')
  } catch {
    try {
      await navigator.clipboard.writeText(text)
      emit('toast', '已复制')
    } catch {
      emit('toast', '复制失败')
    }
  }
}

async function copyFileToClipboard(path: string, isImage: boolean) {
  try {
    await SharelibService.WriteSystemClipboardFile(path, isImage)
    emit('toast', isImage ? '图片已写入剪贴板，可直接 Ctrl+V 粘贴' : '文件已写入剪贴板，可直接 Ctrl+V 粘贴')
  } catch {
    emit('toast', '写入系统剪贴板失败')
  }
}

async function openFile(path: string) {
  try {
    await SharelibService.OpenFile(path)
  } catch {
    emit('toast', '无法打开文件')
  }
}

async function revealFile(path: string) {
  try {
    await SharelibService.RevealFile(path)
  } catch {
    emit('toast', '无法定位文件目录')
  }
}

async function openUrlLocally(text: string) {
  const url = extractFirstUrlFromText(text)
  if (!url) return
  try {
    await SharelibService.OpenURL(url)
  } catch {
    emit('toast', '本机打开链接失败')
  }
}

async function openUrlOnPeer(text: string) {
  const peer = chatStore.activePeer
  const url = extractFirstUrlFromText(text)
  if (!peer || !url) return
  try {
    await SharelibService.QUICSendClipboard({
      addr: formatHostPort(peer.ip, peer.port),
      senderId: 'desktop',
      senderName: 'SuperLink Desktop',
      content: url,
      contentType: 'url',
      openUrl: true,
      autoCopy: true,
    })
    emit('toast', `已在 ${peer.name} 浏览器打开链接`)
  } catch (err) {
    emit('toast', `远程打开失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}

function setReply(msg: ChatMessage) {
  replyTo.value = msg
  composerInputRef.value?.focus()
}

function clearCurrentChat() {
  if (!chatStore.activePeerId) return
  chatStore.clearThread(chatStore.activePeerId)
  emit('toast', '已清空当前会话记录')
}
</script>

<template>
  <div class="chat-shell">
    <!-- 左侧会话列表 -->
    <div class="chat-sidebar">
      <div class="chat-sidebar-head">
        <span>设备会话</span>
        <span class="pill">{{ chatStore.conversationList.length }}</span>
      </div>

      <div v-if="chatStore.conversationList.length > 0" class="chat-thread-list">
        <button
          v-for="item in chatStore.conversationList"
          :key="item.peer.id"
          type="button"
          class="chat-thread-item"
          :class="{ active: chatStore.activePeerId === item.peer.id }"
          @pointerdown.left="chatStore.openThread(item.peer.id)"
          @click="chatStore.openThread(item.peer.id)"
        >
          <div class="chat-avatar">
            <component :is="peerIcon(item.peer)" :size="18" />
            <span
              class="chat-status-dot"
              :class="item.peer.status !== 'offline' ? 'online' : 'offline'"
            />
          </div>
          <div class="chat-thread-body">
            <div class="chat-thread-top">
              <span class="chat-thread-name">{{ item.peer.name }}</span>
              <span v-if="item.lastAt" class="chat-thread-time">{{ formatTime(item.lastAt) }}</span>
            </div>
            <div class="chat-thread-bottom">
              <span class="chat-thread-preview">{{ item.lastMessage }}</span>
              <span v-if="item.unread > 0" class="chat-unread-badge">
                {{ item.unread > 99 ? '99+' : item.unread }}
              </span>
            </div>
          </div>
        </button>
      </div>

      <div v-else class="chat-empty-threads">
        暂未发现局域网设备，请先在「附近设备」扫描或在另一台设备打开 SuperLink。
      </div>
    </div>

    <!-- 右侧主聊天窗口 -->
    <div class="chat-main">
      <template v-if="chatStore.activePeer">
        <!-- 顶部信息栏 -->
        <div class="chat-header">
          <div style="display: flex; align-items: center; gap: 10px; min-width: 0;">
            <div class="chat-avatar" style="width: 36px; height: 36px;">
              <component :is="peerIcon(chatStore.activePeer)" :size="17" />
              <span
                class="chat-status-dot"
                :class="chatStore.activePeer.status !== 'offline' ? 'online' : 'offline'"
              />
            </div>
            <div style="min-width: 0;">
              <div style="display: flex; align-items: center; gap: 6px;">
                <span style="font-size: 15px; font-weight: 700;">{{ chatStore.activePeer.name }}</span>
                <span
                  class="pill"
                  :class="chatStore.activePeer.status !== 'offline' ? 'pill-success' : ''"
                >
                  {{ chatStore.activePeer.status !== 'offline' ? '在线 · QUIC 加密' : '离线' }}
                </span>
              </div>
              <div class="mono" style="font-size: 11.5px; color: var(--text-muted); margin-top: 1px;">
                {{ chatStore.activePeer.platform }} · {{ chatStore.activePeer.ip }}:{{ chatStore.activePeer.port }}
              </div>
            </div>
          </div>

          <div style="display: flex; align-items: center; gap: 6px;">
            <button
              type="button"
              class="btn btn-sm"
              title="语音通话（局域网/P2P 加密直连）"
              @click="handleStartCall('audio')"
            >
              <Phone :size="14" style="color: var(--success)" />
              <span>语音</span>
            </button>
            <button
              type="button"
              class="btn btn-sm"
              title="视频通话（局域网/P2P 加密直连）"
              @click="handleStartCall('video')"
            >
              <Video :size="14" style="color: var(--primary)" />
              <span>视频</span>
            </button>
            <button
              type="button"
              class="btn btn-sm"
              :title="alertEnabled ? '已开启消息声音与弹窗提醒（点击静音）' : '消息提醒已静音（点击开启）'"
              @click="toggleMessageAlerts"
            >
              <Bell v-if="alertEnabled" :size="14" style="color: var(--primary)" />
              <BellOff v-else :size="14" style="opacity: 0.55" />
            </button>
            <button
              type="button"
              class="btn btn-sm"
              title="发送文件"
              @click="handlePickFiles('all')"
            >
              <Paperclip :size="14" />
              <span>发文件</span>
            </button>
            <button
              type="button"
              class="btn btn-sm btn-danger"
              title="清空聊天记录"
              @click="clearCurrentChat"
            >
              <Trash2 :size="14" />
            </button>
          </div>
        </div>

        <!-- 消息流 -->
        <div ref="messageListRef" class="chat-messages">
          <div v-if="chatStore.activeMessages.length === 0" class="chat-empty-messages">
            <MessageSquare :size="32" style="opacity: 0.32; margin-bottom: 8px;" />
            <div style="font-weight: 600; font-size: 14px;">开始与 {{ chatStore.activePeer.name }} 局域网加密聊天</div>
            <div style="font-size: 12px; color: var(--text-muted); margin-top: 4px;">
              端到端 TLS 1.3 QUIC 直连 · 支持文字、代码块、链接、原图与大文件（也可直接拖入文件）
            </div>
          </div>

          <div
            v-for="msg in chatStore.activeMessages"
            :key="msg.id"
            class="chat-row"
            :class="msg.direction === 'outgoing' ? 'is-outgoing' : 'is-incoming'"
          >
            <div class="chat-bubble-wrap">
              <!-- 无边框大表情贴纸 -->
              <template v-if="msg.type === 'sticker'">
                <div v-if="msg.replyPreview" class="chat-sticker-quote">
                  {{ msg.replyPreview }}
                </div>
                <div
                  class="chat-sticker-card"
                  :style="{ background: msg.stickerBg || 'linear-gradient(135deg, #3b82f6, #6366f1)' }"
                >
                  <div class="chat-sticker-emoji">{{ msg.stickerEmoji || '✨' }}</div>
                  <div class="chat-sticker-label">{{ msg.stickerLabel || '表情' }}</div>
                </div>
              </template>

              <!-- 自定义图片/GIF 表情包 -->
              <template v-else-if="msg.type === 'custom_sticker'">
                <div v-if="msg.replyPreview" class="chat-sticker-quote">
                  {{ msg.replyPreview }}
                </div>
                <div class="chat-custom-sticker-box">
                  <img
                    :src="msg.previewDataUrl || msg.content"
                    alt="表情包"
                    class="chat-custom-sticker-img"
                  />
                  <button
                    type="button"
                    class="chat-sticker-fav-btn"
                    title="添加到我的表情包"
                    @click="saveDataUrlAsSticker(msg.previewDataUrl || msg.content)"
                  >
                    <Heart :size="11" /> 存为表情
                  </button>
                </div>
              </template>

              <div
                v-else
                class="chat-bubble"
                :class="[msg.direction === 'outgoing' ? 'bubble-out' : 'bubble-in']"
              >
                <!-- 引用回复块 -->
                <div v-if="msg.replyPreview" class="chat-quote">
                  {{ msg.replyPreview }}
                </div>

                <!-- 图片/文件气泡 -->
                <template v-if="msg.type === 'image' || msg.type === 'file'">
                  <div class="chat-media-block">
                    <img
                      v-if="msg.type === 'image' && msg.previewDataUrl"
                      :src="msg.previewDataUrl"
                      :alt="msg.fileName || msg.content"
                      class="chat-img-preview"
                      @click="msg.savedPath && openFile(msg.savedPath)"
                    />
                    <div class="chat-file-row">
                      <div class="chat-file-icon">
                        <ImageIcon v-if="msg.type === 'image'" :size="18" />
                        <FileText v-else :size="18" />
                      </div>
                      <div style="min-width: 0; flex: 1;">
                        <div class="chat-file-name">{{ msg.fileName || msg.content }}</div>
                        <div class="chat-file-meta mono">
                          {{ formatBytes(msg.fileSize) }}
                          <span v-if="msg.status === 'sending' && msg.progress !== undefined">
                            · {{ msg.progress }}%
                          </span>
                          <span v-else-if="msg.copiedToSystem"> · 已写入剪贴板</span>
                        </div>
                      </div>
                    </div>

                    <div v-if="msg.status === 'sending'" class="progress-track" style="margin-top: 8px; height: 5px;">
                      <div class="progress-fill" :style="{ width: `${Math.max(msg.progress ?? 8, 8)}%` }" />
                    </div>

                    <div v-if="msg.savedPath" class="chat-bubble-actions">
                      <button
                        type="button"
                        class="chat-mini-btn"
                        @click="copyFileToClipboard(msg.savedPath, msg.type === 'image')"
                      >
                        <Copy :size="11" /> Ctrl+V 剪贴板
                      </button>
                      <button
                        v-if="msg.type === 'image' && msg.previewDataUrl"
                        type="button"
                        class="chat-mini-btn"
                        @click="saveDataUrlAsSticker(msg.previewDataUrl)"
                      >
                        <Heart :size="11" /> 存为表情
                      </button>
                      <button type="button" class="chat-mini-btn" @click="openFile(msg.savedPath)">
                        <ExternalLink :size="11" /> 打开
                      </button>
                      <button type="button" class="chat-mini-btn" @click="revealFile(msg.savedPath)">
                        <FolderOpen :size="11" /> 目录
                      </button>
                    </div>
                  </div>
                </template>

                <!-- 代码块气泡 -->
                <pre v-else-if="msg.type === 'code'" class="chat-code">{{ msg.content }}</pre>

                <!-- 通话记录气泡 -->
                <div
                  v-else-if="msg.type === 'call'"
                  style="display: inline-flex; align-items: center; gap: 6px; font-weight: 500; cursor: pointer;"
                  @click="handleStartCall(msg.content.includes('视频') ? 'video' : 'audio')"
                >
                  <Video v-if="msg.content.includes('视频')" :size="15" />
                  <Phone v-else :size="15" />
                  <span>{{ msg.content.replace(/^[📞📹]\s*/, '') }}</span>
                </div>

                <!-- 普通文本 / URL 气泡 -->
                <div v-else class="chat-text">{{ msg.content }}</div>

                <!-- URL 快捷按钮 -->
                <div v-if="msg.type === 'url'" class="chat-bubble-actions">
                  <button type="button" class="chat-mini-btn" @click="openUrlLocally(msg.content)">
                    <Globe :size="11" /> 本机打开
                  </button>
                  <button type="button" class="chat-mini-btn" @click="openUrlOnPeer(msg.content)">
                    <ExternalLink :size="11" /> 对方浏览器打开
                  </button>
                </div>
              </div>

              <!-- 元信息与悬浮快捷操作 -->
              <div class="chat-meta-row">
                <span class="chat-time mono">{{ formatTime(msg.createdAt) }}</span>
                <template v-if="msg.direction === 'outgoing'">
                  <span v-if="msg.status === 'sending'" class="chat-status-text">发送中…</span>
                  <span
                    v-else-if="msg.status === 'read'"
                    class="chat-status-text is-read"
                    :title="msg.readAt ? `对方已于 ${formatTime(msg.readAt)} 阅读` : '对方已读'"
                  >
                    <CheckCheck :size="12" /> 已读
                  </span>
                  <span v-else-if="msg.status === 'delivered'" class="chat-status-text is-ok">
                    <Check :size="12" /> 已送达
                  </span>
                  <button
                    v-else-if="msg.status === 'failed'"
                    type="button"
                    class="chat-retry-btn"
                    :title="msg.errorMessage || '点击重试'"
                    @click="chatStore.activePeer && chatStore.retryMessage(chatStore.activePeer, msg)"
                  >
                    <RotateCcw :size="11" /> 发送失败 · 重试
                  </button>
                </template>
                <span v-else class="chat-status-text">
                  <Check :size="11" /> 已接收
                </span>

                <div class="chat-hover-ops">
                  <button type="button" title="引用回复" @click="setReply(msg)">
                    <CornerUpLeft :size="12" />
                  </button>
                  <button
                    v-if="msg.type === 'text' || msg.type === 'url' || msg.type === 'code'"
                    type="button"
                    title="复制"
                    @click="copyText(msg.content)"
                  >
                    <Copy :size="12" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- 底部输入栏 -->
        <div class="chat-composer" style="position: relative;">
          <input
            ref="customStickerInputRef"
            type="file"
            accept="image/*"
            multiple
            style="display: none;"
            @change="handleCustomStickerPicked"
          />

          <!-- 表情包浮层面板 -->
          <div v-if="showStickerPicker" class="chat-sticker-popover">
            <div class="chat-sticker-tabs">
              <button
                type="button"
                class="chat-sticker-tab"
                :class="{ active: stickerTab === 'stickers' }"
                @click="stickerTab = 'stickers'"
              >
                <Sparkles :size="13" /> 互动大表情
              </button>
              <button
                type="button"
                class="chat-sticker-tab"
                :class="{ active: stickerTab === 'emoji' }"
                @click="stickerTab = 'emoji'"
              >
                <Smile :size="13" /> Emoji
              </button>
              <button
                type="button"
                class="chat-sticker-tab"
                :class="{ active: stickerTab === 'custom' }"
                @click="stickerTab = 'custom'"
              >
                <Heart :size="13" /> 收藏 ({{ customStickers.length }})
              </button>
              <button
                type="button"
                class="chat-sticker-close"
                @click="showStickerPicker = false"
              >
                <X :size="14" />
              </button>
            </div>

            <!-- Tab 1: 内置大表情贴纸（点击即发） -->
            <div v-if="stickerTab === 'stickers'" class="chat-sticker-grid">
              <button
                v-for="st in BUILTIN_STICKERS"
                :key="st.id"
                type="button"
                class="chat-sticker-tile"
                :style="{ background: st.bg }"
                @click="handleSendSticker(st)"
              >
                <span class="chat-sticker-tile-emoji">{{ st.emoji }}</span>
                <span class="chat-sticker-tile-label">{{ st.label }}</span>
              </button>
            </div>

            <!-- Tab 2: 分类 Emoji（插入光标位置） -->
            <div v-else-if="stickerTab === 'emoji'" class="chat-emoji-panel">
              <div v-if="recentEmojis.length" class="chat-emoji-section">
                <div class="chat-emoji-heading">最近使用</div>
                <div class="chat-emoji-grid">
                  <button
                    v-for="em in recentEmojis"
                    :key="`rec-${em}`"
                    type="button"
                    class="chat-emoji-btn"
                    @click="insertEmoji(em)"
                  >
                    {{ em }}
                  </button>
                </div>
              </div>

              <div class="chat-emoji-cats">
                <button
                  v-for="cat in EMOJI_CATEGORIES"
                  :key="cat.id"
                  type="button"
                  class="chat-emoji-cat-btn"
                  :class="{ active: activeEmojiCat === cat.id }"
                  @click="activeEmojiCat = cat.id"
                >
                  {{ cat.icon }} {{ cat.name }}
                </button>
              </div>

              <div class="chat-emoji-grid">
                <button
                  v-for="em in EMOJI_CATEGORIES.find((c) => c.id === activeEmojiCat)?.items || []"
                  :key="em"
                  type="button"
                  class="chat-emoji-btn"
                  @click="insertEmoji(em)"
                >
                  {{ em }}
                </button>
              </div>
            </div>

            <!-- Tab 3: 自定义收藏表情包（支持静态图 & GIF） -->
            <div v-else class="chat-custom-panel">
              <div class="chat-custom-grid">
                <button
                  type="button"
                  class="chat-custom-add-tile"
                  @click="triggerAddCustomSticker"
                >
                  <Plus :size="20" />
                  <span>导入图片/GIF</span>
                </button>

                <div
                  v-for="st in customStickers"
                  :key="st.id"
                  class="chat-custom-tile"
                >
                  <img
                    :src="st.dataUrl"
                    alt="自定义表情"
                    class="chat-custom-tile-img"
                    @click="handleSendCustomSticker(st)"
                  />
                  <button
                    type="button"
                    class="chat-custom-tile-del"
                    title="删除表情"
                    @click.stop="deleteCustomSticker(st.id)"
                  >
                    <X :size="11" />
                  </button>
                </div>
              </div>
              <div v-if="customStickers.length === 0" class="chat-custom-hint">
                支持导入本地 PNG / JPG / WebP / GIF 动图，也可在聊天中点击别人发来的表情「存为表情」一键收藏。
              </div>
            </div>
          </div>

          <div v-if="replyTo" class="chat-reply-bar">
            <span class="chat-reply-text">
              回复 {{ replyTo.senderName }}：{{ replyTo.stickerLabel || replyTo.fileName || replyTo.content }}
            </span>
            <button type="button" class="chat-reply-close" @click="replyTo = null">
              <X :size="13" />
            </button>
          </div>

          <div class="chat-composer-toolbar">
            <button
              type="button"
              class="chat-tool-btn"
              :class="{ 'is-active': showStickerPicker }"
              @click="showStickerPicker = !showStickerPicker"
            >
              <Smile :size="15" />
              <span>表情包</span>
            </button>
            <button type="button" class="chat-tool-btn" @click="handlePickFiles('media')">
              <ImageIcon :size="15" />
              <span>图片/视频</span>
            </button>
            <button type="button" class="chat-tool-btn" @click="handlePickFiles('all')">
              <Paperclip :size="15" />
              <span>文件</span>
            </button>
            <button type="button" class="chat-tool-btn" @click="insertSystemClipboard">
              <Clipboard :size="15" />
              <span>贴入剪贴板</span>
            </button>
            <span style="margin-left: auto; font-size: 11px; color: var(--text-muted);">
              Enter 发送 · Ctrl+V 直接发文件/截图
            </span>
          </div>

          <div class="chat-composer-input-row">
            <textarea
              ref="composerInputRef"
              v-model="draftText"
              rows="2"
              class="input chat-textarea"
              :placeholder="`发消息给 ${chatStore.activePeer.name}，或直接 Ctrl+V 粘贴文件/截图发送…`"
              @keydown="handleKeydown"
              @paste="handleComposerPaste"
            />
            <button
              type="button"
              class="btn btn-primary chat-send-btn"
              :disabled="!draftText.trim()"
              @click="handleSend"
            >
              <Send :size="15" />
              <span>发送</span>
            </button>
          </div>
        </div>
      </template>

      <div v-else class="chat-empty-messages" style="height: 100%;">
        <MessageSquare :size="40" style="opacity: 0.25; margin-bottom: 10px;" />
        <div style="font-weight: 700; font-size: 15px;">选择左侧设备开始局域网聊天</div>
        <div style="font-size: 12.5px; color: var(--text-muted); margin-top: 4px;">
          局域网内端到端 QUIC 加密直连，不经任何服务器，消息与原图秒达
        </div>
      </div>
    </div>
  </div>
</template>
