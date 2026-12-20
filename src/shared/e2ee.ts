// Byte-level protocol v2 primitives, ported from dsh-mobile-plugin (MIT).
// The test vector file test/e2ee-vectors.json is the cross-endian source of truth.
import crypto from 'node:crypto'

export const PROTO_VERSION = 2
export const ENVELOPE_VERSION = 2
export const NONCE_BYTES = 12
export const TAG_BYTES = 16
export const KEY_BYTES = 32
export const AEAD = 'aes-256-gcm'

export const b64url = (value: Buffer | Uint8Array): string => Buffer.from(value).toString('base64url')

export function unb64url(text: unknown): Buffer {
  const value = String(text ?? '')
  if (value !== '' && !/^[A-Za-z0-9_-]*={0,2}$/.test(value)) throw new Error('bad base64url')
  return Buffer.from(value, 'base64url')
}

export const b64 = (value: Buffer | Uint8Array): string => Buffer.from(value).toString('base64')

export function unb64(text: unknown): Buffer {
  const value = String(text ?? '')
  if (value !== '' && !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw new Error('bad base64')
  return Buffer.from(value, 'base64')
}

export function hkdf32(ikm: Buffer, salt: Buffer, info: string): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from(info, 'utf8'), KEY_BYTES))
}

/** One-time QR ticket -> pairing key, salted by the host instance id. */
export function derivePairKey(ticket: Buffer, instanceId: string): Buffer {
  return hkdf32(ticket, Buffer.from(String(instanceId), 'utf8'), 'dsh-pair-v2')
}

/** Device master key -> separate up / down encryption keys and a signing key. */
export function deriveSessionKeys(deviceKey: Buffer): { up: Buffer; down: Buffer; sig: Buffer } {
  return {
    up: hkdf32(deviceKey, Buffer.alloc(0), 'dsh-v2|up'),
    down: hkdf32(deviceKey, Buffer.alloc(0), 'dsh-v2|down'),
    sig: hkdf32(deviceKey, Buffer.alloc(0), 'dsh-v2|sig')
  }
}

/** Seal as nonce(12) || ciphertext || tag(16). */
export function sealWithNonce(key: Buffer, nonce: Buffer, plain: Buffer, aad?: string): Buffer {
  const cipher = crypto.createCipheriv(AEAD, key, nonce, { authTagLength: TAG_BYTES })
  if (aad) cipher.setAAD(Buffer.from(aad))
  return Buffer.concat([Buffer.from(nonce), cipher.update(plain), cipher.final(), cipher.getAuthTag()])
}

export function seal(key: Buffer, plain: Buffer, aad?: string): Buffer {
  return sealWithNonce(key, crypto.randomBytes(NONCE_BYTES), plain, aad)
}

/** Open nonce || ciphertext || tag; authentication failure throws and never returns plaintext. */
export function open(key: Buffer, sealed: Buffer, aad?: string): Buffer {
  const buf = Buffer.from(sealed)
  if (buf.length < NONCE_BYTES + TAG_BYTES) throw new Error('ciphertext too short')
  const nonce = buf.subarray(0, NONCE_BYTES)
  const body = buf.subarray(NONCE_BYTES, buf.length - TAG_BYTES)
  const tag = buf.subarray(buf.length - TAG_BYTES)
  const decipher = crypto.createDecipheriv(AEAD, key, nonce, { authTagLength: TAG_BYTES })
  if (aad) decipher.setAAD(Buffer.from(aad))
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(body), decipher.final()])
}

export const pairAad = (instanceId: string): string => `pair|v2|${instanceId}`
export const upAad = (method: string, path: string): string => `v2|up|${method}|${path}`
export const downAad = (method: string, path: string, ts: number, nonce: string): string =>
  `v2|down|${method}|${path}|${ts}|${nonce}`
export const sseAad = (path: string, ts: number, nonce: string, seq: number): string =>
  `v2|down|sse|${path}|${ts}|${nonce}|${seq}`
export const fileAad = (path: string, nonce: string, seq: number | string): string =>
  `v2|down|file|${path}|${nonce}|${seq}`
export const paramsAad = (ts: number, nonce: string): string => `v2|params|${ts}|${nonce}`
export const binChunkAad = (method: string, path: string, uploadId: string, offset: string): string =>
  `v2|up|${method}|${path}|${uploadId}|${offset}`

export type CanonicalInput = {
  method: string
  path: string
  query: string
  ts: number
  nonce: string
  bodyBytes?: Buffer
}

export function canonicalString(input: CanonicalInput): string {
  const digest = crypto.createHash('sha256').update(input.bodyBytes ?? Buffer.alloc(0)).digest('hex')
  return [
    'v2',
    String(input.method || 'GET').toUpperCase(),
    input.path,
    input.query || '',
    String(input.ts),
    input.nonce,
    digest
  ].join('\n')
}

export function sign(kSig: Buffer, canonical: string): string {
  return b64url(crypto.createHmac('sha256', kSig).update(Buffer.from(canonical, 'utf8')).digest())
}

export function verifySignature(kSig: Buffer, canonical: string, presented: unknown): boolean {
  let got: Buffer
  try {
    got = unb64url(presented)
  } catch {
    return false
  }
  if (got.length !== 32) return false
  const want = crypto.createHmac('sha256', kSig).update(Buffer.from(canonical, 'utf8')).digest()
  return crypto.timingSafeEqual(want, got)
}

export const randomBytes = (size: number): Buffer => crypto.randomBytes(size)
export const randomKey = (): Buffer => crypto.randomBytes(KEY_BYTES)
export const sha256Hex = (value: Buffer | string): string =>
  crypto.createHash('sha256').update(value).digest('hex')
