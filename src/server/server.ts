import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import type { LogLine, MobileSnapshot, PluginSettings, RelayStatus, ServerStatus, Stats, TunnelStatus } from '../shared/types'
import type { OrcaBackend } from './backend'
import {
  headerOf,
  isProto2,
  openRequest,
  readRawBody,
  sealResponse,
  makeFrameSealer,
  type DeviceKeyRecord
} from './e2ee-request'
import {
  clientIp,
  corsHeaders,
  isStreamResult,
  mobileWebRoot,
  sendError,
  sendJson,
  sendNoContent,
  sendRedirect,
  sendText,
  serveStatic,
  type RouteResult
} from './http'
import { bestLanUrl, ipv6Candidates, lanUrls } from './network'
import { pairingUrlPayload, type PairingManager } from './pairing'
import { qrSvg } from './qr'
import { asRecord, type RouteContext, type RouteDef } from './route-types'
import { allRoutes } from './routes'
import { errorMessage, type MobileStore } from './store'
import { systemUiLocale, uiText } from '../shared/ui-i18n'

export interface RelayLike {
  status(): RelayStatus
  start?(): Promise<void> | void
  stop?(): Promise<void> | void
  reconnect?(): Promise<void> | void
  configure?(): void
}

export interface TunnelLike {
  status(): TunnelStatus
  start?(): Promise<void> | void
  stop?(): Promise<void> | void
  restart?(): Promise<void> | void
  configure?(): void
}

export type MobileServerOptions = {
  store: MobileStore
  pairing: PairingManager
  backend: OrcaBackend
  getSettings: () => PluginSettings
  version?: string
  pluginKey?: string
  onStateChange?: (snapshot: MobileSnapshot) => void
  onLog?: (line: LogLine) => void
  onNotify?: (title: string, body: string) => void
  setSetting?: (key: keyof PluginSettings, value: unknown) => Promise<void>
  relay?: RelayLike
  tunnel?: TunnelLike
  routes?: RouteDef[]
  webRoot?: string
  assetRoot?: string
}

type SseClient = {
  res: ServerResponse
  sealer: ((payload: unknown) => unknown) | null
  deviceId: string | null
  kind: 'events' | 'session'
  cleanup: () => void
}

export class MobileServer {
  readonly store: MobileStore
  readonly pairing: PairingManager
  readonly backend: OrcaBackend
  readonly relay?: RelayLike
  readonly tunnel?: TunnelLike
  readonly version: string
  readonly pluginKey: string
  port: number | null = null
  host = '127.0.0.1'
  running = false
  starting = false
  startedAt: number | null = null
  error: string | null = null
  officialState: MobileSnapshot['official'] = null
  remoteState: MobileSnapshot['remote'] = null
  narration = true
  private httpServer: http.Server | null = null
  private notifyTimer: ReturnType<typeof setTimeout> | null = null
  private sseClients = new Set<SseClient>()
  private readonly getSettings: () => PluginSettings
  private readonly onStateChange?: (snapshot: MobileSnapshot) => void
  private readonly onLog?: (line: LogLine) => void
  private readonly onNotify?: (title: string, body: string) => void
  private readonly setSettingFn?: (key: keyof PluginSettings, value: unknown) => Promise<void>
  private readonly approvalWaiters = new Map<string, (approved: boolean) => void>()
  private readonly routes: RouteDef[]
  private readonly webRoot: string
  private readonly assetRoot: string

  constructor(options: MobileServerOptions) {
    this.store = options.store
    this.pairing = options.pairing
    this.backend = options.backend
    this.getSettings = options.getSettings
    this.version = options.version || '1.0.0'
    this.pluginKey = options.pluginKey || 'local.mobile'
    this.onStateChange = options.onStateChange
    this.onLog = options.onLog
    this.onNotify = options.onNotify
    this.setSettingFn = options.setSetting
    this.relay = options.relay
    this.tunnel = options.tunnel
    this.routes = options.routes || allRoutes
    this.webRoot = options.webRoot || mobileWebRoot()
    this.assetRoot = options.assetRoot || path.resolve(this.webRoot, '..', 'assets')
  }

