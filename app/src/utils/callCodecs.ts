/**
 * Weak-network codec negotiation, SDP enhancement (Audio RED + Opus In-Band FEC/DTX),
 * and video codec tiering (AV1 -> VP9 -> H.265 -> H.264 -> VP8) across
 * Android WebView 83+, iOS WKWebView, and Desktop WebView2.
 */

export type CodecStrategy = 'weak_net' | 'power_save'

export interface DeviceCodecCapabilities {
  videoCodecs: string[]
  supportsAv1: boolean
  supportsVp9: boolean
  supportsH265: boolean
  supportsH264: boolean
  supportsAudioRed: boolean
  supportsVideoFec: boolean
}

export interface NegotiatedProtectionFlags {
  audioRed: boolean
  audioFec: boolean
  audioDtx: boolean
  videoRtx: boolean
  videoFec: boolean
}

const VIDEO_AUX_MIMES = new Set([
  'video/rtx',
  'video/red',
  'video/ulpfec',
  'video/flexfec-03',
])

const WEAK_NET_VIDEO_ORDER = ['video/av1', 'video/vp9', 'video/h265', 'video/hevc', 'video/h264', 'video/vp8']
const POWER_SAVE_VIDEO_ORDER = ['video/h265', 'video/hevc', 'video/h264', 'video/av1', 'video/vp9', 'video/vp8']

export function isLegacyChromiumWebView(): boolean {
  if (typeof navigator === 'undefined') return false
  const m = /Chrome\/(\d+)/.exec(navigator.userAgent || '')
  return Boolean(m && Number(m[1]) > 0 && Number(m[1]) < 90)
}

export function normalizeCodecShortName(mimeOrName: string): string {
  const raw = mimeOrName.includes('/') ? mimeOrName.split('/')[1] || '' : mimeOrName
  const upper = raw.trim().toUpperCase()
  if (upper === 'HEVC') return 'H265'
  if (upper === 'AV1X') return 'AV1'
  return upper
}

export function isHighEfficiencyVideoCodec(codecName: string): boolean {
  const c = normalizeCodecShortName(codecName)
  return c === 'AV1' || c === 'VP9' || c === 'H265'
}

export function supportsSvcForCodec(codecName: string): boolean {
  const c = normalizeCodecShortName(codecName)
  return c === 'AV1' || c === 'VP9'
}

export function detectDeviceCodecCapabilities(): DeviceCodecCapabilities {
  const foundVideo = new Set<string>()
  let supportsAudioRed = false
  let supportsVideoFec = false

  try {
    if (typeof RTCRtpSender !== 'undefined' && typeof RTCRtpSender.getCapabilities === 'function') {
      const vCaps = RTCRtpSender.getCapabilities('video')
      for (const c of vCaps?.codecs || []) {
        const mime = (c.mimeType || '').toLowerCase()
        if (mime === 'video/red' || mime === 'video/ulpfec' || mime === 'video/flexfec-03') {
          supportsVideoFec = true
        } else if (!VIDEO_AUX_MIMES.has(mime) && mime.startsWith('video/')) {
          foundVideo.add(normalizeCodecShortName(mime))
        }
      }
      const aCaps = RTCRtpSender.getCapabilities('audio')
      for (const c of aCaps?.codecs || []) {
        if ((c.mimeType || '').toLowerCase() === 'audio/red') {
          supportsAudioRed = true
        }
      }
    }
  } catch {
    // Fallback for engines without getCapabilities
  }

  const ordered = ['AV1', 'VP9', 'H265', 'H264', 'VP8'].filter((n) => foundVideo.has(n))
  return {
    videoCodecs: ordered.length > 0 ? ordered : ['VP9', 'H264', 'VP8'],
    supportsAv1: foundVideo.has('AV1'),
    supportsVp9: foundVideo.has('VP9'),
    supportsH265: foundVideo.has('H265'),
    supportsH264: foundVideo.has('H264') || foundVideo.size === 0,
    supportsAudioRed,
    supportsVideoFec,
  }
}

/**
 * Applies video & audio codec preference ordering on the offerer's RTCPeerConnection.
 * Preserves RTX / RED / ULPFEC / FlexFEC auxiliary codecs so anti-loss remains enabled.
 */
