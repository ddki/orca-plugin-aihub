import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert, test } from 'orca/testing'
import * as e2ee from '../src/shared/e2ee'
import {
  DEFAULT_SETTINGS,
  type PluginSettings
} from '../src/shared/types'
import { BackendError, type OrcaBackend } from '../src/server/backend'
import {
  canonicalString,
  open as openEnvelope,
  seal,
  sign,
  upAad,
  downAad,
  sseAad,
  derivePairKey,
  deriveSessionKeys,
  pairAad
} from '../src/shared/e2ee'
import { decompressPlain } from '../src/shared/e2ee-plain'
import { unwrapper } from '../src/server/e2ee-request'
import { PairingManager } from '../src/server/pairing'
import { MobileServer } from '../src/server/server'
import { MemoryKeyValueStore, MobileStore } from '../src/server/store'

const root = mkdtempSync(path.join(os.tmpdir(), 'orca-mobile-test-'))
const repoDir = path.join(root, 'demo-repo')
const dataDir = path.join(root, 'data')
mkdirSync(repoDir, { recursive: true })
mkdirSync(dataDir, { recursive: true })

function runGit(cwd: string, args: string[]): void {
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' })
}

function gitAsync(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-C', cwd, ...args],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      (error, stdout, stderr) => {
        if (error) reject(new Error(stderr || error.message))
        else resolve(String(stdout))
      }
    )
  })
}

runGit(repoDir, ['init'])
runGit(repoDir, ['config', 'user.email', 'test@example.com'])
runGit(repoDir, ['config', 'user.name', 'Test User'])
writeFileSync(path.join(repoDir, 'README.md'), '# Demo\n')
runGit(repoDir, ['add', '-A'])
runGit(repoDir, ['commit', '-m', 'initial'])
const branch = execFileSync('git', ['-C', repoDir, 'symbolic-ref', '--short', 'HEAD'], { encoding: 'utf8' }).trim()

type Agent = {
  id: string
  sessionId: string
  kind: 'chat' | 'terminal'
  agent: string
  state: string
  workspaceId: string
  workspaceName: string
  title: string
  lastAssistantMessage: string
  updatedAt: number
  terminalId?: string
}

