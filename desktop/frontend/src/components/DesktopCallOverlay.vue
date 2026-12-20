<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  Laptop,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  Phone,
  PhoneOff,
  ShieldCheck,
  Smartphone,
  Tablet,
  Video,
  VideoOff,
  Wifi,
} from 'lucide-vue-next'
import { useCallStore } from '../stores/call'

const callStore = useCallStore()

const remoteVideoRef = ref<HTMLVideoElement | null>(null)
const localVideoRef = ref<HTMLVideoElement | null>(null)
const remoteAudioRef = ref<HTMLAudioElement | null>(null)

const isVisible = computed(() => callStore.phase !== 'idle')
const isFullOverlay = computed(() => isVisible.value && !callStore.minimized)
const isVideoCall = computed(() => callStore.mediaType === 'video')
const hasRemoteVideo = computed(() => {
  if (!isVideoCall.value || callStore.remoteVideoMuted || !callStore.remoteStream) return false
  return callStore.remoteStream.getVideoTracks().some((t) => t.readyState === 'live')
})
const hasLocalVideo = computed(() => {
  if (!isVideoCall.value || callStore.videoMuted || !callStore.localStream) return false
  return callStore.localStream.getVideoTracks().some((t) => t.readyState === 'live')
})

const peerIcon = computed(() => {
  const t = callStore.activePeer?.deviceType
  if (t === 'phone') return Smartphone
  if (t === 'tablet') return Tablet
  if (t === 'laptop') return Laptop
  return Monitor
})

const statsSummary = computed(() => {
  const s = callStore.stats
  const parts: string[] = [s.pathLabel]
  if (s.rttMs !== null) parts.push(`${s.rttMs}ms`)
  if (isVideoCall.value && s.resolution) parts.push(s.resolution)
  if (s.bitrateKbps !== null && s.bitrateKbps > 0) parts.push(`${s.bitrateKbps} kbps`)
  return parts.join(' · ')
})

