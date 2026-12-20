// AI-HUB Mobile desktop panel (HTML frame). Talks to its worker through window.orca.plugin.
const app = document.getElementById('app')
const toastEl = document.getElementById('toast')
const plugin = window.orca?.plugin

let state = null
let activeTab = localStorage.getItem('aihub-mobile-tab') || 'overview'
let busy = false
let officialDevices = null
let officialDevicesError = null
let toastTimer = null

const TABS = [
  { id: 'overview', label: 'Overview', icon: '◎' },
  { id: 'devices', label: 'Devices', icon: '▣' },
  { id: 'network', label: 'Network', icon: '⇄' },
  { id: 'remote', label: 'Remote & App', icon: '⌁' },
  { id: 'activity', label: 'Activity', icon: '◷' },
  { id: 'logs', label: 'Logs', icon: '≡' }
]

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
  if (!plugin) throw new Error('Orca plugin bridge is unavailable in this frame')
  return input === undefined ? plugin.request(name) : plugin.request(name, input)
}

function relative(ms) {
  if (!ms) return 'never'
  const diff = Date.now() - Number(ms)
  if (diff < 0) {
    const mins = Math.round(-diff / 60000)
    if (mins < 60) return `in ${mins}m`
    return `in ${Math.round(mins / 60)}h`
  }
  const sec = Math.floor(diff / 1000)
  if (sec < 60) return `${sec}s ago`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m ago`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h ago`
  return `${Math.floor(hr / 24)}d ago`
}

function clock(ms) {
  if (!ms) return '—'
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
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
  if (status.starting) return pill('Starting…', 'accent')
  if (status.running) return pill('Running', 'success')
  if (status.error) return pill('Error', 'warning')
  return pill('Stopped', 'neutral')
}

function featureTone(status) {
  if (status === 'ready') return 'success'
  if (status === 'partial') return 'warning'
  return 'neutral'
}

function qrBlock(svg, emptyText) {
  if (svg) return `<div class="qr-box" aria-label="Pairing QR code">${svg}</div>`
  return `<div class="qr-empty">${esc(emptyText)}</div>`
}

function linkBox(url, copy = true, open = false) {
  if (!url) return `<div class="empty">No link available yet.</div>`
  return `
    <div class="link-box">
      <code>${esc(url)}</code>
      ${copy ? `<button class="btn sm" data-action="copy" data-copy="${esc(url)}" title="Copy">Copy</button>` : ''}
      ${open ? `<button class="btn sm primary" data-action="open-external" data-url="${esc(url)}">Open</button>` : ''}
    </div>`
}

