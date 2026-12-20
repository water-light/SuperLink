<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import QRCode from 'qrcode'
import {
  ArrowRight,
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
  Wifi,
  Zap,
} from 'lucide-vue-next'
import * as SharelibService from '../../bindings/superlink_desktop/sharelibservice'
import type {
  P2PConnectResult,
  P2PGatherResult,
  P2PTicket,
} from '../../bindings/share_lib/models'
import { useDeviceStore } from '../stores/device'
import type { PeerDevice } from '../types/superlink'

const emit = defineEmits<{
  toast: [message: string]
  openChat: [peer: PeerDevice]
  openFiles: [peer: PeerDevice]
}>()

const deviceStore = useDeviceStore()

const gathering = ref(false)
const gatherResult = ref<P2PGatherResult | null>(null)
const gatherError = ref('')
const qrDataUrl = ref('')
const showCandidates = ref(false)

const remoteInput = ref('')
const parsedRemote = ref<P2PTicket | null>(null)
const parseError = ref('')
const connecting = ref(false)
const punching = ref(false)
const punchCountdown = ref(0)
let punchTimer: ReturnType<typeof setInterval> | null = null
const connectError = ref('')
const lastConnected = ref<{ result: P2PConnectResult; peer: PeerDevice } | null>(null)

function clearPunchTimer() {
  if (punchTimer) {
    clearInterval(punchTimer)
    punchTimer = null
  }
  punchCountdown.value = 0
}

async function cancelPunch() {
  clearPunchTimer()
  try {
    await SharelibService.P2PCancelPunch()
  } catch {
    // ignore
  }
}

const natBadge = computed(() => {
  const nat = (gatherResult.value?.natType || '').toLowerCase()
  switch (nat) {
    case 'open':
      return { label: '公网直通 (Open)', tone: 'success' }
    case 'cone':
      return { label: '锥形 NAT (支持打洞)', tone: 'primary' }
    case 'upnp':
      return { label: 'UPnP 已映射', tone: 'success' }
    case 'ipv6':
      return { label: 'IPv6 公网可达', tone: 'success' }
    case 'symmetric':
      return { label: '对称 NAT (建议 IPv6 / 双向打洞)', tone: 'warn' }
    default:
      return { label: '局域网 / 探测中', tone: 'muted' }
  }
})

function candidateLabel(t: string): string {
  switch (t) {
    case 'lan':
      return '局域网'
    case 'ipv6':
      return 'IPv6 公网'
    case 'upnp':
      return 'UPnP 映射'
    case 'stun':
      return 'STUN 公网'
    case 'punch':
      return 'UDP 打洞'
    default:
      return t.toUpperCase()
  }
}

function candidateTone(t: string): string {
  switch (t) {
    case 'ipv6':
    case 'upnp':
      return 'p2p-tag-success'
    case 'stun':
      return 'p2p-tag-primary'
    case 'punch':
      return 'p2p-tag-violet'
    default:
      return 'p2p-tag-muted'
  }
}

