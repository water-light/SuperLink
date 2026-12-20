import { isHighEfficiencyVideoCodec, supportsSvcForCodec } from './callCodecs'

export type QualityTier = 'ultra' | 'high' | 'medium' | 'low'
export type QualityMode = 'auto' | QualityTier

export interface SenderQualityOptions {
  videoCodec?: string
  enableSvc?: boolean
}

export interface AppliedQualityResult {
  svcMode: string
}

export interface QualityProfile {
  tier: QualityTier
  label: string
  shortLabel: string
  videoMaxBitrate: number
  videoScaleDownBy: number
  videoMaxFramerate: number
  audioMaxBitrate: number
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
  const bw = sample.hasVideo ? sample.availableOutgoingKbps : null

  if (loss >= 8 || rtt >= 280 || (bw !== null && bw > 0 && bw < 350)) {
    return 'low'
  }
  if (loss >= 3 || rtt >= 140 || (bw !== null && bw > 0 && bw < 850)) {
    return 'medium'
  }
  if (loss >= 1 || rtt >= 55 || (bw !== null && bw > 0 && bw < 1800)) {
    return 'high'
  }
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

export async function applySenderQualityProfile(
  pc: RTCPeerConnection,
  profile: QualityProfile,
  options?: SenderQualityOptions,
): Promise<AppliedQualityResult> {
  const codecName = options?.videoCodec || ''
  const highEff = isHighEfficiencyVideoCodec(codecName)
  const wantSvc = options?.enableSvc !== false && supportsSvcForCodec(codecName)

  let targetBitrate = profile.videoMaxBitrate
  let targetScale = profile.videoScaleDownBy
  let targetFps = profile.videoMaxFramerate
  if (highEff) {
    if (profile.tier === 'medium') {
      targetScale = 1.25
      targetFps = 20
      targetBitrate = 460_000
    } else if (profile.tier === 'low') {
      targetScale = 1.75
      targetFps = 15
      targetBitrate = 220_000
    }
  }

  let appliedSvc = ''

  const senders = pc.getSenders()
  for (const sender of senders) {
    const kind = sender.track?.kind
    if (
      !kind ||
      typeof sender.getParameters !== 'function' ||
      typeof sender.setParameters !== 'function'
    ) {
      continue
    }
    try {
      if (kind === 'video') {
        if (sender.track && 'contentHint' in sender.track) {
          try {
            sender.track.contentHint = profile.tier === 'ultra' ? 'detail' : 'motion'
          } catch {
            // ignore
          }
        }

        const params = sender.getParameters()
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}]
        }
        const enc = params.encodings[0]! as RTCRtpEncodingParameters & { scalabilityMode?: string }
        enc.maxBitrate = targetBitrate
        enc.scaleResolutionDownBy = targetScale
        enc.maxFramerate = targetFps
        if (wantSvc) {
          enc.scalabilityMode = 'L1T3'
        } else if ('scalabilityMode' in enc) {
          delete enc.scalabilityMode
        }

        try {
          ;(
            params as RTCRtpSendParameters & { degradationPreference?: RTCDegradationPreference }
          ).degradationPreference = profile.degradationPreference
          await sender.setParameters(params)
          if (wantSvc) {
            const verify = sender.getParameters().encodings?.[0] as
              | (RTCRtpEncodingParameters & { scalabilityMode?: string })
              | undefined
            appliedSvc = verify?.scalabilityMode || 'L1T3'
          }
        } catch {
          const fallback = sender.getParameters()
          if (!fallback.encodings || fallback.encodings.length === 0) {
            fallback.encodings = [{}]
          }
          const fEnc = fallback.encodings[0]! as RTCRtpEncodingParameters & { scalabilityMode?: string }
          fEnc.maxBitrate = targetBitrate
          fEnc.scaleResolutionDownBy = targetScale
          fEnc.maxFramerate = targetFps
          delete fEnc.scalabilityMode
          try {
            await sender.setParameters(fallback)
          } catch {
            const minimal = sender.getParameters()
            if (!minimal.encodings || minimal.encodings.length === 0) {
              minimal.encodings = [{}]
            }
            minimal.encodings[0]!.maxBitrate = targetBitrate
            minimal.encodings[0]!.scaleResolutionDownBy = targetScale
            await sender.setParameters(minimal).catch(() => {})
          }
        }
      } else if (kind === 'audio') {
        continue
      }
    } catch {
      // ignore unsupported setParameters
    }
  }

  return { svcMode: appliedSvc }
}

