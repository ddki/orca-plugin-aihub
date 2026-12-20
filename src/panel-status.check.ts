import { defineCheck } from 'orca/testing'
import type { MobileSnapshot } from './shared/types'

function base(overrides: Partial<MobileSnapshot> = {}): MobileSnapshot {
  const now = Date.now()
  return {
    version: '1.0.0',
    pluginKey: 'local.mobile',
    identity: { instanceId: 'a1b2c3d4', createdAt: now - 86_400_000 },
    hostName: 'Studio-PC',
    hostPlatform: 'win32-x64',
    server: {
      running: true,
      starting: false,
      port: 51887,
      host: '0.0.0.0',
      urls: ['http://192.168.1.20:51887'],
      error: null,
      startedAt: now - 3_600_000
    },
    pairing: {
      policy: 'code',
      ticketPrefix: 'AbCdEf…',
      lanUrl: 'http://192.168.1.20:51887',
      publicUrl: null,
      preferredUrl: 'http://192.168.1.20:51887',
      qrPayload: 'http://192.168.1.20:51887/mobile/#pair=demo',
      qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      expiresAt: null
    },
    official: null,
    remote: null,
    devices: [
      {
        id: 'dev-1',
        name: 'iPhone 16 Pro',
        platform: 'ios',
        osVersion: '19.1',
        appVersion: '1.0.0',
        createdAt: now - 7_200_000,
        lastSeenAt: now - 20_000,
        expiresAt: now + 30 * 86_400_000,
        keyIdHint: '0011…6677',
        credentialHint: 'a1b2c3d4.179…',
        online: true,
        channel: 'lan'
      }
    ],
    relay: {
      configured: true,
      url: 'https://relay.example.com',
      connected: true,
      connecting: false,
      lastConnectedAt: now - 60_000,
      lastError: null,
      polls: 12,
      instanceId: 'a1b2c3d4',
      publicUrl: 'https://relay.example.com/r/a1b2c3d4'
    },
    tunnel: { provider: 'off', running: false, url: null, error: null, startedAt: null },
    stats: {
      startedAt: now - 3_600_000,
      pairings: 1,
      requests: 120,
      failedAuth: 0,
      lastRequestAt: now - 5_000,
      bytesIn: 2048,
      bytesOut: 8192
    },
    settings: {
      enabled: true,
      lanEnabled: true,
      lanPort: 51887,
      fixedPort: false,
      bindAddress: '0.0.0.0',
      serverName: '',
      pairingPolicy: 'code',
      relayUrl: 'https://relay.example.com',
      publicRelayFallback: true,
      tunnelProvider: 'off',
      cloudflaredPath: 'cloudflared',
      frpcPath: 'frpc',
      frpcConfig: '',
      notifications: true,
      remoteApprovals: false,
      maxUploadMb: 50
    },
    inbox: { dir: 'C:\\Users\\demo\\plugins-data\\local.mobile\\inbox', count: 2, bytes: 4096 },
    features: [
      { id: 'e2ee', title: 'E2EE protocol v2', description: 'Encrypted envelopes', status: 'ready' }
    ],
    logs: [{ at: now - 1000, level: 'info', message: 'mobile server listening' }],
    activity: [
      { at: now - 20_000, kind: 'pairing', title: 'New device paired: iPhone 16 Pro' },
      { at: now - 5000, kind: 'session', title: 'Message sent' }
    ],
    updatedAt: now,
    ...overrides
  }
}

export default defineCheck({
  running: {
    settings: { enabled: false },
    requests: { 'mobile.state': base() }
  },
  stopped: {
    settings: { enabled: false },
    requests: {
      'mobile.state': base({
        server: {
          running: false,
          starting: false,
          port: null,
          host: '0.0.0.0',
          urls: [],
          error: null,
          startedAt: null
        },
        pairing: {
          policy: 'deny',
          ticketPrefix: 'XyZ123…',
          lanUrl: null,
          publicUrl: null,
          preferredUrl: null,
          qrPayload: null,
          qrSvg: null,
          expiresAt: null
        },
        devices: [],
        relay: {
          configured: false,
          url: '',
          connected: false,
          connecting: false,
          lastConnectedAt: null,
          lastError: null,
          polls: 0,
          instanceId: 'a1b2c3d4',
          publicUrl: null
        },
        activity: [],
        inbox: { dir: 'C:\\Users\\demo\\plugins-data\\local.mobile\\inbox', count: 0, bytes: 0 }
      })
    }
  }
})
