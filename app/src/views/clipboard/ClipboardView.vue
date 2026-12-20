<script setup lang="ts">
import { computed, ref } from 'vue'
import { kButton, kNavbar, kPage, kToggle } from 'konsta/vue'
import {
  CheckCircle2,
  ClipboardList,
  Code2,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  Image as ImageIcon,
  KeyRound,
  Link2,
  Send,
  Trash2,
} from 'lucide-vue-next'
import type { ClipboardContentType, ClipboardEntry } from '@/types/superlink'
import { extractFirstUrl, useClipboardStore } from '@/stores/clipboard'
import { useDeviceStore } from '@/stores/device'
import { useUiStore } from '@/stores/ui'
import { formatBytes, formatRelativeTime } from '@/utils/format'
import EmptyState from '@/components/common/EmptyState.vue'

defineOptions({ name: 'ClipboardView' })

const clipboardStore = useClipboardStore()
const deviceStore = useDeviceStore()
const uiStore = useUiStore()

const draftText = ref('')
const selectedPeerId = ref<string>('all')
const activeFilter = ref<'all' | 'url' | 'otp' | 'media'>('all')
const sending = ref(false)

const navbarColors = {
  bgIos: 'bg-transparent',
  bgMaterial: 'bg-transparent',
}

const onlinePeers = computed(() => deviceStore.onlinePeers)
const draftUrl = computed(() => extractFirstUrl(draftText.value))

const filteredItems = computed(() => {
  if (activeFilter.value === 'all') return clipboardStore.items
  if (activeFilter.value === 'url') {
    return clipboardStore.items.filter((i) => i.type === 'url')
  }
  if (activeFilter.value === 'otp') {
    return clipboardStore.items.filter((i) => i.type === 'otp' || Boolean(i.otpCode))
  }
  return clipboardStore.items.filter((i) => i.type === 'image' || i.type === 'file')
})

function typeIcon(type: ClipboardContentType) {
  if (type === 'url') return Link2
  if (type === 'code') return Code2
  if (type === 'otp') return KeyRound
  if (type === 'image') return ImageIcon
  return FileText
}

function typeBadgeClass(type: ClipboardContentType) {
  if (type === 'url') {
    return 'bg-sky-500/15 text-sky-600 dark:bg-sky-400/20 dark:text-sky-300'
  }
  if (type === 'code') {
    return 'bg-indigo-500/15 text-indigo-600 dark:bg-indigo-400/20 dark:text-indigo-300'
  }
  if (type === 'otp') {
    return 'bg-amber-500/15 text-amber-600 dark:bg-amber-400/20 dark:text-amber-300'
  }
  if (type === 'image') {
    return 'bg-pink-500/15 text-pink-600 dark:bg-pink-400/20 dark:text-pink-300'
  }
  return 'bg-emerald-500/15 text-emerald-600 dark:bg-emerald-400/20 dark:text-emerald-300'
}

async function onAutoSyncChange(e: Event) {
  const next = (e.target as HTMLInputElement).checked
  await clipboardStore.setAutoSync(next)
  uiStore.showToast(next ? '已开启跨设备实时剪贴板同步' : '已暂停实时同步')
}

async function pasteFromSystem() {
  const text = await clipboardStore.readFromSystem()
  if (text) {
    draftText.value = text
    uiStore.showToast('已读取系统剪贴板')
  } else {
    uiStore.showToast('系统剪贴板为空或暂无权限')
  }
}

