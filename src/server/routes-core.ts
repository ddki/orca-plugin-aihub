import fs from 'node:fs'
import path from 'node:path'
import * as e2ee from '../shared/e2ee'
import {
  DEFAULT_SETTINGS,
  type PluginSettings
} from '../shared/types'
import { headerOf } from './e2ee-request'
import { clientIp, queryInt } from './http'
import { ipv6Candidates, lanUrls } from './network'
import { qrSvg } from './qr'
import { fail, ok, asRecord, boolField, numberField, stringField, type RouteDef, type RouteContext } from './route-types'
import { errorMessage } from './store'
import { systemUiLocale, uiText } from '../shared/ui-i18n'

const KNOWLEDGE = [
  {
    id: 'pairing',
    title: 'Pairing & security',
    body: 'Scan the desktop QR or open its link on this phone. Pairing uses a one-time 32-byte ticket and protocol v2 AES-256-GCM envelopes. After pairing, every API request is encrypted and signed with keys derived from the device key.'
  },
  {
    id: 'sessions',
    title: 'Sessions & chat',
    body: 'Open an agent session to read its transcript, send a queued reply, steer a running turn, or stop it. Chat agents use Orca agent send; terminal agents receive input in their terminal.'
  },
  {
    id: 'workspaces',
    title: 'Workspaces',
    body: 'Browse all Orca worktrees and folder workspaces, open or rename one, or create a new worktree from a project. Folder workspaces can be added from desktop Orca.'
  },
  {
    id: 'files',
    title: 'Files & inbox',
    body: 'Browse and read files inside registered workspaces, create or rename files, and upload files from the phone. Uploads without a workspace land in the plugin inbox on the computer.'
  },
  {
    id: 'git',
    title: 'Git',
    body: 'Inspect status, diffs, branches and log; stage, unstage, commit, switch branches and push from the phone.'
  },
  {
    id: 'automations',
    title: 'Automations',
    body: 'View Orca automations, create new schedules, pause or resume them, run one now, and delete them.'
  },
  {
    id: 'plugins',
    title: 'Plugins',
    body: 'List installed Orca plugins and catalogs, install from a catalog id or Git repository, enable or disable, update, restart and uninstall. Changes that need approval return the approval fingerprint so it can be reviewed.'
  },
  {
    id: 'official-app',
    title: 'Orca official mobile app',
    body: 'The desktop panel can ask Orca for its official mobile pairing link/QR and list or revoke official paired devices.'
  },
  {
    id: 'relay',
    title: 'Relay & tunnels',
    body: 'Run relay/server.mjs on a reachable host and set its URL in settings. The plugin connects outbound and mobile requests travel over the relay. cloudflared or frpc can also be launched automatically.'
  }
]

