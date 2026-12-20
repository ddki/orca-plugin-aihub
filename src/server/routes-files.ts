import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { InboxFile } from '../shared/types'
import type { WorkspaceInfo } from './backend'
import { clientIp, queryBool, queryInt, queryValue } from './http'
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

type HttpError = Error & { status: number; code: string }

function httpError(status: number, message: string, code: string): HttpError {
  return Object.assign(new Error(message), { status, code })
}

const TEXT_MIME: Record<string, string> = {
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.ts': 'text/typescript',
  '.tsx': 'text/tsx',
  '.js': 'text/javascript',
  '.jsx': 'text/jsx',
  '.css': 'text/css',
  '.html': 'text/html',
  '.yml': 'text/yaml',
  '.yaml': 'text/yaml',
  '.toml': 'text/plain',
  '.txt': 'text/plain',
  '.py': 'text/x-python',
  '.go': 'text/x-go',
  '.rs': 'text/x-rust',
  '.sh': 'text/x-shellscript',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'])
const SKIP_DIRS = new Set(['.git', 'node_modules'])

type UploadSession = {
  id: string
  name: string
  size: number
  received: number
  chunks: Map<number, Buffer>
  workspaceId?: string
  dir?: string
  kind?: string
  createdAt: number
  deviceId?: string
}

const uploads = new Map<string, UploadSession>()

function cleanupUploads(): void {
  const cutoff = Date.now() - 60 * 60 * 1000
  for (const [id, session] of uploads) {
    if (session.createdAt < cutoff) uploads.delete(id)
  }
}

function comparable(p: string): string {
  return process.platform === 'win32' ? p.toLowerCase() : p
}

function isInside(root: string, target: string): boolean {
  const r = comparable(path.resolve(root))
  const t = comparable(path.resolve(target))
  return t === r || t.startsWith(r + path.sep)
}

function assertInside(root: string, target: string): void {
  if (!isInside(root, target)) {
    throw httpError(403, 'path escapes the workspace', 'forbidden_path')
  }
  let realRoot: string
  try {
    realRoot = fs.realpathSync(root)
  } catch {
    throw httpError(404, 'workspace folder does not exist', 'workspace_missing')
  }
  let probe = path.resolve(target)
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe)
    if (parent === probe) break
    probe = parent
  }
  try {
    const realProbe = fs.realpathSync(probe)
    if (!isInside(realRoot, realProbe)) {
      throw httpError(403, 'path escapes the workspace through a link', 'forbidden_path')
    }
  } catch (error) {
    if ((error as HttpError).status) throw error
  }
}

function workspacePath(workspace: WorkspaceInfo, rel: string): string {
  const cleaned = String(rel || '').replace(/^[/\\]+/, '')
  const target = path.resolve(workspace.path, cleaned)
  assertInside(workspace.path, target)
  return target
}

function relativePath(root: string, target: string): string {
  const rel = path.relative(root, target)
  return rel ? rel.split(path.sep).join('/') : ''
}

async function requireWorkspace(
  ctx: Parameters<RouteHandlerLike>[0],
  workspaceId: string
): Promise<WorkspaceInfo> {
  if (!workspaceId) throw httpError(400, 'workspaceId is required', 'invalid_params')
  const workspace = await ctx.server.backend.findWorkspace({ id: workspaceId })
  if (!workspace) throw httpError(404, 'workspace not found', 'workspace_not_found')
  if (workspace.hostId && workspace.hostId !== 'local') {
    throw httpError(400, 'only workspaces on this computer support direct file access', 'remote_workspace')
  }
  return workspace
}

type RouteHandlerLike = (ctx: import('./route-types').RouteContext) => Promise<import('./http').RouteResult> | import('./http').RouteResult

function safeName(name: string): string {
  const base = path.basename(String(name || 'upload.bin')).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim()
  return base && base !== '.' && base !== '..' ? base.slice(0, 180) : 'upload.bin'
}

function uniquePath(dir: string, name: string): string {
  let candidate = path.join(dir, name)
  if (!fs.existsSync(candidate)) return candidate
  const ext = path.extname(name)
  const stem = name.slice(0, name.length - ext.length)
  for (let i = 1; i < 1000; i++) {
    candidate = path.join(dir, `${stem} (${i})${ext}`)
    if (!fs.existsSync(candidate)) return candidate
  }
  return path.join(dir, `${stem}-${Date.now()}${ext}`)
}

