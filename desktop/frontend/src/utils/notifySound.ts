const SOUND_ENABLED_KEY = 'superlink-desktop:sound-alert:v1'
const POPUP_ENABLED_KEY = 'superlink-desktop:popup-alert:v1'

let sharedAudioCtx: AudioContext | null = null

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctor()
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => {})
  }
  return sharedAudioCtx
}

export function isSoundAlertEnabled(): boolean {
  try {
    return localStorage.getItem(SOUND_ENABLED_KEY) !== 'false'
  } catch {
    return true
  }
}

export function setSoundAlertEnabled(enabled: boolean) {
  try {
    localStorage.setItem(SOUND_ENABLED_KEY, String(enabled))
  } catch {
    // ignore
  }
}

export function isPopupAlertEnabled(): boolean {
  try {
    return localStorage.getItem(POPUP_ENABLED_KEY) !== 'false'
  } catch {
    return true
  }
}

export function setPopupAlertEnabled(enabled: boolean) {
  try {
    localStorage.setItem(POPUP_ENABLED_KEY, String(enabled))
  } catch {
    // ignore
  }
}

/**
 * Plays a soft, crisp Apple/WeChat-style dual-tone notification chime (G5 -> C6)
 * using Web Audio API with zero external audio files.
 */
export function playIncomingMessageChime(): boolean {
  if (!isSoundAlertEnabled()) return false
  try {
    const ctx = getAudioContext()
    if (!ctx) return false
    const now = ctx.currentTime

    const notes = [
      { freq: 783.99, start: 0, dur: 0.16, peak: 0.16 }, // G5
      { freq: 1046.5, start: 0.085, dur: 0.24, peak: 0.14 }, // C6
    ]

    for (const n of notes) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(n.freq, now + n.start)

      gain.gain.setValueAtTime(0.0001, now + n.start)
      gain.gain.exponentialRampToValueAtTime(n.peak, now + n.start + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur)

      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + n.start)
      osc.stop(now + n.start + n.dur + 0.02)
    }
    return true
  } catch {
    return false
  }
}

