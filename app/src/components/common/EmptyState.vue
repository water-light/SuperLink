<script setup lang="ts">
import type { Component } from 'vue'
import { Radar } from 'lucide-vue-next'

withDefaults(
  defineProps<{
    icon?: Component
    title: string
    description?: string
  }>(),
  {
    icon: Radar,
    description: '',
  },
)
</script>

<template>
  <div class="mx-4 my-4 py-10 px-6 sl-card flex flex-col items-center justify-center text-center">
    <div
      class="w-16 h-16 rounded-3xl flex items-center justify-center mb-4 bg-gradient-to-br from-primary/15 to-indigo-500/10 text-primary border border-primary/10"
    >
      <component :is="icon" class="w-8 h-8" :stroke-width="1.75" />
    </div>
    <h3 class="text-base font-semibold text-black/85 dark:text-white/90">{{ title }}</h3>
    <p
      v-if="description"
      class="mt-1.5 text-xs leading-relaxed text-black/55 dark:text-white/55 max-w-xs"
    >
      {{ description }}
    </p>
    <div v-if="$slots.actions" class="mt-5 flex items-center justify-center space-x-3">
      <slot name="actions" />
    </div>
  </div>
</template>