async function listDirectory(workspace: WorkspaceInfo, rel: string, includeAll = false) {
  const dir = workspacePath(workspace, rel)
  let stat: fs.Stats
  try {
    stat = await fs.promises.stat(dir)
  } catch {
    throw httpError(404, 'directory not found', 'not_found')
  }
  if (!stat.isDirectory()) throw httpError(400, 'path is not a directory', 'not_directory')
  const dirents = await fs.promises.readdir(dir, { withFileTypes: true })
  const entries: {
    name: string
    path: string
    type: 'file' | 'dir' | 'link' | 'other'
    size: number | null
    modifiedAt: number | null
  }[] = []
  for (const dirent of dirents) {
    if (!includeAll && SKIP_DIRS.has(dirent.name)) continue
    const full = path.join(dir, dirent.name)
    let type: 'file' | 'dir' | 'link' | 'other' = 'other'
    let size: number | null = null
    let modifiedAt: number | null = null
    try {
      const st = await fs.promises.stat(full)
      type = st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other'
      size = st.isFile() ? st.size : null
      modifiedAt = st.mtimeMs
    } catch {
      type = 'link'
    }
    entries.push({
      name: dirent.name,
      path: relativePath(workspace.path, full),
      type,
      size,
      modifiedAt
    })
  }
  entries.sort((a, b) => {
    if (a.type === 'dir' && b.type !== 'dir') return -1
    if (a.type !== 'dir' && b.type === 'dir') return 1
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  })
  const limit = 500
  return {
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    path: relativePath(workspace.path, dir),
    entries: entries.slice(0, limit),
    truncated: entries.length > limit,
    total: entries.length
  }
}

async function writeUploadedBuffer(
  ctx: Parameters<RouteHandlerLike>[0],
  input: { name: string; buffer: Buffer; workspaceId?: string; dir?: string; kind?: string }
): Promise<Record<string, unknown>> {
  const settings = ctx.server.snapshotSettings
  const maxBytes = settings.maxUploadMb * 1024 * 1024
  if (input.buffer.length > maxBytes) {
    throw httpError(413, `file is larger than ${settings.maxUploadMb} MB`, 'too_large')
  }
  if (input.workspaceId) {
    const workspace = await requireWorkspace(ctx, input.workspaceId)
    const dir = workspacePath(workspace, input.dir || '')
    const st = await fs.promises.stat(dir).catch(() => null)
    if (!st || !st.isDirectory()) throw httpError(400, 'target directory does not exist', 'not_directory')
    const target = uniquePath(dir, safeName(input.name))
    assertInside(workspace.path, target)
    await fs.promises.writeFile(target, input.buffer)
    const rel = relativePath(workspace.path, target)
    ctx.server.log('info', `uploaded ${input.name} to workspace ${workspace.name}/${rel} (${input.buffer.length} bytes)`)
    ctx.server.store.note(
      'files',
      uiText(systemUiLocale(), 'activity.fileUploadedWorkspace', { workspace: workspace.name }),
      rel
    )
    return {
      destination: 'workspace',
      workspaceId: workspace.id,
      path: rel,
      name: path.basename(target),
      size: input.buffer.length
    }
  }
  await fs.promises.mkdir(ctx.server.store.inboxDir, { recursive: true })
  const target = uniquePath(ctx.server.store.inboxDir, safeName(input.name))
  await fs.promises.writeFile(target, input.buffer)
  const file: InboxFile = {
    id: crypto.randomUUID(),
    name: path.basename(target),
    size: input.buffer.length,
    sha256: crypto.createHash('sha256').update(input.buffer).digest('hex'),
    uploadedAt: Date.now(),
    ...(ctx.device?.name ? { fromDevice: ctx.device.name } : {}),
    path: target
  }
  ctx.server.store.inbox.push(file)
  await ctx.server.store.saveInbox()
  ctx.server.log('info', `uploaded ${file.name} to inbox (${file.size} bytes)`)
  ctx.server.store.note('files', uiText(systemUiLocale(), 'activity.fileUploadedInbox'), file.name)
  ctx.server.notifyState()
  return {
    destination: 'inbox',
    file,
    inbox: { dir: ctx.server.store.inboxDir, count: ctx.server.store.inbox.length }
  }
}

// ── git helpers ─────────────────────────────────────────────────────────

function validateRelPaths(paths: string[]): string[] {
  if (!Array.isArray(paths) || paths.length === 0) throw httpError(400, 'paths are required', 'invalid_params')
  const out: string[] = []
  for (const raw of paths) {
    const value = String(raw || '').replace(/\\/g, '/')
    if (!value || value.startsWith('/') || value.split('/').includes('..')) {
      throw httpError(400, `invalid path: ${raw}`, 'invalid_params')
    }
    out.push(value)
    if (out.length >= 200) break
  }
  return out
}

