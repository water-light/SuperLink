<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import {
  kButton,
  kNavbar,
  kPage,
  kSearchbar,
  kSegmented,
  kSegmentedButton,
} from 'konsta/vue'
import { History, Link2, Plus, QrCode, Radar, RefreshCw, Search } from 'lucide-vue-next'
import type { PeerDevice, PeerFilterMode } from '@/types/superlink'
import { useCallStore } from '@/stores/call'
import { useClipboardStore } from '@/stores/clipboard'
import { useDeviceStore } from '@/stores/device'
import { useSettingsStore } from '@/stores/settings'
import { useTransferStore } from '@/stores/transfer'
import { useUiStore } from '@/stores/ui'
import EmptyState from '@/components/common/EmptyState.vue'
import LocalIdentitySheet from '@/components/peer/LocalIdentitySheet.vue'
import ManualConnectSheet from '@/components/peer/ManualConnectSheet.vue'
import PeerActionSheet from '@/components/peer/PeerActionSheet.vue'
import PeerCard from '@/components/peer/PeerCard.vue'
import RadarScanner from '@/components/peer/RadarScanner.vue'
import ActiveTransferBanner from '@/components/transfer/ActiveTransferBanner.vue'

defineOptions({ name: 'PeerView' })

const router = useRouter()
const callStore = useCallStore()
const deviceStore = useDeviceStore()
const transferStore = useTransferStore()
const clipboardStore = useClipboardStore()
const settingsStore = useSettingsStore()
const uiStore = useUiStore()

const fileInputRef = ref<HTMLInputElement | null>(null)
const pendingSendPeer = ref<PeerDevice | null>(null)

const selectedPeerId = ref<string | null>(null)
const showPeerSheet = ref(false)
const showManualSheet = ref(false)
const showIdentitySheet = ref(false)
const showSearch = ref(false)

const navbarColors = {
  bgIos: 'bg-transparent',
  bgMaterial: 'bg-transparent',
}

const selectedPeer = computed<PeerDevice | null>(() =>
  selectedPeerId.value ? (deviceStore.getPeerById(selectedPeerId.value) ?? null) : null,
)

const onlineFilteredPeers = computed(() =>
  deviceStore.filteredPeers.filter((p) => p.status !== 'offline'),
)

const offlineFilteredPeers = computed(() =>
  deviceStore.filteredPeers.filter((p) => p.status === 'offline'),
)

const filterTabs = computed<{ value: PeerFilterMode; label: string }[]>(() => [
  { value: 'all', label: `全部 · ${deviceStore.peers.length}` },
  { value: 'online', label: `在线 · ${deviceStore.onlineCount}` },
  { value: 'trusted', label: `已信任 · ${deviceStore.peers.filter((p) => p.trusted).length}` },
])

onMounted(() => {
  deviceStore.startScan()
})

function handleScan() {
  deviceStore.startScan()
  uiStore.showToast('正在扫描局域网设备…', 1500)
}

function handleToggleDiscoverable(value: boolean) {
  deviceStore.updateLocalDevice({ discoverable: value })
  uiStore.showToast(value ? '已开启附近设备发现' : '已关闭附近设备发现')
}

function openPeerActions(peer: PeerDevice) {
  selectedPeerId.value = peer.id
  showPeerSheet.value = true
}

function handleOpenChat(peer: PeerDevice) {
  showPeerSheet.value = false
  router.push(`/chat/${encodeURIComponent(peer.id)}`)
}

function handleStartCall(peer: PeerDevice, type: 'audio' | 'video') {
  showPeerSheet.value = false
  void callStore.startCall(peer, type)
}

async function triggerFilePicker(peer: PeerDevice) {
  if (Capacitor.isNativePlatform()) {
    showPeerSheet.value = false
    try {
      const tasks = await transferStore.pickAndSendFiles(peer, '*/*', false)
      if (tasks.length > 0) {
        uiStore.showToast(`开始高速发送 ${tasks.length} 个文件至 ${peer.name}`)
      }
    } catch (err) {
      uiStore.showToast(`选择文件失败: ${err instanceof Error ? err.message : String(err)}`)
    }
    return
  }

  pendingSendPeer.value = peer
  if (fileInputRef.value) {
    fileInputRef.value.value = ''
    fileInputRef.value.click()
  }
}

