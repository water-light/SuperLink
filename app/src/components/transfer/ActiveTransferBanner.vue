<script setup lang="ts">
import { computed } from 'vue'
import { kProgressbar } from 'konsta/vue'
import { ChevronRight, Upload } from 'lucide-vue-next'
import { useTransferStore } from '@/stores/transfer'
import { formatSpeed } from '@/utils/format'

const emit = defineEmits<{
  openHistory: []
}>()

const transferStore = useTransferStore()

const firstTask = computed(() => transferStore.runningTasks[0] ?? null)
const progressPercent = computed(() => Math.round(transferStore.totalRunningProgress * 100))
</script>

<template>
  <div
    v-if="transferStore.runningCount > 0 && firstTask"
    class="mx-4 my-2.5 p-3.5 sl-card ring-1 ring-primary/25 cursor-pointer active:scale-[0.99] transition-transform"
    @click="emit('openHistory')"
  >
    <div class="flex items-center justify-between">
      <div class="flex items-center min-w-0 flex-1 pr-3">
        <div
          class="w-10 h-10 rounded-2xl bg-gradient-to-br from-primary/20 to-sky-500/15 text-primary flex items-center justify-center shrink-0"
        >
          <Upload class="w-4 h-4 animate-bounce" />
        </div>
        <div class="ml-3 min-w-0 flex-1">
          <div class="flex items-center justify-between">
            <span class="text-sm font-semibold text-black/90 dark:text-white/95 truncate">
              正在向 {{ firstTask.peerName }} 传输
              <template v-if="transferStore.runningCount > 1">
                （共 {{ transferStore.runningCount }} 项）
              </template>
            </span>
            <span
              class="ml-2 px-2 py-0.5 rounded-full text-[11px] font-bold bg-primary/15 text-primary sl-mono-pill shrink-0"
            >
              {{ progressPercent }}%
            </span>
          </div>
          <div class="mt-0.5 flex items-center justify-between text-xs text-black/55 dark:text-white/55">
            <span class="truncate pr-2">{{ firstTask.fileName }}</span>
            <span class="shrink-0 sl-mono-pill">{{ formatSpeed(firstTask.speedBytesPerSec) }}</span>
          </div>
        </div>
      </div>

      <ChevronRight class="w-4 h-4 text-black/40 dark:text-white/40 shrink-0" />
    </div>

    <div class="mt-3 rounded-full overflow-hidden">
      <k-progressbar :progress="transferStore.totalRunningProgress" />
    </div>
  </div>
</template>
