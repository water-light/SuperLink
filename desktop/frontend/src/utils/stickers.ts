export interface BuiltinSticker {
  id: string
  emoji: string
  label: string
  bg: string
}

export interface CustomSticker {
  id: string
  dataUrl: string
  label?: string
  createdAt: number
}

export interface EmojiCategory {
  id: string
  name: string
  icon: string
  items: string[]
}

export const BUILTIN_STICKERS: BuiltinSticker[] = [
  { id: 'st_ok', emoji: '👌', label: '收到', bg: 'linear-gradient(135deg, #3b82f6, #06b6d4)' },
  { id: 'st_like', emoji: '👍', label: '点赞', bg: 'linear-gradient(135deg, #f59e0b, #ef4444)' },
  { id: 'st_rocket', emoji: '🚀', label: '冲鸭', bg: 'linear-gradient(135deg, #6366f1, #8b5cf6)' },
  { id: 'st_hug', emoji: '🫶', label: '贴贴', bg: 'linear-gradient(135deg, #ec4899, #f43f5e)' },
  { id: 'st_laugh', emoji: '😂', label: '笑哭', bg: 'linear-gradient(135deg, #eab308, #f97316)' },
  { id: 'st_heart', emoji: '❤️', label: '比心', bg: 'linear-gradient(135deg, #f43f5e, #db2777)' },
  { id: 'st_fish', emoji: '🐟', label: '摸鱼中', bg: 'linear-gradient(135deg, #0ea5e9, #14b8a6)' },
  { id: 'st_boba', emoji: '🧋', label: '喝奶茶', bg: 'linear-gradient(135deg, #d97706, #b45309)' },
  { id: 'st_muscle', emoji: '💪', label: '加油', bg: 'linear-gradient(135deg, #10b981, #059669)' },
  { id: 'st_file', emoji: '📦', label: '已传文件', bg: 'linear-gradient(135deg, #2563eb, #4f46e5)' },
  { id: 'st_moon', emoji: '🌙', label: '晚安', bg: 'linear-gradient(135deg, #312e81, #6d28d9)' },
  { id: 'st_melon', emoji: '🍉', label: '吃瓜', bg: 'linear-gradient(135deg, #22c55e, #ef4444)' },
  { id: 'st_mindblown', emoji: '🤯', label: '震撼', bg: 'linear-gradient(135deg, #f97316, #dc2626)' },
  { id: 'st_cheers', emoji: '🥂', label: '干杯', bg: 'linear-gradient(135deg, #f59e0b, #eab308)' },
  { id: 'st_fire', emoji: '🔥', label: '太强了', bg: 'linear-gradient(135deg, #ef4444, #f97316)' },
  { id: 'st_sparkle', emoji: '✨', label: '没问题', bg: 'linear-gradient(135deg, #06b6d4, #6366f1)' },
]

export const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    id: 'smileys',
    name: '常用表情',
    icon: '😀',
    items: [
      '😀', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂',
      '😉', '😊', '🥰', '😍', '🤩', '😘', '😋', '😜',
      '🤪', '😎', '🤓', '🥳', '😏', '😒', '🙄', '😬',
      '🤔', '🤭', '🤫', '🤥', '😌', '😴', '🤤', '😷',
      '🤯', '🥺', '😭', '😤', '😡', '😱', '😳', '🫠',
    ],
  },
  {
    id: 'gestures',
    name: '手势互动',
    icon: '👍',
    items: [
      '👍', '👎', '👌', '✌️', '🤞', '🤟', '🤘', '🤙',
      '👏', '🙌', '🫶', '🤝', '🙏', '💪', '👋', '🫡',
      '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '💯',
      '🔥', '✨', '🎉', '🎊', '💥', '⚡', '💫', '✅',
    ],
  },
  {
    id: 'work',
    name: '办公极客',
    icon: '💻',
    items: [
      '💻', '📱', '🖥️', '⌨️', '🖱️', '📡', '🔗', '📎',
      '📁', '📂', '📄', '📊', '📌', '🔒', '🔑', '🚀',
      '⚙️', '🛠️', '🐛', '🧪', '📦', '📬', '🔔', '⏰',
      '☕', '🧋', '🍵', '🍕', '🍜', '🍔', '🍺', '🥂',
    ],
  },
  {
    id: 'animals',
    name: '萌宠自然',
    icon: '🐱',
    items: [
      '🐶', '🐱', '🐭', '🐹', '🐰', '🦊', '🐻', '🐼',
      '🐨', '🐯', '🦁', '🐮', '🐷', '🐸', '🐵', '🐔',
      '🐧', '🦆', '🦉', '🦄', '🐝', '🦋', '🐟', '🐳',
      '🌸', '🌹', '🌻', '🍀', '🌈', '☀️', '🌙', '⭐',
    ],
  },
]

