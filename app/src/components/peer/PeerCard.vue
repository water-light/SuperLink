<script setup lang="ts">
import { computed } from 'vue'
import { kButton, kPreloader } from 'konsta/vue'
import { ChevronRight, Pin, Send, ShieldCheck } from 'lucide-vue-next'
import type { PeerDevice } from '@/types/superlink'
import { formatPlatformLabel, formatRelativeTime } from '@/utils/format'
import DeviceIcon from '@/components/common/DeviceIcon.vue'

const props = defineProps<{
  peer: PeerDevice
}>()

const emit = defineEmits<{
  select: [peer: PeerDevice]
  sendFile: [peer: PeerDevice]
}>()

const isOnline = computed(() => props.peer.status !== 'offline')
const isConnected = computed(() => props.peer.status === 'connected')

const STATUS_DOT_MAP: Record<PeerDevice['status'], string> = {
  connected: 'bg-emerald-500 ring-4 ring-emerald-500/20',
  connecting: 'bg-amber-500 ring-4 ring-amber-500/20',
  online: 'bg-sky-500',
  offline: 'bg-neutral-400 dark:bg-neutral-600',
}

const statusText = computed(() => {
  switch (props.peer.status) {
    case 'connected':
      return '已连接'
    case 'connecting':
      return '连接中'
    case 'online':
      return '可传输'
    case 'offline':
    default:
      return `离线 · ${formatRelativeTime(props.peer.lastSeen)}`
  }
})

const statusBadgeClass = computed(() => {
  switch (props.peer.status) {
    case 'connected':
      return 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-400/20 dark:text-emerald-300'
    case 'connecting':
      return 'bg-amber-500/15 text-amber-700 dark:bg-amber-400/20 dark:text-amber-300'
    case 'online':
      return 'bg-sky-500/15 text-sky-700 dark:bg-sky-400/20 dark:text-sky-300'
    case 'offline':
    default:
      return 'bg-black/5 text-black/45 dark:bg-white/10 dark:text-white/45'
  }
})

const statusDotClass = computed(() => STATUS_DOT_MAP[props.peer.status] ?? STATUS_DOT_MAP.offline)
</script>

<template>
  <div
    class="mx-4 my-2.5 p-3.5 sl-card transition-all active:scale-[0.985] cursor-pointer"
    :class="[
      isConnected ? 'ring-1 ring-emerald-500/30 dark:ring-emerald-400/30' : '',
      !isOnline ? 'opacity-70' : '',
    ]"
    @click="emit('select', peer)"
  >
    <div class="flex items-center justify-between">
      <div class="flex items-center min-w-0 flex-1 pr-3">
        <div class="relative shrink-0">
          <DeviceIcon
            :device-type="peer.deviceType"
            :platform="peer.platform"
            :active="isOnline"
          />
          <span
            class="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-white dark:border-neutral-900"
            :class="statusDotClass"
          />
        </div>

        <div class="ml-3.5 min-w-0 flex-1">
          <div class="flex items-center">
            <span class="text-[15px] font-semibold text-black/90 dark:text-white/95 truncate">
              {{ peer.name }}
            </span>
            <Pin
              v-if="peer.pinned"
              class="w-3.5 h-3.5 ml-1.5 text-amber-500 shrink-0"
            />
            <ShieldCheck
              v-if="peer.trusted"
              class="w-3.5 h-3.5 ml-1 text-emerald-500 shrink-0"
            />
          </div>

          <div class="mt-0.5 flex items-center text-xs text-black/55 dark:text-white/55 truncate sl-mono-pill">
            <span>{{ formatPlatformLabel(peer.platform) }}</span>
            <span class="mx-1.5 opacity-50">·</span>
            <span class="truncate">{{ peer.ip }}:{{ peer.port }}</span>
          </div>

          <div class="mt-1.5 flex items-center flex-wrap">
            <span
              class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium mr-1.5"
              :class="statusBadgeClass"
            >
              {{ statusText }}
            </span>

            <span
              v-if="isOnline && peer.latencyMs !== undefined"
              class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-black/[0.04] dark:bg-white/[0.08] text-black/60 dark:text-white/65 sl-mono-pill"
            >
              {{ peer.protocol }} {{ peer.latencyMs }}ms
            </span>
          </div>
        </div>
      </div>

      <div class="shrink-0 flex items-center" @click.stop>
        <k-preloader v-if="peer.status === 'connecting'" size="w-5 h-5" />
        <k-button
          v-else-if="isOnline"
          small
          rounded
          tonal
          inline
          class="font-semibold"
          @click="emit('sendFile', peer)"
        >
          <Send class="w-3.5 h-3.5 mr-1" />
          <span>传文件</span>
        </k-button>
        <button
          v-else
          type="button"
          aria-label="查看设备详情"
          class="w-8 h-8 rounded-full flex items-center justify-center bg-black/5 dark:bg-white/10 text-black/45 dark:text-white/50 active:scale-95"
          @click="emit('select', peer)"
        >
          <ChevronRight class="w-4 h-4" />
        </button>
      </div>
    </div>
  </div>
</template>