  // ── lifecycle ────────────────────────────────────────────────────────

  async start(): Promise<void> {
    if (this.running || this.starting) return
    this.starting = true
    this.error = null
    try {
      const settings = this.getSettings()
      const preferredPort = settings.fixedPort
        ? settings.lanPort
        : this.store.runtimePort || settings.lanPort
      const host = settings.lanEnabled ? settings.bindAddress || '0.0.0.0' : '127.0.0.1'
      const listen = async (port: number): Promise<number> =>
        new Promise((resolve, reject) => {
          const server = http.createServer((req, res) => {
            void this.handleRequest(req, res).catch((error) => {
              this.log('error', `unhandled request error: ${errorMessage(error)}`)
              if (!res.headersSent) {
                sendError(res, 500, { ok: false, error: 'internal error', code: 'internal_error' })
              } else if (!res.writableEnded) {
                res.end()
              }
            })
          })
          server.on('clientError', (_err, socket) => {
            try {
              socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
            } catch {
              /* ignore */
            }
          })
          server.once('error', (error: NodeJS.ErrnoException) => {
            reject(error)
          })
          server.listen(port, host, () => {
            this.httpServer = server
            resolve(port)
          })
        })

      let chosen: number
      try {
        chosen = await listen(preferredPort)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || settings.fixedPort) {
          throw error
        }
        this.log('warn', `port ${preferredPort} is busy; looking for the next free port`)
        chosen = 0
        for (let port = preferredPort + 1; port <= Math.min(65535, preferredPort + 100); port++) {
          try {
            chosen = await listen(port)
            break
          } catch (candidateError) {
            if ((candidateError as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw candidateError
          }
        }
        if (!chosen) {
          // Last resort: let the OS pick a free ephemeral port.
          chosen = await listen(0)
        }
      }
      const address = this.httpServer?.address()
      this.port = typeof address === 'object' && address ? address.port : chosen
      this.host = host
      this.running = true
      this.startedAt = Date.now()
      this.store.runtimePort = this.port
      void this.store.saveRuntime()
      this.store.stats.startedAt = Date.now()
      this.store.saveStats()
      this.log('info', `mobile server listening on ${host}:${this.port}`)
      this.store.note(
        'server',
        uiText(systemUiLocale(), 'activity.serverStarted', { port: this.port ?? '—' })
      )
      try {
        await this.relay?.start?.()
        await this.tunnel?.start?.()
      } catch (error) {
        this.log('warn', `optional connection line failed: ${errorMessage(error)}`)
      }
      this.notifyState(0)
    } catch (error) {
      this.error = errorMessage(error)
      this.running = false
      this.log('error', `mobile server failed to start: ${this.error}`)
      this.notifyState(0)
      throw error
    } finally {
      this.starting = false
    }
  }

  async stop(): Promise<void> {
    if (this.notifyTimer) {
      clearTimeout(this.notifyTimer)
      this.notifyTimer = null
    }
    for (const client of [...this.sseClients]) {
      try {
        client.cleanup()
      } catch {
        /* ignore */
      }
    }
    this.sseClients.clear()
    await Promise.resolve(this.relay?.stop?.()).catch(() => {})
    await Promise.resolve(this.tunnel?.stop?.()).catch(() => {})
    const server = this.httpServer
    this.httpServer = null
    this.running = false
    this.startedAt = null
    if (server) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            server.closeAllConnections?.()
          } catch {
            /* ignore */
          }
          resolve()
        }, 800)
        timer.unref?.()
        server.close(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
    this.log('info', 'mobile server stopped')
    this.notifyState(0)
  }

  async restart(): Promise<void> {
    await this.stop()
    await this.start()
  }

  async reconnectRelay(): Promise<void> {
    if (this.relay?.reconnect) await this.relay.reconnect()
    else if (this.relay?.configure) this.relay.configure()
    else {
      await this.relay?.stop?.()
      await this.relay?.start?.()
    }
    this.notifyState(0)
  }

  emitState(): void {
    this.notifyState(0)
  }

  get snapshotSettings(): PluginSettings {
    return this.getSettings()
  }

  async setSetting(key: keyof PluginSettings, value: unknown): Promise<void> {
    if (!this.setSettingFn) throw new Error('settings are read-only in this runtime')
    await this.setSettingFn(key, value)
  }

  async updateSettings(patch: Partial<PluginSettings>): Promise<void> {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue
      await this.setSetting(key as keyof PluginSettings, value)
    }
    this.notifyState(0)
  }

  async waitForApproval(id: string, timeoutMs: number): Promise<'approved' | 'denied' | 'timeout'> {
    if (!this.store.approvals.some((a) => a.id === id && a.status === 'pending')) {
      const settled = this.store.approvals.find((a) => a.id === id)
      if (settled?.status === 'approved') return 'approved'
      if (settled?.status === 'denied') return 'denied'
      return 'timeout'
    }
    return new Promise((resolve) => {
      let done = false
      const timer = setTimeout(() => {
        if (done) return
        done = true
        this.approvalWaiters.delete(id)
        resolve('timeout')
      }, Math.max(100, timeoutMs))
      timer.unref?.()
      this.approvalWaiters.set(id, (approved) => {
        if (done) return
        done = true
        clearTimeout(timer)
        this.approvalWaiters.delete(id)
        resolve(approved ? 'approved' : 'denied')
      })
    })
  }

  decideApproval(id: string, approved: boolean, by = 'mobile'): boolean {
    const request = this.store.decideApproval(id, approved, by)
    if (!request) return false
    const waiter = this.approvalWaiters.get(id)
    if (waiter) waiter(approved)
    this.broadcastEvent({
      type: 'approval/resolved',
      id,
      approved,
      by,
      at: Date.now()
    })
    this.notifyState(0)
    return true
  }

  // ── logging / snapshots ──────────────────────────────────────────────

  log(level: LogLine['level'], message: string): void {
    this.store.log(level, message)
    this.onLog?.({ at: Date.now(), level, message })
  }

  notifyState(delayMs = 120): void {
    if (this.notifyTimer) return
    const run = () => {
      this.notifyTimer = null
      try {
        this.onStateChange?.(this.snapshot())
      } catch (error) {
        this.log('warn', `state snapshot failed: ${errorMessage(error)}`)
      }
    }
    if (delayMs <= 0) {
      run()
      return
    }
    this.notifyTimer = setTimeout(run, delayMs)
    this.notifyTimer.unref?.()
  }

  serverStatus(): ServerStatus {
    const settings = this.getSettings()
    const urls =
      this.running && this.port
        ? settings.lanEnabled
          ? lanUrls(this.port)
          : [`http://127.0.0.1:${this.port}`]
        : []
    return {
      running: this.running,
      starting: this.starting,
      port: this.port,
      host: this.host,
      urls: urls.length ? urls : this.running && this.port ? [`http://127.0.0.1:${this.port}`] : [],
      error: this.error,
      startedAt: this.startedAt
    }
  }

  relayStatus(): RelayStatus {
    if (this.relay) return this.relay.status()
    const settings = this.getSettings()
    return {
      configured: Boolean(settings.relayUrl),
      url: settings.relayUrl,
      connected: false,
      connecting: false,
      lastConnectedAt: null,
      lastError: null,
      polls: 0,
      instanceId: this.store.identity.instanceId,
      publicUrl: null
    }
  }

  tunnelStatus(): TunnelStatus {
    if (this.tunnel) return this.tunnel.status()
    return {
      provider: this.getSettings().tunnelProvider,
      running: false,
      url: null,
      error: null,
      startedAt: null
    }
  }

  snapshot(): MobileSnapshot {
    const settings = this.getSettings()
    const now = Date.now()
    const port = this.port || settings.lanPort
    const server = this.serverStatus()
    const relay = this.relayStatus()
    const tunnel = this.tunnelStatus()
    const loopback = `http://127.0.0.1:${port}`
    const lanUrl = this.running
      ? settings.lanEnabled
        ? bestLanUrl(port) || loopback
        : loopback
      : null
    const publicUrl = relay.publicUrl || (tunnel.running ? tunnel.url : null) || null
    const preferredUrl = publicUrl || lanUrl
    const ticket = this.pairing.ticket
    const qrPayload = preferredUrl ? pairingUrlPayload(preferredUrl, this.store.identity.instanceId, ticket) : null
    const qrSvgText = qrPayload
      ? qrSvg(qrPayload, { label: 'Scan to pair AI-HUB Mobile' })
      : null
    const stats: Stats = { ...this.store.stats }
    const inboxBytes = this.store.inbox.reduce((sum, file) => sum + (Number(file.size) || 0), 0)
    return {
      version: this.version,
      pluginKey: this.pluginKey,
      identity: { ...this.store.identity },
      hostName: settings.serverName || this.backend.hostName,
      hostPlatform: this.backend.hostPlatform,
      server,
      pairing: {
        policy: settings.pairingPolicy,
        ticketPrefix: `${ticket.slice(0, 6)}…`,
        lanUrl,
        publicUrl,
        preferredUrl,
        qrPayload,
        qrSvg: qrSvgText,
        expiresAt: null
      },
      official: this.officialState,
      remote: this.remoteState,
      devices: this.pairing.publicDevices(),
      relay,
      tunnel,
      stats,
      settings,
      inbox: {
        dir: this.store.inboxDir,
        count: this.store.inbox.length,
        bytes: inboxBytes
      },
      features: buildFeatures(settings, server, relay, tunnel),
      logs: this.store.logs.slice(-120),
      activity: this.store.activity.slice(-80),
      updatedAt: now
    }
  }

  // ── HTTP ─────────────────────────────────────────────────────────────

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = String(req.method || 'GET').toUpperCase()
    const url = new URL(String(req.url || '/'), `http://${req.headers.host || 'localhost'}`)
    const pathname = url.pathname
    const cors = corsHeaders(req)
    if (method === 'OPTIONS') {
      res.writeHead(204, { ...cors, 'access-control-max-age': '600' })
      res.end()
      return
    }
    for (const [key, value] of Object.entries(cors)) res.setHeader(key, value)

    try {
      if (pathname === '/' || pathname === '/mobile') {
        sendRedirect(res, `/mobile/${url.search}`)
        return
      }
      if (pathname === '/favicon.ico' || pathname === '/mobile-icon.png') {
        const icon = path.join(this.assetRoot, 'icon.png')
        if (existsSync(icon)) {
          const bytes = readFileSync(icon)
          res.writeHead(200, {
            'content-type': 'image/png',
            'content-length': String(bytes.length),
            'cache-control': 'public, max-age=3600',
            ...cors
          })
          if (method === 'HEAD') res.end()
          else res.end(bytes)
          return
        }
      }
      if (pathname.startsWith('/mobile/')) {
        if (serveStatic(req, res, this.webRoot, '/mobile/')) return
        sendText(res, 404, 'Not found')
        return
      }

      const apiPrefix = '/api/mobile/v1'
      let routePath: string | null = null
      if (pathname === apiPrefix || pathname.startsWith(`${apiPrefix}/`)) {
        routePath = pathname.slice(apiPrefix.length) || '/'
      } else if (pathname === '/__lan_pair') {
        routePath = '/pair'
      }
      if (routePath === null) {
        sendText(res, 404, 'Not found')
        return
      }
      if (routePath.length > 1 && routePath.endsWith('/')) routePath = routePath.slice(0, -1)
      const route = this.routes.find(
        (candidate) =>
          candidate.method === method && candidate.path === routePath
      ) || this.routes.find(
        (candidate) =>
          method === 'HEAD' && candidate.method === 'GET' && candidate.path === routePath
      )
      if (!route) {
        sendError(res, 404, { ok: false, code: 'not_found', error: `no route ${method} ${routePath}` })
        return
      }

      this.store.stats.requests += 1
      this.store.stats.lastRequestAt = Date.now()
      this.store.saveStats()

      const ctx: RouteContext = {
        server: this,
        req,
        res,
        url,
        method,
        path: routePath,
        body: undefined
      }

      if (route.auth === 'public') {
        if (method !== 'GET' && method !== 'HEAD') {
          try {
            ctx.body = JSON.parse((await readRawBody(req, 1024 * 1024)).toString('utf8') || '{}')
          } catch {
            sendError(res, 400, { ok: false, error: '请求体不是合法 JSON' })
            return
          }
        }
        const result = await route.handler(ctx)
        this.finishResult(ctx, route, result, null, null)
        return
      }

      const auth = this.pairing.authenticate(req)
      if (!auth.ok) {
        sendError(res, auth.status, auth.body, { ...cors, 'server-time': String(Date.now()) })
        return
      }
      ctx.device = auth.device
      if (!isProto2(req)) {
        sendError(res, 400, {
          ok: false,
          code: 'e2ee-required',
          error: 'This device is paired with protocol v2; send X-Dsh-Proto: 2 and an encrypted envelope'
        })
        return
      }
      let rawBody: Buffer
      try {
        rawBody = await readRawBody(req)
      } catch {
        sendError(res, 413, { ok: false, code: 'too_large', error: 'request body too large' })
        return
      }
      const opened = openRequest(
        req,
        {
          keyFor: (keyId: string): DeviceKeyRecord | null => {
            const record = this.pairing.keyFor(keyId)
            return record ? (record as unknown as DeviceKeyRecord) : null
          }
        },
        rawBody
      )
      if (!opened.ok) {
        const extra = opened.extra || {}
        const headers: Record<string, string> = {}
        if (opened.code === 'e2ee-clock-skew' && typeof extra.serverTime === 'number') {
          headers['server-time'] = String(extra.serverTime)
        }
        sendError(res, opened.status, {
          ok: false,
          code: opened.code,
          error: opened.code,
          ...extra
        }, headers)
        return
      }
      ctx.body = opened.body
      ctx.rawBinary = opened.rawBinary
      ctx.keys = opened.keys
      ctx.requestMeta = opened.request
      const result = await route.handler(ctx)
      this.finishResult(ctx, route, result, opened.keys, opened.request)
    } catch (error) {
      const status = typeof (error as { status?: unknown })?.status === 'number' ? Number((error as { status: number }).status) : 500
      const code = typeof (error as { code?: unknown })?.code === 'string' ? String((error as { code: string }).code) : 'internal_error'
      this.log(status >= 500 ? 'error' : 'warn', `${method} ${pathname} failed: ${errorMessage(error)}`)
      if (!res.headersSent) {
        sendError(res, status, {
          ok: false,
          code,
          error: status >= 500 ? 'internal error' : errorMessage(error)
        })
      } else if (!res.writableEnded) {
        res.end()
      }
    }
  }

  private finishResult(
    ctx: RouteContext,
    route: RouteDef,
    result: RouteResult,
    keys: RouteContext['keys'] | null,
    requestMeta: RouteContext['requestMeta'] | null
  ): void {
    if (result === undefined) {
      if (!ctx.res.writableEnded) ctx.res.end()
      return
    }
    if (isStreamResult(result)) return
    const status = result.status ?? 200
    const headers = result.headers || {}
    if (route.auth === 'public' || !keys || !requestMeta) {
      sendJson(ctx.res, status, result.body, headers)
      return
    }
    const sealed = sealResponse(ctx.req, status, keys, requestMeta, result.body)
    sendJson(ctx.res, status, sealed, headers)
  }

  // ── SSE ──────────────────────────────────────────────────────────────

  openEventStream(ctx: RouteContext): RouteResult {
    const sealer = makeFrameSealer(ctx.req, ctx.keys || null, ctx.requestMeta || null)
    const res = ctx.res
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'content-encoding': 'identity',
      'x-dsh-heartbeat-ms': '15000',
      ...(sealer ? { 'x-dsh-proto': '2' } : {}),
      ...corsHeaders(ctx.req)
    })
    res.write(': connected\n\n')
    let closed = false
    const writeFrame = (payload: unknown, id?: string): boolean => {
      if (closed || res.writableEnded || res.destroyed) return false
      const wire = sealer ? sealer(payload) : payload
      try {
        const fields = ['retry: 3000']
        if (id) fields.push(`id: ${id}`)
        fields.push(`data: ${JSON.stringify(wire)}`, '', '')
        res.write(fields.join('\n'))
        return true
      } catch {
        return false
      }
    }
    const heartbeat = setInterval(() => {
      if (closed || res.writableEnded || res.destroyed) return
      try {
        res.write(': keepalive\n\n')
      } catch {
        cleanup()
      }
    }, 15_000)
    heartbeat.unref?.()
    const client: SseClient = {
      res,
      sealer: sealer ? (payload) => sealer(payload) : null,
      deviceId: ctx.device?.id || null,
      kind: 'events',
      cleanup: () => {}
    }
    const cleanup = (): void => {
      if (closed) return
      closed = true
      clearInterval(heartbeat)
      this.sseClients.delete(client)
      try {
        if (!res.writableEnded) res.end()
      } catch {
        /* ignore */
      }
    }
    client.cleanup = cleanup
    this.sseClients.add(client)
    res.on('close', cleanup)
    res.on('error', cleanup)
    writeFrame({
      type: 'device/hello',
      instanceId: this.store.identity.instanceId,
      serverTime: Date.now(),
      version: this.version,
      heartbeatMs: 15_000
    })
    return { stream: true }
  }

  openSessionStream(ctx: RouteContext, sessionId: string): RouteResult {
    const sealer = makeFrameSealer(ctx.req, ctx.keys || null, ctx.requestMeta || null)
    const res = ctx.res
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'content-encoding': 'identity',
      'x-dsh-heartbeat-ms': '15000',
      ...(sealer ? { 'x-dsh-proto': '2' } : {}),
      ...corsHeaders(ctx.req)
    })
    res.write(': connected\n\n')
    let closed = false
    let lastDigest = ''
    let busy = false
    const writeFrame = (payload: unknown): boolean => {
      if (closed || res.writableEnded || res.destroyed) return false
      const wire = sealer ? sealer(payload) : payload
      try {
        res.write(`retry: 3000\ndata: ${JSON.stringify(wire)}\n\n`)
        return true
      } catch {
        return false
      }
    }
    const tick = async (): Promise<void> => {
      if (closed || busy) return
      busy = true
      try {
        const transcript = await this.backend.getTranscript(sessionId, 80)
        const digest = JSON.stringify(transcript)
        if (digest !== lastDigest) {
          lastDigest = digest
          writeFrame({ type: 'session/snapshot', sessionId, transcript })
        }
      } catch (error) {
        if (!closed) {
          writeFrame({ type: 'session/error', sessionId, error: errorMessage(error) })
          cleanup()
        }
      } finally {
        busy = false
      }
    }
    const timer = setInterval(() => void tick(), 1500)
    timer.unref?.()
    const heartbeat = setInterval(() => {
      if (closed || res.writableEnded || res.destroyed) return
      try {
        res.write(': keepalive\n\n')
      } catch {
        cleanup()
      }
    }, 15_000)
    heartbeat.unref?.()
    const client: SseClient = {
      res,
      sealer: sealer ? (payload) => sealer(payload) : null,
      deviceId: ctx.device?.id || null,
      kind: 'session',
      cleanup: () => {}
    }
    const cleanup = (): void => {
      if (closed) return
      closed = true
      clearInterval(timer)
      clearInterval(heartbeat)
      this.sseClients.delete(client)
      try {
        if (!res.writableEnded) res.end()
      } catch {
        /* ignore */
      }
    }
    client.cleanup = cleanup
    this.sseClients.add(client)
    res.on('close', cleanup)
    res.on('error', cleanup)
    void tick()
    return { stream: true }
  }

  broadcastEvent(payload: Record<string, unknown>): void {
    if (this.sseClients.size === 0) return
    const id = typeof payload.id === 'string' ? payload.id : undefined
    for (const client of [...this.sseClients]) {
      if (client.kind !== 'events') continue
      if (client.res.writableEnded || client.res.destroyed) {
        client.cleanup()
        continue
      }
      try {
        const wire = client.sealer ? client.sealer(payload) : payload
        const fields = ['retry: 3000']
        if (id) fields.push(`id: ${id}`)
        fields.push(`data: ${JSON.stringify(wire)}`, '', '')
        client.res.write(fields.join('\n'))
      } catch {
        client.cleanup()
      }
    }
  }

  notifyUser(title: string, body: string): void {
    try {
      this.onNotify?.(title, body)
    } catch {
      /* notifications must never break the server */
    }
  }
}

