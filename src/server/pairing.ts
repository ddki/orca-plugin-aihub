import crypto from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import * as e2ee from '../shared/e2ee'
import type { ApiError, DeviceRecord, PairingPolicy, PublicDevice } from '../shared/types'
import { headerOf } from './e2ee-request'
import { errorMessage, type MobileStore } from './store'
import { systemUiLocale, uiText } from '../shared/ui-i18n'

export const DEVICE_KEY_RE = /^[A-Za-z0-9_-]{43}$/
export const KEY_ID_RE = /^[0-9a-f]{16}$/
export const CREDENTIAL_TTL_MS = 180 * 24 * 60 * 60 * 1000
const ONLINE_WINDOW_MS = 75 * 1000
const TOUCH_PERSIST_MS = 15 * 1000
const PAIR_WINDOW_MS = 60 * 1000
const PAIR_MAX_ATTEMPTS = 12

export type SealedPairOpened = {
  ok: true
  pairKey: Buffer
  device: Record<string, unknown>
  deviceKey: string
  keyId: string
}

export function openSealedPairRequest(input: {
  ticket: string
  instanceId: string
  sealed: string
  claimedInstanceId?: string
}): SealedPairOpened | { ok: false } {
  const ticket = typeof input.ticket === 'string' ? input.ticket : ''
  const instanceId = String(input.instanceId || '')
  if (!ticket || !instanceId) return { ok: false }
  const claimed = typeof input.claimedInstanceId === 'string' ? input.claimedInstanceId.trim() : ''
  if (claimed && claimed !== instanceId) return { ok: false }
  let pairKey: Buffer
  let plain: Buffer
  try {
    pairKey = e2ee.derivePairKey(Buffer.from(ticket, 'base64url'), instanceId)
    plain = e2ee.open(pairKey, Buffer.from(input.sealed, 'base64'), e2ee.pairAad(instanceId))
  } catch {
    return { ok: false }
  }
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(plain.toString('utf8'))
  } catch {
    return { ok: false }
  }
  if (!parsed || typeof parsed !== 'object') return { ok: false }
  const deviceKey = typeof parsed.deviceKey === 'string' ? parsed.deviceKey : ''
  const keyId = typeof parsed.keyId === 'string' ? parsed.keyId : ''
  if (!DEVICE_KEY_RE.test(deviceKey)) return { ok: false }
  if (!KEY_ID_RE.test(keyId)) return { ok: false }
  const device =
    parsed.device && typeof parsed.device === 'object' ? (parsed.device as Record<string, unknown>) : {}
  return { ok: true, pairKey, device, deviceKey, keyId }
}

export function sealPairResponse(
  pairKey: Buffer,
  instanceId: string,
  payload: Record<string, unknown>
): { ok: true; proto: 2; sealed: string } {
  const sealed = e2ee.seal(pairKey, Buffer.from(JSON.stringify(payload), 'utf8'), e2ee.pairAad(instanceId))
  return { ok: true, proto: 2, sealed: sealed.toString('base64') }
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex')
}

export function credentialToken(instanceId: string, expiresAt: number): string {
  return `${instanceId}.${expiresAt}.${crypto.randomBytes(24).toString('base64url')}`
}

function parseCookies(req: IncomingMessage): Record<string, string> {
  const raw = headerOf(req, 'cookie')
  const out: Record<string, string> = {}
  for (const part of raw.split(';')) {
    const at = part.indexOf('=')
    if (at < 0) continue
    const key = part.slice(0, at).trim()
    const value = part.slice(at + 1).trim()
    if (key) {
      try {
        out[key] = decodeURIComponent(value)
      } catch {
        out[key] = value
      }
    }
  }
  return out
}

export function extractCredential(req: IncomingMessage): string {
  const direct =
    headerOf(req, 'x-dsh-device-credential').trim() || headerOf(req, 'x-orca-device-credential').trim()
  if (direct) return direct
  const auth = headerOf(req, 'authorization').trim()
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim()
  const cookies = parseCookies(req)
  return (cookies.dsh_lan || cookies.orca_mobile || '').trim()
}

export type AuthResult =
  | { ok: true; device: DeviceRecord }
  | { ok: false; status: number; body: ApiError }

export type PairContext = {
  ip?: string
  channel?: string
  hostPlatform: string
  hostName: string
  lanUrls: string[]
  ipv6Candidates: string[]
}

export type PairOutcome =
  | { ok: true; status: 200; body: { ok: true; proto: 2; sealed: string } }
  | { ok: false; status: number; body: ApiError; headers?: Record<string, string> }

