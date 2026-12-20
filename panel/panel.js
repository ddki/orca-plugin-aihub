// AI-HUB Mobile desktop panel (HTML frame). Talks to its worker through window.orca.plugin.
import {
  getPanelLanguagePreference,
  initPanelLanguage,
  panelLocale,
  setPanelLanguagePreference,
  t
} from './i18n.js'

const app = document.getElementById('app')
const toastEl = document.getElementById('toast')
const plugin = window.orca?.plugin

initPanelLanguage()

let state = null
let activeTab = localStorage.getItem('aihub-mobile-tab') || 'overview'
let busy = false
let officialDevices = null
let officialDevicesError = null
let toastTimer = null

const TABS = [
  { id: 'overview', labelKey: 'tabs.overview', icon: '◎' },
  { id: 'devices', labelKey: 'tabs.devices', icon: '▣' },
  { id: 'status', labelKey: 'tabs.status', icon: '◉' },
  { id: 'network', labelKey: 'tabs.network', icon: '⇄' },
  { id: 'remote', labelKey: 'tabs.remote', icon: '⌁' },
  { id: 'activity', labelKey: 'tabs.activity', icon: '◷' },
  { id: 'logs', labelKey: 'tabs.logs', icon: '≡' }
]

function localeTag() {
  return panelLocale() === 'zh' ? 'zh-CN' : 'en-US'
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&': return '&amp;'
      case '<': return '&lt;'
      case '>': return '&gt;'
      case '"': return '&quot;'
      default: return '&#39;'
    }
  })
}

function toast(message, tone = 'info') {
  if (!toastEl) return
  toastEl.hidden = false
  toastEl.textContent = message
  toastEl.className = `toast ${tone === 'error' ? 'error' : ''}`
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastEl.hidden = true
  }, 3200)
}

async function request(name, input) {
  if (!plugin) throw new Error(t('toast.bridgeUnavailable'))
  return input === undefined ? plugin.request(name) : plugin.request(name, input)
}

function relative(ms) {
  if (!ms) return t('common.never')
  const diff = Date.now() - Number(ms)
  if (diff < 0) {
    const mins = Math.round(-diff / 60000)
    if (mins < 60) return t('relative.inMinutes', { n: mins })
    return t('relative.inHours', { n: Math.round(mins / 60) })
  }
  const sec = Math.floor(diff / 1000)
  if (sec < 60) return t('relative.secondsAgo', { n: sec })
  const min = Math.floor(sec / 60)
  if (min < 60) return t('relative.minutesAgo', { n: min })
  const hr = Math.floor(min / 60)
  if (hr < 24) return t('relative.hoursAgo', { n: hr })
  return t('relative.daysAgo', { n: Math.floor(hr / 24) })
}

