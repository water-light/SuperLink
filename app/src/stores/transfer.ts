import { computed, ref } from 'vue'
import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import { defineStore } from 'pinia'
import {
  Sharelib,
  type PickedAndroidFile,
  type QUICTransferProgressEvent,
} from '@/plugins/sharelib'
import type { PeerDevice, TransferTask } from '@/types/superlink'
import { formatHostPort, useDeviceStore } from '@/stores/device'
import { useUiStore } from '@/stores/ui'
import { createShortId } from '@/utils/format'

export interface SendFileInput {
  name: string
  size: number
  type?: string
}

export interface LocalFileSendItem {
  name: string
  size: number
  mimeType: string
  localPath: string
}

const MAX_CONCURRENT_SENDS = 3

export const useTransferStore = defineStore('transfer', () => {
  const tasks = ref<TransferTask[]>(
    Capacitor.isNativePlatform()
      ? []
      : [
          {
            id: 'tx_demo_done',
            peerId: 'peer_macbook',
            peerName: 'MacBook Pro 14',
            fileName: 'SuperLink_Architecture.pdf',
            fileSize: 4_820_480,
            mimeType: 'application/pdf',
            transferredBytes: 4_820_480,
            speedBytesPerSec: 0,
            avgMBps: 54.2,
            streams: 1,
            direction: 'receive',
            status: 'completed',
            createdAt: Date.now() - 420_000,
          },
        ],
  )

  const activeTimers = new Map<string, ReturnType<typeof setInterval>>()
  const listeners: PluginListenerHandle[] = []
  let initialized = false

  const runningTasks = computed(() =>
    tasks.value.filter((t) => t.status === 'transferring' || t.status === 'queued'),
  )

  const runningCount = computed(() => runningTasks.value.length)
  const hasRunningTasks = computed(() => runningCount.value > 0)

  const completedTasks = computed(() =>
    tasks.value.filter((t) => t.status !== 'transferring' && t.status !== 'queued'),
  )

  const totalRunningProgress = computed(() => {
    if (runningTasks.value.length === 0) return 0
    const total = runningTasks.value.reduce((acc, item) => acc + item.fileSize, 0)
    if (total <= 0) return 0
    const done = runningTasks.value.reduce((acc, item) => acc + item.transferredBytes, 0)
    return Math.min(1, done / total)
  })

  function stopTaskTimer(taskId: string) {
    const timer = activeTimers.get(taskId)
    if (timer) {
      clearInterval(timer)
      activeTimers.delete(taskId)
    }
  }

  function applyNativeProgress(ev: QUICTransferProgressEvent) {
    if (!ev?.transferId) return
    const existing = tasks.value.find((t) => t.id === ev.transferId)
    if (existing) {
      existing.transferredBytes = ev.transferredBytes
      if (ev.fileSize > 0) existing.fileSize = ev.fileSize
      existing.speedBytesPerSec = ev.status === 'transferring' ? ev.speedBytesPerSec : 0
      existing.avgMBps = ev.avgMBps
      existing.etaSeconds = ev.etaSeconds
      existing.streams = ev.streams
      existing.status = ev.status
      if (ev.savedPath) existing.savedPath = ev.savedPath
      if (ev.errorMessage) existing.errorMessage = ev.errorMessage
      return
    }

    // 新的入站接收任务自动插入列表顶部
    tasks.value.unshift({
      id: ev.transferId,
      peerId: ev.remoteAddr || 'peer',
      peerName: ev.peerName || ev.remoteAddr || '局域网设备',
      peerAddr: ev.remoteAddr,
      fileName: ev.fileName || 'received_file',
      fileSize: ev.fileSize || 0,
      mimeType: ev.mimeType,
      transferredBytes: ev.transferredBytes || 0,
      speedBytesPerSec: ev.speedBytesPerSec || 0,
      avgMBps: ev.avgMBps,
      etaSeconds: ev.etaSeconds,
      streams: ev.streams || 1,
      savedPath: ev.savedPath,
      syncToClipboard: ev.syncToClipboard,
      direction: ev.direction === 'send' ? 'send' : 'receive',
      status: ev.status,
      errorMessage: ev.errorMessage,
      createdAt: ev.timestampMs || Date.now(),
    })

    if (tasks.value.length > 80) {
      tasks.value.length = 80
    }
  }

  async function init(): Promise<() => void> {
    if (!Capacitor.isNativePlatform() || initialized) {
      return () => {}
    }
    initialized = true
    const uiStore = useUiStore()
    try {
      listeners.push(
        await Sharelib.addListener('quicTransferProgress', (ev) => {
          const prev = tasks.value.find((t) => t.id === ev.transferId)?.status
          applyNativeProgress(ev)
          if (ev.direction === 'receive' && ev.status === 'completed' && prev !== 'completed') {
            uiStore.showToast(
              `接收完成：${ev.fileName} (${ev.avgMBps.toFixed(1)} MB/s)`,
              2800,
            )
          }
        }),
      )
    } catch {
      // Ignore bridge error
    }

    return () => {
      for (const h of listeners) {
        void h.remove()
      }
      listeners.length = 0
      initialized = false
    }
  }

  async function runWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
    let idx = 0
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (idx < items.length) {
        const cur = items[idx++]
        if (cur !== undefined) {
          await worker(cur)
        }
      }
    })
    await Promise.all(runners)
  }

  async function executeSingleTask(task: TransferTask) {
    if (!task.peerAddr) return
    const deviceStore = useDeviceStore()
    const local = deviceStore.localDevice
    task.status = 'transferring'
    task.errorMessage = undefined

    try {
      if (task.sourceUri) {
        const res = await Sharelib.quicSendUri({
          addr: task.peerAddr,
          uri: task.sourceUri,
          transferId: task.id,
          fileName: task.fileName,
          fileSize: task.fileSize,
          mimeType: task.mimeType,
          senderId: local.id,
          senderName: local.name,
          syncToClipboard: Boolean(task.syncToClipboard),
        })
        task.transferredBytes = res.receivedBytes || task.fileSize
        task.avgMBps = res.avgMBps
        task.speedBytesPerSec = 0
        task.status = 'completed'
      } else if (task.sourcePath) {
        const res = await Sharelib.quicSendFile({
          addr: task.peerAddr,
          transferId: task.id,
          filePath: task.sourcePath,
          mimeType: task.mimeType,
          senderId: local.id,
          senderName: local.name,
          syncToClipboard: Boolean(task.syncToClipboard),
        })
        task.transferredBytes = res.receivedBytes || task.fileSize
        task.avgMBps = res.avgMBps
        task.speedBytesPerSec = 0
        task.status = 'completed'
      }
    } catch (err) {
      if ((task.status as string) !== 'cancelled') {
        task.status = 'failed'
        task.speedBytesPerSec = 0
        task.errorMessage = err instanceof Error ? err.message : String(err)
      }
    }
  }

  /**
   * Android 原生多选文件并零拷贝 FD 直传（大文件自动启用 4 流并行 QUIC）。
   */
  async function pickAndSendFiles(
    peer: PeerDevice,
    mimeType = '*/*',
    syncToClipboard = false,
  ): Promise<TransferTask[]> {
    if (!Capacitor.isNativePlatform()) {
      return []
    }
    const { files } = await Sharelib.pickFiles({ mimeType })
    if (!files || files.length === 0) {
      return []
    }
    return enqueuePickedUris(peer, files, syncToClipboard)
  }

  function enqueuePickedUris(
    peer: PeerDevice,
    files: PickedAndroidFile[],
    syncToClipboard = false,
  ): TransferTask[] {
    const now = Date.now()
    const addr = formatHostPort(peer.ip, peer.port)
    const created: TransferTask[] = files.map((file, index) => ({
      id: createShortId(`tx${index}`),
      peerId: peer.id,
      peerName: peer.name,
      peerAddr: addr,
      fileName: file.name,
      fileSize: file.size || 0,
      mimeType: file.mimeType,
      transferredBytes: 0,
      speedBytesPerSec: 0,
      streams: file.size >= 16 * 1024 * 1024 ? 4 : 1,
      sourceUri: file.uri,
      syncToClipboard,
      direction: 'send',
      status: 'queued',
      createdAt: now + index,
    }))

    tasks.value.unshift(...created)
    void runWithConcurrency(created, MAX_CONCURRENT_SENDS, executeSingleTask)
    return created
  }

  function sendLocalPaths(
    peer: PeerDevice,
    files: LocalFileSendItem[],
    syncToClipboard = false,
  ): TransferTask[] {
    const now = Date.now()
    const addr = formatHostPort(peer.ip, peer.port)
    const created: TransferTask[] = files.map((file, index) => ({
      id: createShortId(`tx${index}`),
      peerId: peer.id,
      peerName: peer.name,
      peerAddr: addr,
      fileName: file.name,
      fileSize: file.size || 0,
      mimeType: file.mimeType,
      transferredBytes: 0,
      speedBytesPerSec: 0,
      streams: file.size >= 16 * 1024 * 1024 ? 4 : 1,
      sourcePath: file.localPath,
      syncToClipboard,
      direction: 'send',
      status: 'queued',
      createdAt: now + index,
    }))

    tasks.value.unshift(...created)
    void runWithConcurrency(created, MAX_CONCURRENT_SENDS, executeSingleTask)
    return created
  }

  /**
   * Web 浏览器预览回退：模拟传输进度。
   */
  function startSimulatedTransfer(taskId: string) {
    stopTaskTimer(taskId)
    const timer = setInterval(() => {
      const task = tasks.value.find((t) => t.id === taskId)
      if (!task || task.status !== 'transferring') {
        stopTaskTimer(taskId)
        return
      }

      const chunkSize = Math.max(256 * 1024, Math.ceil(task.fileSize / 14))
      const nextBytes = Math.min(task.fileSize, task.transferredBytes + chunkSize)
      task.transferredBytes = nextBytes
      task.speedBytesPerSec = 42 * 1024 * 1024 + Math.floor(Math.random() * 18 * 1024 * 1024)

      if (nextBytes >= task.fileSize) {
        task.status = 'completed'
        task.avgMBps = 52.4
        task.speedBytesPerSec = 0
        stopTaskTimer(taskId)
      }
    }, 240)

    activeTimers.set(taskId, timer)
  }

  function enqueueSendFiles(peer: PeerDevice, files: SendFileInput[]): TransferTask[] {
    const now = Date.now()
    const created: TransferTask[] = files.map((file, index) => {
      const safeSize = Math.max(1024, file.size || 256 * 1024)
      return {
        id: createShortId(`tx${index}`),
        peerId: peer.id,
        peerName: peer.name,
        fileName: file.name,
        fileSize: safeSize,
        mimeType: file.type,
        transferredBytes: 0,
        speedBytesPerSec: 0,
        direction: 'send',
        status: 'transferring',
        createdAt: now + index,
      }
    })

    tasks.value.unshift(...created)
    for (const task of created) {
      startSimulatedTransfer(task.id)
    }
    return created
  }

  function cancelTask(taskId: string) {
    stopTaskTimer(taskId)
    const task = tasks.value.find((t) => t.id === taskId)
    if (!task) return
    if (task.status === 'transferring' || task.status === 'queued') {
      task.status = 'cancelled'
      task.speedBytesPerSec = 0
      if (Capacitor.isNativePlatform()) {
        void Sharelib.quicCancelTransfer({ transferId: taskId })
      }
    }
  }

  function retryTask(taskId: string) {
    const task = tasks.value.find((t) => t.id === taskId)
    if (!task) return
    task.transferredBytes = 0
    task.speedBytesPerSec = 0
    task.errorMessage = undefined
    if (Capacitor.isNativePlatform() && (task.sourceUri || task.sourcePath) && task.peerAddr) {
      void executeSingleTask(task)
      return
    }
    task.status = 'transferring'
    startSimulatedTransfer(task.id)
  }

  async function openReceivedFile(task: TransferTask): Promise<boolean> {
    if (!task.savedPath || !Capacitor.isNativePlatform()) return false
    try {
      const res = await Sharelib.openLocalFile({
        filePath: task.savedPath,
        mimeType: task.mimeType,
      })
      return res.ok
    } catch {
      return false
    }
  }

  function clearHistory() {
    tasks.value = tasks.value.filter(
      (t) => t.status === 'transferring' || t.status === 'queued',
    )
  }

  return {
    tasks,
    runningTasks,
    runningCount,
    hasRunningTasks,
    completedTasks,
    totalRunningProgress,
    init,
    pickAndSendFiles,
    sendLocalPaths,
    enqueueSendFiles,
    cancelTask,
    retryTask,
    openReceivedFile,
    clearHistory,
  }
})
