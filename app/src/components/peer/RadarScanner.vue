<script setup lang="ts">
import { kButton, kToggle } from 'konsta/vue'
import { Edit3, Radar, RefreshCw, Shield, Wifi, WifiOff } from 'lucide-vue-next'
import type { LocalDeviceInfo } from '@/types/superlink'
import DeviceIcon from '@/components/common/DeviceIcon.vue'

defineProps<{
  localDevice: LocalDeviceInfo
  isScanning: boolean
  onlineCount: number
}>()

const emit = defineEmits<{
  toggleDiscoverable: [value: boolean]
  scan: []
  editLocal: []
}>()

function onToggleChange(e: Event) {
  const checked = (e.target as HTMLInputElement).checked
  emit('toggleDiscoverable', checked)
}
</script>

<template>
  <div class="mx-4 mt-3 mb-3 sl-card-glass relative overflow-hidden p-4">
    <!-- 顶部微弱装饰光晕 -->
    <div class="radar-hero-glow" aria-hidden="true" />

    <div class="relative z-10">
      <!-- 本机身份主行 -->
      <div class="flex items-start justify-between">
        <div
          class="flex items-center min-w-0 flex-1 pr-3 cursor-pointer"
          @click="emit('editLocal')"
        >
          <div class="relative shrink-0">
            <template v-if="isScanning && localDevice.discoverable">
              <span class="radar-pulse-ring radar-pulse-1" aria-hidden="true" />
              <span class="radar-pulse-ring radar-pulse-2" aria-hidden="true" />
            </template>
            <DeviceIcon
              :device-type="localDevice.deviceType"
              :platform="localDevice.platform"
              :active="localDevice.discoverable"
              size="md"
            />
          </div>

          <div class="ml-3.5 min-w-0 flex-1">
            <div class="flex items-center">
              <span class="text-[16px] font-bold text-black/90 dark:text-white/95 truncate">
                {{ localDevice.name }}
              </span>
              <button
                type="button"
                aria-label="编辑本机信息"
                class="ml-1.5 w-6 h-6 rounded-full inline-flex items-center justify-center bg-black/5 dark:bg-white/10 text-black/50 dark:text-white/60 active:scale-95 transition-transform shrink-0"
                @click.stop="emit('editLocal')"
              >
                <Edit3 class="w-3 h-3" />
              </button>
            </div>

            <div class="mt-1 flex items-center">
              <span
                class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium"
                :class="
                  localDevice.discoverable
                    ? 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-400/20 dark:text-emerald-300'
                    : 'bg-black/5 text-black/50 dark:bg-white/10 dark:text-white/50'
                "
              >
                <Wifi v-if="localDevice.discoverable" class="w-3 h-3 mr-1 shrink-0" />
                <WifiOff v-else class="w-3 h-3 mr-1 shrink-0" />
                <span>{{ localDevice.discoverable ? '局域网可见' : '隐身模式' }}</span>
              </span>
            </div>
          </div>
        </div>

        <div class="shrink-0 pt-0.5">
          <k-toggle :checked="localDevice.discoverable" @change="onToggleChange" />
        </div>
      </div>

      <!-- 地址与校验码信息胶囊 -->
      <div class="mt-3.5 flex flex-wrap items-center">
        <button
          type="button"
          class="mr-2 mb-1.5 px-2.5 py-1 rounded-xl bg-black/[0.04] dark:bg-white/[0.07] text-[11px] font-medium text-black/70 dark:text-white/75 sl-mono-pill inline-flex items-center active:scale-95 transition-transform"
          @click="emit('editLocal')"
        >
          <span class="opacity-60 mr-1">QUIC</span>
          <span>{{ localDevice.ip }}:{{ localDevice.port }}</span>
        </button>

        <button
          type="button"
          class="mb-1.5 px-2.5 py-1 rounded-xl bg-black/[0.04] dark:bg-white/[0.07] text-[11px] font-medium text-black/70 dark:text-white/75 sl-mono-pill inline-flex items-center active:scale-95 transition-transform"
          @click="emit('editLocal')"
        >
          <Shield class="w-3 h-3 mr-1 text-primary shrink-0" />
          <span>{{ localDevice.fingerprint }}</span>
        </button>
      </div>

      <!-- 底部扫描状态栏 -->
      <div
        class="mt-2.5 pt-3 border-t border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between"
      >
        <div class="flex items-center min-w-0 pr-2">
          <span
            class="w-2 h-2 rounded-full mr-2 shrink-0"
            :class="
              isScanning
                ? 'bg-primary animate-ping'
                : onlineCount > 0
                  ? 'bg-emerald-500'
                  : 'bg-neutral-400'
            "
          />
          <Radar
            class="w-4 h-4 mr-1.5 shrink-0"
            :class="isScanning ? 'text-primary' : 'text-black/45 dark:text-white/50'"
          />
          <span class="text-xs font-medium text-black/65 dark:text-white/70 truncate">
            <template v-if="isScanning">正在雷达扫描附近设备…</template>
            <template v-else>{{ localDevice.networkName }} · {{ onlineCount }} 台设备在线</template>
          </span>
        </div>

        <k-button small rounded inline class="shrink-0 shadow-sm" @click="emit('scan')">
          <RefreshCw class="w-3.5 h-3.5 mr-1" :class="{ 'animate-spin': isScanning }" />
          <span>{{ isScanning ? '扫描中' : '扫描' }}</span>
        </k-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.radar-hero-glow {
  position: absolute;
  top: -48px;
  right: -36px;
  width: 150px;
  height: 150px;
  border-radius: 9999px;
  background: radial-gradient(circle, rgba(0, 122, 255, 0.16) 0%, rgba(0, 122, 255, 0) 70%);
  pointer-events: none;
}

.radar-pulse-ring {
  position: absolute;
  top: -4px;
  right: -4px;
  bottom: -4px;
  left: -4px;
  border-radius: 20px;
  border: 2px solid rgba(0, 122, 255, 0.45);
  pointer-events: none;
}

.radar-pulse-1 {
  animation: radar-pulse 1.8s cubic-bezier(0.22, 1, 0.36, 1) infinite;
}

.radar-pulse-2 {
  animation: radar-pulse 1.8s cubic-bezier(0.22, 1, 0.36, 1) 0.7s infinite;
}

@keyframes radar-pulse {
  0% {
    transform: scale(0.92);
    opacity: 0.85;
  }
  100% {
    transform: scale(1.42);
    opacity: 0;
  }
}
</style>
