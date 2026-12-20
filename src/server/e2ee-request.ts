// Protocol v2 request envelope guard, ported from dsh-mobile-plugin (MIT).
import crypto from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import * as e2ee from '../shared/e2ee'
import { ACCEPT_ENC_HEADER, compressPlain, decompressPlain } from '../shared/e2ee-plain'

export const TS_WINDOW_MS = 5 * 60 * 1000
export const NONCE_TABLE_SIZE = 256
export const MAX_SEALED_BODY = Math.ceil(16 * 1024 * 1024 * 4 / 3)
export const API_BASE = '/api/mobile/v1/'
const PRIVATE_QUERY_KEYS = ['path', 'query', 'refs'] as const

/** keyId -> nonce -> timestamp. GET requests are not recorded (retries reuse a nonce). */
const nonces = new Map<string, Map<string, number>>()

export function resetReplayTable(): void {
  nonces.clear()
}

export function evictExpiredNonces(table: Map<string, number>, now: number): void {
  for (const [key, stamp] of table) {
    if (now - stamp > TS_WINDOW_MS) table.delete(key)
  }
}

export function headerOf(req: IncomingMessage | { headers?: Record<string, unknown> }, name: string): string {
  const headers = req?.headers
  if (!headers || typeof headers !== 'object') return ''
  const target = name.toLowerCase()
  for (const [key, raw] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) continue
    const value = Array.isArray(raw) ? raw[0] : raw
    return typeof value === 'string' ? value : ''
  }
  return ''
}

export const isProto2 = (req: IncomingMessage): boolean => headerOf(req, 'x-dsh-proto').trim() === '2'

export function signedPath(req: IncomingMessage): string {
  const raw = String(req.url || '/')
  const at = raw.indexOf('?')
  const pathname = at >= 0 ? raw.slice(0, at) : raw
  const hit = pathname.indexOf(API_BASE)
  return hit >= 0 ? pathname.slice(hit) : pathname
}

export function signedQuery(req: IncomingMessage): string {
  const raw = String(req.url || '')
  const at = raw.indexOf('?')
  return at >= 0 ? raw.slice(at) : ''
}