function clock(ms) {
  if (!ms) return '—'
  return new Date(ms).toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function formatDate(ms) {
  if (!ms) return '—'
  return new Date(ms).toLocaleDateString(localeTag())
}

function formatDateTime(ms) {
  if (!ms) return '—'
  return new Date(ms).toLocaleString(localeTag())
}

function bytes(n) {
  const value = Number(n) || 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

function pill(text, tone = 'neutral') {
  return `<span class="pill ${tone}"><span class="dot"></span>${esc(text)}</span>`
}

function statusPill(status) {
  if (status.starting) return pill(t('common.starting'), 'accent')
  if (status.running) return pill(t('common.running'), 'success')
  if (status.error) return pill(t('common.error'), 'warning')
  return pill(t('common.stopped'), 'neutral')
}

function featureTone(status) {
  if (status === 'ready') return 'success'
  if (status === 'partial') return 'warning'
  return 'neutral'
}

function featureLabel(status) {
  return t(`featureStatus.${status}`)
}

function featureText(feature) {
  switch (feature.id) {
    case 'e2ee':
      return { title: t('feature.e2ee.title'), description: t('feature.e2ee.desc') }
    case 'lan':
      return {
        title: t('feature.lan.title'),
        description: feature.status === 'ready' ? t('feature.lan.desc', { port: state.server.port ?? '—' }) : t('feature.lan.off')
      }
    case 'relay':
      return {
        title: t('feature.relay.title'),
        description: state.relay.connected
          ? t('feature.relay.connected', { url: state.relay.url })
          : state.relay.configured
            ? t('feature.relay.configured')
            : t('feature.relay.off')
      }
    case 'tunnel':
      return {
        title: t('feature.tunnel.title'),
        description:
          state.tunnel.provider === 'off'
            ? t('feature.tunnel.off')
            : state.tunnel.running
              ? t('feature.tunnel.running', { provider: state.tunnel.provider, url: state.tunnel.url || '…' })
              : t('feature.tunnel.starting', { provider: state.tunnel.provider })
      }
    case 'sessions':
      return { title: t('feature.sessions.title'), description: t('feature.sessions.desc') }
    case 'workspaces':
      return { title: t('feature.workspaces.title'), description: t('feature.workspaces.desc') }
    case 'files':
      return { title: t('feature.files.title'), description: t('feature.files.desc') }
    case 'git':
      return { title: t('feature.git.title'), description: t('feature.git.desc') }
    case 'plugins':
      return { title: t('feature.plugins.title'), description: t('feature.plugins.desc') }
    case 'automations':
      return { title: t('feature.automations.title'), description: t('feature.automations.desc') }
    case 'models':
      return { title: t('feature.models.title'), description: t('feature.models.desc') }
    case 'approvals':
      return {
        title: t('feature.approvals.title'),
        description: state.settings.remoteApprovals ? t('feature.approvals.on') : t('feature.approvals.off')
      }
    case 'voice':
      return { title: t('feature.voice.title'), description: t('feature.voice.desc') }
    case 'official-app':
      return { title: t('feature.official-app.title'), description: t('feature.official-app.desc') }
    case 'remote-computer':
      return { title: t('feature.remote-computer.title'), description: t('feature.remote-computer.desc') }
    case 'push':
      return { title: t('feature.push.title'), description: t('feature.push.desc') }
    default:
      return { title: feature.title, description: feature.description }
  }
}

function qrBlock(svg, emptyText) {
  if (svg) return `<div class="qr-box" aria-label="${esc(t('aria.qr'))}">${svg}</div>`
  return `<div class="qr-empty">${esc(emptyText)}</div>`
}

function linkBox(url, copy = true, open = false) {
  if (!url) return `<div class="empty">${esc(t('empty.noLink'))}</div>`
  return `
    <div class="link-box">
      <code>${esc(url)}</code>
      ${copy ? `<button class="btn sm" data-action="copy" data-copy="${esc(url)}" title="${esc(t('common.copy'))}">${esc(t('common.copy'))}</button>` : ''}
      ${open ? `<button class="btn sm primary" data-action="open-external" data-url="${esc(url)}">${esc(t('common.open'))}</button>` : ''}
    </div>`
}

function renderHero() {
  const s = state.server
  const d = state.devices
  const online = d.filter((x) => x.online).length
  const language = getPanelLanguagePreference()
  return `
    <section class="hero">
      <div class="hero-top">
        <div class="brand">
          <div class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none">
              <rect x="7" y="2.5" width="10" height="19" rx="2.6" stroke="white" stroke-width="1.7"/>
              <path d="M10.2 5.4h3.6" stroke="white" stroke-width="1.4" stroke-linecap="round"/>
              <path d="M9.2 14.8a4 4 0 0 1 5.6 0M10.6 16.6a2 2 0 0 1 2.8 0" stroke="#dbeafe" stroke-width="1.5" stroke-linecap="round"/>
              <circle cx="12" cy="18.2" r="0.9" fill="#dbeafe"/>
            </svg>
          </div>
          <div>
            <h1>AI-HUB Mobile</h1>
            <p>v${esc(state.version)} · ${esc(state.hostName)} · ${esc(state.hostPlatform)} · ${esc(t('common.instance'))} ${esc(state.identity.instanceId)}</p>
          </div>
        </div>
        <div class="hero-actions">
          ${statusPill(s)}
          ${pill(t('hero.online', { online, total: d.length }), online ? 'success' : 'neutral')}
          <button class="btn primary" data-action="toggle-server">${s.running ? esc(t('hero.stopServer')) : esc(t('hero.startServer'))}</button>
          <button class="btn" data-action="refresh" title="${esc(t('common.refresh'))}">↻ ${esc(t('common.refresh'))}</button>
          <label class="lang-select">
            <span class="sr-only">${esc(t('lang.label'))}</span>
            <select id="panel-lang" aria-label="${esc(t('lang.label'))}" title="${esc(t('lang.label'))}">
              <option value="auto" ${language === 'auto' ? 'selected' : ''}>${esc(t('lang.auto'))}</option>
              <option value="zh" ${language === 'zh' ? 'selected' : ''}>${esc(t('lang.zh'))}</option>
              <option value="en" ${language === 'en' ? 'selected' : ''}>${esc(t('lang.en'))}</option>
            </select>
          </label>
        </div>
      </div>
      ${s.error ? `<div class="callout danger">${esc(s.error)}</div>` : ''}
    </section>`
}

function renderTabs() {
  const counts = {
    devices: state.devices.length,
    logs: state.logs.length,
    activity: state.activity.length
  }
  return `<nav class="tabs" role="tablist" aria-label="${esc(t('tabs.label'))}">
    ${TABS.map(
      (tab) => `<button class="tab ${activeTab === tab.id ? 'active' : ''}" role="tab" aria-selected="${activeTab === tab.id}" data-tab="${tab.id}">
        <span aria-hidden="true">${tab.icon}</span><span>${esc(t(tab.labelKey))}</span>${counts[tab.id] ? `<span class="count">${counts[tab.id]}</span>` : ''}
      </button>`
    ).join('')}
  </nav>`
}

function renderOverview() {
  const { server, pairing, devices, inbox, features, stats, relay, tunnel } = state
  const running = server.running
  const lanUrls = server.urls || []
  return `
    <div class="grid two">
      <section class="card">
        <div class="card-head">
          <div>
            <h2>${esc(t('overview.scanTitle'))}</h2>
            <p class="sub">${esc(t('overview.scanSub'))}</p>
          </div>
          <button class="btn sm" data-action="regenerate">${esc(t('overview.newCode'))}</button>
        </div>
        <div class="qr-wrap">
          ${qrBlock(running ? pairing.qrSvg : null, running ? t('overview.qrNoLan') : t('overview.qrStopped'))}
          ${running ? `<span class="pill ${pairing.policy === 'deny' ? 'warning' : 'accent'}"><span class="dot"></span>${pairing.policy === 'deny' ? esc(t('overview.pairingDenied')) : esc(t('overview.ticket', { prefix: pairing.ticketPrefix }))}</span>` : ''}
        </div>
        ${running && pairing.qrPayload
          ? `${linkBox(pairing.qrPayload, true, true)}
             <div class="actions-row">
               <button class="btn" data-action="copy-pairing">${esc(t('overview.copyLink'))}</button>
               <button class="btn ghost" data-action="open-web">${esc(t('overview.openWeb'))}</button>
             </div>`
          : `<button class="btn primary" data-action="toggle-server">${esc(t('hero.startMobileServer'))}</button>`}
        <p class="sub">${esc(t('overview.qrHint'))}</p>
      </section>

      <section class="card">
        <div class="card-head">
          <div>
            <h2>${esc(t('overview.connection'))}</h2>
            <p class="sub">${esc(t('overview.connectionSub'))}</p>
          </div>
          <button class="btn sm ghost" data-action="relay-reconnect">${esc(t('overview.reconnect'))}</button>
        </div>
        <dl class="kv">
          <dt>${esc(t('kv.status'))}</dt><dd>${statusPill(server)}</dd>
          <dt>${esc(t('kv.port'))}</dt><dd class="mono">${server.port ? esc(server.port) : '—'}</dd>
          <dt>${esc(t('kv.lan'))}</dt><dd>${lanUrls.length ? lanUrls.map((u) => `<span class="mono">${esc(u)}</span>`).join('<br/>') : `<span class="muted">${esc(t('kv.lanNone'))}</span>`}</dd>
          <dt>${esc(t('kv.public'))}</dt><dd>${pairing.publicUrl ? `<span class="mono">${esc(pairing.publicUrl)}</span>` : `<span class="muted">${esc(t('common.notConfigured'))}</span>`}</dd>
          <dt>${esc(t('kv.relay'))}</dt><dd>${relay.configured ? pill(relay.connected ? t('common.connected') : relay.connecting ? t('common.connecting') : t('common.offline'), relay.connected ? 'success' : relay.lastError ? 'warning' : 'accent') : pill(t('common.off'))} ${relay.configured ? `<span class="muted mono">${esc(relay.url)}</span>` : ''}</dd>
          <dt>${esc(t('kv.tunnel'))}</dt><dd>${tunnel.provider === 'off' ? `<span class="muted">${esc(t('common.off'))}</span>` : pill(tunnel.running ? t('common.running') : tunnel.error ? t('common.error') : t('common.stopped'), tunnel.running ? 'success' : tunnel.error ? 'warning' : 'neutral')} ${tunnel.url ? `<span class="mono">${esc(tunnel.url)}</span>` : tunnel.error ? `<span class="muted">${esc(tunnel.error)}</span>` : ''}</dd>
          <dt>${esc(t('kv.pairing'))}</dt><dd>${pairing.policy === 'deny' ? esc(t('kv.pairingDeny')) : esc(t('kv.pairingAccept'))}</dd>
          <dt>${esc(t('kv.inbox'))}</dt><dd>${esc(t('overview.filesCount', { count: inbox.count, size: bytes(inbox.bytes) }))} <button class="btn sm ghost" data-action="open-inbox">${esc(t('kv.openFolder'))}</button></dd>
        </dl>
        <div class="stat-grid">
          <div class="stat"><b>${esc(devices.length)}</b><span>${esc(t('stat.pairedPhones'))}</span></div>
          <div class="stat"><b>${esc(stats.requests)}</b><span>${esc(t('stat.requests'))}</span></div>
          <div class="stat"><b>${esc(stats.pairings)}</b><span>${esc(t('stat.pairings'))}</span></div>
          <div class="stat"><b>${esc(stats.failedAuth)}</b><span>${esc(t('stat.failedAuth'))}</span></div>
        </div>
        <div class="callout info">
          ${esc(t('overview.officialCallout'))} <button class="btn sm ghost" data-tab="remote">${esc(t('overview.remoteApp'))}</button>.
        </div>
      </section>
    </div>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>${esc(t('overview.featureTitle'))}</h2>
          <p class="sub">${esc(t('overview.featureSub'))}</p>
        </div>
        <button class="btn sm" data-action="self-check">${esc(t('overview.runSelfCheck'))}</button>
      </div>
      <div class="grid two">
        ${features
          .map((f) => {
            const text = featureText(f)
            return `
          <div class="feature-row">
            <div class="meta"><strong>${esc(text.title)}</strong><small>${esc(text.description)}</small></div>
            ${pill(featureLabel(f.status), featureTone(f.status))}
          </div>`
          })
          .join('')}
      </div>
    </section>`
}

function renderDevices() {
  const devices = state.devices
  return `
    <section class="card">
      <div class="card-head">
        <div>
          <h2>${esc(t('devices.title'))}</h2>
          <p class="sub">${esc(t('devices.sub'))}</p>
        </div>
        <div class="actions-row">
          <button class="btn sm ghost" data-action="refresh">${esc(t('common.refresh'))}</button>
          <button class="btn sm danger" data-action="revoke-all" ${devices.length ? '' : 'disabled'}>${esc(t('devices.revokeAll'))}</button>
        </div>
      </div>
      <div class="device-list">
        ${devices.length ? devices.map((d) => `
          <div class="device">
            <div class="device-main">
              <div class="device-icon" aria-hidden="true">${/ios|iphone|ipad/i.test(d.platform) ? '▯' : /android/i.test(d.platform) ? '▮' : '▣'}</div>
              <div>
                <strong>${esc(d.name)}</strong>
                <small>${esc(d.platform)}${d.osVersion ? ` ${esc(d.osVersion)}` : ''}${d.appVersion ? ` · app ${esc(d.appVersion)}` : ''} · ${esc(d.channel || 'lan')}</small>
                <small>${d.online ? esc(t('devices.online')) : esc(t('devices.lastSeen', { time: relative(d.lastSeenAt) }))} · ${esc(t('devices.paired', { time: relative(d.createdAt) }))}${d.lastIp ? ` · ${esc(d.lastIp)}` : ''} · ${esc(t('devices.key', { hint: d.keyIdHint }))}</small>
                <small>${esc(t('devices.credential', { hint: d.credentialHint, date: formatDate(d.expiresAt) }))}</small>
              </div>
            </div>
            <div class="device-row-actions">
              ${d.online ? pill(t('common.online'), 'success') : pill(t('common.offline'))}
              <button class="btn sm danger" data-action="revoke-device" data-id="${esc(d.id)}">${esc(t('devices.revoke'))}</button>
            </div>
          </div>`).join('') : `<div class="empty">${esc(t('devices.empty'))}</div>`}
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>${esc(t('devices.officialTitle'))}</h2>
          <p class="sub">${esc(t('devices.officialSub', { cmd: 'orca pair' }))}</p>
        </div>
        <button class="btn sm" data-action="load-official-devices">${esc(t('devices.loadDevices'))}</button>
      </div>
      ${officialDevicesError ? `<div class="callout warning">${esc(officialDevicesError)}</div>` : ''}
      <div class="device-list">
        ${officialDevices === null
          ? `<div class="empty">${esc(t('devices.loadHint'))}</div>`
          : officialDevices.length
            ? officialDevices.map((d) => {
                const id = String(d.id ?? d.deviceId ?? d.pairingCodeId ?? '')
                const name = String(d.name ?? d.deviceName ?? d.title ?? id ?? 'Orca device')
                const meta = [d.platform, d.kind, d.connectionMode, d.lastSeenAt ? t('devices.lastSeen', { time: relative(d.lastSeenAt) }) : '']
                  .filter(Boolean)
                  .join(' · ')
                return `<div class="device"><div class="device-main"><div class="device-icon">◎</div><div><strong>${esc(name)}</strong><small>${esc(meta || id)}</small></div></div><div class="device-row-actions">${id ? `<button class="btn sm danger" data-action="revoke-official" data-id="${esc(id)}">${esc(t('devices.revoke'))}</button>` : ''}</div></div>`
              }).join('')
            : `<div class="empty">${esc(t('devices.officialEmpty'))}</div>`}
      </div>
    </section>`
}

function settingLabel(key) {
  return t(`setting.${key}.label`)
}

function settingHelp(key) {
  return t(`setting.${key}.help`)
}

function fieldText(key, value, opts = {}) {
  const label = opts.label || settingLabel(key)
  const help = opts.help !== undefined ? opts.help : opts.noHelp ? '' : settingHelp(key)
  return `<div class="field ${opts.full ? 'full' : ''}">
    <label for="field-${key}">${esc(label)}</label>
    <input id="field-${key}" type="${opts.type || 'text'}" value="${esc(value ?? '')}" placeholder="${esc(opts.placeholder || '')}" ${opts.min !== undefined ? `min="${opts.min}"` : ''} ${opts.max !== undefined ? `max="${opts.max}"` : ''} />
    ${help ? `<small>${esc(help)}</small>` : ''}
  </div>`
}

function fieldSelect(key, value, options, help) {
  return `<div class="field">
    <label for="field-${key}">${esc(settingLabel(key))}</label>
    <select id="field-${key}">
      ${options.map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(value) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
    </select>
    ${help ? `<small>${esc(help)}</small>` : ''}
  </div>`
}

function switchRow(key, checked) {
  const label = settingLabel(key)
  const help = settingHelp(key)
  return `<div class="switch-row ${key === 'frpcConfig' ? 'full' : ''}">
    <div class="meta"><strong>${esc(label)}</strong>${help ? `<small>${esc(help)}</small>` : ''}</div>
    <label class="switch"><input id="field-${key}" type="checkbox" ${checked ? 'checked' : ''} aria-label="${esc(label)}" /><span></span></label>
  </div>`
}

function renderNetwork() {
  const { settings, server, relay, tunnel } = state
  return `
    <section class="card">
      <div class="card-head">
        <div>
          <h2>${esc(t('network.title'))}</h2>
          <p class="sub">${esc(t('network.sub'))}</p>
        </div>
        <div class="actions-row">
          <button class="btn sm" data-action="relay-reconnect">${esc(t('network.reconnectRelay'))}</button>
          <button class="btn sm ghost" data-action="relay-probe">${esc(t('network.probeRelay'))}</button>
          <button class="btn sm ghost" data-action="self-check">${esc(t('network.selfCheck'))}</button>
        </div>
      </div>
      <dl class="kv">
        <dt>${esc(t('network.listening'))}</dt><dd>${statusPill(server)} <span class="mono">${server.running ? `${esc(server.host)}:${esc(server.port)}` : '—'}</span></dd>
        <dt>${esc(t('network.lanUrls'))}</dt><dd>${(server.urls || []).map((u) => `<span class="mono">${esc(u)}</span>`).join('<br/>') || `<span class="muted">${esc(t('common.none'))}</span>`}</dd>
        <dt>${esc(t('kv.relay'))}</dt><dd>${relay.configured ? `${pill(relay.connected ? t('common.connected') : relay.connecting ? t('common.connecting') : t('common.offline'), relay.connected ? 'success' : relay.connecting ? 'accent' : 'warning')} <span class="mono">${esc(relay.url)}</span>${relay.lastError ? ` <span class="muted">${esc(relay.lastError)}</span>` : ''}` : `<span class="muted">${esc(t('common.notConfigured'))}</span>`}</dd>
        <dt>${esc(t('kv.tunnel'))}</dt><dd>${tunnel.provider === 'off' ? `<span class="muted">${esc(t('common.off'))}</span>` : `${pill(tunnel.running ? t('common.running') : tunnel.error ? t('common.error') : t('common.stopped'), tunnel.running ? 'success' : tunnel.error ? 'warning' : 'neutral')} ${tunnel.url ? `<span class="mono">${esc(tunnel.url)}</span>` : ''}${tunnel.error ? ` <span class="muted">${esc(tunnel.error)}</span>` : ''}`}</dd>
      </dl>
    </section>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>${esc(t('network.settingsTitle'))}</h2>
          <p class="sub">${esc(t('network.settingsSub'))}</p>
        </div>
      </div>
      <form id="network-form" class="grid" autocomplete="off">
        <div class="section-label">${esc(t('group.server'))}</div>
        <div class="form-grid">
          ${switchRow('enabled', settings.enabled)}
          ${switchRow('lanEnabled', settings.lanEnabled)}
          ${fieldText('lanPort', settings.lanPort, { type: 'number', min: 1024, max: 65535 })}
          ${fieldText('bindAddress', settings.bindAddress, { placeholder: '0.0.0.0' })}
          ${switchRow('fixedPort', settings.fixedPort)}
          ${fieldText('serverName', settings.serverName, { placeholder: state.hostName })}
          ${fieldSelect('pairingPolicy', settings.pairingPolicy, [
            { value: 'code', label: t('option.pairing.code') },
            { value: 'deny', label: t('option.pairing.deny') }
          ], settingHelp('pairingPolicy'))}
        </div>

        <div class="section-label">${esc(t('group.relay'))}</div>
        <div class="form-grid">
          ${fieldText('relayUrl', settings.relayUrl, { placeholder: 'https://relay.example.com', full: true })}
          <div class="field full">
            <label for="relay-secret-input">${esc(t('setting.relaySecret.label'))}</label>
            <div class="row" style="display:flex;gap:6px">
              <input id="relay-secret-input" type="password" placeholder="${esc(t('setting.relaySecret.placeholder'))}" autocomplete="new-password" />
              <button class="btn sm primary" type="button" data-action="save-relay-secret">${esc(t('setting.relaySecret.save'))}</button>
              <button class="btn sm ghost" type="button" data-action="clear-relay-secret">${esc(t('setting.relaySecret.clear'))}</button>
            </div>
            <small>${esc(t('setting.relaySecret.help'))}</small>
          </div>
          ${switchRow('publicRelayFallback', settings.publicRelayFallback)}
          ${fieldSelect('tunnelProvider', settings.tunnelProvider, [
            { value: 'off', label: t('option.tunnel.off') },
            { value: 'cloudflared', label: t('option.tunnel.cloudflared') },
            { value: 'frpc', label: t('option.tunnel.frpc') }
          ], settingHelp('tunnelProvider'))}
          ${fieldText('cloudflaredPath', settings.cloudflaredPath, { placeholder: 'cloudflared' })}
          ${fieldText('frpcPath', settings.frpcPath, { placeholder: 'frpc' })}
          ${fieldText('frpcConfig', settings.frpcConfig, { placeholder: 'C:\\frp\\frpc.toml', full: true })}
        </div>

        <div class="section-label">${esc(t('group.behaviour'))}</div>
        <div class="form-grid">
          ${switchRow('notifications', settings.notifications)}
          ${switchRow('remoteApprovals', settings.remoteApprovals)}
          ${fieldText('maxUploadMb', settings.maxUploadMb, { type: 'number', min: 1, max: 200 })}
        </div>

        <div class="actions-row">
          <button class="btn primary" type="button" data-action="save-settings">${esc(t('network.saveSettings'))}</button>
          <button class="btn ghost" type="button" data-action="refresh">${esc(t('network.discard'))}</button>
          <span class="muted">${busy ? esc(t('common.applying')) : ''}</span>
        </div>
      </form>
    </section>`
}

function renderRemote() {
  const official = state.official
  const remote = state.remote
  return `
    <section class="card">
      <div class="card-head">
        <div>
          <h2>${esc(t('remote.officialTitle'))}</h2>
          <p class="sub">${esc(t('remote.officialSub'))}</p>
        </div>
        <div class="actions-row">
          <button class="btn primary" data-action="official-pair">${esc(t('remote.generateQr'))}</button>
          <button class="btn ghost" data-action="official-pair-rotate">${esc(t('common.rotate'))}</button>
        </div>
      </div>
      ${official ? `
        <div class="grid two">
          <div class="qr-wrap">
            ${qrBlock(official.qrSvg, official.error || t('remote.officialQrMissing'))}
            ${official.available ? pill(t('remote.readyToScan'), 'success') : pill(t('remote.unavailable'), 'warning')}
          </div>
          <div class="grid">
            ${official.error ? `<div class="callout warning">${esc(official.error)}</div>` : ''}
            <dl class="kv">
              <dt>${esc(t('kv.endpoint'))}</dt><dd class="mono">${esc(official.endpoint || '—')}</dd>
              <dt>${esc(t('kv.mode'))}</dt><dd>${esc(official.connectionMode || '—')}</dd>
              <dt>${esc(t('kv.offer'))}</dt><dd class="mono">${esc(official.deviceId || '—')}</dd>
              <dt>${esc(t('kv.fetched'))}</dt><dd>${esc(relative(official.fetchedAt))}</dd>
            </dl>
            ${linkBox(official.pairingUrl, true, false)}
            ${official.webClientUrl ? linkBox(official.webClientUrl, true, true) : ''}
            <p class="sub">${esc(t('remote.officialHelp'))}</p>
          </div>
        </div>` : `
        <div class="empty">${esc(t('remote.officialEmpty'))}</div>`}
    </section>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>${esc(t('remote.remoteTitle'))}</h2>
          <p class="sub">${esc(t('remote.remoteSub'))}</p>
        </div>
        <div class="actions-row">
          <button class="btn primary" data-action="remote-pair">${esc(t('remote.generateLink'))}</button>
          <button class="btn ghost" data-action="remote-pair-rotate">${esc(t('common.rotate'))}</button>
        </div>
      </div>
      ${remote ? `
        <div class="grid two">
          <div class="qr-wrap">
            ${qrBlock(remote.qrSvg, remote.error || t('remote.remoteQrMissing'))}
            ${remote.available ? pill(t('remote.ready'), 'success') : pill(t('remote.unavailable'), 'warning')}
          </div>
          <div class="grid">
            ${remote.error ? `<div class="callout warning">${esc(remote.error)}</div>` : ''}
            <dl class="kv">
              <dt>${esc(t('kv.endpoint'))}</dt><dd class="mono">${esc(remote.endpoint || '—')}</dd>
              <dt>${esc(t('kv.fetched'))}</dt><dd>${esc(relative(remote.fetchedAt))}</dd>
            </dl>
            ${linkBox(remote.pairingUrl, true, false)}
            <p class="sub">${esc(t('remote.remoteHelp'))}</p>
          </div>
        </div>` : `
        <div class="empty">${esc(t('remote.remoteEmpty'))}</div>`}
    </section>`
}

function renderActivity() {
  const activity = [...state.activity].reverse()
  return `
    <section class="card">
      <div class="card-head">
        <div>
          <h2>${esc(t('activity.title'))}</h2>
          <p class="sub">${esc(t('activity.sub'))}</p>
        </div>
        <button class="btn sm ghost" data-action="refresh">${esc(t('common.refresh'))}</button>
      </div>
      <div class="activity-list">
        ${activity.length ? activity.map((event) => `
          <div class="activity-item">
            <span class="activity-dot ${esc(event.kind)}"></span>
            <div class="activity-main">
              <strong>${esc(event.title)}</strong>
              ${event.detail ? `<small>${esc(event.detail)}</small>` : ''}
            </div>
            <span class="activity-time" title="${esc(formatDateTime(event.at))}">${esc(relative(event.at))}</span>
          </div>`).join('') : `<div class="empty">${esc(t('activity.empty'))}</div>`}
      </div>
    </section>`
}

function renderStatus() {
  const { server, pairing, relay, tunnel, devices, activity, inbox } = state
  const online = devices.filter((d) => d.online).length
  const recent = [...activity].reverse().slice(0, 6)
  const stopped = !server.running && !server.starting
  const lan = server.urls || []
  return `
    ${stopped ? `<div class="callout warning"><strong>${esc(t('status.stoppedTitle'))}</strong><br/>${esc(t('status.stoppedBody'))}</div>` : ''}
    <div class="grid two">
      <section class="card">
        <div class="card-head">
          <div>
            <h2>${esc(t('overview.connection'))}</h2>
            <p class="sub">${esc(t('status.connectionDesc'))}</p>
          </div>
          ${statusPill(server)}
        </div>
        <dl class="kv">
          <dt>${esc(t('kv.port'))}</dt><dd class="mono">${server.port ? esc(server.port) : '—'}</dd>
          <dt>${esc(t('kv.lan'))}</dt><dd>${lan.length ? lan.map((u) => `<span class="mono">${esc(u)}</span>`).join('<br/>') : `<span class="muted">${esc(t('common.none'))}</span>`}</dd>
          <dt>${esc(t('kv.public'))}</dt><dd>${pairing.publicUrl ? `<span class="mono">${esc(pairing.publicUrl)}</span>` : `<span class="muted">${esc(t('common.notConfigured'))}</span>`}</dd>
          <dt>${esc(t('kv.relay'))}</dt><dd>${relay.configured ? `${pill(relay.connected ? t('common.connected') : relay.connecting ? t('common.connecting') : t('common.offline'), relay.connected ? 'success' : relay.connecting ? 'accent' : relay.lastError ? 'warning' : 'accent')} <span class="mono">${esc(relay.url)}</span>` : `<span class="muted">${esc(t('common.off'))}</span>`}</dd>
          <dt>${esc(t('kv.tunnel'))}</dt><dd>${tunnel.provider === 'off' ? `<span class="muted">${esc(t('common.off'))}</span>` : `${pill(tunnel.running ? t('common.running') : tunnel.error ? t('common.error') : t('common.stopped'), tunnel.running ? 'success' : tunnel.error ? 'warning' : 'neutral')} ${tunnel.url ? `<span class="mono">${esc(tunnel.url)}</span>` : tunnel.error ? `<span class="muted">${esc(tunnel.error)}</span>` : ''}`}</dd>
          <dt>${esc(t('stat.pairedPhones'))}</dt><dd>${esc(t('status.devicesSummary', { total: devices.length, online }))}</dd>
          <dt>${esc(t('kv.pairing'))}</dt><dd>${pairing.policy === 'deny' ? esc(t('kv.pairingDeny')) : esc(t('kv.pairingAccept'))}</dd>
          <dt>${esc(t('kv.inbox'))}</dt><dd>${esc(t('overview.filesCount', { count: inbox.count, size: bytes(inbox.bytes) }))}</dd>
        </dl>
        <div class="actions-row">
          <button class="btn ${server.running ? '' : 'primary'}" data-action="toggle-server">${esc(server.running ? t('hero.stopServer') : t('hero.startServer'))}</button>
          <button class="btn" data-action="regenerate">${esc(t('overview.newCode'))}</button>
          <button class="btn ghost" data-action="relay-reconnect" ${relay.configured ? '' : 'disabled'}>${esc(t('overview.reconnect'))}</button>
          <button class="btn ghost" data-action="open-web" ${pairing.qrPayload ? '' : 'disabled'}>${esc(t('overview.openWeb'))}</button>
          <button class="btn ghost" data-action="refresh">${esc(t('common.refresh'))}</button>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <div>
            <h2>${esc(t('status.pairingTitle'))}</h2>
            <p class="sub">${esc(t('status.pairingSub'))}</p>
          </div>
        </div>
        ${pairing.qrPayload
          ? `${linkBox(pairing.qrPayload, true, false)}
             <p class="sub">${esc(pairing.policy === 'deny' ? t('overview.pairingDenied') : t('status.ticketHint', { prefix: pairing.ticketPrefix }))}</p>`
          : `<div class="empty">${esc(stopped ? t('overview.qrStopped') : t('empty.noLink'))}</div>`}
        <div class="callout info">${esc(t('overview.qrHint'))}</div>
      </section>
    </div>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>${esc(t('devices.title'))}</h2>
          <p class="sub">${esc(t('status.devicesDesc'))}</p>
        </div>
        <button class="btn sm danger" data-action="revoke-all" ${devices.length ? '' : 'disabled'}>${esc(t('devices.revokeAll'))}</button>
      </div>
      <div class="device-list">
        ${devices.length
          ? devices.map((d) => `
          <div class="device">
            <div class="device-main">
              <div class="device-icon" aria-hidden="true">${/ios|iphone|ipad/i.test(d.platform) ? '▯' : /android/i.test(d.platform) ? '▮' : '▣'}</div>
              <div>
                <strong>${esc(d.name)}</strong>
                <small>${esc(d.platform)}${d.osVersion ? ` ${esc(d.osVersion)}` : ''}${d.appVersion ? ` · app ${esc(d.appVersion)}` : ''} · ${esc(d.channel || 'lan')}</small>
                <small>${d.online ? esc(t('devices.online')) : esc(t('devices.lastSeen', { time: relative(d.lastSeenAt) }))} · ${esc(t('devices.paired', { time: relative(d.createdAt) }))}${d.lastIp ? ` · ${esc(d.lastIp)}` : ''}</small>
              </div>
            </div>
            <div class="device-row-actions">
              ${d.online ? pill(t('common.online'), 'success') : pill(t('common.offline'))}
              <button class="btn sm danger" data-action="revoke-device" data-id="${esc(d.id)}">${esc(t('devices.revoke'))}</button>
            </div>
          </div>`).join('')
          : `<div class="empty"><strong>${esc(t('status.noDevicesTitle'))}</strong><br/>${esc(t('status.noDevicesDesc'))}</div>`}
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>${esc(t('activity.title'))}</h2>
          <p class="sub">${esc(t('status.recentDesc'))}</p>
        </div>
      </div>
      <div class="activity-list">
        ${recent.length
          ? recent.map((event) => `
          <div class="activity-item">
            <span class="activity-dot ${esc(event.kind)}"></span>
            <div class="activity-main">
              <strong>${esc(event.title)}</strong>
              ${event.detail ? `<small>${esc(event.detail)}</small>` : ''}
            </div>
            <span class="activity-time" title="${esc(formatDateTime(event.at))}">${esc(relative(event.at))}</span>
          </div>`).join('')
          : `<div class="empty">${esc(t('activity.empty'))}</div>`}
      </div>
    </section>`
}

function renderLogs() {
  const logs = [...state.logs].reverse()
  return `
    <section class="card">
      <div class="card-head">
        <div>
          <h2>${esc(t('logs.title'))}</h2>
          <p class="sub">${esc(t('logs.sub', { count: logs.length }))}</p>
        </div>
        <div class="actions-row">
          <button class="btn sm ghost" data-action="refresh">${esc(t('common.refresh'))}</button>
          <button class="btn sm danger" data-action="clear-logs">${esc(t('common.clear'))}</button>
        </div>
      </div>
      <div class="log-list">
        ${logs.length ? logs.map((line) => `
          <div class="log-line">
            <span class="muted">${esc(clock(line.at))}</span>
            <span class="lvl ${esc(line.level)}">${esc(line.level)}</span>
            <span class="msg">${esc(line.message)}</span>
          </div>`).join('') : `<div class="empty">${esc(t('logs.empty'))}</div>`}
      </div>
    </section>`
}

function renderContent() {
  switch (activeTab) {
    case 'devices': return renderDevices()
    case 'status': return renderStatus()
    case 'network': return renderNetwork()
    case 'remote': return renderRemote()
    case 'activity': return renderActivity()
    case 'logs': return renderLogs()
    default: return renderOverview()
  }
}

function render() {
  if (!state) return
  document.documentElement.lang = panelLocale() === 'zh' ? 'zh-CN' : 'en'
  const active = document.activeElement
  const editing = active && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) && active.closest('#network-form')
  if (editing && activeTab === 'network') {
    // Do not clobber fields while the person is typing; only refresh the header.
    const hero = document.querySelector('.hero')
    if (hero) hero.outerHTML = renderHero()
    return
  }
  app.innerHTML = `${renderHero()}${renderTabs()}<main class="content" role="tabpanel">${renderContent()}</main>`
}

async function refresh() {
  try {
    state = await request('mobile.state')
    render()
  } catch (error) {
    toast(error?.message || t('toast.loadFailed'), 'error')
  }
}

async function action(name, input, successMessage) {
  if (busy) return
  busy = true
  try {
    state = await request(name, input)
    officialDevices = null
    officialDevicesError = null
    render()
    if (successMessage) toast(successMessage)
  } catch (error) {
    toast(error?.message || t('toast.actionFailed', { name }), 'error')
  } finally {
    busy = false
    render()
  }
}

function copyText(text) {
  const fallback = () => {
    try {
      const area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      document.execCommand('copy')
      area.remove()
      toast(t('toast.copied'))
    } catch {
      toast(t('toast.copyFailed'), 'error')
    }
  }
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => toast(t('toast.copied')), fallback)
  } else {
    fallback()
  }
}

