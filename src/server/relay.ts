// Outbound relay client: polls a self-hosted AI-HUB relay for phone requests and forwards
// them to the local mobile server. Works over outbound HTTPS only, like dsh-mobile-plugin.
import type { PluginSettings, RelayStatus } from '../shared/types'
import type { RelayLike } from './server'
import { errorMessage } from './store'

export type RelayClientOptions = {
  getSettings: () => PluginSettings
  instanceId: string | (() => string)
  getPort: () => number | null
  getSecret?: () => Promise<string | null>
  version: string
  log: (level: 'info' | 'warn' | 'error', message: string) => void
  onStatusChange?: () => void
}

type RelayRequest = {
  id: string
  method: string
  path: string
  query?: string
  headers?: Record<string, string>
  bodyBase64?: string
}

type SleepAbort = { woke: boolean }

export class RelayClient implements RelayLike {
  private active = false
  private controller: AbortController | null = null
  private loop: Promise<void> | null = null
  private state: RelayStatus
  private lastLoggedError = ''
  private lastUrl = ''
  private operations: Promise<void> = Promise.resolve()
  private readonly getSettings: () => PluginSettings
  private readonly getInstanceId: () => string
  private readonly getPort: () => number | null
  private readonly getSecret?: () => Promise<string | null>
  private readonly log: RelayClientOptions['log']
  private readonly onStatusChange?: () => void

  constructor(options: RelayClientOptions) {
    this.getSettings = options.getSettings
    this.getInstanceId = typeof options.instanceId === 'function' ? options.instanceId : () => options.instanceId as string
    this.getPort = options.getPort
    this.getSecret = options.getSecret
    this.log = options.log
    this.onStatusChange = options.onStatusChange
    this.state = {
      configured: false,
      url: '',
      connected: false,
      connecting: false,
      lastConnectedAt: null,
      lastError: null,
      polls: 0,
      instanceId: this.getInstanceId(),
      publicUrl: null
    }
  }

  status(): RelayStatus {
    const settings = this.getSettings()
    const url = settings.relayUrl
    const instanceId = this.getInstanceId()
    return {
      ...this.state,
      configured: Boolean(url),
      url,
      instanceId,
      publicUrl: url ? `${url}/r/${instanceId}` : null
    }
  }

  private get instanceId(): string {
    return this.getInstanceId()
  }

  start(): void {
    this.startInternal()
  }

  private startInternal(): void {
    if (this.active) return
    const settings = this.getSettings()
    if (!settings.relayUrl) {
      this.state = { ...this.status(), configured: false, connected: false, connecting: false }
      this.onStatusChange?.()
      return
    }
    this.active = true
    this.controller = new AbortController()
    this.loop = this.run(this.controller.signal).catch((error) => {
      if (!this.active) return
      this.log('warn', `relay loop stopped: ${errorMessage(error)}`)
    })
  }

  async stop(): Promise<void> {
    return this.enqueue(() => this.stopInternal())
  }

  private async stopInternal(): Promise<void> {
    this.active = false
    this.controller?.abort()
    const loop = this.loop
    this.loop = null
    this.controller = null
    try {
      await loop
    } catch {
      /* ignore */
    }
    this.state = {
      ...this.status(),
      connected: false,
      connecting: false
    }
    this.onStatusChange?.()
  }

