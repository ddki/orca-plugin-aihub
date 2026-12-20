// AI-HUB Mobile worker: starts the E2EE mobile server, bridges Orca events and answers panels.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import './protocol'
import * as e2ee from './shared/e2ee'
import {
  DEFAULT_SETTINGS,
  normaliseSettings,
  type LogLine,
  type MobileSnapshot,
  type PluginSettings
} from './shared/types'
import { OrcaBackend } from './server/backend'
import type { OfficialDevice } from './shared/types'
import { MobileServer } from './server/server'
import { PairingManager } from './server/pairing'
import { qrSvg } from './server/qr'
import { RelayClient } from './server/relay'
import { MobileStore, errorMessage } from './server/store'
import { TunnelManager } from './server/tunnel'
import { bestLanUrl, lanUrls } from './server/network'
import { systemUiLocale, uiText, type UiLocale } from './shared/ui-i18n'

export const VERSION = '1.0.1'
export const PLUGIN_KEY = 'local.mobile'

type SelfCheck = { id: string; title: string; ok: boolean; detail: string }

class Runtime {
  readonly orca: OrcaWorkerApi
  readonly store: MobileStore
  settings: PluginSettings = { ...DEFAULT_SETTINGS }
  readonly backend: OrcaBackend
  readonly pairing: PairingManager
  readonly relay: RelayClient
  readonly tunnel: TunnelManager
  readonly server: MobileServer
  private readonly lastAgentState = new Map<string, string>()
  private statusTimer: ReturnType<typeof setTimeout> | null = null
  private lastStatusText = ''
  private disposed = false
  private readonly disposables: { dispose(): void }[] = []
  private readonly uiLocale: UiLocale

  constructor(orca: OrcaWorkerApi) {
    this.orca = orca
    this.uiLocale = systemUiLocale()
    const kv = {
      get: async (key: string): Promise<unknown> => (await orca.storage.get(key)) as unknown,
      set: async (key: string, value: unknown): Promise<void> => {
        await orca.storage.set(key, value as Parameters<typeof orca.storage.set>[1])
      },
      delete: async (key: string): Promise<void> => {
        await orca.storage.delete(key)
      }
    }
    this.store = new MobileStore(kv, {
      log: (level, message) => {
        // Store logs are persisted by MobileStore; mirror to Orca plugin logs only at debug level.
        if (level === 'error') this.safeLog(message)
      }
    })
    this.backend = new OrcaBackend({
      orca,
      log: (message) => this.log('info', message)
    })
    this.pairing = new PairingManager(this.store, () => this.settings.pairingPolicy)
    this.relay = new RelayClient({
      getSettings: () => this.settings,
      instanceId: () => this.store.identity.instanceId,
      getPort: () => this.server.port,
      getSecret: async () => {
        try {
          return await orca.secrets.get('relaySecret')
        } catch {
          return null
        }
      },
      version: VERSION,
      log: (level, message) => this.log(level, message),
      onStatusChange: () => this.postState()
    })
    this.tunnel = new TunnelManager({
      getSettings: () => this.settings,
      getPort: () => this.server.port,
      log: (level, message) => this.log(level, message),
      onStatusChange: () => this.postState()
    })
    this.server = new MobileServer({
      store: this.store,
      pairing: this.pairing,
      backend: this.backend,
      getSettings: () => this.settings,
      version: VERSION,
      pluginKey: PLUGIN_KEY,
      relay: this.relay,
      tunnel: this.tunnel,
      setSetting: (key, value) => this.setSetting(key, value),
      onStateChange: () => this.postState(),
      onLog: (line) => this.onLog(line),
      onNotify: (title, body) => this.notifyDesktop(title, body)
    })
  }