export class PairingManager {
  private attempts = new Map<string, number[]>()
  private lastTouchPersist = 0

  constructor(
    private readonly store: MobileStore,
    private readonly policy: () => PairingPolicy
  ) {}

  get instanceId(): string {
    return this.store.identity.instanceId
  }

  get ticket(): string {
    return this.store.pairing.ticket
  }

  regenerate(): void {
    this.store.rotateTicket()
    void this.store.savePairing()
    this.store.log('info', 'pairing ticket rotated')
    this.store.note('pairing', uiText(systemUiLocale(), 'activity.pairingRegenerated'))
  }

  rateLimited(ip: string): boolean {
    const now = Date.now()
    const list = (this.attempts.get(ip) || []).filter((t) => now - t < PAIR_WINDOW_MS)
    if (list.length >= PAIR_MAX_ATTEMPTS) {
      this.attempts.set(ip, list)
      return true
    }
    list.push(now)
    this.attempts.set(ip, list)
    if (this.attempts.size > 100) {
      for (const [key, stamps] of this.attempts) {
        if (!stamps.some((t) => now - t < PAIR_WINDOW_MS)) this.attempts.delete(key)
      }
    }
    return false
  }

  pair(rawBody: unknown, context: PairContext): PairOutcome {
    const body = rawBody && typeof rawBody === 'object' ? (rawBody as Record<string, unknown>) : null
    if (!body) {
      return { ok: false, status: 400, body: { ok: false, error: '请求体不是合法 JSON' } }
    }
    if (this.policy() === 'deny') {
      return {
        ok: false,
        status: 403,
        body: { ok: false, code: 'pairing-disabled', error: '这台电脑已关闭新设备配对' }
      }
    }
    if (typeof body.sealed !== 'string' || !body.sealed) {
      if ('proto' in body) {
        return {
          ok: false,
          status: 400,
          body: {
            ok: false,
            code: 'legacy-pairing-retired',
            error: '旧版二维码已停用，请在电脑面板重新生成二维码后扫码'
          }
        }
      }
      return {
        ok: false,
        status: 400,
        body: {
          ok: false,
          code: 'pairing-code-retired',
          error: '六位配对码已停用，请扫描电脑面板上的当前二维码'
        }
      }
    }
    if (context.ip && this.rateLimited(context.ip)) {
      return {
        ok: false,
        status: 429,
        body: { ok: false, error: '尝试过于频繁，请稍后再试' },
        headers: { 'retry-after': '60' }
      }
    }
    const opened = openSealedPairRequest({
      ticket: this.ticket,
      instanceId: this.instanceId,
      sealed: body.sealed,
      claimedInstanceId: typeof body.instanceId === 'string' ? body.instanceId : undefined
    })
    if (!opened.ok) {
      this.store.stats.failedAuth += 1
      this.store.saveStats()
      return { ok: false, status: 401, body: { ok: false, error: '配对码错误' } }
    }

    // The ticket is one-time: consume it before replying so a replayed QR cannot pair twice.
    const now = Date.now()
    const expiresAt = now + CREDENTIAL_TTL_MS
    const token = credentialToken(this.instanceId, expiresAt)
    const deviceInfo = opened.device
    const platform = cleanText(deviceInfo.platform, 32) || 'unknown'
    const model = cleanText(deviceInfo.model, 64)
    const name =
      cleanText(deviceInfo.name, 100) ||
      [platform === 'unknown' ? 'Phone' : titleCase(platform), model].filter(Boolean).join(' ')
    const record: DeviceRecord = {
      id: crypto.randomUUID(),
      name: name || 'Phone',
      platform,
      ...(cleanText(deviceInfo.osVersion, 64) ? { osVersion: cleanText(deviceInfo.osVersion, 64) } : {}),
      ...(cleanText(deviceInfo.appVersion, 64) ? { appVersion: cleanText(deviceInfo.appVersion, 64) } : {}),
      ...(model ? { model } : {}),
      keyId: opened.keyId,
      deviceKey: opened.deviceKey,
      tokenHash: hashToken(token),
      credentialHint: `${token.slice(0, Math.min(16, token.length))}…`,
      createdAt: now,
      lastSeenAt: now,
      ...(context.ip ? { lastIp: context.ip } : {}),
      expiresAt,
      ...(context.channel ? { channel: context.channel } : {})
    }
    this.store.devices.push(record)
    this.store.rotateTicket()
    this.store.stats.pairings += 1
    void this.store.saveDevices()
    void this.store.savePairing()
    this.store.saveStats()
    this.store.log('info', `paired new device ${record.name} (${record.platform}) from ${context.ip || 'unknown'}`)
    this.store.note(
      'pairing',
      uiText(systemUiLocale(), 'activity.devicePaired', { name: record.name }),
      `${record.platform} · ${context.ip || 'unknown'}`
    )

    const payload = {
      ok: true,
      proto: 2,
      instanceId: this.instanceId,
      token,
      cookie: `dsh_lan=${token}`,
      deviceId: record.id,
      deviceCredential: token,
      credentialExpiresAt: expiresAt,
      serverTime: now,
      hostPlatform: context.hostPlatform,
      hostName: context.hostName,
      lanUrls: context.lanUrls,
      ipv6Candidates: context.ipv6Candidates,
      pairingPolicy: this.policy()
    }
    return { ok: true, status: 200, body: sealPairResponse(opened.pairKey, this.instanceId, payload) }
  }

