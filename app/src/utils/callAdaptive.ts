/**
 * Adaptive Audio/Video Quality Controller for WebRTC (LAN / IPv6 / P2P).
 * Continuously evaluates RTT, packet loss, jitter, and GCC bandwidth estimates,
 * then applies smooth hysteresis-based RTCRtpSender.setParameters() updates
 * for both video (bitrate, resolution scaling, framerate) and Opus audio bitrate.
 */

export type QualityTier = 'ultra' | 'high' | 'medium' | 'low'
export type QualityMode = 'auto' | QualityTier

export interface QualityProfile {
  tier: QualityTier
  label: string
  shortLabel: string
  videoMaxBitrate: number // bps
  videoScaleDownBy: number
  videoMaxFramerate: number
  audioMaxBitrate: number // bps (Opus)
  degradationPreference: RTCDegradationPreference
}

export const QUALITY_PROFILES: Record<QualityTier, QualityProfile> = {
  ultra: {
    tier: 'ultra',
    label: '超清画质',
    shortLabel: '超清',
    videoMaxBitrate: 2_500_000,
    videoScaleDownBy: 1.0,
    videoMaxFramerate: 30,
    audioMaxBitrate: 64_000,
    degradationPreference: 'maintain-resolution',
  },
  high: {
    tier: 'high',
    label: '高清均衡',
    shortLabel: '高清',
    videoMaxBitrate: 1_200_000,
    videoScaleDownBy: 1.0,
    videoMaxFramerate: 24,
    audioMaxBitrate: 48_000,
    degradationPreference: 'balanced',
  },
  medium: {
    tier: 'medium',
    label: '流畅优先',
    shortLabel: '流畅',
    videoMaxBitrate: 500_000,
    videoScaleDownBy: 1.5,
    videoMaxFramerate: 18,
    audioMaxBitrate: 32_000,
    degradationPreference: 'maintain-framerate',
  },
  low: {
    tier: 'low',
    label: '弱网保音',
    shortLabel: '省流',
    videoMaxBitrate: 180_000,
    videoScaleDownBy: 2.5,
    videoMaxFramerate: 12,
    audioMaxBitrate: 18_000,
    degradationPreference: 'maintain-framerate',
  },
}

const TIER_ORDER: QualityTier[] = ['low', 'medium', 'high', 'ultra']

export interface NetworkMetricsSample {
  rttMs: number | null
  packetLossPct: number
  jitterMs: number | null
  availableOutgoingKbps: number | null
  isLan: boolean
  hasVideo: boolean
}

export function evaluateTargetTier(sample: NetworkMetricsSample): QualityTier {
  const rtt = sample.rttMs ?? (sample.isLan ? 15 : 80)
  const loss = sample.packetLossPct
  // Only apply video bandwidth thresholds when video is active; audio-only calls naturally
  // probe low bandwidth (~32-64 kbps) and should not be downgraded for lacking video throughput.
  const bw = sample.hasVideo ? sample.availableOutgoingKbps : null

  // Severe congestion: prioritize keeping Opus voice intelligible
  if (loss >= 8 || rtt >= 280 || (bw !== null && bw > 0 && bw < 350)) {
    return 'low'
  }
  // Moderate weak network: scale down video resolution & cap framerate
  if (loss >= 3 || rtt >= 140 || (bw !== null && bw > 0 && bw < 850)) {
    return 'medium'
  }
  // Good P2P / Wi-Fi
  if (loss >= 1 || rtt >= 55 || (bw !== null && bw > 0 && bw < 1800)) {
    return 'high'
  }
  // Excellent LAN / low-latency fiber
  return 'ultra'
}

export class AdaptiveQualityController {
  private currentTier: QualityTier = 'high'
  private downgradeStreak = 0
  private upgradeStreak = 0

  reset(initialTier: QualityTier = 'high') {
    this.currentTier = initialTier
    this.downgradeStreak = 0
    this.upgradeStreak = 0
  }

  get tier(): QualityTier {
    return this.currentTier
  }

  /**
   * Computes next quality tier with anti-oscillation hysteresis:
   * - Fast downgrade (2 consecutive bad samples, or immediate drop on severe loss >= 12%)
   * - Steady upgrade (4 consecutive healthy samples, 1 step at a time)
   */
  step(sample: NetworkMetricsSample, mode: QualityMode): { tier: QualityTier; changed: boolean } {
    if (mode !== 'auto') {
      const changed = this.currentTier !== mode
      this.currentTier = mode
      this.downgradeStreak = 0
      this.upgradeStreak = 0
      return { tier: mode, changed }
    }

    const desired = evaluateTargetTier(sample)
    const curIdx = TIER_ORDER.indexOf(this.currentTier)
    const desIdx = TIER_ORDER.indexOf(desired)

    if (desIdx < curIdx) {
      this.upgradeStreak = 0
      this.downgradeStreak += 1
      const severe = sample.packetLossPct >= 12 || (sample.rttMs !== null && sample.rttMs >= 420)
      if (severe || this.downgradeStreak >= 2) {
        this.currentTier = severe ? desired : TIER_ORDER[Math.max(desIdx, curIdx - 1)]!
        this.downgradeStreak = 0
        return { tier: this.currentTier, changed: true }
      }
      return { tier: this.currentTier, changed: false }
    }

    if (desIdx > curIdx) {
      this.downgradeStreak = 0
      this.upgradeStreak += 1
      if (this.upgradeStreak >= 4) {
        this.currentTier = TIER_ORDER[Math.min(desIdx, curIdx + 1)]!
        this.upgradeStreak = 0
        return { tier: this.currentTier, changed: true }
      }
      return { tier: this.currentTier, changed: false }
    }

    this.downgradeStreak = 0
    this.upgradeStreak = 0
    return { tier: this.currentTier, changed: false }
  }
}

/**
 * Applies video & Opus audio encoding parameters safely across
 * Android WebView 83+, iOS WKWebView, and Windows WebView2.
 */
export async function applySenderQualityProfile(
  pc: RTCPeerConnection,
  profile: QualityProfile,
): Promise<void> {
  const senders = pc.getSenders()
  for (const sender of senders) {
    const kind = sender.track?.kind
    if (!kind || typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
      continue
    }
    try {
      const params = sender.getParameters()
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}]
      }

      if (kind === 'video') {
        const enc = params.encodings[0]!
        enc.maxBitrate = profile.videoMaxBitrate
        enc.scaleResolutionDownBy = profile.videoScaleDownBy
        enc.maxFramerate = profile.videoMaxFramerate
        try {
          ;(params as RTCRtpSendParameters & { degradationPreference?: RTCDegradationPreference }).degradationPreference =
            profile.degradationPreference
          await sender.setParameters(params)
        } catch {
          // Fallback for Chromium 83 / WebKit if degradationPreference or maxFramerate is rejected
          const minimal = sender.getParameters()
          if (!minimal.encodings || minimal.encodings.length === 0) {
            minimal.encodings = [{}]
          }
          minimal.encodings[0]!.maxBitrate = profile.videoMaxBitrate
          minimal.encodings[0]!.scaleResolutionDownBy = profile.videoScaleDownBy
          await sender.setParameters(minimal).catch(() => {})
        }
      } else if (kind === 'audio') {
        // Let WebRTC's native Opus encoder manage bitrate/DTX/FEC automatically.
        // Calling audioSender.setParameters(maxBitrate) on iOS WKWebView / Chromium 83
        // can stall outbound Opus packets to 0 kbps.
        continue
      }
    } catch {
      // Ignore unsupported RTCRtpSender.setParameters on legacy WebViews
    }
  }
}