  async activate(): Promise<void> {
    try {
      const rawSettings = await this.orca.settings.get()
      this.settings = normaliseSettings(rawSettings as Record<string, unknown>)
    } catch (error) {
      this.settings = { ...DEFAULT_SETTINGS }
      this.log('warn', `failed to read settings: ${errorMessage(error)}`)
    }
    try {
      await this.store.load()
    } catch (error) {
      this.log('warn', `failed to load persisted state: ${errorMessage(error)}`)
    }
    this.registerHandlers()
    this.registerSettingsListener()
    this.registerEvents()
    this.registerHook()
    this.registerCommands()
    await this.updateStatusBar(this.server.snapshot())
    const testHarness = Boolean(
      process.env.ORCA_PLUGIN_TEST_ROOT || process.env.NODE_TEST_CONTEXT || process.env.ORCA_PLUGIN_CHECK
    )
    if (this.settings.enabled && !testHarness) {
      void this.startServer()
    } else if (testHarness) {
      this.log('info', 'mobile server auto-start skipped in test/check harness')
    } else {
      this.log('info', 'mobile server disabled in settings')
    }
  }

  private registerHandlers(): void {
    const handle = this.orca.panels
    this.disposables.push(
      handle.handle('mobile.state', async () => this.server.snapshot()),
      handle.handle('mobile.regenerate', async () => {
        this.pairing.regenerate()
        this.server.emitState()
        return this.server.snapshot()
      }),
      handle.handle('mobile.server.toggle', async (input) => {
        const desired = input?.enabled ?? !this.server.running
        await this.setSetting('enabled', desired)
        if (desired) await this.startServer()
        else await this.stopServer()
        return this.server.snapshot()
      }),
      handle.handle('mobile.server.restart', async () => {
        await this.restartServer()
        return this.server.snapshot()
      }),
      handle.handle('mobile.config.set', async ({ key, value }) => {
        if (!(key in DEFAULT_SETTINGS)) {
          throw Object.assign(new Error(`unknown setting: ${String(key)}`), { code: 'invalid_params' })
        }
        await this.setSetting(key, value)
        return this.server.snapshot()
      }),
      handle.handle('mobile.devices.revoke', async ({ id }) => {
        this.pairing.revoke(id)
        this.server.broadcastEvent({ type: 'device/revoked', deviceId: id, at: Date.now() })
        this.server.emitState()
        this.postState()
        return this.server.snapshot()
      }),
      handle.handle('mobile.devices.revokeAll', async () => {
        this.pairing.revokeAll('revoked from desktop panel')
        this.server.broadcastEvent({ type: 'device/revoked', at: Date.now(), all: true })
        this.server.emitState()
        return this.server.snapshot()
      }),
      handle.handle('mobile.relay.reconnect', async () => {
        await this.server.reconnectRelay()
        return this.server.snapshot()
      }),
      handle.handle('mobile.relay.secret', async ({ value }) => {
        const secret = String(value ?? '').trim()
        if (secret) await this.orca.secrets.set('relaySecret', secret)
        else await this.orca.secrets.delete('relaySecret')
        this.log('info', secret ? 'relay shared secret saved' : 'relay shared secret cleared')
        await this.server.reconnectRelay()
        return this.server.snapshot()
      }),
      handle.handle('mobile.relay.configure', async (input) => {
        const previous = this.settings
        const patch: Record<string, unknown> = {}
        if (typeof input?.url === 'string') patch.relayUrl = input.url
        if (typeof input?.fallback === 'boolean') patch.publicRelayFallback = input.fallback
        if (Object.keys(patch).length) {
          const next = normaliseSettings({ ...this.settings, ...patch })
          for (const key of ['relayUrl', 'publicRelayFallback'] as const) {
            if (next[key] === previous[key]) continue
            await this.orca.settings.set(key, next[key] as Parameters<typeof this.orca.settings.set>[1])
          }
          this.settings = next
        }
        const secret = typeof input?.secret === 'string' ? input.secret.trim() : ''
        if (secret) await this.orca.secrets.set('relaySecret', secret)
        this.log(
          'info',
          this.settings.relayUrl
            ? `relay configured: ${this.settings.relayUrl}${secret ? ' (shared secret saved)' : ''}`
            : 'relay disabled (empty URL)'
        )
        await this.server.reconnectRelay()
        this.server.emitState()
        this.postState()
        return this.server.snapshot()
      }),
      handle.handle('mobile.selfCheck', async () => this.selfCheck()),
      handle.handle('mobile.logs.clear', async () => {
        this.store.logs.splice(0, this.store.logs.length)
        await this.store.persist('mobile.logs', this.store.logs)
        this.server.emitState()
        return this.server.snapshot()
      }),
      handle.handle('mobile.official.pair', async (input) => {
        const pair = await this.backend.officialPair({ rotate: Boolean(input?.rotate) })
        this.server.officialState = {
          available: pair.available,
          ...(pair.pairingUrl ? { pairingUrl: pair.pairingUrl } : {}),
          ...(pair.endpoint ? { endpoint: pair.endpoint } : {}),
          ...(pair.deviceId ? { deviceId: pair.deviceId } : {}),
          ...(pair.connectionMode ? { connectionMode: pair.connectionMode } : {}),
          ...(pair.webClientUrl !== undefined ? { webClientUrl: pair.webClientUrl } : {}),
          ...(pair.error ? { error: pair.error } : {}),
          ...(pair.pairingUrl
            ? { qrSvg: qrSvg(pair.pairingUrl, { label: 'Scan with Orca Mobile' }) }
            : {}),
          fetchedAt: Date.now()
        }
        this.server.emitState()
        return this.server.snapshot()
      }),
      handle.handle('mobile.official.devices', async () => {
        const result = await this.backend.officialDevices()
        return {
          devices: result.devices as unknown as OfficialDevice[],
          ...(result.error ? { error: result.error } : {})
        }
      }),
      handle.handle('mobile.official.revoke', async ({ id }) => this.backend.officialRevoke(id)),
      handle.handle('mobile.remote.pair', async (input) => {
        const pair = await this.backend.remotePair({
          rotate: Boolean(input?.rotate),
          address: input?.address
        })
        this.server.remoteState = {
          available: pair.available,
          ...(pair.pairingUrl ? { pairingUrl: pair.pairingUrl } : {}),
          ...(pair.endpoint ? { endpoint: pair.endpoint } : {}),
          ...(pair.error ? { error: pair.error } : {}),
          ...(pair.pairingUrl
            ? { qrSvg: qrSvg(pair.pairingUrl, { label: 'Open this computer on another PC' }) }
            : {}),
          fetchedAt: Date.now()
        }
        this.server.emitState()
        return this.server.snapshot()
      }),
      handle.handle('mobile.openInbox', async () => {
        try {
          fs.mkdirSync(this.store.inboxDir, { recursive: true })
          this.backend.openFolder(this.store.inboxDir)
          return { ok: true, path: this.store.inboxDir }
        } catch (error) {
          return { ok: false, path: this.store.inboxDir, error: errorMessage(error) }
        }
      })
    )
  }

