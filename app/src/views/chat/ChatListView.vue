<script setup lang="ts">
import { useRouter } from 'vue-router'
import { kNavbar, kPage } from 'konsta/vue'
import { Globe, MessageSquare, Radar } from 'lucide-vue-next'
import { useChatStore } from '@/stores/chat'
import { useDeviceStore } from '@/stores/device'
import { useUiStore } from '@/stores/ui'
import { formatPlatformLabel, formatRelativeTime } from '@/utils/format'
import DeviceIcon from '@/components/common/DeviceIcon.vue'
import EmptyState from '@/components/common/EmptyState.vue'

defineOptions({ name: 'ChatListView' })

const router = useRouter()
const chatStore = useChatStore()
const deviceStore = useDeviceStore()
const uiStore = useUiStore()

const navbarColors = {
  bgIos: 'bg-transparent',
  bgMaterial: 'bg-transparent',
}

function openChat(peerId: string) {
  router.push(`/chat/${encodeURIComponent(peerId)}`)
}

function scanNow() {
  deviceStore.startScan()
  uiStore.showToast('正在扫描局域网设备…', 1500)
}
</script>

<template>
  <k-page class="sl-page">
    <k-navbar
      title="局域网聊天"
      subtitle="端到端 QUIC 加密直连会话"
      :outline="false"
      :colors="navbarColors"
      bg-class="bg-[#f4f6fb]/80 dark:bg-[#0b0d12]/80 backdrop-blur-xl"
    >
      <template #right>
        <div class="flex items-center space-x-2 pr-1">
          <button
            type="button"
            aria-label="远程 P2P 直连"
            class="sl-navbar-btn"
            @click="router.push('/p2p')"
          >
            <Globe class="w-4 h-4" />
          </button>
          <button type="button" aria-label="刷新设备" class="sl-navbar-btn" @click="scanNow">
            <Radar class="w-4 h-4" />
          </button>
        </div>
      </template>
    </k-navbar>

    <div class="pb-tabbar-safe px-4 pt-3">
      <div v-if="chatStore.conversationList.length > 0" class="space-y-2.5">
        <button
          v-for="item in chatStore.conversationList"
          :key="item.peer.id"
          type="button"
          class="w-full text-left sl-card px-3.5 py-3 flex items-center active:scale-[0.985] transition-transform"
          @click="openChat(item.peer.id)"
        >
          <div class="relative shrink-0">
            <DeviceIcon
              :device-type="item.peer.deviceType"
              :platform="item.peer.platform"
              :active="item.peer.status !== 'offline'"
              size="md"
            />
            <span
              class="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full ring-2 ring-white dark:ring-[#1c1c20]"
              :class="item.peer.status !== 'offline' ? 'bg-emerald-500' : 'bg-slate-400'"
            />
          </div>

          <div class="ml-3 min-w-0 flex-1">
            <div class="flex items-center justify-between">
              <div class="text-[15px] font-semibold text-black/90 dark:text-white/95 truncate pr-2">
                {{ item.peer.name }}
              </div>
              <div
                v-if="item.lastAt"
                class="text-[11px] text-black/45 dark:text-white/45 shrink-0 sl-mono-pill"
              >
                {{ formatRelativeTime(item.lastAt) }}
              </div>
            </div>

            <div class="mt-1 flex items-center justify-between">
              <div class="text-xs text-black/55 dark:text-white/55 truncate pr-2">
                {{ item.lastMessage || `${formatPlatformLabel(item.peer.platform)} · ${item.peer.ip}` }}
              </div>
              <span
                v-if="item.unread > 0"
                class="min-w-[19px] h-[19px] px-1.5 rounded-full bg-red-500 text-white text-[11px] font-bold leading-[19px] text-center shrink-0"
              >
                {{ item.unread > 99 ? '99+' : item.unread }}
              </span>
            </div>
          </div>
        </button>
      </div>

      <EmptyState
        v-else
        :icon="MessageSquare"
        title="暂无局域网设备会话"
        description="同局域网设备打开 SuperLink 后会自动出现，点击即可开始加密聊天与传图"
        action-label="扫描附近设备"
        @action="scanNow"
      />
    </div>
  </k-page>
</template>

