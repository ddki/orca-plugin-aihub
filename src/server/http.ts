import { createReadStream, existsSync, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ApiError } from '../shared/types'

export type JsonResult = {
  status?: number
  body: unknown
  headers?: Record<string, string>
}

export type StreamResult = { stream: true }
export type RouteResult = JsonResult | StreamResult | void

export const isStreamResult = (value: RouteResult): value is StreamResult =>
  Boolean(value && typeof value === 'object' && 'stream' in value && value.stream === true)

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm'
}

export function mobileWebRoot(): string {
  return fileURLToPath(new URL('../../mobile', import.meta.url))
}

export function corsHeaders(req: IncomingMessage): Record<string, string> {
  const origin = String(req.headers.origin || '')
  return {
    'access-control-allow-origin': origin || '*',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers':
      'content-type, authorization, x-dsh-proto, x-dsh-device-credential, x-dsh-key-id, x-dsh-ts, x-dsh-nonce, x-dsh-sig, x-dsh-params, x-dsh-accept-enc, x-dsh-wire, x-dsh-upload-id, x-dsh-upload-offset, x-dsh-device, x-dsh-device-name, x-dsh-device-model, x-dsh-platform, x-dsh-os-version, x-dsh-app-version, x-orca-via, x-orca-device-credential',
    'access-control-expose-headers': 'retry-after, server-time',
    'access-control-allow-credentials': 'true',
    'vary': 'Origin'
  }
}

export function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  headers: Record<string, string> = {}
): void {
  if (res.writableEnded || res.destroyed) return
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
    ...headers
  })
  res.end(body)
}

export function sendError(
  res: ServerResponse,
  status: number,
  body: ApiError,
  headers: Record<string, string> = {}
): void {
  sendJson(res, status, body, headers)
}

export function sendNoContent(res: ServerResponse, status = 204): void {
  if (res.writableEnded || res.destroyed) return
  res.writeHead(status, { 'cache-control': 'no-store' })
  res.end()
}

export function sendText(
  res: ServerResponse,
  status: number,
  text: string,
  contentType = 'text/plain; charset=utf-8',
  headers: Record<string, string> = {}
): void {
  if (res.writableEnded || res.destroyed) return
  const body = Buffer.from(text, 'utf8')
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': String(body.length),
    'cache-control': 'no-store',
    ...headers
  })
  res.end(body)
}

export function sendRedirect(res: ServerResponse, location: string, status = 302): void {
  if (res.writableEnded || res.destroyed) return
  res.writeHead(status, { location, 'cache-control': 'no-store' })
  res.end()
}

export async function readJsonBody<T = unknown>(
  req: IncomingMessage,
  maxBytes = 1024 * 1024
): Promise<T> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) throw Object.assign(new Error('body too large'), { code: 'too_large' })
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {} as T
  return JSON.parse(raw) as T
}

export async function readBufferBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) throw Object.assign(new Error('body too large'), { code: 'too_large' })
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

export function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  root: string,
  prefix: string
): boolean {
  const method = String(req.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') return false
  const rawPath = String(req.url || '/')
  const pathname = decodeURIComponent(rawPath.split('?')[0])
  if (!pathname.startsWith(prefix)) return false
  let rel = pathname.slice(prefix.length)
  if (!rel || rel === '/') rel = 'index.html'
  if (rel.endsWith('/')) rel += 'index.html'
  const resolvedRoot = path.resolve(root)
  const target = path.resolve(resolvedRoot, rel)
  if (target !== resolvedRoot && !target.startsWith(resolvedRoot + path.sep)) {
    sendText(res, 403, 'Forbidden')
    return true
  }
  if (!existsSync(target)) return false
  let stat
  try {
    stat = statSync(target)
  } catch {
    return false
  }
  if (!stat.isFile()) return false
  const ext = path.extname(target).toLowerCase()
  const mime = MIME[ext] || 'application/octet-stream'
  const headers: Record<string, string> = {
    'content-type': mime,
    'content-length': String(stat.size),
    'cache-control': ext === '.html' ? 'no-cache' : 'no-cache, max-age=0',
    'x-content-type-options': 'nosniff',
    ...corsHeaders(req)
  }
  res.writeHead(200, headers)
  if (method === 'HEAD') {
    res.end()
    return true
  }
  const stream = createReadStream(target)
  stream.on('error', () => {
    if (!res.writableEnded) res.end()
  })
  stream.pipe(res)
  return true
}

export function clientIp(req: IncomingMessage): string {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0]?.trim()
  const remote = req.socket?.remoteAddress || ''
  return (forwarded || remote || 'unknown').replace(/^::ffff:/, '')
}

export function queryValue(url: URL, key: string, fallback = ''): string {
  return url.searchParams.get(key) ?? fallback
}

export function queryInt(url: URL, key: string, fallback: number, min = 0, max = 1000): number {
  const raw = url.searchParams.get(key)
  if (raw === null || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(value)))
}

export function queryBool(url: URL, key: string, fallback = false): boolean {
  const raw = url.searchParams.get(key)
  if (raw === null) return fallback
  return raw === '1' || raw === 'true' || raw === 'yes'
}