  private registerSettingsListener(): void {
    this.disposables.push(
      this.orca.settings.onDidChange(async () => {
        if (this.disposed) return
        try {
          const raw = await this.orca.settings.get()
          const next = normaliseSettings(raw as Record<string, unknown>)
          const previous = this.settings
          this.settings = next
          await this.applySettingsChange(previous, next)
          this.server.emitState()
        } catch (error) {
          this.log('warn', `settings change failed: ${errorMessage(error)}`)
        }
      })
    )
  }

  private registerEvents(): void {
    this.disposables.push(
      this.orca.events.on('agent.status.changed', (payload) => {
        void this.onAgentStatus(payload as unknown as Record<string, unknown>)
      }),
      this.orca.events.on('workspace.created', (payload) => {
        this.onWorkspaceEvent('created', payload as unknown as Record<string, unknown>)
      }),
      this.orca.events.on('workspace.removed', (payload) => {
        this.onWorkspaceEvent('removed', payload as unknown as Record<string, unknown>)
      }),
      this.orca.events.on('workspace.changed', (payload) => {
        this.onWorkspaceEvent('changed', payload as unknown as Record<string, unknown>)
      })
    )
  }

  private registerHook(): void {
    this.disposables.push(
      this.orca.hooks.on('agent.tool.before', async (event) => {
        if (!this.settings.remoteApprovals) return undefined
        const id = crypto.randomUUID()
        const input = event.input
        const summary = (() => {
          try {
            const text = JSON.stringify(input)
            return text.length > 700 ? `${text.slice(0, 700)}…` : text
          } catch {
            return String(input)
          }
        })()
        const now = Date.now()
        this.store.addApproval({
          id,
          agent: event.agent,
          tool: event.tool,
          inputSummary: summary,
          workspaceId: event.workspaceId,
          ...(event.terminalId ? { terminalId: event.terminalId } : {}),
          createdAt: now,
          expiresAt: now + 1600,
          status: 'pending'
        })
        this.server.broadcastEvent({
          type: 'approval/pending',
          id,
          agent: event.agent,
          tool: event.tool,
          inputSummary: summary,
          workspaceId: event.workspaceId,
          expiresAt: now + 1600,
          at: now
        })
        this.server.notifyUser(
          uiText(this.uiLocale, 'notify.approvalTitle', { agent: event.agent, tool: event.tool }),
          uiText(this.uiLocale, 'notify.approvalBody')
        )
        this.server.emitState()
        const decision = await this.server.waitForApproval(id, 1500)
        if (decision === 'denied') {
          return { deny: `Denied from AI-HUB Mobile (${this.settings.serverName || 'phone'})` }
        }
        if (decision === 'timeout') {
          const request = this.store.approvals.find((a) => a.id === id)
          if (request && request.status === 'pending') request.status = 'expired'
        }
        return undefined
      })
    )
  }