function makeBackend(workspaces: { id: string; name: string; path: string; branch: string }[]) {
  const agents: Agent[] = [
    {
      id: 'sess-1',
      sessionId: 'sess-1',
      kind: 'chat',
      agent: 'codex',
      state: 'done',
      workspaceId: workspaces[0].id,
      workspaceName: workspaces[0].name,
      title: 'Demo chat',
      lastAssistantMessage: 'hello from the agent',
      updatedAt: Date.now()
    }
  ]
  let transcript = {
    sessionId: 'sess-1',
    kind: 'chat' as const,
    agent: 'codex',
    state: 'done',
    entries: [
      { kind: 'message' as const, role: 'user' as const, text: 'hello' },
      { kind: 'tool' as const, name: 'read', state: 'completed' },
      { kind: 'message' as const, role: 'assistant' as const, text: 'hi there' }
    ],
    limited: false
  }
  const calls: Record<string, unknown[]> = {}
  const record = (name: string, value: unknown): void => {
    ;(calls[name] ||= []).push(value)
  }
  const automations = [
    {
      id: 'auto-1',
      name: 'Nightly',
      prompt: 'Check the build',
      agent: 'codex',
      schedule: '0 2 * * *',
      enabled: true
    }
  ]
  const backend = {
    hostPlatform: 'win32-x64',
    hostName: 'Test Host',
    cliPath: 'orca',
    calls,
    async callHost() {
      return {}
    },
    hasHost() {
      return true
    },
    async runCliJson(args: string[]) {
      if (args[0] === 'status') return { ok: true }
      if (args[0] === 'worktree' && args[1] === 'rm') return { removed: true }
      throw new BackendError('cli_failed', 'fake CLI has no such command')
    },
    async execGit(cwd: string, args: string[]) {
      return gitAsync(cwd, args)
    },
    openFolder() {},
    async listWorkspaces() {
      return workspaces.map((w) => ({ ...w, hostId: 'local', kind: 'worktree' }))
    },
    async findWorkspace(selector: { id?: string; path?: string; name?: string }) {
      const list = workspaces.map((w) => ({ ...w, hostId: 'local', kind: 'worktree' }))
      return (
        list.find(
          (w) =>
            (selector.id && w.id === selector.id) ||
            (selector.path && path.resolve(w.path) === path.resolve(selector.path)) ||
            (selector.name && w.name === selector.name)
        ) || null
      )
    },
    async listProjects() {
      return [{ id: 'proj-1', name: 'Demo Project', kind: 'git', hostId: 'local', path: repoDir }]
    },
    async listAgents() {
      return agents.map((a) => ({ ...a }))
    },
    async getTranscript(sessionId: string) {
      if (sessionId !== 'sess-1') throw new BackendError('not_found', 'session not found')
      return structuredClone(transcript)
    },
    async sendToAgent(sessionId: string, text: string, options: { steer?: boolean }) {
      record('sendToAgent', { sessionId, text, options })
      transcript = {
        ...transcript,
        state: 'working',
        entries: [...transcript.entries, { kind: 'message', role: 'user', text }]
      }
      return { ok: true, accepted: true, requestId: 'req-1' }
    },
    async stopAgent(sessionId: string) {
      record('stopAgent', sessionId)
      return { ok: true, transport: 'terminal-interrupt' }
    },
    async renameSession(sessionId: string, name: string) {
      record('renameSession', { sessionId, name })
      return { renamed: true }
    },
    async searchSessions(q: string) {
      return {
        sessions: agents
          .filter((a) => a.title.toLowerCase().includes(q.toLowerCase()))
          .map((a) => ({ sessionId: a.sessionId, title: a.title, agent: a.agent, state: a.state, updatedAt: a.updatedAt })),
        total: 1
      }
    },
    async createWorkspace(input: Record<string, unknown>) {
      record('createWorkspace', input)
      return { workspaceId: 'ws-created' }
    },
    async openWorkspace(id: string) {
      record('openWorkspace', id)
    },
    async renameWorkspace(id: string, name: string) {
      record('renameWorkspace', { id, name })
    },
    async launchAgent(input: Record<string, unknown>) {
      record('launchAgent', input)
      return { terminalId: 'term-launched' }
    },
    async listModels() {
      return [{ agent: 'codex', models: [{ id: 'gpt-test', label: 'GPT Test', isDefault: true }] }]
    },
    async listAutomations() {
      return automations
    },
    async createAutomation(input: Record<string, unknown>) {
      record('createAutomation', input)
      return { automationId: 'auto-2' }
    },
    async updateAutomation(id: string, patch: Record<string, unknown>) {
      record('updateAutomation', { id, patch })
      return { updated: true }
    },
    async deleteAutomation(id: string) {
      record('deleteAutomation', id)
      return { deleted: true }
    },
    async runAutomation(id: string) {
      record('runAutomation', id)
      return { queued: true }
    },
    async automationRuns(id: string) {
      return { id, runs: [] }
    },
    async listAccounts() {
      return [
        {
          provider: 'codex',
          accounts: [{ id: 'acct-1', label: 'Work', email: 'work@example.com' }],
          activeAccountId: 'acct-1'
        }
      ]
    },
    async selectAccount(agent: string, account: string) {
      record('selectAccount', { agent, account })
      return { selected: true }
    },
    async listPlugins() {
      return [
        {
          pluginKey: 'local.mobile',
          name: 'AI-HUB Mobile',
          version: '1.0.0',
          status: 'running',
          description: 'test plugin'
        }
      ]
    },
    async listPluginCatalogs() {
      return [{ id: 'official', name: 'Official', url: 'https://example.com/catalog.git' }]
    },
    async pluginInstall(input: Record<string, unknown>) {
      record('pluginInstall', input)
      if (!input.approve) {
        throw new BackendError('approval_required', 'This plugin needs approval', {
          fingerprint: 'ap1-testfingerprint'
        })
      }
      return { installed: true }
    },
    async pluginAction(action: string, pluginKey: string) {
      record('pluginAction', { action, pluginKey })
      if (action === 'logs') return 'line one\nline two'
      return { ok: true, action, pluginKey }
    },
    async pluginUpdateAll() {
      return { updated: ['local.mobile'] }
    },
    async pluginLogs(key: string) {
      return `logs for ${key}`
    },
    async officialPair() {
      return {
        available: true,
        pairingUrl: 'orca://pair?code=test',
        endpoint: 'ws://192.168.1.10:6768',
        deviceId: 'official-device-1',
        connectionMode: 'local-only'
      }
    },
    async officialDevices() {
      return { devices: [{ id: 'official-device-1', name: 'Official Phone' }] }
    },
    async officialRevoke(id: string) {
      record('officialRevoke', id)
      return { ok: true }
    },
    async remotePair() {
      return {
        available: true,
        pairingUrl: 'orca://pair?code=remote',
        endpoint: 'ws://192.168.1.10:6768'
      }
    }
  }
  return { backend: backend as unknown as OrcaBackend, calls, agents, automations }
}

