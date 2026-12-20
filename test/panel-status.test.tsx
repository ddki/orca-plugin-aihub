import { assert, mockHost, mount, test } from 'orca/testing'
import type { MobileSnapshot } from '../src/shared/types'
import * as panel from '../src/panel-status'

function snapshot(running: boolean): MobileSnapshot {
  const now = Date.now()
  return {
    version: '1.0.0',
    pluginKey: 'local.mobile',
    identity: { instanceId: 'a1b2c3d4', createdAt: now },
    hostName: 'Test Host',
    hostPlatform: 'win32-x64',
    server: {
      running,
      starting: false,
      port: running ? 51887 : null,
      host: '0.0.0.0',
      urls: running ? ['http://192.168.1.10:51887'] : [],
      error: null,
      startedAt: running ? now : null
    },
    pairing: {
      policy: 'code',
      ticketPrefix: 'AbCdEf…',
      lanUrl: running ? 'http://192.168.1.10:51887' : null,
      publicUrl: null,
      preferredUrl: running ? 'http://192.168.1.10:51887' : null,
      qrPayload: running ? 'http://192.168.1.10:51887/mobile/#pair=demo' : null,
      qrSvg: running ? '<svg xmlns="http://www.w3.org/2000/svg"/>' : null,
      expiresAt: null
    },
    official: null,
    remote: null,
    devices: [
      {
        id: 'dev-1',
        name: 'iPhone 16 Pro',
        platform: 'ios',
        createdAt: now - 1000,
        lastSeenAt: now,
        expiresAt: now + 1000,
        keyIdHint: '0011…6677',
        credentialHint: 'a1b2…',
        online: true,
        channel: 'lan'
      }
    ],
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
    tunnel: { provider: 'off', running: false, url: null, error: null, startedAt: null },
    stats: { startedAt: now, pairings: 1, requests: 2, failedAuth: 0, lastRequestAt: now, bytesIn: 0, bytesOut: 0 },
    settings: {
      enabled: running,
      lanEnabled: true,
      lanPort: 51887,
      fixedPort: false,
      bindAddress: '0.0.0.0',
      serverName: '',
      pairingPolicy: 'code',
      relayUrl: '',
      publicRelayFallback: true,
      tunnelProvider: 'off',
      cloudflaredPath: 'cloudflared',
      frpcPath: 'frpc',
      frpcConfig: '',
      notifications: true,
      remoteApprovals: false,
      maxUploadMb: 50
    },
    inbox: { dir: 'C:\\data\\inbox', count: 1, bytes: 12 },
    features: [{ id: 'e2ee', title: 'E2EE protocol v2', description: 'encrypted', status: 'ready' }],
    logs: [],
    activity: [{ at: now, kind: 'pairing', title: 'New device paired: iPhone 16 Pro' }],
    updatedAt: now
  }
}

test('status panel shows state and toggles the server', async () => {
  const running = snapshot(true)
  const stopped = snapshot(false)
  const host = mockHost({
    settings: { enabled: false },
    requests: {
      'mobile.state': running,
      'mobile.server.toggle': ({ enabled }) => (enabled ? running : stopped),
      'mobile.regenerate': { ...running, pairing: { ...running.pairing, ticketPrefix: 'ZyXwVu…' } }
    }
  })
  const view = await mount(panel, { host })
  assert.equal(view.find({ text: 'Running' })?.text, 'Running')
  assert.ok(view.find({ text: /iPhone 16 Pro/ }))
  assert.ok(view.find({ text: /http:\/\/192\.168\.1\.10:51887\/mobile\/#pair=demo/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])

  await view.press({ text: 'Stop server' })
  assert.equal(view.find({ text: 'Stopped' })?.text, 'Stopped')
  assert.ok(view.find({ text: /Mobile server is stopped/ }))
  assert.ok(view.find({ text: 'Start server' }))

  await view.press({ text: 'New pairing code' })
  assert.ok(view.find({ text: /ZyXwVu/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('status panel follows the Orca locale (zh-CN)', async () => {
  const stopped = snapshot(false)
  const host = mockHost({
    settings: { enabled: false },
    requests: { 'mobile.state': stopped }
  })
  const view = await mount(panel, { host, locale: 'zh-CN' })
  assert.ok(view.find({ text: '已停止' }))
  assert.ok(view.find({ text: '启动服务' }))
  assert.ok(view.find({ text: /已配对设备/ }))
  assert.ok(view.find({ text: /开启后即可接受手机连接/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
