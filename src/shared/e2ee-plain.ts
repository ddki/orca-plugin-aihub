// Plaintext compression inside protocol v2 envelopes, ported from dsh-mobile-plugin.
import zlib from 'node:zlib'

export const PLAIN_GZIP_MIN_BYTES = 1024
export const PLAIN_Z_GZIP = 'g'
export const ACCEPT_ENC_HEADER = 'x-dsh-accept-enc'

export const acceptsPlainGzip = (acceptEnc: unknown): boolean =>
  typeof acceptEnc === 'string' && /\bg\b/.test(acceptEnc)

export function compressPlain(
  plain: Buffer | string,
  acceptEnc: unknown
): { payload: Buffer; z?: string } {
  const raw = Buffer.isBuffer(plain) ? plain : Buffer.from(plain ?? '')
  if (raw.length < PLAIN_GZIP_MIN_BYTES || !acceptsPlainGzip(acceptEnc)) return { payload: raw }
  let gz: Buffer
  try {
    gz = zlib.gzipSync(raw)
  } catch {
    return { payload: raw }
  }
  if (gz.length >= raw.length) return { payload: raw }
  return { payload: gz, z: PLAIN_Z_GZIP }
}

export function decompressPlain(payload: Buffer, z: unknown): Buffer {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
  if (z === undefined || z === null || z === '') return buf
  if (z === PLAIN_Z_GZIP) return zlib.gunzipSync(buf)
  throw new Error(`unknown plain compression: ${String(z)}`)
}
