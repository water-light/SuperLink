<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import { kNavbar, kNavbarBackLink, kPage } from 'konsta/vue'
import {
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Copy,
  CornerUpLeft,
  ExternalLink,
  FileText,
  Globe,
  Heart,
  Image as ImageIcon,
  MessageSquare,
  Paperclip,
  Phone,
  Plus,
  RotateCcw,
  Send,
  Smile,
  Sparkles,
  Trash2,
  Video,
  X,
} from 'lucide-vue-next'
import { Sharelib } from '@/plugins/sharelib'
import { safeBack } from '@/router'
import { useCallStore } from '@/stores/call'
import { extractChatFirstUrl, useChatStore } from '@/stores/chat'
import { useClipboardStore } from '@/stores/clipboard'
import { useUiStore } from '@/stores/ui'
import type { ChatMessage } from '@/types/superlink'
import { formatBytes, formatPlatformLabel } from '@/utils/format'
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
} from '@/utils/stickers'

defineOptions({ name: 'ChatDetailView' })

const route = useRoute()
const callStore = useCallStore()
const chatStore = useChatStore()
const clipboardStore = useClipboardStore()
const uiStore = useUiStore()

const peerId = computed(() => decodeURIComponent(String(route.params.peerId || '')))
const peer = computed(() => chatStore.getPeerOrFallback(peerId.value))
const messages = computed(() => chatStore.getMessages(peerId.value))
const isOnline = computed(() => peer.value !== null && peer.value.status !== 'offline')

const draftText = ref('')
const replyTo = ref<ChatMessage | null>(null)
const listRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLTextAreaElement | null>(null)

// 表情包抽屉状态
const showStickerDrawer = ref(false)
const stickerTab = ref<'stickers' | 'emoji' | 'custom'>('stickers')
const activeEmojiCat = ref(EMOJI_CATEGORIES[0]!.id)
const recentEmojis = ref<string[]>(loadRecentEmojis())
const customStickers = ref<CustomSticker[]>(loadCustomStickers())
const customStickerInputRef = ref<HTMLInputElement | null>(null)

function handleVisibilityChange() {
  if (document.visibilityState === 'visible' && peerId.value) {
    void chatStore.sendReadReceipt(peerId.value)
  }
}

const navbarColors = {
  bgIos: 'bg-transparent',
  bgMaterial: 'bg-transparent',
}

function formatMsgTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function previewSrc(path?: string): string {
  if (!path) return ''
  return Capacitor.convertFileSrc(path)
}

async function scrollToBottom(smooth = false) {
  await nextTick()
  const el = listRef.value
  if (!el) return
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
}

onMounted(() => {
  document.addEventListener('visibilitychange', handleVisibilityChange)
  if (peerId.value) {
    chatStore.enterDetail(peerId.value)
  }
  void scrollToBottom(false)
})

onUnmounted(() => {
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  if (peerId.value) {
    chatStore.leaveDetail(peerId.value)
  }
})

watch(
  () => [peerId.value, messages.value.length],
  () => {
    if (peerId.value) chatStore.enterDetail(peerId.value)
    void scrollToBottom(true)
  },
)

async function handleSend() {
  const target = peer.value
  const text = draftText.value.trim()
  if (!target || !text) return
  const quoted = replyTo.value
  draftText.value = ''
  replyTo.value = null
  await chatStore.sendText(target, text, quoted)
  void scrollToBottom(true)
}