function renderHero() {
  const s = state.server
  const d = state.devices
  const online = d.filter((x) => x.online).length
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
            <p>v${esc(state.version)} · ${esc(state.hostName)} · ${esc(state.hostPlatform)} · instance ${esc(state.identity.instanceId)}</p>
          </div>
        </div>
        <div class="hero-actions">
          ${statusPill(s)}
          ${pill(`${online}/${d.length} online`, online ? 'success' : 'neutral')}
          <button class="btn primary" data-action="toggle-server">${s.running ? 'Stop server' : 'Start server'}</button>
          <button class="btn" data-action="refresh" title="Refresh">↻ Refresh</button>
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
  return `<nav class="tabs" role="tablist" aria-label="AI-HUB Mobile sections">
    ${TABS.map(
      (tab) => `<button class="tab ${activeTab === tab.id ? 'active' : ''}" role="tab" aria-selected="${activeTab === tab.id}" data-tab="${tab.id}">
        <span aria-hidden="true">${tab.icon}</span><span>${tab.label}</span>${counts[tab.id] ? `<span class="count">${counts[tab.id]}</span>` : ''}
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
            <h2>Scan to connect</h2>
            <p class="sub">E2EE protocol v2 · one-time pairing ticket · works on the same Wi-Fi</p>
          </div>
          <button class="btn sm" data-action="regenerate">New code</button>
        </div>
        <div class="qr-wrap">
          ${qrBlock(running ? pairing.qrSvg : null, running ? 'No LAN address available. Start a relay or tunnel, or pair through relay.' : 'Start the mobile server to generate the pairing QR.')}
          ${running ? `<span class="pill ${pairing.policy === 'deny' ? 'warning' : 'accent'}"><span class="dot"></span>${pairing.policy === 'deny' ? 'New pairing denied' : `Ticket ${esc(pairing.ticketPrefix)}`}</span>` : ''}
        </div>
        ${running && pairing.qrPayload
          ? `${linkBox(pairing.qrPayload, true, true)}
             <div class="actions-row">
               <button class="btn" data-action="copy-pairing">Copy link</button>
               <button class="btn ghost" data-action="open-web">Open mobile web app</button>
             </div>`
          : `<button class="btn primary" data-action="toggle-server">Start mobile server</button>`}
        <p class="sub">The QR embeds the current one-time ticket. After one phone pairs, the ticket rotates automatically. Share it only with your phone.</p>
      </section>

      <section class="card">
        <div class="card-head">
          <div>
            <h2>Connection</h2>
            <p class="sub">LAN, relay and automatic tunnel status</p>
          </div>
          <button class="btn sm ghost" data-action="relay-reconnect">Reconnect</button>
        </div>
        <dl class="kv">
          <dt>Status</dt><dd>${statusPill(server)}</dd>
          <dt>Port</dt><dd class="mono">${server.port ? esc(server.port) : '—'}</dd>
          <dt>LAN</dt><dd>${lanUrls.length ? lanUrls.map((u) => `<span class="mono">${esc(u)}</span>`).join('<br/>') : '<span class="muted">Off or no private address</span>'}</dd>
          <dt>Public</dt><dd>${pairing.publicUrl ? `<span class="mono">${esc(pairing.publicUrl)}</span>` : '<span class="muted">Not configured</span>'}</dd>
          <dt>Relay</dt><dd>${relay.configured ? pill(relay.connected ? 'Connected' : relay.connecting ? 'Connecting' : 'Offline', relay.connected ? 'success' : relay.lastError ? 'warning' : 'accent') : pill('Off')} ${relay.configured ? `<span class="muted mono">${esc(relay.url)}</span>` : ''}</dd>
          <dt>Tunnel</dt><dd>${tunnel.provider === 'off' ? '<span class="muted">Off</span>' : pill(tunnel.running ? 'Running' : tunnel.error ? 'Error' : 'Stopped', tunnel.running ? 'success' : tunnel.error ? 'warning' : 'neutral')} ${tunnel.url ? `<span class="mono">${esc(tunnel.url)}</span>` : tunnel.error ? `<span class="muted">${esc(tunnel.error)}</span>` : ''}</dd>
          <dt>Pairing</dt><dd>${pairing.policy === 'deny' ? 'Refuse new devices' : 'Accept QR / link'}</dd>
          <dt>Inbox</dt><dd>${esc(inbox.count)} file(s) · ${bytes(inbox.bytes)} <button class="btn sm ghost" data-action="open-inbox">Open folder</button></dd>
        </dl>
        <div class="stat-grid">
          <div class="stat"><b>${esc(devices.length)}</b><span>Paired phones</span></div>
          <div class="stat"><b>${esc(stats.requests)}</b><span>Requests</span></div>
          <div class="stat"><b>${esc(stats.pairings)}</b><span>Pairings</span></div>
          <div class="stat"><b>${esc(stats.failedAuth)}</b><span>Failed auth</span></div>
        </div>
        <div class="callout info">
          Want the official Orca Mobile app? Generate its own QR in <button class="btn sm ghost" data-tab="remote">Remote &amp; App</button>.
        </div>
      </section>
    </div>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>Feature status</h2>
          <p class="sub">What this plugin can do on this computer right now</p>
        </div>
        <button class="btn sm" data-action="self-check">Run self-check</button>
      </div>
      <div class="grid two">
        ${features.map((f) => `
          <div class="feature-row">
            <div class="meta"><strong>${esc(f.title)}</strong><small>${esc(f.description)}</small></div>
            ${pill(f.status, featureTone(f.status))}
          </div>`).join('')}
      </div>
    </section>`
}

function renderDevices() {
  const devices = state.devices
  return `
    <section class="card">
      <div class="card-head">
        <div>
          <h2>Paired AI-HUB devices</h2>
          <p class="sub">Full-access phones that paired through this plugin's QR / link. Revoking closes access immediately on the next request.</p>
        </div>
        <div class="actions-row">
          <button class="btn sm ghost" data-action="refresh">Refresh</button>
          <button class="btn sm danger" data-action="revoke-all" ${devices.length ? '' : 'disabled'}>Revoke all</button>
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
                <small>${d.online ? '● online' : `last seen ${esc(relative(d.lastSeenAt))}`} · paired ${esc(relative(d.createdAt))}${d.lastIp ? ` · ${esc(d.lastIp)}` : ''} · key ${esc(d.keyIdHint)}</small>
                <small>credential ${esc(d.credentialHint)} · expires ${esc(new Date(d.expiresAt).toLocaleDateString())}</small>
              </div>
            </div>
            <div class="device-row-actions">
              ${d.online ? pill('online', 'success') : pill('offline')}
              <button class="btn sm danger" data-action="revoke-device" data-id="${esc(d.id)}">Revoke</button>
            </div>
          </div>`).join('') : `<div class="empty">No phones paired yet. Start the server and scan the QR on the Overview tab.</div>`}
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>Official Orca Mobile devices</h2>
          <p class="sub">Managed by Orca itself through <span class="mono">orca pair</span>. Generate a pairing QR in Remote &amp; App.</p>
        </div>
        <button class="btn sm" data-action="load-official-devices">Load devices</button>
      </div>
      ${officialDevicesError ? `<div class="callout warning">${esc(officialDevicesError)}</div>` : ''}
      <div class="device-list">
        ${officialDevices === null
          ? `<div class="empty">Click “Load devices” to list official Orca Mobile pairings.</div>`
          : officialDevices.length
            ? officialDevices.map((d) => {
                const id = String(d.id ?? d.deviceId ?? d.pairingCodeId ?? '')
                const name = String(d.name ?? d.deviceName ?? d.title ?? id ?? 'Orca device')
                const meta = [d.platform, d.kind, d.connectionMode, d.lastSeenAt ? `last seen ${relative(d.lastSeenAt)}` : '']
                  .filter(Boolean)
                  .join(' · ')
                return `<div class="device"><div class="device-main"><div class="device-icon">◎</div><div><strong>${esc(name)}</strong><small>${esc(meta || id)}</small></div></div><div class="device-row-actions">${id ? `<button class="btn sm danger" data-action="revoke-official" data-id="${esc(id)}">Revoke</button>` : ''}</div></div>`
              }).join('')
            : `<div class="empty">Orca has no officially paired devices on this host.</div>`}
      </div>
    </section>`
}

