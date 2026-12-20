<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { kButton, kList, kListItem, kListInput, kToggle } from 'konsta/vue'
import {
  ArrowDown,
  ArrowUp,
  ClipboardList,
  Copy,
  Gauge,
  Link2,
  MessageSquare,
  Phone,
  Pin,
  Send,
  ShieldCheck,
  Trash2,
  Unlink,
  Video,
} from 'lucide-vue-next'
import type { QUICSpeedProgressEvent, QUICSpeedResult } from '@/plugins/sharelib'
import type { PeerDevice } from '@/types/superlink'
import { formatPlatformLabel } from '@/utils/format'
import BottomSheet from '@/components/common/BottomSheet.vue'
import DeviceIcon from '@/components/common/DeviceIcon.vue'

const props = defineProps<{
  opened: boolean
  peer: PeerDevice | null
  speedTesting?: boolean
  speedProgress?: QUICSpeedProgressEvent | null
  speedResult?: QUICSpeedResult | null
}>()

const emit = defineEmits<{
  close: []
  openChat: [peer: PeerDevice]
  startCall: [peer: PeerDevice, type: 'audio' | 'video']
  sendFile: [peer: PeerDevice]
  sendClipboard: [peer: PeerDevice, text: string]
  speedTest: [peer: PeerDevice]
  connect: [peerId: string]
  disconnect: [peerId: string]
  toggleTrust: [peerId: string]
  togglePin: [peerId: string]
  copyAddress: [peer: PeerDevice]
  remove: [peerId: string]
}>()

const quickText = ref('')
const showTextInput = ref(false)

watch(
  () => props.opened,
  (isOpen) => {
    if (!isOpen) {
      showTextInput.value = false
      quickText.value = ''
    }
  },
)

const isOnline = computed(() => props.peer !== null && props.peer.status !== 'offline')
const isConnected = computed(() => props.peer?.status === 'connected')

function onQuickTextInput(e: Event) {
  quickText.value = (e.target as HTMLInputElement).value
}

function submitQuickText() {
  if (!props.peer || !quickText.value.trim()) return
  emit('sendClipboard', props.peer, quickText.value.trim())
  quickText.value = ''
  showTextInput.value = false
}

function onTrustToggleChange() {
  if (!props.peer) return
  emit('toggleTrust', props.peer.id)
}
</script>