async function handleSend(openUrlOnPeer = false) {
  const text = draftText.value.trim()
  if (!text || sending.value) return
  sending.value = true
  try {
    const peer =
      selectedPeerId.value === 'all' ? undefined : deviceStore.getPeerById(selectedPeerId.value)
    const { delivered, total } = await clipboardStore.sendText(text, peer, {
      openUrl: openUrlOnPeer,
      autoCopy: true,
    })
    draftText.value = ''
    if (total === 0) {
      uiStore.showToast('当前无在线设备，已保存在本地记录')
    } else if (delivered === 0) {
      uiStore.showToast('发送失败，请确认对方设备在线')
    } else if (openUrlOnPeer) {
      uiStore.showToast(peer ? `已在 ${peer.name} 浏览器打开链接` : `已在 ${delivered} 台设备浏览器打开`)
    } else {
      uiStore.showToast(peer ? `已同步至 ${peer.name} 剪贴板` : `已同步至 ${delivered} 台在线设备`)
    }
  } finally {
    sending.value = false
  }
}

async function handleOpenOnPeer(item: ClipboardEntry) {
  const url = extractFirstUrl(item.content)
  if (!url) return
  const peer =
    selectedPeerId.value === 'all' ? undefined : deviceStore.getPeerById(selectedPeerId.value)
  const { delivered, total } = await clipboardStore.sendText(url, peer, {
    openUrl: true,
    autoCopy: false,
  })
  if (total === 0) {
    uiStore.showToast('当前无在线局域网设备')
  } else if (delivered > 0) {
    uiStore.showToast(peer ? `已在 ${peer.name} 浏览器打开` : `已推送至 ${delivered} 台设备浏览器打开`)
  } else {
    uiStore.showToast('推送打开失败，请检查网络连接')
  }
}

async function handleOpenLocally(item: ClipboardEntry) {
  const ok = await clipboardStore.openUrlLocally(item.content)
  if (!ok) {
    uiStore.showToast('无法打开该链接')
  }
}

async function copyContent(text: string, label = '本机剪贴板') {
  const ok = await clipboardStore.copyToSystem(text)
  uiStore.showToast(ok ? `已复制到${label}` : '复制失败，请手动长按复制')
}

function handleClearAll() {
  clipboardStore.clearAll()
  uiStore.showToast('已清空剪贴板记录')
}
</script>

