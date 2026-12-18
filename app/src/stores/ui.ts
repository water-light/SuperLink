import { ref } from 'vue'
import { defineStore } from 'pinia'

export type ToastPosition = 'left' | 'center' | 'right'

export const useUiStore = defineStore('ui', () => {
  const toastOpened = ref(false)
  const toastMessage = ref('')
  const toastPosition = ref<ToastPosition>('center')
  let hideTimer: ReturnType<typeof setTimeout> | null = null

  function hideToast() {
    if (hideTimer) {
      clearTimeout(hideTimer)
      hideTimer = null
    }
    toastOpened.value = false
  }

  function showToast(message: string, duration = 2200, position: ToastPosition = 'center') {
    if (hideTimer) {
      clearTimeout(hideTimer)
      hideTimer = null
    }
    toastMessage.value = message
    toastPosition.value = position
    toastOpened.value = true

    if (duration > 0) {
      hideTimer = setTimeout(() => {
        toastOpened.value = false
        hideTimer = null
      }, duration)
    }
  }

  return {
    toastOpened,
    toastMessage,
    toastPosition,
    showToast,
    hideToast,
  }
})

