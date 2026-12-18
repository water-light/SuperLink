<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import {
  kButton,
  kList,
  kListItem,
  kNavbar,
  kNavbarBackLink,
  kPage,
  kToggle,
} from 'konsta/vue'
import {
  ArrowLeftRight,
  Cpu,
  Globe,
  Play,
  Radar,
  Radio,
  Shield,
  Square,
  Terminal,
  Zap,
} from 'lucide-vue-next'
import { safeBack } from '@/router'
import { Sharelib, type MDNSDevicePayload } from '@/plugins/sharelib'
import { useDeviceStore } from '@/stores/device'
import { useUiStore } from '@/stores/ui'

defineOptions({ name: 'AboutView' })

const deviceStore = useDeviceStore()
const uiStore = useUiStore()
const runtimePlatform = Capacitor.getPlatform()

const navbarColors = {
  bgIos: 'bg-transparent',
  bgMaterial: 'bg-transparent',
}

const testing = ref(false)
const testLogs = ref<string[]>([])
const listeners: PluginListenerHandle[] = []

// mDNS 联调测试状态
const mdnsBusy = ref(false)
const mdnsScanning = ref(false)
const mdnsIncludeSelf = ref(true)
const mdnsAdvertising = ref(false)
const mdnsDiscovering = ref(false)
const mdnsLocalIp = ref(deviceStore.localDevice.ip)
const mdnsDevices = ref<MDNSDevicePayload[]>([])
const mdnsLogs = ref<string[]>([])
const mdnsListeners: PluginListenerHandle[] = []

function appendMdnsLog(line: string) {
  const time = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  mdnsLogs.value.unshift(`[${time}] ${line}`)
  if (mdnsLogs.value.length > 30) {
    mdnsLogs.value.length = 30
  }
}

function upsertTestDevice(dev: MDNSDevicePayload) {
  if (!dev?.id) return
  const idx = mdnsDevices.value.findIndex((d) => d.id === dev.id)
  if (idx >= 0) {
    mdnsDevices.value[idx] = dev
  } else {
    mdnsDevices.value.unshift(dev)
  }
}

async function ensureMdnsListeners() {
  if (mdnsListeners.length > 0) return
  mdnsListeners.push(
    await Sharelib.addListener('mdnsDeviceFound', (dev) => {
      upsertTestDevice(dev)
      appendMdnsLog(`Found: ${dev.name} (${dev.ip}:${dev.port}) [${dev.platform}]`)
    }),
    await Sharelib.addListener('mdnsDeviceLost', (ev) => {
      mdnsDevices.value = mdnsDevices.value.filter((d) => d.id !== ev.id)
      appendMdnsLog(`Lost: ${ev.id}`)
    }),
    await Sharelib.addListener('mdnsError', (ev) => {
      appendMdnsLog(`Error (${ev.code}): ${ev.error}`)
    }),
  )
}

function buildTestMdnsConfig() {
  const dev = deviceStore.localDevice
  return {
    deviceId: dev.id,
    deviceName: dev.name,
    platform: dev.platform,
    deviceType: dev.deviceType,
    fingerprint: dev.fingerprint,
    protocol: 'QUIC',
    port: dev.port,
    includeSelf: mdnsIncludeSelf.value,
  }
}

async function startMdnsTest() {
  if (!Capacitor.isNativePlatform()) {
    appendMdnsLog('当前为 Web 浏览器环境，请在 Android 真机/模拟器中测试原生 mDNS')
    uiStore.showToast('请在 Android 端测试 mDNS 发现')
    return
  }

  mdnsBusy.value = true
  try {
    await ensureMdnsListeners()
    const status = await Sharelib.mdnsStart({
      ...buildTestMdnsConfig(),
      advertise: true,
      discover: true,
    })
    mdnsLocalIp.value = status.localIp || mdnsLocalIp.value
    mdnsAdvertising.value = status.advertising
    mdnsDiscovering.value = status.discovering
    appendMdnsLog(
      `mdnsStart() => ip=${status.localIp}, adv=${status.advertising}, disc=${status.discovering}, self=${mdnsIncludeSelf.value}`,
    )
    uiStore.showToast('mDNS 广播与监听已启动')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    appendMdnsLog(`mdnsStart 失败: ${message}`)
    uiStore.showToast('mDNS 启动失败')
  } finally {
    mdnsBusy.value = false
  }
}