async function openExternal(url) {
  try {
    if (!window.orca?.shell?.openExternal) {
      toast(t('toast.openUnsupported'), 'error')
      return
    }
    const result = await window.orca.shell.openExternal(url)
    if (!result?.opened) {
      toast(result?.reason === 'cancelled' ? t('toast.openCancelled') : t('toast.openFailed'), 'error')
    }
  } catch (error) {
    toast(error?.message || t('toast.openFailed'), 'error')
  }
}

async function saveSettings() {
  const form = document.getElementById('network-form')
  if (!form) return
  const fields = Object.keys(state.settings)
  const changes = {}
  for (const key of fields) {
    const el = document.getElementById(`field-${key}`)
    if (!el) continue
    let value
    if (el.type === 'checkbox') value = el.checked
    else if (el.type === 'number') value = Number(el.value)
    else value = el.value
    if (value !== state.settings[key]) changes[key] = value
  }
  const entries = Object.entries(changes)
  if (!entries.length) {
    toast(t('toast.noChanges'))
    return
  }
  busy = true
  render()
  try {
    for (const [key, value] of entries) {
      state = await request('mobile.config.set', { key, value })
    }
    toast(t('toast.savedCount', { count: entries.length }))
  } catch (error) {
    toast(error?.message || t('toast.saveFailed'), 'error')
  } finally {
    busy = false
    render()
  }
}

