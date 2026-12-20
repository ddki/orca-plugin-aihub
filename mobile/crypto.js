// Browser-side protocol v2 client. Pure-JS noble crypto works on plain HTTP LAN pages
// where WebCrypto.subtle is unavailable because the origin is not a secure context.
import { gcm, hkdf, sha256, hmac } from './vendor/noble.js'

export class MobileApiError extends Error {
  constructor(message, code = 'request_failed', status = 0, data = undefined) {
    super(message)
    this.name = 'MobileApiError'
    this.code = code
    this.status = status
    this.data = data
  }
}

const enc = new TextEncoder()
const dec = new TextDecoder()
const rng = globalThis.crypto || globalThis.msCrypto

export function utf8(text) {
  return enc.encode(String(text))
}

export function b64url(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let binary = ''
  for (let i = 0; i < arr.length; i++) binary += String.fromCharCode(arr[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function unb64url(text) {
  let value = String(text || '').replace(/-/g, '+').replace(/_/g, '/')
  while (value.length % 4) value += '='
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

export function b64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let binary = ''
  for (let i = 0; i < arr.length; i++) binary += String.fromCharCode(arr[i])
  return btoa(binary)
}

export function unb64(text) {
  const binary = atob(String(text || ''))
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

export function hex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function randomBytes(length) {
  if (!rng?.getRandomValues) throw new MobileApiError('Secure random generator is unavailable in this browser', 'no_rng')
  const out = new Uint8Array(length)
  rng.getRandomValues(out)
  return out
}

export function concatBytes(...parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function hkdf32(ikm, salt, info) {
  return hkdf(sha256, ikm, salt, utf8(info), 32)
}

export function derivePairKey(ticketBytes, instanceId) {
  return hkdf32(ticketBytes, utf8(instanceId), 'dsh-pair-v2')
}

export function deriveSessionKeys(deviceKeyBytes) {
  return {
    up: hkdf32(deviceKeyBytes, new Uint8Array(0), 'dsh-v2|up'),
    down: hkdf32(deviceKeyBytes, new Uint8Array(0), 'dsh-v2|down'),
    sig: hkdf32(deviceKeyBytes, new Uint8Array(0), 'dsh-v2|sig')
  }
}

/** Seals as nonce(12) || ciphertext || tag(16). */
export function sealBytes(key, plain, aad) {
  const nonce = randomBytes(12)
  const cipher = gcm(key, nonce, utf8(aad)).encrypt(plain instanceof Uint8Array ? plain : utf8(plain))
  return concatBytes(nonce, cipher)
}

export function openBytes(key, sealed, aad) {
  if (sealed.length < 28) throw new Error('ciphertext too short')
  const nonce = sealed.subarray(0, 12)
  const body = sealed.subarray(12)
  return gcm(key, nonce, utf8(aad)).decrypt(body)
}

export function signCanonical(sigKey, canonical) {
  return b64url(hmac(sha256, sigKey, utf8(canonical)))
}

function sha256Hex(bytes) {
  return hex(sha256(bytes))
}

export async function canonicalString({ method, path, query, ts, nonce, bodyBytes }) {
  const digest = sha256Hex(bodyBytes || new Uint8Array(0))
  return ['v2', String(method || 'GET').toUpperCase(), path, query || '', String(ts), nonce, digest].join('\n')
}

export async function decompressBytes(bytes, z) {
  if (z === undefined || z === null || z === '') return bytes
  if (z !== 'g') throw new Error(`unknown compression ${z}`)
  if (typeof DecompressionStream !== 'function') throw new Error('gzip response not supported in this browser')
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function parseWire(wire, key, aad) {
  if (!wire || Number(wire.v) !== 2 || typeof wire.n !== 'string' || typeof wire.c !== 'string') {
    throw new MobileApiError('Malformed encrypted envelope', 'bad_envelope')
  }
  const sealed = concatBytes(unb64url(wire.n), unb64(wire.c))
  const plain = openBytes(key, sealed, aad)
  const unpacked = await decompressBytes(plain, wire.z)
  return JSON.parse(dec.decode(unpacked))
}

function detectDeviceInfo() {
  const ua = navigator.userAgent || ''
  const platform = /iPhone|iPad|iPod/i.test(ua)
    ? 'ios'
    : /Android/i.test(ua)
      ? 'android'
      : /Windows/i.test(ua)
        ? 'windows'
        : /Mac OS X|Macintosh/i.test(ua)
          ? 'macos'
          : /Linux/i.test(ua)
            ? 'linux'
            : 'web'
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /CriOS|Chrome\//.test(ua)
      ? 'Chrome'
      : /FxiOS|Firefox\//.test(ua)
        ? 'Firefox'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser'
  const model = /iPhone/i.test(ua)
    ? 'iPhone'
    : /iPad/i.test(ua)
      ? 'iPad'
      : /Android/i.test(ua)
        ? 'Android device'
        : `${browser} on ${platform === 'web' ? 'Web' : platform}`
  return {
    name: `${model} · ${browser}`,
    platform,
    model,
    osVersion: '',
    appVersion: '1.0.1'
  }
}

export function parsePairLink(text) {
  const raw = String(text || '').trim()
  if (!raw) throw new MobileApiError('Paste a pairing link or scan the desktop QR first', 'bad_pair_link')
  const decodePayload = (encoded) => {
    const trimmed = encoded.trim().replace(/^["']|["']$/g, '')
    let value
    try {
      value = JSON.parse(dec.decode(unb64url(trimmed)))
    } catch {
      try {
        value = JSON.parse(dec.decode(unb64(trimmed)))
      } catch {
        throw new MobileApiError('Pairing link is not valid', 'bad_pair_link')
      }
    }
    if (!value || typeof value !== 'object' || !value.u || !value.i || !value.t) {
      throw new MobileApiError('Pairing link is missing host, instance or ticket', 'bad_pair_link')
    }
    const base = String(value.u).replace(/\/+$/, '')
    if (!/^https?:\/\//i.test(base)) throw new MobileApiError('Pairing link has an unsupported address', 'bad_pair_link')
    return { v: 1, u: base, i: String(value.i), t: String(value.t) }
  }
  const hashAt = raw.indexOf('#pair=')
  if (hashAt >= 0) return decodePayload(raw.slice(hashAt + 6).split('&')[0])
  try {
    const parsed = new URL(raw)
    const queryPair = parsed.searchParams.get('pair')
    if (queryPair) return decodePayload(queryPair)
    if (parsed.protocol === 'orcamobile:') {
      const url = parsed.searchParams.get('url') || parsed.searchParams.get('base')
      const instanceId = parsed.searchParams.get('instance') || parsed.searchParams.get('instanceId')
      const ticket = parsed.searchParams.get('ticket')
      if (url && instanceId && ticket) {
        return { v: 1, u: String(url).replace(/\/+$/, ''), i: instanceId, t: ticket }
      }
    }
  } catch {
    /* maybe a bare payload */
  }
  if (/^[A-Za-z0-9_-]{20,}$/.test(raw)) return decodePayload(raw)
  throw new MobileApiError('Could not read the pairing link. Copy the full link from the desktop panel.', 'bad_pair_link')
}

export async function pairWithPayload(payload) {
  const instanceId = String(payload.i)
  const ticketBytes = unb64url(String(payload.t))
  if (ticketBytes.length !== 32) throw new MobileApiError('Pairing ticket has the wrong length', 'bad_pair_link')
  const pairKey = derivePairKey(ticketBytes, instanceId)
  const deviceKeyBytes = randomBytes(32)
  const deviceKey = b64url(deviceKeyBytes)
  const keyId = hex(randomBytes(8))
  const device = detectDeviceInfo()
  const plain = utf8(JSON.stringify({ deviceKey, keyId, device }))
  const sealed = sealBytes(pairKey, plain, `pair|v2|${instanceId}`)
  const base = String(payload.u).replace(/\/+$/, '')
  let response
  try {
    response = await fetch(`${base}/api/mobile/v1/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ instanceId, sealed: b64(sealed) })
    })
  } catch (error) {
    throw new MobileApiError(`Cannot reach ${base}. Keep the phone on the same Wi-Fi or check the relay. (${error.message})`, 'network_error')
  }
  let data = null
  try {
    data = await response.json()
  } catch {
    data = null
  }
  if (!response.ok || !data || !data.sealed) {
    throw new MobileApiError(data?.error || `Pairing failed (HTTP ${response.status})`, data?.code || 'pair_failed', response.status)
  }
  let payloadPlain
  try {
    payloadPlain = JSON.parse(dec.decode(openBytes(pairKey, unb64(data.sealed), `pair|v2|${instanceId}`)))
  } catch {
    throw new MobileApiError('Could not decrypt the pairing response', 'pair_failed')
  }
  if (!payloadPlain?.token) throw new MobileApiError('Pairing response did not include a device credential', 'pair_failed')
  return {
    baseUrl: base,
    instanceId: payloadPlain.instanceId || instanceId,
    token: payloadPlain.token,
    deviceKey,
    keyId,
    deviceId: payloadPlain.deviceId,
    deviceName: device.name,
    hostName: payloadPlain.hostName || guessHostName(base),
    hostPlatform: payloadPlain.hostPlatform || '',
    expiresAt: payloadPlain.credentialExpiresAt || null,
    createdAt: Date.now(),
    pairedBase: base
  }
}

function guessHostName(base) {
  try {
    return new URL(base).hostname
  } catch {
    return 'Computer'
  }
}

function normaliseBase(baseUrl) {
  return String(baseUrl || '').replace(/\/+$/, '')
}

export class MobileClient {
  constructor(credentials) {
    this.credentials = { ...credentials, baseUrl: normaliseBase(credentials.baseUrl) }
    this.keysPromise = null
    this.authError = null
  }

  setBaseUrl(baseUrl) {
    this.credentials.baseUrl = normaliseBase(baseUrl)
  }

  async keys() {
    if (!this.keysPromise) {
      this.keysPromise = Promise.resolve().then(() => deriveSessionKeys(unb64url(this.credentials.deviceKey)))
    }
    return this.keysPromise
  }

  async signedHeaders(method, signedPath, query, bodyBytes) {
    const keys = await this.keys()
    const ts = Date.now()
    const nonce = b64url(randomBytes(16))
    const canonical = await canonicalString({ method, path: signedPath, query, ts, nonce, bodyBytes })
    const signature = signCanonical(keys.sig, canonical)
    return {
      headers: {
        'x-dsh-proto': '2',
        'x-dsh-device-credential': this.credentials.token,
        'x-dsh-device': this.credentials.deviceId || '',
        'x-dsh-device-name': this.credentials.deviceName || '',
        'x-dsh-key-id': this.credentials.keyId,
        'x-dsh-ts': String(ts),
        'x-dsh-nonce': nonce,
        'x-dsh-sig': signature,
        'x-orca-via': 'web'
      },
      ts,
      nonce,
      keys
    }
  }

  async request(route, options = {}) {
    const method = String(options.method || 'GET').toUpperCase()
    const pathWithQuery = route.startsWith('/') ? route : `/${route}`
    const url = new URL(`${this.credentials.baseUrl}/api/mobile/v1${pathWithQuery}`)
    const signedPath = '/api/mobile/v1' + pathWithQuery.split('?')[0]
    const query = url.search
    const keys = await this.keys()
    let bodyText = ''
    if (options.body !== undefined) {
      const sealed = sealBytes(keys.up, utf8(JSON.stringify(options.body)), `v2|up|${method}|${signedPath}`)
      bodyText = JSON.stringify({ v: 2, c: b64(sealed) })
    }
    const signed = await this.signedHeaders(method, signedPath, query, utf8(bodyText))
    const headers = { ...signed.headers }
    if (bodyText) headers['content-type'] = 'application/json'
    let response
    try {
      response = await fetch(url, {
        method,
        headers,
        body: bodyText || undefined,
        signal: options.signal
      })
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      throw new MobileApiError(`Connection failed: ${error.message}`, 'network_error')
    }
    const text = await response.text()
    let json = null
    try {
      json = text ? JSON.parse(text) : {}
    } catch {
      json = null
    }
    if (!response.ok) {
      const error = new MobileApiError(
        json?.error || `HTTP ${response.status}`,
        json?.code || (response.status === 401 ? 'unauthorized' : 'http_error'),
        response.status,
        json
      )
      if (response.status === 401 && ['device-revoked', 'device-expired', 'unauthorized'].includes(error.code)) {
        this.authError = error
        this.onAuthError?.(error)
      }
      throw error
    }
    if (!json) throw new MobileApiError('Server returned a non-JSON response', 'bad_response', response.status)
    let decoded = json
    const responseAad = `v2|down|${method}|${signedPath}|${signed.ts}|${signed.nonce}`
    try {
      if (json.env) {
        const inner = await parseWire(json.env, signed.keys.down, responseAad)
        decoded = { ...inner, ok: json.ok, revision: json.revision, generatedAt: json.generatedAt }
      } else if (Number(json.v) === 2) {
        decoded = await parseWire(json, signed.keys.down, responseAad)
      }
    } catch (error) {
      throw new MobileApiError(`Could not decrypt server response: ${error.message}`, 'decrypt_failed', response.status)
    }
    if (decoded && decoded.ok === false) {
      throw new MobileApiError(decoded.error || 'Request failed', decoded.code || 'request_failed', response.status, decoded)
    }
    return decoded
  }

  get(route, options = {}) {
    return this.request(route, { ...options, method: 'GET' })
  }

  post(route, body = {}, options = {}) {
    return this.request(route, { ...options, method: 'POST', body })
  }

  async *streamSse(route, options = {}) {
    const pathWithQuery = route.startsWith('/') ? route : `/${route}`
    const url = new URL(`${this.credentials.baseUrl}/api/mobile/v1${pathWithQuery}`)
    const signedPath = '/api/mobile/v1' + pathWithQuery.split('?')[0]
    const { headers: baseHeaders, ts, nonce, keys } = await this.signedHeaders('GET', signedPath, url.search, new Uint8Array(0))
    const headers = { ...baseHeaders, accept: 'text/event-stream' }
    let response
    try {
      response = await fetch(url, { method: 'GET', headers, signal: options.signal })
    } catch (error) {
      if (error?.name === 'AbortError') return
      throw new MobileApiError(`Stream connection failed: ${error.message}`, 'network_error')
    }
    if (!response.ok) {
      let data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }
      const error = new MobileApiError(data?.error || `Stream failed (HTTP ${response.status})`, data?.code || 'stream_failed', response.status, data)
      if (response.status === 401 && ['device-revoked', 'device-expired', 'unauthorized'].includes(error.code)) {
        this.authError = error
        this.onAuthError?.(error)
      }
      throw error
    }
    if (!response.body) throw new MobileApiError('Streaming is not supported by this browser', 'stream_unsupported')
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let seq = 0
    const abort = () => {
      reader.cancel().catch(() => {})
    }
    options.signal?.addEventListener('abort', abort, { once: true })
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let boundary
        while ((boundary = buffer.search(/\r?\n\r?\n/)) >= 0) {
          const rawEvent = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary).replace(/^\r?\n\r?\n/, '')
          const dataLines = []
          for (const line of rawEvent.split(/\r?\n/)) {
            if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
          }
          if (!dataLines.length) continue
          let wire
          try {
            wire = JSON.parse(dataLines.join('\n'))
          } catch {
            continue
          }
          seq += 1
          const frame = await parseWire(wire, keys.down, `v2|down|sse|${signedPath}|${ts}|${nonce}|${seq}`)
          yield frame
        }
      }
    } finally {
      options.signal?.removeEventListener('abort', abort)
      try {
        await reader.cancel()
      } catch {
        /* ignore */
      }
    }
  }

  async uploadFile(file, options = {}) {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const maxMb = options.maxMb || 50
    if (bytes.length > maxMb * 1024 * 1024) throw new MobileApiError(`File is larger than ${maxMb} MB`, 'too_large')
    const chunkSize = 512 * 1024
    if (bytes.length <= chunkSize) {
      return this.post('/file/upload', {
        name: options.name || file.name || 'upload.bin',
        dataBase64: b64(bytes),
        ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
        ...(options.dir ? { path: options.dir } : {}),
        ...(options.kind ? { kind: options.kind } : {})
      })
    }
    const begin = await this.post('/upload/begin', {
      name: options.name || file.name || 'upload.bin',
      size: bytes.length,
      ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
      ...(options.dir ? { path: options.dir } : {}),
      ...(options.kind ? { kind: options.kind } : {})
    })
    const uploadId = begin.uploadId
    try {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        const slice = bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize))
        await this.post('/upload/chunk', { uploadId, offset, dataBase64: b64(slice) })
        options.onProgress?.(Math.min(1, (offset + slice.length) / bytes.length))
      }
      return await this.post('/upload/finish', { uploadId })
    } catch (error) {
      this.post('/upload/abort', { uploadId }).catch(() => {})
      throw error
    }
  }
}

export const protocol = {
  b64url,
  unb64url,
  b64,
  unb64,
  hex,
  derivePairKey,
  deriveSessionKeys,
  sealBytes,
  openBytes,
  canonicalString,
  signCanonical
}
