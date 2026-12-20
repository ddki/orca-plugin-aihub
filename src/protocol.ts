// Shared panel <-> worker contract, merged into the `orca` module for both sides.
import type { LogLine, MobileSnapshot, PluginSettings } from './shared/types'
import type { OfficialDevice } from './shared/types'

export {}

declare module 'orca' {
  interface PluginRequests {
    'mobile.state': { output: MobileSnapshot }
    'mobile.regenerate': { output: MobileSnapshot }
    'mobile.server.toggle': { input: { enabled?: boolean }; output: MobileSnapshot }
    'mobile.server.restart': { output: MobileSnapshot }
    'mobile.config.set': { input: { key: keyof PluginSettings; value: unknown }; output: MobileSnapshot }
    'mobile.devices.revoke': { input: { id: string }; output: MobileSnapshot }
    'mobile.devices.revokeAll': { output: MobileSnapshot }
    'mobile.relay.reconnect': { output: MobileSnapshot }
    'mobile.relay.secret': { input: { value: string }; output: MobileSnapshot }
    'mobile.relay.configure': {
      input: { url: string; secret?: string; fallback?: boolean }
      output: MobileSnapshot
    }
    'mobile.selfCheck': {
      output: { ok: boolean; checks: { id: string; title: string; ok: boolean; detail: string }[] }
    }
    'mobile.logs.clear': { output: MobileSnapshot }
    'mobile.official.pair': { input: { rotate?: boolean }; output: MobileSnapshot }
    'mobile.official.devices': { output: { devices: OfficialDevice[]; error?: string } }
    'mobile.official.revoke': { input: { id: string }; output: { ok: boolean; error?: string } }
    'mobile.remote.pair': { input: { rotate?: boolean; address?: string }; output: MobileSnapshot }
    'mobile.openInbox': { output: { ok: boolean; path: string; error?: string } }
  }

  interface PluginPanelEvents {
    'mobile.state.changed': MobileSnapshot
    'mobile.log': LogLine
  }
}