  async reconnect(): Promise<void> {
    return this.enqueue(async () => {
      await this.stopInternal()
      this.startInternal()
    })
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.operations.then(task, task)
    this.operations = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  configure(): void {
    const settings = this.getSettings()
    if (settings.relayUrl === this.lastUrl && this.active) return
    if (!settings.relayUrl) {
      void this.stop()
      return
    }
    void this.reconnect()
  }

  private async secretHeader(): Promise<Record<string, string>> {
    try {
      const secret = (await this.getSecret?.()) || ''
      return secret ? { 'x-relay-secret': secret } : {}
    } catch {
      return {}
    }
  }

  private async run(signal: AbortSignal): Promise<void> {
    let backoff = 1500
    while (this.active && !signal.aborted) {
      const settings = this.getSettings()
      const base = settings.relayUrl
      if (!base) break
      this.lastUrl = base
      this.state = {
        ...this.state,
        configured: true,
        url: base,
        connecting: true,
        publicUrl: `${base}/r/${this.instanceId}`
      }
      this.onStatusChange?.()
      const controller = new AbortController()
      const onAbort = (): void => controller.abort()
      signal.addEventListener('abort', onAbort, { once: true })
      const timeout = setTimeout(() => controller.abort(), 35_000)
      timeout.unref?.()
      try {
        const headers = {
          'content-type': 'application/json',
          ...(await this.secretHeader())
        }
        const response = await fetch(`${base}/relay/${this.instanceId}/pull?wait=25`, {
          method: 'POST',
          headers,
          body: '{}',
          signal: controller.signal
        })
        clearTimeout(timeout)
        if (!response.ok) {
          const text = await response.text().catch(() => '')
          throw new Error(`relay HTTP ${response.status}${text ? `: ${text.slice(0, 160)}` : ''}`)
        }
        const wasConnected = this.state.connected
        this.state = {
          ...this.state,
          connected: true,
          connecting: false,
          lastConnectedAt: this.state.lastConnectedAt || Date.now(),
          lastError: null,
          polls: this.state.polls + 1
        }
        if (!wasConnected) {
          this.log('info', `relay connected: ${base} (public ${this.publicUrl()})`)
          this.lastLoggedError = ''
        }
        this.onStatusChange?.()
        backoff = 1500
        const payload = (await response.json()) as { ok?: boolean; requests?: RelayRequest[] }
        if (!payload || payload.ok === false) throw new Error('relay returned an error')
        const requests = payload.requests || []
        if (requests.length > 0) {
          await Promise.allSettled(requests.map((request) => this.forward(request, base, signal)))
        }
      } catch (error) {
        clearTimeout(timeout)
        if (!this.active || signal.aborted) break
        const message = errorMessage(error)
        if (message !== this.lastLoggedError) {
          this.lastLoggedError = message
          this.log('warn', `relay connection failed: ${message}`)
        }
        this.state = {
          ...this.state,
          connected: false,
          connecting: false,
          lastError: message
        }
        this.onStatusChange?.()
        await sleep(backoff, signal)
        backoff = Math.min(backoff * 2, 20_000)
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
    }
    if (this.active) {
      this.state = { ...this.state, connecting: false, connected: false }
      this.onStatusChange?.()
    }
  }

  private publicUrl(): string {
    return `${this.getSettings().relayUrl}/r/${this.instanceId}`
  }

  private async forward(request: RelayRequest, base: string, signal: AbortSignal): Promise<void> {
    const respond = async (status: number, headers: Record<string, string>, body: Buffer): Promise<void> => {
      try {
        const response = await fetch(`${base}/relay/${this.instanceId}/respond/${request.id}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(await this.secretHeader())
          },
          body: JSON.stringify({
            status,
            headers,
            bodyBase64: body.toString('base64')
          }),
          signal
        })
        if (!response.ok) {
          this.log('warn', `relay respond failed for ${request.id}: HTTP ${response.status}`)
        }
      } catch (error) {
        if (!signal.aborted) this.log('warn', `relay respond failed: ${errorMessage(error)}`)
      }
    }
    const port = this.getPort()
    if (!port) {
      await respond(503, { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({
        ok: false,
        code: 'host_offline',
        error: 'Mobile server is not running'
      })))
      return
    }
    const incomingHeaders = new Headers()
    for (const [key, value] of Object.entries(request.headers || {})) {
      const lower = key.toLowerCase()
      if (['host', 'content-length', 'connection', 'transfer-encoding', 'accept-encoding'].includes(lower)) continue
      incomingHeaders.set(key, value)
    }
    incomingHeaders.set('x-orca-via', 'relay')
    const controller = new AbortController()
    const onAbort = (): void => controller.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    const timeout = setTimeout(() => controller.abort(), 50_000)
    timeout.unref?.()
    try {
      const url = `http://127.0.0.1:${port}${request.path || '/'}${request.query || ''}`
      const method = String(request.method || 'GET').toUpperCase()
      const body =
        method !== 'GET' && method !== 'HEAD' && request.bodyBase64
          ? Buffer.from(request.bodyBase64, 'base64')
          : undefined
      const response = await fetch(url, {
        method,
        headers: incomingHeaders,
        body,
        signal: controller.signal,
        redirect: 'manual'
      })
      clearTimeout(timeout)
      const responseType = response.headers.get('content-type') || ''
      if (responseType.toLowerCase().includes('text/event-stream')) {
        await respond(
          503,
          { 'content-type': 'application/json; charset=utf-8' },
          Buffer.from(JSON.stringify({
            ok: false,
            code: 'relay_stream_unsupported',
            error: 'Streaming is not available through the long-poll relay; use polling'
          }))
        )
        return
      }
      const arrayBuffer = await response.arrayBuffer()
      const responseBody = Buffer.from(arrayBuffer)
      if (responseBody.length > 16 * 1024 * 1024) {
        await respond(502, { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({
          ok: false,
          code: 'relay_response_too_large',
          error: 'Response is too large for the relay'
        })))
        return
      }
      const outHeaders: Record<string, string> = {}
      for (const key of [
        'content-type',
        'cache-control',
        'retry-after',
        'server-time',
        'x-dsh-proto',
        'x-dsh-heartbeat-ms'
      ]) {
        const value = response.headers.get(key)
        if (value) outHeaders[key] = value
      }
      await respond(response.status, outHeaders, responseBody)
    } catch (error) {
      clearTimeout(timeout)
      if (signal.aborted) return
      await respond(
        502,
        { 'content-type': 'application/json; charset=utf-8' },
        Buffer.from(JSON.stringify({
          ok: false,
          code: 'relay_forward_failed',
          error: errorMessage(error)
        }))
      )
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<SleepAbort> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve({ woke: false })
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve({ woke: true })
    }, ms)
    timer.unref?.()
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve({ woke: false })
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