  private registerCommands(): void {
    this.disposables.push(
      this.orca.commands.register('mobile.toggle', async () => {
        const next = !this.server.running
        await this.setSetting('enabled', next)
        if (next) await this.startServer()
        else await this.stopServer()
        return next
          ? uiText(this.uiLocale, 'command.started', { port: this.server.port ?? '—' })
          : uiText(this.uiLocale, 'command.stopped')
      }),
      this.orca.commands.register('mobile.pair', async () => {
        const snapshot = this.server.snapshot()
        if (!snapshot.server.running) {
          return uiText(this.uiLocale, 'command.pairStopped')
        }
        const url = snapshot.pairing.qrPayload
        return url
          ? uiText(this.uiLocale, 'command.pairLink', { url })
          : uiText(this.uiLocale, 'command.pairNoLan')
      }),
      this.orca.commands.register('mobile.regenerate', async () => {
        this.pairing.regenerate()
        this.server.emitState()
        return this.server.snapshot().pairing.qrPayload || uiText(this.uiLocale, 'command.regenerated')
      }),
      this.orca.commands.register('mobile.openWeb', async () => {
        const snapshot = this.server.snapshot()
        return snapshot.pairing.qrPayload || snapshot.pairing.lanUrl || 'Mobile server is not running'
      }),
      this.orca.commands.register('mobile.selfCheck', async () => {
        const result = await this.selfCheck()
        return result.checks.map((c) => `${c.ok ? '✓' : '✗'} ${c.title}: ${c.detail}`).join('\n')
      })
    )
  }

  private async startServer(): Promise<void> {
    if (this.server.running || this.server.starting) return
    try {
      await this.server.start()
      this.log('info', `mobile server ready on port ${this.server.port}`)
    } catch (error) {
      this.log('error', `mobile server failed to start: ${errorMessage(error)}`)
    }
    await this.updateStatusBar(this.server.snapshot())
    this.postState()
  }

  private async stopServer(): Promise<void> {
    await this.server.stop()
    await this.updateStatusBar(this.server.snapshot())
    this.postState()
  }

  private async restartServer(): Promise<void> {
    await this.server.stop()
    if (this.settings.enabled) await this.startServer()
    else await this.updateStatusBar(this.server.snapshot())
  }

