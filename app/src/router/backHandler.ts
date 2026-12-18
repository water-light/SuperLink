import { App as CapApp } from '@capacitor/app'
import type { PluginListenerHandle } from '@capacitor/core'
import router, { safeBack } from './index'

type BackInterceptor = () => boolean // 返回 true 表示已消费本次返回事件

const interceptors: BackInterceptor[] = []

/**
 * 在弹窗/抽屉打开时注册拦截，关闭或组件卸载时调用返回的注销函数
 */
export function registerBackInterceptor(fn: BackInterceptor): () => void {
  interceptors.push(fn)
  return () => {
    const idx = interceptors.lastIndexOf(fn)
    if (idx !== -1) interceptors.splice(idx, 1)
  }
}

/**
 * 在 App.vue onMounted 中调用，返回卸载清理函数
 */
export async function setupAndroidBackButton(options?: {
  /** 首页路径，非首页 Tab 按返回会先切回这里 */
  homePath?: string
  /** 是否正在传输文件（传输中禁止直接退出，改为退回后台） */
  hasActiveTransfer?: () => boolean
  /** 双击退出时的轻提示回调 */
  onExitHint?: () => void
}): Promise<() => void> {
  const homePath = options?.homePath ?? '/home'
  let lastBackTime = 0

  const handle: PluginListenerHandle = await CapApp.addListener('backButton', () => {
    // 优先级 1：后进先出，优先关闭最顶层的弹窗 / Sheet / Dialog
    for (let i = interceptors.length - 1; i >= 0; i--) {
      if (interceptors[i]!()) return
    }

    const currentRoute = router.currentRoute.value

    // 优先级 2：当前在二级子页面 -> 安全返回
    if (!currentRoute.meta.isRootTab) {
      safeBack(homePath)
      return
    }

    // 优先级 3：当前在其他主 Tab（如设置/剪贴板）-> 先回到主 Tab
    if (currentRoute.path !== homePath) {
      router.replace(homePath)
      return
    }

    // 优先级 4：已在首页根 Tab
    // 如果后台有活跃的 QUIC 传输任务，直接退入后台保活，不杀进程
    if (options?.hasActiveTransfer?.()) {
      CapApp.minimizeApp()
      return
    }

    // 常规情况：2 秒内连按两次返回退回后台（或按需改为 CapApp.exitApp()）
    const now = Date.now()
    if (now - lastBackTime < 2000) {
      CapApp.minimizeApp()
    } else {
      lastBackTime = now
      options?.onExitHint?.()
    }
  })

  return () => {
    handle.remove()
  }
}