function platformLabel(pf?: string): string {
  switch ((pf || '').toLowerCase()) {
    case 'ios':
      return 'iPhone / iPad'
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
  gathering.value = true
  gatherError.value = ''
  try {
    const local = deviceStore.localDevice
    const res = await SharelibService.P2PGatherTicket({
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
  const payload = withHint
    ? `【SuperLink P2P 直连口令】来自 ${deviceStore.localDevice.name}，复制整段打开 SuperLink 即可加密直连：\n${token}`
    : token
  try {
    await SharelibService.WriteSystemClipboardText(payload)
    emit('toast', withHint ? '已复制分享文案，直接发到微信/QQ 即可' : '已复制 SL1 连接口令')
  } catch {
    await navigator.clipboard?.writeText(payload).catch(() => {})
    emit('toast', '已复制连接口令')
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
    try {
      const ticket = await SharelibService.P2PParseTicket(trimmed)
      parsedRemote.value = ticket
      parseError.value = ''
    } catch (err) {
      parsedRemote.value = null
      parseError.value = err instanceof Error ? err.message : '连接口令格式无效'
    }
  }, 180)
})

async function pasteFromClipboard() {
  try {
    const txt = await SharelibService.ReadSystemClipboard()
    if (!txt?.trim()) {
      emit('toast', '系统剪贴板为空')
      return
    }
    remoteInput.value = txt.trim()
  } catch {
    try {
      const txt = await navigator.clipboard.readText()
      if (txt?.trim()) remoteInput.value = txt.trim()
    } catch {
      emit('toast', '无法读取系统剪贴板，请直接 Ctrl+V 粘贴')
    }
  }
}

async function handleConnect(mode: 'connect' | 'punch') {
  const raw = remoteInput.value.trim()
  if (!raw || connecting.value || punching.value) return
  connectError.value = ''
  if (mode === 'punch') {
    punching.value = true
    punchCountdown.value = 25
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
        ? await SharelibService.P2PPunch(raw, 25000)
        : await SharelibService.P2PConnect(raw, 6500)

    const peer = deviceStore.addP2PPeer(res)
    lastConnected.value = { result: res, peer }
    emit(
      'toast',
      `P2P 加密直连成功：${peer.name}（${candidateLabel(res.candidateType)} · ${res.rttMs} ms）`,
    )
  } catch (err) {
    connectError.value = err instanceof Error ? err.message : String(err)
  } finally {
    clearPunchTimer()
    connecting.value = false
    punching.value = false
  }
}

onMounted(() => {
  void gatherMyTicket()
})

onUnmounted(() => {
  if (parseTimer) clearTimeout(parseTimer)
  clearPunchTimer()
  void SharelibService.P2PCancelPunch().catch(() => {})
  void SharelibService.P2PStopKeepalive().catch(() => {})
})
</script>

<template>
  <section class="p2p-root">
    <!-- 顶部横幅 -->
    <div class="card p2p-header-card">
      <div class="p2p-header-left">
        <div class="p2p-hero-icon">
          <Globe :size="22" />
        </div>
        <div>
          <div class="p2p-title-row">
            <h1 class="p2p-title">远程 P2P 直连引擎</h1>
            <span class="pill pill-success p2p-inline-pill">
              <ShieldCheck :size="12" />
              零中转服务器 · TLS 1.3 证书钉扎
            </span>
          </div>
          <p class="p2p-subtitle">
            自动整合局域网、IPv6 公网、UPnP 路由器映射与 STUN 穿透；交换二维码或 SL1 口令即可跨网加密聊天、发大文件与同步剪贴板。
          </p>
        </div>
      </div>

      <button type="button" class="btn" :disabled="gathering" @click="gatherMyTicket">
        <RefreshCw :size="15" :class="{ 'p2p-spin': gathering }" />
        <span>{{ gathering ? '探测中…' : '重新探测 NAT' }}</span>
      </button>
    </div>

    <!-- 主体双栏 -->
    <div class="p2p-grid">
      <!-- 左栏：我的二维码与口令 -->
      <div class="card p2p-card">
        <div class="p2p-card-head">
          <div class="p2p-card-title">
            <QrCode :size="16" style="color: var(--primary)" />
            <span>我的 P2P 连接名片</span>
          </div>
          <span v-if="gatherResult?.keepaliveActive" class="pill pill-success p2p-inline-pill">
            <span class="p2p-dot" />
            NAT 保活中
          </span>
        </div>

        <div class="p2p-badges">
          <span class="p2p-tag" :class="`p2p-tag-${natBadge.tone}`">
            <Network :size="12" />
            {{ natBadge.label }}
          </span>
          <span v-if="gatherResult?.hasIpv6" class="p2p-tag p2p-tag-success">IPv6 ✓</span>
          <span v-if="gatherResult?.hasUpnp" class="p2p-tag p2p-tag-success">UPnP ✓</span>
          <span v-if="gatherResult?.hasStun" class="p2p-tag p2p-tag-primary">STUN ✓</span>
        </div>

        <div class="p2p-qr-stage">
          <div v-if="gathering && !qrDataUrl" class="p2p-qr-placeholder">
            <Loader2 :size="28" class="p2p-spin" style="color: var(--primary)" />
            <span>正在并发探测 IPv6 / UPnP / STUN…</span>
          </div>
          <div v-else-if="gatherError && !qrDataUrl" class="p2p-qr-placeholder p2p-error-text">
            <span>{{ gatherError }}</span>
          </div>
          <div v-else-if="qrDataUrl" class="p2p-qr-frame">
            <img :src="qrDataUrl" alt="SuperLink P2P QR" class="p2p-qr-img" />
          </div>

          <div v-if="gatherResult" class="p2p-qr-meta">
            <div class="p2p-qr-name">
              {{ gatherResult.ticket.name }} · UDP :{{ gatherResult.localPort }}
            </div>
            <div class="mono p2p-qr-fp">
              SHA-256 指纹：{{ gatherResult.ticket.fp.slice(0, 14).toUpperCase() }}…
            </div>
          </div>
        </div>

        <div v-if="gatherResult?.ticket?.c?.length" class="p2p-cand-wrap">
          <button
            type="button"
            class="p2p-cand-toggle"
            @click="showCandidates = !showCandidates"
          >
            <span>已打包 {{ gatherResult.ticket.c.length }} 条候选链路（{{ gatherResult.elapsedMs }} ms）</span>
            <span style="color: var(--primary); font-weight: 600">
              {{ showCandidates ? '收起' : '查看详情' }}
            </span>
          </button>
          <div v-if="showCandidates" class="p2p-cand-list">
            <div v-for="cand in gatherResult.ticket.c" :key="cand.a" class="p2p-cand-row">
              <span class="p2p-tag" :class="candidateTone(cand.t)">
                {{ candidateLabel(cand.t) }}
              </span>
              <span class="mono p2p-cand-addr">{{ cand.a }}</span>
            </div>
          </div>
        </div>

        <div class="p2p-btn-row">
          <button
            type="button"
            class="btn btn-primary p2p-btn-grow"
            :disabled="!gatherResult?.token"
            @click="copyMyToken(false)"
          >
            <Copy :size="15" />
            <span>复制 SL1 口令</span>
          </button>
          <button
            type="button"
            class="btn p2p-btn-grow"
            :disabled="!gatherResult?.token"
            @click="copyMyToken(true)"
          >
            <Send :size="15" />
            <span>复制分享文案</span>
          </button>
        </div>
      </div>

      <!-- 右栏：粘贴口令 & 直连 / 双向打洞 -->
      <div class="p2p-right-col">
        <div class="card p2p-card">
          <div class="p2p-card-head">
            <div class="p2p-card-title">
              <Zap :size="16" style="color: #6366f1" />
              <span>粘贴对方 SL1 口令直连</span>
            </div>
            <button type="button" class="btn p2p-mini-btn" @click="pasteFromClipboard">
              <ClipboardPaste :size="14" />
              <span>从剪贴板粘贴</span>
            </button>
          </div>

          <textarea
            v-model="remoteInput"
            rows="4"
            class="p2p-textarea mono"
            placeholder="在此粘贴对方发来的 SL1:eyJ2Ijox... 口令（直接粘贴微信/QQ 整段分享文案也会自动提取）"
          />

          <div v-if="parseError" class="p2p-error-text" style="margin-top: 8px; font-size: 12px">
            {{ parseError }}
          </div>

          <!-- 对方口令预览 -->
          <div v-if="parsedRemote" class="p2p-preview">
            <div class="p2p-preview-top">
              <div>
                <div class="p2p-preview-name">
                  <span>{{ parsedRemote.name }}</span>
                  <span class="p2p-tag p2p-tag-muted">{{ platformLabel(parsedRemote.pf) }}</span>
                </div>
                <div class="mono p2p-preview-sub">
                  TLS 指纹：{{ parsedRemote.fp.slice(0, 16).toUpperCase() }}… · NAT：{{ parsedRemote.nat }}
                </div>
              </div>
              <div class="p2p-preview-tags">
                <span
                  v-for="cand in parsedRemote.c"
                  :key="cand.a"
                  class="p2p-tag"
                  :class="candidateTone(cand.t)"
                >
                  {{ candidateLabel(cand.t) }}
                </span>
              </div>
            </div>
          </div>

          <!-- 连接按钮组 -->
          <div class="p2p-btn-row" style="margin-top: 14px">
            <button
              type="button"
              class="btn btn-primary p2p-btn-grow"
              :disabled="!parsedRemote || connecting || punching"
              @click="handleConnect('connect')"
            >
              <Loader2 v-if="connecting" :size="15" class="p2p-spin" />
              <Sparkles v-else :size="15" />
              <span>{{ connecting ? '正在并发竞速直连…' : '一键并发竞速直连' }}</span>
            </button>
            <button
              v-if="!punching"
              type="button"
              class="btn p2p-punch-btn"
              :disabled="!parsedRemote || connecting"
              @click="handleConnect('punch')"
            >
              <Radio :size="15" />
              <span>双向 UDP 打洞 (25s)</span>
            </button>
            <button
              v-else
              type="button"
              class="btn btn-danger"
              @click="cancelPunch"
            >
              <Loader2 :size="15" class="p2p-spin" />
              <span>打洞中 {{ punchCountdown }}s · 点击停止</span>
            </button>
          </div>

          <div v-if="connectError" class="p2p-warn-box">
            <div class="p2p-warn-title">直连未成功：{{ connectError }}</div>
            <div class="p2p-warn-body">
              若双方都在 IPv4 路由器 NAT 后且无公网 IPv6/UPnP，请使用「两步双向打洞」：先复制左侧你的 SL1 口令发给对方，随后双方在 10 秒内同时点击「双向 UDP 打洞」。
            </div>
          </div>
        </div>

        <!-- 直连成功卡片 -->
        <div v-if="lastConnected" class="card p2p-success-card">
          <div class="p2p-success-head">
            <div class="p2p-success-icon">
              <CheckCircle2 :size="20" />
            </div>
            <div style="flex: 1; min-width: 0">
              <div class="p2p-preview-name">
                <span>已与 {{ lastConnected.peer.name }} 建立端到端加密通道</span>
                <span class="p2p-tag" :class="candidateTone(lastConnected.result.candidateType)">
                  {{ candidateLabel(lastConnected.result.candidateType) }}
                </span>
              </div>
              <div class="mono p2p-preview-sub" style="margin-top: 4px">
                {{ lastConnected.result.remoteAddr }} · 延迟 {{ lastConnected.result.rttMs }} ms · TLS 1.3 证书钉扎通过
              </div>
            </div>
          </div>

          <div class="p2p-btn-row" style="margin-top: 14px">
            <button
              type="button"
              class="btn p2p-success-btn p2p-btn-grow"
              @click="emit('openChat', lastConnected.peer)"
            >
              <MessageSquare :size="15" />
              <span>立即发起加密聊天</span>
              <ArrowRight :size="14" />
            </button>
            <button
              type="button"
              class="btn"
              @click="emit('openFiles', lastConnected.peer)"
            >
              <span>去发文件</span>
            </button>
          </div>
        </div>

        <!-- 穿透模式说明 -->
        <div v-else class="card p2p-tips-card">
          <div class="p2p-tips-title">
            <Wifi :size="15" style="color: var(--primary)" />
            <span>三种无服务器穿透路径自动择优</span>
          </div>
          <ul class="p2p-tips-list">
            <li><strong>一步直连（推荐）：</strong>任意一方具备公网 IPv6（国内宽带与 4G/5G 普遍开启）或路由器支持 UPnP，单向扫码/粘贴即可秒连，回程复用同一条双向 QUIC 隧道。</li>
            <li><strong>两步双向打洞：</strong>双方均在 IPv4 NAT 后时，互发 SL1 口令后同时点击「双向 UDP 打洞」，引擎在共享端口并发互发探测包穿透 NAT。</li>
            <li><strong>防中间人校验：</strong>每个 SL1 口令内嵌 64 位 TLS 1.3 证书 SHA-256 指纹，握手阶段严格钉扎校验。</li>
          </ul>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.p2p-root {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 1080px;
  margin: 0 auto;
}

.p2p-header-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.p2p-header-left {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
  flex: 1;
}

.p2p-hero-icon {
  width: 44px;
  height: 44px;
  border-radius: 14px;
  background: linear-gradient(135deg, #007aff, #6366f1);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  box-shadow: 0 6px 16px rgba(0, 122, 255, 0.24);
}

.p2p-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.p2p-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
}

.p2p-subtitle {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: var(--text-muted);
  line-height: 1.45;
}

.p2p-inline-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.p2p-grid {
  display: grid;
  grid-template-columns: minmax(320px, 420px) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

@media (max-width: 920px) {
  .p2p-grid {
    grid-template-columns: 1fr;
  }
}

.p2p-right-col {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.p2p-card {
  display: flex;
  flex-direction: column;
}

.p2p-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.p2p-card-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 700;
}

.p2p-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--success);
  display: inline-block;
  animation: p2pPulse 1.6s infinite;
}

@keyframes p2pPulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.85); }
}

