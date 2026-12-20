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

function closeCtxNow() {
  if (autoCloseTimer) {
    clearTimeout(autoCloseTimer)
    autoCloseTimer = null
  }
  if (audioCtx) {
    const c = audioCtx
    audioCtx = null
    try {
      void c.close().catch(() => {})
    } catch {
      // ignore
    }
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
    // Ignore autoplay errors
  }
}

export function stopCallTone() {
  if (activeInterval) {
    clearInterval(activeInterval)
    activeInterval = null
  }
  closeCtxNow()
}

export function startIncomingRingtone() {
  stopCallTone()
  const ring = () => {
    playToneSequence([
      { freq: 659.25, start: 0.0, dur: 0.16, peak: 0.14 },
      { freq: 880.0, start: 0.16, dur: 0.18, peak: 0.16 },
      { freq: 1046.5, start: 0.34, dur: 0.28, peak: 0.14 },
      { freq: 880.0, start: 0.68, dur: 0.16, peak: 0.12 },
      { freq: 1046.5, start: 0.86, dur: 0.3, peak: 0.13 },
    ])
  }
  ring()
  activeInterval = setInterval(ring, 2400)
}

export function startOutgoingRingback() {
  stopCallTone()
  const pulse = () => {
    playToneSequence([
      { freq: 440, start: 0, dur: 0.55, peak: 0.06 },
      { freq: 480, start: 0, dur: 0.55, peak: 0.045 },
    ])
  }
  pulse()
  activeInterval = setInterval(pulse, 2600)
}

export function playCallConnectedCue() {
  stopCallTone()
  playToneSequence(
    [
      { freq: 587.33, start: 0, dur: 0.11, peak: 0.1 },
      { freq: 880.0, start: 0.09, dur: 0.16, peak: 0.1 },
    ],
    400,
  )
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