export const coreRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/health',
    auth: 'public',
    handler: (ctx) => ({
      status: 200,
      body: {
        ok: true,
        service: 'ai-hub-mobile-orca',
        version: ctx.server.version,
        proto: 2,
        instanceId: ctx.server.store.identity.instanceId,
        time: Date.now()
      }
    })
  },
  {
    method: 'GET',
    path: '/pair',
    auth: 'public',
    handler: () => fail(405, 'Use POST /api/mobile/v1/pair', 'method_not_allowed')
  },
  {
    method: 'POST',
    path: '/pair',
    auth: 'public',
    handler: (ctx) => {
      const settings = ctx.server.snapshotSettings
      const port = ctx.server.port || settings.lanPort
      const ip = clientIp(ctx.req)
      const channel = headerOf(ctx.req, 'x-orca-via').trim() || 'lan'
      const outcome = ctx.server.pairing.pair(ctx.body, {
        ip,
        channel,
        hostPlatform: ctx.server.backend.hostPlatform,
        hostName: settings.serverName || ctx.server.backend.hostName,
        lanUrls: settings.lanEnabled ? lanUrls(port) : [],
        ipv6Candidates: ipv6Candidates(port)
      })
      if (outcome.ok) {
        ctx.server.log('info', `pairing request accepted from ${ip}`)
        ctx.server.store.note(
          'pairing',
          uiText(systemUiLocale(), 'activity.phonePaired'),
          `${ip} · ${channel}`
        )
        ctx.server.broadcastEvent({
          type: 'device/paired',
          at: Date.now(),
          instanceId: ctx.server.store.identity.instanceId
        })
        const locale = systemUiLocale()
        ctx.server.notifyUser(
          uiText(locale, 'notify.pairedTitle'),
          uiText(locale, 'notify.pairedBody', { ip })
        )
        ctx.server.notifyState(0)
      } else {
        ctx.server.log('warn', `pairing rejected from ${ip}: ${String(outcome.body.code || outcome.body.error)}`)
      }
      return {
        status: outcome.ok ? outcome.status : outcome.status,
        body: outcome.body,
        ...(outcome.ok ? {} : { headers: outcome.headers })
      }
    }
  },
  {
    method: 'GET',
    path: '/status',
    auth: 'v2',
    handler: (ctx) => {
      const snapshot = ctx.server.snapshot()
      const device = ctx.device
      return ok({
        proto: 2,
        instanceId: snapshot.identity.instanceId,
        version: snapshot.version,
        serverTime: Date.now(),
        uptimeMs: snapshot.server.startedAt ? Date.now() - snapshot.server.startedAt : 0,
        hostName: snapshot.hostName,
        hostPlatform: snapshot.hostPlatform,
        server: snapshot.server,
        relay: snapshot.relay,
        tunnel: snapshot.tunnel,
        pairingPolicy: snapshot.settings.pairingPolicy,
        control: null,
        device: device
          ? {
              id: device.id,
              name: device.name,
              platform: device.platform,
              expiresAt: device.expiresAt,
              createdAt: device.createdAt,
              lastSeenAt: device.lastSeenAt
            }
          : null,
        stats: snapshot.stats,
        inbox: snapshot.inbox
      })
    }
  },
  {
    method: 'GET',
    path: '/connection-info',
    auth: 'v2',
    handler: (ctx) => {
      const snapshot = ctx.server.snapshot()
      const port = ctx.server.port || snapshot.settings.lanPort
      return ok({
        instanceId: snapshot.identity.instanceId,
        port,
        lanUrls: lanUrls(port),
        ipv6Candidates: ipv6Candidates(port),
        preferredUrl: snapshot.pairing.preferredUrl,
        relay: snapshot.relay,
        tunnel: snapshot.tunnel,
        hostName: snapshot.hostName,
        hostPlatform: snapshot.hostPlatform,
        pairingPolicy: snapshot.settings.pairingPolicy
      })
    }
  },
  {
    method: 'POST',
    path: '/device-credential/revoke',
    auth: 'v2',
    handler: (ctx) => {
      if (!ctx.device) return fail(401, 'not authenticated', 'unauthorized')
      const device = ctx.device
      ctx.server.pairing.revoke(device.id)
      ctx.server.broadcastEvent({ type: 'device/revoked', deviceId: device.id, at: Date.now() })
      const locale = systemUiLocale()
      ctx.server.notifyUser(
        uiText(locale, 'notify.revokedTitle'),
        uiText(locale, 'notify.revokedBody', { name: device.name })
      )
      ctx.server.notifyState(0)
      return ok({ revoked: true, deviceId: device.id })
    }
  },
  {
    method: 'GET',
    path: '/devices',
    auth: 'v2',
    handler: (ctx) =>
      ok({
        devices: ctx.server.pairing.publicDevices(),
        currentDeviceId: ctx.device?.id || null
      })
  },
  {
    method: 'POST',
    path: '/devices/revoke',
    auth: 'v2',
    handler: (ctx) => {
      const body = asRecord(ctx.body)
      const id = stringField(body, 'id')
      if (!id) return fail(400, 'id is required', 'invalid_params')
      const revoked = ctx.server.pairing.revoke(id)
      if (!revoked) return fail(404, 'device not found', 'not_found')
      ctx.server.broadcastEvent({ type: 'device/revoked', deviceId: id, at: Date.now() })
      ctx.server.notifyState(0)
      return ok({ revoked: true, deviceId: id })
    }
  },
  {
    method: 'POST',
    path: '/devices/revoke-all',
    auth: 'v2',
    handler: (ctx) => {
      const keepCurrent = boolField(asRecord(ctx.body), 'keepCurrent', false)
      const currentId = ctx.device?.id
      let count = 0
      if (keepCurrent && currentId) {
        for (const device of ctx.server.store.devices) {
          if (device.revokedAt || device.id === currentId) continue
          device.revokedAt = Date.now()
          device.deviceKey = ''
          count += 1
        }
        void ctx.server.store.saveDevices()
      } else {
        count = ctx.server.pairing.revokeAll('revoke-all from phone')
      }
      ctx.server.notifyState(0)
      return ok({ revoked: count })
    }
  },
  {
    method: 'GET',
    path: '/relay/config',
    auth: 'v2',
    handler: (ctx) => {
      const snapshot = ctx.server.snapshot()
      return ok({
        config: {
          relayUrl: snapshot.settings.relayUrl,
          publicRelayFallback: snapshot.settings.publicRelayFallback,
          tunnelProvider: snapshot.settings.tunnelProvider,
          lanEnabled: snapshot.settings.lanEnabled,
          lanPort: snapshot.settings.lanPort,
          fixedPort: snapshot.settings.fixedPort,
          bindAddress: snapshot.settings.bindAddress,
          serverName: snapshot.settings.serverName,
          pairingPolicy: snapshot.settings.pairingPolicy
        },
        status: snapshot.relay,
        tunnel: snapshot.tunnel,
        urls: snapshot.server.urls,
        preferredUrl: snapshot.pairing.preferredUrl
      })
    }
  },
  {
    method: 'POST',
    path: '/relay/reconnect',
    auth: 'v2',
    handler: async (ctx) => {
      await ctx.server.reconnectRelay()
      return ok({ relay: ctx.server.relayStatus() })
    }
  },
  {
    method: 'POST',
    path: '/relay/regenerate',
    auth: 'v2',
    handler: (ctx) => {
      ctx.server.pairing.regenerate()
      ctx.server.notifyState(0)
      return ok({ regenerated: true })
    }
  },
  {
    method: 'POST',
    path: '/relay/revoke-all',
    auth: 'v2',
    handler: (ctx) => {
      const revoked = ctx.server.pairing.revokeAll('revoke-all from phone')
      ctx.server.notifyState(0)
      return ok({ revoked })
    }
  },
  {
    method: 'GET',
    path: '/relay/probe',
    auth: 'v2',
    handler: async (ctx) => {
      const url = ctx.server.relayStatus().url
      if (!url) return ok({ configured: false, reachable: false })
      const started = Date.now()
      try {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 5000)
        timer.unref?.()
        const response = await fetch(`${url}/health`, { signal: controller.signal })
        clearTimeout(timer)
        return ok({
          configured: true,
          reachable: response.ok,
          status: response.status,
          latencyMs: Date.now() - started,
          url
        })
      } catch (error) {
        return ok({
          configured: true,
          reachable: false,
          latencyMs: Date.now() - started,
          url,
          error: errorMessage(error)
        })
      }
    }
  },
  {
    method: 'GET',
    path: '/relay/check-port',
    auth: 'v2',
    handler: (ctx) => {
      const snapshot = ctx.server.snapshot()
      return ok({
        port: snapshot.server.port,
        listening: snapshot.server.running,
        configuredPort: snapshot.settings.lanPort,
        fixedPort: snapshot.settings.fixedPort,
        changed: snapshot.server.port !== snapshot.settings.lanPort
      })
    }
  },
  {
    method: 'GET',
    path: '/relay/diagnostics',
    auth: 'v2',
    handler: (ctx) => {
      const snapshot = ctx.server.snapshot()
      return ok({
        server: snapshot.server,
        relay: snapshot.relay,
        tunnel: snapshot.tunnel,
        pairingPolicy: snapshot.settings.pairingPolicy,
        urls: snapshot.server.urls,
        preferredUrl: snapshot.pairing.preferredUrl,
        host: { name: snapshot.hostName, platform: snapshot.hostPlatform },
        instanceId: snapshot.identity.instanceId
      })
    }
  },
  {
    method: 'GET',
    path: '/host-settings',
    auth: 'v2',
    handler: (ctx) => {
      const snapshot = ctx.server.snapshot()
      return ok({
        settings: snapshot.settings,
        server: snapshot.server,
        relay: snapshot.relay,
        tunnel: snapshot.tunnel,
        inbox: snapshot.inbox
      })
    }
  },
  {
    method: 'POST',
    path: '/host-settings/mutate',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const current = ctx.server.snapshotSettings
      const patch: Partial<PluginSettings> = {}
      for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof PluginSettings)[]) {
        if (!(key in body)) continue
        const value = body[key]
        const defaultValue = DEFAULT_SETTINGS[key]
        if (typeof defaultValue === 'boolean') patch[key] = Boolean(value) as never
        else if (typeof defaultValue === 'number') {
          const num = Number(value)
          if (!Number.isFinite(num)) return fail(400, `${key} must be a number`, 'invalid_params')
          patch[key] = num as never
        } else if (typeof defaultValue === 'string') {
          patch[key] = String(value ?? '') as never
        }
      }
      if (Object.keys(patch).length === 0) {
        return fail(400, 'no recognised settings in request', 'invalid_params')
      }
      try {
        await ctx.server.updateSettings(patch)
      } catch (error) {
        return fail(400, errorMessage(error), 'settings_failed')
      }
      ctx.server.log('info', `settings updated from mobile: ${Object.keys(patch).join(', ')}`)
      const snapshot = ctx.server.snapshot()
      return ok({ settings: snapshot.settings, server: snapshot.server, relay: snapshot.relay })
    }
  },
  {
    method: 'GET',
    path: '/logs',
    auth: 'v2',
    handler: (ctx) => {
      const limit = queryInt(ctx.url, 'limit', 100, 1, 300)
      return ok({ logs: ctx.server.store.logs.slice(-limit) })
    }
  },
  {
    method: 'POST',
    path: '/logs/clear',
    auth: 'v2',
    handler: async (ctx) => {
      ctx.server.store.logs.splice(0, ctx.server.store.logs.length)
      await ctx.server.store.persist('mobile.logs', ctx.server.store.logs)
      ctx.server.notifyState(0)
      return ok({ cleared: true })
    }
  },
  {
    method: 'GET',
    path: '/activity',
    auth: 'v2',
    handler: (ctx) => {
      const limit = queryInt(ctx.url, 'limit', 60, 1, 200)
      return ok({ activity: ctx.server.store.activity.slice(-limit) })
    }
  },
  {
    method: 'GET',
    path: '/stats/overview',
    auth: 'v2',
    handler: (ctx) => {
      const snapshot = ctx.server.snapshot()
      return ok({
        stats: snapshot.stats,
        devices: snapshot.devices.length,
        onlineDevices: snapshot.devices.filter((d) => d.online).length,
        inbox: snapshot.inbox,
        server: snapshot.server,
        relay: snapshot.relay,
        tunnel: snapshot.tunnel,
        uptimeMs: snapshot.server.startedAt ? Date.now() - snapshot.server.startedAt : 0
      })
    }
  },
  {
    method: 'GET',
    path: '/diagnostics',
    auth: 'v2',
    handler: async (ctx) => {
      const checks: { id: string; title: string; ok: boolean; detail: string }[] = []
      const snapshot = ctx.server.snapshot()
      const locale = systemUiLocale()
      checks.push({
        id: 'server',
        title: uiText(locale, 'diag.server.title'),
        ok: snapshot.server.running && Boolean(snapshot.server.port),
        detail: snapshot.server.running
          ? uiText(locale, 'diag.server.listening', {
              host: snapshot.server.host,
              port: snapshot.server.port ?? '—'
            })
          : snapshot.server.error || uiText(locale, 'diag.server.notRunning')
      })
      try {
        const keys = e2ee.deriveSessionKeys(Buffer.alloc(32, 1))
        checks.push({
          id: 'e2ee',
          title: uiText(locale, 'diag.e2ee.title'),
          ok: keys.up.length === 32 && keys.down.length === 32 && keys.sig.length === 32,
          detail: uiText(locale, 'diag.e2ee.ready')
        })
      } catch (error) {
        checks.push({ id: 'e2ee', title: uiText(locale, 'diag.e2ee.title'), ok: false, detail: errorMessage(error) })
      }
      checks.push({
        id: 'storage',
        title: uiText(locale, 'diag.storage.title'),
        ok: Boolean(ctx.server.store.identity.instanceId),
        detail: uiText(locale, 'diag.storage.detail', {
          instance: ctx.server.store.identity.instanceId,
          devices: ctx.server.store.devices.length
        })
      })
      try {
        fs.mkdirSync(ctx.server.store.inboxDir, { recursive: true })
        fs.accessSync(ctx.server.store.inboxDir, fs.constants.W_OK)
        checks.push({
          id: 'inbox',
          title: uiText(locale, 'diag.inbox.title'),
          ok: true,
          detail: ctx.server.store.inboxDir
        })
      } catch (error) {
        checks.push({ id: 'inbox', title: uiText(locale, 'diag.inbox.title'), ok: false, detail: errorMessage(error) })
      }
      try {
        await ctx.server.backend.runCliJson(['status', '--json'], { timeoutMs: 5000 })
        checks.push({ id: 'cli', title: uiText(locale, 'diag.cli.title'), ok: true, detail: uiText(locale, 'diag.cli.ok') })
      } catch (error) {
        checks.push({ id: 'cli', title: uiText(locale, 'diag.cli.title'), ok: false, detail: errorMessage(error) })
      }
      checks.push({
        id: 'host-api',
        title: uiText(locale, 'diag.host-api.title'),
        ok: ctx.server.backend.hasHost('workspace.list'),
        detail: ctx.server.backend.hasHost('workspace.list')
          ? uiText(locale, 'diag.host.ok')
          : uiText(locale, 'diag.host.fallback')
      })
      checks.push({
        id: 'relay',
        title: uiText(locale, 'diag.relay.title'),
        ok: !snapshot.settings.relayUrl || snapshot.relay.connected,
        detail: snapshot.settings.relayUrl
          ? snapshot.relay.connected
            ? uiText(locale, 'diag.relay.connected', { url: snapshot.relay.url })
            : snapshot.relay.lastError || uiText(locale, 'diag.relay.offline')
          : uiText(locale, 'diag.relay.notConfigured')
      })
      checks.push({
        id: 'tunnel',
        title: uiText(locale, 'diag.tunnel.title'),
        ok: snapshot.settings.tunnelProvider === 'off' || snapshot.tunnel.running,
        detail:
          snapshot.settings.tunnelProvider === 'off'
            ? uiText(locale, 'diag.tunnel.off')
            : snapshot.tunnel.running
              ? snapshot.tunnel.url || uiText(locale, 'diag.tunnel.running')
              : snapshot.tunnel.error || uiText(locale, 'diag.tunnel.notRunning')
      })
      return ok({ ok: checks.every((c) => c.ok || c.id === 'relay' || c.id === 'cli' || c.id === 'tunnel'), checks })
    }
  },
  {
    method: 'GET',
    path: '/narration',
    auth: 'v2',
    handler: (ctx) => ok({ enabled: ctx.server.narration })
  },
  {
    method: 'POST',
    path: '/narration',
    auth: 'v2',
    handler: (ctx) => {
      ctx.server.narration = boolField(asRecord(ctx.body), 'enabled', true)
      return ok({ enabled: ctx.server.narration })
    }
  },
  {
    method: 'POST',
    path: '/push-token',
    auth: 'v2',
    handler: (ctx) => {
      const body = asRecord(ctx.body)
      const token = stringField(body, 'token')
      ctx.server.log('info', `push token registration received (${token ? `${token.length} chars` : 'empty'})`)
      return ok({ accepted: Boolean(token), mode: 'in-page' })
    }
  },
  {
    method: 'POST',
    path: '/perf-trace',
    auth: 'v2',
    handler: (ctx) => {
      const body = asRecord(ctx.body)
      if (typeof body.name === 'string') {
        ctx.server.log('info', `perf ${body.name}: ${JSON.stringify(body.value ?? body.durationMs ?? '')}`)
      }
      return ok({ accepted: true })
    }
  },
  {
    method: 'GET',
    path: '/host-web',
    auth: 'v2',
    handler: (ctx) => {
      const snapshot = ctx.server.snapshot()
      return ok({
        url: null,
        preferredUrl: snapshot.pairing.preferredUrl,
        hint: 'Use the desktop panel Remote computer card to create an Orca access link for another computer, or open the official Orca web client through orca serve.',
        endpoints: {
          mobileWeb: snapshot.pairing.preferredUrl ? `${snapshot.pairing.preferredUrl}/mobile/` : null,
          orcaRuntime: 'Use orca pair on the desktop for a remote-computer access link.'
        }
      })
    }
  },
  {
    method: 'GET',
    path: '/phone/status',
    auth: 'v2',
    handler: (ctx) => {
      const snapshot = ctx.server.snapshot()
      return ok({
        device: ctx.device
          ? {
              id: ctx.device.id,
              name: ctx.device.name,
              platform: ctx.device.platform,
              createdAt: ctx.device.createdAt,
              expiresAt: ctx.device.expiresAt,
              lastSeenAt: ctx.device.lastSeenAt,
              online: true
            }
          : null,
        server: snapshot.server,
        connection: snapshot.pairing.preferredUrl,
        devices: snapshot.devices.length,
        pairingPolicy: snapshot.settings.pairingPolicy
      })
    }
  },
  {
    method: 'GET',
    path: '/devices/list',
    auth: 'v2',
    handler: (ctx) => ok({ devices: ctx.server.pairing.publicDevices() })
  },
  {
    method: 'POST',
    path: '/phone/unbind',
    auth: 'v2',
    handler: (ctx) => {
      if (!ctx.device) return fail(401, 'not authenticated', 'unauthorized')
      ctx.server.pairing.revoke(ctx.device.id)
      ctx.server.notifyState(0)
      return ok({ revoked: true })
    }
  },
  {
    method: 'GET',
    path: '/knowledge',
    auth: 'v2',
    handler: () => ok({ cards: KNOWLEDGE })
  },
  {
    method: 'GET',
    path: '/phone/knowledge',
    auth: 'v2',
    handler: () => ok({ cards: KNOWLEDGE })
  },
  {
    method: 'GET',
    path: '/phone/app-access',
    auth: 'v2',
    handler: () => ok({ access: 'full', readOnly: false, note: 'Paired devices have full mobile access, like dsh-mobile-plugin.' })
  },
  {
    method: 'GET',
    path: '/phone/pacing',
    auth: 'v2',
    handler: () => ok({ mode: 'normal', intervalMs: 1500 })
  },
  {
    method: 'GET',
    path: '/official/pair',
    auth: 'v2',
    handler: async (ctx) => {
      const pair = await ctx.server.backend.officialPair({ rotate: ctx.url.searchParams.get('rotate') === '1' })
      const qr = pair.pairingUrl ? qrFor(pair.pairingUrl) : undefined
      ctx.server.officialState = {
        available: pair.available,
        ...(pair.pairingUrl ? { pairingUrl: pair.pairingUrl } : {}),
        ...(pair.endpoint ? { endpoint: pair.endpoint } : {}),
        ...(pair.deviceId ? { deviceId: pair.deviceId } : {}),
        ...(pair.connectionMode ? { connectionMode: pair.connectionMode } : {}),
        ...(pair.webClientUrl !== undefined ? { webClientUrl: pair.webClientUrl } : {}),
        ...(pair.error ? { error: pair.error } : {}),
        ...(qr ? { qrSvg: qr } : {}),
        fetchedAt: Date.now()
      }
      ctx.server.notifyState(0)
      return ok({ official: ctx.server.officialState })
    }
  },
  {
    method: 'GET',
    path: '/official/devices',
    auth: 'v2',
    handler: async (ctx) => {
      const result = await ctx.server.backend.officialDevices()
      return ok({ devices: result.devices, ...(result.error ? { error: result.error } : {}) })
    }
  },
  {
    method: 'POST',
    path: '/official/revoke',
    auth: 'v2',
    handler: async (ctx) => {
      const id = stringField(asRecord(ctx.body), 'id')
      if (!id) return fail(400, 'id is required', 'invalid_params')
      const result = await ctx.server.backend.officialRevoke(id)
      return result.ok ? ok({ revoked: true }) : fail(400, result.error || 'revoke failed', 'revoke_failed')
    }
  },
  {
    method: 'GET',
    path: '/remote/pair',
    auth: 'v2',
    handler: async (ctx) => {
      const pair = await ctx.server.backend.remotePair({ rotate: ctx.url.searchParams.get('rotate') === '1' })
      const qr = pair.pairingUrl ? qrFor(pair.pairingUrl) : undefined
      ctx.server.remoteState = {
        available: pair.available,
        ...(pair.pairingUrl ? { pairingUrl: pair.pairingUrl } : {}),
        ...(pair.endpoint ? { endpoint: pair.endpoint } : {}),
        ...(pair.error ? { error: pair.error } : {}),
        ...(qr ? { qrSvg: qr } : {}),
        fetchedAt: Date.now()
      }
      ctx.server.notifyState(0)
      return ok({ remote: ctx.server.remoteState })
    }
  }
]

function qrFor(text: string): string {
  try {
    // Imported lazily to keep this route file independent of QR internals at module load.
    return qrSvg(text, { label: 'Scan with Orca Mobile' })
  } catch {
    return ''
  }
}