type Client = ReturnType<typeof makeClient>

function makeClient(base: string, token: string, deviceKey: Buffer, keyId: string) {
  const keys = deriveSessionKeys(deviceKey)
  async function api(
    method: string,
    route: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {}
  ) {
    const url = new URL(base + '/api/mobile/v1' + route)
    const signed = '/api/mobile/v1' + route.split('?')[0]
    const ts = Date.now()
    const nonce = e2ee.b64url(e2ee.randomBytes(16))
    let bodyText = ''
    if (body !== undefined) {
      const sealed = seal(keys.up, Buffer.from(JSON.stringify(body)), upAad(method, signed))
      bodyText = JSON.stringify({ v: 2, c: sealed.toString('base64') })
    }
    const signature = sign(
      keys.sig,
      canonicalString({
        method,
        path: signed,
        query: url.search,
        ts,
        nonce,
        bodyBytes: Buffer.from(bodyText, 'utf8')
      })
    )
    const headers: Record<string, string> = {
      'x-dsh-proto': '2',
      'x-dsh-device-credential': token,
      'x-dsh-key-id': keyId,
      'x-dsh-ts': String(ts),
      'x-dsh-nonce': nonce,
      'x-dsh-sig': signature,
      ...extraHeaders
    }
    if (body !== undefined) headers['content-type'] = 'application/json'
    const response = await fetch(url, {
      method,
      headers,
      ...(body !== undefined ? { body: bodyText } : {})
    })
    const text = await response.text()
    let json: Record<string, unknown> | null = null
    try {
      json = JSON.parse(text)
    } catch {
      return { status: response.status, json: null, text, headers: response.headers }
    }
    let decoded: Record<string, unknown> = json
    if (json && json.env && typeof json.env === 'object') {
      const env = json.env as { v: number; n: string; c: string; z?: string }
      const inner = JSON.parse(
        decompressPlain(
          openEnvelope(keys.down, unwrapper(env), downAad(method, signed, ts, nonce)),
          env.z
        ).toString('utf8')
      ) as Record<string, unknown>
      decoded = { ...inner, ok: json.ok, revision: json.revision, generatedAt: json.generatedAt }
    } else if (json && json.v === 2) {
      decoded = JSON.parse(
        decompressPlain(
          openEnvelope(keys.down, unwrapper(json as { n: string; c: string }), downAad(method, signed, ts, nonce)),
          (json as { z?: string }).z
        ).toString('utf8')
      ) as Record<string, unknown>
    }
    return { status: response.status, json: decoded, raw: json, text, headers: response.headers }
  }
  return { api, keys }
}

