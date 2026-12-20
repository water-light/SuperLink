<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import {
  Check,
  CheckCheck,
  Clipboard,
  Copy,
  CornerUpLeft,
  ExternalLink,
  FileText,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  Laptop,
  MessageSquare,
  Monitor,
  Paperclip,
  RotateCcw,
  Send,
  Smartphone,
  Tablet,
  Trash2,
  X,
} from 'lucide-vue-next'
import * as SharelibService from '../../bindings/superlink_desktop/sharelibservice'
import { extractFirstUrlFromText, useChatStore } from '../stores/chat'
import type { ChatMessage, PeerDevice } from '../types/superlink'

const emit = defineEmits<{
  toast: [message: string]
}>()

const chatStore = useChatStore()
const draftText = ref('')
const replyTo = ref<ChatMessage | null>(null)
const messageListRef = ref<HTMLElement | null>(null)
const composerInputRef = ref<HTMLTextAreaElement | null>(null)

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
      addr: `${peer.ip}:${peer.port}`,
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
              <div class="chat-bubble" :class="[msg.direction === 'outgoing' ? 'bubble-out' : 'bubble-in']">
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
                  <span v-else-if="msg.status === 'delivered'" class="chat-status-text is-ok">
                    <CheckCheck :size="12" /> 已送达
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
                    v-if="msg.type !== 'image' && msg.type !== 'file'"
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
        <div class="chat-composer">
          <div v-if="replyTo" class="chat-reply-bar">
            <span class="chat-reply-text">
              回复 {{ replyTo.senderName }}：{{ replyTo.fileName || replyTo.content }}
            </span>
            <button type="button" class="chat-reply-close" @click="replyTo = null">
              <X :size="13" />
            </button>
          </div>

          <div class="chat-composer-toolbar">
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
              Enter 发送 · Shift+Enter 换行
            </span>
          </div>

          <div class="chat-composer-input-row">
            <textarea
              ref="composerInputRef"
              v-model="draftText"
              rows="2"
              class="input chat-textarea"
              :placeholder="`发消息给 ${chatStore.activePeer.name}…`"
              @keydown="handleKeydown"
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
