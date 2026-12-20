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
    <AppToast />
  </k-app>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { Capacitor } from '@capacitor/core'
import { kApp } from 'konsta/vue'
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
import IncomingShareSheet from '@/components/share/IncomingShareSheet.vue'

const chatStore = useChatStore()
const clipboardStore = useClipboardStore()
const deviceStore = useDeviceStore()
const settingsStore = useSettingsStore()
const shareStore = useShareStore()
const transferStore = useTransferStore()
const uiStore = useUiStore()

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