test('server: pairing, E2EE API, files, git, SSE and device lifecycle', async () => {
  const workspaceId = 'ws-1'
  const workspaces = [{ id: workspaceId, name: 'demo', path: repoDir, branch }]
  const fake = makeBackend(workspaces)
  const store = new MobileStore(new MemoryKeyValueStore(), { dataDir })
  await store.load()
  const settings: PluginSettings = {
    ...DEFAULT_SETTINGS,
    enabled: true,
    lanEnabled: false,
    lanPort: 0,
    fixedPort: true,
    bindAddress: '127.0.0.1',
    serverName: 'Test Host'
  }
  const pairing = new PairingManager(store, () => settings.pairingPolicy)
  const server = new MobileServer({
    store,
    pairing,
    backend: fake.backend,
    getSettings: () => settings,
    version: '1.0.0',
    pluginKey: 'local.mobile',
    webRoot: path.join(process.cwd(), 'mobile'),
    assetRoot: path.join(process.cwd(), 'assets'),
    setSetting: async (key, value) => {
      ;(settings as Record<string, unknown>)[key] = value
    }
  })
  await server.start()
  assert.ok(server.port && server.port > 0)
  const base = `http://127.0.0.1:${server.port}`
  try {
    // Health is public.
    const health = await fetch(`${base}/api/mobile/v1/health`).then((r) => r.json())
    assert.equal(health.ok, true)
    assert.equal(health.proto, 2)

    // Missing auth and missing proto are rejected in plaintext.
    const noAuth = await fetch(`${base}/api/mobile/v1/status`)
    assert.equal(noAuth.status, 401)
    assert.equal((await noAuth.json()).code, 'unauthorized')

    const badPair = await fetch(`${base}/api/mobile/v1/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proto: 1 })
    })
    assert.equal(badPair.status, 400)
    assert.equal((await badPair.json()).code, 'legacy-pairing-retired')

    // Pair using the current one-time ticket.
    const deviceKey = e2ee.randomKey()
    const keyId = e2ee.randomBytes(8).toString('hex')
    const pairKey = derivePairKey(Buffer.from(store.pairing.ticket, 'base64url'), store.identity.instanceId)
    const pairSealed = seal(
      pairKey,
      Buffer.from(
        JSON.stringify({
          deviceKey: e2ee.b64url(deviceKey),
          keyId,
          device: { name: 'Test iPhone', platform: 'ios', osVersion: '19.1', appVersion: '1.0.0' }
        })
      ),
      pairAad(store.identity.instanceId)
    )
    const pairRes = await fetch(`${base}/api/mobile/v1/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ instanceId: store.identity.instanceId, sealed: pairSealed.toString('base64') })
    })
    assert.equal(pairRes.status, 200)
    const pairWire = (await pairRes.json()) as { ok: boolean; proto: number; sealed: string }
    assert.equal(pairWire.proto, 2)
    const pairPlain = JSON.parse(
      openEnvelope(pairKey, Buffer.from(pairWire.sealed, 'base64'), pairAad(store.identity.instanceId)).toString(
        'utf8'
      )
    ) as { token: string; deviceId: string; lanUrls: string[]; hostName: string }
    assert.equal(pairPlain.hostName, 'Test Host')
    assert.ok(pairPlain.lanUrls.length === 0)
    assert.equal(store.devices.length, 1)

    const client: Client = makeClient(base, pairPlain.token, deviceKey, keyId)

    // Status and connection info decrypt correctly.
    const status = await client.api('GET', '/status')
    assert.equal(status.status, 200)
    assert.equal(status.json?.ok, true)
    assert.equal(status.json?.instanceId, store.identity.instanceId)
    assert.equal((status.json?.device as Record<string, unknown>)?.name, 'Test iPhone')
    const conn = await client.api('GET', '/connection-info')
    assert.equal(conn.json?.ok, true)
    assert.equal((conn.json?.relay as Record<string, unknown>)?.configured, false)

    // Sessions / transcript / send / stop / search.
    const sessions = await client.api('GET', '/sessions')
    assert.equal(sessions.status, 200)
    assert.equal(sessions.raw?.ok, true)
    assert.equal(typeof sessions.raw?.revision, 'string')
    assert.equal((sessions.json?.sessions as unknown[]).length, 1)
    const transcript = await client.api('GET', '/session/messages?sessionId=sess-1')
    assert.equal(transcript.json?.ok, true)
    assert.equal((transcript.json?.entries as unknown[]).length, 3)
    const sent = await client.api('POST', '/session/send', { sessionId: 'sess-1', text: 'Ship it', steer: true })
    assert.equal(sent.json?.ok, true)
    assert.equal((fake.calls.sendToAgent || []).length, 1)
    const stopped = await client.api('POST', '/session/stop', { sessionId: 'sess-1' })
    assert.equal(stopped.json?.ok, true)
    const search = await client.api('GET', '/session/search?q=demo')
    assert.equal(search.json?.ok, true)
    assert.equal((search.json?.sessions as unknown[]).length, 1)
    const models = await client.api('GET', '/llm/models')
    assert.equal((models.json?.models as unknown[]).length, 1)
    const commands = await client.api('GET', '/commands')
    assert.ok((commands.json?.commands as unknown[]).length > 0)

    // Workspaces / projects / new session.
    const workspacesRes = await client.api('GET', '/workspaces')
    assert.equal((workspacesRes.json?.workspaces as unknown[]).length, 1)
    const projects = await client.api('GET', '/projects')
    assert.equal((projects.json?.projects as unknown[]).length, 1)
    const renamed = await client.api('POST', '/workspace/rename', { workspaceId, name: 'Demo Renamed' })
    assert.equal(renamed.json?.ok, true)
    const created = await client.api('POST', '/workspace/create', { projectId: 'proj-1', name: 'feature-x' })
    assert.equal(created.json?.workspaceId, 'ws-created')
    const newSession = await client.api('POST', '/session/new', {
      workspaceId,
      agent: 'codex',
      prompt: 'Start working'
    })
    assert.equal(newSession.json?.terminalId, 'term-launched')
    const newFromProject = await client.api('POST', '/session/new', {
      projectId: 'proj-1',
      agent: 'codex',
      prompt: 'New worktree task'
    })
    assert.equal(newFromProject.json?.createdWorkspace, true)

    // Files: create, list, read, upload, inbox, rename, delete.
    const createdFile = await client.api('POST', '/file/create', {
      workspaceId,
      path: 'notes/hello.txt',
      content: 'hello mobile'
    })
    assert.equal(createdFile.json?.created, true)
    const listed = await client.api('GET', `/file/list?workspaceId=${encodeURIComponent(workspaceId)}&path=notes`)
    assert.equal((listed.json?.entries as unknown[]).length, 1)
    const read = await client.api(
      'GET',
      `/file/read?workspaceId=${encodeURIComponent(workspaceId)}&path=${encodeURIComponent('notes/hello.txt')}`
    )
    assert.equal(read.json?.text, 'hello mobile')
    const upload = await client.api('POST', '/file/upload', {
      name: 'photo.txt',
      dataBase64: Buffer.from('from phone').toString('base64')
    })
    assert.equal(upload.json?.destination, 'inbox')
    assert.equal(store.inbox.length, 1)
    const inbox = await client.api('GET', '/inbox/status')
    assert.equal(inbox.json?.count, 1)
    const uploadedToWorkspace = await client.api('POST', '/file/upload', {
      workspaceId,
      path: 'notes',
      name: 'phone.txt',
      dataBase64: Buffer.from('workspace upload').toString('base64')
    })
    assert.equal(uploadedToWorkspace.json?.destination, 'workspace')
    const cleanedUpload = await client.api('POST', '/file/delete', {
      workspaceId,
      path: 'notes/phone.txt'
    })
    assert.equal(cleanedUpload.json?.deleted, true)
    // Chunked upload API.
    const begin = await client.api('POST', '/upload/begin', { name: 'chunked.txt', size: 10 })
    const uploadId = String(begin.json?.uploadId)
    const chunk = await client.api('POST', '/upload/chunk', {
      uploadId,
      offset: 0,
      dataBase64: Buffer.from('0123456789').toString('base64')
    })
    assert.equal(chunk.json?.received, 10)
    const finish = await client.api('POST', '/upload/finish', { uploadId })
    assert.equal(finish.json?.destination, 'inbox')
    assert.equal(store.inbox.length, 2)
    const renamedFile = await client.api('POST', '/file/rename', {
      workspaceId,
      path: 'notes/hello.txt',
      newPath: 'notes/renamed.txt'
    })
    assert.equal(renamedFile.json?.renamed, true)
    const deleted = await client.api('POST', '/file/delete', {
      workspaceId,
      path: 'notes/renamed.txt'
    })
    assert.equal(deleted.json?.deleted, true)
    const escape = await client.api(
      'GET',
      `/file/read?workspaceId=${encodeURIComponent(workspaceId)}&path=${encodeURIComponent('../../etc/passwd')}`
    )
    assert.equal(escape.status, 403)
    const cleared = await client.api('POST', '/inbox/clear')
    assert.equal(cleared.json?.cleared, 2)
    assert.equal(store.inbox.length, 0)

    // Git: status, diff, stage, commit, log, branches, commit-message suggestion.
    writeFileSync(path.join(repoDir, 'README.md'), '# Demo\nupdated from test\n')
    writeFileSync(path.join(repoDir, 'new-file.txt'), 'new\n')
    const gitStatus = await client.api('GET', `/git/status?workspaceId=${encodeURIComponent(workspaceId)}`)
    assert.equal(gitStatus.json?.ok, true)
    const files = gitStatus.json?.files as { path: string }[]
    assert.equal(files.length, 2)
    assert.ok(files.some((f) => f.path === 'README.md'))
    const diff = await client.api('GET', `/git/diff?workspaceId=${encodeURIComponent(workspaceId)}`)
    assert.match(String(diff.json?.diff), /updated from test/)
    const suggestion = await client.api('POST', '/git/commit-message', { workspaceId })
    assert.ok(String(suggestion.json?.message).length > 3)
    const staged = await client.api('POST', '/git/stage', { workspaceId, all: true })
    assert.equal(staged.json?.ok, true)
    const committed = await client.api('POST', '/git/commit', {
      workspaceId,
      message: 'test: commit from mobile'
    })
    assert.equal(committed.json?.committed, true)
    assert.match(String(committed.json?.hash), /^[0-9a-f]{40}$/)
    const log = await client.api('GET', `/git/log?workspaceId=${encodeURIComponent(workspaceId)}`)
    assert.equal((log.json?.commits as unknown[]).length, 2)
    const branches = await client.api('GET', `/git/branches?workspaceId=${encodeURIComponent(workspaceId)}`)
    assert.ok((branches.json?.branches as unknown[]).length >= 1)
    const repoInfo = await client.api('GET', `/git/repo?workspaceId=${encodeURIComponent(workspaceId)}`)
    assert.equal((repoInfo.json?.repo as Record<string, unknown>)?.branch, branch)

    // Automations, accounts, plugins.
    const automations = await client.api('GET', '/schedule/list')
    assert.equal((automations.json?.automations as unknown[]).length, 1)
    const createdAuto = await client.api('POST', '/schedule/create', {
      name: 'Morning',
      prompt: 'Summarize inbox',
      agent: 'codex',
      schedule: '0 9 * * *'
    })
    assert.equal(createdAuto.json?.automationId, 'auto-2')
    const paused = await client.api('POST', '/schedule/pause', { id: 'auto-1' })
    assert.equal(paused.json?.ok, true)
    const ran = await client.api('POST', '/schedule/run', { id: 'auto-1' })
    assert.equal(ran.json?.queued, true)
    const accounts = await client.api('GET', '/accounts')
    assert.equal((accounts.json?.accounts as unknown[]).length, 1)
    const selected = await client.api('POST', '/account/select', { agent: 'codex', account: 'acct-1' })
    assert.equal(selected.json?.selected, true)
    const plugins = await client.api('GET', '/plugins')
    assert.equal((plugins.json?.plugins as unknown[]).length, 1)
    const installNeedsApproval = await client.api('POST', '/plugin/install', { target: 'acme.demo' })
    assert.equal(installNeedsApproval.status, 400)
    assert.equal(installNeedsApproval.json?.code, 'approval_required')
    assert.equal(
      (installNeedsApproval.json?.approval as Record<string, unknown>)?.fingerprint,
      'ap1-testfingerprint'
    )
    const installed = await client.api('POST', '/plugin/install', {
      target: 'acme.demo',
      approve: 'ap1-testfingerprint'
    })
    assert.equal(installed.json?.ok, true)
    const logs = await client.api('POST', '/plugin/logs', { pluginKey: 'local.mobile' })
    assert.match(String(logs.json?.logs), /logs for local.mobile/)

    // Official Orca Mobile pairing, devices, remote computer.
    const official = await client.api('GET', '/official/pair')
    assert.equal((official.json?.official as Record<string, unknown>)?.available, true)
    assert.match(String((official.json?.official as Record<string, unknown>)?.qrSvg), /^<svg/)
    const officialDevices = await client.api('GET', '/official/devices')
    assert.equal((officialDevices.json?.devices as unknown[]).length, 1)
    const remote = await client.api('GET', '/remote/pair')
    assert.equal((remote.json?.remote as Record<string, unknown>)?.available, true)
    const featureCards = await client.api('GET', '/extension/cards')
    assert.ok((featureCards.json?.cards as unknown[]).length > 0)

    // Encrypted SSE device stream: first frame is device/hello.
    const streamTs = Date.now()
    const streamNonce = e2ee.b64url(e2ee.randomBytes(16))
    const streamSig = sign(
      client.keys.sig,
      canonicalString({
        method: 'GET',
        path: '/api/mobile/v1/events/stream',
        query: '',
        ts: streamTs,
        nonce: streamNonce,
        bodyBytes: Buffer.alloc(0)
      })
    )
    const controller = new AbortController()
    const streamRes = await fetch(`${base}/api/mobile/v1/events/stream`, {
      headers: {
        accept: 'text/event-stream',
        'x-dsh-proto': '2',
        'x-dsh-device-credential': pairPlain.token,
        'x-dsh-key-id': keyId,
        'x-dsh-ts': String(streamTs),
        'x-dsh-nonce': streamNonce,
        'x-dsh-sig': streamSig
      },
      signal: controller.signal
    })
    assert.equal(streamRes.status, 200)
    assert.equal(streamRes.headers.get('x-dsh-proto'), '2')
    const reader = streamRes.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (!buffer.includes('data: ')) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
    }
    const dataLine = /data: (.+)\n/.exec(buffer)
    assert.ok(dataLine)
    const wire = JSON.parse(dataLine[1]) as { v: number; n: string; c: string; z?: string }
    const frame = JSON.parse(
      decompressPlain(
        openEnvelope(client.keys.down, unwrapper(wire), sseAad('/api/mobile/v1/events/stream', streamTs, streamNonce, 1)),
        wire.z
      ).toString('utf8')
    ) as Record<string, unknown>
    assert.equal(frame.type, 'device/hello')
    assert.equal(frame.instanceId, store.identity.instanceId)
    assert.equal(
      frame.serverTime !== undefined && typeof frame.serverTime === 'number',
      true
    )
    await reader.cancel().catch(() => {})
    controller.abort()

    // Pairing policy deny.
    settings.pairingPolicy = 'deny'
    const deniedPair = await fetch(`${base}/api/mobile/v1/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ instanceId: store.identity.instanceId, sealed: pairSealed.toString('base64') })
    })
    assert.equal(deniedPair.status, 403)
    assert.equal((await deniedPair.json()).code, 'pairing-disabled')
    settings.pairingPolicy = 'code'

    // Revoke self: subsequent calls are rejected with device-revoked.
    const selfRevoke = await client.api('POST', '/device-credential/revoke')
    assert.equal(selfRevoke.json?.revoked, true)
    const afterRevoke = await client.api('GET', '/status')
    assert.equal(afterRevoke.status, 401)
    assert.equal(afterRevoke.json?.code, 'device-revoked')
  } finally {
    await server.stop()
    await store.flush()
    rmSync(root, { recursive: true, force: true })
  }
})
