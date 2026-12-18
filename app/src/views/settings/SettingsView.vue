<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  kButton,
  kDialog,
  kDialogButton,
  kList,
  kListItem,
  kNavbar,
  kPage,
  kSegmented,
  kSegmentedButton,
  kToggle,
} from 'konsta/vue'
import {
  Bell,
  ChevronRight,
  FolderOpen,
  History,
  Info,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  SunMoon,
} from 'lucide-vue-next'
import type { ThemePreference } from '@/types/superlink'
import { useDeviceStore } from '@/stores/device'
import { useSettingsStore } from '@/stores/settings'
import { useTransferStore } from '@/stores/transfer'
import { useUiStore } from '@/stores/ui'
import { useBackInterceptor } from '@/composables/useBackInterceptor'
import DeviceIcon from '@/components/common/DeviceIcon.vue'
import LocalIdentitySheet from '@/components/peer/LocalIdentitySheet.vue'

defineOptions({ name: 'SettingsView' })

const router = useRouter()
const deviceStore = useDeviceStore()
const settingsStore = useSettingsStore()
const transferStore = useTransferStore()
const uiStore = useUiStore()

const showIdentitySheet = ref(false)
const showResetDialog = ref(false)

const navbarColors = {
  bgIos: 'bg-transparent',
  bgMaterial: 'bg-transparent',
}

useBackInterceptor(showResetDialog, () => {
  showResetDialog.value = false
})

const themeOptions: { value: ThemePreference; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'material', label: 'Material' },
  { value: 'ios', label: 'iOS' },
]

const runningLabel = computed(() =>
  transferStore.runningCount > 0
    ? `${transferStore.runningCount} 项进行中`
    : `${transferStore.tasks.length} 条记录`,
)

function onToggleAutoAccept(e: Event) {
  settingsStore.autoAcceptTrusted = (e.target as HTMLInputElement).checked
}

function onToggleKeepAwake(e: Event) {
  settingsStore.keepScreenAwake = (e.target as HTMLInputElement).checked
}