export function readRawBody(req: IncomingMessage, maxBytes = MAX_SEALED_BODY): Promise<Buffer> {
  const method = String(req.method || 'GET').toUpperCase()
  const headers = req.headers || {}
  if ((method === 'GET' || method === 'HEAD') && !headers['content-length'] && !headers['transfer-encoding']) {
    return Promise.resolve(Buffer.alloc(0))
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        req.destroy()
        reject(new Error('too large'))
        return
      }
      chunks.push(Buffer.from(chunk))
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export type DeviceKeyRecord = {
  deviceKey: string
  deviceId?: string
  [key: string]: unknown
}

export type OpenRequestResult =
  | {
      ok: true
      body: unknown
      keys: ReturnType<typeof e2ee.deriveSessionKeys>
      device: DeviceKeyRecord
      request: { ts: number; nonce: string }
      rawBinary?: Buffer
      e2ee: true
    }
  | {
      ok: false
      status: number
      code: string
      extra?: Record<string, unknown>
    }

/**
 * Verifies and opens a v2 request. Mirrors dsh-mobile-plugin's envelope rules:
 * signatures cover ciphertext, PATH is relative to /api/mobile/v1/, QUERY is raw.
 */
export function openRequest(
  req: IncomingMessage,
  deps: { keyFor: (keyId: string) => DeviceKeyRecord | null },
  rawBody?: Buffer
): OpenRequestResult {
  const keyId = headerOf(req, 'x-dsh-key-id').trim()
  if (!keyId) {
    return { ok: false, status: 400, code: 'e2ee-bad-envelope', extra: { reason: 'missing x-dsh-key-id' } }
  }
  const record = deps.keyFor(keyId)
  if (!record || !record.deviceKey) return { ok: false, status: 401, code: 'e2ee-unknown-device' }

  let keys: ReturnType<typeof e2ee.deriveSessionKeys>
  try {
    keys = e2ee.deriveSessionKeys(Buffer.from(record.deviceKey, 'base64url'))
  } catch {
    return { ok: false, status: 401, code: 'e2ee-unknown-device' }
  }

  const ts = Number(headerOf(req, 'x-dsh-ts'))
  const nonce = headerOf(req, 'x-dsh-nonce').trim()
  const sig = headerOf(req, 'x-dsh-sig').trim()
  if (!Number.isFinite(ts) || !nonce || !sig) {
    return { ok: false, status: 400, code: 'e2ee-bad-envelope', extra: { reason: 'missing signature parts' } }
  }

  const method = String(req.method || 'GET').toUpperCase()
  const canonical = e2ee.canonicalString({
    method,
    path: signedPath(req),
    query: signedQuery(req),
    ts,
    nonce,
    bodyBytes: rawBody || Buffer.alloc(0)
  })
  if (!e2ee.verifySignature(keys.sig, canonical, sig)) {
    return { ok: false, status: 400, code: 'e2ee-bad-signature' }
  }

  const skew = Date.now() - ts
  if (Math.abs(skew) > TS_WINDOW_MS) {
    return { ok: false, status: 400, code: 'e2ee-clock-skew', extra: { serverTime: Date.now() } }
  }

  if (method !== 'GET') {
    let table = nonces.get(keyId)
    if (!table) {
      table = new Map()
      nonces.set(keyId, table)
    }
    if (table.has(nonce)) return { ok: false, status: 409, code: 'e2ee-replay' }
    table.set(nonce, ts)
    if (table.size > NONCE_TABLE_SIZE) evictExpiredNonces(table, Date.now())
  }

  const wire = headerOf(req, 'x-dsh-wire').trim().toLowerCase()
  if (wire === 'bin') {
    const uploadId = headerOf(req, 'x-dsh-upload-id').trim()
    const offsetText = headerOf(req, 'x-dsh-upload-offset').trim()
    if (!uploadId || !/^\d+$/.test(offsetText)) {
      return { ok: false, status: 400, code: 'e2ee-bad-envelope', extra: { reason: 'missing wire headers' } }
    }
    let plain: Buffer
    try {
      plain = e2ee.open(
        keys.up,
        rawBody || Buffer.alloc(0),
        e2ee.binChunkAad(method, signedPath(req), uploadId, offsetText)
      )
    } catch {
      return { ok: false, status: 400, code: 'e2ee-decrypt-failed' }
    }
    return { ok: true, body: undefined, keys, device: record, request: { ts, nonce }, rawBinary: plain, e2ee: true }
  }

  let body: unknown
  if (rawBody && rawBody.length > 0) {
    let envelope: { v?: unknown; c?: unknown }
    try {
      envelope = JSON.parse(rawBody.toString('utf8'))
    } catch {
      return { ok: false, status: 400, code: 'e2ee-bad-envelope' }
    }
    if (!envelope || Number(envelope.v) !== 2 || typeof envelope.c !== 'string') {
      return { ok: false, status: 400, code: 'e2ee-bad-envelope' }
    }
    let plain: Buffer
    try {
      plain = e2ee.open(keys.up, Buffer.from(envelope.c, 'base64'), e2ee.upAad(method, signedPath(req)))
    } catch {
      return { ok: false, status: 400, code: 'e2ee-decrypt-failed' }
    }
    try {
      body = JSON.parse(plain.toString('utf8'))
    } catch {
      return { ok: false, status: 400, code: 'e2ee-bad-envelope' }
    }
  }

  const params = headerOf(req, 'x-dsh-params').trim()
  if (params) {
    let decoded: Record<string, unknown>
    try {
      const plain = e2ee.open(keys.up, Buffer.from(params, 'base64'), e2ee.paramsAad(ts, nonce))
      decoded = JSON.parse(plain.toString('utf8'))
    } catch {
      return { ok: false, status: 400, code: 'e2ee-decrypt-failed' }
    }
    if (decoded && typeof decoded === 'object') {
      const moved: string[] = []
      for (const key of PRIVATE_QUERY_KEYS) {
        const value = decoded[key]
        if (typeof value !== 'string' || !value) continue
        moved.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
      }
      if (moved.length) {
        const raw = String(req.url || '')
        const at = raw.indexOf('?')
        const kept = at >= 0 ? raw.slice(at + 1) : ''
        const merged = kept ? `${kept}&${moved.join('&')}` : moved.join('&')
        req.url = `${at >= 0 ? raw.slice(0, at) : raw}?${merged}`
      }
    }
  }

  return { ok: true, body, keys, device: record, request: { ts, nonce }, e2ee: true }
}

export function wrapper(sealedWithNonce: Buffer, z?: string): { v: 2; z?: string; n: string; c: string } {
  const buf = Buffer.from(sealedWithNonce)
  return {
    v: 2,
    ...(z ? { z } : {}),
    n: buf.subarray(0, e2ee.NONCE_BYTES).toString('base64url'),
    c: buf.subarray(e2ee.NONCE_BYTES).toString('base64')
  }
}

export function unwrapper(wire: { n?: unknown; c?: unknown }): Buffer {
  return Buffer.concat([
    Buffer.from(String(wire.n ?? ''), 'base64url'),
    Buffer.from(String(wire.c ?? ''), 'base64')
  ])
}

function listMetaOf(payload: unknown): { ok: true; revision: string; generatedAt: number } | null {
  if (!payload || typeof payload !== 'object') return null
  const value = payload as Record<string, unknown>
  if (value.ok !== true) return null
  const revision = typeof value.revision === 'string' ? value.revision : ''
  const generatedAt = Number.isFinite(value.generatedAt) ? Number(value.generatedAt) : undefined
  if (!revision || generatedAt === undefined) return null
  return { ok: true, revision, generatedAt }
}

export type SealedResponse =
  | { v: 2; z?: string; n: string; c: string }
  | { ok: true; revision: string; generatedAt: number; env: { v: 2; z?: string; n: string; c: string } }
  | Record<string, unknown>

/**
 * Seals a response. 401/403/503 and business errors with a string `code` stay plaintext
 * so clients can read revocation, clock skew and envelope errors without a key.
 */
export function sealResponse(
  req: IncomingMessage,
  status: number,
  keys: ReturnType<typeof e2ee.deriveSessionKeys> | null,
  request: { ts: number; nonce: string } | null,
  payload: unknown
): SealedResponse {
  if (!keys || !request) return payload as Record<string, unknown>
  if (status === 401 || status === 403 || status === 503) return payload as Record<string, unknown>
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>
    if (obj.ok === false && typeof obj.code === 'string') return payload as Record<string, unknown>
  }
  const method = String(req.method || 'GET').toUpperCase()
  const aad = e2ee.downAad(method, signedPath(req), request.ts, request.nonce)
  const acceptEnc = headerOf(req, ACCEPT_ENC_HEADER)
  const sealBody = (body: unknown) => {
    const { payload: plain, z } = compressPlain(Buffer.from(JSON.stringify(body)), acceptEnc)
    return wrapper(e2ee.seal(keys.down, plain, aad), z)
  }
  const keep = listMetaOf(payload)
  if (keep) {
    const body = { ...(payload as Record<string, unknown>) }
    delete body.ok
    delete body.revision
    delete body.generatedAt
    return { ...keep, env: sealBody(body) }
  }
  return sealBody(payload)
}

export function makeFrameSealer(
  req: IncomingMessage,
  keys: ReturnType<typeof e2ee.deriveSessionKeys> | null,
  request: { ts: number; nonce: string } | null
): ((payload: unknown) => SealedResponse) | null {
  if (!keys || !request) return null
  const path = signedPath(req)
  const acceptEnc = headerOf(req, ACCEPT_ENC_HEADER)
  let seq = 0
  return (payload: unknown) => {
    seq += 1
    const { payload: plain, z } = compressPlain(Buffer.from(JSON.stringify(payload)), acceptEnc)
    const sealed = e2ee.seal(keys.down, plain, e2ee.sseAad(path, request.ts, request.nonce, seq))
    return wrapper(sealed, z)
  }
}
