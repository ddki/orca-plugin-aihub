export type PairingPolicy = 'code' | 'deny'
export type TunnelProvider = 'off' | 'cloudflared' | 'frpc'

export type PluginSettings = {
  enabled: boolean
  lanEnabled: boolean
  lanPort: number
  fixedPort: boolean
  bindAddress: string
  serverName: string
  pairingPolicy: PairingPolicy
  relayUrl: string
  publicRelayFallback: boolean
  tunnelProvider: TunnelProvider
  cloudflaredPath: string
  frpcPath: string
  frpcConfig: string
  notifications: boolean
  remoteApprovals: boolean
  maxUploadMb: number
}

export const DEFAULT_SETTINGS: PluginSettings = {
  enabled: true,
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
}

export function normaliseSettings(raw: Record<string, unknown> | undefined): PluginSettings {
  const s = { ...DEFAULT_SETTINGS, ...(raw || {}) } as PluginSettings
  s.enabled = Boolean(s.enabled)
  s.lanEnabled = Boolean(s.lanEnabled)
  s.lanPort = clampInt(Number(s.lanPort), 1024, 65535, DEFAULT_SETTINGS.lanPort)
  s.fixedPort = Boolean(s.fixedPort)
  s.bindAddress = String(s.bindAddress || '0.0.0.0').trim() || '0.0.0.0'
  s.serverName = String(s.serverName || '').trim()
  s.pairingPolicy = s.pairingPolicy === 'deny' ? 'deny' : 'code'
  s.relayUrl = normaliseRelayUrl(String(s.relayUrl || ''))
  s.publicRelayFallback = Boolean(s.publicRelayFallback)
  s.tunnelProvider = s.tunnelProvider === 'cloudflared' || s.tunnelProvider === 'frpc' ? s.tunnelProvider : 'off'
  s.cloudflaredPath = String(s.cloudflaredPath || 'cloudflared').trim() || 'cloudflared'
  s.frpcPath = String(s.frpcPath || 'frpc').trim() || 'frpc'
  s.frpcConfig = String(s.frpcConfig || '').trim()
  s.notifications = Boolean(s.notifications)
  s.remoteApprovals = Boolean(s.remoteApprovals)
  s.maxUploadMb = clampInt(Number(s.maxUploadMb), 1, 200, DEFAULT_SETTINGS.maxUploadMb)
  return s
}

export function normaliseRelayUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (/^wss?:\/\//i.test(trimmed)) return trimmed.replace(/^ws/i, 'http')
  return `https://${trimmed}`
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(value)))
}

export type DeviceRecord = {
  id: string
  name: string
  platform: string
  osVersion?: string
  appVersion?: string
  model?: string
  keyId: string
  deviceKey: string
  tokenHash: string
  credentialHint: string
  createdAt: number
  lastSeenAt: number
  lastIp?: string
  expiresAt: number
  revokedAt?: number
  channel?: string
}

export type PublicDevice = Omit<DeviceRecord, 'deviceKey' | 'tokenHash' | 'keyId'> & {
  keyIdHint: string
  online: boolean
}

export type PairingState = {
  ticket: string
  createdAt: number
  rotatedAt: number
}

export type Identity = {
  instanceId: string
  createdAt: number
}

export type LogLine = {
  at: number
  level: 'info' | 'warn' | 'error'
  message: string
}

export type ActivityEvent = {
  at: number
  kind: string
  title: string
  detail?: string
}

export type InboxFile = {
  id: string
  name: string
  size: number
  sha256: string
  uploadedAt: number
  fromDevice?: string
  path: string
}

export type Stats = {
  startedAt: number
  pairings: number
  requests: number
  failedAuth: number
  lastRequestAt: number
  bytesIn: number
  bytesOut: number
}

export type RelayStatus = {
  configured: boolean
  url: string
  connected: boolean
  connecting: boolean
  lastConnectedAt: number | null
  lastError: string | null
  polls: number
  instanceId: string
  publicUrl: string | null
}

