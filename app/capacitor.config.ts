import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor wrapper for iPhone (and Android later).
 *
 * The app loads the live CRM from https://crm.aqtively.com inside a native shell,
 * so sign-in cookies, same-origin API calls and updates work without a second build.
 * webDir (web/dist) is the offline fallback bundle.
 *
 * Build on a Mac with Xcode:
 *   cd app && npm run build && npx cap sync ios && npx cap open ios
 */
const config: CapacitorConfig = {
  appId: 'com.aqtively.crm',
  appName: 'Aqtively CRM',
  webDir: 'web/dist',
  server: {
    url: 'https://crm.aqtively.com',
    cleartext: false,
    allowNavigation: ['crm.aqtively.com'],
  },
  ios: {
    contentInset: 'automatic',
    backgroundColor: '#0f1e3d',
  },
};

export default config;
