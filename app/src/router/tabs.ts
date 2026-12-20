import type { Component } from 'vue'
import { ArrowLeftRight, ClipboardList, MessageSquare, Settings } from 'lucide-vue-next'

export interface RootTabConfig {
  /** 子路由相对路径（用于 router） */
  segment: string
  /** 完整路由路径 */
  path: string
  /** 路由与组件名（必须与对应视图 defineOptions({ name }) 一致） */
  name: string
  /** 底部菜单文案 */
  label: string
  /** 菜单图标组件 */
  icon: Component
  /** 是否启用 keep-alive 缓存 */
  keepAlive: boolean
}

export const HOME_PATH = '/peer'

export const ROOT_TABS: RootTabConfig[] = [
  {
    segment: 'peer',
    path: '/peer',
    name: 'PeerView',
    label: '设备发现',
    icon: ArrowLeftRight,
    keepAlive: true,
  },
  {
    segment: 'chat',
    path: '/chat',
    name: 'ChatListView',
    label: '聊天',
    icon: MessageSquare,
    keepAlive: true,
  },
  {
    segment: 'clipboard',
    path: '/clipboard',
    name: 'ClipboardView',
    label: '剪贴板',
    icon: ClipboardList,
    keepAlive: true,
  },
  {
    segment: 'settings',
    path: '/settings',
    name: 'SettingsView',
    label: '设置',
    icon: Settings,
    keepAlive: true,
  },
]

export const CACHED_TAB_NAMES = ROOT_TABS.filter((t) => t.keepAlive).map((t) => t.name)