  async setSetting(key: keyof PluginSettings, value: unknown): Promise<void> {
    const previous = this.settings
    const draft = normaliseSettings({ ...this.settings, [key]: value } as Record<string, unknown>)
    const normalised = draft[key]
    try {
      await this.orca.settings.set(key, normalised as Parameters<typeof this.orca.settings.set>[1])
    } catch (error) {
      throw Object.assign(new Error(errorMessage(error)), { code: 'settings_failed' })
    }
    this.settings = { ...this.settings, [key]: normalised } as PluginSettings
    await this.applySettingsChange(previous, this.settings, key)
    this.server.emitState()
    this.postState()
  }

  private async applySettingsChange(
    previous: PluginSettings,
    next: PluginSettings,
    onlyKey?: keyof PluginSettings
  ): Promise<void> {
    if (this.disposed) return
    const changed = (key: keyof PluginSettings): boolean =>
      onlyKey ? onlyKey === key : previous[key] !== next[key]
    if (changed('enabled')) {
      if (next.enabled) await this.startServer()
      else await this.server.stop()
    }
    const serverShapeKeys: (keyof PluginSettings)[] = [
      'lanEnabled',
      'lanPort',
      'fixedPort',
      'bindAddress'
    ]
    const serverShapeChanged = serverShapeKeys.some((key) => changed(key))
    if (serverShapeChanged && this.server.running) {
      await this.server.restart().catch((error) => this.log('warn', `restart failed: ${errorMessage(error)}`))
    }
    if (changed('relayUrl') || changed('publicRelayFallback')) {
      this.relay.configure()
    }
    if (changed('tunnelProvider') || changed('cloudflaredPath') || changed('frpcPath') || changed('frpcConfig')) {
      if (this.server.running) {
        void this.tunnel.restart().catch((error) => this.log('warn', `tunnel restart failed: ${errorMessage(error)}`))
      }
    }
    await this.updateStatusBar(this.server.snapshot())
  }

  private async onAgentStatus(payload: Record<string, unknown>): Promise<void> {
    const paneKey = String(payload.paneKey || payload.terminalId || payload.sessionId || '')
    const state = String(payload.state || 'unknown')
    const previous = this.lastAgentState.get(paneKey)
    this.lastAgentState.set(paneKey, state)
    if (this.lastAgentState.size > 500) {
      const first = this.lastAgentState.keys().next().value
      if (first !== undefined) this.lastAgentState.delete(first)
    }
    this.server.broadcastEvent({
      type: 'agent/status',
      paneKey,
      sessionId: payload.sessionId || null,
      terminalId: payload.terminalId || null,
      workspaceId: payload.workspaceListId || payload.workspaceId || null,
      state,
      title: payload.title || null,
      at: Date.now()
    })
    if (previous !== state) {
      const title = String(payload.title || 'Agent')
      if (state === 'blocked' || state === 'waiting') {
        this.store.note('agent', uiText(this.uiLocale, 'activity.agentNeeds', { title }), state)
        this.server.notifyUser(
          uiText(this.uiLocale, 'notify.needsTitle', { title }),
          uiText(this.uiLocale, 'notify.needsBody', {
            agent: String(payload.agent || 'Agent'),
            workspace: String(payload.workspace || 'Orca')
          })
        )
      } else if (state === 'done' && previous && previous !== 'done') {
        this.store.note('agent', uiText(this.uiLocale, 'activity.agentFinished', { title }), 'done')
        this.server.notifyUser(
          uiText(this.uiLocale, 'notify.doneTitle', { title }),
          uiText(this.uiLocale, 'notify.doneBody', { agent: String(payload.agent || 'Agent') })
        )
      }
      this.server.notifyState()
    }
  }

  private onWorkspaceEvent(kind: string, payload: Record<string, unknown>): void {
    this.server.broadcastEvent({
      type: 'device/workspaces-changed',
      reason: kind,
      workspaceId: payload.workspaceListId || payload.workspaceId || null,
      at: Date.now()
    })
    if (kind === 'created' || kind === 'removed') {
      this.store.note(
        'workspace',
        uiText(this.uiLocale, 'activity.workspaceEvent', { kind }),
        String(payload.path || payload.branch || '')
      )
      this.server.notifyState()
    }
  }

