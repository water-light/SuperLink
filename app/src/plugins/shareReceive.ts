import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'

export interface SharedFileItem {
  name: string
  size: number
  mimeType: string
  uri: string
  localPath: string
}

export interface ShareReceivePayload {
  id: string
  action: 'SEND' | 'SEND_MULTIPLE'
  mimeType: string
  subject: string
  text: string
  files: SharedFileItem[]
  receivedAt: number
}

export interface ShareReceivePlugin {
  getPendingShare(): Promise<{ payload: ShareReceivePayload | null }>
  clearPendingShare(): Promise<void>
  addListener(
    eventName: 'shareReceived',
    listenerFunc: (payload: ShareReceivePayload) => void,
  ): Promise<PluginListenerHandle>
}

export const ShareReceive = registerPlugin<ShareReceivePlugin>('ShareReceive')

