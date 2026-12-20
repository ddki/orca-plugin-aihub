import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DeviceRecord } from '../shared/types'
import type { RouteResult } from './http'
import type { MobileServer } from './server'

export type SessionKeys = {
  up: Buffer
  down: Buffer
  sig: Buffer
}

export type RouteContext = {
  server: MobileServer
  req: IncomingMessage
  res: ServerResponse
  url: URL
  method: string
  path: string
  body: unknown
  rawBinary?: Buffer
  device?: DeviceRecord
  keys?: SessionKeys
  requestMeta?: { ts: number; nonce: string }
}

export type RouteHandler = (ctx: RouteContext) => Promise<RouteResult> | RouteResult

export type RouteAuth = 'public' | 'device' | 'v2'

export type RouteDef = {
  method: string
  path: string
  auth: RouteAuth
  handler: RouteHandler
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function asArray<T = unknown>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : []
}

export function stringField(body: Record<string, unknown>, key: string, fallback = ''): string {
  const value = body[key]
  return typeof value === 'string' ? value : fallback
}

export function numberField(body: Record<string, unknown>, key: string, fallback: number): number {
  const value = body[key]
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(num) ? num : fallback
}

export function boolField(body: Record<string, unknown>, key: string, fallback = false): boolean {
  const value = body[key]
  if (typeof value === 'boolean') return value
  if (value === 'true' || value === 1 || value === '1') return true
  if (value === 'false' || value === 0 || value === '0') return false
  return fallback
}

export function ok<T extends Record<string, unknown>>(body: T, status = 200): RouteResult {
  return { status, body: { ok: true, ...body } }
}

export function fail(status: number, error: string, code?: string, extra?: Record<string, unknown>): RouteResult {
  return { status, body: { ok: false, ...(code ? { code } : {}), error, ...(extra || {}) } }
}