function parseGitStatus(raw: string): {
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  detached: boolean
  files: { path: string; status: string; staged: boolean; unstaged: boolean; renamedFrom?: string; untracked?: boolean; conflicted?: boolean }[]
} {
  const parts = raw.split('\0').filter((p) => p !== '')
  let branch: string | null = null
  let upstream: string | null = null
  let ahead = 0
  let behind = 0
  let detached = false
  const files: ReturnType<typeof parseGitStatus>['files'] = []
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]
    if (line.startsWith('## ')) {
      const info = line.slice(3).trim()
      if (info.startsWith('No commits yet on ')) {
        branch = info.slice('No commits yet on '.length).trim() || null
      } else if (info.startsWith('HEAD (no branch)')) {
        detached = true
        branch = 'HEAD'
      } else {
        const aheadMatch = /\[ahead (\d+)(?:, behind (\d+))?\]/.exec(info)
        const behindOnly = /\[behind (\d+)\]/.exec(info)
        if (aheadMatch) {
          ahead = Number(aheadMatch[1] || 0)
          behind = Number(aheadMatch[2] || 0)
        } else if (behindOnly) {
          behind = Number(behindOnly[1] || 0)
        }
        const head = info.replace(/\s*\[.*\]\s*$/, '')
        const dots = head.indexOf('...')
        if (dots >= 0) {
          branch = head.slice(0, dots)
          upstream = head.slice(dots + 3)
        } else {
          branch = head.split(' ')[0] || null
        }
      }
      continue
    }
    if (line.length < 3) continue
    const x = line[0]
    const y = line[1]
    let filePath = line.slice(3)
    let renamedFrom: string | undefined
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      const next = parts[i + 1]
      if (next !== undefined) {
        renamedFrom = next
        i += 1
      }
    }
    if (x === '!' && y === '!') continue
    files.push({
      path: filePath,
      status: `${x}${y}`,
      staged: x !== ' ' && x !== '?' && x !== '!',
      unstaged: y !== ' ' && y !== '?',
      ...(renamedFrom ? { renamedFrom } : {}),
      ...(x === '?' && y === '?' ? { untracked: true } : {}),
      ...(x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')
        ? { conflicted: true }
        : {})
    })
  }
  return { branch, upstream, ahead, behind, detached, files }
}

async function gitStatus(backend: import('./backend').OrcaBackend, workspace: WorkspaceInfo) {
  const raw = await backend.execGit(workspace.path, ['status', '--porcelain=v1', '-z', '--branch'])
  const parsed = parseGitStatus(raw)
  let head: Record<string, unknown> | null = null
  try {
    const log = await backend.execGit(workspace.path, ['log', '-1', '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s'])
    const [hash, shortHash, author, date, subject] = log.trim().split('\x1f')
    if (hash) head = { hash, shortHash, author, date, subject }
  } catch {
    head = null
  }
  const staged = parsed.files.filter((f) => f.staged).length
  const unstaged = parsed.files.filter((f) => f.unstaged || f.untracked).length
  return {
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    path: workspace.path,
    branch: parsed.branch || workspace.branch || null,
    upstream: parsed.upstream,
    ahead: parsed.ahead,
    behind: parsed.behind,
    detached: parsed.detached,
    clean: parsed.files.length === 0,
    files: parsed.files,
    staged,
    unstaged,
    head
  }
}

async function gitLog(backend: import('./backend').OrcaBackend, cwd: string, limit: number) {
  const raw = await backend.execGit(cwd, [
    'log',
    `-n`,
    String(limit),
    '--pretty=format:%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1e'
  ])
  return raw
    .split('\x1e')
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const [hash, shortHash, author, email, date, subject] = chunk.split('\x1f')
      return { hash, shortHash, author, email, date, subject }
    })
}

async function gitBranches(backend: import('./backend').OrcaBackend, cwd: string) {
  const raw = await backend.execGit(cwd, [
    'branch',
    '--sort=-committerdate',
    '--format=%(HEAD)%x1f%(refname:short)%x1f%(objectname:short)%x1f%(upstream:short)%x1f%(subject)'
  ])
  return raw
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [head, name, hash, upstream, subject] = line.split('\x1f')
      return { name, current: head === '*', hash, upstream: upstream || null, subject: subject || '' }
    })
}