async function bindStreams() {
  await nextTick()
  const remote = callStore.remoteStream
  const local = callStore.localStream

  if (remoteAudioRef.value) {
    if (remoteAudioRef.value.srcObject !== remote) {
      remoteAudioRef.value.srcObject = remote
    }
    if (remote) {
      void remoteAudioRef.value.play().catch(() => {})
    }
  }

  if (remoteVideoRef.value) {
    if (remoteVideoRef.value.srcObject !== remote) {
      remoteVideoRef.value.srcObject = remote
    }
    if (remote) {
      void remoteVideoRef.value.play().catch(() => {})
    }
  }

  if (localVideoRef.value) {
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
</script>

<template>
  <!-- 常驻隐藏音频输出，确保最小化或纯语音模式下声音不中断 -->
  <audio ref="remoteAudioRef" autoplay playsinline style="display: none" />

  <!-- 最小化悬浮胶囊 -->
  <button
    v-if="isVisible && callStore.minimized"
    type="button"
    class="call-mini-pill"
    @click="callStore.minimized = false"
  >
    <span class="call-mini-dot" />
    <span class="call-mini-name">{{ callStore.activePeer?.name || '通话中' }}</span>
    <span class="call-mini-time mono">
      {{ callStore.phase === 'connected' ? callStore.formattedDuration : '连接中' }}
    </span>
  </button>

  <!-- 桌面端居中高清音视频通话浮层 -->
  <div v-if="isFullOverlay" class="call-backdrop">
    <div class="call-stage" :class="{ 'is-video': isVideoCall }">
      <!-- 远端视频画布 -->
      <video
        v-if="hasRemoteVideo"
        ref="remoteVideoRef"
        autoplay
        playsinline
        muted
        class="call-remote-video"
      />
      <div v-if="hasRemoteVideo" class="call-video-scrim" />

      <!-- 顶部栏 -->
      <div class="call-topbar">
        <button
          v-if="callStore.phase !== 'incoming' && callStore.phase !== 'ended'"
          type="button"
          class="call-icon-btn"
          title="最小化通话窗口"
          @click="callStore.minimized = true"
        >
          <Minimize2 :size="16" />
        </button>
        <div v-else style="width: 36px" />

        <div class="call-quality-pill">
          <ShieldCheck v-if="callStore.phase !== 'connected'" :size="14" style="color: #34d399" />
          <Wifi v-else :size="14" style="color: #34d399" />
          <span class="mono">
            {{ callStore.phase === 'connected' ? statsSummary : 'QUIC TLS 1.3 · 端到端加密' }}
          </span>
        </div>

        <div style="width: 36px" />
      </div>

      <!-- 本地小窗画面 -->
      <div v-if="hasLocalVideo" class="call-local-pip">
        <video ref="localVideoRef" autoplay playsinline muted class="call-local-video" />
      </div>

      <!-- 中央状态展示 -->
      <div class="call-center">
        <template v-if="!hasRemoteVideo">
          <div class="call-avatar-wrap">
            <span
              v-if="callStore.phase === 'incoming' || callStore.phase === 'outgoing'"
              class="call-pulse"
            />
            <div class="call-avatar-box">
              <component :is="peerIcon" :size="38" />
            </div>
          </div>
          <div class="call-peer-name">{{ callStore.activePeer?.name || '对端设备' }}</div>
          <div class="call-status-line mono">
            {{ callStore.phase === 'connected' ? callStore.formattedDuration : callStore.statusText }}
          </div>
          <div v-if="callStore.remoteAudioMuted && callStore.phase === 'connected'" class="call-mute-tag">
            <MicOff :size="13" /> 对方已静音
          </div>
        </template>

        <div v-else class="call-video-caption mono">
          {{ callStore.activePeer?.name }} ·
          {{ callStore.phase === 'connected' ? callStore.formattedDuration : callStore.statusText }}
          <span v-if="callStore.remoteAudioMuted" style="color: #fcd34d; margin-left: 6px">(对方静音)</span>
        </div>
      </div>

      <!-- 底部操作控制区 -->
      <div class="call-controls">
        <template v-if="callStore.phase === 'incoming'">
          <button
            v-if="isVideoCall"
            type="button"
            class="call-sub-pill"
            @click="callStore.acceptIncomingCall('audio')"
          >
            <Phone :size="14" /> 仅语音接听
          </button>

          <div class="call-btn-row">
            <button
              type="button"
              class="call-round-btn is-danger"
              title="拒绝"
              @click="callStore.rejectIncomingCall()"
            >
              <PhoneOff :size="24" />
            </button>
            <button
              type="button"
              class="call-round-btn is-accept"
              title="接听"
              @click="callStore.acceptIncomingCall()"
            >
              <Video v-if="isVideoCall" :size="24" />
              <Phone v-else :size="24" />
            </button>
          </div>
        </template>

        <template v-else-if="callStore.phase !== 'ended'">
          <div class="call-btn-row">
            <button
              type="button"
              class="call-ctrl-btn"
              :class="{ 'is-active': callStore.audioMuted }"
              :title="callStore.audioMuted ? '取消静音' : '静音'"
              @click="callStore.toggleMute()"
            >
              <MicOff v-if="callStore.audioMuted" :size="20" />
              <Mic v-else :size="20" />
            </button>

            <button
              v-if="isVideoCall"
              type="button"
              class="call-ctrl-btn"
              :class="{ 'is-active': callStore.videoMuted }"
              :title="callStore.videoMuted ? '打开摄像头' : '关闭摄像头'"
              @click="callStore.toggleCamera()"
            >
              <VideoOff v-if="callStore.videoMuted" :size="20" />
              <Video v-else :size="20" />
            </button>

            <button
              type="button"
              class="call-round-btn is-danger"
              title="挂断"
              @click="callStore.hangup()"
            >
              <PhoneOff :size="24" />
            </button>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.call-mini-pill {
  position: fixed;
  top: 16px;
  right: 20px;
  z-index: 260;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border-radius: 999px;
  border: 1px solid rgba(52, 211, 153, 0.45);
  background: rgba(15, 23, 42, 0.94);
  color: #fff;
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.32);
  cursor: pointer;
}

.call-mini-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #34d399;
  animation: call-dot-blink 1.4s ease infinite;
}

