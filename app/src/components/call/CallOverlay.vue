<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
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
  Volume2,
  Volume1,
  Wifi,
} from 'lucide-vue-next'
import { NativeWebRTC } from '@/plugins/nativeWebrtc'
import { useBackInterceptor } from '@/composables/useBackInterceptor'
import { useCallStore } from '@/stores/call'
import type { QualityMode } from '@/utils/callAdaptive'
import DeviceIcon from '@/components/common/DeviceIcon.vue'

const callStore = useCallStore()

const remoteVideoRef = ref<HTMLVideoElement | null>(null)
const localVideoRef = ref<HTMLVideoElement | null>(null)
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

watch(
  () => [
    showNativeVideoUnderlay.value,
    hasRemoteVideo.value,
    hasLocalVideo.value,
    callStore.usingNativeEngine,
  ],
  ([visible, showRemote, showLocal, nativeOn]) => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('sl-native-video-active', Boolean(visible))
    }
    if (nativeOn) {
      void NativeWebRTC.setVideoLayout({
        visible: Boolean(visible),
        showRemote: Boolean(showRemote),
        showLocal: Boolean(showLocal),
      }).catch(() => {})
    }
  },
  { immediate: true },
)

onUnmounted(() => {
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
  <!-- WebView 回退模式单一常驻媒体播放器（原生 libwebrtc 模式下完全由底层 GPU/AudioDevice 接管） -->
  <video
    v-if="!callStore.usingNativeEngine"
    ref="remoteVideoRef"
    autoplay
    playsinline
    webkit-playsinline
    :class="
      isFullScreen && hasRemoteVideo
        ? 'fixed top-0 right-0 bottom-0 left-0 w-full h-full object-cover bg-black z-[95]'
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
    class="fixed right-3 z-[92] flex items-center space-x-2 px-3.5 py-2 rounded-full bg-[#111827]/95 text-white shadow-2xl border border-emerald-400/35 active:scale-95 transition-transform"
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

  <!-- 全屏音视频通话遮罩 -->
  <div
    v-if="isFullScreen"
    class="fixed top-0 right-0 bottom-0 left-0 w-full h-full z-[96] flex flex-col overflow-hidden text-white select-none"
    :style="
      hasRemoteVideo || showNativeVideoUnderlay
        ? 'background: transparent'
        : 'background: radial-gradient(circle at 50% 24%, #1e293b 0%, #0f172a 52%, #05070d 100%)'
    "
    @click="bindStreams"
  >
    <!-- 视频模式暗角遮罩，保证顶/底按钮清晰可读 -->
    <div
      v-if="hasRemoteVideo"
      class="fixed top-0 right-0 bottom-0 left-0 pointer-events-none z-[1]"
      style="background: linear-gradient(to bottom, rgba(0,0,0,0.52) 0%, rgba(0,0,0,0.06) 30%, rgba(0,0,0,0.08) 65%, rgba(0,0,0,0.68) 100%)"
    />

    <!-- 顶部状态栏 -->
    <div
      class="relative z-10 flex items-center justify-between px-4 pb-3"
      style="padding-top: calc(14px + env(safe-area-inset-top, 0px))"
    >
      <button
        v-if="callStore.phase !== 'incoming' && callStore.phase !== 'ended'"
        type="button"
        aria-label="最小化通话"
        class="w-10 h-10 rounded-full bg-white/15 backdrop-blur-md flex items-center justify-center active:scale-90 transition-transform shrink-0"
        @click="callStore.minimized = true"
      >
        <Minimize2 class="w-4 h-4" />
      </button>
      <div v-else class="w-10 h-10 shrink-0" />

      <button
        type="button"
        class="inline-flex items-center px-3 py-1.5 rounded-full bg-black/40 backdrop-blur-md border border-white/15 text-[11px] font-medium text-white/95 max-w-[68%] active:scale-95 transition-transform"
        @click="callStore.phase === 'connected' && (showQualityPanel = !showQualityPanel)"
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

      <button
        v-if="isVideoCall && callStore.phase !== 'incoming' && callStore.phase !== 'ended'"
        type="button"
        aria-label="切换前后摄像头"
        class="w-10 h-10 rounded-full bg-white/15 backdrop-blur-md flex items-center justify-center active:scale-90 transition-transform shrink-0"
        @click="callStore.switchCamera()"
      >
        <SwitchCamera class="w-4 h-4" />
      </button>
      <div v-else class="w-10 h-10 shrink-0" />
    </div>

    <!-- 网络质量与自适应音画质浮窗（点击顶栏胶囊展开） -->
    <div
      v-if="showQualityPanel && callStore.phase === 'connected'"
      class="relative z-30 mx-4 mb-2 p-3.5 rounded-2xl bg-[#0f172a]/90 backdrop-blur-xl border border-white/15 shadow-2xl text-xs"
    >
      <div class="flex items-center justify-between mb-2">
        <div class="flex items-center font-semibold text-white/95">
          <Wifi class="w-3.5 h-3.5 mr-1.5 text-emerald-400" />
          <span>弱网编码与音画质</span>
          <span
            v-if="callStore.usingNativeEngine"
            class="ml-1.5 px-1.5 py-0.5 rounded-md bg-sky-500/20 border border-sky-400/35 text-[9.5px] font-mono text-sky-200"
          >
            原生 M137
          </span>
        </div>
        <span class="text-[11px] font-mono text-emerald-300">{{ codecSummary }}</span>
      </div>

      <div v-if="protectionBadges.length > 0" class="flex flex-wrap items-center mb-2.5">
        <span
          v-for="tag in protectionBadges"
          :key="tag"
          class="inline-block mr-1.5 mb-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-[10px] font-mono text-emerald-200"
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
        <div class="flex items-center justify-between text-[10px] text-white/55 mb-1.5">
          <span>编码偏好（下次通话生效）</span>
          <span class="font-mono truncate max-w-[54%]">支持: {{ supportedCodecsHint }}</span>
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

    <!-- 本地小窗画面（原生模式下为透明点击热区，画面由底层 GPU TextureView / Metal 渲染） -->
    <div
      v-if="hasLocalVideo"
      class="fixed right-4 z-20 w-[108px] h-[154px] rounded-2xl overflow-hidden border border-white/25"
      :class="callStore.usingNativeEngine ? 'bg-transparent' : 'bg-black/70 shadow-2xl'"
      style="top: calc(74px + env(safe-area-inset-top, 0px))"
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
    <div class="relative z-10 flex-1 flex flex-col items-center justify-center px-6 text-center">
      <template v-if="!hasRemoteVideo">
        <div class="relative mb-6 flex items-center justify-center">
          <span
            v-if="callStore.phase === 'incoming' || callStore.phase === 'outgoing'"
            class="call-pulse-ring"
          />
          <div
            class="w-24 h-24 rounded-[28px] bg-white/10 backdrop-blur-xl border border-white/20 flex items-center justify-center shadow-2xl"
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

        <div class="text-2xl font-bold tracking-tight max-w-full truncate">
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
          class="mt-4 inline-flex items-center space-x-3 px-3.5 py-1.5 rounded-full bg-white/[0.08] border border-white/10 text-[11px] text-white/80"
        >
          <span class="inline-flex items-center">
            <span
              class="w-2 h-2 rounded-full mr-1.5"
              :class="callStore.stats.localAudioLevel > 2 ? 'bg-emerald-400' : 'bg-white/30'"
            />
            本麦 {{ callStore.stats.localAudioLevel > 2 ? '有声' : '静音/待机' }}
          </span>
          <span class="text-white/25">|</span>
          <span class="inline-flex items-center">
            <span
              class="w-2 h-2 rounded-full mr-1.5"
              :class="callStore.stats.remoteAudioLevel > 2 ? 'bg-sky-400' : 'bg-white/30'"
            />
            对端 {{ callStore.stats.remoteAudioLevel > 2 ? '有声' : '安静' }}
          </span>
        </div>

        <div
          v-if="callStore.remoteAudioMuted && callStore.phase === 'connected'"
          class="mt-3 inline-flex items-center px-3 py-1 rounded-full bg-white/10 text-xs text-white/80"
        >
          <MicOff class="w-3.5 h-3.5 mr-1.5 text-amber-300" />
          <span>对方已静音</span>
        </div>
      </template>

      <!-- 视频已接通时底部上方精简浮标显示对方昵称与时长 -->
      <div
        v-else
        class="mt-auto mb-4 px-3.5 py-1.5 rounded-full bg-black/40 backdrop-blur-md text-xs font-semibold text-white/95 sl-mono-pill"
      >
        {{ callStore.activePeer?.name }} ·
        {{ callStore.phase === 'connected' ? callStore.formattedDuration : callStore.statusText }}
        <span v-if="callStore.remoteAudioMuted" class="ml-1.5 text-amber-300">(对方静音)</span>
      </div>
    </div>

    <!-- 底部控制栏 -->
    <div
      class="relative z-10 px-6 pt-3"
      style="padding-bottom: calc(28px + env(safe-area-inset-bottom, 0px))"
    >
      <!-- 来电振铃控制 -->
      <template v-if="callStore.phase === 'incoming'">
        <div v-if="isVideoCall" class="flex justify-center mb-5">
          <button
            type="button"
            class="inline-flex items-center px-4 py-2 rounded-full bg-white/15 backdrop-blur-md text-xs font-semibold text-white active:scale-95 transition-transform"
            @click="callStore.acceptIncomingCall('audio')"
          >
            <Phone class="w-3.5 h-3.5 mr-1.5" />
            <span>仅语音接听</span>
          </button>
        </div>

        <div class="flex items-center justify-around max-w-[300px] mx-auto">
          <div class="flex flex-col items-center">
            <button
              type="button"
              aria-label="拒绝通话"
              class="w-16 h-16 rounded-full bg-red-500 text-white flex items-center justify-center shadow-xl active:scale-90 transition-transform"
              @click="callStore.rejectIncomingCall()"
            >
              <PhoneOff class="w-7 h-7" />
            </button>
            <span class="mt-2 text-xs text-white/80">拒绝</span>
          </div>

          <div class="flex flex-col items-center">
            <button
              type="button"
              aria-label="接听通话"
              class="w-16 h-16 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow-xl active:scale-90 transition-transform"
              @click="callStore.acceptIncomingCall()"
            >
              <Video v-if="isVideoCall" class="w-7 h-7" />
              <Phone v-else class="w-7 h-7" />
            </button>
            <span class="mt-2 text-xs text-white/80">接听</span>
          </div>
        </div>
      </template>

      <!-- 通话中 / 呼叫中控制 -->
      <template v-else-if="callStore.phase !== 'ended'">
        <div class="flex items-center justify-around max-w-[340px] mx-auto mb-6">
          <div class="flex flex-col items-center">
            <button
              type="button"
              aria-label="静音"
              class="w-14 h-14 rounded-full flex items-center justify-center backdrop-blur-md active:scale-90 transition-transform"
              :class="callStore.audioMuted ? 'bg-white text-slate-900' : 'bg-white/15 text-white'"
              @click="callStore.toggleMute()"
            >
              <MicOff v-if="callStore.audioMuted" class="w-6 h-6" />
              <Mic v-else class="w-6 h-6" />
            </button>
            <span class="mt-1.5 text-[11px] text-white/80">
              {{ callStore.audioMuted ? '已静音' : '麦克风' }}
            </span>
          </div>

          <div class="flex flex-col items-center">
            <button
              type="button"
              aria-label="免提切换"
              class="w-14 h-14 rounded-full flex items-center justify-center backdrop-blur-md active:scale-90 transition-transform"
              :class="callStore.speakerOn ? 'bg-white text-slate-900' : 'bg-white/15 text-white'"
              @click="callStore.toggleSpeaker()"
            >
              <Volume2 v-if="callStore.speakerOn" class="w-6 h-6" />
              <Volume1 v-else class="w-6 h-6" />
            </button>
            <span class="mt-1.5 text-[11px] text-white/80">
              {{ callStore.speakerOn ? '免提' : '听筒' }}
            </span>
          </div>

          <div v-if="isVideoCall" class="flex flex-col items-center">
            <button
              type="button"
              aria-label="开关摄像头"
              class="w-14 h-14 rounded-full flex items-center justify-center backdrop-blur-md active:scale-90 transition-transform"
              :class="callStore.videoMuted ? 'bg-white text-slate-900' : 'bg-white/15 text-white'"
              @click="callStore.toggleCamera()"
            >
              <VideoOff v-if="callStore.videoMuted" class="w-6 h-6" />
              <Video v-else class="w-6 h-6" />
            </button>
            <span class="mt-1.5 text-[11px] text-white/80">
              {{ callStore.videoMuted ? '画面已关' : '摄像头' }}
            </span>
          </div>
        </div>

        <div class="flex justify-center">
          <button
            type="button"
            aria-label="挂断"
            class="w-16 h-16 rounded-full bg-red-500 text-white flex items-center justify-center shadow-xl active:scale-90 transition-transform"
            @click="callStore.hangup()"
          >
            <PhoneOff class="w-7 h-7" />
          </button>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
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

