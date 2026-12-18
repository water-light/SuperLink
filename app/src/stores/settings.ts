import { ref, watch } from 'vue'
import { defineStore } from 'pinia'
import type { ThemePreference } from '@/types/superlink'

const STORAGE_KEY = 'superlink:settings:v1'

interface PersistedSettings {
  themeMode: ThemePreference
  autoAcceptTrusted: boolean
  keepScreenAwake: boolean
  notifyOnReceive: boolean
  quicPort: number
  maxConcurrentStreams: number
  savePath: string
}

const DEFAULT_SETTINGS: PersistedSettings = {
  themeMode: 'auto',
  autoAcceptTrusted: true,
  keepScreenAwake: true,
  notifyOnReceive: true,
  quicPort: 4433,
  maxConcurrentStreams: 4,
  savePath: '/Download/SuperLink',
}

function loadSettings(): PersistedSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_SETTINGS }
    const parsed = JSON.parse(raw) as Partial<PersistedSettings>
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
    }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export const useSettingsStore = defineStore('settings', () => {
  const initial = loadSettings()

  const themeMode = ref<ThemePreference>(initial.themeMode)
  const autoAcceptTrusted = ref(initial.autoAcceptTrusted)
  const keepScreenAwake = ref(initial.keepScreenAwake)
  const notifyOnReceive = ref(initial.notifyOnReceive)
  const quicPort = ref(initial.quicPort)
  const maxConcurrentStreams = ref(initial.maxConcurrentStreams)
  const savePath = ref(initial.savePath)

  function persist() {
    try {
      const payload: PersistedSettings = {
        themeMode: themeMode.value,
        autoAcceptTrusted: autoAcceptTrusted.value,
        keepScreenAwake: keepScreenAwake.value,
        notifyOnReceive: notifyOnReceive.value,
        quicPort: quicPort.value,
        maxConcurrentStreams: maxConcurrentStreams.value,
        savePath: savePath.value,
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
    } catch {
      // Ignore storage quota errors in restricted WebViews
    }
  }

  watch(
    [
      themeMode,
      autoAcceptTrusted,
      keepScreenAwake,
      notifyOnReceive,
      quicPort,
      maxConcurrentStreams,
      savePath,
    ],
    persist,
  )

  function resetDefaults() {
    themeMode.value = DEFAULT_SETTINGS.themeMode
    autoAcceptTrusted.value = DEFAULT_SETTINGS.autoAcceptTrusted
    keepScreenAwake.value = DEFAULT_SETTINGS.keepScreenAwake
    notifyOnReceive.value = DEFAULT_SETTINGS.notifyOnReceive
    quicPort.value = DEFAULT_SETTINGS.quicPort
    maxConcurrentStreams.value = DEFAULT_SETTINGS.maxConcurrentStreams
    savePath.value = DEFAULT_SETTINGS.savePath
  }

  return {
    themeMode,
    autoAcceptTrusted,
    keepScreenAwake,
    notifyOnReceive,
    quicPort,
    maxConcurrentStreams,
    savePath,
    resetDefaults,
  }
})

