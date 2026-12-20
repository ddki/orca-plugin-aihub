import { BackendError } from './backend'
import { queryInt, queryValue } from './http'
import {
  asArray,
  asRecord,
  boolField,
  fail,
  ok,
  stringField,
  type RouteDef
} from './route-types'
import { errorMessage } from './store'
import { systemUiLocale, uiText } from '../shared/ui-i18n'

const SCHEDULE_PRESETS = [
  { id: 'every-15m', label: 'Every 15 minutes', schedule: '*/15 * * * *', description: 'Cron expression: every 15 minutes' },
  { id: 'hourly', label: 'Every hour', schedule: '0 * * * *', description: 'Cron expression: at minute 0' },
  { id: 'daily-9', label: 'Every day at 09:00', schedule: '0 9 * * *', description: 'Cron expression: daily at 09:00' },
  { id: 'weekdays-9', label: 'Weekdays at 09:00', schedule: '0 9 * * 1-5', description: 'Cron expression: Monday to Friday at 09:00' },
  { id: 'weekly-mon', label: 'Every Monday at 09:00', schedule: '0 9 * * 1', description: 'Cron expression: weekly' }
]

export const platformRoutes: RouteDef[] = [
  // ── Plugins ──────────────────────────────────────────────────────────
  {
    method: 'GET',
    path: '/plugins',
    auth: 'v2',
    handler: async (ctx) => {
      const [plugins, catalogs] = await Promise.all([
        ctx.server.backend.listPlugins(),
        ctx.server.backend.listPluginCatalogs().catch(() => [])
      ])
      return ok({
        plugins,
        catalogs,
        self: selfInfo(ctx),
        revision: String(plugins.length),
        generatedAt: Date.now()
      })
    }
  },
  {
    method: 'GET',
    path: '/plugin/market',
    auth: 'v2',
    handler: async (ctx) => {
      const [plugins, catalogs] = await Promise.all([
        ctx.server.backend.listPlugins(),
        ctx.server.backend.listPluginCatalogs().catch(() => [])
      ])
      return ok({ plugins, catalogs, self: selfInfo(ctx) })
    }
  },
  {
    method: 'GET',
    path: '/plugin/self',
    auth: 'v2',
    handler: (ctx) => ok({ self: selfInfo(ctx) })
  },
  {
    method: 'POST',
    path: '/plugin/install',
    auth: 'v2',
    handler: (ctx) => installPlugin(ctx)
  },
  {
    method: 'POST',
    path: '/plugin/market/install',
    auth: 'v2',
    handler: (ctx) => installPlugin(ctx)
  },
  {
    method: 'POST',
    path: '/plugin/update',
    auth: 'v2',
    handler: (ctx) => updatePlugin(ctx)
  },
  {
    method: 'POST',
    path: '/plugin/market/update',
    auth: 'v2',
    handler: (ctx) => updatePlugin(ctx)
  },
  {
    method: 'POST',
    path: '/plugin/enable',
    auth: 'v2',
    handler: (ctx) => pluginAction(ctx, 'enable')
  },
  {
    method: 'POST',
    path: '/plugin/disable',
    auth: 'v2',
    handler: (ctx) => pluginAction(ctx, 'disable')
  },
  {
    method: 'POST',
    path: '/plugin/uninstall',
    auth: 'v2',
    handler: (ctx) => pluginAction(ctx, 'uninstall')
  },
  {
    method: 'POST',
    path: '/plugin/restart',
    auth: 'v2',
    handler: (ctx) => pluginAction(ctx, 'restart')
  },
  {
    method: 'POST',
    path: '/plugin/market/enabled',
    auth: 'v2',
    handler: (ctx) => {
      const body = asRecord(ctx.body)
      const enabled = boolField(body, 'enabled', true)
      return pluginAction(ctx, enabled ? 'enable' : 'disable')
    }
  },
  {
    method: 'POST',
    path: '/plugin/market/uninstall',
    auth: 'v2',
    handler: (ctx) => pluginAction(ctx, 'uninstall')
  },
  {
    method: 'GET',
    path: '/plugin/market/logs',
    auth: 'v2',
    handler: async (ctx) => {
      const key =
        queryValue(ctx.url, 'pluginKey') ||
        queryValue(ctx.url, 'key') ||
        stringField(asRecord(ctx.body), 'pluginKey')
      if (!key) return fail(400, 'pluginKey is required', 'invalid_params')
      try {
        const logs = await ctx.server.backend.pluginLogs(key)
        return ok({ pluginKey: key, logs })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'logs_failed')
      }
    }
  },
  {
    method: 'POST',
    path: '/plugin/logs',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const key = stringField(body, 'pluginKey')
      if (!key) return fail(400, 'pluginKey is required', 'invalid_params')
      try {
        const logs = await ctx.server.backend.pluginLogs(key)
        return ok({ pluginKey: key, logs })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'logs_failed')
      }
    }
  },

  // ── Models and accounts ──────────────────────────────────────────────
  {
    method: 'GET',
    path: '/accounts',
    auth: 'v2',
    handler: async (ctx) => {
      const accounts = await ctx.server.backend.listAccounts()
      return ok({ accounts, providers: accounts })
    }
  },
  {
    method: 'GET',
    path: '/channels',
    auth: 'v2',
    handler: async (ctx) => {
      const accounts = await ctx.server.backend.listAccounts()
      return ok({ channels: accounts, accounts })
    }
  },
  {
    method: 'POST',
    path: '/account/select',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const agent = stringField(body, 'agent') || stringField(body, 'provider')
      const account = stringField(body, 'account') || stringField(body, 'accountId')
      if (!agent || !account) return fail(400, 'agent and account are required', 'invalid_params')
      try {
        const result = await ctx.server.backend.selectAccount(agent, account)
        ctx.server.log('info', `account switched for ${agent}: ${account}`)
        return ok({ agent, account, ...result })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'account_failed')
      }
    }
  },
  {
    method: 'GET',
    path: '/deepseek-account',
    auth: 'v2',
    handler: async (ctx) => {
      const accounts = await ctx.server.backend.listAccounts()
      return ok({ providers: accounts })
    }
  },
  {
    method: 'GET',
    path: '/model-meta',
    auth: 'v2',
    handler: async (ctx) => {
      try {
        const models = await ctx.server.backend.listModels()
        return ok({ agents: models })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'models_failed')
      }
    }
  },

  // ── Automations ──────────────────────────────────────────────────────
  {
    method: 'GET',
    path: '/schedule/catalog',
    auth: 'v2',
    handler: () => ok({ catalog: SCHEDULE_PRESETS, presets: SCHEDULE_PRESETS, timezones: ['UTC', 'local'] })
  },
  {
    method: 'GET',
    path: '/schedule/list',
    auth: 'v2',
    handler: async (ctx) => {
      const automations = await ctx.server.backend.listAutomations()
      return ok({
        automations,
        schedules: automations,
        total: automations.length,
        revision: String(automations.length),
        generatedAt: Date.now()
      })
    }
  },
  {
    method: 'GET',
    path: '/schedule',
    auth: 'v2',
    handler: async (ctx) => {
      const automations = await ctx.server.backend.listAutomations()
      return ok({
        automations,
        schedules: automations,
        total: automations.length,
        revision: String(automations.length),
        generatedAt: Date.now()
      })
    }
  },
  {
    method: 'POST',
    path: '/schedule/create',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const name = stringField(body, 'name').trim()
      const prompt = stringField(body, 'prompt').trim()
      const agent = stringField(body, 'agent', 'codex').trim()
      const schedule = stringField(body, 'schedule').trim()
      if (!name || !prompt || !schedule) {
        return fail(400, 'name, prompt and schedule are required', 'invalid_params')
      }
      try {
        const result = await ctx.server.backend.createAutomation({
          name: name.slice(0, 160),
          prompt,
          agent,
          schedule,
          ...(stringField(body, 'projectId') ? { projectId: stringField(body, 'projectId') } : {}),
          ...(stringField(body, 'hostId') ? { hostId: stringField(body, 'hostId') } : {}),
          ...(stringField(body, 'workspaceId') ? { workspaceId: stringField(body, 'workspaceId') } : {}),
          ...(stringField(body, 'timezone') ? { timezone: stringField(body, 'timezone') } : {}),
          ...(body.enabled !== undefined ? { enabled: Boolean(body.enabled) } : {})
        })
        ctx.server.log('info', `automation created: ${name}`)
        ctx.server.store.note('automation', uiText(systemUiLocale(), 'activity.automationCreated', { name }), schedule)
        return ok({ ...result, created: true })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'automation_create_failed')
      }
    }
  },
  {
    method: 'POST',
    path: '/schedule/update',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const id = stringField(body, 'id') || stringField(body, 'automationId')
      if (!id) return fail(400, 'id is required', 'invalid_params')
      const patch: Record<string, unknown> = {}
      for (const key of ['name', 'prompt', 'schedule', 'timezone', 'enabled'] as const) {
        if (key in body) patch[key] = key === 'enabled' ? Boolean(body[key]) : String(body[key] ?? '')
      }
      if (!Object.keys(patch).length) return fail(400, 'nothing to update', 'invalid_params')
      try {
        const result = await ctx.server.backend.updateAutomation(id, patch)
        return ok({ id, ...result })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'automation_update_failed')
      }
    }
  },
  {
    method: 'POST',
    path: '/schedule/pause',
    auth: 'v2',
    handler: (ctx) => setAutomationEnabled(ctx, false)
  },
  {
    method: 'POST',
    path: '/schedule/resume',
    auth: 'v2',
    handler: (ctx) => setAutomationEnabled(ctx, true)
  },
  {
    method: 'POST',
    path: '/schedule/delete',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const id = stringField(body, 'id') || stringField(body, 'automationId')
      if (!id) return fail(400, 'id is required', 'invalid_params')
      try {
        const result = await ctx.server.backend.deleteAutomation(id)
        ctx.server.log('warn', `automation deleted from mobile: ${id}`)
        return ok({ id, ...result })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'automation_delete_failed')
      }
    }
  },
  {
    method: 'POST',
    path: '/schedule/run',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const id = stringField(body, 'id') || stringField(body, 'automationId')
      if (!id) return fail(400, 'id is required', 'invalid_params')
      try {
        const result = await ctx.server.backend.runAutomation(id)
        ctx.server.log('info', `automation run requested: ${id}`)
        return ok({ id, ...result })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'automation_run_failed')
      }
    }
  },
  {
    method: 'GET',
    path: '/schedule/history',
    auth: 'v2',
    handler: async (ctx) => {
      const id = queryValue(ctx.url, 'id') || queryValue(ctx.url, 'automationId')
      if (!id) return fail(400, 'id is required', 'invalid_params')
      try {
        const result = await ctx.server.backend.automationRuns(id)
        return ok({ id, ...result })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'history_failed')
      }
    }
  },

  // ── Subagents / supervisor ───────────────────────────────────────────
  {
    method: 'GET',
    path: '/subagents',
    auth: 'v2',
    handler: async (ctx) => {
      try {
        const raw = await ctx.server.backend.runCliJson<unknown>(
          ['orchestration', 'worker-list', '--json', '--full'],
          { timeoutMs: 15_000 }
        )
        const record = asRecord(raw)
        const rows = Array.isArray(raw)
          ? raw
          : asArray(record.workers || record.items || record.rows || record.subagents)
        const subagents = rows.map((row) => {
          const r = asRecord(row)
          const task = asRecord(r.task)
          return {
            id: String(r.id ?? r.dispatchId ?? r.workerId ?? r.terminalId ?? r.handle ?? ''),
            terminalId: r.terminalId ?? r.terminalHandle ?? r.handle ?? null,
            title: String(
              r.title ?? r.taskTitle ?? r.name ?? r.task ?? task.title ?? r.displayName ?? 'Worker'
            ),
            agent: r.agent ?? null,
            state: String(r.terminalState ?? r.state ?? r.status ?? r.taskStatus ?? 'unknown'),
            phase: r.phase ?? r.taskStatus ?? null,
            workspaceId: r.workspaceId ?? r.worktreeId ?? null,
            runId: r.runId ?? null,
            updatedAt: r.updatedAt ?? r.startedAt ?? null,
            raw: r
          }
        })
        return ok({ subagents, source: 'orchestration', total: subagents.length })
      } catch {
        const agents = await ctx.server.backend.listAgents().catch(() => [])
        const subagents = agents
          .filter((a) => a.kind === 'terminal' && (a.state === 'working' || a.state === 'blocked' || a.state === 'waiting'))
          .map((a) => ({
            id: a.sessionId || a.id,
            terminalId: a.terminalId || null,
            title: a.title || `${a.agent} terminal`,
            agent: a.agent,
            state: a.state,
            phase: null,
            workspaceId: a.workspaceId || null,
            runId: null,
            updatedAt: a.updatedAt || null,
            raw: a
          }))
        return ok({ subagents, source: 'agents', total: subagents.length })
      }
    }
  },
  {
    method: 'POST',
    path: '/subagents/prompt',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const text = stringField(body, 'text') || stringField(body, 'prompt') || stringField(body, 'message')
      if (!text.trim()) return fail(400, 'text is required', 'invalid_params')
      const terminalId = stringField(body, 'terminalId')
      const id = stringField(body, 'id') || stringField(body, 'sessionId')
      try {
        if (terminalId) {
          if (!ctx.server.backend.hasHost('terminal.sendText')) {
            return fail(400, 'terminal.sendText is not available', 'host_unavailable')
          }
          const result = await ctx.server.backend.callHost<{ accepted: boolean }>('terminal.sendText', {
            terminalId,
            text,
            enter: true
          })
          return ok({ accepted: result.accepted, transport: 'terminal' })
        }
        if (!id) return fail(400, 'id or terminalId is required', 'invalid_params')
        const result = await ctx.server.backend.sendToAgent(id, text, { steer: true })
        return ok({ ...result })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'subagent_prompt_failed')
      }
    }
  },
  {
    method: 'POST',
    path: '/subagents/interrupt',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const terminalId = stringField(body, 'terminalId')
      const id = stringField(body, 'id') || stringField(body, 'sessionId')
      try {
        if (terminalId) {
          if (!ctx.server.backend.hasHost('terminal.sendText')) {
            return fail(400, 'terminal.sendText is not available', 'host_unavailable')
          }
          await ctx.server.backend.callHost('terminal.sendText', {
            terminalId,
            text: '\u0003',
            enter: false
          })
          return ok({ interrupted: true, terminalId })
        }
        if (!id) return fail(400, 'id or terminalId is required', 'invalid_params')
        const result = await ctx.server.backend.stopAgent(id)
        return ok({ interrupted: true, ...result })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'subagent_interrupt_failed')
      }
    }
  },
  {
    method: 'GET',
    path: '/supervisor/tasks',
    auth: 'v2',
    handler: async (ctx) => {
      try {
        const raw = await ctx.server.backend.runCliJson<unknown>(['orchestration', 'task-list', '--json'], {
          timeoutMs: 10_000
        })
        const record = asRecord(raw)
        const tasks = Array.isArray(raw) ? raw : asArray(record.tasks || record.items)
        return ok({ tasks, total: tasks.length })
      } catch {
        return ok({ tasks: [], total: 0 })
      }
    }
  },
  {
    method: 'GET',
    path: '/supervisor/knowledge',
    auth: 'v2',
    handler: (ctx) => ok({ cards: ctx.server.snapshot().features })
  },

  // ── Extensions and voice ─────────────────────────────────────────────
  {
    method: 'GET',
    path: '/extension/cards',
    auth: 'v2',
    handler: (ctx) =>
      ok({
        cards: ctx.server.snapshot().features.map((feature) => ({
          id: feature.id,
          title: feature.title,
          description: feature.description,
          status: feature.status,
          kind: 'builtin'
        }))
      })
  },
  {
    method: 'GET',
    path: '/extension/catalog',
    auth: 'v2',
    handler: (ctx) =>
      ok({
        extensions: ctx.server.snapshot().features.map((feature) => ({
          id: feature.id,
          name: feature.title,
          description: feature.description,
          status: feature.status,
          installed: true
        }))
      })
  },
  {
    method: 'GET',
    path: '/extension/data',
    auth: 'v2',
    handler: (ctx) => {
      const id = queryValue(ctx.url, 'id')
      const card = ctx.server
        .snapshot()
        .features.find((feature) => feature.id === id)
      if (!card) return fail(404, 'extension card not found', 'not_found')
      return ok({ card })
    }
  },
  {
    method: 'POST',
    path: '/extension/action',
    auth: 'v2',
    handler: (ctx) => {
      const body = asRecord(ctx.body)
      const action = stringField(body, 'action', 'refresh')
      if (action === 'refresh') {
        ctx.server.notifyState(0)
        return ok({ refreshed: true })
      }
      return ok({ accepted: true, action })
    }
  },
  {
    method: 'GET',
    path: '/voice/config',
    auth: 'v2',
    handler: (ctx) =>
      ok({
        browserSpeech: true,
        providers: [{ id: 'browser', name: 'Browser speech recognition', kind: 'client' }],
        languages: ['zh-CN', 'en-US', 'en-GB', 'ja-JP'],
        maxNoteMb: ctx.server.snapshotSettings.maxUploadMb,
        notePath: '/file/upload',
        noteHint: 'Record a voice note and upload it to the inbox with kind=voice-note.'
      })
  },
  {
    method: 'GET',
    path: '/skills',
    auth: 'v2',
    handler: async (ctx) => {
      try {
        const raw = await ctx.server.backend.runCliJson<unknown>(['skills', 'installed', '--json'], {
          timeoutMs: 10_000
        })
        const record = asRecord(raw)
        const skills = Array.isArray(raw) ? raw : asArray(record.skills || record.items)
        return ok({ skills, total: skills.length })
      } catch {
        return ok({ skills: [], total: 0 })
      }
    }
  },
  {
    method: 'GET',
    path: '/pet/packs',
    auth: 'v2',
    handler: () => ok({ packs: [] })
  },
  {
    method: 'GET',
    path: '/preview',
    auth: 'v2',
    handler: () => fail(501, 'Built-in browser preview needs a WebSocket upgrade route; use Orca desktop browser tabs from desktop Orca.', 'not_supported')
  }
]

