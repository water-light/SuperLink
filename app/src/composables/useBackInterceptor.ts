import { watch, onUnmounted, type Ref } from 'vue'
import { registerBackInterceptor } from '@/router/backHandler'

/**
 * 将弹窗 / BottomSheet 的开关状态绑定到 Android 物理返回键拦截器。
 * 打开时注册后进先出拦截，关闭或组件卸载时自动注销。
 */
export function useBackInterceptor(opened: Ref<boolean>, onClose: () => void) {
  let unregister: (() => void) | null = null

  const cleanup = () => {
    unregister?.()
    unregister = null
  }

  watch(
    opened,
    (isOpen) => {
      cleanup()
      if (isOpen) {
        unregister = registerBackInterceptor(() => {
          onClose()
          return true
        })
      }
    },
    { immediate: true },
  )

  onUnmounted(cleanup)
}