  private log(level: LogLine['level'], message: string): void {
    if (this.disposed) return
    this.store.log(level, message)
  }

  private safeLog(message: string): void {
    try {
      this.orca.log(message)
    } catch {
      /* ignore */
    }
  }

  private onLog(line: LogLine): void {
    this.orca.panels.post('mobile.log', line)
  }

  private async notifyDesktop(title: string, body: string): Promise<void> {
    if (!this.settings.notifications) return
    if (!this.orca.grantedCapabilities.includes('notifications:show')) return
    try {
      await this.orca.host.call('notifications.show', { title: `AI-HUB Mobile · ${title}`, body })
    } catch {
      /* notifications are best effort */
    }
  }

  postState(): void {
    if (this.disposed) return
    let snapshot: MobileSnapshot
    try {
      snapshot = this.server.snapshot()
    } catch {
      return
    }
    try {
      this.orca.panels.post('mobile.state.changed', snapshot)
    } catch {
      /* panel closed */
    }
    void this.updateStatusBar(snapshot)
  }

  private async updateStatusBar(snapshot: MobileSnapshot): Promise<void> {
    const status = snapshot.server
    let text = uiText(this.uiLocale, 'worker.serverOff')
    let tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' = 'neutral'
    if (status.starting) {
      text = uiText(this.uiLocale, 'worker.serverStarting')
      tone = 'accent'
    } else if (status.running) {
      const online = snapshot.devices.filter((d) => d.online).length
      text = online
        ? uiText(this.uiLocale, 'worker.serverPortOnline', { port: status.port ?? '—', count: online })
        : uiText(this.uiLocale, 'worker.serverPort', { port: status.port ?? '—' })
      tone = snapshot.relay.connected ? 'success' : 'accent'
    } else if (status.error) {
      text = uiText(this.uiLocale, 'worker.serverError')
      tone = 'warning'
    }
    if (text === this.lastStatusText) return
    this.lastStatusText = text
    if (this.statusTimer) return
    const run = async (): Promise<void> => {
      this.statusTimer = null
      if (this.disposed) return
      if (!this.orca.host.has('statusBar.update')) return
      try {
        await this.orca.host.call('statusBar.update', {
          id: 'mobile-status',
          text,
          icon: 'globe',
          tone,
          tooltip:
            snapshot.pairing.preferredUrl
              ? `AI-HUB Mobile · ${snapshot.pairing.preferredUrl}`
              : 'AI-HUB Mobile'
        })
      } catch {
        /* status bar is best effort */
      }
    }
    this.statusTimer = setTimeout(() => void run(), 50)
    this.statusTimer.unref?.()
  }

