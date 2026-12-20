<script setup lang="ts">
import { computed, type Component } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { CACHED_TAB_NAMES, ROOT_TABS } from '@/router/tabs'
import { useChatStore } from '@/stores/chat'
import { useTransferStore } from '@/stores/transfer'

defineOptions({ name: 'HomeView' })

interface TabItem {
  path: string
  name: string
  label: string
  icon: Component
  badge?: number
}

const route = useRoute()
const router = useRouter()
const chatStore = useChatStore()
const transferStore = useTransferStore()

const activeTransferCount = computed(() => transferStore.runningCount)

const tabs = computed<TabItem[]>(() =>
  ROOT_TABS.map((tab) => ({
    path: tab.path,
    name: tab.name,
    label: tab.label,
    icon: tab.icon,
    badge:
      tab.path === '/peer'
        ? activeTransferCount.value
        : tab.path === '/chat'
          ? chatStore.totalUnread
          : undefined,
  })),
)

const activeIndex = computed(() => {
  const idx = tabs.value.findIndex(
    (t) => route.path === t.path || route.path.startsWith(`${t.path}/`),
  )
  return idx === -1 ? 0 : idx
})

// 胶囊高亮块宽度与 GPU 平移位置（translate3d 百分比基于自身宽度计算）
const pillStyle = computed(() => ({
  width: `${100 / tabs.value.length}%`,
  transform: `translate3d(${activeIndex.value * 100}%, 0, 0)`,
}))

function handleTabClick(path: string) {
  if (route.path === path) return
  router.replace(path)
}
</script>

<template>
  <div class="fixed top-0 right-0 bottom-0 left-0 w-full h-full">
    <!-- 主 Tab 页面（由路由配置与 CACHED_TAB_NAMES 自动缓存） -->
    <router-view v-slot="{ Component }">
      <keep-alive :include="CACHED_TAB_NAMES">
        <component :is="Component" />
      </keep-alive>
    </router-view>

    <!-- 底部渐隐遮罩：让滚动内容柔和隐没在悬浮胶囊之下 -->
    <div class="tabbar-bottom-fade" aria-hidden="true" />

    <!-- 底部悬浮液态玻璃胶囊菜单栏 -->
    <div class="floating-tabbar-wrap">
      <nav class="glass-tabbar" role="tablist" aria-label="主导航">
        <div class="glass-track">
          <!-- 选中态滑动胶囊背景 -->
          <div class="glass-active-pill" :style="pillStyle" />

          <!-- Tab 按钮项 -->
          <button
            v-for="(tab, idx) in tabs"
            :key="tab.path"
            type="button"
            role="tab"
            :aria-selected="activeIndex === idx"
            :aria-label="tab.label"
            class="glass-tab-item"
            :class="{ 'is-active': activeIndex === idx }"
            @click="handleTabClick(tab.path)"
          >
            <span class="tab-icon-wrap">
              <component
                :is="tab.icon"
                class="tab-icon"
                :stroke-width="activeIndex === idx ? 2.25 : 1.85"
              />
              <span v-if="tab.badge && tab.badge > 0" class="tab-badge">
                {{ tab.badge > 99 ? '99+' : tab.badge }}
              </span>
            </span>
            <span class="tab-label">{{ tab.label }}</span>
          </button>
        </div>
      </nav>
    </div>
  </div>
</template>

<style scoped>
/* 底部柔和渐隐蒙层 */
.tabbar-bottom-fade {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  height: calc(74px + env(safe-area-inset-bottom, 0px));
  z-index: 25;
  pointer-events: none;
  background: linear-gradient(
    to top,
    rgba(244, 246, 251, 0.92) 0%,
    rgba(244, 246, 251, 0.58) 52%,
    rgba(244, 246, 251, 0) 100%
  );
}

/* 悬浮定位：底部自动避让安全区，外层 pointer-events: none 防止挡住两侧页面点击；z-index: 30 确保位于弹窗/Sheet 之下 */
.floating-tabbar-wrap {
  position: fixed;
  left: 16px;
  right: 16px;
  bottom: calc(12px + env(safe-area-inset-bottom, 0px));
  z-index: 35;
  display: flex;
  justify-content: center;
  pointer-events: none;
  touch-action: manipulation;
}