async function gitRepoInfo(backend: import('./backend').OrcaBackend, workspace: WorkspaceInfo) {
  const root = (await backend.execGit(workspace.path, ['rev-parse', '--show-toplevel'])).trim()
  const branch = (await backend.execGit(workspace.path, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
  let remote: string | null = null
  try {
    remote = (await backend.execGit(workspace.path, ['remote', 'get-url', 'origin'])).trim() || null
  } catch {
    remote = null
  }
  return { workspaceId: workspace.id, workspaceName: workspace.name, root, branch, remote }
}

function suggestCommitMessage(files: { path: string; status: string }[]): string {
  if (!files.length) return 'chore: update files'
  const paths = files.map((f) => f.path)
  const allDocs = paths.every((p) => /\.(md|mdx|txt|rst)$/i.test(p))
  const anyDeleted = files.some((f) => f.status.includes('D'))
  const anyNew = files.some((f) => f.status.includes('A') || f.status === '??')
  const type = allDocs ? 'docs' : anyDeleted && !anyNew ? 'chore' : anyNew ? 'feat' : 'fix'
  const first = paths[0].split('/')[0]
  const common = first && !first.includes('.') ? first : ''
  const scope = common ? `(${common})` : ''
  const summary = paths.length === 1 ? `update ${paths[0]}` : `update ${paths.length} files`
  return `${type}${scope}: ${summary}`
}

export const fileRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/directory/roots',
    auth: 'v2',
    handler: async (ctx) => {
      const workspaces = await ctx.server.backend.listWorkspaces()
      return ok({
        roots: workspaces.map((w) => ({
          id: w.id,
          name: w.name,
          path: w.path,
          branch: w.branch,
          hostId: w.hostId || 'local'
        }))
      })
    }
  },
  {
    method: 'GET',
    path: '/directory/list',
    auth: 'v2',
    handler: async (ctx) => {
      const workspaceId = queryValue(ctx.url, 'workspaceId')
      const workspace = await requireWorkspace(ctx, workspaceId)
      const result = await listDirectory(
        workspace,
        queryValue(ctx.url, 'path'),
        queryBool(ctx.url, 'all', false)
      )
      return ok(result)
    }
  },
  {
    method: 'GET',
    path: '/directory/listing',
    auth: 'v2',
    handler: async (ctx) => {
      const workspaceId = queryValue(ctx.url, 'workspaceId')
      const workspace = await requireWorkspace(ctx, workspaceId)
      const result = await listDirectory(
        workspace,
        queryValue(ctx.url, 'path'),
        queryBool(ctx.url, 'all', false)
      )
      return ok(result)
    }
  },
  {
    method: 'GET',
    path: '/file/list',
    auth: 'v2',
    handler: async (ctx) => {
      const workspaceId = queryValue(ctx.url, 'workspaceId')
      const workspace = await requireWorkspace(ctx, workspaceId)
      const result = await listDirectory(
        workspace,
        queryValue(ctx.url, 'path'),
        queryBool(ctx.url, 'all', false)
      )
      return ok(result)
    }
  },
  {
    method: 'GET',
    path: '/file/stat',
    auth: 'v2',
    handler: async (ctx) => {
      const workspace = await requireWorkspace(ctx, queryValue(ctx.url, 'workspaceId'))
      const target = workspacePath(workspace, queryValue(ctx.url, 'path'))
      const st = await fs.promises.stat(target).catch(() => null)
      if (!st) return fail(404, 'file not found', 'not_found')
      return ok({
        workspaceId: workspace.id,
        path: relativePath(workspace.path, target),
        name: path.basename(target),
        size: st.size,
        isDirectory: st.isDirectory(),
        modifiedAt: st.mtimeMs,
        createdAt: st.birthtimeMs,
        mime: TEXT_MIME[path.extname(target).toLowerCase()] || 'application/octet-stream'
      })
    }
  },
  {
    method: 'GET',
    path: '/file/read',
    auth: 'v2',
    handler: async (ctx) => {
      const workspace = await requireWorkspace(ctx, queryValue(ctx.url, 'workspaceId'))
      const rel = queryValue(ctx.url, 'path')
      if (!rel) return fail(400, 'path is required', 'invalid_params')
      const target = workspacePath(workspace, rel)
      const st = await fs.promises.stat(target).catch(() => null)
      if (!st) return fail(404, 'file not found', 'not_found')
      if (st.isDirectory()) {
        const listing = await listDirectory(workspace, rel, queryBool(ctx.url, 'all', false))
        return ok({ ...listing, isDirectory: true })
      }
      const maxBytes = queryInt(ctx.url, 'maxBytes', 262_144, 1024, 4 * 1024 * 1024)
      const ext = path.extname(target).toLowerCase()
      const mime = TEXT_MIME[ext] || 'application/octet-stream'
      const truncated = st.size > maxBytes
      const buffer = await fs.promises.readFile(target)
      const slice = truncated ? buffer.subarray(0, maxBytes) : buffer
      const isImage = IMAGE_EXT.has(ext)
      const binary = isImage || slice.includes(0)
      return ok({
        workspaceId: workspace.id,
        path: relativePath(workspace.path, target),
        name: path.basename(target),
        size: st.size,
        modifiedAt: st.mtimeMs,
        mime,
        binary,
        truncated,
        ...(binary
          ? { base64: slice.toString('base64'), encoding: 'base64' }
          : { text: slice.toString('utf8'), encoding: 'utf8' })
      })
    }
  },
  {
    method: 'POST',
    path: '/file/create',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const workspace = await requireWorkspace(ctx, stringField(body, 'workspaceId'))
      const rel = stringField(body, 'path')
      if (!rel) return fail(400, 'path is required', 'invalid_params')
      const target = workspacePath(workspace, rel)
      if (boolField(body, 'directory', false)) {
        await fs.promises.mkdir(target, { recursive: true })
        return ok({ created: true, directory: true, path: relativePath(workspace.path, target) })
      }
      const content = stringField(body, 'content', '')
      if (Buffer.byteLength(content, 'utf8') > 4 * 1024 * 1024) {
        return fail(413, 'content is too large', 'too_large')
      }
      await fs.promises.mkdir(path.dirname(target), { recursive: true })
      await fs.promises.writeFile(target, content, 'utf8')
      ctx.server.log('info', `file created in ${workspace.name}: ${rel}`)
      return ok({ created: true, path: relativePath(workspace.path, target), size: Buffer.byteLength(content) })
    }
  },
  {
    method: 'POST',
    path: '/file/delete',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const workspace = await requireWorkspace(ctx, stringField(body, 'workspaceId'))
      const rel = stringField(body, 'path')
      if (!rel) return fail(400, 'path is required', 'invalid_params')
      const target = workspacePath(workspace, rel)
      if (target === path.resolve(workspace.path)) {
        return fail(400, 'refusing to delete the workspace root', 'forbidden')
      }
      await fs.promises.rm(target, { recursive: boolField(body, 'recursive', true), force: false })
      ctx.server.log('warn', `file deleted in ${workspace.name}: ${rel}`)
      ctx.server.store.note('files', uiText(systemUiLocale(), 'activity.fileDeleted', { path: rel }), workspace.name)
      return ok({ deleted: true, path: rel })
    }
  },
  {
    method: 'POST',
    path: '/file/rename',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const workspace = await requireWorkspace(ctx, stringField(body, 'workspaceId'))
      const from = stringField(body, 'path')
      const to = stringField(body, 'newPath')
      if (!from || !to) return fail(400, 'path and newPath are required', 'invalid_params')
      const source = workspacePath(workspace, from)
      const target = workspacePath(workspace, to)
      if (source === path.resolve(workspace.path)) {
        return fail(400, 'refusing to rename the workspace root', 'forbidden')
      }
      await fs.promises.mkdir(path.dirname(target), { recursive: true })
      await fs.promises.rename(source, target)
      ctx.server.log('info', `renamed ${from} to ${to} in ${workspace.name}`)
      return ok({ renamed: true, from, to })
    }
  },
  {
    method: 'POST',
    path: '/file/upload',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const name = stringField(body, 'name', 'upload.bin')
      const data = stringField(body, 'dataBase64')
      if (!data) return fail(400, 'dataBase64 is required', 'invalid_params')
      let buffer: Buffer
      try {
        buffer = Buffer.from(data, 'base64')
      } catch {
        return fail(400, 'dataBase64 is not valid base64', 'invalid_params')
      }
      const result = await writeUploadedBuffer(ctx, {
        name,
        buffer,
        ...(stringField(body, 'workspaceId') ? { workspaceId: stringField(body, 'workspaceId') } : {}),
        ...(stringField(body, 'path') ? { dir: stringField(body, 'path') } : {}),
        ...(stringField(body, 'kind') ? { kind: stringField(body, 'kind') } : {})
      })
      return ok(result)
    }
  },
  {
    method: 'POST',
    path: '/upload/begin',
    auth: 'v2',
    handler: async (ctx) => {
      cleanupUploads()
      const body = asRecord(ctx.body)
      const name = safeName(stringField(body, 'name', 'upload.bin'))
      const size = Number(body.size)
      const maxBytes = ctx.server.snapshotSettings.maxUploadMb * 1024 * 1024
      if (!Number.isFinite(size) || size <= 0) return fail(400, 'size must be positive', 'invalid_params')
      if (size > maxBytes) return fail(413, `file is larger than ${ctx.server.snapshotSettings.maxUploadMb} MB`, 'too_large')
      const id = crypto.randomUUID()
      uploads.set(id, {
        id,
        name,
        size,
        received: 0,
        chunks: new Map(),
        workspaceId: stringField(body, 'workspaceId') || undefined,
        dir: stringField(body, 'path') || undefined,
        kind: stringField(body, 'kind') || undefined,
        createdAt: Date.now(),
        deviceId: ctx.device?.id
      })
      return ok({ uploadId: id, name, size, chunkSize: 512 * 1024 })
    }
  },
  {
    method: 'POST',
    path: '/upload/chunk',
    auth: 'v2',
    handler: (ctx) => {
      const body = asRecord(ctx.body)
      const uploadId = stringField(body, 'uploadId')
      const session = uploads.get(uploadId)
      if (!session) return fail(404, 'upload not found or expired', 'upload_not_found')
      const offset = Number(body.offset)
      const data = stringField(body, 'dataBase64')
      if (!Number.isFinite(offset) || offset < 0 || offset % (512 * 1024) !== 0) {
        return fail(400, 'offset must be a multiple of 524288', 'invalid_params')
      }
      if (!data) return fail(400, 'dataBase64 is required', 'invalid_params')
      const chunk = Buffer.from(data, 'base64')
      if (chunk.length > 1024 * 1024) return fail(413, 'chunk is too large', 'too_large')
      if (session.received + chunk.length > session.size) {
        return fail(400, 'upload exceeds declared size', 'too_large')
      }
      const index = Math.floor(offset / (512 * 1024))
      if (!session.chunks.has(index)) {
        session.chunks.set(index, chunk)
        session.received += chunk.length
      }
      return ok({ uploadId, received: session.received, size: session.size, offset })
    }
  },
  {
    method: 'POST',
    path: '/upload/finish',
    auth: 'v2',
    handler: async (ctx) => {
      const uploadId = stringField(asRecord(ctx.body), 'uploadId')
      const session = uploads.get(uploadId)
      if (!session) return fail(404, 'upload not found or expired', 'upload_not_found')
      if (session.received !== session.size) {
        return fail(400, `upload incomplete: ${session.received}/${session.size} bytes`, 'upload_incomplete')
      }
      const parts = [...session.chunks.entries()].sort((a, b) => a[0] - b[0]).map(([, buf]) => buf)
      const buffer = Buffer.concat(parts)
      uploads.delete(uploadId)
      const result = await writeUploadedBuffer(ctx, {
        name: session.name,
        buffer,
        ...(session.workspaceId ? { workspaceId: session.workspaceId } : {}),
        ...(session.dir ? { dir: session.dir } : {}),
        ...(session.kind ? { kind: session.kind } : {})
      })
      return ok({ uploadId, ...result })
    }
  },
  {
    method: 'POST',
    path: '/upload/abort',
    auth: 'v2',
    handler: (ctx) => {
      const uploadId = stringField(asRecord(ctx.body), 'uploadId')
      uploads.delete(uploadId)
      return ok({ aborted: true, uploadId })
    }
  },
  {
    method: 'GET',
    path: '/inbox/status',
    auth: 'v2',
    handler: async (ctx) => {
      await fs.promises.mkdir(ctx.server.store.inboxDir, { recursive: true })
      const files = [...ctx.server.store.inbox].sort((a, b) => b.uploadedAt - a.uploadedAt)
      return ok({
        dir: ctx.server.store.inboxDir,
        files,
        count: files.length,
        bytes: files.reduce((sum, f) => sum + f.size, 0),
        maxUploadMb: ctx.server.snapshotSettings.maxUploadMb
      })
    }
  },
  {
    method: 'POST',
    path: '/inbox/clear',
    auth: 'v2',
    handler: async (ctx) => {
      const removed: string[] = []
      for (const file of ctx.server.store.inbox) {
        try {
          await fs.promises.unlink(file.path)
          removed.push(file.name)
        } catch {
          /* already gone */
        }
      }
      const count = ctx.server.store.inbox.length
      ctx.server.store.inbox.splice(0, ctx.server.store.inbox.length)
      await ctx.server.store.saveInbox()
      ctx.server.log('info', `cleared ${count} inbox file(s)`)
      ctx.server.notifyState()
      return ok({ cleared: count, removed })
    }
  },
  {
    method: 'GET',
    path: '/file-references',
    auth: 'v2',
    handler: async (ctx) => {
      const workspaceId = queryValue(ctx.url, 'workspaceId')
      if (!workspaceId) return ok({ references: [] })
      const workspace = await requireWorkspace(ctx, workspaceId)
      const q = queryValue(ctx.url, 'q').toLowerCase()
      const results: { path: string; type: 'file' | 'dir' }[] = []
      const walk = async (dir: string, depth: number): Promise<void> => {
        if (depth > 5 || results.length >= 80) return
        let entries: fs.Dirent[]
        try {
          entries = await fs.promises.readdir(dir, { withFileTypes: true })
        } catch {
          return
        }
        for (const entry of entries) {
          if (results.length >= 80) return
          if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.') && entry.name !== '.env') continue
          const full = path.join(dir, entry.name)
          const rel = relativePath(workspace.path, full)
          if (!q || rel.toLowerCase().includes(q)) {
            results.push({ path: rel, type: entry.isDirectory() ? 'dir' : 'file' })
          }
          if (entry.isDirectory()) await walk(full, depth + 1)
        }
      }
      await walk(workspace.path, 0)
      return ok({ references: results })
    }
  },
  {
    method: 'GET',
    path: '/git/status',
    auth: 'v2',
    handler: async (ctx) => {
      const workspace = await requireWorkspace(ctx, queryValue(ctx.url, 'workspaceId'))
      return ok(await gitStatus(ctx.server.backend, workspace))
    }
  },
  {
    method: 'GET',
    path: '/git/repo',
    auth: 'v2',
    handler: async (ctx) => {
      const workspace = await requireWorkspace(ctx, queryValue(ctx.url, 'workspaceId'))
      return ok({ repo: await gitRepoInfo(ctx.server.backend, workspace) })
    }
  },
  {
    method: 'GET',
    path: '/git/diff',
    auth: 'v2',
    handler: async (ctx) => {
      const workspace = await requireWorkspace(ctx, queryValue(ctx.url, 'workspaceId'))
      const staged = queryBool(ctx.url, 'staged', false)
      const filePath = queryValue(ctx.url, 'path')
      const args = ['diff', '--no-color', '--no-ext-diff']
      if (staged) args.push('--cached')
      if (filePath) {
        const checked = validateRelPaths([filePath])[0]
        assertInside(workspace.path, path.resolve(workspace.path, checked))
        args.push('--', checked)
      }
      let diff = await ctx.server.backend.execGit(workspace.path, args, { maxBuffer: 32 * 1024 * 1024 })
      const limit = 512 * 1024
      const truncated = diff.length > limit
      if (truncated) diff = diff.slice(0, limit)
      return ok({ workspaceId: workspace.id, staged, path: filePath || null, diff, truncated })
    }
  },
  {
    method: 'GET',
    path: '/git/log',
    auth: 'v2',
    handler: async (ctx) => {
      const workspace = await requireWorkspace(ctx, queryValue(ctx.url, 'workspaceId'))
      const limit = queryInt(ctx.url, 'limit', 20, 1, 100)
      return ok({ workspaceId: workspace.id, commits: await gitLog(ctx.server.backend, workspace.path, limit) })
    }
  },
  {
    method: 'GET',
    path: '/git/branches',
    auth: 'v2',
    handler: async (ctx) => {
      const workspace = await requireWorkspace(ctx, queryValue(ctx.url, 'workspaceId'))
      return ok({
        workspaceId: workspace.id,
        branches: await gitBranches(ctx.server.backend, workspace.path)
      })
    }
  },
  {
    method: 'GET',
    path: '/git/overview',
    auth: 'v2',
    handler: async (ctx) => {
      const workspace = await requireWorkspace(ctx, queryValue(ctx.url, 'workspaceId'))
      const [status, branches, log] = await Promise.all([
        gitStatus(ctx.server.backend, workspace),
        gitBranches(ctx.server.backend, workspace.path).catch(() => []),
        gitLog(ctx.server.backend, workspace.path, 10).catch(() => [])
      ])
      return ok({ ...status, branches, log })
    }
  },
  {
    method: 'GET',
    path: '/git/show',
    auth: 'v2',
    handler: async (ctx) => {
      const workspace = await requireWorkspace(ctx, queryValue(ctx.url, 'workspaceId'))
      const ref = queryValue(ctx.url, 'ref', 'HEAD')
      if (!/^[A-Za-z0-9._/~^@{}-]+$/.test(ref) || ref.startsWith('-')) {
        return fail(400, 'invalid ref', 'invalid_params')
      }
      let diff = await ctx.server.backend.execGit(workspace.path, [
        'show',
        '--no-color',
        '--stat',
        '--patch',
        ref
      ], { maxBuffer: 32 * 1024 * 1024 })
      const truncated = diff.length > 512 * 1024
      if (truncated) diff = diff.slice(0, 512 * 1024)
      return ok({ workspaceId: workspace.id, ref, diff, truncated })
    }
  },
  {
    method: 'POST',
    path: '/git/stage',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const workspace = await requireWorkspace(ctx, stringField(body, 'workspaceId'))
      const all = boolField(body, 'all', false)
      const paths = all ? [] : validateRelPaths(asArray<string>(body.paths))
      for (const p of paths) assertInside(workspace.path, path.resolve(workspace.path, p))
      if (all) {
        await ctx.server.backend.execGit(workspace.path, ['add', '-A'])
      } else {
        await ctx.server.backend.execGit(workspace.path, ['add', '--', ...paths])
      }
      return ok({ staged: paths.length || 'all' })
    }
  },
  {
    method: 'POST',
    path: '/git/unstage',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const workspace = await requireWorkspace(ctx, stringField(body, 'workspaceId'))
      const paths = boolField(body, 'all', false) ? [] : validateRelPaths(asArray<string>(body.paths))
      for (const p of paths) assertInside(workspace.path, path.resolve(workspace.path, p))
      try {
        await ctx.server.backend.execGit(workspace.path, [
          'restore',
          '--staged',
          ...(paths.length ? ['--', ...paths] : ['.'])
        ])
      } catch {
        await ctx.server.backend.execGit(workspace.path, [
          'rm',
          '--cached',
          '-r',
          ...(paths.length ? ['--', ...paths] : ['.'])
        ])
      }
      return ok({ unstaged: paths.length || 'all' })
    }
  },
  {
    method: 'POST',
    path: '/git/commit',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const workspace = await requireWorkspace(ctx, stringField(body, 'workspaceId'))
      const message = stringField(body, 'message').trim()
      if (!message) return fail(400, 'commit message is required', 'invalid_params')
      if (boolField(body, 'all', false)) {
        await ctx.server.backend.execGit(workspace.path, ['add', '-A'])
      }
      try {
        const stdout = await ctx.server.backend.execGit(workspace.path, ['commit', '-m', message], {
          timeoutMs: 60_000
        })
        const hash = (await ctx.server.backend.execGit(workspace.path, ['rev-parse', 'HEAD'])).trim()
        ctx.server.log('info', `committed in ${workspace.name}: ${hash.slice(0, 8)} ${message.split('\n')[0]}`)
        ctx.server.store.note(
          'git',
          uiText(systemUiLocale(), 'activity.gitCommitted', { hash: hash.slice(0, 8) }),
          `${workspace.name} · ${message.split('\n')[0]}`
        )
        return ok({ committed: true, hash, stdout: stdout.trim() })
      } catch (error) {
        return fail(400, errorMessage(error), 'commit_failed')
      }
    }
  },
  {
    method: 'POST',
    path: '/git/checkout',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const workspace = await requireWorkspace(ctx, stringField(body, 'workspaceId'))
      const branch = stringField(body, 'branch').trim()
      if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.startsWith('-')) {
        return fail(400, 'invalid branch name', 'invalid_params')
      }
      const create = boolField(body, 'create', false)
      try {
        await ctx.server.backend.execGit(workspace.path, ['checkout', ...(create ? ['-b'] : []), branch], {
          timeoutMs: 60_000
        })
        return ok({ checkedOut: branch, created: create })
      } catch (error) {
        return fail(400, errorMessage(error), 'checkout_failed')
      }
    }
  },
  {
    method: 'POST',
    path: '/git/push',
    auth: 'v2',
    handler: async (ctx) => {
      const body = asRecord(ctx.body)
      const workspace = await requireWorkspace(ctx, stringField(body, 'workspaceId'))
      const branch = stringField(body, 'branch').trim()
      const args = ['push']
      if (branch) {
        if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.startsWith('-')) {
          return fail(400, 'invalid branch name', 'invalid_params')
        }
        args.push('-u', 'origin', branch)
      }
      try {
        const stdout = await ctx.server.backend.execGit(workspace.path, args, {
          timeoutMs: 120_000,
          env: { GIT_TERMINAL_PROMPT: '0' }
        })
        ctx.server.log('info', `pushed ${workspace.name}${branch ? ` (${branch})` : ''}`)
        ctx.server.store.note('git', uiText(systemUiLocale(), 'activity.gitPushed'), workspace.name)
        return ok({ pushed: true, stdout: stdout.trim() })
      } catch (error) {
        return fail(400, errorMessage(error), 'push_failed')
      }
    }
  },
  {
    method: 'POST',
    path: '/git/commit-message',
    auth: 'v2',
    handler: async (ctx) => {
      const workspace = await requireWorkspace(ctx, stringField(asRecord(ctx.body), 'workspaceId'))
      const status = await gitStatus(ctx.server.backend, workspace)
      if (status.files.length === 0) return fail(400, 'nothing to commit', 'nothing_to_commit')
      const message = suggestCommitMessage(status.files)
      return ok({
        message,
        files: status.files.map((f) => f.path),
        generated: true,
        model: 'heuristic'
      })
    }
  }
]
