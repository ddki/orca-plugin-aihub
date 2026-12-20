import type { IncomingMessage } from 'node:http'
import path from 'node:path'
import { assert, test } from 'orca/testing'
import * as e2ee from '../src/shared/e2ee'
import { PairingManager, pairingUrlPayload } from '../src/server/pairing'
import { MemoryKeyValueStore, MobileStore } from '../src/server/store'

function setup(policy: 'code' | 'deny' = 'code') {
  const store = new MobileStore(new MemoryKeyValueStore(), {
    dataDir: path.join(process.cwd(), '.orca-test-data', 'pairing')
  })
  store.identity = { instanceId: 'a1b2c3d4', createdAt: Date.now() }
  store.pairing = {
    ticket: e2ee.b64url(Buffer.alloc(32, 0x11)),
    createdAt: Date.now(),
    rotatedAt: Date.now()
  }
  const pairing = new PairingManager(store, () => policy)
  return { store, pairing }
}

function pairRequest(instanceId: string, ticket: string, deviceKey: Buffer, keyId: string) {
  const pairKey = e2ee.derivePairKey(Buffer.from(ticket, 'base64url'), instanceId)
  const sealed = e2ee.seal(
    pairKey,
    Buffer.from(
      JSON.stringify({
        deviceKey: e2ee.b64url(deviceKey),
        keyId,
        device: { name: 'Test Phone', platform: 'ios', osVersion: '19.1', appVersion: '1.0.0' }
      })
    ),
    e2ee.pairAad(instanceId)
  )
  return { pairKey, body: { instanceId, sealed: sealed.toString('base64') } }
}

function openPairResponse(pairKey: Buffer, instanceId: string, sealedBase64: string): Record<string, unknown> {
  return JSON.parse(
    e2ee.open(pairKey, Buffer.from(sealedBase64, 'base64'), e2ee.pairAad(instanceId)).toString('utf8')
  ) as Record<string, unknown>
}

const context = {
  ip: '192.168.1.50',
  channel: 'lan',
  hostPlatform: 'win32-x64',
  hostName: 'Test Host',
  lanUrls: ['http://192.168.1.10:51887'],
  ipv6Candidates: []
}

test('pairs a device, consumes the one-time ticket and decrypts the response', () => {
  const { store, pairing } = setup()
  const deviceKey = Buffer.alloc(32, 0x22)
  const { pairKey, body } = pairRequest(
    store.identity.instanceId,
    store.pairing.ticket,
    deviceKey,
    '0011223344556677'
  )
  const beforeTicket = store.pairing.ticket
  const outcome = pairing.pair(body, context)
  assert.ok(outcome.ok)
  if (!outcome.ok) return
  assert.equal(outcome.body.proto, 2)
  const decrypted = openPairResponse(pairKey, store.identity.instanceId, outcome.body.sealed)
  assert.equal(decrypted.ok, true)
  assert.equal(decrypted.proto, 2)
  assert.equal(decrypted.instanceId, 'a1b2c3d4')
  assert.equal(typeof decrypted.token, 'string')
  assert.match(String(decrypted.token), /^a1b2c3d4\.\d+\.[A-Za-z0-9_-]+$/)
  assert.equal(decrypted.deviceId, store.devices[0].id)
  assert.equal(String(decrypted.cookie), `dsh_lan=${String(decrypted.token)}`)
  assert.equal(store.devices.length, 1)
  assert.equal(store.devices[0].name, 'Test Phone')
  assert.equal(store.devices[0].keyId, '0011223344556677')
  assert.notEqual(store.pairing.ticket, beforeTicket)
  assert.equal(store.stats.pairings, 1)
  assert.equal(pairing.publicDevices().length, 1)
  assert.equal((pairing.publicDevices()[0] as unknown as Record<string, unknown>).deviceKey, undefined)
})

test('a consumed ticket cannot pair a second device', () => {
  const { store, pairing } = setup()
  const first = pairRequest(
    store.identity.instanceId,
    store.pairing.ticket,
    Buffer.alloc(32, 0x22),
    '0011223344556677'
  )
  const oldTicket = store.pairing.ticket
  assert.equal(pairing.pair(first.body, context).ok, true)
  const replay = pairRequest(store.identity.instanceId, oldTicket, Buffer.alloc(32, 0x33), '8899aabbccddeeff')
  const outcome = pairing.pair(replay.body, context)
  assert.equal(outcome.ok, false)
  if (!outcome.ok) assert.equal(outcome.status, 401)
  assert.equal(store.devices.length, 1)
})

