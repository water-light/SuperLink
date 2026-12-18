<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import { kButton } from 'konsta/vue'
import {
  ClipboardList,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Radar,
  Send,
} from 'lucide-vue-next'
import type { PeerDevice } from '@/types/superlink'
import { extractFirstUrl, useClipboardStore } from '@/stores/clipboard'
import { useDeviceStore } from '@/stores/device'
import { useShareStore } from '@/stores/share'
import { useTransferStore } from '@/stores/transfer'
import { useUiStore } from '@/stores/ui'
import { formatBytes, formatPlatformLabel } from '@/utils/format'
import BottomSheet from '@/components/common/BottomSheet.vue'
import DeviceIcon from '@/components/common/DeviceIcon.vue'

const router = useRouter()
const shareStore = useShareStore()
const deviceStore = useDeviceStore()
const transferStore = useTransferStore()
const clipboardStore = useClipboardStore()
const uiStore = useUiStore()

const sendingPeerId = ref<string | null>(null)

const payload = computed(() => shareStore.pendingShare)
const files = computed(() => payload.value?.files ?? [])
const totalSize = computed(() => files.value.reduce((acc, f) => acc + f.size, 0))
const onlinePeers = computed(() => deviceStore.onlinePeers)
const sharedUrl = computed(() => extractFirstUrl(payload.value?.text ?? ''))

const sheetTitle = computed(() => {
  if (shareStore.hasFiles) {
    return files.value.length > 1
      ? `发送 ${files.value.length} 个分享文件`
      : '发送系统分享图片/文件'
  }
  return '同步分享的文本 / 链接'
})

const sheetSubtitle = computed(() => {
  if (shareStore.hasFiles) {
    return `总计 ${formatBytes(totalSize.value)} · 支持写入电脑剪贴板直接 Ctrl+V`
  }
  return '选择目标设备同步剪贴板，或直接用对方浏览器打开'
})

function previewSrc(localPath: string): string {
  if (!localPath) return ''
  return Capacitor.convertFileSrc(localPath)
}