  async selfCheck(): Promise<{ ok: boolean; checks: SelfCheck[] }> {
    const checks: SelfCheck[] = []
    const snapshot = this.server.snapshot()
    checks.push({
      id: 'server',
      title: uiText(this.uiLocale, 'check.server.title'),
      ok: snapshot.server.running && Boolean(snapshot.server.port),
      detail: snapshot.server.running
        ? uiText(this.uiLocale, 'check.server.ok', {
            host: snapshot.server.host,
            port: snapshot.server.port ?? '—'
          })
        : snapshot.server.error || uiText(this.uiLocale, 'check.server.stopped')
    })
    try {
      const keys = e2ee.deriveSessionKeys(Buffer.alloc(32, 7))
      checks.push({
        id: 'e2ee',
        title: uiText(this.uiLocale, 'check.e2ee.title'),
        ok: keys.up.length === 32 && keys.down.length === 32 && keys.sig.length === 32,
        detail: uiText(this.uiLocale, 'check.e2ee.ok')
      })
    } catch (error) {
      checks.push({
        id: 'e2ee',
        title: uiText(this.uiLocale, 'check.e2ee.title'),
        ok: false,
        detail: errorMessage(error)
      })
    }
    checks.push({
      id: 'pairing',
      title: uiText(this.uiLocale, 'check.pairing.title'),
      ok: this.store.pairing.ticket.length >= 43,
      detail: uiText(this.uiLocale, 'check.pairing.detail', {
        devices: this.pairing.publicDevices().length,
        policy: this.settings.pairingPolicy
      })
    })
    try {
      fs.mkdirSync(this.store.inboxDir, { recursive: true })
      fs.accessSync(this.store.inboxDir, fs.constants.W_OK)
      checks.push({
        id: 'inbox',
        title: uiText(this.uiLocale, 'check.inbox.title'),
        ok: true,
        detail: this.store.inboxDir
      })
    } catch (error) {
      checks.push({
        id: 'inbox',
        title: uiText(this.uiLocale, 'check.inbox.title'),
        ok: false,
        detail: errorMessage(error)
      })
    }
    try {
      await this.backend.runCliJson(['status', '--json'], { timeoutMs: 5000 })
      checks.push({
        id: 'cli',
        title: uiText(this.uiLocale, 'check.cli.title'),
        ok: true,
        detail: uiText(this.uiLocale, 'check.cli.ok')
      })
    } catch (error) {
      checks.push({
        id: 'cli',
        title: uiText(this.uiLocale, 'check.cli.title'),
        ok: false,
        detail: errorMessage(error)
      })
    }
    checks.push({
      id: 'host-api',
      title: uiText(this.uiLocale, 'check.host.title'),
      ok: this.backend.hasHost('workspace.list'),
      detail: this.backend.hasHost('workspace.list')
        ? uiText(this.uiLocale, 'check.host.ok')
        : uiText(this.uiLocale, 'check.host.fallback')
    })
    const port = this.server.port || this.settings.lanPort
    const best = bestLanUrl(port)
    checks.push({
      id: 'network',
      title: uiText(this.uiLocale, 'check.network.title'),
      ok: Boolean(best) || !this.settings.lanEnabled,
      detail:
        lanUrls(port).join(', ') ||
        (this.settings.lanEnabled
          ? uiText(this.uiLocale, 'check.network.none')
          : uiText(this.uiLocale, 'check.network.off'))
    })
    checks.push({
      id: 'relay',
      title: uiText(this.uiLocale, 'check.relay.title'),
      ok: !this.settings.relayUrl || snapshot.relay.connected,
      detail: this.settings.relayUrl
        ? snapshot.relay.connected
          ? snapshot.relay.publicUrl || snapshot.relay.url
          : snapshot.relay.lastError || 'not connected'
        : uiText(this.uiLocale, 'check.relay.notConfigured')
    })
    const critical = checks.filter((c) => c.id !== 'relay' && c.id !== 'cli')
    return { ok: critical.every((c) => c.ok), checks }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.statusTimer) {
      clearTimeout(this.statusTimer)
      this.statusTimer = null
    }
    for (const disposable of this.disposables) {
      try {
        disposable.dispose()
      } catch {
        /* ignore */
      }
    }
    this.disposables.length = 0
    try {
      await this.server.stop()
    } catch {
      /* ignore */
    }
    try {
      await this.store.flush()
    } catch {
      /* ignore */
    }
    if (this.orca.host.has('statusBar.update')) {
      try {
        await this.orca.host.call('statusBar.update', {
          id: 'mobile-status',
          text: uiText(this.uiLocale, 'worker.serverOff'),
          icon: 'globe',
          tone: 'neutral'
        })
      } catch {
        /* ignore */
      }
    }
  }
}

let activeRuntime: Runtime | null = null

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const runtime = new Runtime(orca)
  activeRuntime = runtime
  await runtime.activate()
  orca.log(`AI-HUB Mobile ${VERSION} activated (${os.platform()} ${os.release()})`)
}

export async function deactivate(): Promise<void> {
  const runtime = activeRuntime
  activeRuntime = null
  if (runtime) await runtime.dispose()
}
