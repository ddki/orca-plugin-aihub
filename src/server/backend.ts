// Backend adapter: maps Orca host API calls and the Orca CLI to the data the mobile API needs.
import { execFile, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'

export class BackendError extends Error {
  code: string
  data?: unknown
  constructor(code: string, message: string, data?: unknown) {
    super(message)
    this.name = 'BackendError'
    this.code = code
    this.data = data
  }
}

export type WorkspaceInfo = {
  id: string
  name: string
  path: string
  branch: string | null
  kind?: string
  project?: string | null
  projectId?: string | null
  hostId?: string | null
  state?: string
  unread?: boolean
  terminalCount?: number
  lastActivityAt?: number | null
  isArchived?: boolean
}

export type AgentInfo = {
  id: string
  sessionId: string
  kind: 'chat' | 'terminal'
  agent: string
  state: string
  workspaceId?: string | null
  workspaceName?: string | null
  repo?: string | null
  hostId?: string | null
  paneKey?: string | null
  terminalId?: string | null
  title?: string | null
  lastAssistantMessage?: string | null
  updatedAt?: number
}

export type TranscriptEntry =
  | { kind: 'message'; role: 'user' | 'assistant' | 'system'; text: string }
  | { kind: 'tool'; name: string; state: string; id?: string }
  | { kind: 'other'; raw: unknown }

export type AgentTranscript = {
  sessionId: string
  kind: 'chat' | 'terminal' | 'unknown'
  agent: string
  state: string
  entries: TranscriptEntry[]
  limited?: boolean
}

export type ProjectInfo = {
  id: string
  name: string
  kind?: string
  hostId?: string | null
  path?: string
  hidden?: boolean
}

export type AutomationInfo = {
  id: string
  name: string
  agent: string
  prompt: string
  promptTruncated?: boolean
  projectId?: string | null
  hostId?: string | null
  workspaceId?: string | null
  workspaceMode?: string
  schedule?: string | null
  timezone?: string
  enabled?: boolean
  nextRunAt?: number | null
  lastRunAt?: number | null
  createdByThisPlugin?: boolean
}

export type PluginSummary = {
  pluginKey: string
  name: string
  version: string
  status: string
  description?: string
  publisher?: string
  execution?: string
  official?: boolean
  isDev?: boolean
  enabled?: boolean
  capabilities?: unknown[]
  source?: unknown
  [key: string]: unknown
}

export type AccountSummary = {
  provider: string
  accounts: { id: string; label?: string; email?: string; [key: string]: unknown }[]
  activeAccountId: string | null
  [key: string]: unknown
}

export type ModelCatalog = {
  agent: string
  origin?: string
  models: { id: string; label?: string; description?: string; isDefault?: boolean; efforts?: unknown[] }[]
  error?: string
}

export type OfficialPairingResult = {
  available: boolean
  pairingUrl?: string
  endpoint?: string
  deviceId?: string
  connectionMode?: string
  webClientUrl?: string | null
  error?: string
}

export type BackendOptions = {
  orca?: OrcaWorkerApi
  cliPath?: string
  env?: Record<string, string>
  cwd?: string
  log?: (message: string) => void
}

type ExecOptions = {
  timeoutMs?: number
  maxBuffer?: number
  env?: Record<string, string>
  cwd?: string
}

type ExecResult = { stdout: string; stderr: string }

type ExecFailure = Error & {
  code?: string | number
  killed?: boolean
  signal?: NodeJS.Signals | null
  stdout?: string
  stderr?: string
}

export function execFileAsync(file: string, args: string[], options: ExecOptions = {}): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        cwd: options.cwd,
        env: { ...process.env, ...(options.env || {}) },
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: options.maxBuffer ?? 24 * 1024 * 1024,
        timeout: options.timeoutMs ?? 30_000
      },
      (error, stdout, stderr) => {
        if (error) {
          const failure = error as ExecFailure
          failure.stdout = String(stdout ?? '')
          failure.stderr = String(stderr ?? '')
          reject(failure)
          return
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
      }
    )
  })
}

const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g

function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '')
}

