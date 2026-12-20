<script setup lang="ts">
import { computed } from 'vue'
import {
  kButton,
  kNavbar,
  kNavbarBackLink,
  kPage,
  kProgressbar,
} from 'konsta/vue'
import {
  AlertCircle,
  Check,
  Download,
  ExternalLink,
  History,
  RotateCcw,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-vue-next'
import type { TransferTask } from '@/types/superlink'
import { safeBack } from '@/router'
import { useTransferStore } from '@/stores/transfer'
import { useUiStore } from '@/stores/ui'
import { formatBytes, formatRelativeTime, formatSpeed } from '@/utils/format'
import EmptyState from '@/components/common/EmptyState.vue'

defineOptions({ name: 'TransferHistoryView' })

const transferStore = useTransferStore()
const uiStore = useUiStore()

const navbarColors = {
  bgIos: 'bg-transparent',
  bgMaterial: 'bg-transparent',
}

const hasCompleted = computed(() => transferStore.completedTasks.length > 0)

function handleClearHistory() {
  transferStore.clearHistory()
  uiStore.showToast('已清理历史传输记录')
}

async function handleOpenFile(task: TransferTask) {
  const ok = await transferStore.openReceivedFile(task)
  if (!ok) {
    uiStore.showToast('无法打开该文件或路径不可用')
  }
}

function formatEta(sec?: number) {
  if (!sec || sec <= 0) return ''
  if (sec < 60) return `剩余 ${sec}s`
  return `剩余 ${Math.floor(sec / 60)}m${sec % 60}s`
}

function statusText(status: string) {
  switch (status) {
    case 'completed':
      return '已完成'
    case 'cancelled':
      return '已取消'
    case 'failed':
      return '失败'
    default:
      return '传输中'
  }
}
</script>

<template>
  <k-page class="sl-page">
    <k-navbar
      title="传输记录"
      :outline="false"
      :colors="navbarColors"
      bg-class="bg-[#f4f6fb]/80 dark:bg-[#0b0d12]/80 backdrop-blur-xl"
    >
      <template #left>
        <k-navbar-back-link text="返回" @click="safeBack()" />
      </template>
      <template #right>
        <div class="pr-1">
          <button
            v-if="hasCompleted"
            type="button"
            aria-label="清空历史记录"
            class="sl-navbar-btn text-red-500"
            @click="handleClearHistory"
          >
            <Trash2 class="w-4 h-4" />
          </button>
        </div>
      </template>
    </k-navbar>

    <div
      class="pt-2"
      style="padding-bottom: calc(36px + env(safe-area-inset-bottom, 0px))"
    >
      <!-- 活跃任务 -->
      <template v-if="transferStore.runningTasks.length > 0">
        <div class="sl-section-label mb-1.5 flex items-center justify-between">
          <span>正在传输</span>
          <span class="sl-mono-pill">{{ transferStore.runningTasks.length }} 项</span>
        </div>
        <div
          v-for="task in transferStore.runningTasks"
          :key="task.id"
          class="mx-4 my-2.5 p-4 sl-card ring-1 ring-primary/20"
        >
          <div class="flex items-start justify-between">
            <div class="flex items-center min-w-0 flex-1 pr-3">
              <div
                class="w-10 h-10 rounded-2xl bg-primary/15 text-primary flex items-center justify-center shrink-0"
              >
                <Upload v-if="task.direction === 'send'" class="w-5 h-5" />
                <Download v-else class="w-5 h-5" />
              </div>
              <div class="ml-3 min-w-0 flex-1">
                <div class="text-sm font-semibold text-black/90 dark:text-white/95 truncate">
                  {{ task.fileName }}
                </div>
                <div class="mt-0.5 text-xs text-black/55 dark:text-white/55 truncate sl-mono-pill">
                  {{ task.direction === 'send' ? '发送至' : '接收自' }} {{ task.peerName }} ·
                  {{ formatBytes(task.transferredBytes) }} / {{ formatBytes(task.fileSize) }}
                </div>
              </div>
            </div>

            <button
              type="button"
              aria-label="取消传输"
              class="w-8 h-8 rounded-full flex items-center justify-center bg-black/[0.05] dark:bg-white/10 text-black/60 dark:text-white/70 active:scale-90 transition-transform shrink-0"
              @click="transferStore.cancelTask(task.id)"
            >
              <X class="w-4 h-4" />
            </button>
          </div>

          <div class="mt-3 rounded-full overflow-hidden">
            <k-progressbar :progress="task.fileSize > 0 ? task.transferredBytes / task.fileSize : 0" />
          </div>
          <div class="mt-1.5 flex items-center justify-between text-[11px] text-black/50 dark:text-white/50 sl-mono-pill">
            <span class="flex items-center space-x-2">
              <span>{{ formatSpeed(task.speedBytesPerSec) }}</span>
              <span v-if="task.etaSeconds && task.etaSeconds > 0">· {{ formatEta(task.etaSeconds) }}</span>
              <span
                v-if="task.streams && task.streams > 1"
                class="px-1.5 py-0.5 rounded-full bg-primary/15 text-primary text-[10px] font-semibold"
              >
                {{ task.streams }} 流并行
              </span>
            </span>
            <span class="font-semibold text-primary">
              {{ task.fileSize > 0 ? Math.round((task.transferredBytes / task.fileSize) * 100) : 0 }}%
            </span>
          </div>
        </div>
      </template>

      <!-- 历史任务 -->
      <template v-if="transferStore.completedTasks.length > 0">
        <div class="sl-section-label mt-4 mb-1.5 flex items-center justify-between">
          <span>历史记录</span>
          <span class="sl-mono-pill">{{ transferStore.completedTasks.length }} 条</span>
        </div>
        <div
          v-for="task in transferStore.completedTasks"
          :key="task.id"
          class="mx-4 my-2.5 p-3.5 sl-card"
        >
          <div class="flex items-center justify-between">
            <div class="flex items-center min-w-0 flex-1 pr-3">
              <div
                class="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
                :class="
                  task.status === 'completed'
                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                    : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                "
              >
                <Check v-if="task.status === 'completed'" class="w-5 h-5" />
                <AlertCircle v-else class="w-5 h-5" />
              </div>
              <div class="ml-3 min-w-0 flex-1">
                <div class="text-sm font-semibold text-black/90 dark:text-white/95 truncate">
                  {{ task.fileName }}
                </div>
                <div class="mt-0.5 text-xs text-black/55 dark:text-white/55 truncate sl-mono-pill">
                  {{ task.direction === 'send' ? '发送至' : '接收自' }} {{ task.peerName }} ·
                  {{ formatBytes(task.fileSize) }}
                </div>
                <div class="mt-1 flex items-center flex-wrap -mb-1">
                  <span
                    class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium mr-1.5 mb-1"
                    :class="
                      task.status === 'completed'
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    "
                  >
                    {{ statusText(task.status) }}
                  </span>
                  <span
                    v-if="task.status === 'completed' && task.avgMBps && task.avgMBps > 0"
                    class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-primary/15 text-primary mr-1.5 mb-1"
                  >
                    <Zap class="w-3 h-3 mr-0.5 shrink-0" /> {{ task.avgMBps.toFixed(1) }} MB/s
                  </span>
                  <span class="text-[11px] text-black/45 dark:text-white/45 mb-1">
                    {{ formatRelativeTime(task.createdAt) }}
                  </span>
                </div>
                <div v-if="task.errorMessage" class="mt-1 text-[11px] text-red-500 truncate">
                  {{ task.errorMessage }}
                </div>
              </div>
            </div>

            <k-button
              v-if="task.status === 'completed' && task.savedPath"
              small
              rounded
              tonal
              inline
              class="shrink-0"
              @click="handleOpenFile(task)"
            >
              <ExternalLink class="w-3.5 h-3.5 mr-1" />
              <span>打开</span>
            </k-button>
            <k-button
              v-else-if="task.status !== 'completed'"
              small
              rounded
              tonal
              inline
              class="shrink-0"
              @click="transferStore.retryTask(task.id)"
            >
              <RotateCcw class="w-3.5 h-3.5 mr-1" />
              <span>重试</span>
            </k-button>
          </div>
        </div>
      </template>

      <EmptyState
        v-if="transferStore.tasks.length === 0"
        :icon="History"
        title="暂无文件传输记录"
        description="在「设备发现」页面选择任意在线设备即可发起高速文件传输"
      />
    </div>
  </k-page>
</template>