test('legacy and manual pairing shapes are retired; deny policy blocks pairing', () => {
  const { store, pairing } = setup()
  const legacy = pairing.pair({ proto: 1 }, context)
  assert.equal(legacy.ok, false)
  if (!legacy.ok) {
    assert.equal(legacy.status, 400)
    assert.equal(legacy.body.code, 'legacy-pairing-retired')
  }
  const manual = pairing.pair({ code: '123456', instanceId: store.identity.instanceId }, context)
  assert.equal(manual.ok, false)
  if (!manual.ok) assert.equal(manual.body.code, 'pairing-code-retired')

  const denied = setup('deny')
  const req = pairRequest(
    denied.store.identity.instanceId,
    denied.store.pairing.ticket,
    Buffer.alloc(32, 0x22),
    '0011223344556677'
  )
  const outcome = denied.pairing.pair(req.body, context)
  assert.equal(outcome.ok, false)
  if (!outcome.ok) {
    assert.equal(outcome.status, 403)
    assert.equal(outcome.body.code, 'pairing-disabled')
  }
})

test('authenticates with headers, bearer and cookie; revocation and expiry are enforced', () => {
  const { store, pairing } = setup()
  const deviceKey = Buffer.alloc(32, 0x22)
  const { pairKey, body } = pairRequest(
    store.identity.instanceId,
    store.pairing.ticket,
    deviceKey,
    '0011223344556677'
  )
  const outcome = pairing.pair(body, context)
  assert.ok(outcome.ok)
  if (!outcome.ok) return
  const decrypted = openPairResponse(pairKey, store.identity.instanceId, outcome.body.sealed) as { token: string }
  const req = (headers: Record<string, string>): IncomingMessage => ({ headers } as unknown as IncomingMessage)

  const auth = pairing.authenticate(req({ 'x-dsh-device-credential': decrypted.token }))
  assert.ok(auth.ok)
  if (!auth.ok) return
  assert.equal(auth.device.name, 'Test Phone')
  assert.equal(pairing.keyFor(auth.device.keyId)?.id, auth.device.id)
  assert.ok(pairing.authenticate(req({ authorization: `Bearer ${decrypted.token}` })).ok)
  assert.ok(pairing.authenticate(req({ cookie: `dsh_lan=${decrypted.token}` })).ok)

  assert.equal(pairing.revoke(auth.device.id), true)
  const after = pairing.authenticate(req({ 'x-dsh-device-credential': decrypted.token }))
  assert.equal(after.ok, false)
  if (!after.ok) {
    assert.equal(after.status, 401)
    assert.equal(after.body.code, 'device-revoked')
  }
  assert.equal(pairing.keyFor(auth.device.keyId), null)
  assert.equal(pairing.publicDevices().length, 0)

  const missing = pairing.authenticate(req({}))
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.body.code, 'unauthorized')

  // Re-pair to test expiry with a fresh active device.
  const fresh = pairRequest(
    store.identity.instanceId,
    store.pairing.ticket,
    deviceKey,
    '8899aabbccddeeff'
  )
  const second = pairing.pair(fresh.body, context)
  assert.ok(second.ok)
  if (!second.ok) return
  const token2 = (
    openPairResponse(fresh.pairKey, store.identity.instanceId, second.body.sealed) as { token: string }
  ).token
  store.devices[store.devices.length - 1].expiresAt = Date.now() - 1
  const expired = pairing.authenticate(req({ 'x-dsh-device-credential': token2 }))
  assert.equal(expired.ok, false)
  if (!expired.ok) assert.equal(expired.body.code, 'device-expired')
})

test('pairing URL carries base URL, instance and one-time ticket in the fragment', () => {
  const url = pairingUrlPayload('http://192.168.1.10:51887/', 'a1b2c3d4', 'ticket-value')
  assert.match(url, /^http:\/\/192\.168\.1\.10:51887\/mobile\/#pair=/)
  const encoded = url.split('#pair=')[1]
  const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
  assert.deepEqual(payload, { v: 1, u: 'http://192.168.1.10:51887', i: 'a1b2c3d4', t: 'ticket-value' })
})