function onToggleNotify(e: Event) {
  settingsStore.notifyOnReceive = (e.target as HTMLInputElement).checked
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

function confirmReset() {
  settingsStore.resetDefaults()
  showResetDialog.value = false
  uiStore.showToast('已恢复默认设置')
}
</script>

<template>
  <k-page class="sl-page">
    <k-navbar
      title="设置"
      subtitle="节点身份与传输偏好"
      :outline="false"
      :colors="navbarColors"
      bg-class="bg-[#f4f6fb]/80 dark:bg-[#0b0d12]/80 backdrop-blur-xl"
    />

    <div class="pb-tabbar-safe">
      <!-- 本机身份卡片 -->
      <div
        class="mx-4 mt-3 mb-4 p-4 sl-card-glass flex items-center justify-between cursor-pointer active:scale-[0.99] transition-transform"
        @click="showIdentitySheet = true"
      >
        <div class="flex items-center min-w-0 pr-3">
          <DeviceIcon
            :device-type="deviceStore.localDevice.deviceType"
            :platform="deviceStore.localDevice.platform"
            :active="deviceStore.localDevice.discoverable"
            size="lg"
          />
          <div class="ml-3.5 min-w-0">
            <div class="text-base font-bold text-black/90 dark:text-white/95 truncate">
              {{ deviceStore.localDevice.name }}
            </div>
            <div class="mt-0.5 text-xs text-black/55 dark:text-white/55 sl-mono-pill truncate">
              {{ deviceStore.localDevice.ip }}:{{ deviceStore.localDevice.port }} · 校验码
              {{ deviceStore.localDevice.fingerprint }}
            </div>
          </div>
        </div>
        <ChevronRight class="w-4 h-4 text-black/40 dark:text-white/40 shrink-0" />
      </div>

      <div class="sl-section-label mb-1">传输与队列</div>
      <k-list strong inset dividers margin="my-2" class="!rounded-2xl overflow-hidden shadow-sm">
        <k-list-item
          link
          title="传输记录与队列"
          subtitle="查看进行中或已完成的文件传输"
          :after="runningLabel"
          @click="router.push('/transfers')"
        >
          <template #media>
            <div class="w-8 h-8 rounded-xl bg-emerald-500/15 text-emerald-500 flex items-center justify-center">
              <History class="w-4 h-4" />
            </div>
          </template>
        </k-list-item>

        <k-list-item
          title="自动接收信任设备文件"
          subtitle="免确认直接保存来自已信任节点的文件"
        >
          <template #media>
            <div class="w-8 h-8 rounded-xl bg-blue-500/15 text-blue-500 flex items-center justify-center">
              <ShieldCheck class="w-4 h-4" />
            </div>
          </template>
          <template #after>
            <k-toggle :checked="settingsStore.autoAcceptTrusted" @change="onToggleAutoAccept" />
          </template>
        </k-list-item>

        <k-list-item
          title="大文件传输保持屏幕常亮"
          subtitle="防止系统休眠导致后台网络降速"
        >
          <template #media>
            <div class="w-8 h-8 rounded-xl bg-sky-500/15 text-sky-500 flex items-center justify-center">
              <SlidersHorizontal class="w-4 h-4" />
            </div>
          </template>
          <template #after>
            <k-toggle :checked="settingsStore.keepScreenAwake" @change="onToggleKeepAwake" />
          </template>
        </k-list-item>

        <k-list-item title="接收完成通知提醒">
          <template #media>
            <div class="w-8 h-8 rounded-xl bg-amber-500/15 text-amber-500 flex items-center justify-center">
              <Bell class="w-4 h-4" />
            </div>
          </template>
          <template #after>
            <k-toggle :checked="settingsStore.notifyOnReceive" @change="onToggleNotify" />
          </template>
        </k-list-item>

        <k-list-item title="默认保存目录" :after="settingsStore.savePath">
          <template #media>
            <div class="w-8 h-8 rounded-xl bg-black/5 dark:bg-white/10 text-black/60 dark:text-white/70 flex items-center justify-center">
              <FolderOpen class="w-4 h-4" />
            </div>
          </template>
        </k-list-item>
      </k-list>

      <div class="sl-section-label mt-5 mb-1">外观与关于</div>
      <k-list strong inset dividers margin="my-2" class="!rounded-2xl overflow-hidden shadow-sm">
        <k-list-item title="Konsta UI 平台风格">
          <template #media>
            <div class="w-8 h-8 rounded-xl bg-indigo-500/15 text-indigo-500 flex items-center justify-center">
              <SunMoon class="w-4 h-4" />
            </div>
          </template>
          <template #footer>
            <div class="mt-2.5">
              <k-segmented strong rounded>
                <k-segmented-button
                  v-for="opt in themeOptions"
                  :key="opt.value"
                  :active="settingsStore.themeMode === opt.value"
                  @click="settingsStore.themeMode = opt.value"
                >
                  {{ opt.label }}
                </k-segmented-button>
              </k-segmented>
            </div>
          </template>
        </k-list-item>

        <k-list-item
          link
          title="关于 SuperLink"
          subtitle="Capacitor + Vite + Vue 3 + Konsta UI"
          after="v0.1.0"
          @click="router.push('/about')"
        >
          <template #media>
            <div class="w-8 h-8 rounded-xl bg-primary/15 text-primary flex items-center justify-center">
              <Info class="w-4 h-4" />
            </div>
          </template>
        </k-list-item>
      </k-list>

      <div class="px-4 mt-5 mb-6">
        <k-button outline rounded @click="showResetDialog = true">
          <RotateCcw class="w-4 h-4 mr-1.5" />
          <span>恢复默认配置</span>
        </k-button>
      </div>
    </div>

    <LocalIdentitySheet
      :opened="showIdentitySheet"
      :local-device="deviceStore.localDevice"
      @close="showIdentitySheet = false"
      @save="handleSaveIdentity"
      @copy-text="handleCopyText"
    />

    <k-dialog :opened="showResetDialog" @backdropclick="showResetDialog = false">
      <template #title>恢复默认设置</template>
      确定要将传输选项和外观偏好恢复为默认值吗？
      <template #buttons>
        <k-dialog-button @click="showResetDialog = false">取消</k-dialog-button>
        <k-dialog-button strong @click="confirmReset">确定恢复</k-dialog-button>
      </template>
    </k-dialog>
  </k-page>
</template>
