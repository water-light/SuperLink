import { ref } from 'vue'
import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'
import HomeView from '@/views/home/HomeView.vue'
import PeerView from '@/views/peer/PeerView.vue'
import { HOME_PATH } from './tabs'

// 1. 扩展 RouteMeta 类型，确保全局强类型提示
declare module 'vue-router' {
  interface RouteMeta {
    title?: string
    /** 是否属于底部主 Tab 根页面 */
    isRootTab?: boolean
    /** 需缓存的组件名（必须与对应 .vue 中的 defineOptions({ name }) 一致） */
    keepAlive?: boolean
    /** 是否允许页面级转场动画 */
    transition?: boolean
  }
}

export type TransitionName = 'slide-left' | 'slide-right' | ''

// 响应式导出给 App.vue 的 <transition :name="routeTransition">
export const routeTransition = ref<TransitionName>('')

// 2. 路由表：按「主 Tab 根视图」与「二级子页面」清晰分层
const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'HomeView',
    component: HomeView,
    redirect: HOME_PATH,
    meta: { keepAlive: true },
    children: [
      {
        path: 'peer',
        name: 'PeerView',
        component: PeerView,
        meta: { title: '设备发现', isRootTab: true, keepAlive: true },
      },
      {
        path: 'chat',
        name: 'ChatListView',
        component: () => import('@/views/chat/ChatListView.vue'),
        meta: { title: '局域网聊天', isRootTab: true, keepAlive: true },
      },
      {
        path: 'clipboard',
        name: 'ClipboardView',
        component: () => import('@/views/clipboard/ClipboardView.vue'),
        meta: { title: '剪贴板', isRootTab: true, keepAlive: true },
      },
      {
        path: 'settings',
        name: 'SettingsView',
        component: () => import('@/views/settings/SettingsView.vue'),
        meta: { title: '设置', isRootTab: true, keepAlive: true },
      },
    ],
  },
  {
    path: '/home',
    redirect: HOME_PATH,
  },
  {
    path: '/chat/:peerId',
    name: 'ChatDetailView',
    component: () => import('@/views/chat/ChatDetailView.vue'),
    meta: { title: '聊天会话', isRootTab: false, keepAlive: false },
  },
  {
    path: '/p2p',
    name: 'P2PConnectView',
    component: () => import('@/views/p2p/P2PConnectView.vue'),
    meta: { title: '远程 P2P 直连', isRootTab: false, keepAlive: false },
  },
  {
    path: '/transfers',
    name: 'TransferHistoryView',
    component: () => import('@/views/transfer/TransferHistoryView.vue'),
    meta: { title: '传输记录', isRootTab: false, keepAlive: false },
  },
  {
    path: '/about',
    name: 'AboutView',
    component: () => import('@/views/settings/AboutView.vue'),
    meta: { title: '关于 SuperLink', isRootTab: false, keepAlive: false },
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: HOME_PATH,
  },
]

const router = createRouter({
  history: createWebHashHistory(),
  routes,
})

let lastPosition = (window.history.state?.position as number) ?? 0

router.afterEach((to, from) => {
  const currentPosition = (window.history.state?.position as number) ?? 0

  if (!from.name || (to.meta.isRootTab && from.meta.isRootTab)) {
    routeTransition.value = ''
  } else if (currentPosition > lastPosition) {
    routeTransition.value = 'slide-left'
  } else if (currentPosition < lastPosition) {
    routeTransition.value = 'slide-right'
  } else {
    routeTransition.value = ''
  }

  lastPosition = currentPosition

  if (to.meta.title) {
    document.title = `${to.meta.title} - SuperLink`
  }
})

// 3. 异步分包加载失败兜底（应对发版更新或低端机缓存异常）
router.onError((err, to) => {
  const isChunkError = /Loading chunk|Failed to fetch dynamically imported module/i.test(
    err.message,
  )
  if (isChunkError && to?.fullPath) {
    window.location.hash = `#${to.fullPath}`
    window.location.reload()
  }
})

/**
 * 安全返回封装：
 * 若 App 是通过系统「分享文件」或深链直接冷启动进入二级页，
 * 此时 history.state.back 为空，直接 router.back() 会无响应，需回退到首页。
 */
export function safeBack(fallbackPath = HOME_PATH) {
  if (window.history.state?.back) {
    router.back()
  } else {
    router.replace(fallbackPath)
  }
}

export default router