export type TunnelStatus = {
  provider: TunnelProvider
  running: boolean
  url: string | null
  error: string | null
  startedAt: number | null
}

export type ServerStatus = {
  running: boolean
  starting: boolean
  port: number | null
  host: string
  urls: string[]
  error: string | null
  startedAt: number | null
}

export type OfficialPairingState = {
  available: boolean
  pairingUrl?: string
  endpoint?: string
  deviceId?: string
  connectionMode?: string
  webClientUrl?: string | null
  qrSvg?: string
  error?: string
  fetchedAt?: number
}

export type RemoteComputerState = {
  available: boolean
  pairingUrl?: string
  endpoint?: string
  qrSvg?: string
  error?: string
  fetchedAt?: number
}

export type MobileSnapshot = {
  version: string
  pluginKey: string
  identity: Identity
  hostName: string
  hostPlatform: string
  server: ServerStatus
  pairing: {
    policy: PairingPolicy
    ticketPrefix: string
    lanUrl: string | null
    publicUrl: string | null
    preferredUrl: string | null
    qrPayload: string | null
    qrSvg: string | null
    expiresAt: number | null
  }
  official: OfficialPairingState | null
  remote: RemoteComputerState | null
  devices: PublicDevice[]
  relay: RelayStatus
  tunnel: TunnelStatus
  stats: Stats
  settings: PluginSettings
  inbox: { dir: string; count: number; bytes: number }
  features: { id: string; title: string; description: string; status: 'ready' | 'partial' | 'off' }[]
  logs: LogLine[]
  activity: ActivityEvent[]
  updatedAt: number
}

export type ApprovalRequest = {
  id: string
  agent: string
  tool: string
  inputSummary: string
  workspaceId: string | null
  terminalId?: string
  createdAt: number
  expiresAt: number
  status: 'pending' | 'approved' | 'denied' | 'expired'
  decidedBy?: string
}

export type InboxPayload = {
  files: InboxFile[]
  dir: string
}

export type ApiError = {
  ok: false
  code?: string
  error: string
  [key: string]: unknown
}

export type PluginRequestMap = {
  'mobile.state': { input?: undefined; output: MobileSnapshot }
  'mobile.regenerate': { input?: undefined; output: MobileSnapshot }
  'mobile.server.toggle': { input?: { enabled?: boolean }; output: MobileSnapshot }
  'mobile.server.restart': { input?: undefined; output: MobileSnapshot }
  'mobile.config.set': { input: { key: keyof PluginSettings; value: unknown }; output: MobileSnapshot }
  'mobile.devices.revoke': { input: { id: string }; output: MobileSnapshot }
  'mobile.devices.revokeAll': { input?: undefined; output: MobileSnapshot }
  'mobile.relay.reconnect': { input?: undefined; output: MobileSnapshot }
  'mobile.selfCheck': { input?: undefined; output: { ok: boolean; checks: { id: string; title: string; ok: boolean; detail: string }[] } }
  'mobile.logs.clear': { input?: undefined; output: MobileSnapshot }
  'mobile.official.pair': { input?: { rotate?: boolean }; output: MobileSnapshot }
  'mobile.official.devices': { input?: undefined; output: { devices: OfficialDevice[]; error?: string } }
  'mobile.official.revoke': { input: { id: string }; output: { ok: boolean; error?: string } }
  'mobile.remote.pair': { input?: { rotate?: boolean; address?: string }; output: MobileSnapshot }
  'mobile.openInbox': { input?: undefined; output: { ok: boolean; path: string; error?: string } }
}

export type OfficialDevice = {
  id: string
  name?: string
  kind?: string
  platform?: string
  lastSeenAt?: number
  createdAt?: number
  [key: string]: unknown
}

export type PluginEventMap = {
  'mobile.state.changed': MobileSnapshot
  'mobile.log': LogLine
}