function selfInfo(ctx: import('./route-types').RouteContext): Record<string, unknown> {
  const snapshot = ctx.server.snapshot()
  return {
    pluginKey: snapshot.pluginKey,
    name: 'AI-HUB Mobile',
    version: snapshot.version,
    instanceId: snapshot.identity.instanceId,
    server: snapshot.server,
    relay: snapshot.relay,
    tunnel: snapshot.tunnel,
    updatedAt: snapshot.updatedAt
  }
}

async function installPlugin(ctx: import('./route-types').RouteContext) {
  const body = asRecord(ctx.body)
  const target = stringField(body, 'target') || stringField(body, 'id') || stringField(body, 'repo')
  if (!target) return fail(400, 'target is required', 'invalid_params')
  try {
    const result = await ctx.server.backend.pluginInstall({
      target,
      ...(stringField(body, 'approve') ? { approve: stringField(body, 'approve') } : {}),
      ...(stringField(body, 'ref') ? { ref: stringField(body, 'ref') } : {}),
      ...(stringField(body, 'catalog') ? { catalog: stringField(body, 'catalog') } : {})
    })
    ctx.server.log('info', `plugin installed from mobile: ${target}`)
    ctx.server.store.note('plugins', uiText(systemUiLocale(), 'activity.pluginInstalled'), target)
    return ok({ target, result })
  } catch (error) {
    if (error instanceof BackendError) {
      return fail(400, error.message, error.code, { approval: error.data })
    }
    return fail(400, errorMessage(error), 'plugin_install_failed')
  }
}

