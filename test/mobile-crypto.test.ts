import { readFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import * as browserCrypto from '../mobile/crypto.js'

type Vectors = {
  inputs: Record<string, string>
  expect: Record<string, string>
}
const vectors = JSON.parse(readFileSync(new URL('./e2ee-vectors.json', import.meta.url), 'utf8')) as Vectors
const fromHex = (value: string): Uint8Array => Uint8Array.from(Buffer.from(value, 'hex'))
const asHex = (value: Uint8Array): string => Buffer.from(value).toString('hex')
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)

test('browser pure-JS crypto matches protocol v2 vectors on plain HTTP', async () => {
  const inputs = vectors.inputs
  const expect = vectors.expect
  const ticket = fromHex(inputs.ticket)
  const deviceKey = fromHex(inputs.deviceKey)
  assert.equal(asHex(browserCrypto.derivePairKey(ticket, inputs.instanceId)), expect.pairKey)
  const keys = browserCrypto.deriveSessionKeys(deviceKey)
  assert.equal(asHex(keys.up), expect.keyUp)
  assert.equal(asHex(keys.down), expect.keyDown)
  assert.equal(asHex(keys.sig), expect.keySig)

  const pairSealed = browserCrypto.sealBytes(
    browserCrypto.derivePairKey(ticket, inputs.instanceId),
    utf8(inputs.pairPlain),
    `pair|v2|${inputs.instanceId}`
  )
  assert.equal(
    new TextDecoder().decode(
      browserCrypto.openBytes(
        browserCrypto.derivePairKey(ticket, inputs.instanceId),
        pairSealed,
        `pair|v2|${inputs.instanceId}`
      )
    ),
    inputs.pairPlain
  )
  const openedUp = new TextDecoder().decode(
    browserCrypto.openBytes(keys.up, fromHex(expect.upSealed), 'v2|up|POST|/api/mobile/v1/session/send')
  )
  assert.equal(openedUp, inputs.bodyPlain)

  const envelope = JSON.stringify({ v: 2, c: Buffer.from(expect.upSealed, 'hex').toString('base64') })
  const canonical = await browserCrypto.canonicalString({
    method: 'POST',
    path: '/api/mobile/v1/session/send',
    query: '?fresh=1',
    ts: Number(inputs.requestTs),
    nonce: 'RERERERERERERERE',
    bodyBytes: utf8(envelope)
  })
  assert.equal(canonical, expect.canonical)
  assert.equal(browserCrypto.signCanonical(keys.sig, canonical), expect.signature)
})

test('pair link parsing handles web links, bare payloads and rejects garbage', () => {
  const payload = browserCrypto.b64url(utf8(JSON.stringify({ v: 1, u: 'http://192.168.1.10:51887', i: 'a1b2c3d4', t: 'x' })))
  const parsed = browserCrypto.parsePairLink(`http://192.168.1.10:51887/mobile/#pair=${payload}`)
  assert.deepEqual(parsed, { v: 1, u: 'http://192.168.1.10:51887', i: 'a1b2c3d4', t: 'x' })
  assert.deepEqual(browserCrypto.parsePairLink(payload), parsed)
  assert.throws(() => browserCrypto.parsePairLink('not a pairing link'))
  assert.throws(() => browserCrypto.parsePairLink('http://x/mobile/#pair=AAAA'))
})