async function sendFilesToPeer(peer: PeerDevice, syncToClipboard: boolean) {
  if (files.value.length === 0 || sendingPeerId.value) return
  sendingPeerId.value = peer.id

  try {
    if (Capacitor.isNativePlatform()) {
      const validFiles = files.value.filter((f) => Boolean(f.localPath))
      if (syncToClipboard) {
        let okCount = 0
        for (const file of validFiles) {
          await clipboardStore.sendFileToPeer(
            {
              name: file.name,
              localPath: file.localPath,
              mimeType: file.mimeType,
              size: file.size,
            },
            peer,
            true,
          )
          okCount++
        }
        uiStore.showToast(
          `已发至 ${peer.name} 剪贴板（${okCount} 个文件），电脑可直接 Ctrl+V 粘贴`,
          3000,
        )
        void shareStore.dismiss()
        if (router.currentRoute.value.path !== '/clipboard') {
          void router.replace('/clipboard')
        }
      } else {
        transferStore.sendLocalPaths(
          peer,
          validFiles.map((f) => ({
            name: f.name,
            size: f.size,
            mimeType: f.mimeType,
            localPath: f.localPath,
          })),
          false,
        )
        uiStore.showToast(`开始高速发送 ${validFiles.length} 个文件至 ${peer.name}`)
        void shareStore.dismiss()
        if (router.currentRoute.value.path !== '/transfers') {
          void router.push('/transfers')
        }
      }
      return
    }

    transferStore.enqueueSendFiles(
      peer,
      files.value.map((file) => ({
        name: file.name,
        size: file.size,
        type: file.mimeType,
      })),
    )
    uiStore.showToast(`开始向 ${peer.name} 发送 ${files.value.length} 个文件`)
    void shareStore.dismiss()
  } catch (err) {
    uiStore.showToast(`发送失败: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    sendingPeerId.value = null
  }
}

async function sendTextToPeer(peer?: PeerDevice, openUrl = false) {
  const text = payload.value?.text?.trim()
  if (!text) return

  const { delivered } = await clipboardStore.sendText(text, peer, {
    openUrl,
    autoCopy: true,
  })
  if (openUrl) {
    uiStore.showToast(
      delivered > 0
        ? peer
          ? `已在 ${peer.name} 浏览器打开链接`
          : `已在 ${delivered} 台设备浏览器打开`
        : '发送失败，请确认对方在线',
    )
  } else {
    uiStore.showToast(
      delivered > 0
        ? peer
          ? `已同步至 ${peer.name} 剪贴板`
          : `已同步至 ${delivered} 台在线设备`
        : '发送失败，请确认对方在线',
    )
  }
  void shareStore.dismiss()
  if (router.currentRoute.value.path !== '/clipboard') {
    void router.replace('/clipboard')
  }
}

function goScanDevices() {
  void shareStore.dismiss()
  void deviceStore.startScan()
  if (router.currentRoute.value.path !== '/peer') {
    void router.replace('/peer')
  }
}
</script>

<template>
  <BottomSheet
    :opened="shareStore.sheetOpened && payload !== null"
    :title="sheetTitle"
    :subtitle="sheetSubtitle"
    @close="shareStore.dismiss"
  >
    <div v-if="payload" class="px-4 pt-3 pb-5">
      <!-- 分享文件/截屏预览 -->
      <div v-if="shareStore.hasFiles" class="mb-4">
        <div
          v-for="(file, idx) in files.slice(0, 3)"
          :key="`${file.uri}-${idx}`"
          class="mb-2 p-2.5 rounded-2xl bg-black/[0.04] dark:bg-white/[0.07] flex items-center"
        >
          <img
            v-if="file.mimeType.startsWith('image/') && file.localPath"
            :src="previewSrc(file.localPath)"
            :alt="file.name"
            class="w-12 h-12 rounded-xl object-cover shrink-0 bg-black/10"
          />
          <div
            v-else
            class="w-12 h-12 rounded-xl bg-primary/15 text-primary flex items-center justify-center shrink-0"
          >
            <ImageIcon v-if="file.mimeType.startsWith('image/')" class="w-5 h-5" />
            <FileText v-else class="w-5 h-5" />
          </div>

          <div class="ml-3 min-w-0 flex-1">
            <div class="text-sm font-semibold text-black/90 dark:text-white/95 truncate">
              {{ file.name }}
            </div>
            <div class="mt-0.5 text-xs text-black/55 dark:text-white/55 sl-mono-pill">
              {{ formatBytes(file.size) }} · {{ file.mimeType }}
            </div>
          </div>
        </div>

        <div
          v-if="files.length > 3"
          class="text-xs text-center text-black/50 dark:text-white/50 mt-1"
        >
          其余 {{ files.length - 3 }} 个文件将一并发送
        </div>
      </div>

      <!-- 分享文本/链接预览 -->
      <div
        v-else-if="shareStore.hasText"
        class="mb-4 p-3.5 rounded-2xl bg-black/[0.04] dark:bg-white/[0.07]"
      >
        <div class="text-xs font-medium text-black/50 dark:text-white/50 mb-1">
          {{ payload.subject || '来自系统分享的文本' }}
        </div>
        <p class="text-sm text-black/90 dark:text-white/95 break-all line-clamp-4 leading-relaxed">
          {{ payload.text }}
        </p>

        <div class="mt-3 flex items-center space-x-2">
          <k-button rounded class="flex-1" @click="sendTextToPeer(undefined, false)">
            <ClipboardList class="w-4 h-4 mr-1" />
            <span>广播剪贴板 ({{ onlinePeers.length }})</span>
          </k-button>
          <k-button
            v-if="sharedUrl"
            rounded
            tonal
            class="flex-1"
            @click="sendTextToPeer(undefined, true)"
          >
            <ExternalLink class="w-4 h-4 mr-1" />
            <span>对方浏览器打开</span>
          </k-button>
        </div>
      </div>

      <!-- 目标在线设备列表 -->
      <div class="text-xs font-semibold text-black/50 dark:text-white/50 mb-2">
        选择在线接收设备
      </div>

      <div v-if="onlinePeers.length > 0">
        <div
          v-for="peer in onlinePeers"
          :key="peer.id"
          class="mb-2.5 p-3 rounded-2xl border border-black/[0.06] dark:border-white/[0.09] bg-black/[0.02] dark:bg-white/[0.04]"
        >
          <div class="flex items-center justify-between">
            <div class="flex items-center min-w-0 flex-1 pr-2">
              <DeviceIcon
                :device-type="peer.deviceType"
                :platform="peer.platform"
                size="sm"
              />
              <div class="ml-3 min-w-0">
                <div class="text-sm font-semibold text-black/90 dark:text-white/95 truncate">
                  {{ peer.name }}
                </div>
                <div class="text-xs text-black/55 dark:text-white/55 sl-mono-pill truncate">
                  {{ formatPlatformLabel(peer.platform) }} · {{ peer.ip }}
                </div>
              </div>
            </div>
          </div>

          <div v-if="shareStore.hasFiles" class="mt-2.5 flex items-center space-x-2">
            <k-button
              small
              rounded
              class="flex-1"
              :disabled="sendingPeerId !== null"
              @click="sendFilesToPeer(peer, true)"
            >
              <ClipboardList class="w-3.5 h-3.5 mr-1" />
              <span>{{ sendingPeerId === peer.id ? '发送中…' : '发至剪贴板 (Ctrl+V)' }}</span>
            </k-button>
            <k-button
              small
              rounded
              tonal
              class="shrink-0"
              :disabled="sendingPeerId !== null"
              @click="sendFilesToPeer(peer, false)"
            >
              <Send class="w-3.5 h-3.5 mr-1" />
              <span>仅传文件</span>
            </k-button>
          </div>

          <div v-else class="mt-2.5 flex items-center space-x-2">
            <k-button
              small
              rounded
              class="flex-1"
              @click="sendTextToPeer(peer, false)"
            >
              <ClipboardList class="w-3.5 h-3.5 mr-1" />
              <span>同步剪贴板</span>
            </k-button>
            <k-button
              v-if="sharedUrl"
              small
              rounded
              tonal
              class="flex-1"
              @click="sendTextToPeer(peer, true)"
            >
              <ExternalLink class="w-3.5 h-3.5 mr-1" />
              <span>对方浏览器打开</span>
            </k-button>
          </div>
        </div>
      </div>

      <div v-else class="py-6 text-center">
        <p class="text-xs text-black/55 dark:text-white/55 mb-3">
          当前未发现在线设备，请先扫描局域网节点
        </p>
        <k-button rounded tonal inline @click="goScanDevices">
          <Radar class="w-4 h-4 mr-1.5" />
          <span>前往扫描设备</span>
        </k-button>
      </div>
    </div>
  </BottomSheet>
</template>
