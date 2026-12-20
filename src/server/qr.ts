import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const qrcode = require('../../vendor/qrcode.cjs') as (
  typeNumber: number,
  errorCorrectionLevel: 'L' | 'M' | 'Q' | 'H'
) => {
  addData(data: string, mode?: string): void
  make(): void
  getModuleCount(): number
  isDark(row: number, col: number): boolean
}

/** Renders a compact, self-contained SVG QR code. */
export function qrSvg(text: string, options: { margin?: number; label?: string } = {}): string {
  const margin = options.margin ?? 4
  const qr = qrcode(0, 'M')
  qr.addData(text, 'Byte')
  qr.make()
  const count = qr.getModuleCount()
  const size = count + margin * 2
  const rects: string[] = []
  for (let row = 0; row < count; row++) {
    let runStart = -1
    for (let col = 0; col <= count; col++) {
      const dark = col < count && qr.isDark(row, col)
      if (dark && runStart < 0) runStart = col
      if (!dark && runStart >= 0) {
        rects.push(
          `<rect x="${runStart + margin}" y="${row + margin}" width="${col - runStart}" height="1"/>`
        )
        runStart = -1
      }
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="${escapeXml(options.label || 'Pairing QR code')}" shape-rendering="crispEdges">` +
    `<rect width="${size}" height="${size}" fill="#ffffff"/>` +
    `<g fill="#0b1220">${rects.join('')}</g>` +
    `</svg>`
  )
}

function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, (ch) => {
    switch (ch) {
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '&':
        return '&amp;'
      case '"':
        return '&quot;'
      default:
        return '&apos;'
    }
  })
}