/* 玻璃胶囊主体：高透毛玻璃 + 内外双层光影模拟曲面边缘质感 */
.glass-tabbar {
  pointer-events: auto;
  width: 100%;
  max-width: 372px;
  height: 62px;
  padding: 5px;
  border-radius: 9999px;
  background: rgba(255, 255, 255, 0.8);
  -webkit-backdrop-filter: blur(24px) saturate(190%);
  backdrop-filter: blur(24px) saturate(190%);
  border: 1px solid rgba(255, 255, 255, 0.92);
  box-shadow:
    0 12px 32px rgba(15, 23, 42, 0.1),
    0 2px 8px rgba(15, 23, 42, 0.05),
    inset 0 1.5px 2px rgba(255, 255, 255, 0.98),
    inset 0 -3px 6px rgba(15, 23, 42, 0.04);
}

.glass-track {
  position: relative;
  display: flex;
  width: 100%;
  height: 100%;
}

/* 选中态平滑移动的椭圆形胶囊 */
.glass-active-pill {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  border-radius: 9999px;
  background: linear-gradient(
    180deg,
    rgba(0, 122, 255, 0.13) 0%,
    rgba(0, 122, 255, 0.08) 100%
  );
  box-shadow:
    inset 0 1px 1px rgba(255, 255, 255, 0.8),
    0 1px 3px rgba(0, 122, 255, 0.08);
  transition: transform 0.34s cubic-bezier(0.32, 0.72, 0, 1);
  will-change: transform;
  pointer-events: none;
}

/* 单个 Tab 项（不用 flex gap，确保 Chrome 79+ 100% 兼容） */
.glass-tab-item {
  position: relative;
  z-index: 1;
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  padding: 0;
  color: rgba(28, 28, 30, 0.72);
  cursor: pointer;
  user-select: none;
  outline: none;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  transition:
    color 0.2s ease,
    transform 0.15s ease;
}

.glass-tab-item:focus,
.glass-tab-item:active {
  outline: none;
}

.glass-tab-item:active {
  transform: scale(0.93);
}

.glass-tab-item.is-active {
  color: #007aff;
}

.tab-icon-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.tab-icon {
  width: 22px;
  height: 22px;
}

.tab-label {
  margin-top: 2.5px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.01em;
  line-height: 1.2;
}

/* 传输任务角标 */
.tab-badge {
  position: absolute;
  top: -4px;
  right: -11px;
  min-width: 17px;
  height: 17px;
  padding: 0 5px;
  border-radius: 9999px;
  background: #ff3b30;
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  line-height: 17px;
  text-align: center;
  box-shadow: 0 2px 6px rgba(255, 59, 48, 0.45);
}

/* 自动适配系统深色模式 */
@media (prefers-color-scheme: dark) {
  .tabbar-bottom-fade {
    background: linear-gradient(
      to top,
      rgba(11, 13, 18, 0.94) 0%,
      rgba(11, 13, 18, 0.62) 52%,
      rgba(11, 13, 18, 0) 100%
    );
  }

  .glass-tabbar {
    background: rgba(28, 30, 38, 0.8);
    border: 1px solid rgba(255, 255, 255, 0.14);
    box-shadow:
      0 14px 36px rgba(0, 0, 0, 0.5),
      inset 0 1px 1px rgba(255, 255, 255, 0.16),
      inset 0 -3px 6px rgba(0, 0, 0, 0.25);
  }

  .glass-active-pill {
    background: linear-gradient(
      180deg,
      rgba(10, 132, 255, 0.26) 0%,
      rgba(10, 132, 255, 0.16) 100%
    );
    box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.14);
  }

  .glass-tab-item {
    color: rgba(255, 255, 255, 0.68);
  }

  .glass-tab-item.is-active {
    color: #3b9eff;
  }
}
</style>
