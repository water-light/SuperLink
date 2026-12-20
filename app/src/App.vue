<template>
  <k-app :theme="theme" safe-areas>
    <router-view v-slot="{ Component }">
      <transition :name="routeTransition">
        <keep-alive :include="cachedViews">
          <component :is="Component" />
        </keep-alive>
      </transition>
    </router-view>

    <IncomingShareSheet />
    <CallOverlay />
    <AppToast />

    <!-- 顶部新消息悬浮弹窗横幅（点击直达回复） -->
    <div
      v-if="chatStore.incomingPopup"
      class="fixed left-3 right-3 z-[80] flex items-center space-x-3 px-3.5 py-3 rounded-2xl bg-white/95 dark:bg-[#1e222e]/95 backdrop-blur-xl shadow-xl border border-[#007aff]/25 active:scale-[0.985] transition-transform"
      style="top: calc(10px + env(safe-area-inset-top, 0px))"
      @click="openChatFromPopup"
    >
      <div
        class="w-10 h-10 rounded-xl bg-gradient-to-br from-[#007aff] to-[#6366f1] text-white flex items-center justify-center shrink-0 overflow-hidden"
      >
        <img
          v-if="chatStore.incomingPopup.previewDataUrl"
          :src="chatStore.incomingPopup.previewDataUrl"
          alt="sticker"
          class="w-full h-full object-cover"
        />
        <span v-else-if="chatStore.incomingPopup.stickerEmoji" class="text-[22px] leading-none">
          {{ chatStore.incomingPopup.stickerEmoji }}
        </span>
        <MessageSquare v-else class="w-5 h-5" />
      </div>
      <div class="min-w-0 flex-1">
        <div class="flex items-center justify-between space-x-2">
          <span class="text-[13.5px] font-bold text-black/90 dark:text-white/95 truncate">
            {{ chatStore.incomingPopup.senderName }}
          </span>
          <span class="text-[11px] font-semibold text-[#007aff] shrink-0">新消息 · 点击回复</span>
        </div>
        <div class="text-xs text-black/60 dark:text-white/60 truncate mt-0.5">
          {{ chatStore.incomingPopup.preview }}
        </div>
      </div>
      <button
        type="button"
        aria-label="关闭提醒"
        class="p-1 text-black/40 dark:text-white/45 shrink-0"
        @click.stop="chatStore.dismissIncomingPopup()"
      >
        <X class="w-4 h-4" />
      </button>
    </div>
  </k-app>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { Capacitor } from '@capacitor/core'
import { kApp } from 'konsta/vue'
import { MessageSquare, X } from 'lucide-vue-next'
import router, { routeTransition } from '@/router'
import { HOME_PATH } from '@/router/tabs'
import { setupAndroidBackButton } from '@/router/backHandler'
import { useChatStore } from '@/stores/chat'
import { useClipboardStore } from '@/stores/clipboard'
import { useDeviceStore } from '@/stores/device'
import { useSettingsStore } from '@/stores/settings'
import { useShareStore } from '@/stores/share'
import { useTransferStore } from '@/stores/transfer'
import { useUiStore } from '@/stores/ui'
import AppToast from '@/components/common/AppToast.vue'
import CallOverlay from '@/components/call/CallOverlay.vue'
import IncomingShareSheet from '@/components/share/IncomingShareSheet.vue'

const chatStore = useChatStore()
const clipboardStore = useClipboardStore()
const deviceStore = useDeviceStore()
const settingsStore = useSettingsStore()
const shareStore = useShareStore()
const transferStore = useTransferStore()
const uiStore = useUiStore()

function openChatFromPopup() {
  const popup = chatStore.incomingPopup
  if (!popup) return
  chatStore.dismissIncomingPopup()
  void router.push(`/chat/${encodeURIComponent(popup.peerId)}`)
}

const theme = computed<'ios' | 'material'>(() => {
  if (settingsStore.themeMode === 'ios' || settingsStore.themeMode === 'material') {
    return settingsStore.themeMode
  }
  return Capacitor.getPlatform() === 'ios' ? 'ios' : 'material'
})

// 顶层路由仅缓存外层壳视图（如 HomeView），Tab 子页面由 HomeView 内部 keep-alive 管理
const cachedViews = computed(() =>
  router
    .getRoutes()
    .filter((r) => r.meta.keepAlive && !r.meta.isRootTab && typeof r.name === 'string')
    .map((r) => r.name as string),
)

let teardownBack: (() => void) | null = null
let teardownShare: (() => void) | null = null
let teardownClipboard: (() => void) | null = null
let teardownTransfer: (() => void) | null = null
let teardownChat: (() => void) | null = null

onMounted(async () => {
  if (Capacitor.isNativePlatform()) {
    teardownBack = await setupAndroidBackButton({
      homePath: HOME_PATH,
      hasActiveTransfer: () => transferStore.hasRunningTasks,
      onExitHint: () => {
        uiStore.showToast('再按一次退回后台')
      },
    })
    teardownShare = await shareStore.init()
    teardownClipboard = await clipboardStore.init()
    teardownTransfer = await transferStore.init()
    teardownChat = await chatStore.init()
    void deviceStore.initMdns()
  }
})

onUnmounted(() => {
  teardownBack?.()
  teardownShare?.()
  teardownClipboard?.()
  teardownTransfer?.()
  teardownChat?.()
  void deviceStore.teardownMdns()
})
</script>