async function handlePickFile(mime: string) {
  const target = peer.value
  if (!target) return
  if (target.status === 'offline') {
    uiStore.showToast(`${target.name} 当前离线`)
    return
  }
  try {
    await chatStore.pickAndSendFiles(target, mime)
    void scrollToBottom(true)
  } catch (err) {
    uiStore.showToast(`发送失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function copyMessageText(text: string) {
  await clipboardStore.copyToSystem(text)
  uiStore.showToast('已复制到系统剪贴板')
}

async function openUrlLocally(text: string) {
  const url = extractChatFirstUrl(text)
  if (!url) return
  const ok = await clipboardStore.openUrlLocally(url)
  if (!ok) uiStore.showToast('无法打开该链接')
}

async function openUrlOnPeer(text: string) {
  const target = peer.value
  const url = extractChatFirstUrl(text)
  if (!target || !url) return
  const { delivered } = await clipboardStore.sendText(url, target, {
    openUrl: true,
    autoCopy: true,
  })
  uiStore.showToast(delivered > 0 ? `已在 ${target.name} 浏览器打开` : '对方离线或打开失败')
}

async function openLocalFile(msg: ChatMessage) {
  if (!msg.savedPath || !Capacitor.isNativePlatform()) return
  try {
    await Sharelib.openLocalFile({ filePath: msg.savedPath, mimeType: msg.mimeType })
  } catch {
    uiStore.showToast('无法预览该文件')
  }
}

function handleQuote(msg: ChatMessage) {
  replyTo.value = msg
  inputRef.value?.focus()
}

function handleClear() {
  if (!peerId.value) return
  chatStore.clearThread(peerId.value)
  uiStore.showToast('已清空聊天记录')
}

function handleToggleAlerts() {
  const enabled = chatStore.toggleAlertEnabled()
  uiStore.showToast(enabled ? '已开启新消息弹窗与声音提示' : '已静音消息提醒')
}

function handleStartCall(type: 'audio' | 'video') {
  const target = peer.value
  if (!target) return
  void callStore.startCall(target, type)
}

function toggleStickerDrawer() {
  showStickerDrawer.value = !showStickerDrawer.value
  if (showStickerDrawer.value) {
    inputRef.value?.blur()
    void scrollToBottom(true)
  }
}

function insertEmoji(emoji: string) {
  draftText.value += emoji
  recentEmojis.value = recordRecentEmoji(emoji)
}

async function handleSendSticker(sticker: BuiltinSticker) {
  const target = peer.value
  if (!target) return
  const quoted = replyTo.value
  replyTo.value = null
  showStickerDrawer.value = false
  await chatStore.sendSticker(target, sticker, quoted)
  void scrollToBottom(true)
}

async function handleSendCustomSticker(sticker: CustomSticker) {
  const target = peer.value
  if (!target) return
  const quoted = replyTo.value
  replyTo.value = null
  showStickerDrawer.value = false
  await chatStore.sendCustomSticker(target, sticker.dataUrl, quoted)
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
    uiStore.showToast(`已收藏 ${added} 个表情包`)
  }
}

function saveStickerToCollection(dataUrl?: string) {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) return
  if (customStickers.value.some((s) => s.dataUrl === dataUrl)) {
    uiStore.showToast('该表情已在收藏夹中')
    return
  }
  customStickers.value.unshift({
    id: `cst_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    dataUrl,
    createdAt: Date.now(),
  })
  saveCustomStickers(customStickers.value)
  uiStore.showToast('已添加到「收藏表情包」')
}

function deleteCustomSticker(id: string) {
  customStickers.value = customStickers.value.filter((s) => s.id !== id)
  saveCustomStickers(customStickers.value)
}
</script>