function parseJsonLoose(text: string): unknown {
  const trimmed = stripAnsi(text).trim()
  if (!trimmed) throw new Error('empty output')
  try {
    return JSON.parse(trimmed)
  } catch {
    const first = trimmed.indexOf('{')
    const last = trimmed.lastIndexOf('}')
    if (first >= 0 && last > first) {
      return JSON.parse(trimmed.slice(first, last + 1))
    }
    const arrFirst = trimmed.indexOf('[')
    const arrLast = trimmed.lastIndexOf(']')
    if (arrFirst >= 0 && arrLast > arrFirst) {
      return JSON.parse(trimmed.slice(arrFirst, arrLast + 1))
    }
    throw new Error(`output is not JSON: ${trimmed.slice(0, 120)}`)
  }
}

function normaliseCliFailure(error: unknown): BackendError {
  const failure = error as ExecFailure
  const candidates = [failure?.stdout, failure?.stderr].filter(Boolean) as string[]
  for (const raw of candidates) {
    try {
      const parsed = parseJsonLoose(raw) as Record<string, unknown>
      if (parsed && typeof parsed === 'object') {
        const err = (parsed.error && typeof parsed.error === 'object' ? parsed.error : parsed) as Record<
          string,
          unknown
        >
        const code = typeof err.code === 'string' ? err.code : 'cli_failed'
        const message =
          typeof err.message === 'string'
            ? err.message
            : typeof parsed.message === 'string'
              ? parsed.message
              : `orca CLI failed (${String(failure.code ?? 'unknown')})`
        return new BackendError(code, message, err.data ?? err)
      }
    } catch {
      // try the next stream
    }
  }
  const fallbackMessage =
    failure?.stderr?.trim().split('\n')[0] ||
    failure?.stdout?.trim().split('\n')[0] ||
    failure?.message ||
    'orca CLI failed'
  const code = failure?.code === 'ENOENT' ? 'cli_not_found' : 'cli_failed'
  return new BackendError(code, String(fallbackMessage).slice(0, 500), {
    exitCode: failure?.code,
    killed: failure?.killed,
    stdout: failure?.stdout?.slice(0, 2000),
    stderr: failure?.stderr?.slice(0, 2000)
  })
}

export class OrcaBackend {
  readonly cliPath: string
  private readonly env: Record<string, string>
  private readonly cwd?: string
  private readonly orca?: OrcaWorkerApi
  private readonly log: (message: string) => void

  constructor(options: BackendOptions = {}) {
    this.orca = options.orca
    this.cliPath = resolveCliPath(options.cliPath || process.env.ORCA_CLI_PATH)
    this.env = { NO_COLOR: '1', FORCE_COLOR: '0', ...(options.env || {}) }
    this.cwd = options.cwd || os.homedir()
    this.log = options.log || (() => {})
  }

  get hostPlatform(): string {
    return `${process.platform === 'win32' ? 'win32' : process.platform}-${process.arch}`
  }

  get hostName(): string {
    return os.hostname()
  }

