import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_SETTINGS,
  type ActivityEvent,
  type ApprovalRequest,
  type DeviceRecord,
  type Identity,
  type InboxFile,
  type LogLine,
  type PairingState,
  type PluginSettings,
  type Stats
} from '../shared/types'

export interface KeyValueStore {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  delete?(key: string): Promise<void>
}

export class MemoryKeyValueStore implements KeyValueStore {
  readonly data = new Map<string, unknown>()
  async get(key: string): Promise<unknown> {
    return this.data.has(key) ? structuredClone(this.data.get(key)) : null
  }
  async set(key: string, value: unknown): Promise<void> {
    this.data.set(key, structuredClone(value))
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key)
  }
}

const KEYS = {
  identity: 'mobile.identity',
  pairing: 'mobile.pairing',
  devices: 'mobile.devices',
  stats: 'mobile.stats',
  logs: 'mobile.logs',
  activity: 'mobile.activity',
  inbox: 'mobile.inbox',
  runtime: 'mobile.runtime'
} as const

const MAX_LOGS = 300
const MAX_ACTIVITY = 120

export type StoreOptions = {
  dataDir?: string
  log?: (level: LogLine['level'], message: string) => void
}

export function defaultDataDir(): string {
  if (process.env.ORCA_MOBILE_DATA_DIR) return process.env.ORCA_MOBILE_DATA_DIR
  const base =
    process.env.ORCA_USER_DATA_PATH ||
    (process.platform === 'win32'
      ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'orca')
      : process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library', 'Application Support', 'orca')
        : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'orca'))
  return path.join(base, 'plugins-data', 'local.mobile')
}

export class MobileStore {
  identity: Identity
  pairing: PairingState
  devices: DeviceRecord[] = []
  stats: Stats
  logs: LogLine[] = []
  activity: ActivityEvent[] = []
  inbox: InboxFile[] = []
  runtimePort: number | null = null
  settings: PluginSettings = { ...DEFAULT_SETTINGS }
  approvals: ApprovalRequest[] = []
  readonly dataDir: string
  readonly inboxDir: string
  readonly uploadsDir: string
  private loaded = false
  private writeChains = new Map<string, Promise<void>>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private queued = new Map<string, unknown>()
  private readonly logSink?: (level: LogLine['level'], message: string) => void

  constructor(private readonly kv: KeyValueStore, options: StoreOptions = {}) {
    this.dataDir = options.dataDir || defaultDataDir()
    this.inboxDir = path.join(this.dataDir, 'inbox')
    this.uploadsDir = path.join(this.dataDir, '.uploads')
    this.logSink = options.log
    const now = Date.now()
    this.identity = { instanceId: crypto.randomBytes(4).toString('hex'), createdAt: now }
    this.pairing = { ticket: newTicket(), createdAt: now, rotatedAt: now }
    this.stats = emptyStats(now)
  }

  async load(): Promise<void> {
    if (this.loaded) return
    const now = Date.now()
    const identity = await this.read<Identity | null>(KEYS.identity, null)
    if (identity && typeof identity.instanceId === 'string' && /^[0-9a-f]{8}$/.test(identity.instanceId)) {
      this.identity = { instanceId: identity.instanceId, createdAt: Number(identity.createdAt) || now }
    } else {
      this.identity = { instanceId: crypto.randomBytes(4).toString('hex'), createdAt: now }
      await this.persist(KEYS.identity, this.identity)
    }
    const pairing = await this.read<PairingState | null>(KEYS.pairing, null)
    if (pairing && typeof pairing.ticket === 'string' && pairing.ticket.length >= 32) {
      this.pairing = {
        ticket: pairing.ticket,
        createdAt: Number(pairing.createdAt) || now,
        rotatedAt: Number(pairing.rotatedAt) || now
      }
    } else {
      this.pairing = { ticket: newTicket(), createdAt: now, rotatedAt: now }
      await this.persist(KEYS.pairing, this.pairing)
    }
    const devices = await this.read<DeviceRecord[] | null>(KEYS.devices, null)
    this.devices = sanitiseDevices(devices, now)
    const stats = await this.read<Stats | null>(KEYS.stats, null)
    this.stats = stats && typeof stats === 'object' ? { ...emptyStats(now), ...stats } : emptyStats(now)
    this.stats.startedAt = now
    const logs = await this.read<LogLine[] | null>(KEYS.logs, null)
    this.logs = Array.isArray(logs) ? logs.slice(-MAX_LOGS) : []
    const activity = await this.read<ActivityEvent[] | null>(KEYS.activity, null)
    this.activity = Array.isArray(activity) ? activity.slice(-MAX_ACTIVITY) : []
    const inbox = await this.read<InboxFile[] | null>(KEYS.inbox, null)
    this.inbox = Array.isArray(inbox) ? inbox : []
    const runtime = await this.read<{ port?: unknown } | null>(KEYS.runtime, null)
    this.runtimePort =
      runtime && Number.isFinite(Number(runtime.port)) ? Number(runtime.port) : null
    this.loaded = true
  }

