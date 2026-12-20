import os from 'node:os'

export type NetworkAddress = {
  iface: string
  address: string
  family: 'IPv4' | 'IPv6'
  internal: boolean
  cidr: string | null
  mac: string
}

export function networkAddresses(): NetworkAddress[] {
  const out: NetworkAddress[] = []
  const interfaces = os.networkInterfaces()
  for (const [iface, entries] of Object.entries(interfaces)) {
    for (const entry of entries || []) {
      if (!entry || entry.internal) continue
      if (entry.family !== 'IPv4' && entry.family !== 'IPv6') continue
      out.push({
        iface,
        address: entry.address,
        family: entry.family,
        internal: Boolean(entry.internal),
        cidr: entry.cidr || null,
        mac: entry.mac || ''
      })
    }
  }
  return out
}

const isPrivateIPv4 = (ip: string): boolean => {
  const p = ip.split('.').map(Number)
  if (p.length !== 4 || p.some((n) => !Number.isFinite(n))) return false
  if (p[0] === 10) return true
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true
  if (p[0] === 192 && p[1] === 168) return true
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true // Tailscale CGNAT
  return false
}

const isLinkLocalIPv4 = (ip: string): boolean => ip.startsWith('169.254.')
const isLinkLocalIPv6 = (ip: string): boolean => /^fe[89ab]/i.test(ip)
const isULAIPv6 = (ip: string): boolean => /^f[cd]/i.test(ip)

function rankIPv4(ip: string): number {
  if (isLinkLocalIPv4(ip)) return 99
  if (ip.startsWith('192.168.')) return 0
  if (ip.startsWith('10.')) return 1
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) return 3
  if (isPrivateIPv4(ip)) return 4
  return 10
}

function formatHost(ip: string, family: 'IPv4' | 'IPv6'): string {
  return family === 'IPv6' ? `[${ip}]` : ip
}

export function lanCandidates(port: number): { url: string; address: string; iface: string; rank: number }[] {
  return networkAddresses()
    .filter((a) => a.family === 'IPv4' && isPrivateIPv4(a.address) && !isLinkLocalIPv4(a.address))
    .map((a) => ({
      url: `http://${a.address}:${port}`,
      address: a.address,
      iface: a.iface,
      rank: rankIPv4(a.address)
    }))
    .sort((a, b) => a.rank - b.rank || a.address.localeCompare(b.address))
}

export function lanUrls(port: number): string[] {
  return lanCandidates(port).map((c) => c.url)
}

export function ipv6Candidates(port: number): string[] {
  return networkAddresses()
    .filter((a) => a.family === 'IPv6' && !isLinkLocalIPv6(a.address))
    .map((a) => ({
      url: `http://${formatHost(a.address, 'IPv6')}:${port}`,
      address: a.address,
      rank: isULAIPv6(a.address) ? 2 : 0
    }))
    .sort((a, b) => a.rank - b.rank || a.address.localeCompare(b.address))
    .map((item) => item.url)
}

export function bestLanUrl(port: number): string | null {
  return lanCandidates(port)[0]?.url || null
}

export function pickLocalAddress(bindAddress: string): string {
  if (bindAddress && bindAddress !== '0.0.0.0' && bindAddress !== '::') return bindAddress
  return '127.0.0.1'
}
