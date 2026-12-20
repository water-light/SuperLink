/**
 * Lightweight Web Audio synthesizer for call ringtones & ringback pulses.
 * IMPORTANT: Always closes AudioContext immediately on stopCallTone() so Android
 * MediaTek / WebView 83 never holds a stale STREAM_MUSIC AudioTrack open during
 * active WebRTC VOICE_COMMUNICATION calls.
 */

let audioCtx: AudioContext | null = null
let activeInterval: ReturnType<typeof setInterval> | null = null
let autoCloseTimer: ReturnType<typeof setTimeout> | null = null

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  if (!audioCtx || audioCtx.state === 'closed') {
    audioCtx = new Ctor()
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {})
  }
  return audioCtx
}

function closeCtxNow(): Promise<void> {
  if (autoCloseTimer) {
    clearTimeout(autoCloseTimer)
    autoCloseTimer = null
  }
  if (!audioCtx) return Promise.resolve()
  const c = audioCtx
  audioCtx = null
  try {
    return Promise.race([
      c.close().catch(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, 180)),
    ])
  } catch {
    return Promise.resolve()
  }
}

function playToneSequence(
  notes: Array<{ freq: number; start: number; dur: number; peak: number; type?: OscillatorType }>,
  closeAfterMs?: number,
) {
  try {
    const ctx = getCtx()
    if (!ctx) return
    const now = ctx.currentTime
    for (const n of notes) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = n.type || 'sine'
      osc.frequency.setValueAtTime(n.freq, now + n.start)

      gain.gain.setValueAtTime(0.0001, now + n.start)
      gain.gain.exponentialRampToValueAtTime(n.peak, now + n.start + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur)

      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + n.start)
      osc.stop(now + n.start + n.dur + 0.03)
    }
    if (closeAfterMs && closeAfterMs > 0) {
      if (autoCloseTimer) clearTimeout(autoCloseTimer)
      autoCloseTimer = setTimeout(() => {
        if (!activeInterval) {
          closeCtxNow()
        }
      }, closeAfterMs)
    }
  } catch {
    // Ignore autoplay/audio restriction errors
  }
}

export function stopCallTone(): Promise<void> {
  if (activeInterval) {
    clearInterval(activeInterval)
    activeInterval = null
  }
  return closeCtxNow()
}

export function startIncomingRingtone() {
  stopCallTone()
  const ring = () => {
    playToneSequence([
      { freq: 659.25, start: 0.0, dur: 0.16, peak: 0.16 },
      { freq: 880.0, start: 0.16, dur: 0.18, peak: 0.18 },
      { freq: 1046.5, start: 0.34, dur: 0.28, peak: 0.16 },
      { freq: 880.0, start: 0.68, dur: 0.16, peak: 0.14 },
      { freq: 1046.5, start: 0.86, dur: 0.3, peak: 0.15 },
    ])
  }
  ring()
  activeInterval = setInterval(ring, 2400)
}

export function startOutgoingRingback() {
  stopCallTone()
  const pulse = () => {
    playToneSequence([
      { freq: 440, start: 0, dur: 0.55, peak: 0.07 },
      { freq: 480, start: 0, dur: 0.55, peak: 0.05 },
    ])
  }
  pulse()
  activeInterval = setInterval(pulse, 2600)
}

export function playCallConnectedCue() {
  // Release Web Audio immediately so WebRTC VOICE_COMMUNICATION has exclusive HAL access
  stopCallTone()
}

export function playCallEndedCue() {
  stopCallTone()
  playToneSequence(
    [
      { freq: 523.25, start: 0, dur: 0.12, peak: 0.12 },
      { freq: 392.0, start: 0.11, dur: 0.2, peak: 0.1 },
    ],
    450,
  )
}
