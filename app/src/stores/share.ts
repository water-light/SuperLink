import { computed, ref } from 'vue'
import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import { defineStore } from 'pinia'
import { ShareReceive, type ShareReceivePayload } from '@/plugins/shareReceive'

export const useShareStore = defineStore('share', () => {
  const pendingShare = ref<ShareReceivePayload | null>(null)
  const sheetOpened = ref(false)
  let lastHandledId = ''

  const hasFiles = computed(() => (pendingShare.value?.files.length ?? 0) > 0)
  const hasText = computed(() => Boolean(pendingShare.value?.text?.trim()))

  function receivePayload(payload: ShareReceivePayload | null | undefined) {
    if (!payload) return
    if (payload.id && payload.id === lastHandledId) return
    const files = Array.isArray(payload.files) ? payload.files : []
    const text = payload.text ?? ''
    if (files.length === 0 && !text.trim()) return

    lastHandledId = payload.id
    pendingShare.value = {
      ...payload,
      files,
      text,
    }
    sheetOpened.value = true
  }

  async function dismiss() {
    sheetOpened.value = false
    pendingShare.value = null
    if (Capacitor.isNativePlatform()) {
      try {
        await ShareReceive.clearPendingShare()
      } catch {
        // Ignore bridge cleanup error
      }
    }
  }

  async function init(): Promise<() => void> {
    if (!Capacitor.isNativePlatform()) {
      return () => {}
    }

    let listenerHandle: PluginListenerHandle | null = null
    try {
      listenerHandle = await ShareReceive.addListener('shareReceived', (payload) => {
        receivePayload(payload)
      })
      const { payload } = await ShareReceive.getPendingShare()
      if (payload) {
        receivePayload(payload)
      }
    } catch {
      // Plugin unavailable in current runtime
    }

    return () => {
      listenerHandle?.remove()
    }
  }

  return {
    pendingShare,
    sheetOpened,
    hasFiles,
    hasText,
    receivePayload,
    dismiss,
    init,
  }
})