  private async read<T>(key: string, fallback: T): Promise<T> {
    try {
      const value = await this.kv.get(key)
      return (value === null || value === undefined ? fallback : value) as T
    } catch {
      return fallback
    }
  }

  /** Persist one key immediately, serialised per key so writes never overtake each other. */
  persist(key: string, value: unknown): Promise<void> {
    const previous = this.writeChains.get(key) || Promise.resolve()
    const next = previous
      .catch(() => {})
      .then(async () => {
        await this.kv.set(key, value)
      })
      .catch((error) => {
        this.logSink?.('warn', `storage write failed for ${key}: ${errorMessage(error)}`)
      })
    this.writeChains.set(key, next)
    return next
  }

  private schedule(key: string, value: unknown, delayMs = 400): void {
    this.queued.set(key, value)
    if (this.timers.has(key)) return
    const timer = setTimeout(() => {
      this.timers.delete(key)
      const latest = this.queued.get(key)
      this.queued.delete(key)
      if (latest !== undefined) void this.persist(key, latest)
    }, delayMs)
    timer.unref?.()
    this.timers.set(key, timer)
  }

  async flush(): Promise<void> {
    for (const [key, timer] of this.timers) {
      clearTimeout(timer)
      this.timers.delete(key)
      const latest = this.queued.get(key)
      this.queued.delete(key)
      if (latest !== undefined) await this.persist(key, latest)
    }
    await Promise.all([...this.writeChains.values()])
  }

  async saveIdentity(): Promise<void> {
    await this.persist(KEYS.identity, this.identity)
  }
  async savePairing(): Promise<void> {
    await this.persist(KEYS.pairing, this.pairing)
  }
  async saveDevices(): Promise<void> {
    await this.persist(KEYS.devices, this.devices)
  }
  saveStats(): void {
    this.schedule(KEYS.stats, this.stats, 800)
  }
  saveLogs(): void {
    this.schedule(KEYS.logs, this.logs, 500)
  }
  saveActivity(): void {
    this.schedule(KEYS.activity, this.activity, 600)
  }
  async saveInbox(): Promise<void> {
    await this.persist(KEYS.inbox, this.inbox)
  }
  async saveRuntime(): Promise<void> {
    await this.persist(KEYS.runtime, { port: this.runtimePort })
  }

  log(level: LogLine['level'], message: string): void {
    const line: LogLine = { at: Date.now(), level, message: String(message).slice(0, 2000) }
    this.logs.push(line)
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS)
    this.logSink?.(level, line.message)
    this.saveLogs()
  }

  note(kind: string, title: string, detail?: string): void {
    const event: ActivityEvent = { at: Date.now(), kind, title, ...(detail ? { detail } : {}) }
    this.activity.push(event)
    if (this.activity.length > MAX_ACTIVITY) this.activity.splice(0, this.activity.length - MAX_ACTIVITY)
    this.saveActivity()
  }

  activeDevices(now = Date.now()): DeviceRecord[] {
    return this.devices.filter((d) => !d.revokedAt && d.expiresAt > now)
  }

  rotateTicket(): void {
    const now = Date.now()
    this.pairing = { ticket: newTicket(), createdAt: this.pairing.createdAt || now, rotatedAt: now }
  }

  addApproval(request: ApprovalRequest): void {
    this.pruneApprovals()
    this.approvals.push(request)
  }

  pendingApprovals(now = Date.now()): ApprovalRequest[] {
    this.pruneApprovals(now)
    return this.approvals.filter((a) => a.status === 'pending')
  }

  decideApproval(id: string, approved: boolean, by = 'mobile'): ApprovalRequest | null {
    this.pruneApprovals()
    const request = this.approvals.find((a) => a.id === id)
    if (!request || request.status !== 'pending') return null
    request.status = approved ? 'approved' : 'denied'
    request.decidedBy = by
    return request
  }

  pruneApprovals(now = Date.now()): void {
    for (const request of this.approvals) {
      if (request.status === 'pending' && request.expiresAt <= now) request.status = 'expired'
    }
    if (this.approvals.length > 100) this.approvals = this.approvals.slice(-100)
  }
}

export function newTicket(): string {
  return crypto.randomBytes(32).toString('base64url')
}

function emptyStats(now: number): Stats {
  return {
    startedAt: now,
    pairings: 0,
    requests: 0,
    failedAuth: 0,
    lastRequestAt: 0,
    bytesIn: 0,
    bytesOut: 0
  }
}

function sanitiseDevices(value: DeviceRecord[] | null, now: number): DeviceRecord[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((d) => d && typeof d.id === 'string' && typeof d.keyId === 'string' && typeof d.tokenHash === 'string')
    .map((d) => ({
      ...d,
      name: String(d.name || 'Phone').slice(0, 120),
      platform: String(d.platform || 'unknown').slice(0, 40),
      createdAt: Number(d.createdAt) || now,
      lastSeenAt: Number(d.lastSeenAt) || 0,
      expiresAt: Number(d.expiresAt) || now + 90 * 24 * 3600 * 1000,
      deviceKey: typeof d.deviceKey === 'string' ? d.deviceKey : '',
      credentialHint: String(d.credentialHint || '')
    }))
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
