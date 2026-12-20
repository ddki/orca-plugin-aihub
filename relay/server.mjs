#!/usr/bin/env node
// AI-HUB Mobile relay: a dependency-free HTTP long-poll reverse tunnel.
//
// Desktop plugin  ── POST /relay/:instance/pull ──►  relay  ◄── /r/:instance/* ── phone
// Desktop plugin  ── POST /relay/:instance/respond/:id ─► relay ──► phone response
//
// Only the desktop plugin authenticates to the relay (RELAY_SECRET). Phone traffic
// is already end-to-end encrypted by protocol v2 and authenticated at the desktop.
import http from 'node:http'
import crypto from 'node:crypto'

const PORT = Number(process.env.PORT || process.env.RELAY_PORT || 8787)
const HOST = process.env.HOST || process.env.RELAY_HOST || '0.0.0.0'
const SECRET = process.env.RELAY_SECRET || process.env.TUNNEL_REGISTER_SECRET || ''
const MAX_BODY = 16 * 1024 * 1024
const PULL_WAIT_MS = 25_000
const RESPONSE_WAIT_MS = 60_000
const INSTANCE_IDLE_MS = 10 * 60 * 1000

/** @type {Map<string, {queue: any[], pullWaiters: Set<Function>, pending: Map<string, any>, lastSeen: number}>} */
const instances = new Map()

function instanceOf(id) {
  let entry = instances.get(id)
  if (!entry) {
    entry = { queue: [], pullWaiters: new Set(), pending: new Map(), lastSeen: Date.now() }
    instances.set(id, entry)
  }
  entry.lastSeen = Date.now()
  return entry
}

function json(res, status, body, headers = {}) {
  const buf = Buffer.from(JSON.stringify(body))
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(buf.length),
    'cache-control': 'no-store',
    ...headers
  })
  res.end(buf)
}

async function readBody(req, limit = MAX_BODY) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > limit) throw Object.assign(new Error('body too large'), { status: 413 })
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

function checkSecret(req) {
  if (!SECRET) return true
  const header = String(req.headers['x-relay-secret'] || '')
  const url = new URL(req.url || '/', 'http://relay.local')
  const query = url.searchParams.get('secret') || ''
  const given = Buffer.from(header || query)
  const want = Buffer.from(SECRET)
  return given.length === want.length && crypto.timingSafeEqual(given, want)
}

function cors(req, res) {
  const origin = String(req.headers.origin || '*')
  res.setHeader('access-control-allow-origin', origin)
  res.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
  res.setHeader(
    'access-control-allow-headers',
    String(
      req.headers['access-control-request-headers'] ||
        'content-type, authorization, x-dsh-proto, x-dsh-device-credential, x-dsh-key-id, x-dsh-ts, x-dsh-nonce, x-dsh-sig, x-dsh-params, x-dsh-accept-enc, x-dsh-wire, x-dsh-upload-id, x-dsh-upload-offset, x-orca-via'
    )
  )
  res.setHeader('access-control-allow-credentials', 'true')
  res.setHeader('access-control-expose-headers', 'retry-after, server-time, x-dsh-proto, x-dsh-heartbeat-ms')
  res.setHeader('vary', 'Origin')
}

function wakePullers(entry) {
  for (const wake of [...entry.pullWaiters]) {
    entry.pullWaiters.delete(wake)
    wake()
  }
}

function enqueue(entry, request) {
  entry.queue.push(request)
  wakePullers(entry)
}

async function handlePull(req, res, instanceId) {
  if (!checkSecret(req)) return json(res, 401, { ok: false, code: 'relay_unauthorized', error: 'bad relay secret' })
  const entry = instanceOf(instanceId)
  const url = new URL(req.url || '/', 'http://relay.local')
  const waitMs = Math.max(0, Math.min(PULL_WAIT_MS, Number(url.searchParams.get('wait') || 25) * 1000 || PULL_WAIT_MS))
  // Flush headers now so the desktop knows the long poll is accepted; the body is
  // sent when requests arrive or the wait ends. Saves the client waiting 25s to
  // report "connected".
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-accel-buffering': 'no'
  })
  res.flushHeaders?.()
  const deadline = Date.now() + waitMs
  const drain = () => {
    if (entry.queue.length === 0) return []
    const batch = entry.queue.splice(0, 16)
    return batch
  }
  let requests = drain()
  if (requests.length === 0 && waitMs > 0) {
    await new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        entry.pullWaiters.delete(finish)
        resolve()
      }
      const timer = setTimeout(finish, Math.max(0, deadline - Date.now()))
      timer.unref?.()
      entry.pullWaiters.add(finish)
    })
    requests = drain()
  }
  if (!res.writableEnded && !res.destroyed) {
    res.end(
      JSON.stringify({
        ok: true,
        instanceId,
        requests,
        now: Date.now()
      })
    )
  }
}