<template>
  <BottomSheet :opened="opened && peer !== null" @close="emit('close')">
    <template #header>
      <div v-if="peer" class="flex items-center min-w-0">
        <DeviceIcon
          :device-type="peer.deviceType"
          :platform="peer.platform"
          :active="isOnline"
          size="md"
        />
        <div class="ml-3 min-w-0">
          <h3 class="text-base font-semibold text-black/90 dark:text-white/95 truncate">
            {{ peer.name }}
          </h3>
          <p class="text-xs text-black/55 dark:text-white/55 mt-0.5 truncate">
            {{ formatPlatformLabel(peer.platform) }} · {{ peer.ip }}:{{ peer.port }} · 校验码 {{ peer.fingerprint }}
          </p>
        </div>
      </div>
    </template>

    <div v-if="peer" class="pb-5">
      <!-- 快捷传输操作区 -->
      <div v-if="isOnline" class="px-4 pt-3 pb-1 space-y-2">
        <div class="flex items-center space-x-2">
          <k-button rounded class="flex-1 !px-2 whitespace-nowrap" @click="emit('openChat', peer)">
            <MessageSquare class="w-3.5 h-3.5 mr-1 shrink-0" />
            <span>开始聊天</span>
          </k-button>
          <k-button
            rounded
            tonal
            class="flex-1 !px-2 whitespace-nowrap"
            @click="emit('startCall', peer, 'audio')"
          >
            <Phone class="w-3.5 h-3.5 mr-1 shrink-0" />
            <span>语音通话</span>
          </k-button>
          <k-button
            rounded
            tonal
            class="flex-1 !px-2 whitespace-nowrap"
            @click="emit('startCall', peer, 'video')"
          >
            <Video class="w-3.5 h-3.5 mr-1 shrink-0" />
            <span>视频通话</span>
          </k-button>
        </div>
        <div class="flex items-center space-x-2">
          <k-button rounded tonal class="flex-1 !px-2 whitespace-nowrap" @click="emit('sendFile', peer)">
            <Send class="w-3.5 h-3.5 mr-1 shrink-0" />
            <span>发文件</span>
          </k-button>
          <k-button
            rounded
            tonal
            class="flex-1 !px-2 whitespace-nowrap"
            @click="showTextInput = !showTextInput"
          >
            <ClipboardList class="w-3.5 h-3.5 mr-1 shrink-0" />
            <span>发文本</span>
          </k-button>
          <k-button
            rounded
            outline
            class="flex-1 !px-2 whitespace-nowrap"
            :disabled="speedTesting"
            @click="emit('speedTest', peer)"
          >
            <Gauge class="w-3.5 h-3.5 mr-1 shrink-0" />
            <span>{{ speedTesting ? '测速中' : 'QUIC 测速' }}</span>
          </k-button>
        </div>
      </div>

      <!-- QUIC 即时测速实时进度与结果 -->
      <div
        v-if="speedTesting || speedResult"
        class="mx-4 mt-3 p-3.5 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] space-y-2"
      >
        <div class="flex items-center justify-between text-xs">
          <span class="font-semibold text-black/85 dark:text-white/90 flex items-center">
            <Gauge class="w-3.5 h-3.5 mr-1 text-primary" />
            <span>
              {{
                speedTesting
                  ? speedProgress?.phase === 'upload'
                    ? '正在测试上行速度…'
                    : speedProgress?.phase === 'download'
                      ? '正在测试下行速度…'
                      : '正在建立 QUIC 握手测延迟…'
                  : 'QUIC 4 流并行测速结果'
              }}
            </span>
          </span>
          <span class="font-mono text-[11px] text-primary font-semibold">
            <template v-if="speedTesting && speedProgress">
              {{ speedProgress.instantMbps.toFixed(1) }} Mbps ({{ speedProgress.instantMBps.toFixed(1) }} MB/s)
            </template>
            <template v-else-if="speedResult">
              RTT {{ speedResult.rttMs.toFixed(1) }} ms
            </template>
          </span>
        </div>

        <div
          v-if="speedTesting"
          class="w-full h-1.5 rounded-full bg-black/10 dark:bg-white/10 overflow-hidden"
        >
          <div
            class="h-full bg-primary transition-all duration-200"
            :style="{ width: `${speedProgress?.progress ?? 10}%` }"
          />
        </div>

        <div v-if="speedResult && !speedTesting" class="grid grid-cols-2 gap-2 pt-0.5">
          <div class="p-2.5 rounded-xl bg-white/75 dark:bg-white/[0.05]">
            <div class="text-[11px] text-black/50 dark:text-white/50 flex items-center">
              <ArrowUp class="w-3 h-3 mr-1 text-emerald-500" />
              上行吞吐
            </div>
            <div class="text-sm font-bold font-mono text-black/90 dark:text-white/95 mt-0.5">
              {{ speedResult.uploadMbps.toFixed(1) }} <span class="text-[11px] font-normal">Mbps</span>
            </div>
            <div class="text-[11px] font-mono text-black/55 dark:text-white/55">
              {{ speedResult.uploadMBps.toFixed(2) }} MB/s
            </div>
          </div>

          <div class="p-2.5 rounded-xl bg-white/75 dark:bg-white/[0.05]">
            <div class="text-[11px] text-black/50 dark:text-white/50 flex items-center">
              <ArrowDown class="w-3 h-3 mr-1 text-primary" />
              下行吞吐
            </div>
            <div class="text-sm font-bold font-mono text-black/90 dark:text-white/95 mt-0.5">
              {{ speedResult.downloadMbps.toFixed(1) }} <span class="text-[11px] font-normal">Mbps</span>
            </div>
            <div class="text-[11px] font-mono text-black/55 dark:text-white/55">
              {{ speedResult.downloadMBps.toFixed(2) }} MB/s
            </div>
          </div>
        </div>
      </div>

      <!-- 内联文本速发输入框 -->
      <template v-if="showTextInput && isOnline">
        <k-list strong inset margin="my-2">
          <k-list-input
            label="发送文本 / 链接到该设备剪贴板"
            type="textarea"
            placeholder="输入或粘贴要发送的内容..."
            :value="quickText"
            @input="onQuickTextInput"
          />
        </k-list>
        <div class="px-4 pb-2 flex justify-end space-x-2">
          <k-button small clear inline @click="showTextInput = false">收起</k-button>
          <k-button small rounded inline :disabled="!quickText.trim()" @click="submitQuickText">
            发送
          </k-button>
        </div>
      </template>

      <!-- 设备管理选项 -->
      <k-list strong inset margin="my-3" class="!rounded-2xl overflow-hidden">
        <k-list-item
          link
          :chevron="false"
          :title="isConnected ? '断开 QUIC 会话' : isOnline ? '建立 QUIC 连接' : '尝试重新连接'"
          @click="isConnected ? emit('disconnect', peer.id) : emit('connect', peer.id)"
        >
          <template #media>
            <div
              class="w-8 h-8 rounded-xl flex items-center justify-center"
              :class="isConnected ? 'bg-amber-500/15 text-amber-500' : 'bg-primary/15 text-primary'"
            >
              <Unlink v-if="isConnected" class="w-4 h-4" />
              <Link2 v-else class="w-4 h-4" />
            </div>
          </template>
        </k-list-item>

        <k-list-item
          title="设为信任设备"
          subtitle="信任设备发来的文件可自动接收"
        >
          <template #media>
            <div class="w-8 h-8 rounded-xl bg-emerald-500/15 text-emerald-500 flex items-center justify-center">
              <ShieldCheck class="w-4 h-4" />
            </div>
          </template>
          <template #after>
            <k-toggle :checked="peer.trusted" @change="onTrustToggleChange" />
          </template>
        </k-list-item>

        <k-list-item
          link
          :chevron="false"
          :title="peer.pinned ? '取消设备置顶' : '置顶此设备'"
          @click="emit('togglePin', peer.id)"
        >
          <template #media>
            <div class="w-8 h-8 rounded-xl bg-amber-500/15 text-amber-500 flex items-center justify-center">
              <Pin class="w-4 h-4" />
            </div>
          </template>
        </k-list-item>

        <k-list-item
          link
          :chevron="false"
          title="复制节点地址"
          :after="`${peer.ip}:${peer.port}`"
          @click="emit('copyAddress', peer)"
        >
          <template #media>
            <div class="w-8 h-8 rounded-xl bg-black/5 dark:bg-white/10 text-black/65 dark:text-white/75 flex items-center justify-center">
              <Copy class="w-4 h-4" />
            </div>
          </template>
        </k-list-item>

        <k-list-item
          link
          :chevron="false"
          title="从发现列表移除"
          class="text-red-500"
          @click="emit('remove', peer.id)"
        >
          <template #media>
            <div class="w-8 h-8 rounded-xl bg-red-500/15 text-red-500 flex items-center justify-center">
              <Trash2 class="w-4 h-4" />
            </div>
          </template>
        </k-list-item>
      </k-list>
    </div>
  </BottomSheet>
</template>