  authenticate(req: IncomingMessage): AuthResult {
    const token = extractCredential(req)
    if (!token) {
      return {
        ok: false,
        status: 401,
        body: { ok: false, code: 'unauthorized', error: '缺少或无效的移动 token' }
      }
    }
    const hash = hashToken(token)
    const device = this.store.devices.find((d) => d.tokenHash === hash)
    if (!device) {
      this.store.stats.failedAuth += 1
      this.store.saveStats()
      return {
        ok: false,
        status: 401,
        body: { ok: false, code: 'unauthorized', error: '缺少或无效的移动 token' }
      }
    }
    if (device.revokedAt) {
      return {
        ok: false,
        status: 401,
        body: { ok: false, code: 'device-revoked', error: '设备已解绑，请重新扫码配对' }
      }
    }
    const now = Date.now()
    if (device.expiresAt <= now) {
      return {
        ok: false,
        status: 401,
        body: { ok: false, code: 'device-expired', error: '设备授权已过期，请重新扫码配对' }
      }
    }
    device.lastSeenAt = now
    const channel = headerOf(req, 'x-orca-via').trim() || headerOf(req, 'x-dsh-via').trim()
    if (channel) device.channel = channel.slice(0, 32)
    if (now - this.lastTouchPersist > TOUCH_PERSIST_MS) {
      this.lastTouchPersist = now
      void this.store.saveDevices()
    }
    return { ok: true, device }
  }

  keyFor(keyId: string): DeviceRecord | null {
    const now = Date.now()
    const device = this.store.devices.find((d) => d.keyId === keyId && !d.revokedAt && d.expiresAt > now)
    return device && device.deviceKey ? device : null
  }

  revoke(deviceId: string): boolean {
    const device = this.store.devices.find((d) => d.id === deviceId && !d.revokedAt)
    if (!device) return false
    device.revokedAt = Date.now()
    device.deviceKey = ''
    void this.store.saveDevices()
    this.store.log('info', `revoked device ${device.name} (${device.id})`)
      this.store.note('security', uiText(systemUiLocale(), 'activity.deviceRevoked', { name: device.name }))
    return true
  }

  revokeAll(reason = 'revoked by host'): number {
    let count = 0
    const now = Date.now()
    for (const device of this.store.devices) {
      if (device.revokedAt) continue
      device.revokedAt = now
      device.deviceKey = ''
      count += 1
    }
    if (count) {
      void this.store.saveDevices()
      this.store.log('warn', `${reason}: revoked ${count} device(s)`)
      this.store.note('security', uiText(systemUiLocale(), 'activity.allDevicesRevoked', { count }))
    }
    return count
  }

  publicDevices(): PublicDevice[] {
    const now = Date.now()
    return this.store.devices
      .filter((d) => !d.revokedAt)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .map(({ deviceKey: _key, tokenHash: _hash, keyId, credentialHint, ...rest }) => ({
        ...rest,
        keyIdHint: `${keyId.slice(0, 4)}…${keyId.slice(-4)}`,
        credentialHint,
        online: now - rest.lastSeenAt < ONLINE_WINDOW_MS
      }))
  }
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
}

function titleCase(value: string): string {
  return value ? value[0].toUpperCase() + value.slice(1) : value
}

export function pairingUrlPayload(baseUrl: string, instanceId: string, ticket: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '')
  const encoded = Buffer.from(JSON.stringify({ v: 1, u: trimmed, i: instanceId, t: ticket }), 'utf8').toString(
    'base64url'
  )
  return `${trimmed}/mobile/#pair=${encoded}`
}

export function safeLogError(context: string, error: unknown): string {
  return `${context}: ${errorMessage(error)}`
}