export function applyCodecPreferences(pc: RTCPeerConnection, strategy: CodecStrategy) {
  if (isLegacyChromiumWebView()) {
    // Chrome < 90 has crbug.com/1076054 in setCodecPreferences; handled safely via SDP ordering instead.
    return
  }
  if (typeof RTCRtpSender === 'undefined' || typeof RTCRtpSender.getCapabilities !== 'function') {
    return
  }

  const videoOrder = strategy === 'power_save' ? POWER_SAVE_VIDEO_ORDER : WEAK_NET_VIDEO_ORDER

  // 1) Video codec tiering (AV1 -> VP9 -> H265 -> H264 -> VP8, preserving RTX & FEC)
  try {
    const vCaps = RTCRtpSender.getCapabilities('video')
    if (vCaps?.codecs?.length) {
      const rank = (mime: string): number => {
        const lower = mime.toLowerCase()
        const idx = videoOrder.indexOf(lower)
        if (idx >= 0) return idx
        if (VIDEO_AUX_MIMES.has(lower)) return 100
        return 50
      }
      const sortedVideo = [...vCaps.codecs].sort((a, b) => rank(a.mimeType) - rank(b.mimeType))
      for (const t of pc.getTransceivers()) {
        const isVideo =
          t.sender?.track?.kind === 'video' || t.receiver?.track?.kind === 'video'
        if (isVideo && typeof t.setCodecPreferences === 'function') {
          t.setCodecPreferences(sortedVideo)
        }
      }
    }
  } catch {
    // Graceful no-op
  }

  // 2) Audio codec tiering (RED -> Opus -> others) for 20-30% packet-loss resilience
  try {
    const aCaps = RTCRtpSender.getCapabilities('audio')
    if (aCaps?.codecs?.length) {
      const aRank = (mime: string): number => {
        const lower = mime.toLowerCase()
        if (lower === 'audio/red') return 0
        if (lower === 'audio/opus') return 1
        return 10
      }
      const sortedAudio = [...aCaps.codecs].sort((a, b) => aRank(a.mimeType) - aRank(b.mimeType))
      for (const t of pc.getTransceivers()) {
        const isAudio =
          t.sender?.track?.kind === 'audio' || t.receiver?.track?.kind === 'audio'
        if (isAudio && typeof t.setCodecPreferences === 'function') {
          t.setCodecPreferences(sortedAudio)
        }
      }
    }
  } catch {
    // Graceful no-op
  }
}

interface SdpPayloadInfo {
  pt: string
  codec: string // lowercase e.g. 'opus', 'red', 'av1', 'vp9', 'h264', 'rtx'
  apt?: string
}

function parseSectionPayloads(lines: string[]): Map<string, SdpPayloadInfo> {
  const map = new Map<string, SdpPayloadInfo>()
  for (const line of lines) {
    const rtp = /^a=rtpmap:(\d+)\s+([^/\s]+)/i.exec(line)
    if (rtp) {
      const pt = rtp[1]!
      const codec = rtp[2]!.toLowerCase()
      const existing = map.get(pt)
      map.set(pt, { pt, codec, apt: existing?.apt })
    }
  }
  for (const line of lines) {
    const fmtp = /^a=fmtp:(\d+)\s+(.+)$/i.exec(line)
    if (fmtp) {
      const pt = fmtp[1]!
      const aptMatch = /\bapt=(\d+)\b/i.exec(fmtp[2]!)
      if (aptMatch) {
        const info = map.get(pt)
        if (info) info.apt = aptMatch[1]!
      }
    }
  }
  return map
}

function reorderMLinePayloads(mLine: string, newOrder: string[]): string {
  const parts = mLine.trim().split(/\s+/)
  if (parts.length <= 4) return mLine
  const prefix = parts.slice(0, 3)
  const existing = parts.slice(3)
  const existingSet = new Set(existing)
  const merged: string[] = []
  for (const pt of newOrder) {
    if (existingSet.has(pt) && !merged.includes(pt)) {
      merged.push(pt)
    }
  }
  for (const pt of existing) {
    if (!merged.includes(pt)) {
      merged.push(pt)
    }
  }
  return [...prefix, ...merged].join(' ')
}

function upsertFmtpParam(fmtpValue: string, key: string, value: string): string {
  const re = new RegExp(`(^|;\\s*)${key}=[^;]*`, 'i')
  if (re.test(fmtpValue)) {
    return fmtpValue.replace(re, `$1${key}=${value}`)
  }
  const trimmed = fmtpValue.trim().replace(/;+$/, '')
  return trimmed ? `${trimmed};${key}=${value}` : `${key}=${value}`
}

/**
 * Enhances a local SDP offer/answer safely before setLocalDescription():
 * - Enables Opus In-Band FEC (`useinbandfec=1`), DTX (`usedtx=1`), mono speech bitrate cap
 * - Prioritizes RFC 2198 `audio/red` before `audio/opus` when supported by the engine
 * - Reorders `m=video` payloads on offerers (vital for legacy Chromium 83 where
 *   setCodecPreferences is skipped), keeping each codec's `rtx` payload paired.
 */
