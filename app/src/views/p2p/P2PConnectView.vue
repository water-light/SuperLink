<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import { kNavbar, kNavbarBackLink, kPage } from 'konsta/vue'
import QRCode from 'qrcode'
import jsQR from 'jsqr'
import {
  ArrowRight,
  Camera,
  CheckCircle2,
  ClipboardPaste,
  Copy,
  Globe,
  Loader2,
  MessageSquare,
  Network,
  QrCode,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
} from 'lucide-vue-next'
import {
  Sharelib,
  type P2PConnectResult,
  type P2PGatherResult,
  type P2PTicket,
} from '@/plugins/sharelib'
import { useDeviceStore } from '@/stores/device'
import { useUiStore } from '@/stores/ui'
import type { PeerDevice } from '@/types/superlink'

defineOptions({ name: 'P2PConnectView' })

const router = useRouter()
const deviceStore = useDeviceStore()
const uiStore = useUiStore()

const navbarColors = {
  bgIos: 'bg-transparent',
  bgMaterial: 'bg-transparent',
}

const activeMode = ref<'mine' | 'connect'>('mine')

// Tab 1: My QR & SL1 ticket
const gathering = ref(false)
const gatherResult = ref<P2PGatherResult | null>(null)
const gatherError = ref('')
const qrDataUrl = ref('')
const showCandidates = ref(false)

// Tab 2: Scan / Paste & Connect
const qrFileInputRef = ref<HTMLInputElement | null>(null)
const decodingQr = ref(false)
const remoteInput = ref('')
const parsedRemote = ref<P2PTicket | null>(null)
const parseError = ref('')
const connecting = ref(false)
const punching = ref(false)
const punchCountdown = ref(0)
let punchTimer: ReturnType<typeof setInterval> | null = null
const connectError = ref('')
const connectedState = ref<{ result: P2PConnectResult; peer: PeerDevice } | null>(null)

function clearPunchTimer() {
  if (punchTimer) {
    clearInterval(punchTimer)
    punchTimer = null
  }
  punchCountdown.value = 0
}

async function cancelPunch() {
  clearPunchTimer()
  if (Capacitor.isNativePlatform()) {
    try {
      await Sharelib.p2pCancelPunch()
    } catch {
      // ignore
    }
  }
}