.p2p-spin {
  animation: p2pSpin 1s linear infinite;
}

@keyframes p2pSpin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.p2p-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 12px;
}

.p2p-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 7px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid var(--border);
}

.p2p-tag-success {
  background: var(--success-soft);
  color: var(--success);
  border-color: rgba(16, 185, 129, 0.25);
}

.p2p-tag-primary {
  background: var(--primary-soft);
  color: var(--primary);
  border-color: rgba(0, 122, 255, 0.25);
}

.p2p-tag-violet {
  background: rgba(124, 58, 237, 0.12);
  color: #7c3aed;
  border-color: rgba(124, 58, 237, 0.25);
}

.p2p-tag-warn {
  background: rgba(245, 158, 11, 0.14);
  color: #d97706;
  border-color: rgba(245, 158, 11, 0.28);
}

.p2p-tag-muted {
  background: var(--surface-muted);
  color: var(--text-muted);
}

.p2p-qr-stage {
  margin-top: 14px;
  padding: 16px;
  border-radius: 16px;
  background: var(--surface-muted);
  border: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  align-items: center;
}

.p2p-qr-placeholder {
  width: 212px;
  height: 212px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  font-size: 12px;
  color: var(--text-muted);
  text-align: center;
}

.p2p-qr-frame {
  padding: 10px;
  border-radius: 16px;
  background: #ffffff;
  border: 1px solid rgba(15, 23, 42, 0.08);
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.08);
}

