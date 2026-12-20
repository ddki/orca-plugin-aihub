// Optional automatic public tunnels: Cloudflare quick tunnel (cloudflared) and frpc.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { PluginSettings, TunnelStatus } from '../shared/types'
import type { TunnelLike } from './server'
import { errorMessage } from './store'

export type TunnelManagerOptions = {
  getSettings: () => PluginSettings
  getPort: () => number | null
  log: (level: 'info' | 'warn' | 'error', message: string) => void
  onStatusChange?: () => void
}

export class TunnelManager implements TunnelLike {
  private child: ChildProcess | null = null
  private stopping = false
  private statusValue: TunnelStatus = {
    provider: 'off',
    running: false,
    url: null,
    error: null,
    startedAt: null
  }
  private readonly getSettings: () => PluginSettings
  private readonly getPort: () => number | null
  private readonly log: TunnelManagerOptions['log']
  private readonly onStatusChange?: () => void

  constructor(options: TunnelManagerOptions) {
    this.getSettings = options.getSettings
    this.getPort = options.getPort
    this.log = options.log
    this.onStatusChange = options.onStatusChange
  }

  status(): TunnelStatus {
    return { ...this.statusValue, provider: this.getSettings().tunnelProvider }
  }

  async start(): Promise<void> {
    if (this.child) return
    const settings = this.getSettings()
    if (settings.tunnelProvider === 'off') {
      this.statusValue = { ...this.statusValue, provider: 'off', running: false, error: null, url: null }
      this.onStatusChange?.()
      return
    }
    const port = this.getPort()
    if (!port) {
      this.statusValue = {
        provider: settings.tunnelProvider,
        running: false,
        url: null,
        error: 'Mobile server is not running',
        startedAt: null
      }
      this.onStatusChange?.()
      return
    }
    this.stopping = false
    if (settings.tunnelProvider === 'cloudflared') this.startCloudflared(settings, port)
    else if (settings.tunnelProvider === 'frpc') this.startFrpc(settings, port)
  }

  async stop(): Promise<void> {
    const child = this.child
    this.child = null
    this.stopping = true
    if (child) {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1000)
        timer.unref?.()
        child.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
    this.statusValue = {
      provider: this.getSettings().tunnelProvider,
      running: false,
      url: null,
      error: null,
      startedAt: null
    }
    this.onStatusChange?.()
  }

  async restart(): Promise<void> {
    await this.stop()
    await this.start()
  }

  configure(): void {
    void this.restart()
  }

  private startCloudflared(settings: PluginSettings, port: number): void {
    const binary = settings.cloudflaredPath || 'cloudflared'
    const args = ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate']
    this.log('info', `starting cloudflared: ${binary} ${args.join(' ')}`)
    let child: ChildProcess
    try {
      child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      this.fail(settings, `cloudflared failed to start: ${errorMessage(error)}`)
      return
    }
    this.attachChild(child, settings, 'cloudflared')
    let buffer = ''
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8')
      const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(buffer)
      if (match && match[0] !== this.statusValue.url) {
        this.statusValue = {
          provider: 'cloudflared',
          running: true,
          url: match[0],
          error: null,
          startedAt: this.statusValue.startedAt || Date.now()
        }
        this.log('info', `cloudflared tunnel ready: ${match[0]}`)
        this.onStatusChange?.()
      }
      if (buffer.length > 64_000) buffer = buffer.slice(-32_000)
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
  }

  private startFrpc(settings: PluginSettings, port: number): void {
    const binary = settings.frpcPath || 'frpc'
    const config = settings.frpcConfig
    if (!config) {
      this.fail(settings, 'frpc config file is not set in settings')
      return
    }
    if (!existsSync(config)) {
      this.fail(settings, `frpc config file not found: ${config}`)
      return
    }
    this.log('info', `starting frpc: ${binary} -c ${config} (local port ${port})`)
    let child: ChildProcess
    try {
      child = spawn(binary, ['-c', config], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      this.fail(settings, `frpc failed to start: ${errorMessage(error)}`)
      return
    }
    this.attachChild(child, settings, 'frpc')
    this.statusValue = {
      provider: 'frpc',
      running: true,
      url: null,
      error: null,
      startedAt: Date.now()
    }
    this.onStatusChange?.()
    const onData = (chunk: Buffer): void => {
      const text = chunk.toString('utf8')
      this.log('info', `[frpc] ${text.trim().slice(0, 300)}`)
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
  }

  private attachChild(child: ChildProcess, settings: PluginSettings, provider: string): void {
    this.child = child
    this.statusValue = {
      provider: settings.tunnelProvider,
      running: true,
      url: this.statusValue.url,
      error: null,
      startedAt: Date.now()
    }
    this.onStatusChange?.()
    child.on('error', (error) => {
      if (this.stopping) return
      if (this.child === child) this.child = null
      this.fail(settings, `${provider} error: ${errorMessage(error)}`)
    })
    child.on('exit', (code, signal) => {
      if (this.child === child) this.child = null
      if (this.stopping) return
      this.statusValue = {
        provider: this.getSettings().tunnelProvider,
        running: false,
        url: null,
        error: `${provider} exited (${signal || String(code ?? 'unknown')})`,
        startedAt: null
      }
      this.log('warn', `${provider} tunnel exited (code=${String(code)} signal=${String(signal)})`)
      this.onStatusChange?.()
    })
  }

  private fail(settings: PluginSettings, error: string): void {
    this.statusValue = {
      provider: settings.tunnelProvider,
      running: false,
      url: null,
      error,
      startedAt: null
    }
    this.log('warn', `tunnel: ${error}`)
    this.onStatusChange?.()
  }
}
