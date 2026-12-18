import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.superlink.app',
  appName: 'SuperLink',
  webDir: 'dist',

  server: {
    url: 'http://localhost:5175',
    cleartext: true,
  },
}

export default config
