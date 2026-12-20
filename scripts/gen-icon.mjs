// Generates assets/icon.png (256x256) with no dependencies.
import { deflateSync } from 'node:zlib'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SIZE = 256
const SS = 4
const W = SIZE * SS
const out = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'icon.png')

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v))
const mix = (a, b, t) => a + (b - a) * t
const smooth = (edge0, edge1, x) => {
  const t = clamp((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}
const sdRoundRect = (px, py, cx, cy, hx, hy, r) => {
  const qx = Math.abs(px - cx) - hx + r
  const qy = Math.abs(py - cy) - hy + r
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
}
const sdCircle = (px, py, cx, cy, r) => Math.hypot(px - cx, py - cy) - r

function sample(x, y) {
  // normalized 0..1
  const nx = x / W
  const ny = y / W
  // rounded app background
  const bgA = clamp(0.5 - sdRoundRect(nx, ny, 0.5, 0.5, 0.48, 0.48, 0.13) * W)
  // gradient #0b1220 -> #1d4ed8
  const t = clamp((nx * 0.55 + ny * 0.85) * 0.9)
  let r = mix(11, 29, t)
  let g = mix(18, 78, t)
  let b = mix(32, 216, t)
  // subtle radial glow top-left
  const glow = Math.exp(-9 * ((nx - 0.28) ** 2 + (ny - 0.2) ** 2))
  r += glow * 22
  g += glow * 48
  b += glow * 90
  // phone body (white translucent) centered, slightly tilted look via rounded rect
  const phoneD = sdRoundRect(nx, ny, 0.5, 0.53, 0.165, 0.29, 0.065) * W
  const phoneMask = clamp(0.5 - phoneD)
  const screenD = sdRoundRect(nx, ny, 0.5, 0.53, 0.135, 0.255, 0.04) * W
  const screenMask = clamp(0.5 - screenD)
  // phone outer border: bright white
  const border = phoneMask * (1 - screenMask)
  r = mix(r, 255, border * 0.96)
  g = mix(g, 255, border * 0.96)
  b = mix(b, 255, border * 0.96)
  // screen: deep navy with cyan glow
  const st = clamp((ny - 0.27) / 0.52)
  let sr = mix(4, 2, st)
  let sg = mix(12, 18, st)
  let sb = mix(30, 48, st)
  const sglow = Math.exp(-10 * ((nx - 0.5) ** 2 + (ny - 0.45) ** 2))
  sr += sglow * 0
  sg += sglow * 70
  sb += sglow * 110
  // signal arcs in screen: concentric circles clipped
  const dc = Math.hypot((nx - 0.5) * W, (ny - 0.62) * W)
  const ring = Math.max(
    clamp(1 - Math.abs(dc - 30 * SS) / (2.2 * SS)),
    clamp(1 - Math.abs(dc - 52 * SS) / (2.2 * SS)),
    clamp(1 - Math.abs(dc - 74 * SS) / (2.2 * SS))
  )
  const dot = clamp(1 - Math.abs(dc - 8 * SS) / (2.4 * SS))
  const sig = Math.max(ring * 0.95, dot)
  sr = mix(sr, 103, sig)
  sg = mix(sg, 232, sig)
  sb = mix(sb, 249, sig)
  r = mix(r, sr, screenMask)
  g = mix(g, sg, screenMask)
  b = mix(b, sb, screenMask)
  // small top speaker notch
  const notch = clamp(0.5 - sdRoundRect(nx, ny, 0.5, 0.305, 0.045, 0.012, 0.01) * W)
  sr = mix(sr, 255, notch * 0.85)
  sg = mix(sg, 255, notch * 0.85)
  sb = mix(sb, 255, notch * 0.85)
  r = mix(r, sr, screenMask * 0.9)
  g = mix(g, sg, screenMask * 0.9)
  b = mix(b, sb, screenMask * 0.9)
  // alpha
  const a = bgA
  // outside rounded square: transparent
  r = mix(r, 0, 1 - bgA)
  g = mix(g, 0, 1 - bgA)
  b = mix(b, 0, 1 - bgA)
  return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255), clamp(a)]
}

const rgba = Buffer.alloc(SIZE * SIZE * 4)
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    let r = 0, g = 0, b = 0, a = 0
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const [pr, pg, pb, pa] = sample(x * SS + sx + 0.5, y * SS + sy + 0.5)
        r += pr
        g += pg
        b += pb
        a += pa
      }
    }
    const n = SS * SS
    const i = (y * SIZE + x) * 4
    rgba[i] = Math.round(clamp(r / n, 0, 255))
    rgba[i + 1] = Math.round(clamp(g / n, 0, 255))
    rgba[i + 2] = Math.round(clamp(b / n, 0, 255))
    rgba[i + 3] = Math.round(clamp((a / n) * 255, 0, 255))
  }
}

function crc32(buf) {
  let c, crc = 0xffffffff
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crc = (crc >>> 8) ^ c
  }
  return (crc ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}
const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE)
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0
  rgba.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4)
}
const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(SIZE, 0)
ihdr.writeUInt32BE(SIZE, 4)
ihdr[8] = 8
ihdr[9] = 6
ihdr[10] = 0
ihdr[11] = 0
ihdr[12] = 0
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
])
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, png)
console.log(`wrote ${out} (${png.length} bytes)`)