async function loadOfficialDevices() {
  try {
    const result = await request('mobile.official.devices')
    officialDevices = result.devices || []
    officialDevicesError = result.error || null
    render()
  } catch (error) {
    officialDevicesError = error?.message || t('toast.loadOfficialFailed')
    toast(officialDevicesError, 'error')
    render()
  }
}

app.addEventListener('click', async (event) => {
  const tab = event.target.closest('[data-tab]')
  if (tab) {
    activeTab = tab.dataset.tab
    localStorage.setItem('aihub-mobile-tab', activeTab)
    render()
    return
  }
  const button = event.target.closest('[data-action]')
  if (!button || button.disabled) return
  switch (button.dataset.action) {
    case 'refresh':
      await refresh()
      break
    case 'toggle-server':
      await action(
        'mobile.server.toggle',
        { enabled: !state.server.running },
        state.server.running ? t('toast.serverStopped') : t('toast.serverStarted')
      )
      break
    case 'regenerate':
      await action('mobile.regenerate', undefined, t('toast.regenerated'))
      break
    case 'copy':
    case 'copy-pairing':
      if (state.pairing.qrPayload) copyText(state.pairing.qrPayload)
      break
    case 'open-web':
    case 'open-external':
      await openExternal(button.dataset.url || state.pairing.qrPayload)
      break
    case 'relay-reconnect':
      await action('mobile.relay.reconnect', undefined, t('toast.relayReconnecting'))
      break
    case 'save-relay-secret': {
      const input = document.getElementById('relay-secret-input')
      const urlInput = document.getElementById('field-relayUrl')
      const fallbackInput = document.getElementById('field-publicRelayFallback')
      const value = input ? input.value.trim() : ''
      try {
        state = await request('mobile.relay.configure', {
          url: urlInput ? urlInput.value : state.settings.relayUrl,
          ...(value ? { secret: value } : {}),
          fallback: fallbackInput ? fallbackInput.checked : state.settings.publicRelayFallback
        })
        if (input) input.value = ''
        render()
        toast(value ? t('toast.relaySecretSaved') : t('toast.relayConfigured'))
      } catch (error) {
        toast(error?.message || t('toast.relaySecretSaveFailed'), 'error')
      }
      break
    }
    case 'clear-relay-secret': {
      try {
        state = await request('mobile.relay.secret', { value: '' })
        render()
        toast(t('toast.relaySecretCleared'))
      } catch (error) {
        toast(error?.message || t('toast.relaySecretSaveFailed'), 'error')
      }
      break
    }
    case 'relay-probe':
      try {
        const result = await request('mobile.selfCheck')
        const check = result.checks.find((c) => c.id === 'relay')
        toast(
          check
            ? `${check.ok ? t('toast.relayOk') : t('toast.relayIssue')}: ${check.detail}`
            : t('toast.relayUnavailable'),
          check?.ok ? 'info' : 'error'
        )
      } catch (error) {
        toast(error?.message || t('toast.relayProbeFailed'), 'error')
      }
      break
    case 'self-check':
      try {
        const result = await request('mobile.selfCheck')
        const failed = result.checks.filter((c) => !c.ok)
        toast(
          failed.length
            ? t('toast.selfCheckIssue', { count: failed.length, title: failed[0].title, detail: failed[0].detail })
            : t('toast.selfCheckPassed'),
          failed.length ? 'error' : 'info'
        )
      } catch (error) {
        toast(error?.message || t('toast.selfCheckFailed'), 'error')
      }
      break
    case 'open-inbox':
      try {
        const result = await request('mobile.openInbox')
        toast(result.ok ? t('toast.inboxOpened') : result.error || t('toast.inboxFailed'), result.ok ? 'info' : 'error')
      } catch (error) {
        toast(error?.message || t('toast.inboxFailed'), 'error')
      }
      break
    case 'revoke-device':
      if (!confirm(t('toast.revokeConfirm'))) break
      await action('mobile.devices.revoke', { id: button.dataset.id }, t('toast.deviceRevoked'))
      break
    case 'revoke-all':
      if (!confirm(t('toast.revokeAllConfirm'))) break
      await action('mobile.devices.revokeAll', undefined, t('toast.allDevicesRevoked'))
      break
    case 'load-official-devices':
      await loadOfficialDevices()
      break
    case 'revoke-official':
      if (!confirm(t('toast.revokeOfficialConfirm'))) break
      try {
        const result = await request('mobile.official.revoke', { id: button.dataset.id })
        if (!result.ok) throw new Error(result.error || t('toast.revokeFailed'))
        toast(t('toast.officialRevoked'))
        await loadOfficialDevices()
      } catch (error) {
        toast(error?.message || t('toast.revokeFailed'), 'error')
      }
      break
    case 'official-pair':
      await action('mobile.official.pair', { rotate: false }, t('toast.officialPairReady'))
      break
    case 'official-pair-rotate':
      await action('mobile.official.pair', { rotate: true }, t('toast.officialPairRotated'))
      break
    case 'remote-pair':
      await action('mobile.remote.pair', { rotate: false }, t('toast.remotePairReady'))
      break
    case 'remote-pair-rotate':
      await action('mobile.remote.pair', { rotate: true }, t('toast.remotePairRotated'))
      break
    case 'save-settings':
      await saveSettings()
      break
    case 'clear-logs':
      await action('mobile.logs.clear', undefined, t('toast.logsCleared'))
      break
    default:
      break
  }
})

app.addEventListener('change', (event) => {
  if (event.target?.id === 'panel-lang') {
    setPanelLanguagePreference(event.target.value)
    render()
  }
})

app.addEventListener('submit', (event) => {
  if (event.target?.id === 'network-form') {
    event.preventDefault()
    void saveSettings()
  }
})

if (!plugin) {
  app.innerHTML = `<div class="callout danger">${esc(t('toast.bridgeUnavailable'))}</div>`
} else {
  plugin.on('mobile.state.changed', (next) => {
    state = next
    render()
  })
  plugin.on('mobile.log', () => {
    // Logs are included in the next state snapshot; refresh quietly when the Logs tab is open.
    if (activeTab === 'logs') void refresh()
  })
  window.addEventListener('focus', () => {
    if (!busy) void refresh()
  })
  void refresh()
}