export function enhanceSdpForWeakNetwork(
  rawSdp: string,
  options: {
    strategy: CodecStrategy
    reorderVideo: boolean
    isLan?: boolean
  },
): string {
  if (!rawSdp) return rawSdp
  const eol = rawSdp.includes('\r\n') ? '\r\n' : '\n'
  const lines = rawSdp.split(/\r?\n/)

  // Split into session header + media sections
  const sections: string[][] = []
  let current: string[] = []
  for (const line of lines) {
    if (line.startsWith('m=')) {
      sections.push(current)
      current = [line]
    } else {
      current.push(line)
    }
  }
  sections.push(current)

  const targetVideoNames =
    options.strategy === 'power_save'
      ? ['h265', 'hevc', 'h264', 'av1', 'vp9', 'vp8']
      : ['av1', 'vp9', 'h265', 'hevc', 'h264', 'vp8']

  for (let sIdx = 1; sIdx < sections.length; sIdx++) {
    const sec = sections[sIdx]!
    const mLine = sec[0] || ''
    const payloads = parseSectionPayloads(sec)

    if (mLine.startsWith('m=audio ')) {
      const redPts: string[] = []
      const opusPts: string[] = []
      payloads.forEach((info) => {
        if (info.codec === 'red') redPts.push(info.pt)
        if (info.codec === 'opus') opusPts.push(info.pt)
      })

      // Prioritize RED -> Opus
      if (redPts.length > 0 || opusPts.length > 0) {
        sec[0] = reorderMLinePayloads(mLine, [...redPts, ...opusPts])
      }

      // Enhance Opus fmtp with In-Band FEC + DTX + optimal weak-network voice parameters
      const targetBitrate = options.isLan ? '64000' : '36000'
      for (const opusPt of opusPts) {
        let foundFmtp = false
        for (let i = 1; i < sec.length; i++) {
          const line = sec[i]!
          const match = new RegExp(`^a=fmtp:${opusPt}\\s+(.+)$`, 'i').exec(line)
          if (match) {
            let val = match[1]!
            val = upsertFmtpParam(val, 'useinbandfec', '1')
            val = upsertFmtpParam(val, 'usedtx', '1')
            val = upsertFmtpParam(val, 'maxaveragebitrate', targetBitrate)
            val = upsertFmtpParam(val, 'stereo', '0')
            sec[i] = `a=fmtp:${opusPt} ${val}`
            foundFmtp = true
            break
          }
        }
        if (!foundFmtp) {
          const rtpIdx = sec.findIndex((l) => new RegExp(`^a=rtpmap:${opusPt}\\s+`, 'i').test(l))
          const insertLine = `a=fmtp:${opusPt} minptime=10;useinbandfec=1;usedtx=1;maxaveragebitrate=${targetBitrate};stereo=0`
          if (rtpIdx >= 0) {
            sec.splice(rtpIdx + 1, 0, insertLine)
          } else {
            sec.push(insertLine)
          }
        }
      }
    } else if (mLine.startsWith('m=video ') && options.reorderVideo) {
      const byCodec = new Map<string, string[]>()
      const rtxByApt = new Map<string, string[]>()
      const fecPts: string[] = []

      payloads.forEach((info) => {
        if (info.codec === 'rtx' && info.apt) {
          const arr = rtxByApt.get(info.apt) || []
          arr.push(info.pt)
          rtxByApt.set(info.apt, arr)
        } else if (info.codec === 'red' || info.codec === 'ulpfec' || info.codec === 'flexfec-03') {
          fecPts.push(info.pt)
        } else {
          const arr = byCodec.get(info.codec) || []
          arr.push(info.pt)
          byCodec.set(info.codec, arr)
        }
      })

      const ordered: string[] = []
      for (const name of targetVideoNames) {
        const pts = byCodec.get(name) || []
        for (const pt of pts) {
          ordered.push(pt)
          const rtx = rtxByApt.get(pt)
          if (rtx) ordered.push(...rtx)
        }
      }
      ordered.push(...fecPts)
      if (ordered.length > 0) {
        sec[0] = reorderMLinePayloads(mLine, ordered)
      }
    }
  }

  return sections.map((s) => s.join(eol)).join(eol)
}

/**
 * Inspects an active negotiated SDP (remote or local) to report truthful
 * weak-network protection status (RED, Opus FEC/DTX, Video RTX/FEC).
 */
export function inspectNegotiatedProtection(sdp?: string | null): NegotiatedProtectionFlags {
  if (!sdp) {
    return { audioRed: false, audioFec: false, audioDtx: false, videoRtx: false, videoFec: false }
  }
  const lines = sdp.split(/\r?\n/)
  let curMedia: 'none' | 'audio' | 'video' = 'none'
  let audioRed = false
  let audioFec = false
  let audioDtx = false
  let videoRtx = false
  let videoFec = false

  for (const line of lines) {
    if (line.startsWith('m=audio ')) {
      curMedia = 'audio'
      continue
    }
    if (line.startsWith('m=video ')) {
      curMedia = 'video'
      continue
    }
    if (line.startsWith('m=')) {
      curMedia = 'none'
      continue
    }

    if (curMedia === 'audio') {
      if (/^a=rtpmap:\d+\s+red\//i.test(line)) audioRed = true
      if (/^a=fmtp:\d+.*useinbandfec=1/i.test(line)) audioFec = true
      if (/^a=fmtp:\d+.*usedtx=1/i.test(line)) audioDtx = true
    } else if (curMedia === 'video') {
      if (/^a=rtpmap:\d+\s+rtx\//i.test(line)) videoRtx = true
      if (/^a=rtpmap:\d+\s+(ulpfec|flexfec-03|red)\//i.test(line)) videoFec = true
    }
  }

  return { audioRed, audioFec, audioDtx, videoRtx, videoFec }
}