<template>
  <k-page class="sl-page">
    <k-navbar
      title="剪贴板"
      subtitle="实时同步 · 跨端开网页 · 验证码提取"
      :outline="false"
      :colors="navbarColors"
      bg-class="bg-[#f4f6fb]/80 dark:bg-[#0b0d12]/80 backdrop-blur-xl"
    >
      <template #right>
        <div class="pr-1">
          <button
            v-if="clipboardStore.items.length > 0"
            type="button"
            aria-label="清空记录"
            class="sl-navbar-btn text-red-500"
            @click="handleClearAll"
          >
            <Trash2 class="w-4 h-4" />
          </button>
        </div>
      </template>
    </k-navbar>

    <div class="pb-tabbar-safe">
      <!-- 自动同步状态卡 -->
      <div class="mx-4 mt-3 mb-4 p-4 sl-card-glass flex items-center justify-between">
        <div class="flex items-center min-w-0 pr-3">
          <div
            class="w-10 h-10 rounded-2xl bg-primary/15 text-primary flex items-center justify-center shrink-0"
          >
            <ClipboardList class="w-5 h-5" />
          </div>
          <div class="ml-3 min-w-0">
            <div class="flex items-center space-x-2">
              <span class="text-[15px] font-semibold text-black/90 dark:text-white/95">
                实时同步剪贴板
              </span>
              <span
                class="px-1.5 py-0.5 rounded-full text-[10px] font-semibold"
                :class="
                  clipboardStore.autoSync
                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                    : 'bg-black/[0.06] dark:bg-white/10 text-black/50 dark:text-white/50'
                "
              >
                {{ clipboardStore.autoSync ? '已开启' : '已暂停' }}
              </span>
            </div>
            <div class="text-xs text-black/55 dark:text-white/55 mt-0.5 leading-snug">
              收到文本直接写入系统剪贴板，手机切回前台自动同步新复制内容
            </div>
          </div>
        </div>
        <k-toggle
          class="shrink-0"
          :checked="clipboardStore.autoSync"
          @change="onAutoSyncChange"
        />
      </div>

      <!-- 发送区 -->
      <div class="sl-section-label mb-2">快速发送 / 远程开网页</div>
      <div class="mx-4 p-4 sl-card">
        <div class="flex items-center overflow-x-auto pb-2 no-scrollbar">
          <button
            type="button"
            class="mr-2 px-3 py-1.5 rounded-full text-xs font-medium shrink-0 transition-colors"
            :class="
              selectedPeerId === 'all'
                ? 'bg-primary text-white shadow-sm'
                : 'bg-black/[0.05] dark:bg-white/[0.08] text-black/70 dark:text-white/75'
            "
            @click="selectedPeerId = 'all'"
          >
            全部在线 ({{ onlinePeers.length }})
          </button>
          <button
            v-for="peer in onlinePeers"
            :key="peer.id"
            type="button"
            class="mr-2 px-3 py-1.5 rounded-full text-xs font-medium shrink-0 transition-colors"
            :class="
              selectedPeerId === peer.id
                ? 'bg-primary text-white shadow-sm'
                : 'bg-black/[0.05] dark:bg-white/[0.08] text-black/70 dark:text-white/75'
            "
            @click="selectedPeerId = peer.id"
          >
            {{ peer.name }}
          </button>
        </div>

        <textarea
          v-model="draftText"
          rows="3"
          placeholder="输入或粘贴网址、验证码、代码片段..."
          class="mt-2 w-full rounded-2xl p-3 text-sm bg-black/[0.035] dark:bg-white/[0.06] border border-black/[0.06] dark:border-white/[0.08] text-black/90 dark:text-white/95 placeholder-black/40 dark:placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
        />

        <div class="mt-3 flex items-center space-x-2">
          <k-button outline rounded class="flex-1 whitespace-nowrap" @click="pasteFromSystem">
            读取剪贴板
          </k-button>
          <k-button
            v-if="draftUrl"
            tonal
            rounded
            class="flex-1 whitespace-nowrap"
            :disabled="sending"
            @click="handleSend(true)"
          >
            <ExternalLink class="w-4 h-4 mr-1 shrink-0" />
            <span>对方打开</span>
          </k-button>
          <k-button
            rounded
            class="flex-1 whitespace-nowrap"
            :disabled="!draftText.trim() || sending"
            @click="handleSend(false)"
          >
            <Send class="w-4 h-4 mr-1 shrink-0" />
            <span>立即同步</span>
          </k-button>
        </div>
      </div>

      <!-- 分类筛选 -->
      <div class="sl-section-label mt-5 mb-2 flex items-center justify-between">
        <span>最近同步记录</span>
        <span class="sl-mono-pill">{{ filteredItems.length }} 条</span>
      </div>
      <div class="px-4 mb-2 flex items-center space-x-2 overflow-x-auto no-scrollbar">
        <button
          v-for="tab in [
            { id: 'all', label: '全部' },
            { id: 'url', label: '网址链接' },
            { id: 'otp', label: '验证码' },
            { id: 'media', label: '图片/文件' },
          ] as const"
          :key="tab.id"
          type="button"
          class="px-3 py-1 rounded-full text-xs font-medium shrink-0 transition-colors"
          :class="
            activeFilter === tab.id
              ? 'bg-primary text-white'
              : 'bg-black/[0.05] dark:bg-white/[0.08] text-black/65 dark:text-white/70'
          "
          @click="activeFilter = tab.id"
        >
          {{ tab.label }}
        </button>
      </div>

      <template v-if="filteredItems.length > 0">
        <div
          v-for="item in filteredItems"
          :key="item.id"
          class="mx-4 my-2.5 p-3.5 sl-card"
        >
          <div class="flex items-start justify-between">
            <div class="flex items-start min-w-0 flex-1 pr-2">
              <div
                class="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 mt-0.5"
                :class="typeBadgeClass(item.type)"
              >
                <component :is="typeIcon(item.type)" class="w-4 h-4" />
              </div>

              <div class="ml-3 min-w-0 flex-1">
                <div class="flex items-center flex-wrap -mb-1 text-[11px] font-medium text-black/50 dark:text-white/50">
                  <span class="truncate mr-1.5 mb-1">{{ item.sourcePeerName }} · {{ formatRelativeTime(item.createdAt) }}</span>
                  <span
                    v-if="item.copiedToSystem"
                    class="inline-flex items-center px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[10px] mr-1.5 mb-1"
                  >
                    <CheckCircle2 class="w-2.5 h-2.5 mr-0.5 shrink-0" /> 已写入剪贴板
                  </span>
                  <span
                    v-if="item.openedInBrowser"
                    class="inline-flex items-center px-1.5 py-0.5 rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-300 text-[10px] mr-1.5 mb-1"
                  >
                    <Globe class="w-2.5 h-2.5 mr-0.5 shrink-0" /> 浏览器已打开
                  </span>
                </div>

                <p
                  class="mt-1 text-sm text-black/90 dark:text-white/95 break-all line-clamp-3 leading-relaxed"
                >
                  {{ item.content }}
                </p>

                <div
                  v-if="item.fileSize"
                  class="mt-1 text-[11px] font-mono text-black/50 dark:text-white/50"
                >
                  {{ formatBytes(item.fileSize) }}
                  <span v-if="item.mimeType"> · {{ item.mimeType }}</span>
                </div>
              </div>
            </div>

            <button
              type="button"
              aria-label="删除"
              class="w-7 h-7 rounded-full flex items-center justify-center bg-red-500/10 text-red-500 shrink-0"
              @click="clipboardStore.removeItem(item.id)"
            >
              <Trash2 class="w-3.5 h-3.5" />
            </button>
          </div>

          <!-- 快捷操作栏（复制 / 验证码提取 / 双向浏览器打开） -->
          <div class="mt-2.5 pt-2.5 border-t border-black/[0.05] dark:border-white/[0.07] flex items-center flex-wrap -mb-1.5">
            <button
              type="button"
              class="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-black/[0.05] dark:bg-white/10 text-black/80 dark:text-white/85 active:scale-95 transition-transform mr-2 mb-1.5"
              @click="copyContent(item.content)"
            >
              <Copy class="w-3 h-3 mr-1 shrink-0" />
              <span>复制内容</span>
            </button>

            <button
              v-if="item.otpCode"
              type="button"
              class="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-300 active:scale-95 transition-transform mr-2 mb-1.5"
              @click="copyContent(item.otpCode, `验证码 ${item.otpCode}`)"
            >
              <KeyRound class="w-3 h-3 mr-1 shrink-0" />
              <span>复制验证码 {{ item.otpCode }}</span>
            </button>

            <template v-if="extractFirstUrl(item.content)">
              <button
                type="button"
                class="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-primary/15 text-primary active:scale-95 transition-transform mr-2 mb-1.5"
                @click="handleOpenOnPeer(item)"
              >
                <ExternalLink class="w-3 h-3 mr-1 shrink-0" />
                <span>对方浏览器打开</span>
              </button>
              <button
                type="button"
                class="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-sky-500/15 text-sky-600 dark:text-sky-300 active:scale-95 transition-transform mr-2 mb-1.5"
                @click="handleOpenLocally(item)"
              >
                <Globe class="w-3 h-3 mr-1 shrink-0" />
                <span>本机打开</span>
              </button>
            </template>
          </div>
        </div>
      </template>

      <EmptyState
        v-else
        :icon="ClipboardList"
        title="暂无剪贴板同步记录"
        description="复制文本、粘贴链接，或从相册系统分享图片到 SuperLink，即可跨设备同步"
      />
    </div>
  </k-page>
</template>
