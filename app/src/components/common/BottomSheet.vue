<script setup lang="ts">
import { toRef } from 'vue'
import { kSheet } from 'konsta/vue'
import { X } from 'lucide-vue-next'
import { useBackInterceptor } from '@/composables/useBackInterceptor'

const props = withDefaults(
  defineProps<{
    opened: boolean
    title?: string
    subtitle?: string
  }>(),
  {
    title: '',
    subtitle: '',
  },
)

const emit = defineEmits<{
  close: []
}>()

function handleClose() {
  emit('close')
}

useBackInterceptor(toRef(props, 'opened'), handleClose)
</script>

<template>
  <k-sheet
    :opened="opened"
    class="w-full max-w-xl mx-auto right-0 rounded-t-[28px] z-50 shadow-2xl pb-safe"
    :class="{ '!pointer-events-none': !opened }"
    @backdropclick="handleClose"
  >
    <div class="pt-3 pb-1.5 flex justify-center">
      <span class="w-10 h-1 rounded-full bg-black/15 dark:bg-white/20" />
    </div>

    <div
      v-if="title || $slots.header"
      class="flex items-center justify-between px-5 pt-2 pb-3.5 border-b border-black/[0.06] dark:border-white/[0.08]"
    >
      <div class="min-w-0 pr-3">
        <slot name="header">
          <h3 class="text-[17px] font-bold text-black/90 dark:text-white/95 truncate">
            {{ title }}
          </h3>
          <p v-if="subtitle" class="text-xs text-black/55 dark:text-white/55 mt-0.5 truncate">
            {{ subtitle }}
          </p>
        </slot>
      </div>
      <button
        type="button"
        aria-label="关闭弹窗"
        class="w-8 h-8 rounded-full flex items-center justify-center bg-black/[0.06] dark:bg-white/10 text-black/60 dark:text-white/75 active:scale-90 transition-transform shrink-0"
        @click="handleClose"
      >
        <X class="w-4 h-4" />
      </button>
    </div>

    <div class="max-h-[75vh] overflow-y-auto">
      <slot />
    </div>
  </k-sheet>
</template>
