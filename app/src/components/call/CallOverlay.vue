<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  Mic,
  MicOff,
  Minimize2,
  Phone,
  PhoneOff,
  ShieldCheck,
  SwitchCamera,
  Video,
  VideoOff,
  Volume1,
  Volume2,
  Wifi,
  X,
} from 'lucide-vue-next'
import { NativeWebRTC } from '@/plugins/nativeWebrtc'
import { useBackInterceptor } from '@/composables/useBackInterceptor'
import { useCallStore } from '@/stores/call'
import type { QualityMode } from '@/utils/callAdaptive'
import DeviceIcon from '@/components/common/DeviceIcon.vue'

const callStore = useCallStore()

const remoteVideoRef = ref<HTMLVideoElement | null>(null)
const localVideoRef = ref<HTMLVideoElement | null>(null)
const localPipRef = ref<HTMLElement | null>(null)
const showQualityPanel = ref(false)
const remoteVideoHasFrame = ref(false)

const qualityOptions: Array<{ value: QualityMode; label: string }> = [
  { value: 'auto', label: '智能自适应' },
  { value: 'ultra', label: '超清' },
  { value: 'medium', label: '流畅' },
  { value: 'low', label: '省流' },
]

const isVisible = computed(() => callStore.phase !== 'idle')
const isFullScreen = computed(() => isVisible.value && !callStore.minimized)
const isVideoCall = computed(() => callStore.mediaType === 'video')
const hasRemoteVideo = computed(() => {
  if (!isVideoCall.value || callStore.remoteVideoMuted) return false
  if (callStore.usingNativeEngine) {
    return callStore.nativeHasRemoteVideo
  }
  if (!callStore.remoteStream) return false
  const tracks = callStore.remoteStream.getVideoTracks()
  if (tracks.length === 0) return false
  return tracks.some((t) => t.readyState === 'live' && (!t.muted || remoteVideoHasFrame.value))
})
const hasLocalVideo = computed(() => {
  if (!isVideoCall.value || callStore.videoMuted) return false
  if (callStore.usingNativeEngine) {
    return callStore.nativeHasLocalVideo
  }
  if (!callStore.localStream) return false
  return callStore.localStream.getVideoTracks().some((t) => t.readyState === 'live')
})
const showNativeVideoUnderlay = computed(
  () =>
    callStore.usingNativeEngine &&
    isFullScreen.value &&
    callStore.phase !== 'ended' &&
    (hasRemoteVideo.value || hasLocalVideo.value),
)

// Android hardware back minimizes active call instead of exiting app
useBackInterceptor(isFullScreen, () => {
  if (callStore.phase === 'connected' || callStore.phase === 'connecting' || callStore.phase === 'outgoing') {
    callStore.minimized = true
  }
})

function handleRemoteVideoMeta() {
  const el = remoteVideoRef.value
  if (!el) return
  el.muted = false
  el.volume = 1
  if (el.videoWidth > 0 && el.videoHeight > 0) {
    remoteVideoHasFrame.value = true
  }
  void el.play().catch(() => {})
}

function handleLocalVideoMeta() {
  const el = localVideoRef.value
  if (!el) return
  el.muted = true
  void el.play().catch(() => {})
}

async function bindStreams() {
  if (callStore.usingNativeEngine) return
  await nextTick()
  const remote = callStore.remoteStream
  const local = callStore.localStream

  if (remoteVideoRef.value) {
    remoteVideoRef.value.muted = false
    remoteVideoRef.value.volume = 1
    if (remoteVideoRef.value.srcObject !== remote) {
      remoteVideoRef.value.srcObject = remote
      if (!remote) {
        remoteVideoHasFrame.value = false
      }
    }
    if (remote) {
      if (remoteVideoRef.value.videoWidth > 0) {
        remoteVideoHasFrame.value = true
      }
      void remoteVideoRef.value.play().catch(() => {})
    }
  }

  if (localVideoRef.value) {
    localVideoRef.value.muted = true
    if (localVideoRef.value.srcObject !== local) {
      localVideoRef.value.srcObject = local
    }
    if (local) {
      void localVideoRef.value.play().catch(() => {})
    }
  }
}

