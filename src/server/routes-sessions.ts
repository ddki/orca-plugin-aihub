import crypto from 'node:crypto'
import { queryBool, queryInt, queryValue } from './http'
import {
  asRecord,
  boolField,
  fail,
  ok,
  stringField,
  type RouteDef
} from './route-types'
import { errorMessage } from './store'
import type { AgentInfo, ModelCatalog, WorkspaceInfo } from './backend'
import { systemUiLocale, uiText } from '../shared/ui-i18n'

const AGENT_COMMANDS = [
  { id: 'continue', name: 'Continue', description: 'Ask the agent to continue its current task', kind: 'prompt', body: 'continue' },
  { id: 'yes', name: 'Yes', description: 'Confirm the pending question', kind: 'prompt', body: 'yes' },
  { id: 'no', name: 'No', description: 'Decline the pending question', kind: 'prompt', body: 'no' },
  { id: 'status', name: 'Status', description: 'Ask for a concise progress summary', kind: 'prompt', body: 'Give me a concise status update.' },
  { id: 'tests', name: 'Run tests', description: 'Run the project test suite', kind: 'prompt', body: 'Run the test suite and report the result.' },
  { id: 'diff', name: 'Review diff', description: 'Review the current changes for issues', kind: 'prompt', body: 'Review the current diff for bugs and regressions.' },
  { id: 'stop', name: 'Stop', description: 'Interrupt the running agent', kind: 'action', action: 'stop' }
]

let modelCache: { at: number; data: ModelCatalog[] } | null = null