.call-mini-name {
  font-size: 13px;
  font-weight: 600;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.call-mini-time {
  font-size: 12px;
  color: #6ee7b7;
}

.call-backdrop {
  position: fixed;
  inset: 0;
  z-index: 280;
  background: rgba(5, 8, 16, 0.65);
  backdrop-filter: blur(10px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.call-stage {
  position: relative;
  width: 440px;
  max-width: 94vw;
  height: 540px;
  max-height: 88vh;
  border-radius: 26px;
  overflow: hidden;
  background: radial-gradient(circle at 50% 25%, #1e293b 0%, #0f172a 58%, #05070d 100%);
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 28px 70px rgba(0, 0, 0, 0.55);
  color: #fff;
  display: flex;
  flex-direction: column;
  user-select: none;
}

.call-stage.is-video {
  width: 780px;
  height: 560px;
}

.call-remote-video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  z-index: 0;
}

.call-video-scrim {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  background: linear-gradient(
    to bottom,
    rgba(0, 0, 0, 0.52) 0%,
    rgba(0, 0, 0, 0.04) 28%,
    rgba(0, 0, 0, 0.08) 68%,
    rgba(0, 0, 0, 0.72) 100%
  );
}

.call-topbar {
  position: relative;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 18px;
}

.call-icon-btn {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: none;
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.call-icon-btn:hover {
  background: rgba(255, 255, 255, 0.24);
}

.call-quality-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.36);
  border: 1px solid rgba(255, 255, 255, 0.14);
  font-size: 12px;
  color: rgba(255, 255, 255, 0.92);
}

.call-local-pip {
  position: absolute;
  top: 66px;
  right: 18px;
  z-index: 15;
  width: 168px;
  height: 112px;
  border-radius: 14px;
  overflow: hidden;
  border: 1.5px solid rgba(255, 255, 255, 0.28);
  background: #000;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.45);
}

.call-local-video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transform: scaleX(-1);
}

.call-center {
  position: relative;
  z-index: 10;
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 0 24px;
  text-align: center;
}

.call-avatar-wrap {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 20px;
}

.call-avatar-box {
  width: 92px;
  height: 92px;
  border-radius: 26px;
  background: rgba(255, 255, 255, 0.1);
  border: 1px solid rgba(255, 255, 255, 0.2);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 16px 36px rgba(0, 0, 0, 0.35);
}

.call-pulse {
  position: absolute;
  width: 104px;
  height: 104px;
  border-radius: 30px;
  border: 2px solid rgba(52, 211, 153, 0.6);
  animation: call-ring-pulse 1.8s cubic-bezier(0.22, 1, 0.36, 1) infinite;
}

.call-peer-name {
  font-size: 22px;
  font-weight: 700;
}

.call-status-line {
  margin-top: 8px;
  font-size: 13.5px;
  color: rgba(255, 255, 255, 0.75);
}

.call-mute-tag {
  margin-top: 12px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.12);
  font-size: 12px;
  color: #fcd34d;
}

.call-video-caption {
  margin-top: auto;
  margin-bottom: 10px;
  padding: 6px 14px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.44);
  font-size: 12.5px;
  font-weight: 600;
}

.call-controls {
  position: relative;
  z-index: 10;
  padding: 14px 24px 26px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
}

.call-sub-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 14px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

.call-btn-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 22px;
}

.call-ctrl-btn {
  width: 50px;
  height: 50px;
  border-radius: 50%;
  border: none;
  background: rgba(255, 255, 255, 0.16);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: transform 0.14s ease, background 0.18s ease;
}

.call-ctrl-btn:hover {
  background: rgba(255, 255, 255, 0.25);
}

.call-ctrl-btn.is-active {
  background: #ffffff;
  color: #0f172a;
}

.call-round-btn {
  width: 58px;
  height: 58px;
  border-radius: 50%;
  border: none;
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: 0 12px 26px rgba(0, 0, 0, 0.35);
  transition: transform 0.14s ease;
}

.call-round-btn:active,
.call-ctrl-btn:active {
  transform: scale(0.92);
}

.call-round-btn.is-danger {
  background: #ef4444;
}

.call-round-btn.is-accept {
  background: #10b981;
}

@keyframes call-ring-pulse {
  0% {
    transform: scale(0.92);
    opacity: 0.9;
  }
  100% {
    transform: scale(1.42);
    opacity: 0;
  }
}

@keyframes call-dot-blink {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}
</style>