function onFilesSelected(e: Event) {
  const input = e.target as HTMLInputElement
  const files = input.files ? Array.from(input.files) : []
  const peer = pendingSendPeer.value
  pendingSendPeer.value = null

  if (!peer || files.length === 0) return

  if (peer.status === 'online') {
    deviceStore.connectPeer(peer.id)
  }

  transferStore.enqueueSendFiles(
    peer,
    files.map((f) => ({
      name: f.name,
      size: f.size,
      type: f.type,
    })),
  )

  showPeerSheet.value = false
  uiStore.showToast(`开始向 ${peer.name} 发送 ${files.length} 个文件`)
}

function handleManualSubmit(payload: { ip: string; port: number; name?: string }) {
  const peer = deviceStore.addManualPeer(payload)
  uiStore.showToast(`已连接节点 ${peer.name}`)
}

async function handleSendClipboard(peer: PeerDevice, text: string) {
  const { delivered } = await clipboardStore.sendText(text, peer, { autoCopy: true })
  showPeerSheet.value = false
  uiStore.showToast(
    delivered > 0 ? `已通过 QUIC 同步剪贴板至 ${peer.name}` : `发送至 ${peer.name} 失败`,
  )
}

async function handleSpeedTest(peer: PeerDevice) {
  try {
    const res = await deviceStore.runPeerSpeedTest(peer.id, 'both', 3000, 4)
    uiStore.showToast(
      `测速完成：上行 ${res.uploadMBps.toFixed(1)} MB/s · 下行 ${res.downloadMBps.toFixed(1)} MB/s`,
      3000,
    )
  } catch (err) {
    uiStore.showToast(`测速失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function handleCopyPeerAddress(peer: PeerDevice) {
  const addr = `${peer.ip}:${peer.port}`
  try {
    await navigator.clipboard.writeText(addr)
    uiStore.showToast(`已复制 ${addr}`)
  } catch {
    uiStore.showToast(`节点地址：${addr}`)
  }
}

function handleRemovePeer(peerId: string) {
  showPeerSheet.value = false
  deviceStore.removePeer(peerId)
  uiStore.showToast('已从列表中移除设备')
}

function handleSaveIdentity(patch: { name: string; port: number; discoverable: boolean }) {
  deviceStore.updateLocalDevice(patch)
  settingsStore.quicPort = patch.port
  uiStore.showToast('本机节点信息已更新')
}

async function handleCopyText(value: string, label: string) {
  try {
    await navigator.clipboard.writeText(value)
    uiStore.showToast(`已复制${label}`)
  } catch {
    uiStore.showToast(`${label}：${value}`)
  }
}

function onSearchInput(e: Event) {
  deviceStore.searchQuery = (e.target as HTMLInputElement).value
}

function closeSearch() {
  showSearch.value = false
  deviceStore.searchQuery = ''
}

function resetFilters() {
  deviceStore.filterMode = 'all'
  deviceStore.searchQuery = ''
  deviceStore.startScan()
}
</script>

<template>
  <k-page class="sl-page">
    <k-navbar
      title="SuperLink"
      subtitle="局域网极速互联"
      :outline="false"
      :colors="navbarColors"
      bg-class="bg-[#f4f6fb]/80 dark:bg-[#0b0d12]/80 backdrop-blur-xl"
    >
      <template #right>
        <div class="flex items-center space-x-2 pr-1">
          <button
            type="button"
            aria-label="远程 P2P 二维码直连"
            class="sl-navbar-btn"
            @click="router.push('/p2p')"
          >
            <QrCode class="w-4 h-4" />
          </button>

          <button
            type="button"
            aria-label="传输记录"
            class="sl-navbar-btn relative"
            @click="router.push('/transfers')"
          >
            <History class="w-4 h-4" />
            <span
              v-if="transferStore.runningCount > 0"
              class="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-red-500 ring-2 ring-white dark:ring-[#0b0d12]"
            />
          </button>

          <button
            type="button"
            aria-label="搜索设备"
            class="sl-navbar-btn"
            :class="{ '!bg-primary/15 !text-primary': showSearch }"
            @click="showSearch = !showSearch"
          >
            <Search class="w-4 h-4" />
          </button>

          <button
            type="button"
            aria-label="手动连接设备"
            class="sl-navbar-btn !bg-primary/15 !text-primary"
            @click="showManualSheet = true"
          >
            <Plus class="w-4 h-4" />
          </button>
        </div>
      </template>

      <template v-if="showSearch" #subnavbar>
        <k-searchbar
          placeholder="搜索设备名、IP 或校验码"
          disable-button
          disable-button-text="取消"
          :value="deviceStore.searchQuery"
          @input="onSearchInput"
          @clear="deviceStore.searchQuery = ''"
          @disable="closeSearch"
        />
      </template>
    </k-navbar>

    <div class="pb-tabbar-safe">
      <!-- 本机雷达状态卡片 -->
      <RadarScanner
        :local-device="deviceStore.localDevice"
        :is-scanning="deviceStore.isScanning"
        :online-count="deviceStore.onlineCount"
        @toggle-discoverable="handleToggleDiscoverable"
        @scan="handleScan"
        @edit-local="showIdentitySheet = true"
      />

      <!-- 进行中的文件传输进度条横幅 -->
      <ActiveTransferBanner @open-history="router.push('/transfers')" />

      <!-- 设备筛选分段控制 -->
      <div class="px-4 mt-3 mb-2">
        <k-segmented strong rounded>
          <k-segmented-button
            v-for="tab in filterTabs"
            :key="tab.value"
            :active="deviceStore.filterMode === tab.value"
            @click="deviceStore.filterMode = tab.value"
          >
            {{ tab.label }}
          </k-segmented-button>
        </k-segmented>
      </div>

      <!-- 在线设备列表 -->
      <template v-if="onlineFilteredPeers.length > 0">
        <div class="sl-section-label mt-4 mb-1.5 flex items-center justify-between">
          <span>附近在线设备</span>
          <span class="sl-mono-pill">{{ onlineFilteredPeers.length }} 台</span>
        </div>
        <PeerCard
          v-for="peer in onlineFilteredPeers"
          :key="peer.id"
          :peer="peer"
          @select="openPeerActions"
          @send-file="triggerFilePicker"
        />
      </template>

      <!-- 离线历史设备列表 -->
      <template v-if="offlineFilteredPeers.length > 0">
        <div class="sl-section-label mt-5 mb-1.5 flex items-center justify-between">
          <span>历史离线设备</span>
          <span class="sl-mono-pill">{{ offlineFilteredPeers.length }} 台</span>
        </div>
        <PeerCard
          v-for="peer in offlineFilteredPeers"
          :key="peer.id"
          :peer="peer"
          @select="openPeerActions"
          @send-file="triggerFilePicker"
        />
      </template>

      <!-- 空状态 -->
      <EmptyState
        v-if="deviceStore.filteredPeers.length === 0"
        :icon="Radar"
        title="未找到匹配的附近设备"
        description="请确保接收方已打开 SuperLink 并处于同一局域网，或尝试通过 IP 手动直连"
      >
        <template #actions>
          <k-button rounded tonal inline @click="resetFilters">
            <RefreshCw class="w-4 h-4 mr-1.5" />
            <span>重新扫描</span>
          </k-button>
          <k-button rounded outline inline @click="showManualSheet = true">
            <Link2 class="w-4 h-4 mr-1.5" />
            <span>手动直连</span>
          </k-button>
        </template>
      </EmptyState>
    </div>

    <!-- 隐藏多文件选择器 -->
    <input
      ref="fileInputRef"
      type="file"
      multiple
      class="hidden"
      @change="onFilesSelected"
    />

    <!-- 设备详情与快捷操作 Sheet -->
    <PeerActionSheet
      :opened="showPeerSheet"
      :peer="selectedPeer"
      :speed-testing="deviceStore.speedTesting && deviceStore.speedTargetPeerId === selectedPeer?.id"
      :speed-progress="deviceStore.speedProgress"
      :speed-result="selectedPeer ? (deviceStore.speedResultByPeer[selectedPeer.id] ?? null) : null"
      @close="showPeerSheet = false"
      @open-chat="handleOpenChat"
      @start-call="handleStartCall"
      @send-file="triggerFilePicker"
      @send-clipboard="handleSendClipboard"
      @speed-test="handleSpeedTest"
      @connect="deviceStore.connectPeer"
      @disconnect="deviceStore.disconnectPeer"
      @toggle-trust="deviceStore.toggleTrust"
      @toggle-pin="deviceStore.togglePin"
      @copy-address="handleCopyPeerAddress"
      @remove="handleRemovePeer"
    />

    <!-- 手动 IP 直连 Sheet -->
    <ManualConnectSheet
      :opened="showManualSheet"
      :default-port="deviceStore.localDevice.port"
      @close="showManualSheet = false"
      @submit="handleManualSubmit"
    />

    <!-- 本机节点信息编辑 Sheet -->
    <LocalIdentitySheet
      :opened="showIdentitySheet"
      :local-device="deviceStore.localDevice"
      @close="showIdentitySheet = false"
      @save="handleSaveIdentity"
      @copy-text="handleCopyText"
    />
  </k-page>
</template>
