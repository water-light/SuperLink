<script setup lang="ts">
import { kToast } from 'konsta/vue'
import { useUiStore } from '@/stores/ui'

const uiStore = useUiStore()
</script>

<template>
  <div
    class="fixed left-4 right-4 z-50 flex justify-center pointer-events-none"
    style="bottom: calc(88px + env(safe-area-inset-bottom, 0px))"
  >
    <k-toast
      :opened="uiStore.toastOpened"
      position="center"
      class="relative w-auto max-w-sm rounded-2xl shadow-xl"
      :class="uiStore.toastOpened ? 'pointer-events-auto' : '!pointer-events-none'"
    >
      <div class="text-sm font-medium text-center px-1">{{ uiStore.toastMessage }}</div>
    </k-toast>
  </div>
</template>