const CUSTOM_STICKERS_KEY = 'superlink:custom-stickers:v1'
const RECENT_EMOJIS_KEY = 'superlink:recent-emojis:v1'
const MAX_CUSTOM_STICKERS = 40

export function loadCustomStickers(): CustomSticker[] {
  try {
    const raw = localStorage.getItem(CUSTOM_STICKERS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function saveCustomStickers(list: CustomSticker[]) {
  try {
    localStorage.setItem(CUSTOM_STICKERS_KEY, JSON.stringify(list.slice(0, MAX_CUSTOM_STICKERS)))
  } catch {
    // ignore storage quota errors
  }
}

export function loadRecentEmojis(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_EMOJIS_KEY)
    if (!raw) return ['😂', '👍', '👌', '❤️', '🚀', '🔥', '🙏', '✨']
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : ['😂', '👍', '👌', '❤️', '🚀', '🔥']
  } catch {
    return ['😂', '👍', '👌', '❤️', '🚀', '🔥']
  }
}

export function recordRecentEmoji(emoji: string): string[] {
  const prev = loadRecentEmojis().filter((e) => e !== emoji)
  const next = [emoji, ...prev].slice(0, 16)
  try {
    localStorage.setItem(RECENT_EMOJIS_KEY, JSON.stringify(next))
  } catch {
    // ignore
  }
  return next
}

export function parseStickerPayload(raw: string): BuiltinSticker | null {
  try {
    const p = JSON.parse(raw) as Partial<BuiltinSticker>
    if (p && typeof p.emoji === 'string' && typeof p.label === 'string') {
      return {
        id: p.id || 'st_custom',
        emoji: p.emoji,
        label: p.label,
        bg: p.bg || 'linear-gradient(135deg, #3b82f6, #6366f1)',
      }
    }
  } catch {
    // ignore
  }
  return null
}

/**
 * Converts a picked image File into a lightweight DataURL sticker.
 * Animated GIFs under 450KB are kept intact so GIF memes animate natively!
 * Other images are resized to <= 260px WebP/JPEG for sub-10ms QUIC transmission.
 */
export async function encodeImageFileToStickerDataUrl(file: File): Promise<string> {
  if (file.type === 'image/gif' && file.size <= 450 * 1024) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(new Error('读取 GIF 失败'))
      reader.readAsDataURL(file)
    })
  }

  const objectUrl = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('图片解码失败'))
      el.src = objectUrl
    })

    const maxSide = 260
    let w = img.naturalWidth || img.width || 240
    let h = img.naturalHeight || img.height || 240
    if (w > maxSide || h > maxSide) {
      const ratio = maxSide / Math.max(w, h)
      w = Math.max(1, Math.round(w * ratio))
      h = Math.max(1, Math.round(h * ratio))
    }

    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 不可用')
    ctx.drawImage(img, 0, 0, w, h)

    // Prefer WebP for transparent/compact stickers; fall back to PNG/JPEG if unsupported
    const webp = canvas.toDataURL('image/webp', 0.84)
    if (webp.startsWith('data:image/webp')) {
      return webp
    }
    return canvas.toDataURL('image/jpeg', 0.85)
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