const natBadge = computed(() => {
  const nat = (gatherResult.value?.natType || '').toLowerCase()
  switch (nat) {
    case 'open':
      return { label: '公网直通', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' }
    case 'cone':
      return { label: '锥形 NAT (可打洞)', cls: 'bg-blue-500/15 text-blue-600 dark:text-blue-400' }
    case 'upnp':
      return { label: 'UPnP 已映射', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' }
    case 'ipv6':
      return { label: 'IPv6 公网可达', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' }
    case 'symmetric':
      return { label: '对称 NAT', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400' }
    default:
      return { label: '局域网 / 探测中', cls: 'bg-black/[0.06] dark:bg-white/10 text-black/60 dark:text-white/60' }
  }
})

function candidateLabel(t: string): string {
  switch (t) {
    case 'lan':
      return '局域网'
    case 'ipv6':
      return 'IPv6 公网'
    case 'upnp':
      return 'UPnP'
    case 'stun':
      return 'STUN 公网'
    case 'punch':
      return 'UDP 打洞'
    default:
      return t.toUpperCase()
  }
}

function candidateClass(t: string): string {
  switch (t) {
    case 'ipv6':
    case 'upnp':
      return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
    case 'stun':
      return 'bg-sky-500/15 text-sky-600 dark:text-sky-400'
    case 'punch':
      return 'bg-violet-500/15 text-violet-600 dark:text-violet-400'
    default:
      return 'bg-black/[0.06] dark:bg-white/10 text-black/60 dark:text-white/65'
  }
}

function platformLabel(pf?: string): string {
  switch ((pf || '').toLowerCase()) {
    case 'ios':
      return 'iPhone'
    case 'android':
      return 'Android'
    case 'windows':
      return 'Windows'
    case 'macos':
    case 'darwin':
      return 'macOS'
    default:
      return pf || 'SuperLink'
  }
}

async function gatherMyTicket() {
  if (gathering.value) return
  if (!Capacitor.isNativePlatform()) {
    gatherError.value = '请在 Android / iOS 真机运行原生 P2P 探测'
    return
  }
  gathering.value = true
  gatherError.value = ''
  try {
    const local = deviceStore.localDevice
    const res = await Sharelib.p2pGatherTicket({
      deviceId: local.id,
      deviceName: local.name,
      platform: local.platform,
      timeoutMs: 3600,
    })
    gatherResult.value = res
    if (res.token) {
      qrDataUrl.value = await QRCode.toDataURL(res.token, {
        width: 320,
        margin: 3,
        errorCorrectionLevel: 'L',
        color: {
          dark: '#000000',
          light: '#ffffff',
        },
      })
    }
  } catch (err) {
    gatherError.value = err instanceof Error ? err.message : String(err)
  } finally {
    gathering.value = false
  }
}

async function copyMyToken(withHint = false) {
  const token = gatherResult.value?.token
  if (!token) return
  const text = withHint
    ? `【SuperLink P2P 直连口令】来自 ${deviceStore.localDevice.name}，复制整段打开 SuperLink 即可加密直连：\n${token}`
    : token
  try {
    if (Capacitor.isNativePlatform()) {
      await Sharelib.setSystemClipboard({ text })
    } else {
      await navigator.clipboard.writeText(text)
    }
    uiStore.showToast(withHint ? '已复制分享文案，可发至微信/QQ' : '已复制 SL1 连接口令')
  } catch {
    uiStore.showToast('复制失败，请长按手动复制')
  }
}

let parseTimer: ReturnType<typeof setTimeout> | null = null
watch(remoteInput, (val) => {
  connectError.value = ''
  if (parseTimer) clearTimeout(parseTimer)
  const trimmed = val.trim()
  if (!trimmed) {
    parsedRemote.value = null
    parseError.value = ''
    return
  }
  parseTimer = setTimeout(async () => {
    if (!Capacitor.isNativePlatform()) return
    try {
      const ticket = await Sharelib.p2pParseTicket({ token: trimmed })
      parsedRemote.value = ticket
      parseError.value = ''
    } catch (err) {
      parsedRemote.value = null
      parseError.value = err instanceof Error ? err.message : '连接口令格式无效'
    }
  }, 180)
})

async function pasteClipboard() {
  try {
    let text = ''
    if (Capacitor.isNativePlatform()) {
      const res = await Sharelib.getSystemClipboard()
      text = res.text || ''
    } else {
      text = await navigator.clipboard.readText()
    }
    if (!text.trim()) {
      uiStore.showToast('剪贴板暂无文字')
      return
    }
    remoteInput.value = text.trim()
    uiStore.showToast('已粘贴连接口令')
  } catch {
    uiStore.showToast('无法读取剪贴板，请长按输入框手动粘贴')
  }
}

async function triggerQrScan() {
  if (decodingQr.value) return
  if (Capacitor.isNativePlatform()) {
    decodingQr.value = true
    try {
      const res = await Sharelib.scanQrCode()
      if (res.cancelled || !res.text?.trim()) {
        return
      }
      const scanned = res.text.trim()
      activeMode.value = 'connect'
      remoteInput.value = scanned
      try {
        const ticket = await Sharelib.p2pParseTicket({ token: scanned })
        parsedRemote.value = ticket
        parseError.value = ''
        uiStore.showToast(`已识别 ${ticket.name}，正在发起直连…`)
        void handleConnect('connect')
      } catch (err) {
        parsedRemote.value = null
        parseError.value = err instanceof Error ? err.message : '二维码不是有效的 SuperLink 口令'
      }
    } catch (err) {
      uiStore.showToast(`扫码失败: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      decodingQr.value = false
    }
    return
  }
  // Web 浏览器调试兜底：使用图片文件解码
  qrFileInputRef.value?.click()
}

async function handleQrImageSelected(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return

  decodingQr.value = true
  try {
    const imgUrl = URL.createObjectURL(file)
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image()
        el.onload = () => resolve(el)
        el.onerror = () => reject(new Error('图片读取失败'))
        el.src = imgUrl
      })

      // Scale down huge camera images to max 1200px for instant & accurate jsQR decoding
      const maxDim = 1200
      let w = img.naturalWidth || img.width
      let h = img.naturalHeight || img.height
      if (w > maxDim || h > maxDim) {
        const scale = maxDim / Math.max(w, h)
        w = Math.round(w * scale)
        h = Math.round(h * scale)
      }

      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) throw new Error('Canvas 不可用')
      ctx.drawImage(img, 0, 0, w, h)
      const imageData = ctx.getImageData(0, 0, w, h)
      const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
        inversionAttempts: 'attemptBoth',
      })
      if (!decoded?.data) {
        uiStore.showToast('未识别到二维码，请对准二维码重拍或选择更清晰图片')
        return
      }
      remoteInput.value = decoded.data.trim()
      uiStore.showToast('二维码识别成功！')
    } finally {
      URL.revokeObjectURL(imgUrl)
    }
  } catch (err) {
    uiStore.showToast(err instanceof Error ? err.message : '二维码识别失败')
  } finally {
    decodingQr.value = false
  }
}

async function handleConnect(mode: 'connect' | 'punch') {
  const raw = remoteInput.value.trim()
  if (!raw || connecting.value || punching.value) return
  if (!Capacitor.isNativePlatform()) {
    uiStore.showToast('请在真机端发起 P2P 直连')
    return
  }

  connectError.value = ''
  if (mode === 'punch') {
    punching.value = true
    clearPunchTimer()
    punchCountdown.value = 25
    punchTimer = setInterval(() => {
      if (punchCountdown.value > 1) punchCountdown.value--
    }, 1000)
  } else {
    connecting.value = true
  }

  try {
    const res =
      mode === 'punch'
        ? await Sharelib.p2pPunch({ remoteToken: raw, durationMs: 25000 })
        : await Sharelib.p2pConnect({ remoteToken: raw, timeoutMs: 6500 })

    const peer = deviceStore.addP2PPeer(res)
    connectedState.value = { result: res, peer }
    uiStore.showToast(`直连成功：${peer.name} (${res.rttMs}ms)`)
  } catch (err) {
    connectError.value = err instanceof Error ? err.message : String(err)
  } finally {
    clearPunchTimer()
    connecting.value = false
    punching.value = false
  }
}

function goChatWithPeer(peer: PeerDevice) {
  router.push(`/chat/${encodeURIComponent(peer.id)}`)
}

onMounted(() => {
  void gatherMyTicket()
})

onUnmounted(() => {
  if (parseTimer) clearTimeout(parseTimer)
  clearPunchTimer()
  if (Capacitor.isNativePlatform()) {
    void Sharelib.p2pCancelPunch().catch(() => {})
    void Sharelib.p2pStopKeepalive().catch(() => {})
  }
})
</script>

<template>
  <k-page class="sl-page">
    <k-navbar
      title="远程 P2P 直连"
      subtitle="STUN · UPnP · IPv6 · TLS 1.3"
      :outline="false"
      :colors="navbarColors"
      bg-class="bg-[#f4f6fb]/85 dark:bg-[#0b0d12]/85 backdrop-blur-xl"
    >
      <template #left>
        <k-navbar-back-link text="返回" @click="router.back()" />
      </template>
      <template #right>
        <div class="flex items-center space-x-2 pr-1">
          <button
            type="button"
            aria-label="扫一扫二维码"
            class="sl-navbar-btn"
            :disabled="decodingQr"
            @click="triggerQrScan"
          >
            <Camera class="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="重新探测网络"
            class="sl-navbar-btn"
            :disabled="gathering"
            @click="gatherMyTicket"
          >
            <RefreshCw class="w-4 h-4" :class="gathering ? 'animate-spin' : ''" />
          </button>
        </div>
      </template>
    </k-navbar>

    <div
      class="px-4 pt-3 space-y-4"
      style="padding-bottom: calc(36px + env(safe-area-inset-bottom, 0px))"
    >
      <!-- 顶部分段切换器 -->
      <div class="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-black/[0.05] dark:bg-white/[0.07]">
        <button
          type="button"
          class="flex items-center justify-center py-2.5 px-2 rounded-xl text-[13px] font-semibold transition-all whitespace-nowrap"
          :class="
            activeMode === 'mine'
              ? 'bg-white dark:bg-[#22242c] text-primary shadow-sm'
              : 'text-black/60 dark:text-white/60'
          "
          @click="activeMode = 'mine'"
        >
          <QrCode class="w-4 h-4 mr-1.5 shrink-0" />
          <span>我的二维码 / 口令</span>
        </button>
        <button
          type="button"
          class="flex items-center justify-center py-2.5 px-2 rounded-xl text-[13px] font-semibold transition-all whitespace-nowrap"
          :class="
            activeMode === 'connect'
              ? 'bg-white dark:bg-[#22242c] text-primary shadow-sm'
              : 'text-black/60 dark:text-white/60'
          "
          @click="activeMode = 'connect'"
        >
          <Globe class="w-4 h-4 mr-1.5 shrink-0" />
          <span>扫码 / 粘贴连接</span>
        </button>
      </div>

      <!-- 模式 1：我的二维码与连接口令 -->
      <div v-if="activeMode === 'mine'" class="space-y-3.5">
        <div class="sl-card p-4">
          <div class="flex items-center justify-between space-x-2">
            <div class="flex items-center text-xs font-semibold text-emerald-600 dark:text-emerald-400 min-w-0">
              <ShieldCheck class="w-4 h-4 mr-1.5 shrink-0" />
              <span class="truncate">零中转 · TLS 1.3 证书钉扎</span>
            </div>
            <span
              v-if="gatherResult?.keepaliveActive"
              class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 shrink-0"
            >
              <span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse mr-1.5" />
              <span>保活中</span>
            </span>
          </div>

          <!-- 网络探测状态徽章 -->
          <div class="mt-3 flex flex-wrap -mb-1.5">
            <span
              class="inline-flex items-center px-2.5 py-1 rounded-lg text-[11px] font-semibold mr-1.5 mb-1.5"
              :class="natBadge.cls"
            >
              <Network class="w-3 h-3 mr-1 shrink-0" />
              <span>{{ natBadge.label }}</span>
            </span>
            <span
              v-if="gatherResult?.hasIpv6"
              class="px-2 py-1 rounded-lg text-[11px] font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 mr-1.5 mb-1.5"
            >
              IPv6 ✓
            </span>
            <span
              v-if="gatherResult?.hasUpnp"
              class="px-2 py-1 rounded-lg text-[11px] font-semibold bg-teal-500/15 text-teal-600 dark:text-teal-400 mr-1.5 mb-1.5"
            >
              UPnP ✓
            </span>
            <span
              v-if="gatherResult?.hasStun"
              class="px-2 py-1 rounded-lg text-[11px] font-semibold bg-sky-500/15 text-sky-600 dark:text-sky-400 mr-1.5 mb-1.5"
            >
              STUN ✓
            </span>
          </div>

          <!-- 二维码展示 -->
          <div class="mt-4 flex flex-col items-center justify-center rounded-2xl bg-black/[0.03] dark:bg-white/[0.04] py-5 px-4">
            <div
              v-if="gathering && !qrDataUrl"
              class="w-[210px] h-[210px] flex flex-col items-center justify-center text-black/45 dark:text-white/45"
            >
              <Loader2 class="w-7 h-7 animate-spin text-primary" />
              <span class="mt-2 text-xs">正在探测 IPv6 / UPnP / STUN…</span>
            </div>
            <div
              v-else-if="gatherError && !qrDataUrl"
              class="w-[210px] h-[210px] flex items-center justify-center text-center text-xs text-red-500 px-3"
            >
              {{ gatherError }}
            </div>
            <div
              v-else-if="qrDataUrl"
              class="p-2.5 rounded-2xl bg-white shadow-sm ring-1 ring-black/5"
            >
              <img
                :src="qrDataUrl"
                alt="SuperLink P2P QR"
                class="w-[220px] h-[220px] rounded-md"
                style="image-rendering: pixelated"
              />
            </div>

            <div v-if="gatherResult" class="mt-3 text-center">
              <div class="text-[13px] font-bold text-black/90 dark:text-white/95">
                {{ gatherResult.ticket.name }} · UDP :{{ gatherResult.localPort }}
              </div>
              <div class="mt-0.5 text-[11px] font-mono text-black/45 dark:text-white/45">
                指纹 {{ gatherResult.ticket.fp.slice(0, 14).toUpperCase() }}…
              </div>
            </div>
          </div>

          <!-- 候选链路折叠区 -->
          <div v-if="gatherResult?.ticket?.c?.length" class="mt-3">
            <button
              type="button"
              class="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-black/[0.035] dark:bg-white/[0.05] text-[11px] text-black/60 dark:text-white/60"
              @click="showCandidates = !showCandidates"
            >
              <span class="truncate pr-2">已打包 {{ gatherResult.ticket.c.length }} 条候选链路（{{ gatherResult.elapsedMs }}ms）</span>
              <span class="text-primary font-semibold shrink-0">{{ showCandidates ? '收起' : '详情' }}</span>
            </button>
            <div v-if="showCandidates" class="mt-2 space-y-1.5 px-1">
              <div
                v-for="c in gatherResult.ticket.c"
                :key="c.a"
                class="flex items-center justify-between space-x-2 text-[11px]"
              >
                <span class="px-1.5 py-0.5 rounded font-semibold shrink-0" :class="candidateClass(c.t)">
                  {{ candidateLabel(c.t) }}
                </span>
                <span class="font-mono text-black/60 dark:text-white/60 truncate">{{ c.a }}</span>
              </div>
            </div>
          </div>

          <!-- 复制按钮 -->
          <div class="mt-4 grid grid-cols-2 gap-2.5">
            <button
              type="button"
              class="flex items-center justify-center py-2.5 px-2 rounded-xl bg-primary text-white text-[13px] font-semibold active:scale-[0.98] transition-transform disabled:opacity-40 whitespace-nowrap"
              :disabled="!gatherResult?.token"
              @click="copyMyToken(false)"
            >
              <Copy class="w-4 h-4 mr-1.5 shrink-0" />
              <span>复制连接口令</span>
            </button>
            <button
              type="button"
              class="flex items-center justify-center py-2.5 px-2 rounded-xl bg-black/[0.05] dark:bg-white/[0.08] text-black/80 dark:text-white/90 text-[13px] font-semibold active:scale-[0.98] transition-transform disabled:opacity-40 whitespace-nowrap"
              :disabled="!gatherResult?.token"
              @click="copyMyToken(true)"
            >
              <Send class="w-4 h-4 mr-1.5 shrink-0" />
              <span>复制分享文案</span>
            </button>
          </div>
        </div>

        <div class="sl-card p-3.5 text-xs text-black/55 dark:text-white/55 leading-relaxed">
          把上方二维码给对方扫码，或点「复制分享文案」发到微信/QQ。对方打开 SuperLink 粘贴后即可一键端到端加密直连。
        </div>
      </div>

      <!-- 模式 2：扫码 / 粘贴直连 -->
      <div v-else class="space-y-3.5">
        <input
          ref="qrFileInputRef"
          type="file"
          accept="image/*"
          class="hidden"
          @change="handleQrImageSelected"
        />

        <div class="sl-card p-4 space-y-3">
          <div class="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              class="flex items-center justify-center py-2.5 px-2 rounded-xl bg-primary text-white text-[13px] font-semibold active:scale-[0.98] transition-transform shadow-sm whitespace-nowrap"
              :disabled="decodingQr"
              @click="triggerQrScan"
            >
              <Loader2 v-if="decodingQr" class="w-4 h-4 mr-1.5 animate-spin shrink-0" />
              <Camera v-else class="w-4 h-4 mr-1.5 shrink-0" />
              <span>{{ decodingQr ? '扫码中…' : '扫一扫 / 相册' }}</span>
            </button>
            <button
              type="button"
              class="flex items-center justify-center py-2.5 px-2 rounded-xl bg-black/[0.05] dark:bg-white/[0.08] text-black/80 dark:text-white/90 text-[13px] font-semibold active:scale-[0.98] transition-transform whitespace-nowrap"
              @click="pasteClipboard"
            >
              <ClipboardPaste class="w-4 h-4 mr-1.5 shrink-0" />
              <span>粘贴剪贴板</span>
            </button>
          </div>

          <textarea
            v-model="remoteInput"
            rows="4"
            placeholder="粘贴对方发来的 SL2:... 或 SL1:... 口令（支持整段微信分享文案自动提取）"
            class="w-full rounded-xl bg-black/[0.04] dark:bg-white/[0.06] px-3 py-2.5 text-xs font-mono text-black/90 dark:text-white/90 placeholder:text-black/35 dark:placeholder:text-white/35 outline-none focus:ring-2 focus:ring-primary/30 resize-none"
          />

          <div v-if="parseError" class="text-xs font-medium text-red-500">
            {{ parseError }}
          </div>

          <!-- 对方节点信息预览 -->
          <div
            v-if="parsedRemote"
            class="rounded-xl bg-primary/[0.07] border border-primary/20 p-3 space-y-2"
          >
            <div class="flex items-center justify-between space-x-2">
              <span class="text-sm font-bold text-black/90 dark:text-white/95 truncate">
                {{ parsedRemote.name }}
              </span>
              <span class="px-2 py-0.5 rounded-md bg-white/80 dark:bg-black/30 text-[11px] font-semibold text-black/65 dark:text-white/75 shrink-0">
                {{ platformLabel(parsedRemote.pf) }}
              </span>
            </div>
            <div class="text-[11px] font-mono text-black/50 dark:text-white/50">
              指纹 {{ parsedRemote.fp.slice(0, 14).toUpperCase() }}… · NAT: {{ parsedRemote.nat }}
            </div>
            <div class="flex flex-wrap -mb-1.5">
              <span
                v-for="c in parsedRemote.c"
                :key="c.a"
                class="px-2 py-0.5 rounded text-[10px] font-semibold mr-1.5 mb-1.5"
                :class="candidateClass(c.t)"
              >
                {{ candidateLabel(c.t) }}
              </span>
            </div>
          </div>

          <!-- 连接与打洞按钮 -->
          <div class="space-y-2 pt-1">
            <button
              type="button"
              class="w-full flex items-center justify-center py-3 px-3 rounded-xl bg-primary text-white text-sm font-semibold shadow-sm active:scale-[0.985] transition-transform disabled:opacity-40"
              :disabled="!parsedRemote || connecting || punching"
              @click="handleConnect('connect')"
            >
              <Loader2 v-if="connecting" class="w-4 h-4 mr-2 animate-spin shrink-0" />
              <Sparkles v-else class="w-4 h-4 mr-2 shrink-0" />
              <span>{{ connecting ? '正在并发竞速直连…' : '一键并发竞速直连' }}</span>
            </button>

            <button
              v-if="!punching"
              type="button"
              class="w-full flex items-center justify-center py-2.5 px-3 rounded-xl bg-violet-500/15 text-violet-600 dark:text-violet-400 text-xs font-semibold active:scale-[0.985] transition-transform disabled:opacity-40"
              :disabled="!parsedRemote || connecting"
              @click="handleConnect('punch')"
            >
              <Radio class="w-4 h-4 mr-1.5 shrink-0" />
              <span>双端 NAT 穿透：发起双向 UDP 打洞 (25s)</span>
            </button>
            <button
              v-else
              type="button"
              class="w-full flex items-center justify-center py-2.5 px-3 rounded-xl bg-red-500/15 text-red-600 dark:text-red-400 text-xs font-semibold active:scale-[0.985] transition-transform"
              @click="cancelPunch"
            >
              <Loader2 class="w-4 h-4 mr-1.5 animate-spin shrink-0" />
              <span>双向打洞中（剩余 {{ punchCountdown }}s）· 点击停止</span>
            </button>
          </div>

          <!-- 失败提示 -->
          <div
            v-if="connectError"
            class="rounded-xl bg-amber-500/10 border border-amber-500/25 p-3 text-xs text-amber-800 dark:text-amber-300 space-y-1 break-words"
          >
            <div class="font-semibold">直连未成功：{{ connectError }}</div>
            <p class="opacity-85 leading-relaxed">
              若双方都在 IPv4 NAT 后，请先切到「我的二维码 / 口令」复制你的连接口令发给对方，随后双方在 10 秒内同时点击「发起双向 UDP 打洞」。
            </p>
          </div>
        </div>

        <!-- 连接成功卡片 -->
        <div
          v-if="connectedState"
          class="sl-card p-4 border border-emerald-500/30 bg-emerald-500/[0.06] space-y-3"
        >
          <div class="flex items-start space-x-3">
            <div class="w-10 h-10 rounded-xl bg-emerald-500 text-white flex items-center justify-center shrink-0">
              <CheckCircle2 class="w-5 h-5" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center flex-wrap -mb-1">
                <span class="text-sm font-bold text-black/90 dark:text-white/95 mr-2 mb-1">
                  已直连 {{ connectedState.peer.name }}
                </span>
                <span
                  class="px-1.5 py-0.5 rounded text-[10px] font-semibold mb-1"
                  :class="candidateClass(connectedState.result.candidateType)"
                >
                  {{ candidateLabel(connectedState.result.candidateType) }}
                </span>
              </div>
              <div class="mt-1 text-[11px] font-mono text-black/55 dark:text-white/55 truncate">
                {{ connectedState.result.remoteAddr }} · {{ connectedState.result.rttMs }}ms
              </div>
            </div>
          </div>

          <button
            type="button"
            class="w-full flex items-center justify-center py-2.5 px-3 rounded-xl bg-emerald-600 text-white text-sm font-semibold active:scale-[0.98] transition-transform"
            @click="goChatWithPeer(connectedState.peer)"
          >
            <MessageSquare class="w-4 h-4 mr-1.5 shrink-0" />
            <span>立即进入加密聊天</span>
            <ArrowRight class="w-4 h-4 ml-1.5 shrink-0" />
          </button>
        </div>
      </div>
    </div>
  </k-page>
</template>