export const sessionRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/sessions',
    auth: 'v2',
    handler: async (ctx) => {
      const [agents, workspaces] = await Promise.all([
        ctx.server.backend.listAgents(),
        ctx.server.backend.listWorkspaces().catch(() => [] as WorkspaceInfo[])
      ])
      const workspaceId = queryValue(ctx.url, 'workspaceId')
      const state = queryValue(ctx.url, 'state')
      const agentFilter = queryValue(ctx.url, 'agent')
      const query = queryValue(ctx.url, 'q').trim().toLowerCase()
      const archived = queryBool(ctx.url, 'archived', false)
      const byId = new Map(workspaces.map((w) => [w.id, w]))
      const byName = new Map(workspaces.map((w) => [w.name, w]))
      const enriched = agents
        .map((agent) => {
          const workspace =
            (agent.workspaceId && byId.get(agent.workspaceId)) ||
            (agent.workspaceName && byName.get(agent.workspaceName)) ||
            null
          return {
            ...agent,
            workspaceId: agent.workspaceId || workspace?.id || null,
            workspaceName: agent.workspaceName || workspace?.name || null,
            workspacePath: workspace?.path || null,
            workspaceBranch: workspace?.branch || null
          }
        })
        .filter((agent) => {
          if (workspaceId && agent.workspaceId !== workspaceId) return false
          if (state && agent.state !== state) return false
          if (agentFilter && agent.agent !== agentFilter) return false
          if (query) {
            const hay = `${agent.title || ''}\n${agent.lastAssistantMessage || ''}\n${agent.workspaceName || ''}\n${agent.agent}`.toLowerCase()
            if (!hay.includes(query)) return false
          }
          if (!archived && agent.workspaceId) {
            const ws = byId.get(agent.workspaceId)
            if (ws?.isArchived) return false
          }
          return true
        })
      return ok({
        sessions: enriched,
        total: enriched.length,
        revision: revisionOf(enriched),
        generatedAt: Date.now()
      })
    }
  },
  {
    method: 'GET',
    path: '/sessions/monitor',
    auth: 'v2',
    handler: async (ctx) => {
      const agents = await ctx.server.backend.listAgents()
      const rows = agents.map((agent) => ({
        sessionId: agent.sessionId || agent.id,
        title: agent.title || 'Untitled session',
        agent: agent.agent,
        kind: agent.kind,
        state: agent.state,
        workspaceId: agent.workspaceId,
        workspaceName: agent.workspaceName,
        updatedAt: agent.updatedAt || 0,
        needsAttention: agent.state === 'blocked' || agent.state === 'waiting'
      }))
      return ok({ agents: rows, total: rows.length, revision: revisionOf(rows), generatedAt: Date.now() })
    }
  },
  {
    method: 'GET',
    path: '/events/stream',
    auth: 'v2',
    handler: (ctx) => ctx.server.openEventStream(ctx)
  },
  {
    method: 'GET',
    path: '/session',
    auth: 'v2',
    handler: async (ctx) => {
      const sessionId = queryValue(ctx.url, 'sessionId') || queryValue(ctx.url, 'id')
      if (!sessionId) return fail(400, 'sessionId is required', 'invalid_params')
      const limit = queryInt(ctx.url, 'limit', 50, 1, 100)
      const [agents, transcript] = await Promise.all([
        ctx.server.backend.listAgents().catch(() => [] as AgentInfo[]),
        ctx.server.backend.getTranscript(sessionId, limit)
      ])
      const agent = agents.find((a) => a.sessionId === sessionId || a.id === sessionId) || null
      return ok({ session: agent, transcript })
    }
  },
  {
    method: 'GET',
    path: '/session/messages',
    auth: 'v2',
    handler: async (ctx) => {
      const sessionId = queryValue(ctx.url, 'sessionId') || queryValue(ctx.url, 'id')
      if (!sessionId) return fail(400, 'sessionId is required', 'invalid_params')
      const limit = queryInt(ctx.url, 'limit', 60, 1, 100)
      const transcript = await ctx.server.backend.getTranscript(sessionId, limit)
      return ok({
        sessionId: transcript.sessionId,
        kind: transcript.kind,
        agent: transcript.agent,
        state: transcript.state,
        entries: transcript.entries,
        messages: transcript.entries,
        limited: transcript.limited || false
      })
    }
  },
  {
    method: 'GET',
    path: '/session/stream',
    auth: 'v2',
    handler: (ctx) => {
      const sessionId = queryValue(ctx.url, 'sessionId') || queryValue(ctx.url, 'id')
      if (!sessionId) return fail(400, 'sessionId is required', 'invalid_params')
      return ctx.server.openSessionStream(ctx, sessionId)
    }
  },
  {
    method: 'POST',
    path: '/session/send',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const sessionId = stringField(body, 'sessionId')
      const text = stringField(body, 'text')
      if (!sessionId) return fail(400, 'sessionId is required', 'invalid_params')
      if (!text.trim()) return fail(400, 'text is required', 'invalid_params')
      if (text.length > 100_000) return fail(400, 'text is too long', 'invalid_params')
      const steer = boolField(body, 'steer', false) || boolField(body, 'now', false) || boolField(body, 'interrupt', false)
      try {
        const result = await ctx.server.backend.sendToAgent(sessionId, text, { steer })
        ctx.server.log('info', `sent ${text.length} chars to session ${sessionId.slice(0, 8)} (${steer ? 'steer' : 'queue'})`)
        ctx.server.store.note(
          'session',
          uiText(systemUiLocale(), 'activity.messageSent', { session: sessionId.slice(0, 8) }),
          text.slice(0, 120)
        )
        ctx.server.broadcastEvent({
          type: 'device/session-activity',
          sessionId,
          at: Date.now(),
          reason: 'user-message'
        })
        ctx.server.notifyState()
        return ok({ sessionId, ...result })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'send_failed')
      }
    }
  },
  {
    method: 'POST',
    path: '/session/stop',
    auth: 'v2',
    handler: async (ctx) => {
      const sessionId = stringField(asRecord(ctx.body), 'sessionId')
      if (!sessionId) return fail(400, 'sessionId is required', 'invalid_params')
      try {
        const result = await ctx.server.backend.stopAgent(sessionId)
        ctx.server.log('info', `stop requested for session ${sessionId.slice(0, 8)}`)
        ctx.server.broadcastEvent({ type: 'device/session-activity', sessionId, at: Date.now(), reason: 'stop' })
        return ok({ sessionId, ...result })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'stop_failed')
      }
    }
  },
  {
    method: 'POST',
    path: '/session/new',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const agent = stringField(body, 'agent', 'codex')
      const prompt = stringField(body, 'prompt')
      const model = stringField(body, 'model')
      const effort = stringField(body, 'effort')
      let workspaceId = stringField(body, 'workspaceId')
      let createdWorkspace = false
      if (!workspaceId) {
        const projectId = stringField(body, 'projectId')
        if (!projectId) return fail(400, 'workspaceId or projectId is required', 'invalid_params')
        try {
          const created = await ctx.server.backend.createWorkspace({
            projectId,
            ...(stringField(body, 'name') ? { name: stringField(body, 'name') } : {}),
            ...(stringField(body, 'baseBranch') ? { baseBranch: stringField(body, 'baseBranch') } : {})
          })
          workspaceId = created.workspaceId
          createdWorkspace = true
          ctx.server.log('info', `created workspace ${workspaceId}`)
          ctx.server.store.note('workspace', uiText(systemUiLocale(), 'activity.workspaceCreated'), workspaceId)
        } catch (error) {
          return fail(400, errorMessage(error), (error as { code?: string }).code || 'workspace_create_failed')
        }
      }
      try {
        const launched = await ctx.server.backend.launchAgent({
          workspaceId,
          agent,
          ...(prompt ? { prompt } : {}),
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {})
        })
        ctx.server.log('info', `launched ${agent} in workspace ${workspaceId}`)
        ctx.server.store.note(
          'session',
          uiText(systemUiLocale(), 'activity.sessionStarted', { agent }),
          workspaceId
        )
        ctx.server.broadcastEvent({
          type: 'device/session-activity',
          at: Date.now(),
          reason: 'new-session',
          workspaceId
        })
        ctx.server.notifyState()
        return ok({ workspaceId, terminalId: launched.terminalId, agent, createdWorkspace })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'launch_failed')
      }
    }
  },
  {
    method: 'POST',
    path: '/session/rename',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const sessionId = stringField(body, 'sessionId')
      const name = stringField(body, 'name').trim()
      if (!sessionId) return fail(400, 'sessionId is required', 'invalid_params')
      if (!name) return fail(400, 'name is required', 'invalid_params')
      try {
        const result = await ctx.server.backend.renameSession(sessionId, name.slice(0, 200))
        return ok({ sessionId, name, renamed: true, ...result })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'rename_failed')
      }
    }
  },
  {
    method: 'GET',
    path: '/session/search',
    auth: 'v2',
    handler: async (ctx) => {
      const q = queryValue(ctx.url, 'q')
      const limit = queryInt(ctx.url, 'limit', 30, 1, 100)
      const result = await ctx.server.backend.searchSessions(q, limit)
      return ok({ query: q, ...result })
    }
  },
  {
    method: 'GET',
    path: '/session/models',
    auth: 'v2',
    handler: async (ctx) => ok(await modelsPayload(ctx.server.backend))
  },
  {
    method: 'GET',
    path: '/llm/models',
    auth: 'v2',
    handler: async (ctx) => ok(await modelsPayload(ctx.server.backend))
  },
  {
    method: 'GET',
    path: '/commands',
    auth: 'v2',
    handler: () => ok({ commands: AGENT_COMMANDS, agents: AGENT_COMMANDS })
  },
  {
    method: 'GET',
    path: '/workspaces',
    auth: 'v2',
    handler: async (ctx) => {
      const workspaces = await ctx.server.backend.listWorkspaces()
      return ok({
        workspaces,
        total: workspaces.length,
        revision: revisionOf(workspaces),
        generatedAt: Date.now()
      })
    }
  },
  {
    method: 'GET',
    path: '/projects',
    auth: 'v2',
    handler: async (ctx) => {
      const projects = await ctx.server.backend.listProjects()
      return ok({ projects, total: projects.length })
    }
  },
  {
    method: 'POST',
    path: '/workspace/open',
    auth: 'v2',
    handler: async (ctx) => {
      const workspaceId = stringField(asRecord(ctx.body), 'workspaceId')
      if (!workspaceId) return fail(400, 'workspaceId is required', 'invalid_params')
      try {
        await ctx.server.backend.openWorkspace(workspaceId)
        return ok({ opened: true, workspaceId })
      } catch (error) {
        return fail(400, errorMessage(error), 'open_failed')
      }
    }
  },
  {
    method: 'POST',
    path: '/workspace/rename',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const workspaceId = stringField(body, 'workspaceId')
      const name = stringField(body, 'name').trim()
      if (!workspaceId) return fail(400, 'workspaceId is required', 'invalid_params')
      if (!name) return fail(400, 'name is required', 'invalid_params')
      try {
        await ctx.server.backend.renameWorkspace(workspaceId, name.slice(0, 120))
        ctx.server.broadcastEvent({ type: 'device/workspaces-changed', at: Date.now() })
        return ok({ renamed: true, workspaceId, name })
      } catch (error) {
        return fail(400, errorMessage(error), 'rename_failed')
      }
    }
  },
  {
    method: 'POST',
    path: '/workspace/create',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const projectId = stringField(body, 'projectId')
      if (!projectId) return fail(400, 'projectId is required', 'invalid_params')
      try {
        const result = await ctx.server.backend.createWorkspace({
          projectId,
          ...(stringField(body, 'name') ? { name: stringField(body, 'name') } : {}),
          ...(stringField(body, 'baseBranch') ? { baseBranch: stringField(body, 'baseBranch') } : {}),
          ...(boolField(body, 'open', false) ? { open: true } : {})
        })
        ctx.server.log('info', `workspace created: ${result.workspaceId}`)
        ctx.server.store.note('workspace', uiText(systemUiLocale(), 'activity.workspaceCreated'), result.workspaceId)
        ctx.server.broadcastEvent({ type: 'device/workspaces-changed', at: Date.now() })
        ctx.server.notifyState()
        return ok({ ...result, created: true })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'workspace_create_failed')
      }
    }
  },
  {
    method: 'POST',
    path: '/workspace/delete',
    auth: 'v2',
    handler: async (ctx) => {
      const workspaceId = stringField(asRecord(ctx.body), 'workspaceId')
      if (!workspaceId) return fail(400, 'workspaceId is required', 'invalid_params')
      try {
        await ctx.server.backend.runCliJson(['worktree', 'rm', '--worktree', workspaceId, '--force', '--json'], {
          timeoutMs: 60_000
        })
        ctx.server.log('warn', `workspace removed from mobile: ${workspaceId}`)
        ctx.server.store.note('workspace', uiText(systemUiLocale(), 'activity.workspaceRemoved'), workspaceId)
        ctx.server.broadcastEvent({ type: 'device/workspaces-changed', at: Date.now() })
        return ok({ deleted: true, workspaceId })
      } catch (error) {
        return fail(400, errorMessage(error), (error as { code?: string }).code || 'delete_failed')
      }
    }
  },
  {
    method: 'GET',
    path: '/approvals',
    auth: 'v2',
    handler: (ctx) => {
      ctx.server.store.pruneApprovals()
      return ok({
        approvals: ctx.server.store.approvals.slice(-40),
        pending: ctx.server.store.pendingApprovals().length
      })
    }
  },
  {
    method: 'POST',
    path: '/approval/respond',
    auth: 'v2',
    handler: (ctx) => {
      const body = asRecord(ctx.body)
      const id = stringField(body, 'id') || stringField(body, 'approvalId')
      if (!id) return fail(400, 'id is required', 'invalid_params')
      const approved = boolField(body, 'approved', false) || boolField(body, 'allow', false)
      if (!ctx.server.decideApproval(id, approved, 'mobile')) {
        return fail(404, 'approval not found or already decided', 'not_found')
      }
      ctx.server.log('info', `approval ${id} ${approved ? 'approved' : 'denied'} from mobile`)
      return ok({ id, approved, status: approved ? 'approved' : 'denied' })
    }
  },
  {
    method: 'POST',
    path: '/question/respond',
    auth: 'v2',
    handler: (ctx) => {
      const body = asRecord(ctx.body)
      const sessionId = stringField(body, 'sessionId')
      const answer = body.answer ?? body.text ?? body.value
      if (sessionId && typeof answer === 'string' && answer.trim()) {
        // Orca's chat has no host question API; replying in the agent session is the safe equivalent.
        return ctx.server.backend
          .sendToAgent(sessionId, answer.trim(), { steer: true })
          .then((result) => ok({ answered: true, via: 'session-message', ...result }))
          .catch((error) => fail(400, errorMessage(error), 'question_failed'))
      }
      return fail(400, 'sessionId and answer are required', 'invalid_params')
    }
  }
]

async function modelsPayload(backend: import('./backend').OrcaBackend): Promise<{ models: ModelCatalog[] }> {
  if (modelCache && Date.now() - modelCache.at < 45_000) return { models: modelCache.data }
  try {
    const models = await backend.listModels()
    modelCache = { at: Date.now(), data: models }
    return { models }
  } catch (error) {
    return { models: [], error: errorMessage(error) } as unknown as { models: ModelCatalog[] }
  }
}

function revisionOf(data: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 20)
}