async function stopMdnsTest() {
  if (!Capacitor.isNativePlatform()) return
  mdnsBusy.value = true
  try {
    const status = await Sharelib.mdnsStop({ stopAdvertise: true, stopDiscover: true })
    mdnsAdvertising.value = status.advertising
    mdnsDiscovering.value = status.discovering
    appendMdnsLog('mdnsStop() => 已停止广播与监听并释放 MulticastLock')
    uiStore.showToast('mDNS 已停止')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    appendMdnsLog(`mdnsStop 失败: ${message}`)
  } finally {
    mdnsBusy.value = false
  }
}

async function runMdnsScanTest() {
  if (!Capacitor.isNativePlatform()) {
    appendMdnsLog('当前为 Web 浏览器环境，请在 Android 真机/模拟器中测试原生 mDNS 扫描')
    uiStore.showToast('请在 Android 端测试 mDNS 扫描')
    return
  }

  mdnsScanning.value = true
  try {
    await ensureMdnsListeners()
    appendMdnsLog('开始 2.5s mDNS 局域网扫描…')
    const res = await Sharelib.mdnsScan({
      ...buildTestMdnsConfig(),
      timeoutMs: 2500,
    })
    mdnsLocalIp.value = res.localIp || mdnsLocalIp.value
    mdnsDevices.value = [...(res.devices || [])]
    appendMdnsLog(`mdnsScan() 完成 => 共发现 ${res.count} 台设备 (本机 IP: ${res.localIp})`)
    uiStore.showToast(`mDNS 扫描完成，发现 ${res.count} 台设备`)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    appendMdnsLog(`mdnsScan 失败: ${message}`)
    uiStore.showToast('mDNS 扫描失败')
  } finally {
    mdnsScanning.value = false
  }
}

async function runSharelibTest() {
  if (!Capacitor.isNativePlatform()) {
    testLogs.value = ['当前为 Web 浏览器环境，请在 Android 真机/模拟器中测试 sharelib.aar 调用']
    uiStore.showToast('请在 Android 端测试原生 AAR 调用')
    return
  }

  testing.value = true
  testLogs.value = []

  try {
    if (listeners.length === 0) {
      listeners.push(
        await Sharelib.addListener('message', (e) => {
          testLogs.value.push(`[Event:onMessage] ${e.message}`)
        }),
        await Sharelib.addListener('error', (e) => {
          testLogs.value.push(`[Event:onError] (${e.code}) ${e.error}`)
        }),
      )
    }

    const ver = await Sharelib.getVersion()
    testLogs.value.push(`version() => ${ver.version}`)

    const greetRes = await Sharelib.greet({ name: deviceStore.localDevice.name })
    testLogs.value.push(`greet() => ${greetRes.message}`)

    const endpoint = `${deviceStore.localDevice.ip}:${deviceStore.localDevice.port}`
    const clientRes = await Sharelib.connectClient({ endpoint })
    testLogs.value.push(`newClient() => ${clientRes.endpoint}`)

    const echoRes = await Sharelib.echo({ text: 'Hello from SuperLink Vue!', endpoint })
    testLogs.value.push(`echo() => "${echoRes.echoed}" (${echoRes.byteLength} bytes)`)

    uiStore.showToast('sharelib.aar 调用成功')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    testLogs.value.push(`调用失败: ${message}`)
    uiStore.showToast('sharelib 调用失败')
  } finally {
    testing.value = false
  }
}

onUnmounted(() => {
  for (const handle of listeners) {
    void handle.remove()
  }
  listeners.length = 0
  for (const handle of mdnsListeners) {
    void handle.remove()
  }
  mdnsListeners.length = 0
})
</script>