watch(
  () => [
    callStore.remoteStream,
    callStore.localStream,
    callStore.phase,
    callStore.minimized,
    callStore.mediaType,
    callStore.videoMuted,
    callStore.remoteVideoMuted,
  ],
  () => {
    void bindStreams()
  },
  { immediate: true },
)

const statsSummary = computed(() => {
  const s = callStore.stats
  const parts: string[] = [s.pathLabel]
  if (s.rttMs !== null) parts.push(`${s.rttMs}ms`)
  parts.push(callStore.qualityMode === 'auto' ? `自适应·${s.qualityLabel}` : s.qualityLabel)
  return parts.join(' · ')
})

const qualityDotClass = computed(() => {
  switch (callStore.stats.qualityTier) {
    case 'ultra':
      return 'bg-emerald-400'
    case 'high':
      return 'bg-sky-400'
    case 'medium':
      return 'bg-amber-400'
    default:
      return 'bg-red-400'
  }
})

const codecSummary = computed(() => {
  const s = callStore.stats
  const list: string[] = []
  if (isVideoCall.value && s.videoCodec) {
    list.push(s.videoSvcMode ? `${s.videoCodec}·${s.videoSvcMode}` : s.videoCodec)
  }
  if (s.audioCodec) list.push(s.audioCodec)
  return list.join(' + ') || 'OPUS'
})

const protectionBadges = computed(() => {
  const s = callStore.stats
  const tags: string[] = []
  if (isVideoCall.value && s.videoSvcMode) tags.push(`SVC ${s.videoSvcMode}`)
  if (s.audioRedEnabled) tags.push('RED 冗余')
  if (s.audioFecEnabled) tags.push('Opus FEC')
  if (s.audioDtxEnabled) tags.push('DTX 省流')
  if (isVideoCall.value && s.videoFecEnabled) tags.push('视频抗丢包')
  return tags
})

const supportedCodecsHint = computed(() => {
  const caps = callStore.deviceCodecs
  const list = [...caps.videoCodecs]
  if (caps.supportsAudioRed) list.push('RED')
  return list.join(' · ')
})

async function syncNativeVideoLayout() {
  const visible = Boolean(showNativeVideoUnderlay.value)
  const showRemote = Boolean(hasRemoteVideo.value)
  const showLocal = Boolean(hasLocalVideo.value)

  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('sl-native-video-active', visible)
  }
  if (!callStore.usingNativeEngine) return

  await nextTick()
  let pipTop = 0
  let pipRight = 0
  let pipWidth = 0
  let pipHeight = 0
  if (visible && showLocal && localPipRef.value && typeof window !== 'undefined') {
    const rect = localPipRef.value.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      pipTop = Math.round(rect.top)
      pipRight = Math.max(8, Math.round(window.innerWidth - rect.right))
      pipWidth = Math.round(rect.width)
      pipHeight = Math.round(rect.height)
    }
  }

  void NativeWebRTC.setVideoLayout({
    visible,
    showRemote,
    showLocal,
    pipTop: pipTop > 0 ? pipTop : undefined,
    pipRight: pipRight > 0 ? pipRight : undefined,
    pipWidth: pipWidth > 0 ? pipWidth : undefined,
    pipHeight: pipHeight > 0 ? pipHeight : undefined,
  }).catch(() => {})
}

function handleOverlayBackdropClick() {
  if (showQualityPanel.value) {
    showQualityPanel.value = false
  }
  void bindStreams()
}

function handleWindowResize() {
  if (showNativeVideoUnderlay.value) {
    void syncNativeVideoLayout()
  }
}

watch(
  () => [
    showNativeVideoUnderlay.value,
    hasRemoteVideo.value,
    hasLocalVideo.value,
    callStore.usingNativeEngine,
    callStore.phase,
  ],
  () => {
    void syncNativeVideoLayout()
  },
  { immediate: true },
)

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', handleWindowResize)
    window.addEventListener('orientationchange', handleWindowResize)
  }
})

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', handleWindowResize)
    window.removeEventListener('orientationchange', handleWindowResize)
  }
  if (typeof document !== 'undefined') {
    document.documentElement.classList.remove('sl-native-video-active')
  }
  if (callStore.usingNativeEngine) {
    void NativeWebRTC.setVideoLayout({
      visible: false,
      showRemote: false,
      showLocal: false,
    }).catch(() => {})
  }
})