.p2p-qr-img {
  display: block;
  width: 248px;
  height: 248px;
  border-radius: 6px;
  image-rendering: pixelated;
}

.p2p-qr-meta {
  margin-top: 12px;
  text-align: center;
}

.p2p-qr-name {
  font-size: 13px;
  font-weight: 700;
}

.p2p-qr-fp {
  margin-top: 3px;
  font-size: 11px;
  color: var(--text-muted);
}

.p2p-cand-wrap {
  margin-top: 12px;
}

.p2p-cand-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--surface-muted);
  color: var(--text-muted);
  font-size: 11.5px;
  cursor: pointer;
}

.p2p-cand-list {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--surface-muted);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.p2p-cand-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
}

.p2p-cand-addr {
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.p2p-btn-row {
  margin-top: 14px;
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.p2p-btn-grow {
  flex: 1;
  justify-content: center;
}

.p2p-mini-btn {
  padding: 5px 10px;
  font-size: 12px;
}

.p2p-textarea {
  margin-top: 12px;
  width: 100%;
  resize: none;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--surface-muted);
  color: var(--text);
  padding: 11px 12px;
  font-size: 12px;
  line-height: 1.5;
  outline: none;
  user-select: text;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.p2p-textarea:focus {
  border-color: var(--primary);
  background: var(--surface);
}

.p2p-preview {
  margin-top: 12px;
  padding: 12px;
  border-radius: 12px;
  border: 1px solid rgba(0, 122, 255, 0.22);
  background: var(--primary-soft);
}

.p2p-preview-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.p2p-preview-name {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  font-weight: 700;
  flex-wrap: wrap;
}

.p2p-preview-sub {
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.p2p-preview-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.p2p-punch-btn {
  background: rgba(124, 58, 237, 0.12);
  color: #7c3aed;
  border-color: rgba(124, 58, 237, 0.25);
}

.p2p-punch-btn:hover:not(:disabled) {
  background: rgba(124, 58, 237, 0.2);
}

.p2p-warn-box {
  margin-top: 12px;
  padding: 11px 12px;
  border-radius: 12px;
  border: 1px solid rgba(245, 158, 11, 0.35);
  background: rgba(245, 158, 11, 0.1);
  font-size: 12px;
}

.p2p-warn-title {
  font-weight: 700;
  color: #b45309;
}

.p2p-warn-body {
  margin-top: 4px;
  color: var(--text-muted);
  line-height: 1.5;
}

.p2p-error-text {
  color: var(--danger);
  font-weight: 600;
}

.p2p-success-card {
  border-color: rgba(16, 185, 129, 0.35);
  background: linear-gradient(135deg, var(--success-soft), var(--surface));
}

.p2p-success-head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.p2p-success-icon {
  width: 40px;
  height: 40px;
  border-radius: 12px;
  background: var(--success);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.p2p-success-btn {
  background: var(--success);
  color: #fff;
  border-color: transparent;
}

.p2p-success-btn:hover {
  filter: brightness(1.06);
}

.p2p-tips-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  font-weight: 700;
}

.p2p-tips-list {
  margin: 10px 0 0;
  padding-left: 18px;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.65;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
</style>
