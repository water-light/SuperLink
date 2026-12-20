<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import { kNavbar, kNavbarBackLink, kPage } from 'konsta/vue'
import {
  Check,
  CheckCheck,
  Copy,
  CornerUpLeft,
  ExternalLink,
  FileText,
  Globe,
  Image as ImageIcon,
  MessageSquare,
  Paperclip,
  RotateCcw,
  Send,
  Trash2,
  X,
} from 'lucide-vue-next'
import { Sharelib } from '@/plugins/sharelib'
import { safeBack } from '@/router'
import { extractChatFirstUrl, useChatStore } from '@/stores/chat'
import { useClipboardStore } from '@/stores/clipboard'
import { useUiStore } from '@/stores/ui'
import type { ChatMessage } from '@/types/superlink'
import { formatBytes, formatPlatformLabel } from '@/utils/format'

defineOptions({ name: 'ChatDetailView' })

const route = useRoute()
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
  if (peerId.value) {
    chatStore.enterDetail(peerId.value)
  }
  void scrollToBottom(false)
})

onUnmounted(() => {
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
</script>

<template>
  <k-page class="sl-page">
    <div class="fixed inset-0 flex flex-col">
      <k-navbar
        :title="peer?.name || '局域网聊天'"
        :subtitle="
          peer
            ? `${isOnline ? '在线 · QUIC 加密' : '离线'} · ${formatPlatformLabel(peer.platform)} ${peer.ip}`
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
          <button
            type="button"
            aria-label="清空记录"
            class="sl-navbar-btn"
            @click="handleClear"
          >
            <Trash2 class="w-4 h-4" />
          </button>
        </template>
      </k-navbar>

      <!-- 消息滚动区 -->
      <div
        ref="listRef"
        class="flex-1 overflow-y-auto px-3.5 py-3 space-y-3"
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
            <div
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

            <!-- 时间、送达状态与快捷操作 -->
            <div class="mt-1 px-1 flex items-center space-x-2 text-[11px] text-black/45 dark:text-white/45">
              <span class="sl-mono-pill">{{ formatMsgTime(msg.createdAt) }}</span>
              <template v-if="msg.direction === 'outgoing'">
                <span v-if="msg.status === 'sending'">发送中…</span>
                <span v-else-if="msg.status === 'delivered'" class="inline-flex items-center text-emerald-500">
                  <CheckCheck class="w-3 h-3 mr-0.5" /> 已送达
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
                v-if="msg.type !== 'image' && msg.type !== 'file'"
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

      <!-- 底部输入栏 -->
      <div
        class="shrink-0 px-3 pt-2 bg-white/90 dark:bg-[#161922]/92 backdrop-blur-xl border-t border-black/[0.07] dark:border-white/[0.1]"
        style="padding-bottom: calc(10px + env(safe-area-inset-bottom, 0px))"
      >
        <div
          v-if="replyTo"
          class="mb-2 px-2.5 py-1.5 rounded-xl bg-black/[0.04] dark:bg-white/[0.07] border-l-2 border-[#007aff] flex items-center justify-between text-xs text-black/60 dark:text-white/65"
        >
          <span class="truncate pr-2">
            回复 {{ replyTo.senderName }}：{{ replyTo.fileName || replyTo.content }}
          </span>
          <button type="button" class="shrink-0" @click="replyTo = null">
            <X class="w-3.5 h-3.5" />
          </button>
        </div>

        <div class="flex items-end space-x-2">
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
            class="flex-1 min-h-[38px] max-h-[110px] px-3.5 py-2 rounded-2xl bg-black/[0.05] dark:bg-white/[0.09] text-[14px] text-black/90 dark:text-white/95 outline-none resize-none leading-snug"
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
    </div>
  </k-page>
</template>

