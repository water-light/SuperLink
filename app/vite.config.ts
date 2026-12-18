import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: true,
    port: 5175,
    strictPort: true,
  },
  oxc: {
    target: 'chrome79',
  },
  optimizeDeps: {
    rolldownOptions: {
      transform: {
        target: 'chrome79',
      },
    },
  },
  build: {
    target: 'chrome79',
    cssMinify: false, // 关键：避免 Vite 8 默认的 LightningCSS 破坏 Tailwind v3 样式
  },
})
