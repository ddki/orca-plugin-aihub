import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from '../src/worker'

test('worker exposes status, settings, pairing and events without starting the server in tests', async () => {
  const host = mockHost({ settings: { enabled: false } })
  const worker = await mountWorker(main, { host })
  const initial = await worker.request('mobile.state')
  assert.equal(initial.pluginKey, 'local.mobile')
  assert.equal(initial.version, '1.0.1')
  assert.equal(initial.server.running, false)
  assert.equal(initial.devices.length, 0)
  assert.equal(initial.pairing.policy, 'code')
  assert.equal(initial.logs.some((line) => line.message.includes('auto-start skipped')), true)
  assert.deepEqual(worker.refusals, [])

  const firstPrefix = initial.pairing.ticketPrefix
  const regenerated = await worker.request('mobile.regenerate')
  assert.notEqual(regenerated.pairing.ticketPrefix, firstPrefix)

  const configured = await worker.request('mobile.config.set', {
    key: 'serverName',
    value: 'Phone Lab'
  })
  assert.equal(configured.hostName, 'Phone Lab')
  assert.equal(configured.settings.serverName, 'Phone Lab')
  assert.equal(host.data().settings.serverName, 'Phone Lab')

  await worker.request('mobile.config.set', { key: 'remoteApprovals', value: true })
  const state = await worker.request('mobile.state')
  assert.equal(state.settings.remoteApprovals, true)

  const beforeNotifications = host.callsOf('notifications.show').length
  await worker.emit('agent.status.changed', {
    workspaceId: null,
    paneKey: 'pane-1',
    terminalId: 'term-1',
    title: 'Demo agent',
    state: 'blocked',
    receivedAt: Date.now()
  })
  assert.equal(host.callsOf('notifications.show').length, beforeNotifications + 1)
  const afterEvent = await worker.request('mobile.state')
  assert.equal(afterEvent.activity.some((a) => a.kind === 'agent' && a.title.includes('Demo agent')), true)

  await worker.emit('workspace.created', {
    workspaceId: 'ws-1',
    workspaceListId: 'ws-1',
    kind: 'worktree',
    path: '/repo',
    branch: 'main'
  })
  await worker.emit('workspace.changed', { context: null })
  assert.deepEqual(worker.refusals, [])

  const check = await worker.request('mobile.selfCheck')
  assert.ok(check.checks.some((c) => c.id === 'e2ee' && c.ok))
  assert.ok(check.checks.some((c) => c.id === 'server' && c.ok === false))
  assert.ok(check.checks.some((c) => c.id === 'inbox' && c.ok))

  const cleared = await worker.request('mobile.logs.clear')
  assert.equal(cleared.logs.length, 0)

  await worker.deactivate()
})

test('worker toggles the real HTTP server on a free port and stops it again', async () => {
  const port = 52000 + Math.floor(Math.random() * 5000)
  const host = mockHost({
    settings: {
      enabled: false,
      lanPort: port,
      fixedPort: true,
      bindAddress: '127.0.0.1',
      lanEnabled: false
    }
  })
  const worker = await mountWorker(main, { host })
  const started = await worker.request('mobile.server.toggle', { enabled: true })
  assert.equal(started.server.running, true)
  assert.equal(started.server.port, port)
  assert.equal(started.pairing.lanUrl, `http://127.0.0.1:${port}`)
  assert.match(String(started.pairing.qrSvg), /^<svg/)
  const health = await fetch(`http://127.0.0.1:${port}/api/mobile/v1/health`).then((r) => r.json())
  assert.equal(health.ok, true)
  assert.equal(health.instanceId, started.identity.instanceId)

  const stopped = await worker.request('mobile.server.toggle', { enabled: false })
  assert.equal(stopped.server.running, false)
  assert.equal(stopped.settings.enabled, false)
  await worker.deactivate()
})

test('relay configure saves the URL and fallback, keeps an existing secret, and clears it on request', async () => {
  const host = mockHost({ settings: { enabled: false } })
  const worker = await mountWorker(main, { host })

  const first = await worker.request('mobile.relay.configure', {
    url: 'http://127.0.0.1:1',
    secret: 'super-secret',
    fallback: false
  })
  assert.equal(first.settings.relayUrl, 'http://127.0.0.1:1')
  assert.equal(first.settings.publicRelayFallback, false)
  assert.equal(first.relay.configured, true)
  assert.equal(host.data().secrets.relaySecret, 'super-secret')
  assert.equal(host.data().settings.relayUrl, 'http://127.0.0.1:1')

  const second = await worker.request('mobile.relay.configure', {
    url: 'http://127.0.0.1:1/',
    fallback: true
  })
  assert.equal(second.settings.relayUrl, 'http://127.0.0.1:1')
  assert.equal(second.settings.publicRelayFallback, true)
  assert.equal(host.data().secrets.relaySecret, 'super-secret')

  const cleared = await worker.request('mobile.relay.secret', { value: '' })
  assert.equal(cleared.settings.relayUrl, 'http://127.0.0.1:1')
  assert.notEqual(host.data().secrets.relaySecret, 'super-secret')

  const disabled = await worker.request('mobile.relay.configure', { url: '', fallback: false })
  assert.equal(disabled.settings.relayUrl, '')
  assert.equal(disabled.relay.configured, false)

  await worker.deactivate()
})