function fieldText(key, label, value, help = '', opts = {}) {
  return `<div class="field ${opts.full ? 'full' : ''}">
    <label for="field-${key}">${esc(label)}</label>
    <input id="field-${key}" type="${opts.type || 'text'}" value="${esc(value ?? '')}" placeholder="${esc(opts.placeholder || '')}" ${opts.min !== undefined ? `min="${opts.min}"` : ''} ${opts.max !== undefined ? `max="${opts.max}"` : ''} />
    ${help ? `<small>${esc(help)}</small>` : ''}
  </div>`
}

function fieldSelect(key, label, value, options, help = '') {
  return `<div class="field">
    <label for="field-${key}">${esc(label)}</label>
    <select id="field-${key}">
      ${options.map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(value) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
    </select>
    ${help ? `<small>${esc(help)}</small>` : ''}
  </div>`
}

function switchRow(key, label, checked, help = '') {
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
          <h2>Server &amp; connection</h2>
          <p class="sub">Changes apply to the worker immediately. Port or bind changes restart the server.</p>
        </div>
        <div class="actions-row">
          <button class="btn sm" data-action="relay-reconnect">Reconnect relay</button>
          <button class="btn sm ghost" data-action="relay-probe">Probe relay</button>
          <button class="btn sm ghost" data-action="self-check">Self-check</button>
        </div>
      </div>
      <dl class="kv">
        <dt>Listening</dt><dd>${statusPill(server)} <span class="mono">${server.running ? `${esc(server.host)}:${esc(server.port)}` : '—'}</span></dd>
        <dt>LAN URLs</dt><dd>${(server.urls || []).map((u) => `<span class="mono">${esc(u)}</span>`).join('<br/>') || '<span class="muted">none</span>'}</dd>
        <dt>Relay</dt><dd>${relay.configured ? `${pill(relay.connected ? 'Connected' : relay.connecting ? 'Connecting' : 'Offline', relay.connected ? 'success' : relay.connecting ? 'accent' : 'warning')} <span class="mono">${esc(relay.url)}</span>${relay.lastError ? ` <span class="muted">${esc(relay.lastError)}</span>` : ''}` : '<span class="muted">Not configured</span>'}</dd>
        <dt>Tunnel</dt><dd>${tunnel.provider === 'off' ? '<span class="muted">Off</span>' : `${pill(tunnel.running ? 'Running' : tunnel.error ? 'Error' : 'Stopped', tunnel.running ? 'success' : tunnel.error ? 'warning' : 'neutral')} ${tunnel.url ? `<span class="mono">${esc(tunnel.url)}</span>` : ''}${tunnel.error ? ` <span class="muted">${esc(tunnel.error)}</span>` : ''}`}</dd>
      </dl>
    </section>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>Settings</h2>
          <p class="sub">These match the plugin settings under Orca Settings → Plugins → AI-HUB Mobile.</p>
        </div>
      </div>
      <form id="network-form" class="grid" autocomplete="off">
        <div class="section-label">Server</div>
        <div class="form-grid">
          ${switchRow('enabled', 'Start server automatically', settings.enabled, 'Start the mobile server when Orca starts.')}
          ${switchRow('lanEnabled', 'LAN direct connection', settings.lanEnabled, 'Listen on the local network for same-Wi-Fi phones.')}
          ${fieldText('lanPort', 'LAN port', settings.lanPort, 'Default 51887, matching AI-HUB.', { type: 'number', min: 1024, max: 65535 })}
          ${fieldText('bindAddress', 'Bind address', settings.bindAddress, '0.0.0.0 = all interfaces; 127.0.0.1 = local only.', { placeholder: '0.0.0.0' })}
          ${switchRow('fixedPort', 'Keep configured port', settings.fixedPort, 'If busy, fail instead of moving to the next free port.')}
          ${fieldText('serverName', 'Host name shown on phones', settings.serverName, 'Leave empty to use this computer name.', { placeholder: state.hostName })}
          ${fieldSelect('pairingPolicy', 'New device pairing', settings.pairingPolicy, [
            { value: 'code', label: 'Accept pairing QR / link' },
            { value: 'deny', label: 'Refuse new devices' }
          ], 'Refusing new devices keeps already-paired phones working.')}
        </div>

        <div class="section-label">Relay &amp; tunnels</div>
        <div class="form-grid">
          ${fieldText('relayUrl', 'Relay server URL', settings.relayUrl, 'Self-hosted relay/server.mjs base URL. Leave empty for LAN only.', { placeholder: 'https://relay.example.com', full: true })}
          <div class="field full">
            <label for="relay-secret-input">Relay shared secret</label>
            <div class="row" style="display:flex;gap:6px">
              <input id="relay-secret-input" type="password" placeholder="RELAY_SECRET on the relay (optional)" autocomplete="new-password" />
              <button class="btn sm primary" type="button" data-action="save-relay-secret">Save secret</button>
            </div>
            <small>Stored in Orca's encrypted plugin secrets and sent as X-Relay-Secret when the desktop polls. Leave empty and save to clear.</small>
          </div>
          ${switchRow('publicRelayFallback', 'Public relay fallback', settings.publicRelayFallback, 'Keep trying configured relay lines when the primary relay is offline.')}
          ${fieldSelect('tunnelProvider', 'Automatic tunnel', settings.tunnelProvider, [
            { value: 'off', label: 'Off' },
            { value: 'cloudflared', label: 'Cloudflare quick tunnel (cloudflared)' },
            { value: 'frpc', label: 'frp client (frpc)' }
          ], 'Launched when the mobile server starts.')}
          ${fieldText('cloudflaredPath', 'cloudflared executable', settings.cloudflaredPath, 'Command or absolute path.', { placeholder: 'cloudflared' })}
          ${fieldText('frpcPath', 'frpc executable', settings.frpcPath, 'Command or absolute path.', { placeholder: 'frpc' })}
          ${fieldText('frpcConfig', 'frpc config file', settings.frpcConfig, 'frpc TOML/INI path whose local port points at this server.', { placeholder: 'C:\\frp\\frpc.toml', full: true })}
        </div>

        <div class="section-label">Behaviour</div>
        <div class="form-grid">
          ${switchRow('notifications', 'Notifications', settings.notifications, 'Desktop notifications for pairing, agents needing input and completions.')}
          ${switchRow('remoteApprovals', 'Remote approval bridge', settings.remoteApprovals, 'Let your phone approve or deny Claude Code tools inside Orca’s 2-second hook window; desktop still asks as usual.')}
          ${fieldText('maxUploadMb', 'Upload size limit (MB)', settings.maxUploadMb, 'Largest single file a phone may upload (1–200).', { type: 'number', min: 1, max: 200 })}
        </div>

        <div class="actions-row">
          <button class="btn primary" type="button" data-action="save-settings">Save settings</button>
          <button class="btn ghost" type="button" data-action="refresh">Discard changes</button>
          <span class="muted">${busy ? 'Applying…' : ''}</span>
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
          <h2>Official Orca Mobile app</h2>
          <p class="sub">Generate Orca’s own mobile pairing QR/link and pair the official iOS / Android companion app.</p>
        </div>
        <div class="actions-row">
          <button class="btn primary" data-action="official-pair">Generate pairing QR</button>
          <button class="btn ghost" data-action="official-pair-rotate">Rotate</button>
        </div>
      </div>
      ${official ? `
        <div class="grid two">
          <div class="qr-wrap">
            ${qrBlock(official.qrSvg, official.error || 'Orca did not return a pairing QR for this host.')}
            ${official.available ? pill('Ready to scan', 'success') : pill('Unavailable', 'warning')}
          </div>
          <div class="grid">
            ${official.error ? `<div class="callout warning">${esc(official.error)}</div>` : ''}
            <dl class="kv">
              <dt>Endpoint</dt><dd class="mono">${esc(official.endpoint || '—')}</dd>
              <dt>Mode</dt><dd>${esc(official.connectionMode || '—')}</dd>
              <dt>Offer</dt><dd class="mono">${esc(official.deviceId || '—')}</dd>
              <dt>Fetched</dt><dd>${esc(relative(official.fetchedAt))}</dd>
            </dl>
            ${linkBox(official.pairingUrl, true, false)}
            ${official.webClientUrl ? linkBox(official.webClientUrl, true, true) : ''}
            <p class="sub">Open the official Orca Mobile app, choose Pair, and scan this QR or paste the link. Official Relay requires Orca sign-in; local-only needs the same network or Tailscale.</p>
          </div>
        </div>` : `
        <div class="empty">Click “Generate pairing QR” to ask Orca for a mobile pairing offer (orca pair --mobile).</div>`}
    </section>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>Remote computer</h2>
          <p class="sub">Open this computer’s full Orca UI from another PC with an Orca access link — no domain, no phone needed.</p>
        </div>
        <div class="actions-row">
          <button class="btn primary" data-action="remote-pair">Generate access link</button>
          <button class="btn ghost" data-action="remote-pair-rotate">Rotate</button>
        </div>
      </div>
      ${remote ? `
        <div class="grid two">
          <div class="qr-wrap">
            ${qrBlock(remote.qrSvg, remote.error || 'Orca did not return an access link for this host.')}
            ${remote.available ? pill('Ready', 'success') : pill('Unavailable', 'warning')}
          </div>
          <div class="grid">
            ${remote.error ? `<div class="callout warning">${esc(remote.error)}</div>` : ''}
            <dl class="kv">
              <dt>Endpoint</dt><dd class="mono">${esc(remote.endpoint || '—')}</dd>
              <dt>Fetched</dt><dd>${esc(relative(remote.fetchedAt))}</dd>
            </dl>
            ${linkBox(remote.pairingUrl, true, false)}
            <p class="sub">On the other computer choose Settings → Remote Orca Servers → Add Server, paste the link, or open the link directly. Access lasts while Orca is running; revoke clients from Orca.</p>
          </div>
        </div>` : `
        <div class="empty">Click “Generate access link” to ask Orca for a remote-computer pairing offer (orca pair).</div>`}
    </section>`
}

function renderActivity() {
  const activity = [...state.activity].reverse()
  return `
    <section class="card">
      <div class="card-head">
        <div>
          <h2>Activity</h2>
          <p class="sub">Recent pairing, security, session, git and automation events</p>
        </div>
        <button class="btn sm ghost" data-action="refresh">Refresh</button>
      </div>
      <div class="activity-list">
        ${activity.length ? activity.map((event) => `
          <div class="activity-item">
            <span class="activity-dot ${esc(event.kind)}"></span>
            <div class="activity-main">
              <strong>${esc(event.title)}</strong>
              ${event.detail ? `<small>${esc(event.detail)}</small>` : ''}
            </div>
            <span class="activity-time" title="${new Date(event.at).toLocaleString()}">${esc(relative(event.at))}</span>
          </div>`).join('') : `<div class="empty">No activity recorded yet.</div>`}
      </div>
    </section>`
}

function renderLogs() {
  const logs = [...state.logs].reverse()
  return `
    <section class="card">
      <div class="card-head">
        <div>
          <h2>Server logs</h2>
          <p class="sub">Latest ${logs.length} lines from this plugin worker</p>
        </div>
        <div class="actions-row">
          <button class="btn sm ghost" data-action="refresh">Refresh</button>
          <button class="btn sm danger" data-action="clear-logs">Clear</button>
        </div>
      </div>
      <div class="log-list">
        ${logs.length ? logs.map((line) => `
          <div class="log-line">
            <span class="muted">${esc(clock(line.at))}</span>
            <span class="lvl ${esc(line.level)}">${esc(line.level)}</span>
            <span class="msg">${esc(line.message)}</span>
          </div>`).join('') : `<div class="empty">No logs yet.</div>`}
      </div>
    </section>`
}

function renderContent() {
  switch (activeTab) {
    case 'devices': return renderDevices()
    case 'network': return renderNetwork()
    case 'remote': return renderRemote()
    case 'activity': return renderActivity()
    case 'logs': return renderLogs()
    default: return renderOverview()
  }
}

function render() {
  if (!state) return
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
    toast(error?.message || 'Could not load mobile state', 'error')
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
    toast(error?.message || `${name} failed`, 'error')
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
      toast('Copied to clipboard')
    } catch {
      toast('Could not copy automatically', 'error')
    }
  }
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => toast('Copied to clipboard'), fallback)
  } else {
    fallback()
  }
}

async function openExternal(url) {
  try {
    if (!window.orca?.shell?.openExternal) {
      toast('Open in browser is only available in Orca desktop', 'error')
      return
    }
    const result = await window.orca.shell.openExternal(url)
    if (!result?.opened) {
      toast(result?.reason === 'cancelled' ? 'Open cancelled' : 'Could not open browser', 'error')
    }
  } catch (error) {
    toast(error?.message || 'Could not open browser', 'error')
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
    toast('No changes to save')
    return
  }
  busy = true
  render()
  try {
    for (const [key, value] of entries) {
      state = await request('mobile.config.set', { key, value })
    }
    toast(`Saved ${entries.length} setting${entries.length > 1 ? 's' : ''}`)
  } catch (error) {
    toast(error?.message || 'Could not save settings', 'error')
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
    officialDevicesError = error?.message || 'Could not load official devices'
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
  const actionName = button.dataset.action
  switch (actionName) {
    case 'refresh':
      await refresh()
      break
    case 'toggle-server':
      await action('mobile.server.toggle', { enabled: !state.server.running }, state.server.running ? 'Mobile server stopped' : 'Mobile server started')
      break
    case 'regenerate':
      await action('mobile.regenerate', undefined, 'New pairing code generated')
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
      await action('mobile.relay.reconnect', undefined, 'Relay reconnecting')
      break
    case 'save-relay-secret': {
      const input = document.getElementById('relay-secret-input')
      const value = input ? input.value.trim() : ''
      try {
        state = await request('mobile.relay.secret', { value })
        if (input) input.value = ''
        render()
        toast(value ? 'Relay secret saved' : 'Relay secret cleared')
      } catch (error) {
        toast(error?.message || 'Could not save relay secret', 'error')
      }
      break
    }
    case 'relay-probe':
      try {
        const result = await request('mobile.selfCheck')
        const check = result.checks.find((c) => c.id === 'relay')
        toast(
          check ? `${check.ok ? 'Relay OK' : 'Relay issue'}: ${check.detail}` : 'Relay check unavailable',
          check?.ok ? 'info' : 'error'
        )
      } catch (error) {
        toast(error?.message || 'Relay probe failed — check relayUrl and connectivity', 'error')
      }
      break
    case 'self-check':
      try {
        const result = await request('mobile.selfCheck')
        const failed = result.checks.filter((c) => !c.ok)
        toast(failed.length ? `Self-check: ${failed.length} issue(s) — ${failed[0].title}: ${failed[0].detail}` : 'Self-check passed', failed.length ? 'error' : 'info')
      } catch (error) {
        toast(error?.message || 'Self-check failed', 'error')
      }
      break
    case 'open-inbox':
      try {
        const result = await request('mobile.openInbox')
        toast(result.ok ? 'Opened inbox folder' : result.error || 'Could not open inbox', result.ok ? 'info' : 'error')
      } catch (error) {
        toast(error?.message || 'Could not open inbox', 'error')
      }
      break
    case 'revoke-device':
      if (!confirm('Revoke this device? Its credential stops working immediately.')) break
      await action('mobile.devices.revoke', { id: button.dataset.id }, 'Device revoked')
      break
    case 'revoke-all':
      if (!confirm('Revoke every paired AI-HUB device? You will need to scan the QR again.')) break
      await action('mobile.devices.revokeAll', undefined, 'All devices revoked')
      break
    case 'load-official-devices':
      await loadOfficialDevices()
      break
    case 'revoke-official':
      if (!confirm('Revoke this official Orca Mobile device?')) break
      try {
        const result = await request('mobile.official.revoke', { id: button.dataset.id })
        if (!result.ok) throw new Error(result.error || 'Revoke failed')
        toast('Official device revoked')
        await loadOfficialDevices()
      } catch (error) {
        toast(error?.message || 'Revoke failed', 'error')
      }
      break
    case 'official-pair':
      await action('mobile.official.pair', { rotate: false }, 'Official Orca Mobile pairing ready')
      break
    case 'official-pair-rotate':
      await action('mobile.official.pair', { rotate: true }, 'Official pairing offer rotated')
      break
    case 'remote-pair':
      await action('mobile.remote.pair', { rotate: false }, 'Remote computer access link ready')
      break
    case 'remote-pair-rotate':
      await action('mobile.remote.pair', { rotate: true }, 'Remote access offer rotated')
      break
    case 'save-settings':
      await saveSettings()
      break
    case 'clear-logs':
      await action('mobile.logs.clear', undefined, 'Logs cleared')
      break
    default:
      break
  }
})

if (!plugin) {
  app.innerHTML = `<div class="callout danger">This panel needs the Orca desktop app plugin bridge (window.orca.plugin).</div>`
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