async function updatePlugin(ctx: import('./route-types').RouteContext) {
  const body = asRecord(ctx.body)
  try {
    if (boolField(body, 'all', false)) {
      const result = await ctx.server.backend.pluginUpdateAll()
      return ok({ updated: true, all: true, result })
    }
    const pluginKey = stringField(body, 'pluginKey') || stringField(body, 'id')
    if (!pluginKey) return fail(400, 'pluginKey or all=true is required', 'invalid_params')
    const result = await ctx.server.backend.pluginAction('update', pluginKey)
    return ok({ updated: true, pluginKey, result })
  } catch (error) {
    if (error instanceof BackendError) {
      return fail(400, error.message, error.code, { approval: error.data })
    }
    return fail(400, errorMessage(error), (error as { code?: string }).code || 'plugin_update_failed')
  }
}

async function pluginAction(
  ctx: import('./route-types').RouteContext,
  action: 'enable' | 'disable' | 'uninstall' | 'restart'
) {
  const body = asRecord(ctx.body)
  const pluginKey = stringField(body, 'pluginKey') || stringField(body, 'id')
  if (!pluginKey) return fail(400, 'pluginKey is required', 'invalid_params')
  try {
    const result = await ctx.server.backend.pluginAction(action, pluginKey)
    ctx.server.log('info', `plugin ${action} from mobile: ${pluginKey}`)
    ctx.server.store.note('plugins', uiText(systemUiLocale(), 'activity.pluginAction', { action }), pluginKey)
    return ok({ pluginKey, action, result })
  } catch (error) {
    if (error instanceof BackendError) {
      return fail(400, error.message, error.code, { approval: error.data })
    }
    return fail(400, errorMessage(error), (error as { code?: string }).code || `plugin_${action}_failed`)
  }
}

async function setAutomationEnabled(ctx: import('./route-types').RouteContext, enabled: boolean) {
  const body = asRecord(ctx.body)
  const id = stringField(body, 'id') || stringField(body, 'automationId')
  if (!id) return fail(400, 'id is required', 'invalid_params')
  try {
    const result = await ctx.server.backend.updateAutomation(id, { enabled })
    return ok({ id, enabled, ...result })
  } catch (error) {
    return fail(
      400,
      errorMessage(error),
      (error as { code?: string }).code || (enabled ? 'automation_resume_failed' : 'automation_pause_failed')
    )
  }
}