function buildFeatures(
  settings: PluginSettings,
  server: ServerStatus,
  relay: RelayStatus,
  tunnel: TunnelStatus
): MobileSnapshot['features'] {
  return [
    {
      id: 'e2ee',
      title: 'E2EE protocol v2',
      description: 'AES-256-GCM envelopes, HMAC-SHA256 signatures and replay protection',
      status: 'ready'
    },
    {
      id: 'lan',
      title: 'LAN direct connection',
      description: server.running && settings.lanEnabled ? `Listening on port ${server.port}` : 'Disabled',
      status: server.running && settings.lanEnabled ? 'ready' : 'off'
    },
    {
      id: 'relay',
      title: 'Relay tunnel',
      description: relay.configured ? (relay.connected ? `Connected to ${relay.url}` : 'Configured, not connected') : 'Self-host relay/server.mjs to enable',
      status: relay.connected ? 'ready' : relay.configured ? 'partial' : 'off'
    },
    {
      id: 'tunnel',
      title: 'Automatic tunnel',
      description: tunnel.provider === 'off' ? 'Off' : tunnel.running ? `${tunnel.provider}: ${tunnel.url || 'starting'}` : `${tunnel.provider} not running`,
      status: tunnel.running ? 'ready' : tunnel.provider === 'off' ? 'off' : 'partial'
    },
    {
      id: 'sessions',
      title: 'Sessions, chat and agents',
      description: 'Read transcripts, send prompts, steer running turns and stop agents',
      status: 'ready'
    },
    {
      id: 'workspaces',
      title: 'Workspaces and projects',
      description: 'List, open, rename and create Orca workspaces from the phone',
      status: 'ready'
    },
    {
      id: 'files',
      title: 'Files and inbox',
      description: 'Browse and read workspace files; upload phone files to the inbox',
      status: 'ready'
    },
    {
      id: 'git',
      title: 'Git',
      description: 'Status, diff, stage, commit, push, branches and log',
      status: 'ready'
    },
    {
      id: 'plugins',
      title: 'Orca plugins',
      description: 'List, install, enable, disable, update and remove Orca plugins',
      status: 'ready'
    },
    {
      id: 'automations',
      title: 'Automations and schedules',
      description: 'List, create, edit, pause, resume, run and delete automations',
      status: 'ready'
    },
    {
      id: 'models',
      title: 'Models and accounts',
      description: 'Inspect available models and switch managed agent accounts',
      status: 'ready'
    },
    {
      id: 'approvals',
      title: 'Approval and question bridge',
      description: settings.remoteApprovals ? 'Remote tool-call decision queue enabled' : 'Enable Remote approval bridge in settings',
      status: settings.remoteApprovals ? 'ready' : 'partial'
    },
    {
      id: 'voice',
      title: 'Voice input',
      description: 'Browser speech recognition and voice-note upload where supported',
      status: 'partial'
    },
    {
      id: 'official-app',
      title: 'Orca official mobile companion',
      description: 'Generate official Orca Mobile pairing QR and manage paired devices',
      status: 'ready'
    },
    {
      id: 'remote-computer',
      title: 'Remote computer link',
      description: 'Create an Orca access link/QR to open this computer from another PC',
      status: 'ready'
    },
    {
      id: 'push',
      title: 'Push notifications',
      description: 'In-page notifications and desktop alerts; offline push needs an extra push service',
      status: 'partial'
    }
  ]
}