async function handleRespond(req, res, instanceId, requestId) {
  if (!checkSecret(req)) return json(res, 401, { ok: false, code: 'relay_unauthorized', error: 'bad relay secret' })
  const entry = instanceOf(instanceId)
  const pending = entry.pending.get(requestId)
  if (!pending) {
    json(res, 404, { ok: false, code: 'request_gone', error: 'phone request is no longer waiting' })
    return
  }
  let payload
  try {
    payload = JSON.parse((await readBody(req)).toString('utf8') || '{}')
  } catch {
    return json(res, 400, { ok: false, error: 'invalid JSON' })
  }
  clearTimeout(pending.timer)
  entry.pending.delete(requestId)
  const body = Buffer.from(String(payload.bodyBase64 || ''), 'base64')
  if (!pending.res.writableEnded) {
    const headers = {}
    for (const [key, value] of Object.entries(payload.headers || {})) {
      if (typeof value !== 'string' && typeof value !== 'number') continue
      const lower = key.toLowerCase()
      if (['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'content-encoding', 'upgrade'].includes(lower)) continue
      headers[key] = String(value)
    }
    headers['content-length'] = String(body.length)
    try {
      pending.res.writeHead(Number(payload.status) || 200, headers)
      pending.res.end(body)
    } catch {
      /* phone disconnected */
    }
  }
  json(res, 200, { ok: true, requestId })
}

async function handleProxy(req, res, instanceId, restPath) {
  const entry = instanceOf(instanceId)
  const id = crypto.randomUUID()
  const url = new URL(req.url || '/', 'http://relay.local')
  const targetPath = restPath || '/'
  let bodyBase64 = ''
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    try {
      const body = await readBody(req)
      bodyBase64 = body.toString('base64')
    } catch (error) {
      return json(res, error.status || 400, { ok: false, code: 'too_large', error: 'request body too large' })
    }
  }
  const headers = {}
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value !== 'string') continue
    const lower = key.toLowerCase()
    if (['host', 'content-length', 'connection', 'transfer-encoding', 'accept-encoding', 'origin', 'referer'].includes(lower)) continue
    headers[key] = value
  }
  headers['x-orca-via'] = 'relay'
  headers['x-forwarded-for'] = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '')
  headers['x-forwarded-proto'] = 'https'
  const request = {
    id,
    method: req.method,
    path: targetPath,
    query: url.search || '',
    headers,
    bodyBase64,
    receivedAt: Date.now()
  }
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (entry.pending.delete(id)) {
        json(res, 504, {
          ok: false,
          code: 'relay_timeout',
          error: 'Desktop did not answer through the relay in time'
        })
      }
      resolve()
    }, RESPONSE_WAIT_MS)
    timer.unref?.()
    entry.pending.set(id, { res, timer, resolve })
    res.on('close', () => {
      if (entry.pending.has(id)) {
        clearTimeout(timer)
        entry.pending.delete(id)
        resolve()
      }
    })
    req.on('close', () => {
      if (entry.pending.has(id)) {
        clearTimeout(timer)
        entry.pending.delete(id)
        resolve()
      }
    })
    enqueue(entry, request)
  })
}

const server = http.createServer(async (req, res) => {
  cors(req, res)
  const method = String(req.method || 'GET').toUpperCase()
  if (method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }
  const url = new URL(req.url || '/', 'http://relay.local')
  const pathname = url.pathname
  try {
    if (pathname === '/health' || pathname === '/') {
      return json(res, 200, {
        ok: true,
        service: 'ai-hub-mobile-relay',
        version: 1,
        instances: instances.size,
        secretRequired: Boolean(SECRET),
        now: Date.now()
      })
    }
    let match = /^\/relay\/([A-Za-z0-9_-]{4,64})\/pull\/?$/.exec(pathname)
    if (match && method === 'POST') return handlePull(req, res, match[1])
    match = /^\/relay\/([A-Za-z0-9_-]{4,64})\/respond\/([A-Za-z0-9-]{8,80})\/?$/.exec(pathname)
    if (match && method === 'POST') return handleRespond(req, res, match[1], match[2])
    match = /^\/r\/([A-Za-z0-9_-]{4,64})(\/.*)?$/.exec(pathname)
    if (match) {
      return handleProxy(req, res, match[1], match[2] || '/')
    }
    json(res, 404, { ok: false, code: 'not_found', error: 'not found' })
  } catch (error) {
    if (!res.headersSent) {
      json(res, error.status || 500, { ok: false, error: error.message || 'relay error' })
    } else if (!res.writableEnded) {
      res.end()
    }
  }
})

server.requestTimeout = 0
server.headersTimeout = 65_000
server.keepAliveTimeout = 65_000

const cleanup = setInterval(() => {
  const cutoff = Date.now() - INSTANCE_IDLE_MS
  for (const [id, entry] of instances) {
    if (entry.queue.length === 0 && entry.pending.size === 0 && entry.lastSeen < cutoff) instances.delete(id)
  }
}, 60_000)
cleanup.unref?.()

server.listen(PORT, HOST, () => {
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : PORT
  process.stdout.write(`AI-HUB Mobile relay listening on http://${HOST}:${port}\n`)
  process.stdout.write(`desktop pull: POST http://<host>:${port}/relay/<instance>/pull\n`)
  process.stdout.write(`phone base:   http://<host>:${port}/r/<instance>\n`)
  process.stdout.write(SECRET ? 'relay secret: required\n' : 'relay secret: NOT set (set RELAY_SECRET to protect desktop endpoints)\n')
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 1500).unref()
  })
}