watch(
  () => callStore.phase,
  (p) => {
    if (p === 'idle' || p === 'ended') {
      showQualityPanel.value = false
      remoteVideoHasFrame.value = false
    }
  },
)
</script>

<template>
  <Teleport to="body">
    <!-- WebView 回退模式单一常驻媒体播放器（原生 libwebrtc 模式下完全由底层 GPU/AudioDevice 接管） -->
    <video
      v-if="!callStore.usingNativeEngine"
      ref="remoteVideoRef"
      autoplay
      playsinline
      webkit-playsinline
      :class="
        isFullScreen && hasRemoteVideo
          ? 'fixed inset-0 w-full h-full object-cover bg-black z-[95]'
          : 'fixed top-0 left-0 w-[2px] h-[2px] opacity-[0.001] pointer-events-none z-[1]'
      "
      @loadedmetadata="handleRemoteVideoMeta"
      @loadeddata="handleRemoteVideoMeta"
      @resize="handleRemoteVideoMeta"
    />

    <!-- 最小化悬浮通话胶囊 -->
    <button
      v-if="isVisible && callStore.minimized"
      type="button"
      class="sl-call-glass fixed right-3 z-[92] flex items-center gap-2 px-3.5 py-2 rounded-full bg-[#111827]/95 text-white shadow-2xl border border-emerald-400/35 active:scale-95 transition-transform"
      style="top: calc(14px + env(safe-area-inset-top, 0px))"
      @click="callStore.minimized = false"
    >
      <span class="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
      <span class="text-xs font-semibold max-w-[110px] truncate">
        {{ callStore.activePeer?.name || '通话中' }}
      </span>
      <span class="text-xs font-mono text-emerald-300 sl-mono-pill shrink-0">
        {{ callStore.phase === 'connected' ? callStore.formattedDuration : '连接中' }}
      </span>
    </button>

    <!-- 全屏音视频通话遮罩（Teleport 至 body，与底层页面与 TabBar 彻底隔离） -->
    <div
      v-if="isFullScreen"
      class="sl-call-overlay fixed inset-0 z-[96] flex flex-col overflow-hidden text-white select-none"
      :style="
        hasRemoteVideo || showNativeVideoUnderlay
          ? 'background: transparent'
          : 'background: radial-gradient(circle at 50% 24%, #1e293b 0%, #0f172a 52%, #05070d 100%)'
      "
      @click="handleOverlayBackdropClick"
    >
      <!-- 视频模式上下渐变暗角，保证顶/底按钮清晰可读 -->
      <div
        v-if="hasRemoteVideo"
        class="absolute inset-0 pointer-events-none z-[1]"
        style="background: linear-gradient(to bottom, rgba(0,0,0,0.52) 0%, rgba(0,0,0,0.06) 28%, rgba(0,0,0,0.08) 66%, rgba(0,0,0,0.72) 100%)"
      />

      <!-- 顶部状态栏 -->
      <div
        class="relative z-20 shrink-0 flex items-center justify-between gap-2.5 px-4 pb-2"
        style="padding-top: calc(12px + env(safe-area-inset-top, 0px))"
      >
        <button
          v-if="callStore.phase !== 'incoming' && callStore.phase !== 'ended'"
          type="button"
          aria-label="最小化通话"
          class="sl-call-glass w-10 h-10 rounded-full bg-white/15 flex items-center justify-center active:scale-90 transition-transform shrink-0"
          @click.stop="callStore.minimized = true"
        >
          <Minimize2 class="w-4 h-4" />
        </button>
        <div v-else class="w-10 h-10 shrink-0" />

        <div class="min-w-0 flex-1 flex justify-center">
          <button
            type="button"
            class="sl-call-glass inline-flex items-center justify-center max-w-full min-w-0 overflow-hidden px-3 py-1.5 rounded-full bg-black/45 border border-white/15 text-[11px] font-medium text-white/95 active:scale-95 transition-transform"
            @click.stop="callStore.phase === 'connected' && (showQualityPanel = !showQualityPanel)"
          >
            <ShieldCheck
              v-if="callStore.phase !== 'connected'"
              class="w-3.5 h-3.5 mr-1.5 text-emerald-400 shrink-0"
            />
            <span v-else class="w-2 h-2 rounded-full mr-1.5 shrink-0" :class="qualityDotClass" />
            <span class="truncate sl-mono-pill">
              {{ callStore.phase === 'connected' ? statsSummary : 'QUIC TLS 1.3 · 端到端加密' }}
            </span>
          </button>
        </div>

        <button
          v-if="isVideoCall && callStore.phase !== 'incoming' && callStore.phase !== 'ended'"
          type="button"
          aria-label="切换前后摄像头"
          class="sl-call-glass w-10 h-10 rounded-full bg-white/15 flex items-center justify-center active:scale-90 transition-transform shrink-0"
          @click.stop="callStore.switchCamera()"
        >
          <SwitchCamera class="w-4 h-4" />
        </button>
        <div v-else class="w-10 h-10 shrink-0" />
      </div>

      <!-- 网络质量与自适应音画质浮窗（绝对定位悬浮在顶栏下方，绝不挤压居中布局） -->
      <div
        v-if="showQualityPanel && callStore.phase === 'connected'"
        class="sl-call-glass absolute left-4 right-4 z-30 max-h-[62vh] overflow-y-auto p-3.5 rounded-2xl bg-[#0f172a]/92 border border-white/15 shadow-2xl text-xs"
        style="top: calc(64px + env(safe-area-inset-top, 0px))"
        @click.stop
      >
        <div class="flex items-center justify-between gap-2 mb-2">
          <div class="flex items-center min-w-0 font-semibold text-white/95">
            <Wifi class="w-3.5 h-3.5 mr-1.5 text-emerald-400 shrink-0" />
            <span class="truncate">弱网编码与音画质</span>
            <span
              v-if="callStore.usingNativeEngine"
              class="ml-1.5 px-1.5 py-0.5 rounded-md bg-sky-500/20 border border-sky-400/35 text-[9.5px] font-mono text-sky-200 shrink-0"
            >
              原生 M137
            </span>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <span class="text-[11px] font-mono text-emerald-300">{{ codecSummary }}</span>
            <button
              type="button"
              aria-label="关闭面板"
              class="w-6 h-6 rounded-full bg-white/10 flex items-center justify-center text-white/75"
              @click="showQualityPanel = false"
            >
              <X class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div v-if="protectionBadges.length > 0" class="flex flex-wrap items-center gap-1.5 mb-2.5">
          <span
            v-for="tag in protectionBadges"
            :key="tag"
            class="inline-block px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-[10px] font-mono text-emerald-200"
          >
            {{ tag }}
          </span>
        </div>

        <div class="grid grid-cols-3 gap-2 mb-3 text-center">
          <div class="py-1.5 px-2 rounded-xl bg-white/[0.06]">
            <div class="text-[10px] text-white/50">延迟 RTT</div>
            <div class="text-xs font-mono font-semibold text-white mt-0.5">
              {{ callStore.stats.rttMs !== null ? `${callStore.stats.rttMs}ms` : '--' }}
            </div>
          </div>
          <div class="py-1.5 px-2 rounded-xl bg-white/[0.06]">
            <div class="text-[10px] text-white/50">丢包率</div>
            <div class="text-xs font-mono font-semibold text-white mt-0.5">
              {{ callStore.stats.packetLossPct.toFixed(1) }}%
            </div>
          </div>
          <div class="py-1.5 px-2 rounded-xl bg-white/[0.06]">
            <div class="text-[10px] text-white/50">
              {{ isVideoCall && callStore.stats.resolution ? '画质' : '收/发码率' }}
            </div>
            <div class="text-xs font-mono font-semibold text-white mt-0.5 truncate">
              {{
                isVideoCall && callStore.stats.resolution
                  ? callStore.stats.resolution
                  : `${callStore.stats.bitrateKbps ?? 0}k / ${callStore.stats.txBitrateKbps ?? 0}k`
              }}
            </div>
          </div>
        </div>

        <div class="grid grid-cols-2 gap-2 mb-3">
          <div class="py-1.5 px-2.5 rounded-xl bg-white/[0.06]">
            <div class="flex items-center justify-between text-[10px] text-white/60 mb-1">
              <span>本机收音</span>
              <span class="font-mono text-white/80">{{ callStore.stats.localAudioLevel }}%</span>
            </div>
            <div class="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
              <div
                class="h-full rounded-full bg-emerald-400 transition-all duration-200"
                :style="{ width: `${Math.max(4, callStore.stats.localAudioLevel)}%` }"
              />
            </div>
          </div>
          <div class="py-1.5 px-2.5 rounded-xl bg-white/[0.06]">
            <div class="flex items-center justify-between text-[10px] text-white/60 mb-1">
              <span>对端声音</span>
              <span class="font-mono text-white/80">{{ callStore.stats.remoteAudioLevel }}%</span>
            </div>
            <div class="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
              <div
                class="h-full rounded-full bg-sky-400 transition-all duration-200"
                :style="{ width: `${Math.max(4, callStore.stats.remoteAudioLevel)}%` }"
              />
            </div>
          </div>
        </div>

        <div class="grid grid-cols-4 gap-1.5 mb-2.5">
          <button
            v-for="opt in qualityOptions"
            :key="opt.value"
            type="button"
            class="py-1.5 px-1 rounded-xl text-[11px] font-semibold transition-colors whitespace-nowrap"
            :class="
              callStore.qualityMode === opt.value
                ? 'bg-[#007aff] text-white'
                : 'bg-white/10 text-white/75'
            "
            @click="callStore.setQualityMode(opt.value)"
          >
            {{ opt.label }}
          </button>
        </div>

        <div class="pt-2 border-t border-white/10">
          <div class="flex items-center justify-between gap-2 text-[10px] text-white/55 mb-1.5">
            <span class="shrink-0">编码偏好（下次通话生效）</span>
            <span class="font-mono truncate">支持: {{ supportedCodecsHint }}</span>
          </div>
          <div class="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              class="py-1.5 px-2 rounded-xl text-[11px] font-semibold transition-colors whitespace-nowrap"
              :class="
                callStore.codecStrategy === 'weak_net'
                  ? 'bg-emerald-500/85 text-white'
                  : 'bg-white/10 text-white/75'
              "
              @click="callStore.setCodecStrategy('weak_net')"
            >
              弱网超清 (AV1/VP9)
            </button>
            <button
              type="button"
              class="py-1.5 px-2 rounded-xl text-[11px] font-semibold transition-colors whitespace-nowrap"
              :class="
                callStore.codecStrategy === 'power_save'
                  ? 'bg-emerald-500/85 text-white'
                  : 'bg-white/10 text-white/75'
              "
              @click="callStore.setCodecStrategy('power_save')"
            >
              硬编省电 (H.265/H.264)
            </button>
          </div>
        </div>
      </div>

      <!-- 本地小窗画面（原生模式下为无边框透明点击热区，由原生底层 GPU 精确对齐坐标并绘制圆角边框） -->
      <div
        v-if="hasLocalVideo"
        ref="localPipRef"
        class="absolute right-4 z-20 w-[104px] h-[148px] rounded-2xl overflow-hidden"
        :class="
          callStore.usingNativeEngine
            ? 'bg-transparent border-0'
            : 'bg-black/70 border border-white/25 shadow-2xl'
        "
        style="top: calc(72px + env(safe-area-inset-top, 0px))"
        @click.stop="callStore.switchCamera()"
      >
        <video
          v-if="!callStore.usingNativeEngine"
          ref="localVideoRef"
          autoplay
          playsinline
          webkit-playsinline
          muted
          class="w-full h-full object-cover"
          :style="callStore.facingMode === 'user' ? 'transform: scaleX(-1)' : ''"
          @loadedmetadata="handleLocalVideoMeta"
          @loadeddata="handleLocalVideoMeta"
        />
      </div>

      <!-- 中央设备头像与通话状态（纯语音或远端无画面时） -->
      <div
        class="relative z-10 flex-1 min-h-0 flex flex-col items-center justify-center px-6 text-center"
      >
        <template v-if="!hasRemoteVideo">
          <div class="relative mb-6 flex items-center justify-center">
            <span
              v-if="callStore.phase === 'incoming' || callStore.phase === 'outgoing'"
              class="call-pulse-ring"
            />
            <div
              class="sl-call-glass w-24 h-24 rounded-[28px] bg-white/10 border border-white/20 flex items-center justify-center shadow-2xl"
            >
              <DeviceIcon
                v-if="callStore.activePeer"
                :device-type="callStore.activePeer.deviceType"
                :platform="callStore.activePeer.platform"
                :active="true"
                size="lg"
              />
            </div>
          </div>

          <div class="text-2xl font-bold tracking-tight max-w-full truncate px-2">
            {{ callStore.activePeer?.name || '对端设备' }}
          </div>
          <div class="mt-2 text-sm text-white/75 sl-mono-pill">
            <template v-if="callStore.phase === 'connected'">
              {{ callStore.formattedDuration }}
            </template>
            <template v-else>
              {{ callStore.statusText }}
            </template>
          </div>

          <div
            v-if="callStore.phase === 'connected'"
            class="mt-4 inline-flex items-center gap-3 px-3.5 py-1.5 rounded-full bg-white/[0.08] border border-white/10 text-[11px] text-white/85 whitespace-nowrap"
          >
            <span class="inline-flex items-center">
              <span
                class="w-2 h-2 rounded-full mr-1.5 shrink-0"
                :class="callStore.stats.localAudioLevel > 2 ? 'bg-emerald-400' : 'bg-white/30'"
              />
              本麦 {{ callStore.stats.localAudioLevel > 2 ? '有声' : '待机' }}
            </span>
            <span class="text-white/25">|</span>
            <span class="inline-flex items-center">
              <span
                class="w-2 h-2 rounded-full mr-1.5 shrink-0"
                :class="callStore.stats.remoteAudioLevel > 2 ? 'bg-sky-400' : 'bg-white/30'"
              />
              对端 {{ callStore.stats.remoteAudioLevel > 2 ? '有声' : '安静' }}
            </span>
          </div>

          <div
            v-if="callStore.remoteAudioMuted && callStore.phase === 'connected'"
            class="mt-3 inline-flex items-center px-3 py-1 rounded-full bg-white/10 text-xs text-white/80"
          >
            <MicOff class="w-3.5 h-3.5 mr-1.5 text-amber-300 shrink-0" />
            <span>对方已静音</span>
          </div>
        </template>

        <!-- 视频已接通时底部上方精简浮标显示对方昵称与时长 -->
        <div
          v-else
          class="sl-call-glass mt-auto mb-3 px-3.5 py-1.5 rounded-full bg-black/45 border border-white/10 text-xs font-semibold text-white/95 sl-mono-pill max-w-full truncate"
        >
          {{ callStore.activePeer?.name }} ·
          {{ callStore.phase === 'connected' ? callStore.formattedDuration : callStore.statusText }}
          <span v-if="callStore.remoteAudioMuted" class="ml-1.5 text-amber-300">(对方静音)</span>
        </div>
      </div>

      <!-- 底部控制栏 -->
      <div
        class="relative z-10 shrink-0 px-6 pt-3"
        style="padding-bottom: calc(28px + env(safe-area-inset-bottom, 0px))"
      >
        <!-- 来电振铃控制 -->
        <template v-if="callStore.phase === 'incoming'">
          <div v-if="isVideoCall" class="flex justify-center mb-5">
            <button
              type="button"
              class="sl-call-glass inline-flex items-center px-4 py-2 rounded-full bg-white/15 border border-white/15 text-xs font-semibold text-white active:scale-95 transition-transform"
              @click.stop="callStore.acceptIncomingCall('audio')"
            >
              <Phone class="w-3.5 h-3.5 mr-1.5 shrink-0" />
              <span>仅语音接听</span>
            </button>
          </div>

          <div class="flex items-center justify-center gap-16">
            <div class="w-20 flex flex-col items-center">
              <button
                type="button"
                aria-label="拒绝通话"
                class="w-16 h-16 rounded-full bg-red-500 text-white flex items-center justify-center shadow-xl active:scale-90 transition-transform"
                @click.stop="callStore.rejectIncomingCall()"
              >
                <PhoneOff class="w-7 h-7" />
              </button>
              <span class="mt-2 text-xs text-white/85 whitespace-nowrap">拒绝</span>
            </div>

            <div class="w-20 flex flex-col items-center">
              <button
                type="button"
                aria-label="接听通话"
                class="w-16 h-16 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow-xl active:scale-90 transition-transform"
                @click.stop="callStore.acceptIncomingCall()"
              >
                <Video v-if="isVideoCall" class="w-7 h-7" />
                <Phone v-else class="w-7 h-7" />
              </button>
              <span class="mt-2 text-xs text-white/85 whitespace-nowrap">接听</span>
            </div>
          </div>
        </template>

        <!-- 通话中 / 呼叫中控制 -->
        <template v-else-if="callStore.phase !== 'ended'">
          <div
            class="flex items-center justify-center mb-6"
            :class="isVideoCall ? 'gap-6' : 'gap-10'"
          >
            <div class="w-[76px] flex flex-col items-center">
              <button
                type="button"
                aria-label="静音"
                class="sl-call-glass w-14 h-14 rounded-full flex items-center justify-center active:scale-90 transition-transform"
                :class="
                  callStore.audioMuted ? 'bg-white text-slate-900' : 'bg-white/15 text-white'
                "
                @click.stop="callStore.toggleMute()"
              >
                <MicOff v-if="callStore.audioMuted" class="w-6 h-6" />
                <Mic v-else class="w-6 h-6" />
              </button>
              <span class="mt-1.5 text-[11px] text-white/85 whitespace-nowrap">
                {{ callStore.audioMuted ? '已静音' : '麦克风' }}
              </span>
            </div>

            <div class="w-[76px] flex flex-col items-center">
              <button
                type="button"
                aria-label="免提切换"
                class="sl-call-glass w-14 h-14 rounded-full flex items-center justify-center active:scale-90 transition-transform"
                :class="
                  callStore.speakerOn ? 'bg-white text-slate-900' : 'bg-white/15 text-white'
                "
                @click.stop="callStore.toggleSpeaker()"
              >
                <Volume2 v-if="callStore.speakerOn" class="w-6 h-6" />
                <Volume1 v-else class="w-6 h-6" />
              </button>
              <span class="mt-1.5 text-[11px] text-white/85 whitespace-nowrap">
                {{ callStore.speakerOn ? '免提' : '听筒' }}
              </span>
            </div>

            <div v-if="isVideoCall" class="w-[76px] flex flex-col items-center">
              <button
                type="button"
                aria-label="开关摄像头"
                class="sl-call-glass w-14 h-14 rounded-full flex items-center justify-center active:scale-90 transition-transform"
                :class="
                  callStore.videoMuted ? 'bg-white text-slate-900' : 'bg-white/15 text-white'
                "
                @click.stop="callStore.toggleCamera()"
              >
                <VideoOff v-if="callStore.videoMuted" class="w-6 h-6" />
                <Video v-else class="w-6 h-6" />
              </button>
              <span class="mt-1.5 text-[11px] text-white/85 whitespace-nowrap">
                {{ callStore.videoMuted ? '画面已关' : '摄像头' }}
              </span>
            </div>
          </div>

          <div class="flex justify-center">
            <button
              type="button"
              aria-label="挂断"
              class="w-16 h-16 rounded-full bg-red-500 text-white flex items-center justify-center shadow-xl active:scale-90 transition-transform"
              @click.stop="callStore.hangup()"
            >
              <PhoneOff class="w-7 h-7" />
            </button>
          </div>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.sl-call-overlay {
  width: 100vw;
  height: 100%;
  height: 100dvh;
  touch-action: manipulation;
  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'SF Pro Display', system-ui,
    sans-serif;
}

.sl-call-glass {
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
}

.call-pulse-ring {
  position: absolute;
  width: 112px;
  height: 112px;
  border-radius: 34px;
  border: 2px solid rgba(52, 211, 153, 0.55);
  animation: call-pulse 1.8s cubic-bezier(0.22, 1, 0.36, 1) infinite;
  pointer-events: none;
}

@keyframes call-pulse {
  0% {
    transform: scale(0.92);
    opacity: 0.9;
  }
  100% {
    transform: scale(1.42);
    opacity: 0;
  }
}
</style>