<template>
  <k-page class="sl-page">
    <k-navbar
      title="关于 SuperLink"
      :outline="false"
      :colors="navbarColors"
      bg-class="bg-[#f4f6fb]/80 dark:bg-[#0b0d12]/80 backdrop-blur-xl"
    >
      <template #left>
        <k-navbar-back-link text="返回" @click="safeBack('/settings')" />
      </template>
    </k-navbar>

    <div class="pb-8 pt-2">
      <div class="mx-4 mt-2 mb-5 p-6 sl-card-glass text-center">
        <div
          class="w-16 h-16 mx-auto rounded-3xl bg-gradient-to-br from-primary to-indigo-500 text-white flex items-center justify-center mb-3.5 shadow-lg"
        >
          <ArrowLeftRight class="w-8 h-8" />
        </div>
        <h2 class="text-xl font-bold text-black/90 dark:text-white/95">SuperLink</h2>
        <div
          class="inline-flex items-center mt-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-primary/15 text-primary"
        >
          v0.1.0 · QUIC 局域网直连
        </div>
        <p class="mt-2.5 text-xs leading-relaxed text-black/55 dark:text-white/55 max-w-xs mx-auto">
          基于 Capacitor + Vite + Vue 3 + Konsta UI 构建的跨平台高速互传应用
        </p>
      </div>

      <div class="sl-section-label mb-1">运行环境与节点信息</div>
      <k-list strong inset dividers margin="my-2" class="!rounded-2xl overflow-hidden shadow-sm">
        <k-list-item title="运行平台" :after="runtimePlatform">
          <template #media>
            <div class="w-8 h-8 rounded-xl bg-sky-500/15 text-sky-500 flex items-center justify-center">
              <Cpu class="w-4 h-4" />
            </div>
          </template>
        </k-list-item>
        <k-list-item title="传输协议" after="QUIC / mDNS">
          <template #media>
            <div class="w-8 h-8 rounded-xl bg-emerald-500/15 text-emerald-500 flex items-center justify-center">
              <Zap class="w-4 h-4" />
            </div>
          </template>
        </k-list-item>
        <k-list-item title="本机监听端口" :after="String(deviceStore.localDevice.port)">
          <template #media>
            <div class="w-8 h-8 rounded-xl bg-indigo-500/15 text-indigo-500 flex items-center justify-center">
              <Globe class="w-4 h-4" />
            </div>
          </template>
        </k-list-item>
        <k-list-item title="本机安全校验码" :after="deviceStore.localDevice.fingerprint">
          <template #media>
            <div class="w-8 h-8 rounded-xl bg-primary/15 text-primary flex items-center justify-center">
              <Shield class="w-4 h-4" />
            </div>
          </template>
        </k-list-item>
      </k-list>

      <!-- GoMobile sharelib.aar 基础联调测试卡 -->
      <div class="sl-section-label mt-5 mb-2">原生 GoMobile 核心库（sharelib.aar）</div>
      <div class="mx-4 p-4 sl-card">
        <div class="flex items-center justify-between">
          <div class="flex items-center min-w-0 pr-3">
            <div
              class="w-9 h-9 rounded-xl bg-indigo-500/15 text-indigo-500 flex items-center justify-center shrink-0"
            >
              <Terminal class="w-4 h-4" />
            </div>
            <div class="ml-3 min-w-0">
              <div class="text-sm font-semibold text-black/90 dark:text-white/95">
                sharelib.aar 基础调用测试
              </div>
              <div class="text-xs text-black/55 dark:text-white/55 truncate">
                依次测试 version / greet / newClient / echo
              </div>
            </div>
          </div>

          <k-button
            small
            rounded
            inline
            :disabled="testing"
            class="shrink-0"
            @click="runSharelibTest"
          >
            <Play class="w-3.5 h-3.5 mr-1" />
            <span>{{ testing ? '测试中' : '运行测试' }}</span>
          </k-button>
        </div>

        <div
          v-if="testLogs.length > 0"
          class="mt-3 p-3 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] text-xs font-mono text-black/80 dark:text-white/85 space-y-1 break-all"
        >
          <div v-for="(line, idx) in testLogs" :key="idx">{{ line }}</div>
        </div>
      </div>

      <!-- 局域网 mDNS 设备发现联调测试卡 -->
      <div class="sl-section-label mt-5 mb-2">局域网 mDNS 设备发现测试（_superlink._udp）</div>
      <div class="mx-4 p-4 sl-card space-y-3">
        <div class="flex items-center justify-between">
          <div class="flex items-center min-w-0 pr-3">
            <div
              class="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-500 flex items-center justify-center shrink-0"
            >
              <Radar class="w-4 h-4" />
            </div>
            <div class="ml-3 min-w-0">
              <div class="text-sm font-semibold text-black/90 dark:text-white/95">
                mDNS 广播与局域网搜索
              </div>
              <div class="text-xs text-black/55 dark:text-white/55 truncate">
                224.0.0.251:5353 · 本机 IP: {{ mdnsLocalIp }}
              </div>
            </div>
          </div>

          <span
            class="px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0"
            :class="
              mdnsAdvertising || mdnsDiscovering
                ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                : 'bg-black/[0.06] dark:bg-white/[0.08] text-black/55 dark:text-white/55'
            "
          >
            {{ mdnsAdvertising || mdnsDiscovering ? '运行中' : '未启动' }}
          </span>
        </div>

        <!-- 单机自测开关 -->
        <div
          class="flex items-center justify-between px-3 py-2 rounded-2xl bg-black/[0.03] dark:bg-white/[0.04]"
        >
          <div class="pr-3">
            <div class="text-xs font-medium text-black/85 dark:text-white/90">
              包含本机（单机自测模式）
            </div>
            <div class="text-[11px] text-black/50 dark:text-white/50">
              开启后单台手机也能发现自己的 mDNS 广播，便于验证收发链路
            </div>
          </div>
          <k-toggle
            :checked="mdnsIncludeSelf"
            @change="mdnsIncludeSelf = !mdnsIncludeSelf"
          />
        </div>

        <!-- 操作按钮组 -->
        <div class="flex items-center space-x-2">
          <k-button
            small
            rounded
            :disabled="mdnsBusy"
            @click="startMdnsTest"
          >
            <Radio class="w-3.5 h-3.5 mr-1" />
            <span>启动广播</span>
          </k-button>

          <k-button
            small
            rounded
            tonal
            :disabled="mdnsScanning"
            @click="runMdnsScanTest"
          >
            <Radar class="w-3.5 h-3.5 mr-1" />
            <span>{{ mdnsScanning ? '扫描中…' : '扫描 2.5s' }}</span>
          </k-button>

          <k-button
            small
            rounded
            outline
            :disabled="mdnsBusy"
            @click="stopMdnsTest"
          >
            <Square class="w-3 h-3 mr-1" />
            <span>停止</span>
          </k-button>
        </div>

        <!-- 发现的设备列表 -->
        <div v-if="mdnsDevices.length > 0" class="space-y-2 pt-1">
          <div class="text-xs font-medium text-black/60 dark:text-white/60">
            已发现设备（{{ mdnsDevices.length }} 台）
          </div>
          <div
            v-for="dev in mdnsDevices"
            :key="dev.id"
            class="p-2.5 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] flex items-center justify-between"
          >
            <div class="min-w-0 pr-2">
              <div class="text-xs font-semibold text-black/90 dark:text-white/95 truncate">
                {{ dev.name }}
                <span class="font-normal text-black/50 dark:text-white/50">
                  ({{ dev.platform }})
                </span>
              </div>
              <div class="text-[11px] font-mono text-black/60 dark:text-white/60 truncate">
                {{ dev.ip }}:{{ dev.port }} · {{ dev.protocol }}
                <span v-if="dev.fingerprint"> · {{ dev.fingerprint }}</span>
              </div>
            </div>
            <span class="sl-mono-pill shrink-0">TTL {{ dev.ttl }}s</span>
          </div>
        </div>

        <!-- 日志输出 -->
        <div
          v-if="mdnsLogs.length > 0"
          class="p-3 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] text-[11px] font-mono text-black/80 dark:text-white/85 space-y-1 break-all max-h-48 overflow-y-auto"
        >
          <div v-for="(line, idx) in mdnsLogs" :key="idx">{{ line }}</div>
        </div>
      </div>
    </div>
  </k-page>
</template>
