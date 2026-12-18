<script setup lang="ts">
import { computed, type Component } from 'vue'
import { Laptop, Monitor, Smartphone, Tablet } from 'lucide-vue-next'
import type { DeviceFormFactor, DevicePlatform } from '@/types/superlink'

const props = withDefaults(
  defineProps<{
    deviceType: DeviceFormFactor
    platform: DevicePlatform
    active?: boolean
    size?: 'sm' | 'md' | 'lg'
  }>(),
  {
    active: true,
    size: 'md',
  },
)

const ICON_MAP: Record<DeviceFormFactor, Component> = {
  phone: Smartphone,
  tablet: Tablet,
  laptop: Laptop,
  desktop: Monitor,
}

const PALETTE_MAP: Record<DevicePlatform, string> = {
  macos:
    'bg-gradient-to-br from-blue-500/20 to-indigo-500/15 text-blue-600 border-blue-500/15 dark:from-blue-400/25 dark:to-indigo-400/20 dark:text-blue-300 dark:border-blue-400/20',
  ios:
    'bg-gradient-to-br from-blue-500/20 to-indigo-500/15 text-blue-600 border-blue-500/15 dark:from-blue-400/25 dark:to-indigo-400/20 dark:text-blue-300 dark:border-blue-400/20',
  windows:
    'bg-gradient-to-br from-sky-500/20 to-cyan-500/15 text-sky-600 border-sky-500/15 dark:from-sky-400/25 dark:to-cyan-400/20 dark:text-sky-300 dark:border-sky-400/20',
  android:
    'bg-gradient-to-br from-emerald-500/20 to-teal-500/15 text-emerald-600 border-emerald-500/15 dark:from-emerald-400/25 dark:to-teal-400/20 dark:text-emerald-300 dark:border-emerald-400/20',
  linux:
    'bg-gradient-to-br from-amber-500/20 to-orange-500/15 text-amber-600 border-amber-500/15 dark:from-amber-400/25 dark:to-orange-400/20 dark:text-amber-300 dark:border-amber-400/20',
}

const iconComponent = computed<Component>(() => ICON_MAP[props.deviceType] ?? Smartphone)

const paletteClass = computed(() => {
  if (!props.active) {
    return 'bg-black/5 text-black/40 border-black/5 dark:bg-white/10 dark:text-white/40 dark:border-white/10'
  }
  return PALETTE_MAP[props.platform] ?? PALETTE_MAP.linux
})

const boxSizeClass = computed(() => {
  if (props.size === 'sm') return 'w-9 h-9 rounded-xl'
  if (props.size === 'lg') return 'w-14 h-14 rounded-2xl'
  return 'w-12 h-12 rounded-2xl'
})

const iconSizeClass = computed(() => {
  if (props.size === 'sm') return 'w-4 h-4'
  if (props.size === 'lg') return 'w-7 h-7'
  return 'w-6 h-6'
})
</script>

<template>
  <div
    class="inline-flex items-center justify-center shrink-0 border transition-colors"
    :class="[boxSizeClass, paletteClass]"
  >
    <component :is="iconComponent" :class="iconSizeClass" :stroke-width="1.9" />
  </div>
</template>
