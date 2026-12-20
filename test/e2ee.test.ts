import { readFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import * as e2ee from '../src/shared/e2ee'
import { compressPlain, decompressPlain } from '../src/shared/e2ee-plain'
import { unwrapper, wrapper } from '../src/server/e2ee-request'
import { openSealedPairRequest, sealPairResponse } from '../src/server/pairing'

type Vectors = {
  proto: number
  inputs: Record<string, string | number>
  expect: Record<string, string>
}
const vectors = JSON.parse(readFileSync(new URL('./e2ee-vectors.json', import.meta.url), 'utf8')) as Vectors
const hex = (value: string): Buffer => Buffer.from(value, 'hex')
const inputs = vectors.inputs
const expect = vectors.expect
const ticket = hex(String(inputs.ticket))
const deviceKey = hex(String(inputs.deviceKey))
const instanceId = String(inputs.instanceId)

test('protocol v2 key derivation matches the shared vectors', () => {
  assert.equal(e2ee.derivePairKey(ticket, instanceId).toString('hex'), expect.pairKey)
  const keys = e2ee.deriveSessionKeys(deviceKey)
  assert.equal(keys.up.toString('hex'), expect.keyUp)
  assert.equal(keys.down.toString('hex'), expect.keyDown)
  assert.equal(keys.sig.toString('hex'), expect.keySig)
})

test('pairing request opens and response seals with the vector bytes', () => {
  const pairKey = e2ee.derivePairKey(ticket, instanceId)
  const plain = e2ee.open(pairKey, hex(expect.pairSealed), e2ee.pairAad(instanceId))
  assert.equal(plain.toString('utf8'), inputs.pairPlain)

  const reopened = openSealedPairRequest({
    ticket: ticket.toString('base64url'),
    instanceId,
    sealed: hex(expect.pairSealed).toString('base64'),
    claimedInstanceId: instanceId
  })
  assert.ok(reopened.ok)
  if (reopened.ok) {
    assert.equal(reopened.deviceKey, e2ee.b64url(deviceKey))
    assert.equal(reopened.keyId, '0011223344556677')
    assert.equal(reopened.device.name, 'iPhone')
  }

  const sealedResponse = sealPairResponse(pairKey, instanceId, { ok: true, proto: 2, token: 'x' })
  const decrypted = JSON.parse(
    e2ee.open(pairKey, Buffer.from(sealedResponse.sealed, 'base64'), e2ee.pairAad(instanceId)).toString('utf8')
  )
  assert.deepEqual(decrypted, { ok: true, proto: 2, token: 'x' })
})

test('request seals with the fixed body nonce and decrypts', () => {
  const keys = e2ee.deriveSessionKeys(deviceKey)
  const sealed = e2ee.sealWithNonce(
    keys.up,
    hex(String(inputs.bodyNonce)),
    Buffer.from(String(inputs.bodyPlain), 'utf8'),
    e2ee.upAad(String(inputs.requestMethod), String(inputs.requestPath))
  )
  assert.equal(sealed.toString('hex'), expect.upSealed)
  const plain = e2ee.open(
    keys.up,
    hex(expect.upSealed),
    e2ee.upAad(String(inputs.requestMethod), String(inputs.requestPath))
  )
  assert.equal(plain.toString('utf8'), inputs.bodyPlain)
  const wire = wrapper(sealed)
  assert.equal(wire.v, 2)
  assert.equal(unwrapper(wire).toString('hex'), sealed.toString('hex'))
  assert.deepEqual(
    JSON.parse(
      e2ee
        .open(keys.up, unwrapper(wire), e2ee.upAad(String(inputs.requestMethod), String(inputs.requestPath)))
        .toString('utf8')
    ),
    JSON.parse(String(inputs.bodyPlain))
  )
})

test('response, params and signing vectors match byte for byte', () => {
  const keys = e2ee.deriveSessionKeys(deviceKey)
  const nonce = e2ee.b64url(hex(String(inputs.bodyNonce)))
  const down = e2ee.sealWithNonce(
    keys.down,
    hex(String(inputs.downNonce)),
    Buffer.from(String(inputs.responsePlain), 'utf8'),
    e2ee.downAad(String(inputs.requestMethod), String(inputs.requestPath), Number(inputs.requestTs), nonce)
  )
  assert.equal(down.toString('hex'), expect.downSealed)
  const params = e2ee.sealWithNonce(
    keys.up,
    hex(String(inputs.paramsNonce)),
    Buffer.from(String(inputs.paramsPlain), 'utf8'),
    e2ee.paramsAad(Number(inputs.requestTs), nonce)
  )
  assert.equal(params.toString('hex'), expect.paramsSealed)

  const envelope = JSON.stringify({ v: 2, c: hex(expect.upSealed).toString('base64') })
  const canonical = e2ee.canonicalString({
    method: String(inputs.requestMethod),
    path: String(inputs.requestPath),
    query: String(inputs.requestQuery),
    ts: Number(inputs.requestTs),
    nonce,
    bodyBytes: Buffer.from(envelope, 'utf8')
  })
  assert.equal(canonical, expect.canonical)
  assert.equal(e2ee.sign(keys.sig, canonical), expect.signature)
  assert.equal(e2ee.verifySignature(keys.sig, canonical, expect.signature), true)
  assert.equal(e2ee.verifySignature(keys.sig, `${canonical}x`, expect.signature), false)
})

test('tampering and bad encodings fail closed', () => {
  const keys = e2ee.deriveSessionKeys(deviceKey)
  const sealed = hex(expect.upSealed)
  const tampered = Buffer.from(sealed)
  tampered[tampered.length - 1] ^= 0x01
  assert.throws(() => e2ee.open(keys.up, tampered, e2ee.upAad('POST', '/api/mobile/v1/session/send')))
  assert.throws(() => e2ee.open(keys.up, Buffer.alloc(10), 'x'))
  assert.throws(() => e2ee.unb64url('not base64!'))
  assert.equal(
    openSealedPairRequest({
      ticket: ticket.toString('base64url'),
      instanceId,
      sealed: hex(expect.pairSealed).toString('base64'),
      claimedInstanceId: 'otherhost'
    }).ok,
    false
  )
  assert.equal(
    openSealedPairRequest({
      ticket: ticket.toString('base64url'),
      instanceId,
      sealed: Buffer.from('bad').toString('base64')
    }).ok,
    false
  )
})

test('plaintext gzip compression is opt-in and round-trips', () => {
  const text = JSON.stringify({ data: 'hello world '.repeat(200) })
  const plain = Buffer.from(text, 'utf8')
  const none = compressPlain(plain, '')
  assert.equal(none.z, undefined)
  assert.equal(none.payload.toString('utf8'), text)
  const gz = compressPlain(plain, 'g')
  assert.equal(gz.z, 'g')
  assert.ok(gz.payload.length < plain.length)
  assert.equal(decompressPlain(gz.payload, gz.z).toString('utf8'), text)
  assert.throws(() => decompressPlain(gz.payload, 'brotli'))
})

test('pairing rejects malformed device keys and key ids', () => {
  const pairKey = e2ee.derivePairKey(ticket, instanceId)
  const sealed = e2ee.seal(
    pairKey,
    Buffer.from(JSON.stringify({ deviceKey: 'short', keyId: '0011223344556677' })),
    e2ee.pairAad(instanceId)
  )
  assert.equal(
    openSealedPairRequest({
      ticket: ticket.toString('base64url'),
      instanceId,
      sealed: sealed.toString('base64')
    }).ok,
    false
  )
})