<template>
  <k-page class="sl-page">
    <div class="fixed top-0 right-0 bottom-0 left-0 w-full h-full flex flex-col overflow-x-hidden">
      <k-navbar
        :title="peer?.name || '局域网聊天'"
        :subtitle="
          peer
            ? `${isOnline ? '在线 · QUIC 加密' : '离线'} · ${formatPlatformLabel(peer.platform)}`
            : ''
        "
        :outline="false"
        :colors="navbarColors"
        bg-class="bg-[#f4f6fb]/85 dark:bg-[#0b0d12]/85 backdrop-blur-xl"
      >
        <template #left>
          <k-navbar-back-link text="返回" @click="safeBack('/chat')" />
        </template>
        <template #right>
          <div class="flex items-center space-x-1.5 pr-1">
            <button
              type="button"
              aria-label="语音通话"
              class="sl-navbar-btn"
              @click="handleStartCall('audio')"
            >
              <Phone class="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            </button>
            <button
              type="button"
              aria-label="视频通话"
              class="sl-navbar-btn"
              @click="handleStartCall('video')"
            >
              <Video class="w-4 h-4 text-[#007aff]" />
            </button>
            <button
              type="button"
              :aria-label="chatStore.alertEnabled ? '静音提醒' : '开启声音与弹窗提醒'"
              class="sl-navbar-btn"
              @click="handleToggleAlerts"
            >
              <Bell v-if="chatStore.alertEnabled" class="w-4 h-4 text-[#007aff]" />
              <BellOff v-else class="w-4 h-4 opacity-50" />
            </button>
            <button
              type="button"
              aria-label="清空记录"
              class="sl-navbar-btn"
              @click="handleClear"
            >
              <Trash2 class="w-4 h-4" />
            </button>
          </div>
        </template>
      </k-navbar>

      <!-- 消息滚动区 -->
      <div
        ref="listRef"
        class="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-3.5 py-3 space-y-3"
        style="-webkit-overflow-scrolling: touch"
      >
        <div
          v-if="messages.length === 0"
          class="h-full flex flex-col items-center justify-center text-center px-6 py-12"
        >
          <MessageSquare class="w-10 h-10 text-black/20 dark:text-white/20 mb-2.5" />
          <div class="text-sm font-semibold text-black/75 dark:text-white/80">
            开始与 {{ peer?.name || '设备' }} 加密聊天
          </div>
          <div class="text-xs text-black/45 dark:text-white/45 mt-1 leading-relaxed">
            局域网 QUIC TLS 1.3 直连，支持文字、代码块、链接、原图与大文件高速互传
          </div>
        </div>

        <div
          v-for="msg in messages"
          :key="msg.id"
          class="flex"
          :class="msg.direction === 'outgoing' ? 'justify-end' : 'justify-start'"
        >
          <div
            class="max-w-[82%] flex flex-col"
            :class="msg.direction === 'outgoing' ? 'items-end' : 'items-start'"
          >
            <!-- 无边框大表情贴纸 -->
            <template v-if="msg.type === 'sticker'">
              <div
                v-if="msg.replyPreview"
                class="mb-1 px-2 py-1 rounded-lg text-[11px] truncate border-l-2 border-[#007aff] bg-black/[0.04] dark:bg-white/[0.08] text-black/55 dark:text-white/60 max-w-[220px]"
              >
                {{ msg.replyPreview }}
              </div>
              <div
                class="w-[108px] h-[108px] rounded-[22px] flex flex-col items-center justify-center text-white shadow-md select-none"
                :style="{ background: msg.stickerBg || 'linear-gradient(135deg, #3b82f6, #6366f1)' }"
              >
                <span class="text-[44px] leading-none drop-shadow-sm">{{ msg.stickerEmoji || '✨' }}</span>
                <span class="mt-1.5 text-[11.5px] font-bold px-2.5 py-0.5 rounded-full bg-black/20">
                  {{ msg.stickerLabel || '表情' }}
                </span>
              </div>
            </template>

            <!-- 无边框自定义图片/GIF 表情包 -->
            <template v-else-if="msg.type === 'custom_sticker'">
              <div
                v-if="msg.replyPreview"
                class="mb-1 px-2 py-1 rounded-lg text-[11px] truncate border-l-2 border-[#007aff] bg-black/[0.04] dark:bg-white/[0.08] text-black/55 dark:text-white/60 max-w-[220px]"
              >
                {{ msg.replyPreview }}
              </div>
              <div class="relative rounded-2xl overflow-hidden bg-black/[0.04] dark:bg-white/[0.06] shadow-sm">
                <img
                  :src="msg.previewDataUrl || msg.content"
                  alt="表情包"
                  class="block max-w-[144px] max-h-[144px] min-w-[82px] min-h-[82px] object-contain"
                />
                <button
                  type="button"
                  class="absolute right-1.5 bottom-1.5 px-2 py-0.5 rounded-full bg-black/60 text-white text-[10px] font-semibold inline-flex items-center active:scale-95"
                  @click="saveStickerToCollection(msg.previewDataUrl || msg.content)"
                >
                  <Heart class="w-2.5 h-2.5 mr-1 shrink-0" />
                  <span>存表情</span>
                </button>
              </div>
            </template>

            <div
              v-else
              class="rounded-2xl px-3.5 py-2.5 text-[14px] leading-relaxed shadow-sm break-words select-text"
              :class="
                msg.direction === 'outgoing'
                  ? 'bg-[#007aff] text-white rounded-br-[5px]'
                  : 'sl-card text-black/90 dark:text-white/95 rounded-bl-[5px]'
              "
            >
              <!-- 引用块 -->
              <div
                v-if="msg.replyPreview"
                class="mb-1.5 px-2 py-1 rounded-lg text-[11.5px] truncate border-l-2"
                :class="
                  msg.direction === 'outgoing'
                    ? 'bg-black/15 border-white/75 text-white/90'
                    : 'bg-black/[0.04] dark:bg-white/[0.08] border-[#007aff] text-black/55 dark:text-white/60'
                "
              >
                {{ msg.replyPreview }}
              </div>

              <!-- 图片 / 文件消息 -->
              <template v-if="msg.type === 'image' || msg.type === 'file'">
                <img
                  v-if="msg.type === 'image' && msg.savedPath"
                  :src="previewSrc(msg.savedPath)"
                  :alt="msg.fileName || msg.content"
                  class="max-w-[220px] max-h-[220px] rounded-xl object-cover mb-2 bg-black/10"
                  @click="openLocalFile(msg)"
                />
                <div class="flex items-center space-x-2.5 min-w-[180px]" @click="openLocalFile(msg)">
                  <div
                    class="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
                    :class="
                      msg.direction === 'outgoing'
                        ? 'bg-white/20 text-white'
                        : 'bg-primary/15 text-primary'
                    "
                  >
                    <ImageIcon v-if="msg.type === 'image'" class="w-4 h-4" />
                    <FileText v-else class="w-4 h-4" />
                  </div>
                  <div class="min-w-0 flex-1">
                    <div class="text-[13px] font-semibold truncate">
                      {{ msg.fileName || msg.content }}
                    </div>
                    <div class="text-[11px] opacity-80 sl-mono-pill">
                      {{ formatBytes(msg.fileSize || 0) }}
                      <span v-if="msg.status === 'sending' && msg.progress !== undefined">
                        · {{ msg.progress }}%
                      </span>
                    </div>
                  </div>
                </div>
              </template>

              <!-- 代码块消息 -->
              <pre
                v-else-if="msg.type === 'code'"
                class="m-0 p-2 rounded-lg text-[12px] font-mono overflow-x-auto whitespace-pre-wrap"
                :class="
                  msg.direction === 'outgoing'
                    ? 'bg-black/20 text-white'
                    : 'bg-black/[0.05] dark:bg-white/[0.08]'
                "
              >{{ msg.content }}</pre>

              <!-- 通话记录消息 -->
              <div
                v-else-if="msg.type === 'call'"
                class="flex items-center space-x-2 text-[13px] font-medium cursor-pointer"
                @click="handleStartCall(msg.content.includes('视频') ? 'video' : 'audio')"
              >
                <Video v-if="msg.content.includes('视频')" class="w-4 h-4 shrink-0" />
                <Phone v-else class="w-4 h-4 shrink-0" />
                <span>{{ msg.content.replace(/^[📞📹]\s*/, '') }}</span>
              </div>

              <!-- 文本 / 链接 -->
              <div v-else class="whitespace-pre-wrap">{{ msg.content }}</div>

              <!-- URL 快捷按钮 -->
              <div v-if="msg.type === 'url'" class="mt-2 flex items-center space-x-1.5">
                <button
                  type="button"
                  class="px-2 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center"
                  :class="
                    msg.direction === 'outgoing'
                      ? 'bg-white/20 text-white'
                      : 'bg-black/[0.06] dark:bg-white/10 text-black/80 dark:text-white/90'
                  "
                  @click="openUrlLocally(msg.content)"
                >
                  <Globe class="w-3 h-3 mr-1" /> 本机打开
                </button>
                <button
                  type="button"
                  class="px-2 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center"
                  :class="
                    msg.direction === 'outgoing'
                      ? 'bg-white/20 text-white'
                      : 'bg-primary/15 text-primary'
                  "
                  @click="openUrlOnPeer(msg.content)"
                >
                  <ExternalLink class="w-3 h-3 mr-1" /> 对方打开
                </button>
              </div>
            </div>

            <!-- 时间、已读/送达状态与快捷操作 -->
            <div class="mt-1 px-1 flex items-center space-x-2 text-[11px] text-black/45 dark:text-white/45">
              <span class="sl-mono-pill">{{ formatMsgTime(msg.createdAt) }}</span>
              <template v-if="msg.direction === 'outgoing'">
                <span v-if="msg.status === 'sending'">发送中…</span>
                <span
                  v-else-if="msg.status === 'read'"
                  class="inline-flex items-center text-[#007aff] dark:text-[#3b9eff] font-semibold"
                >
                  <CheckCheck class="w-3.5 h-3.5 mr-0.5" /> 已读
                </span>
                <span v-else-if="msg.status === 'delivered'" class="inline-flex items-center">
                  <Check class="w-3 h-3 mr-0.5" /> 已送达
                </span>
                <button
                  v-else
                  type="button"
                  class="inline-flex items-center text-red-500 font-semibold"
                  @click="peer && chatStore.retryMessage(peer, msg)"
                >
                  <RotateCcw class="w-3 h-3 mr-0.5" /> 重试
                </button>
              </template>
              <span v-else class="inline-flex items-center">
                <Check class="w-3 h-3 mr-0.5" /> 已收
              </span>

              <button type="button" class="opacity-75 active:opacity-100" @click="handleQuote(msg)">
                <CornerUpLeft class="w-3 h-3" />
              </button>
              <button
                v-if="msg.type === 'text' || msg.type === 'url' || msg.type === 'code'"
                type="button"
                class="opacity-75 active:opacity-100"
                @click="copyMessageText(msg.content)"
              >
                <Copy class="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- 底部输入栏 + 表情包抽屉 -->
      <div
        class="shrink-0 w-full bg-white/[0.92] dark:bg-[#161922]/[0.94] backdrop-blur-xl border-t border-black/[0.07] dark:border-white/[0.1]"
        :style="
          showStickerDrawer
            ? 'padding-bottom: env(safe-area-inset-bottom, 0px)'
            : 'padding-bottom: calc(10px + env(safe-area-inset-bottom, 0px))'
        "
      >
        <input
          ref="customStickerInputRef"
          type="file"
          accept="image/*"
          multiple
          class="hidden"
          @change="handleCustomStickerPicked"
        />

        <div class="px-3 pt-2" :class="showStickerDrawer ? 'pb-2' : ''">
          <div
            v-if="replyTo"
            class="mb-2 px-2.5 py-1.5 rounded-xl bg-black/[0.04] dark:bg-white/[0.07] border-l-2 border-[#007aff] flex items-center justify-between text-xs text-black/60 dark:text-white/65 min-w-0"
          >
            <span class="truncate pr-2 min-w-0 flex-1">
              回复 {{ replyTo.senderName }}：{{ replyTo.stickerLabel || replyTo.fileName || replyTo.content }}
            </span>
            <button type="button" class="shrink-0 p-0.5" @click="replyTo = null">
              <X class="w-3.5 h-3.5" />
            </button>
          </div>

          <div class="flex items-end space-x-1.5 min-w-0 w-full">
            <button
              type="button"
              aria-label="表情包"
              class="w-9 h-9 rounded-full flex items-center justify-center shrink-0 active:scale-90 transition-transform"
              :class="
                showStickerDrawer
                  ? 'bg-[#007aff]/15 text-[#007aff]'
                  : 'bg-black/[0.05] dark:bg-white/10 text-black/70 dark:text-white/80'
              "
              @click="toggleStickerDrawer"
            >
              <Smile class="w-[19px] h-[19px]" />
            </button>

            <button
              type="button"
              aria-label="发送图片"
              class="w-9 h-9 rounded-full bg-black/[0.05] dark:bg-white/10 text-black/70 dark:text-white/80 flex items-center justify-center shrink-0 active:scale-90 transition-transform"
              @click="handlePickFile('image/*')"
            >
              <ImageIcon class="w-[18px] h-[18px]" />
            </button>

            <button
              type="button"
              aria-label="发送文件"
              class="w-9 h-9 rounded-full bg-black/[0.05] dark:bg-white/10 text-black/70 dark:text-white/80 flex items-center justify-center shrink-0 active:scale-90 transition-transform"
              @click="handlePickFile('*/*')"
            >
              <Paperclip class="w-[18px] h-[18px]" />
            </button>

            <textarea
              ref="inputRef"
              v-model="draftText"
              rows="1"
              placeholder="发消息、链接或代码…"
              class="flex-1 min-w-0 w-0 min-h-[38px] max-h-[110px] px-3.5 py-2 rounded-2xl bg-black/[0.05] dark:bg-white/[0.09] text-[14px] text-black/90 dark:text-white/95 outline-none resize-none leading-snug"
              @focus="showStickerDrawer = false"
            />

            <button
              type="button"
              aria-label="发送"
              :disabled="!draftText.trim()"
              class="w-9 h-9 rounded-full bg-[#007aff] text-white flex items-center justify-center shrink-0 disabled:opacity-40 active:scale-90 transition-transform"
              @click="handleSend"
            >
              <Send class="w-4 h-4" />
            </button>
          </div>
        </div>

        <!-- 底部展开式表情包面板 -->
        <div
          v-if="showStickerDrawer"
          class="border-t border-black/[0.06] dark:border-white/[0.08] bg-[#f6f7fb] dark:bg-[#10131b]"
        >
          <!-- 分类 Tab -->
          <div class="flex items-center space-x-1.5 px-3 py-2 border-b border-black/[0.05] dark:border-white/[0.07]">
            <button
              type="button"
              class="inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors shrink-0"
              :class="
                stickerTab === 'stickers'
                  ? 'bg-white dark:bg-[#222634] text-[#007aff] shadow-sm'
                  : 'text-black/55 dark:text-white/55'
              "
              @click="stickerTab = 'stickers'"
            >
              <Sparkles class="w-3.5 h-3.5 mr-1 shrink-0" />
              <span>互动贴纸</span>
            </button>
            <button
              type="button"
              class="inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors shrink-0"
              :class="
                stickerTab === 'emoji'
                  ? 'bg-white dark:bg-[#222634] text-[#007aff] shadow-sm'
                  : 'text-black/55 dark:text-white/55'
              "
              @click="stickerTab = 'emoji'"
            >
              <Smile class="w-3.5 h-3.5 mr-1 shrink-0" />
              <span>Emoji</span>
            </button>
            <button
              type="button"
              class="inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors shrink-0"
              :class="
                stickerTab === 'custom'
                  ? 'bg-white dark:bg-[#222634] text-[#007aff] shadow-sm'
                  : 'text-black/55 dark:text-white/55'
              "
              @click="stickerTab = 'custom'"
            >
              <Heart class="w-3.5 h-3.5 mr-1 shrink-0" />
              <span>收藏 ({{ customStickers.length }})</span>
            </button>
            <button
              type="button"
              aria-label="收起表情"
              class="!ml-auto p-1 text-black/45 dark:text-white/45 shrink-0"
              @click="showStickerDrawer = false"
            >
              <X class="w-4 h-4" />
            </button>
          </div>

          <!-- Tab 1: 互动大表情贴纸 -->
          <div
            v-if="stickerTab === 'stickers'"
            class="h-[236px] overflow-y-auto px-3 py-2.5 grid grid-cols-4 gap-2"
          >
            <button
              v-for="st in BUILTIN_STICKERS"
              :key="st.id"
              type="button"
              class="rounded-2xl py-2.5 px-1 flex flex-col items-center justify-center text-white shadow-sm active:scale-95 transition-transform"
              :style="{ background: st.bg }"
              @click="handleSendSticker(st)"
            >
              <span class="text-[28px] leading-none">{{ st.emoji }}</span>
              <span class="mt-1 text-[10.5px] font-bold px-2 py-0.5 rounded-full bg-black/20">
                {{ st.label }}
              </span>
            </button>
          </div>

          <!-- Tab 2: Emoji 表情 -->
          <div v-else-if="stickerTab === 'emoji'" class="h-[236px] overflow-y-auto px-3 py-2 space-y-2">
            <div v-if="recentEmojis.length">
              <div class="text-[10.5px] font-semibold text-black/45 dark:text-white/45 mb-1">最近使用</div>
              <div class="grid grid-cols-8 gap-1">
                <button
                  v-for="em in recentEmojis"
                  :key="`rec-${em}`"
                  type="button"
                  class="h-9 rounded-lg text-[22px] flex items-center justify-center active:bg-black/10 dark:active:bg-white/10"
                  @click="insertEmoji(em)"
                >
                  {{ em }}
                </button>
              </div>
            </div>

            <div class="flex items-center space-x-1.5 overflow-x-auto pb-0.5 no-scrollbar">
              <button
                v-for="cat in EMOJI_CATEGORIES"
                :key="cat.id"
                type="button"
                class="px-2.5 py-1 rounded-lg text-[11px] font-semibold shrink-0"
                :class="
                  activeEmojiCat === cat.id
                    ? 'bg-[#007aff]/15 text-[#007aff]'
                    : 'bg-black/[0.04] dark:bg-white/[0.07] text-black/60 dark:text-white/60'
                "
                @click="activeEmojiCat = cat.id"
              >
                {{ cat.icon }} {{ cat.name }}
              </button>
            </div>

            <div class="grid grid-cols-8 gap-1">
              <button
                v-for="em in EMOJI_CATEGORIES.find((c) => c.id === activeEmojiCat)?.items || []"
                :key="em"
                type="button"
                class="h-9 rounded-lg text-[22px] flex items-center justify-center active:bg-black/10 dark:active:bg-white/10"
                @click="insertEmoji(em)"
              >
                {{ em }}
              </button>
            </div>
          </div>

          <!-- Tab 3: 自定义收藏表情包（支持相册图片 & GIF） -->
          <div v-else class="h-[236px] overflow-y-auto px-3 py-2.5">
            <div class="grid grid-cols-4 gap-2">
              <button
                type="button"
                class="h-[78px] rounded-2xl border border-dashed border-black/20 dark:border-white/20 bg-black/[0.03] dark:bg-white/[0.04] flex flex-col items-center justify-center text-black/55 dark:text-white/55 active:scale-95"
                @click="triggerAddCustomSticker"
              >
                <Plus class="w-5 h-5" />
                <span class="mt-1 text-[10.5px] font-semibold">添加表情</span>
              </button>

              <div
                v-for="st in customStickers"
                :key="st.id"
                class="relative h-[78px] rounded-2xl overflow-hidden bg-white dark:bg-[#1c202c] border border-black/[0.06] dark:border-white/[0.08]"
              >
                <img
                  :src="st.dataUrl"
                  alt="收藏表情"
                  class="w-full h-full object-contain"
                  @click="handleSendCustomSticker(st)"
                />
                <button
                  type="button"
                  aria-label="删除表情"
                  class="absolute top-1 right-1 w-4 h-4 rounded-full bg-black/60 text-white flex items-center justify-center"
                  @click.stop="deleteCustomSticker(st.id)"
                >
                  <X class="w-2.5 h-2.5" />
                </button>
              </div>
            </div>

            <div
              v-if="customStickers.length === 0"
              class="mt-3 text-[11px] text-black/45 dark:text-white/45 leading-relaxed"
            >
              点击「添加表情」从相册导入 PNG / JPG / GIF 动图，也可点击好友发来的表情右下角「存表情」一键收藏。
            </div>
          </div>
        </div>
      </div>
    </div>
  </k-page>
</template>