  async callHost<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (!this.orca) throw new BackendError('host_unavailable', 'Orca host API is not available')
    const call = this.orca.host.call as unknown as (m: string, p?: unknown) => Promise<unknown>
    try {
      return (await call(method, params)) as T
    } catch (error) {
      const err = error as { code?: string; message?: string }
      throw new BackendError(err?.code || 'host_call_failed', err?.message || `host call ${method} failed`)
    }
  }

  hasHost(method: string): boolean {
    try {
      return Boolean(this.orca?.host.has(method))
    } catch {
      return false
    }
  }

  async runCliJson<T = unknown>(args: string[], options: ExecOptions = {}): Promise<T> {
    try {
      const { stdout } = await execFileAsync(this.cliPath, args, {
        timeoutMs: options.timeoutMs ?? 30_000,
        maxBuffer: options.maxBuffer,
        env: { ...this.env, ...(options.env || {}) },
        cwd: options.cwd ?? this.cwd
      })
      const parsed = parseJsonLoose(stdout) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && 'ok' in parsed) {
        if (parsed.ok === false) {
          const err = (parsed.error && typeof parsed.error === 'object' ? parsed.error : parsed) as Record<
            string,
            unknown
          >
          throw new BackendError(
            typeof err.code === 'string' ? err.code : 'cli_failed',
            typeof err.message === 'string' ? err.message : 'orca CLI failed',
            err.data ?? err
          )
        }
        return parsed.result as T
      }
      return parsed as T
    } catch (error) {
      if (error instanceof BackendError) throw error
      throw normaliseCliFailure(error)
    }
  }

  async execGit(cwd: string, args: string[], options: ExecOptions = {}): Promise<string> {
    try {
      const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
        timeoutMs: options.timeoutMs ?? 20_000,
        maxBuffer: options.maxBuffer ?? 24 * 1024 * 1024,
        env: { ...this.env, GIT_TERMINAL_PROMPT: '0', ...(options.env || {}) }
      })
      return stdout
    } catch (error) {
      const failure = error as ExecFailure
      const message = failure?.stderr?.trim() || failure?.message || 'git failed'
      throw new BackendError('git_failed', message.slice(0, 800))
    }
  }

  // ── Workspaces and projects ──────────────────────────────────────────

  async listWorkspaces(): Promise<WorkspaceInfo[]> {
    try {
      const result = await this.callHost<{
        workspaces: {
          id: string
          kind?: string
          name: string
          project?: string | null
          projectId?: string | null
          path: string
          branch: string | null
          hostId?: string | null
          status?: { state?: string; unread?: boolean; terminalCount?: number; lastActivityAt?: number | null }
        }[]
      }>('workspace.list', { includeStatus: true })
      return (result.workspaces || []).map((w) => ({
        id: w.id,
        name: w.name,
        path: w.path,
        branch: w.branch,
        kind: w.kind,
        project: w.project,
        projectId: w.projectId,
        hostId: w.hostId,
        state: w.status?.state,
        unread: w.status?.unread,
        terminalCount: w.status?.terminalCount,
        lastActivityAt: w.status?.lastActivityAt
      }))
    } catch (error) {
      this.log(`workspace.list host call failed, falling back to CLI: ${String(error)}`)
    }
    try {
      const result = await this.runCliJson<{
        worktrees?: {
          id: string
          path: string
          displayName?: string
          branch?: string | null
          hostId?: string
          workspaceStatus?: string
          lastActivityAt?: number
          isArchived?: boolean
          isUnread?: boolean
          projectId?: string
        }[]
        workspaces?: unknown[]
      }>(['worktree', 'list', '--limit', '200', '--json'])
      const rows = result.worktrees || []
      return rows.map((w) => ({
        id: w.id,
        name: w.displayName || path.basename(w.path),
        path: w.path,
        branch: w.branch ? w.branch.replace(/^refs\/heads\//, '') : null,
        kind: 'worktree',
        hostId: w.hostId || 'local',
        state: w.workspaceStatus,
        unread: w.isUnread,
        lastActivityAt: w.lastActivityAt,
        isArchived: w.isArchived,
        projectId: w.projectId
      }))
    } catch (error) {
      throw error instanceof BackendError ? error : new BackendError('cli_failed', String(error))
    }
  }

  async findWorkspace(selector: { id?: string; path?: string; name?: string }): Promise<WorkspaceInfo | null> {
    const list = await this.listWorkspaces()
    if (selector.id) {
      const byId = list.find((w) => w.id === selector.id)
      if (byId) return byId
    }
    if (selector.path) {
      const normal = path.resolve(selector.path)
      const byPath = list.find((w) => path.resolve(w.path) === normal)
      if (byPath) return byPath
    }
    if (selector.name) {
      const byName = list.find((w) => w.name === selector.name)
      if (byName) return byName
    }
    return null
  }

  async listProjects(): Promise<ProjectInfo[]> {
    try {
      const result = await this.callHost<{ projects: ProjectInfo[] }>('project.list')
      return (result.projects || []).map((p) => ({
        id: p.id,
        name: p.name,
        kind: p.kind,
        hostId: p.hostId,
        path: p.path,
        hidden: p.hidden
      }))
    } catch {
      try {
        const result = await this.runCliJson<{ projects?: ProjectInfo[] }>(['project', 'list', '--json'])
        return (result.projects || []).map((p) => ({
          id: String(p.id),
          name: String(p.name || p.id),
          kind: p.kind,
          hostId: p.hostId,
          path: p.path,
          hidden: p.hidden
        }))
      } catch {
        return []
      }
    }
  }

  async openWorkspace(workspaceId: string): Promise<void> {
    await this.callHost('workspace.open', { workspaceId })
  }

  async renameWorkspace(workspaceId: string, name: string): Promise<void> {
    await this.callHost('workspace.rename', { workspaceId, name })
  }

  async createWorkspace(input: {
    projectId: string
    name?: string
    baseBranch?: string
    agent?: string
    prompt?: string
    open?: boolean
  }): Promise<{ workspaceId: string; terminalId?: string }> {
    const result = await this.callHost<{ workspaceId: string; terminalId?: string }>('workspace.create', input)
    return { workspaceId: result.workspaceId, terminalId: result.terminalId }
  }

  // ── Agents / sessions ────────────────────────────────────────────────

  async listAgents(): Promise<AgentInfo[]> {
    let cliAgents: AgentInfo[] | null = null
    try {
      const result = await this.runCliJson<{
        agents?: {
          orcaSessionId?: string
          kind?: string
          agent?: string
          state?: string
          worktreeId?: string
          workspace?: string
          repo?: string
          hostId?: string
          paneKey?: string
          title?: string
          lastAssistantMessage?: string | null
          updatedAt?: number
        }[]
      }>(['agent', 'list', '--json'], { timeoutMs: 20_000 })
      cliAgents = (result.agents || [])
        .filter((a) => a.orcaSessionId)
        .map((a) => ({
          id: String(a.orcaSessionId),
          sessionId: String(a.orcaSessionId),
          kind: a.kind === 'terminal' ? 'terminal' : 'chat',
          agent: String(a.agent || 'agent'),
          state: String(a.state || 'unknown'),
          workspaceId: a.worktreeId || null,
          workspaceName: a.workspace || null,
          repo: a.repo || null,
          hostId: a.hostId || null,
          paneKey: a.paneKey || null,
          title: a.title || null,
          lastAssistantMessage: a.lastAssistantMessage || null,
          updatedAt: Number(a.updatedAt) || 0
        }))
    } catch (error) {
      const detail =
        error instanceof BackendError
          ? `${error.message} :: ${JSON.stringify(error.data || {}).slice(0, 1200)}`
          : String(error)
      this.log(`agent list CLI failed: ${detail}`)
    }

    // Fill terminal ids for agents in the focused workspace, and discover terminal-only agents.
    let focused: AgentInfo[] = []
    try {
      const result = await this.callHost<{
        agents: {
          terminalId: string | null
          title: string | null
          agent: string | null
          state: string
          stateStartedAt: number
          sessionId?: string | null
          task?: { title: string } | null
        }[]
      }>('agents.list')
      focused = (result.agents || []).map((a) => ({
        id: a.sessionId ? String(a.sessionId) : `terminal:${a.terminalId || crypto.randomUUID()}`,
        sessionId: a.sessionId ? String(a.sessionId) : '',
        kind: 'terminal' as const,
        agent: a.agent || 'terminal',
        state: a.state,
        terminalId: a.terminalId,
        title: a.title || a.task?.title || null,
        updatedAt: a.stateStartedAt,
        paneKey: a.terminalId
      }))
    } catch {
      // host agents.list is optional for the CLI-backed path
    }

    if (cliAgents) {
      const bySession = new Map(focused.filter((a) => a.sessionId).map((a) => [a.sessionId, a]))
      for (const agent of cliAgents) {
        const match = bySession.get(agent.sessionId)
        if (match?.terminalId) {
          agent.terminalId = match.terminalId
          if (agent.kind === 'terminal') agent.paneKey = match.terminalId
        }
        if (agent.kind === 'terminal' && match && !agent.terminalId) agent.terminalId = match.terminalId
      }
      // Terminal agents that the CLI did not include (rare).
      for (const f of focused) {
        if (f.sessionId && cliAgents.some((a) => a.sessionId === f.sessionId)) continue
        if (!f.sessionId && focused.length) cliAgents.push({ ...f, kind: 'terminal' })
      }
      return cliAgents.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    }

    // CLI unavailable: fall back to the host API across workspaces.
    let workspaces: WorkspaceInfo[] = []
    try {
      workspaces = await this.listWorkspaces()
    } catch {
      workspaces = []
    }
    const merged: AgentInfo[] = [...focused]
    const seen = new Set(merged.map((a) => a.paneKey || a.terminalId || a.id))
    for (const workspace of workspaces.slice(0, 40)) {
      try {
        const result = await this.callHost<{
          agents: {
            terminalId: string | null
            title: string | null
            agent: string | null
            state: string
            stateStartedAt: number
            sessionId?: string | null
            task?: { title: string } | null
          }[]
        }>('agents.list', { workspaceId: workspace.id })
        for (const a of result.agents || []) {
          const key = a.terminalId || a.sessionId || ''
          if (key && seen.has(key)) continue
          if (key) seen.add(key)
          merged.push({
            id: a.sessionId ? String(a.sessionId) : `terminal:${a.terminalId || crypto.randomUUID()}`,
            sessionId: a.sessionId ? String(a.sessionId) : '',
            kind: 'terminal',
            agent: a.agent || 'terminal',
            state: a.state,
            workspaceId: workspace.id,
            workspaceName: workspace.name,
            repo: workspace.project || null,
            hostId: workspace.hostId || 'local',
            paneKey: a.terminalId,
            terminalId: a.terminalId,
            title: a.title || a.task?.title || null,
            updatedAt: a.stateStartedAt
          })
        }
      } catch {
        // ignore one workspace failure
      }
    }
    return merged.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  async resolveTerminalId(agent: AgentInfo): Promise<string | null> {
    if (agent.terminalId) return agent.terminalId
    if (!this.orca) return null
    try {
      if (agent.workspaceId) {
        const result = await this.callHost<{
          agents: { terminalId: string | null; sessionId?: string | null; title?: string | null }[]
        }>('agents.list', { workspaceId: agent.workspaceId })
        const hit = (result.agents || []).find(
          (a) => (agent.sessionId && a.sessionId === agent.sessionId) || (agent.title && a.title === agent.title)
        )
        return hit?.terminalId || null
      }
      const result = await this.callHost<{
        agents: { terminalId: string | null; sessionId?: string | null; title?: string | null }[]
      }>('agents.list')
      const hit = (result.agents || []).find(
        (a) => (agent.sessionId && a.sessionId === agent.sessionId) || (agent.title && a.title === agent.title)
      )
      return hit?.terminalId || null
    } catch {
      return null
    }
  }

  async getTranscript(sessionId: string, limit = 50): Promise<AgentTranscript> {
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit) || 50))
    try {
      const result = await this.runCliJson<{
        orcaSessionId?: string
        kind?: string
        agent?: string
        state?: string
        limited?: boolean
        entries?: { kind?: string; role?: string; text?: string; name?: string; state?: string; id?: string }[]
      }>(['agent', 'read', sessionId, '--limit', String(safeLimit), '--json'], { timeoutMs: 20_000 })
      const entries: TranscriptEntry[] = []
      for (const entry of result.entries || []) {
        if (entry.kind === 'message') {
          entries.push({
            kind: 'message',
            role: entry.role === 'user' ? 'user' : entry.role === 'system' ? 'system' : 'assistant',
            text: String(entry.text ?? '')
          })
        } else if (entry.kind === 'tool') {
          entries.push({
            kind: 'tool',
            name: String(entry.name || 'tool'),
            state: String(entry.state || 'unknown'),
            ...(entry.id ? { id: String(entry.id) } : {})
          })
        } else {
          entries.push({ kind: 'other', raw: entry })
        }
      }
      return {
        sessionId,
        kind: result.kind === 'terminal' ? 'terminal' : result.kind === 'chat' ? 'chat' : 'unknown',
        agent: String(result.agent || 'agent'),
        state: String(result.state || 'unknown'),
        entries,
        limited: Boolean(result.limited)
      }
    } catch (error) {
      const agents = await this.listAgents().catch(() => [] as AgentInfo[])
      const agent = agents.find((a) => a.sessionId === sessionId || a.id === sessionId)
      if (agent?.terminalId) {
        try {
          const result = await this.callHost<{ lines: string[] }>('terminal.read', {
            terminalId: agent.terminalId,
            maxLines: Math.min(2000, safeLimit * 40)
          })
          return {
            sessionId,
            kind: 'terminal',
            agent: agent.agent,
            state: agent.state,
            entries: [
              { kind: 'message', role: 'assistant', text: (result.lines || []).join('\n') }
            ]
          }
        } catch {
          // fall through to the original error
        }
      }
      throw error
    }
  }

  async sendToAgent(
    sessionId: string,
    text: string,
    options: { steer?: boolean } = {}
  ): Promise<Record<string, unknown>> {
    const agents = await this.listAgents()
    const agent = agents.find((a) => a.sessionId === sessionId || a.id === sessionId)
    if (agent && (agent.kind === 'terminal' || (!agent.sessionId && agent.terminalId))) {
      const terminalId = await this.resolveTerminalId(agent)
      if (!terminalId) throw new BackendError('terminal_not_found', '找不到该终端，可能已经关闭')
      const result = await this.callHost<{ accepted: boolean }>('terminal.sendText', {
        terminalId,
        text,
        enter: true
      })
      return { ok: true, accepted: result.accepted, transport: 'terminal', requestId: null }
    }
    const args = ['agent', 'send', sessionId, text, '--json']
    if (options.steer) args.push('--now')
    const result = await this.runCliJson<Record<string, unknown>>(args, { timeoutMs: 30_000 })
    return { ...result, transport: 'chat' }
  }

  async stopAgent(sessionId: string): Promise<{ ok: boolean; transport: string }> {
    const agents = await this.listAgents()
    const agent = agents.find((a) => a.sessionId === sessionId || a.id === sessionId)
    if (!agent) throw new BackendError('not_found', '找不到这条会话')
    const terminalId = await this.resolveTerminalId(agent)
    if (!terminalId) {
      throw new BackendError('terminal_not_found', '无法定位运行中的终端，可能该会话已结束')
    }
    await this.callHost('terminal.sendText', { terminalId, text: '\u0003', enter: false })
    return { ok: true, transport: 'terminal-interrupt' }
  }

  async renameSession(sessionId: string, name: string): Promise<Record<string, unknown>> {
    return this.runCliJson(['chat', 'rename', '--session', sessionId, '--name', name, '--json'])
  }

  async launchAgent(input: {
    workspaceId: string
    agent: string
    prompt?: string
    model?: string
    effort?: string
    surface?: 'chat' | 'terminal'
  }): Promise<{ terminalId: string }> {
    const params: Record<string, unknown> = {
      workspaceId: input.workspaceId,
      agent: input.agent
    }
    if (input.prompt) params.prompt = input.prompt
    const result = await this.callHost<{ terminalId: string }>('agent.launch', params)
    return { terminalId: result.terminalId }
  }

  async searchSessions(
    query: string,
    limit = 30
  ): Promise<{ sessions: Record<string, unknown>[]; total: number }> {
    const q = query.trim().toLowerCase()
    const results: Record<string, unknown>[] = []
    const agents = await this.listAgents().catch(() => [] as AgentInfo[])
    for (const agent of agents) {
      const haystack = `${agent.title || ''}\n${agent.lastAssistantMessage || ''}\n${agent.workspaceName || ''}\n${agent.agent}`.toLowerCase()
      if (q && !haystack.includes(q)) continue
      results.push({
        sessionId: agent.sessionId || agent.id,
        kind: agent.kind,
        agent: agent.agent,
        title: agent.title || 'Untitled session',
        workspaceId: agent.workspaceId,
        workspace: agent.workspaceName,
        state: agent.state,
        updatedAt: agent.updatedAt,
        snippet: (agent.lastAssistantMessage || '').slice(0, 180),
        source: 'active'
      })
    }
    try {
      const history = await this.callHost<{
        sessions: {
          sessionId: string
          agent: string
          title: string
          workspaceId?: string | null
          branch?: string | null
          createdAt?: number | null
          updatedAt: number
          messageCount?: number
          totalTokens?: number
          running?: boolean
        }[]
      }>('agent.listSessions', { limit: 200 })
      for (const session of history.sessions || []) {
        if (results.some((r) => r.sessionId === session.sessionId)) continue
        if (q && !String(session.title || '').toLowerCase().includes(q) && !String(session.agent).toLowerCase().includes(q)) {
          continue
        }
        results.push({
          sessionId: session.sessionId,
          agent: session.agent,
          title: session.title || 'Untitled session',
          workspaceId: session.workspaceId,
          branch: session.branch,
          updatedAt: session.updatedAt,
          createdAt: session.createdAt,
          messageCount: session.messageCount,
          totalTokens: session.totalTokens,
          running: session.running,
          source: 'history'
        })
      }
    } catch {
      // history is optional; active agents still answer
    }
    results.sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
    return { sessions: results.slice(0, Math.max(1, Math.min(100, limit))), total: results.length }
  }

  // ── Automations ──────────────────────────────────────────────────────

  async listAutomations(): Promise<AutomationInfo[]> {
    try {
      const result = await this.callHost<{ automations: AutomationInfo[] }>('automation.list')
      return result.automations || []
    } catch {
      const result = await this.runCliJson<{ automations?: AutomationInfo[]; items?: AutomationInfo[] }>([
        'automations',
        'list',
        '--json'
      ])
      return result.automations || result.items || []
    }
  }

  async createAutomation(input: {
    name: string
    prompt: string
    agent: string
    projectId?: string
    hostId?: string
    workspaceId?: string
    schedule: string
    timezone?: string
    enabled?: boolean
    creationKey?: string
  }): Promise<{ automationId: string }> {
    const result = await this.callHost<{ automationId: string }>('automation.create', input)
    return { automationId: result.automationId }
  }

  async updateAutomation(
    automationId: string,
    patch: { name?: string; prompt?: string; schedule?: string; timezone?: string; enabled?: boolean }
  ): Promise<{ updated: boolean; reason?: string }> {
    return this.callHost('automation.update', { automationId, ...patch })
  }

  async deleteAutomation(automationId: string): Promise<{ deleted: boolean; reason?: string }> {
    return this.callHost('automation.delete', { automationId })
  }

  async runAutomation(automationId: string): Promise<Record<string, unknown>> {
    return this.runCliJson(['automations', 'run', '--id', automationId, '--json'])
  }

  async automationRuns(automationId: string): Promise<Record<string, unknown>> {
    return this.runCliJson(['automations', 'runs', '--id', automationId, '--json'])
  }

  // ── Models and accounts ──────────────────────────────────────────────

  async listModels(): Promise<ModelCatalog[]> {
    const result = await this.runCliJson<ModelCatalog[]>(['agent', 'models', '--json'], { timeoutMs: 60_000 })
    return Array.isArray(result) ? result : []
  }

  async listAccounts(): Promise<AccountSummary[]> {
    const result = await this.runCliJson<Record<string, unknown>>(['account', 'list', '--json'])
    const out: AccountSummary[] = []
    for (const [provider, raw] of Object.entries(result || {})) {
      if (!raw || typeof raw !== 'object') continue
      if (provider === 'rateLimits') continue
      const value = raw as Record<string, unknown>
      if (!Array.isArray(value.accounts) && !('activeAccountId' in value)) continue
      out.push({
        provider,
        accounts: Array.isArray(value.accounts)
          ? (value.accounts as Record<string, unknown>[]).map((a) => ({
              id: String(a.id ?? a.accountId ?? a.email ?? ''),
              ...(typeof a.label === 'string' ? { label: a.label } : {}),
              ...(typeof a.email === 'string' ? { email: a.email } : {}),
              ...a
            }))
          : [],
        activeAccountId:
          typeof value.activeAccountId === 'string' ? value.activeAccountId : null,
        ...value
      })
    }
    return out
  }

  async selectAccount(agent: string, account: string): Promise<Record<string, unknown>> {
    return this.runCliJson(['account', 'select', '--agent', agent, '--account', account, '--json'])
  }

  // ── Plugins ──────────────────────────────────────────────────────────

  async listPlugins(): Promise<PluginSummary[]> {
    const result = await this.runCliJson<{ plugins: PluginSummary[] }>(['plugin', 'list', '--json'])
    return result.plugins || []
  }

  async listPluginCatalogs(): Promise<Record<string, unknown>[]> {
    try {
      const result = await this.runCliJson<{ catalogs: Record<string, unknown>[] }>([
        'plugin',
        'catalog',
        'list',
        '--json'
      ])
      return result.catalogs || []
    } catch {
      return []
    }
  }

  async pluginInstall(input: {
    target: string
    approve?: string
    ref?: string
    catalog?: string
  }): Promise<Record<string, unknown>> {
    const args = ['plugin', 'install', input.target, '--json']
    if (input.ref) args.push('--ref', input.ref)
    if (input.catalog) args.push('--catalog', input.catalog)
    if (input.approve) args.push('--approve', input.approve)
    return this.runCliJson<Record<string, unknown>>(args, { timeoutMs: 120_000 })
  }

  async pluginAction(
    action: 'enable' | 'disable' | 'uninstall' | 'restart' | 'update' | 'logs',
    pluginKey: string
  ): Promise<Record<string, unknown>> {
    const args = ['plugin', action, pluginKey]
    if (action !== 'logs') args.push('--json')
    return this.runCliJson<Record<string, unknown>>(args, { timeoutMs: 120_000 })
  }

  async pluginUpdateAll(): Promise<Record<string, unknown>> {
    return this.runCliJson(['plugin', 'update', '--all', '--json'], { timeoutMs: 120_000 })
  }

  async pluginLogs(pluginKey: string): Promise<string> {
    try {
      const { stdout } = await execFileAsync(this.cliPath, ['plugin', 'logs', pluginKey], {
        timeoutMs: 20_000,
        env: this.env,
        cwd: this.cwd
      })
      return stdout
    } catch (error) {
      throw normaliseCliFailure(error)
    }
  }

  // ── Official Orca Mobile pairing and remote computer ─────────────────

  async officialPair(options: { rotate?: boolean; address?: string; relay?: boolean } = {}): Promise<OfficialPairingResult> {
    const args = ['pair', '--mobile', '--json']
    if (options.rotate) args.push('--rotate')
    if (options.address) args.push('--address', options.address)
    if (options.relay) args.push('--relay')
    try {
      const result = await this.runCliJson<Record<string, unknown>>(args, { timeoutMs: 30_000 })
      return {
        available: result.available !== false,
        pairingUrl: typeof result.pairingUrl === 'string' ? result.pairingUrl : undefined,
        endpoint: typeof result.endpoint === 'string' ? result.endpoint : undefined,
        deviceId: typeof result.deviceId === 'string' ? result.deviceId : undefined,
        connectionMode: typeof result.connectionMode === 'string' ? result.connectionMode : undefined,
        webClientUrl:
          typeof result.webClientUrl === 'string' || result.webClientUrl === null
            ? (result.webClientUrl as string | null)
            : undefined,
        ...(result.available === false && typeof result.reason === 'string' ? { error: result.reason } : {})
      }
    } catch (error) {
      return { available: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async officialDevices(): Promise<{ devices: Record<string, unknown>[]; error?: string }> {
    try {
      const result = await this.runCliJson<{ devices?: Record<string, unknown>[] }>(['pair', 'devices', '--json'])
      return { devices: result.devices || [] }
    } catch (error) {
      return { devices: [], error: error instanceof Error ? error.message : String(error) }
    }
  }

  async officialRevoke(deviceId: string): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.runCliJson(['pair', 'revoke', deviceId, '--json'])
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async remotePair(options: { rotate?: boolean; address?: string } = {}): Promise<OfficialPairingResult> {
    const args = ['pair', '--json']
    if (options.rotate) args.push('--rotate')
    if (options.address) args.push('--address', options.address)
    try {
      const result = await this.runCliJson<Record<string, unknown>>(args, { timeoutMs: 30_000 })
      return {
        available: result.available !== false,
        pairingUrl: typeof result.pairingUrl === 'string' ? result.pairingUrl : undefined,
        endpoint: typeof result.endpoint === 'string' ? result.endpoint : undefined,
        connectionMode: typeof result.connectionMode === 'string' ? result.connectionMode : undefined,
        ...(result.available === false && typeof result.reason === 'string' ? { error: result.reason } : {})
      }
    } catch (error) {
      return { available: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  openFolder(folder: string): void {
    const command =
      process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
    const child = spawn(command, [folder], { detached: true, stdio: 'ignore', windowsHide: false })
    child.on('error', () => {})
    child.unref()
  }
}

export type Backend = OrcaBackend

/**
 * Finds the Orca CLI by absolute path. On Windows a worker's cwd is often Orca's
 * install directory, where a bare `orca` can resolve to Orca.exe itself and launch
 * Electron as Node. Scanning PATH avoids that current-directory trap.
 */
export function resolveCliPath(explicit?: string): string {
  const direct = explicit || process.env.ORCA_CLI_COMMAND
  if (direct && existsSync(direct)) return direct
  const names = process.platform === 'win32' ? ['orca.exe', 'orca.cmd', 'orca'] : ['orca']
  const pathValue = process.env.PATH || process.env.Path || ''
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) continue
    for (const name of names) {
      const full = path.join(dir, name)
      try {
        if (existsSync(full)) return full
      } catch {
        /* ignore unreadable PATH entries */
      }
    }
  }
  return explicit || process.env.ORCA_CLI_COMMAND || 'orca'
}
