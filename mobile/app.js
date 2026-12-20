// AI-HUB Mobile web client: pairing, sessions/chat, workspaces, files, git and more.
import { MobileClient, MobileApiError, parsePairLink, pairWithPayload } from './crypto.js'
import { hasKey, t, setLanguage } from './i18n.js'
import {
  esc,
  icon,
  brandMark,
  pill,
  stateMeta,
  relativeTime,
  formatBytes,
  formatDuration,
  formatClock,
  formatDate,
  renderMarkdown,
  ensureRoots,
  toast,
  openModal,
  closeModal,
  confirmDialog,
  promptDialog,
  copyText,
  renderDiff
} from './ui.js'

const LS = {
  creds: 'aihub-mobile.credentials',
  settings: 'aihub-mobile.settings',
  queue: 'aihub-mobile.queue',
  route: 'aihub-mobile.route'
}
const DEFAULT_UI = {
  theme: 'system',
  lang: 'auto',
  fontSize: 14,
  voiceLang: 'zh-CN',
  notifications: false
}
const COMMON_AGENTS = ['codex', 'claude', 'dsh', 'opencode', 'gemini', 'cursor', 'copilot', 'qwen-code', 'kiro', 'devin']
const appRoot = document.getElementById('app')
ensureRoots()

let creds = null
let client = null
let settings = loadSettings()
let route = parseRoute(location.hash)
let connection = { status: 'connecting', error: null, lastOkAt: 0, mode: 'sse' }
let loading = { route: true }
let routeError = null
let data = emptyData()
let ui = {
  composer: '',
  steer: false,
  attach: null,
  voiceActive: false,
  recognition: null,
  offlineQueue: loadQueue(),
  lastStates: new Map(),
  sessionsFilter: 'all',
  sessionsQuery: '',
  wsQuery: '',
  refreshTimer: null,
  routeTimer: null,
  realtimeAbort: null,
  pollMode: false,
  approvalShown: null,
  pendingApprovals: [],
  fileView: null,
  inbox: null,
  gitCommitMessage: '',
  pluginApproval: null,
  pluginTarget: '',
  pluginRef: '',
  pluginCatalog: '',
  activityTab: 'activity',
  diagnostics: null,
  chatAutoScroll: true,
  security: null,
  lastWorkspace: '',
  loadedKey: null
}

// Exposed for diagnostics and future in-page extensions (read-only by convention).
globalThis.__AIHUB__ = {
  get client() {
    return client
  },
  get data() {
    return data
  },
  get route() {
    return route
  },
  get connection() {
    return connection
  }
}

function emptyData() {
  return {
    sessions: null,
    workspaces: null,
    projects: null,
    chat: null,
    files: null,
    git: null,
    automations: null,
    plugins: null,
    models: null,
    accounts: null,
    subagents: null,
    extensions: null,
    activity: null,
    stats: null,
    logs: null,
    security: null,
    settingsInfo: null
  }
}

function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS.settings) || '{}')
    return { ...DEFAULT_UI, ...raw }
  } catch {
    return { ...DEFAULT_UI }
  }
}

function persistSettings() {
  try {
    localStorage.setItem(LS.settings, JSON.stringify(settings))
  } catch {
    /* ignore */
  }
}

function loadQueue() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS.queue) || '[]')
    return Array.isArray(raw) ? raw : []
  } catch {
    return []
  }
}

function saveQueue() {
  try {
    localStorage.setItem(LS.queue, JSON.stringify(ui.offlineQueue))
  } catch {
    /* ignore */
  }
}

function resolvedLang() {
  if (settings.lang === 'zh' || settings.lang === 'en') return settings.lang
  return (navigator.language || 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

const ERROR_KEYS = {
  'device-revoked': 'error.revoked',
  'device-expired': 'error.expired',
  'unauthorized': 'error.unauthorized',
  'network_error': 'error.network',
  'bad_pair_link': 'error.badPairLink',
  'pair_failed': 'error.pairFailed',
  'pairing-disabled': 'error.pairDisabled',
  'relay_timeout': 'error.relayTimeout',
  'relay_stream_unsupported': 'error.streamUnsupported',
  'stream_unsupported': 'error.streamUnsupported',
  'e2ee-clock-skew': 'error.clockSkew',
  'e2ee-bad-signature': 'error.badSignature',
  'e2ee-replay': 'error.replay',
  'too_large': 'error.tooLarge',
  'decrypt_failed': 'error.decrypt',
  'bad_response': 'error.badResponse'
}

function localizeError(error, fallbackKey = 'common.error') {
  const code = error?.code
  if (code && ERROR_KEYS[code]) return t(ERROR_KEYS[code])
  const message = String(error?.message || '')
  if (/^Paste a pairing link/i.test(message)) return t('error.noPairLink')
  if (/pairing link/i.test(message)) return t('error.badPairLink')
  if (/relay in time|relay.*timeout/i.test(message)) return t('error.relayTimeout')
  if (/cannot reach|connection failed|stream connection failed/i.test(message)) return t('error.cannotReach')
  if (/decrypt/i.test(message)) return t('error.decrypt')
  if (/revoked/i.test(message)) return t('error.revoked')
  if (/expired/i.test(message)) return t('error.expired')
  return message || t(fallbackKey)
}

function countText(oneKey, manyKey, n) {
  return t(n === 1 ? oneKey : manyKey, { n })
}

function featureCardText(card) {
  const id = card.id || card.name
  const titleKey = `feature.${id}.title`
  const descKey = `feature.${id}.description`
  return {
    title: hasKey(titleKey) ? t(titleKey) : card.title || card.name || id,
    description: hasKey(descKey) ? t(descKey) : card.description || ''
  }
}

function diagTitle(check) {
  const key = `diag.${check.id}.title`
  return hasKey(key) ? t(key) : check.title
}

function applyAppearance() {
  setLanguage(resolvedLang())
  const prefersLight = window.matchMedia?.('(prefers-color-scheme: light)').matches
  const theme = settings.theme === 'light' ? 'light' : settings.theme === 'dark' ? 'dark' : prefersLight ? 'light' : 'dark'
  document.documentElement.dataset.theme = theme
  document.documentElement.style.setProperty('--chat-font-size', `${Number(settings.fontSize) || 14}px`)
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.content = theme === 'light' ? '#f2f5fa' : '#070c17'
}

window.matchMedia?.('(prefers-color-scheme: light)').addEventListener?.('change', () => {
  if (settings.theme === 'system') applyAppearance()
})

window.addEventListener('languagechange', () => {
  if (settings.lang === 'zh' || settings.lang === 'en') return
  applyAppearance()
  if (client && creds) render()
})

function parseRoute(hash) {
  const clean = String(hash || '').replace(/^#\/?/, '')
  if (!clean || clean === 'sessions') return { name: 'sessions', query: new URLSearchParams(), extra: '' }
  const [pathPart, queryPart = ''] = clean.split('?')
  const parts = pathPart.split('/').filter(Boolean).map((p) => decodeURIComponent(p))
  const name = parts[0] || 'sessions'
  const query = new URLSearchParams(queryPart)
  if (name === 'chat') return { name, extra: parts.slice(1).join('/'), query }
  return { name, extra: '', query }
}

function navigate(name, query = {}, extra = '') {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value))
  }
  const qs = params.toString()
  const hash = `#/${name}${extra ? `/${encodeURIComponent(extra)}` : ''}${qs ? `?${qs}` : ''}`
  if (location.hash === hash) {
    route = parseRoute(hash)
    void onRouteEnter()
  } else {
    location.hash = hash
  }
}

function saveCreds(next) {
  creds = next
  try {
    localStorage.setItem(LS.creds, JSON.stringify(next))
  } catch {
    /* ignore */
  }
}

function clearCreds() {
  creds = null
  try {
    localStorage.removeItem(LS.creds)
  } catch {
    /* ignore */
  }
}

function initClient() {
  if (!creds) return
  client = new MobileClient(creds)
  client.onAuthError = (error) => {
    if (!client) return
    stopRealtime()
    clearCreds()
    client = null
    closeModal()
    renderAuth({
      error:
        error.code === 'device-revoked'
          ? t('auth.revoked')
          : error.code === 'device-expired'
            ? t('auth.expired')
            : t('auth.failed')
    })
  }
}

// ── Auth screen ─────────────────────────────────────────────────────────

function authScreenHTML({ pairing = false, error = null, link = '' } = {}) {
  return `
    <div class="auth-screen">
      <div class="auth-card">
        <div class="auth-brand">
          ${brandMark()}
          <div>
            <h1>${esc(t('app.name'))}</h1>
            <p>${esc(t('app.tagline'))}</p>
          </div>
        </div>
        <h2 class="auth-title">${esc(t('auth.title'))}</h2>
        <p class="auth-sub">${esc(t('auth.subtitle'))}</p>
        <div class="callout">${esc(t('auth.scanHint'))}</div>
        ${error ? `<div class="callout danger" id="auth-error">${esc(error)}</div>` : ''}
        <form id="auth-form" class="stack">
          <div class="field">
            <label for="auth-link">${esc(t('auth.pasteLabel'))}</label>
            <textarea id="auth-link" class="textarea" rows="3" placeholder="${esc(t('auth.pastePlaceholder'))}" autocomplete="off" autocapitalize="off" spellcheck="false">${esc(link)}</textarea>
          </div>
          <button class="btn primary lg block" id="auth-submit" type="submit" ${pairing ? 'disabled' : ''}>
            ${pairing ? `<span class="spinner"></span>${esc(t('auth.pairing'))}` : `${icon('lock')}${esc(t('auth.pairButton'))}`}
          </button>
        </form>
        <div class="auth-feature-grid">
          <div class="auth-feature"><b>E2EE v2</b>${esc(t('auth.featureE2eeDesc'))}</div>
          <div class="auth-feature"><b>${esc(t('nav.sessions'))} / ${esc(t('nav.files'))}</b>${esc(t('auth.featureSessionsDesc'))}</div>
          <div class="auth-feature"><b>${esc(t('automations.title'))}</b>${esc(t('auth.featureAutomationsDesc'))}</div>
          <div class="auth-feature"><b>${esc(t('auth.featureNetworkTitle'))}</b>${esc(t('auth.featureNetworkDesc'))}</div>
        </div>
        <div class="auth-foot">
          <span>${esc(t('auth.manualHint'))}</span>
          <span>${esc(t('auth.securityNote'))}</span>
        </div>
      </div>
    </div>`
}

function renderAuth(options = {}) {
  appRoot.innerHTML = authScreenHTML(options)
  const form = document.getElementById('auth-form')
  const input = document.getElementById('auth-link')
  form?.addEventListener('submit', (event) => {
    event.preventDefault()
    const value = input.value.trim()
    if (!value) {
      renderAuth({ error: t('auth.invalidLink'), link: value })
      return
    }
    void pairFromLink(value)
  })
}

async function pairFromLink(link) {
  const hadSession = Boolean(creds && client)
  if (!hadSession) renderAuth({ pairing: true, link })
  try {
    const payload = parsePairLink(link)
    const next = await pairWithPayload(payload)
    saveCreds(next)
    initClient()
    toast(t('toast.paired', { host: next.hostName }), 'success')
    if (location.hash.startsWith('#pair=')) {
      history.replaceState(null, '', '#/sessions')
      route = parseRoute('#/sessions')
    }
    if (!location.hash || location.hash === '#' || location.hash.startsWith('#pair=')) {
      history.replaceState(null, '', '#/sessions')
      route = parseRoute('#/sessions')
    }
    await onRouteEnter()
    startRealtime()
  } catch (error) {
    const message = localizeError(error)
    if (hadSession || (creds && client)) {
      toast(message, 'error')
      if (location.hash.startsWith('#pair=')) history.replaceState(null, '', '#/sessions')
      navigate('sessions')
    } else {
      renderAuth({ error: message, link })
    }
  }
}

// ── Connection state / realtime ─────────────────────────────────────────

function markOnline() {
  connection.lastOkAt = Date.now()
  if (connection.status !== 'online') {
    connection.status = 'online'
    connection.error = null
    updateConnUI()
  }
}

function markOffline(error) {
  connection.error = error instanceof Error ? localizeError(error) : error || null
  if (navigator.onLine === false) {
    connection.status = 'offline'
  } else if (connection.status === 'online') {
    connection.status = 'connecting'
  } else {
    connection.status = 'offline'
  }
  updateConnUI()
}

function updateConnUI() {
  const label =
    connection.status === 'online'
      ? t('common.online')
      : connection.status === 'connecting'
        ? t('common.connecting')
        : t('common.offline')
  document.querySelectorAll('[data-conn-pill]').forEach((el) => {
    el.className = `conn-pill ${connection.status}`
    el.innerHTML = `<span class="dot"></span>${esc(label)}`
  })
  const banner = document.getElementById('offline-banner')
  if (banner) {
    banner.classList.toggle('hidden', connection.status === 'online')
    banner.innerHTML =
      connection.status === 'connecting'
        ? `<span class="spinner" style="width:13px;height:13px"></span><span>${esc(t('toast.reconnecting'))}</span>`
        : `<span>${esc(connection.error || t('toast.network'))}</span>`
  }
}

function stopRealtime() {
  ui.realtimeAbort?.abort()
  ui.realtimeAbort = null
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true }
    )
  })
}

function startRealtime() {
  if (!client) return
  stopRealtime()
  const controller = new AbortController()
  ui.realtimeAbort = controller
  ui.pollMode = false
  connection.status = connection.status === 'online' ? 'online' : 'connecting'
  updateConnUI()
  void runRealtime(controller.signal)
}

async function runRealtime(signal) {
  let backoff = 1500
  while (client && !signal.aborted) {
    try {
      const stream = client.streamSse('/events/stream', { signal })
      for await (const frame of stream) {
        if (signal.aborted) break
        markOnline()
        backoff = 1500
        handleEvent(frame)
      }
      if (signal.aborted) break
      // Stream ended cleanly; reconnect after a short pause.
      connection.status = 'connecting'
      updateConnUI()
      await sleep(backoff, signal)
      backoff = Math.min(backoff * 2, 10000)
    } catch (error) {
      if (signal.aborted) break
      if (error?.code === 'relay_stream_unsupported' || error?.code === 'stream_unsupported' || error?.message?.includes('Streaming is not supported')) {
        ui.pollMode = true
        break
      }
      if (error?.code === 'device-revoked' || error?.code === 'device-expired' || error?.code === 'unauthorized') return
      markOffline(error)
      await sleep(backoff, signal)
      backoff = Math.min(backoff * 2, 12000)
    }
  }
  if (signal.aborted || !client) return
  if (ui.pollMode) {
    await runPollFallback(signal)
  }
}

async function runPollFallback(signal) {
  let lastRefresh = 0
  while (client && !signal.aborted) {
    try {
      await client.get('/status')
      markOnline()
      const now = Date.now()
      if (now - lastRefresh > 4000) {
        lastRefresh = now
        if (route.name === 'sessions') void loadSessions({ quiet: true })
        else if (route.name === 'workspaces') void loadWorkspaces({ quiet: true })
        else if (route.name === 'activity') void loadActivity({ quiet: true })
        else if (route.name === 'security') void loadSecurity({ quiet: true })
      }
    } catch (error) {
      if (error?.code === 'device-revoked' || error?.code === 'device-expired' || error?.code === 'unauthorized') return
      markOffline(error)
    }
    await sleep(2500, signal)
  }
}

function handleEvent(frame) {
  if (!frame || typeof frame !== 'object') return
  switch (frame.type) {
    case 'device/hello':
      void checkPendingApprovals()
      if (route.name === 'sessions' || route.name === 'chat' || route.name === 'activity') void refreshQuiet()
      break
    case 'agent/status': {
      const key = frame.paneKey || frame.sessionId || ''
      const previous = ui.lastStates.get(key)
      ui.lastStates.set(key, frame.state)
      if (frame.workspaceId) ui.lastWorkspace = frame.workspaceId
      if (data.sessions?.sessions) {
        for (const session of data.sessions.sessions) {
          if ((frame.sessionId && session.sessionId === frame.sessionId) || (frame.terminalId && session.terminalId === frame.terminalId) || (frame.title && session.title === frame.title)) {
            session.state = frame.state
          }
        }
      }
      if (route.name === 'chat' && data.chat?.session && frame.sessionId && data.chat.session.sessionId === frame.sessionId) {
        data.chat.session.state = frame.state
        void pollChat()
      }
      if (route.name === 'sessions' || route.name === 'more') render()
      if (previous !== frame.state) {
        if (frame.state === 'blocked' || frame.state === 'waiting') {
          notifyUser(
            t('common.blocked'),
            `${frame.title || t('sessions.agentFallback')} · ${t(stateMeta(frame.state).labelKey)}`
          )
          if (route.name === 'sessions') void loadSessions({ quiet: true })
        } else if (frame.state === 'done' && previous && previous !== 'done') {
          notifyUser(
            t('common.done'),
            t('notify.agentFinished', { title: frame.title || t('sessions.agentFallback') })
          )
          if (route.name === 'sessions') void loadSessions({ quiet: true })
        }
      }
      if (route.name === 'activity') scheduleQuietRefresh()
      break
    }
    case 'device/workspaces-changed':
      if (route.name === 'workspaces' || route.name === 'sessions' || route.name === 'files' || route.name === 'git') scheduleQuietRefresh()
      break
    case 'device/session-activity':
      if (route.name === 'chat') void pollChat()
      if (route.name === 'sessions') scheduleQuietRefresh()
      break
    case 'device/paired':
      toast(t('toast.paired', { host: creds?.hostName || '' }))
      if (route.name === 'sessions') scheduleQuietRefresh()
      break
    case 'device/revoked':
      if (route.name === 'security') void loadSecurity({ quiet: true })
      break
    case 'approval/pending':
      ui.pendingApprovals.push(frame)
      showApprovalModal(frame)
      break
    case 'approval/resolved':
      ui.pendingApprovals = ui.pendingApprovals.filter((a) => a.id !== frame.id)
      if (ui.approvalShown === frame.id) {
        ui.approvalShown = null
        closeModal()
      }
      break
    default:
      break
  }
}

function notifyUser(title, body) {
  toast(`${title}: ${body}`)
  if (settings.notifications && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    try {
      const notification = new Notification(title, { body, icon: '/mobile-icon.png', tag: 'aihub-mobile' })
      notification.onclick = () => window.focus()
    } catch {
      /* ignore */
    }
  }
}

async function checkPendingApprovals() {
  try {
    const result = await client.get('/approvals')
    ui.pendingApprovals = (result.approvals || []).filter((a) => a.status === 'pending')
    if (ui.pendingApprovals.length && !ui.approvalShown) showApprovalModal(ui.pendingApprovals[0])
  } catch {
    /* best effort */
  }
}

function showApprovalModal(approval) {
  if (ui.approvalShown || !client) return
  ui.approvalShown = approval.id
  openModal({
    title: `${t('chat.tool')}: ${approval.tool || 'tool'}`,
    dismissible: true,
    body: `
      <p class="sub" style="margin:0">${esc(approval.agent || 'Agent')} · ${esc(relativeTime(approval.createdAt, t))}</p>
      <pre class="code-view" style="max-height:36vh">${esc(approval.inputSummary || '')}</pre>
      <div class="callout warning">${esc(t('chat.approvalHint'))}</div>`,
    footer: `<button class="btn danger" data-approval-deny>${esc(t('security.revoke'))}</button><button class="btn success" data-approval-allow>${esc(t('common.confirm'))}</button>`,
    onMount(modal, close) {
      const respond = async (approved) => {
        try {
          await client.post('/approval/respond', { id: approval.id, approved })
          toast(approved ? t('chat.approved') : t('chat.denied'), approved ? 'success' : '')
        } catch (error) {
          toast(localizeError(error), 'error')
        } finally {
          ui.pendingApprovals = ui.pendingApprovals.filter((a) => a.id !== approval.id)
          ui.approvalShown = null
          close()
          if (ui.pendingApprovals.length) setTimeout(() => showApprovalModal(ui.pendingApprovals[0]), 150)
        }
      }
      modal.querySelector('[data-approval-allow]').addEventListener('click', () => void respond(true))
      modal.querySelector('[data-approval-deny]').addEventListener('click', () => void respond(false))
      modal.querySelector('[data-modal-close]')?.addEventListener('click', () => {
        ui.approvalShown = null
      })
    }
  })
}

function scheduleQuietRefresh() {
  if (ui.refreshTimer) return
  ui.refreshTimer = setTimeout(() => {
    ui.refreshTimer = null
    void refreshQuiet()
  }, 500)
}

async function refreshQuiet() {
  if (!client) return
  if (route.name === 'sessions') await loadSessions({ quiet: true })
  else if (route.name === 'workspaces') await loadWorkspaces({ quiet: true })
  else if (route.name === 'chat') {
    await pollChat()
    if (data.chat?.session) {
      try {
        const result = await client.get(`/session/messages?sessionId=${encodeURIComponent(data.chat.session.sessionId)}&limit=80`)
        if (data.chat) data.chat.transcript = result
        render()
      } catch {
        /* ignore */
      }
    }
  } else if (route.name === 'activity') await loadActivity({ quiet: true })
  else if (route.name === 'security') await loadSecurity({ quiet: true })
  else if (route.name === 'git') await loadGit({ quiet: true })
  else if (route.name === 'files' && route.query.get('inbox') === '1') await loadInbox({ quiet: true })
}

// ── Shell / chrome ──────────────────────────────────────────────────────

const NAV = [
  { id: 'sessions', labelKey: 'nav.sessions', icon: 'chat' },
  { id: 'workspaces', labelKey: 'nav.workspaces', icon: 'folder' },
  { id: 'files', labelKey: 'nav.files', icon: 'file' },
  { id: 'git', labelKey: 'nav.git', icon: 'branch' },
  { id: 'more', labelKey: 'nav.more', icon: 'more' }
]

function activeNav() {
  if (route.name === 'chat') return 'sessions'
  if (route.name === 'inbox' || route.name === 'files' || route.name === 'git' || route.name === 'workspaces') return route.name === 'inbox' ? 'files' : route.name
  if (route.name === 'sessions') return 'sessions'
  return 'more'
}

function sidebarHTML() {
  const nav = [
    ...NAV,
    { id: 'automations', labelKey: 'more.automations', icon: 'clock' },
    { id: 'plugins', labelKey: 'more.plugins', icon: 'puzzle' },
    { id: 'models', labelKey: 'more.models', icon: 'bot' },
    { id: 'subagents', labelKey: 'more.subagents', icon: 'layers' },
    { id: 'activity', labelKey: 'more.activity', icon: 'activity' }
  ]
  const active = activeNav()
  return `
    <aside class="sidebar">
      <div class="sidebar-brand">
        ${brandMark()}
        <div>
          <strong>${esc(t('app.name'))}</strong>
          <small>${esc(creds?.hostName || 'Orca')}</small>
        </div>
      </div>
      ${nav
        .map(
          (item) => `<button class="nav-item ${active === item.id ? 'active' : ''}" data-nav="${item.id}">
            ${icon(item.icon)}<span>${esc(t(item.labelKey))}</span>
            ${item.id === 'sessions' && (data.sessions?.sessions || []).some((s) => s.state === 'blocked' || s.state === 'waiting') ? `<span class="nav-badge alert">!</span>` : ''}
          </button>`
        )
        .join('')}
      <div class="sidebar-spacer"></div>
      <button class="nav-item ${active === 'settings' ? 'active' : ''}" data-nav="settings">${icon('settings')}<span>${esc(t('settings.title'))}</span></button>
      <div class="sidebar-connection">
        <strong><span class="conn-pill connecting" data-conn-pill><span class="dot"></span>${esc(t('common.connecting'))}</span></strong>
        <span class="mono truncate" title="${esc(creds?.baseUrl || '')}">${esc(creds?.baseUrl || '')}</span>
        <span>${esc(t('settings.instance'))}: ${esc(creds?.instanceId || '—')}</span>
      </div>
    </aside>`
}

function bottomNavHTML() {
  const active = activeNav()
  return `<nav class="bottom-nav" aria-label="Main navigation">
    ${NAV.map(
      (item) => `<button class="${active === item.id ? 'active' : ''}" data-nav="${item.id}">
        ${icon(item.icon)}<span>${esc(t(item.labelKey))}</span>
      </button>`
    ).join('')}
  </nav>`
}

function pageTitle() {
  switch (route.name) {
    case 'chat':
      return data.chat?.session?.title || t('nav.sessions')
    case 'sessions':
      return t('sessions.title')
    case 'workspaces':
      return t('workspaces.title')
    case 'files':
      return route.query.get('inbox') === '1' ? t('files.inboxTitle') : t('files.title')
    case 'git':
      return t('git.title')
    case 'automations':
      return t('automations.title')
    case 'plugins':
      return t('plugins.title')
    case 'models':
      return t('models.title')
    case 'subagents':
      return t('subagents.title')
    case 'extensions':
      return t('extensions.title')
    case 'activity':
      return t('activity.title')
    case 'security':
      return t('security.title')
    case 'settings':
      return t('settings.title')
    case 'about':
      return t('about.title')
    case 'more':
      return t('more.title')
    default:
      return t('app.name')
  }
}

function canGoBack() {
  return ['chat', 'automations', 'plugins', 'models', 'subagents', 'extensions', 'activity', 'security', 'settings', 'about'].includes(route.name)
}

function backTarget() {
  if (route.name === 'chat') return 'sessions'
  if (['automations', 'plugins', 'models', 'subagents', 'extensions', 'activity', 'security', 'settings', 'about'].includes(route.name)) return 'more'
  return 'sessions'
}

function shellHTML(content) {
  return `
    <div class="shell">
      ${sidebarHTML()}
      <div class="main">
        <header class="topbar">
          ${
            canGoBack()
              ? `<button class="icon-btn" data-nav="${backTarget()}" aria-label="${esc(t('common.back'))}">${icon('back')}</button>`
              : `<div class="topbar-logo topbar-mobile-logo">${brandMark()}</div>`
          }
          <div class="topbar-title"><h1>${esc(pageTitle())}</h1></div>
          <span class="conn-pill connecting" data-conn-pill><span class="dot"></span>${esc(t('common.connecting'))}</span>
          <button class="icon-btn" data-action="refresh" aria-label="${esc(t('common.refresh'))}">${icon('refresh')}</button>
        </header>
        <div id="offline-banner" class="offline-banner hidden"></div>
        ${content}
      </div>
      ${bottomNavHTML()}
    </div>`
}

function loadingBlock(label = t('common.loading')) {
  return `<div class="loading-block"><span class="spinner"></span><span>${esc(label)}</span></div>`
}

function errorBlock(message, retry = true) {
  return `<div class="error-state">
    <strong>${esc(t('common.error'))}</strong>
    <span>${esc(message || '')}</span>
    ${retry ? `<div><button class="btn sm" data-action="retry-route">${esc(t('common.retry'))}</button></div>` : ''}
  </div>`
}

function emptyBlock(iconName, title, description = '', action = '') {
  return `<div class="empty-state">
    <div class="big-icon">${icon(iconName)}</div>
    <strong>${esc(title)}</strong>
    ${description ? `<span>${esc(description)}</span>` : ''}
    ${action}
  </div>`
}

function statePill(state) {
  const meta = stateMeta(state)
  return pill(t(meta.labelKey), meta.tone)
}

function formatTime(ms) {
  return relativeTime(ms, t)
}

function pageHead(title, subtitle = '', actions = '') {
  return `<div class="page-head">
    <div><h2>${esc(title)}</h2>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div>
    ${actions ? `<div class="page-actions">${actions}</div>` : ''}
  </div>`
}

function render() {
  if (!client || !creds) return
  applyAppearance()
  const active = document.activeElement
  const activeId = active?.id || null
  const selStart = active && typeof active.selectionStart === 'number' ? active.selectionStart : null
  const selEnd = active && typeof active.selectionEnd === 'number' ? active.selectionEnd : null
  const messagesEl = document.querySelector('.messages')
  const nearBottom = messagesEl ? messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 160 : true
  const prevScroll = messagesEl ? messagesEl.scrollTop : 0
  appRoot.innerHTML = shellHTML(renderRoute())
  updateConnUI()
  afterRender({ activeId, selStart, selEnd, messagesEl: Boolean(messagesEl), nearBottom, prevScroll })
}

function afterRender({ activeId, selStart, selEnd, messagesEl, nearBottom, prevScroll }) {
  if (activeId) {
    const el = document.getElementById(activeId)
    if (el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) && !el.disabled) {
      el.focus({ preventScroll: true })
      if (typeof selStart === 'number' && typeof el.setSelectionRange === 'function' && el.type !== 'checkbox' && el.type !== 'radio') {
        try {
          el.setSelectionRange(selStart, selEnd ?? selStart)
        } catch {
          /* ignore */
        }
      }
    }
  }
  const composer = document.getElementById('composer-input')
  if (composer) {
    autoGrowComposer(composer)
    if (ui.composer && composer.value !== ui.composer) composer.value = ui.composer
  }
  const msgEl = document.querySelector('.messages')
  if (msgEl) {
    msgEl.addEventListener('scroll', () => {
      const atBottom = msgEl.scrollHeight - msgEl.scrollTop - msgEl.clientHeight < 160
      ui.chatAutoScroll = atBottom
    })
    if (route.name === 'chat' && messagesEl) {
      if (nearBottom || ui.chatAutoScroll) {
        msgEl.scrollTop = msgEl.scrollHeight
        ui.chatAutoScroll = true
      } else {
        msgEl.scrollTop = prevScroll
      }
    } else {
      msgEl.scrollTop = msgEl.scrollHeight
    }
  }
}

function currentRouteRenderKey() {
  if (route.name === 'files') return `files:${route.query.get('ws') || ''}:${route.query.get('path') || ''}:${route.query.get('inbox') || ''}`
  if (route.name === 'git') return `git:${route.query.get('ws') || ''}`
  if (route.name === 'chat') return `chat:${route.extra}`
  return route.name
}

function hasRouteData() {
  if (loading.route && ui.loadedKey !== currentRouteRenderKey()) return false
  switch (route.name) {
    case 'chat':
      return Boolean(data.chat)
    case 'sessions':
      return data.sessions !== null
    case 'workspaces':
      return data.workspaces !== null
    case 'files':
      return route.query.get('inbox') === '1' ? data.inbox !== null : data.files !== null || data.workspaces !== null
    case 'git':
      return data.git !== null
    case 'automations':
      return data.automations !== null
    case 'plugins':
      return data.plugins !== null
    case 'models':
      return data.models !== null
    case 'subagents':
      return data.subagents !== null
    case 'extensions':
      return data.extensions !== null
    case 'activity':
      return data.activity !== null
    case 'security':
      return data.security !== null
    default:
      return true
  }
}

function renderRoute() {
  if (routeError) return `<main class="page">${errorBlock(routeError)}</main>`
  if (loading.route && !hasRouteData()) {
    return `<main class="page">${pageHead(pageTitle())}${loadingBlock()}</main>`
  }
  switch (route.name) {
    case 'chat':
      return renderChat()
    case 'sessions':
      return renderSessions()
    case 'workspaces':
      return renderWorkspaces()
    case 'files':
      return route.query.get('inbox') === '1' ? renderInbox() : renderFiles()
    case 'git':
      return renderGit()
    case 'automations':
      return renderAutomations()
    case 'plugins':
      return renderPlugins()
    case 'models':
      return renderModels()
    case 'subagents':
      return renderSubagents()
    case 'extensions':
      return renderExtensions()
    case 'activity':
      return renderActivity()
    case 'security':
      return renderSecurity()
    case 'settings':
      return renderSettings()
    case 'about':
      return renderAbout()
    case 'more':
    default:
      return renderMore()
  }
}

// ── Sessions ────────────────────────────────────────────────────────────

function renderSessions() {
  const all = data.sessions?.sessions || []
  const query = ui.sessionsQuery.trim().toLowerCase()
  const counts = {
    all: all.length,
    needs: all.filter((s) => s.state === 'blocked' || s.state === 'waiting').length,
    working: all.filter((s) => s.state === 'working').length,
    done: all.filter((s) => s.state === 'done').length
  }
  const sessions = all.filter((session) => {
    if (ui.sessionsFilter === 'needs' && !['blocked', 'waiting'].includes(session.state)) return false
    if (ui.sessionsFilter === 'working' && session.state !== 'working') return false
    if (ui.sessionsFilter === 'done' && session.state !== 'done') return false
    if (!query) return true
    return `${session.title || ''}\n${session.workspaceName || ''}\n${session.agent || ''}\n${session.lastAssistantMessage || ''}`
      .toLowerCase()
      .includes(query)
  })
  const chips = [
    { id: 'all', label: t('common.all'), n: counts.all },
    { id: 'needs', label: t('sessions.needsYou'), n: counts.needs },
    { id: 'working', label: t('sessions.working'), n: counts.working },
    { id: 'done', label: t('sessions.done'), n: counts.done }
  ]
  return `<main class="page">
    ${pageHead(
      t('sessions.title'),
      `${countText('sessions.countOne', 'sessions.countMany', counts.all)}${counts.working ? t('sessions.workingSuffix', { n: counts.working }) : ''}`,
      `<button class="btn primary" data-action="new-session">${icon('plus')}${esc(t('sessions.new'))}</button>`
    )}
    <div class="search-box">${icon('search')}<input id="sessions-search" type="search" value="${esc(ui.sessionsQuery)}" placeholder="${esc(t('sessions.searchPlaceholder'))}" autocomplete="off" data-input="sessions-query" /></div>
    <div class="chips">
      ${chips
        .map(
          (chip) => `<button class="chip ${ui.sessionsFilter === chip.id ? 'active' : ''}" data-action="sessions-filter" data-filter="${chip.id}">${esc(chip.label)}<span class="n">${chip.n}</span></button>`
        )
        .join('')}
    </div>
    ${
      sessions.length
        ? `<div class="session-list">
            ${sessions
              .map((session) => {
                const meta = stateMeta(session.state)
                return `<button class="session-card" data-action="open-session" data-id="${esc(session.sessionId || session.id)}">
                  <div class="session-icon ${session.kind === 'terminal' ? 'terminal' : ''}">${icon(session.kind === 'terminal' ? 'terminal' : 'bot')}</div>
                  <div class="session-main">
                    <div class="session-top">
                      <span class="state-dot ${meta.dot}"></span>
                      <span class="session-title">${esc(session.title || t('sessions.untitled'))}</span>
                      ${pill(t(meta.labelKey), meta.tone)}
                    </div>
                    <div class="session-meta">
                      <span>${esc(session.agent || 'agent')}</span>
                      ${session.workspaceName ? `<span>· ${esc(session.workspaceName)}</span>` : ''}
                      ${session.workspaceBranch ? `<span class="tag">${esc(session.workspaceBranch)}</span>` : ''}
                      <span>· ${esc(formatTime(session.updatedAt))}</span>
                    </div>
                    ${session.lastAssistantMessage ? `<div class="session-snippet">${esc(session.lastAssistantMessage)}</div>` : ''}
                  </div>
                </button>`
              })
              .join('')}
          </div>`
        : all.length
          ? emptyBlock('search', t('sessions.searchEmpty'))
          : emptyBlock(
              'chat',
              t('sessions.empty'),
              t('sessions.emptyHint'),
              `<button class="btn primary" data-action="new-session">${icon('plus')}${esc(t('sessions.new'))}</button>`
            )
    }
  </main>`
}

async function loadSessions({ quiet = false } = {}) {
  if (!client) return
  try {
    const result = await client.get('/sessions')
    markOnline()
    data.sessions = result
    if (!quiet) ui.loadedKey = currentRouteRenderKey()
    if (route.name === 'sessions' || quiet) render()
  } catch (error) {
    handleLoadError(error)
  }
}

function openSession(sessionId) {
  ui.composer = ''
  ui.attach = null
  ui.chatAutoScroll = true
  navigate('chat', {}, sessionId)
}

async function openNewSessionModal(workspacePreset = '') {
  if (!client) return
  let workspaces = data.workspaces?.workspaces
  if (!workspaces) {
    try {
      const result = await client.get('/workspaces')
      data.workspaces = result
      workspaces = result.workspaces
    } catch (error) {
      toast(localizeError(error), 'error')
      return
    }
  }
  const selected = workspacePreset || ui.lastWorkspace || workspaces[0]?.id || ''
  openModal({
    title: t('sessions.newTitle'),
    body: `
      <div class="field">
        <label for="new-session-workspace">${esc(t('sessions.workspace'))}</label>
        <select id="new-session-workspace" class="select">
          ${workspaces.length ? workspaces.map((w) => `<option value="${esc(w.id)}" ${w.id === selected ? 'selected' : ''}>${esc(w.name)}${w.branch ? ` · ${esc(w.branch)}` : ''}</option>`).join('') : `<option value="">${esc(t('workspaces.empty'))}</option>`}
        </select>
      </div>
      <div class="field">
        <label for="new-session-agent">${esc(t('sessions.agent'))}</label>
        <select id="new-session-agent" class="select">
          ${COMMON_AGENTS.map((agent) => `<option value="${esc(agent)}" ${agent === 'codex' ? 'selected' : ''}>${esc(agent)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label for="new-session-prompt">${esc(t('sessions.prompt'))} <span class="muted">(${esc(t('common.optional'))})</span></label>
        <textarea id="new-session-prompt" class="textarea" rows="4" placeholder="${esc(t('sessions.promptPlaceholder'))}"></textarea>
      </div>`,
    footer: `<button class="btn ghost" data-modal-close>${esc(t('common.cancel'))}</button><button class="btn primary" id="new-session-create">${esc(t('sessions.create'))}</button>`,
    onMount(modal, close) {
      const button = modal.querySelector('#new-session-create')
      button.addEventListener('click', async () => {
        const workspaceId = modal.querySelector('#new-session-workspace').value
        const agent = modal.querySelector('#new-session-agent').value
        const prompt = modal.querySelector('#new-session-prompt').value.trim()
        if (!workspaceId) {
          toast(t('files.noWorkspace'), 'error')
          return
        }
        button.disabled = true
        button.innerHTML = `<span class="spinner"></span>${esc(t('sessions.creating'))}`
        try {
          await client.post('/session/new', { workspaceId, agent, ...(prompt ? { prompt } : {}) })
          markOnline()
          ui.lastWorkspace = workspaceId
          close()
          toast(t('sessions.create'), 'success')
          navigate('sessions')
          setTimeout(() => void loadSessions({ quiet: true }), 900)
        } catch (error) {
          toast(localizeError(error), 'error')
          button.disabled = false
          button.textContent = t('sessions.create')
        }
      })
    }
  })
}

// ── Chat ────────────────────────────────────────────────────────────────

function renderChat() {
  const chat = data.chat
  if (!chat) return `<main class="page">${loadingBlock()}</main>`
  const session = chat.session || {}
  const transcript = chat.transcript || { entries: [], state: session.state, agent: session.agent, kind: session.kind }
  const entries = transcript.entries || []
  const state = transcript.state || session.state || 'unknown'
  const meta = stateMeta(state)
  const sessionId = route.extra
  const pending = (ui.pendingMessages?.[sessionId] || []).filter((m) => m.local)
  const queued = ui.offlineQueue.filter((m) => m.sessionId === sessionId)
  const working = state === 'working'
  const canStop = working || state === 'blocked' || state === 'waiting'
  const items = []
  entries.forEach((entry, index) => {
    if (entry.kind === 'message') {
      const role = entry.role === 'user' ? 'user' : entry.role === 'system' ? 'system' : 'assistant'
      if (role === 'system') {
        items.push(`<div class="msg assistant"><div class="msg-bubble"><div class="md">${renderMarkdown(entry.text || '')}</div></div></div>`)
        return
      }
      items.push(`<div class="msg ${role}">
        <div class="msg-role">${esc(role === 'user' ? t('chat.roleYou') : session.agent || 'agent')}</div>
        <div class="msg-bubble"><div class="md">${role === 'user' ? esc(entry.text || '').replace(/\n/g, '<br/>') : renderMarkdown(entry.text || '')}</div></div>
      </div>`)
    } else if (entry.kind === 'tool') {
      items.push(`<div class="msg-tool">${icon('terminal')}<span>${esc(entry.name || 'tool')}</span><span class="tool-state ${esc(entry.state || '')}">${esc(entry.state || t('chat.toolStateUnknown'))}</span></div>`)
    } else if (entry && entry.raw) {
      const text = typeof entry.raw === 'string' ? entry.raw : JSON.stringify(entry.raw)
      items.push(`<div class="msg-tool"><span>${esc(text.slice(0, 400))}</span></div>`)
    }
  })
  for (const item of pending) {
    items.push(`<div class="msg user pending"><div class="msg-role">${esc(t('chat.roleYou'))} · ${esc(t('chat.send'))}</div><div class="msg-bubble"><div class="md">${esc(item.text).replace(/\n/g, '<br/>')}</div></div></div>`)
  }
  for (const item of queued) {
    items.push(`<div class="msg user pending"><div class="msg-role">${esc(t('chat.roleYou'))} · ${esc(t('common.offline'))}</div><div class="msg-bubble"><div class="md">${esc(item.text).replace(/\n/g, '<br/>')}</div></div></div>`)
  }
  return `<main class="page chat-page">
    <div class="chat-shell">
      <div class="chat-head">
        <button class="icon-btn" data-nav="sessions" aria-label="${esc(t('chat.back'))}">${icon('back')}</button>
        <div class="chat-head-title">
          <strong>${esc(session.title || t('sessions.title'))}</strong>
          <small>
            <span class="state-dot ${meta.dot}"></span>
            <span>${esc(t(meta.labelKey))}</span>
            <span>· ${esc(session.agent || transcript.agent || 'agent')}</span>
            ${session.workspaceName ? `<span>· ${esc(session.workspaceName)}</span>` : ''}
            ${session.workspaceBranch ? `<span class="tag">${esc(session.workspaceBranch)}</span>` : ''}
          </small>
        </div>
        ${canStop ? `<button class="icon-btn" data-action="chat-stop" title="${esc(t('chat.stop'))}" aria-label="${esc(t('chat.stop'))}">${icon('stop')}</button>` : ''}
        <button class="icon-btn" data-action="chat-rename" title="${esc(t('chat.rename'))}" aria-label="${esc(t('chat.rename'))}">${icon('edit')}</button>
        <button class="icon-btn" data-action="chat-refresh" title="${esc(t('common.refresh'))}" aria-label="${esc(t('common.refresh'))}">${icon('refresh')}</button>
      </div>
      <div class="messages" id="messages">
        ${items.length ? items.join('') : emptyBlock('chat', t('chat.emptyTitle'), t('chat.emptyHint'))}
        ${working ? `<div class="typing-row"><span class="spinner"></span><span>${esc(t('chat.thinking'))}</span></div>` : ''}
      </div>
      <form id="composer-form" class="composer-wrap" autocomplete="off">
        ${
          ui.attach
            ? `<div class="attach-chip">${icon('clip')}<span class="truncate">${esc(t('chat.attached', { name: ui.attach.name }))}</span><button type="button" class="icon-btn" style="width:26px;height:26px" data-action="remove-attachment" aria-label="${esc(t('common.delete'))}">${icon('close')}</button></div>`
            : ''
        }
        ${ui.attachUploading ? `<div class="attach-chip"><span class="spinner" style="width:13px;height:13px"></span>${esc(t('chat.uploading'))}</div>` : ''}
        <div class="composer">
          <textarea id="composer-input" rows="1" placeholder="${esc(t('chat.inputPlaceholder'))}" enterkeyhint="send">${esc(ui.composer)}</textarea>
          <button type="submit" class="send-btn" id="send-button" aria-label="${esc(t('chat.send'))}" ${!ui.composer.trim() && !ui.attach ? 'disabled' : ''}>${icon('send')}</button>
        </div>
        <div class="composer-tools">
          <div class="composer-left">
            <button type="button" class="icon-btn" data-action="attach-file" title="${esc(t('chat.attach'))}" aria-label="${esc(t('chat.attach'))}">${icon('clip')}</button>
            <button type="button" class="icon-btn ${ui.voiceActive ? 'recording' : ''}" id="voice-btn" data-action="voice-toggle" title="${esc(t('chat.voice'))}" aria-label="${esc(t('chat.voice'))}">${icon('mic')}</button>
            <input type="file" id="chat-attach-input" class="hidden" />
          </div>
          <div class="composer-right">
            <div class="mode-toggle" title="${esc(ui.steer ? t('chat.steerHint') : t('chat.queueHint'))}">
              <button type="button" class="${!ui.steer ? 'active' : ''}" data-action="steer-mode" data-mode="queue">${esc(t('chat.queue'))}</button>
              <button type="button" class="${ui.steer ? 'active' : ''}" data-action="steer-mode" data-mode="steer">${esc(t('chat.steer'))}</button>
            </div>
          </div>
        </div>
      </form>
    </div>
  </main>`
}

function autoGrowComposer(el) {
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(140, Math.max(24, el.scrollHeight))}px`
}

function updateSendButtonState() {
  const button = document.getElementById('send-button')
  if (button) button.disabled = (!ui.composer.trim() && !ui.attach) || Boolean(ui.attachUploading)
}

async function loadChat() {
  if (!client) return
  const sessionId = route.extra
  try {
    const result = await client.get(`/session?sessionId=${encodeURIComponent(sessionId)}&limit=80`)
    markOnline()
    data.chat = { session: result.session || { sessionId, title: t('sessions.title') }, transcript: result.transcript }
    ui.loadedKey = currentRouteRenderKey()
    ui.chatAutoScroll = true
    render()
  } catch (error) {
    handleLoadError(error)
  }
}

let chatPollBusy = false
async function pollChat() {
  if (!client || route.name !== 'chat' || chatPollBusy) return
  const sessionId = route.extra
  chatPollBusy = true
  try {
    const result = await client.get(`/session/messages?sessionId=${encodeURIComponent(sessionId)}&limit=80`)
    markOnline()
    if (!data.chat) return
    data.chat.transcript = result
    if (data.chat.session) {
      data.chat.session.state = result.state
      if (result.kind) data.chat.session.kind = result.kind
      if (result.agent) data.chat.session.agent = result.agent
    }
    if (route.name === 'chat' && route.extra === sessionId) render()
  } catch (error) {
    if (error.code !== 'device-revoked' && error.code !== 'device-expired' && error.code !== 'unauthorized') {
      if (error.code === 'network_error') markOffline(error)
    }
  } finally {
    chatPollBusy = false
  }
}

async function sendChat() {
  if (!client || route.name !== 'chat') return
  if (ui.attachUploading) {
    toast(t('chat.uploading'), 'error')
    return
  }
  const sessionId = route.extra
  const raw = ui.composer.trim()
  if (!raw && !ui.attach) return
  const attachmentText = ui.attach ? `\n\n[attachment: ${ui.attach.path}]` : ''
  const text = `${raw}${attachmentText}`.trim()
  ui.composer = ''
  ui.attach = null
  ui.chatAutoScroll = true
  ui.pendingMessages ||= {}
  const pendingItem = { local: true, text, at: Date.now() }
  ui.pendingMessages[sessionId] = [...(ui.pendingMessages[sessionId] || []), pendingItem]
  render()
  try {
    await client.post('/session/send', { sessionId, text, steer: ui.steer })
    markOnline()
    ui.pendingMessages[sessionId] = (ui.pendingMessages[sessionId] || []).filter((m) => m !== pendingItem)
    render()
    setTimeout(() => void pollChat(), 250)
    setTimeout(() => void pollChat(), 1100)
  } catch (error) {
    ui.pendingMessages[sessionId] = (ui.pendingMessages[sessionId] || []).filter((m) => m !== pendingItem)
    if (error.code === 'network_error' || error.name === 'TypeError') {
      ui.offlineQueue.push({ id: `${Date.now()}-${Math.random()}`, sessionId, text, steer: ui.steer, at: Date.now() })
      saveQueue()
      markOffline(error)
      toast(t('chat.offlineQueued'))
      render()
    } else {
      ui.composer = text.replace(attachmentText, '')
      toast(localizeError(error), 'error')
      render()
    }
  }
}

async function flushOfflineQueue() {
  if (!client || !ui.offlineQueue.length) return
  let sent = 0
  while (ui.offlineQueue.length) {
    const item = ui.offlineQueue[0]
    try {
      await client.post('/session/send', { sessionId: item.sessionId, text: item.text, steer: item.steer })
      ui.offlineQueue.shift()
      saveQueue()
      sent += 1
      markOnline()
    } catch (error) {
      if (error.code === 'network_error') {
        markOffline(error)
        break
      }
      ui.offlineQueue.shift()
      saveQueue()
      toast(localizeError(error), 'error')
    }
  }
  if (sent) {
    toast(t('toast.offlineFlushed'), 'success')
    if (route.name === 'chat') void pollChat()
  }
}

async function renameChat() {
  if (!data.chat?.session) return
  const current = data.chat.session.title || ''
  const name = await promptDialog({
    title: t('chat.renameTitle'),
    label: t('chat.rename'),
    value: current,
    placeholder: t('chat.renamePlaceholder')
  })
  if (!name || name.trim() === current.trim()) return
  try {
    await client.post('/session/rename', { sessionId: route.extra, name: name.trim() })
    data.chat.session.title = name.trim()
    toast(t('toast.saved'), 'success')
    render()
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

async function stopChat() {
  if (!route.extra) return
  if (!(await confirmDialog({ title: t('chat.stop'), message: t('chat.stopConfirm'), confirmText: t('chat.stop'), danger: true }))) return
  try {
    await client.post('/session/stop', { sessionId: route.extra })
    toast(t('chat.stop'), 'success')
    await pollChat()
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

async function uploadChatAttachment(file) {
  if (!client || !file) return
  const workspaceId = data.chat?.session?.workspaceId
  if (!workspaceId) {
    toast(t('chat.noLocalWorkspace'), 'error')
    return
  }
  ui.attachUploading = true
  render()
  try {
    await client.post('/file/create', { workspaceId, path: '.orca-mobile-uploads', directory: true }).catch(() => {})
    const result = await client.uploadFile(file, {
      workspaceId,
      dir: '.orca-mobile-uploads',
      kind: 'chat-attachment'
    })
    markOnline()
    const uploaded = result.destination === 'workspace' ? result : result.file
    ui.attach = { name: uploaded.name || file.name, path: uploaded.path || uploaded.name }
    toast(t('chat.attached', { name: ui.attach.name }), 'success')
  } catch (error) {
    toast(localizeError(error), 'error')
  } finally {
    ui.attachUploading = false
    render()
  }
}

function toggleVoice() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition
  if (!SpeechRecognition) {
    toast(t('chat.voiceUnsupported'), 'error')
    return
  }
  if (ui.voiceActive && ui.recognition) {
    ui.recognition.stop()
    return
  }
  try {
    const recognition = new SpeechRecognition()
    recognition.lang = settings.voiceLang || 'zh-CN'
    recognition.continuous = true
    recognition.interimResults = true
    let base = ui.composer
    recognition.onresult = (event) => {
      let interim = ''
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]
        if (result.isFinal) {
          base += result[0].transcript
        } else {
          interim += result[0].transcript
        }
      }
      ui.composer = `${base}${interim}`
      const input = document.getElementById('composer-input')
      if (input) {
        input.value = ui.composer
        autoGrowComposer(input)
      }
      updateSendButtonState()
    }
    recognition.onerror = (event) => {
      if (event.error && event.error !== 'aborted' && event.error !== 'no-speech') {
        toast(
          event.error === 'not-allowed'
            ? t('chat.voiceDenied')
            : t('chat.voiceError', { error: event.error }),
          'error'
        )
      }
    }
    recognition.onend = () => {
      ui.voiceActive = false
      ui.recognition = null
      const btn = document.getElementById('voice-btn')
      if (btn) {
        btn.classList.remove('recording')
        btn.title = t('chat.voice')
      }
    }
    recognition.start()
    ui.voiceActive = true
    ui.recognition = recognition
    const btn = document.getElementById('voice-btn')
    if (btn) {
      btn.classList.add('recording')
      btn.title = t('chat.voiceListening')
    }
    toast(t('chat.voiceListening'))
  } catch (error) {
    toast(localizeError(error, 'chat.voiceUnsupported'), 'error')
  }
}

// ── Workspaces ──────────────────────────────────────────────────────────

function renderWorkspaces() {
  const all = data.workspaces?.workspaces || []
  const query = ui.wsQuery.trim().toLowerCase()
  const workspaces = all.filter((w) =>
    !query
      ? true
      : `${w.name || ''}\n${w.branch || ''}\n${w.path || ''}\n${w.project || ''}`.toLowerCase().includes(query)
  )
  return `<main class="page">
    ${pageHead(
      t('workspaces.title'),
      countText('workspaces.countOne', 'workspaces.countMany', all.length),
      `<button class="btn primary" data-action="new-workspace">${icon('plus')}${esc(t('workspaces.new'))}</button>`
    )}
    <div class="search-box">${icon('search')}<input id="ws-search" type="search" value="${esc(ui.wsQuery)}" placeholder="${esc(t('workspaces.searchPlaceholder'))}" autocomplete="off" data-input="ws-query" /></div>
    ${
      workspaces.length
        ? `<div class="stack">${workspaces
            .map(
              (ws) => `<div class="workspace-card">
                <div class="workspace-card-top">
                  <div class="workspace-icon">${icon(ws.kind === 'folder' ? 'folder' : 'layers')}</div>
                  <div class="grow">
                    <div class="row wrap" style="gap:6px">
                      <strong style="font-size:14.5px">${esc(ws.name)}</strong>
                      ${ws.branch ? `<span class="tag">${esc(ws.branch)}</span>` : ''}
                      ${ws.unread ? pill(t('workspaces.unread'), 'accent') : ''}
                      ${ws.state ? pill(ws.state, ws.state === 'done' ? 'success' : ws.state === 'permission' ? 'warning' : 'accent') : ''}
                    </div>
                    <div class="workspace-meta">
                      ${ws.project ? `<span>${esc(ws.project)}</span>` : ''}
                      ${ws.hostId && ws.hostId !== 'local' ? `<span>${esc(ws.hostId)}</span>` : ''}
                      ${ws.terminalCount ? `<span>${esc(t('workspaces.terminalCount', { n: ws.terminalCount }))}</span>` : ''}
                      ${ws.lastActivityAt ? `<span>${esc(formatTime(ws.lastActivityAt))}</span>` : ''}
                    </div>
                    <div class="path" style="margin-top:4px">${esc(ws.path)}</div>
                  </div>
                </div>
                <div class="row wrap" style="gap:6px">
                  <button class="btn sm" data-action="workspace-session" data-id="${esc(ws.id)}">${icon('plus')}${esc(t('workspaces.session'))}</button>
                  <button class="btn sm soft" data-action="workspace-open" data-id="${esc(ws.id)}">${icon('eye')}${esc(t('workspaces.open'))}</button>
                  <button class="btn sm ghost" data-action="workspace-rename" data-id="${esc(ws.id)}" data-name="${esc(ws.name)}">${icon('edit')}${esc(t('workspaces.rename'))}</button>
                  ${ws.kind !== 'folder' ? `<button class="btn sm danger" data-action="workspace-delete" data-id="${esc(ws.id)}" data-name="${esc(ws.name)}">${icon('trash')}</button>` : ''}
                </div>
              </div>`
            )
            .join('')}</div>`
        : all.length
          ? emptyBlock('search', t('sessions.searchEmpty'))
          : emptyBlock('folder', t('workspaces.empty'), '', `<button class="btn primary" data-action="new-workspace">${icon('plus')}${esc(t('workspaces.new'))}</button>`)
    }
  </main>`
}

async function ensureWorkspaces(force = false) {
  if (!force && data.workspaces?.workspaces) return data.workspaces.workspaces
  const result = await client.get('/workspaces')
  markOnline()
  data.workspaces = result
  return result.workspaces || []
}

async function loadWorkspaces({ quiet = false } = {}) {
  if (!client) return
  try {
    await ensureWorkspaces(true)
    if (!quiet) ui.loadedKey = currentRouteRenderKey()
    if (route.name === 'workspaces' || quiet) render()
  } catch (error) {
    handleLoadError(error)
  }
}

async function openNewWorkspaceModal() {
  if (!client) return
  let projects = data.projects?.projects
  if (!projects) {
    try {
      const result = await client.get('/projects')
      data.projects = result
      projects = result.projects
    } catch (error) {
      toast(localizeError(error), 'error')
      return
    }
  }
  openModal({
    title: t('workspaces.newTitle'),
    body: `
      ${
        projects.length
          ? `<div class="field"><label for="new-ws-project">${esc(t('workspaces.project'))}</label>
              <select id="new-ws-project" class="select">${projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}${p.kind ? ` · ${esc(p.kind)}` : ''}</option>`).join('')}</select></div>`
          : `<div class="callout warning">${esc(t('workspaces.noProjects'))}</div>`
      }
      <div class="field"><label for="new-ws-name">${esc(t('workspaces.name'))}</label>
        <input id="new-ws-name" class="input" placeholder="${esc(t('workspaces.namePlaceholder'))}" autocomplete="off" /></div>
      <div class="field"><label for="new-ws-base">${esc(t('workspaces.baseBranch'))} <span class="muted">(${esc(t('common.optional'))})</span></label>
        <input id="new-ws-base" class="input" placeholder="${esc(t('workspaces.baseBranchPlaceholder'))}" autocomplete="off" /></div>`,
    footer: `<button class="btn ghost" data-modal-close>${esc(t('common.cancel'))}</button><button class="btn primary" id="new-ws-create" ${projects.length ? '' : 'disabled'}>${esc(t('common.create'))}</button>`,
    onMount(modal, close) {
      const button = modal.querySelector('#new-ws-create')
      button?.addEventListener('click', async () => {
        const projectId = modal.querySelector('#new-ws-project')?.value
        const name = modal.querySelector('#new-ws-name').value.trim()
        const baseBranch = modal.querySelector('#new-ws-base').value.trim()
        if (!projectId) return
        button.disabled = true
        button.innerHTML = `<span class="spinner"></span>${esc(t('workspaces.creating'))}`
        try {
          await client.post('/workspace/create', {
            projectId,
            ...(name ? { name } : {}),
            ...(baseBranch ? { baseBranch } : {})
          })
          markOnline()
          close()
          toast(t('workspaces.created'), 'success')
          await loadWorkspaces()
        } catch (error) {
          toast(localizeError(error), 'error')
          button.disabled = false
          button.textContent = t('common.create')
        }
      })
    }
  })
}

async function renameWorkspaceById(id, currentName) {
  const name = await promptDialog({
    title: t('workspaces.renameTitle'),
    label: t('workspaces.name'),
    value: currentName || '',
    placeholder: t('workspaces.namePlaceholder')
  })
  if (!name || !name.trim() || name.trim() === (currentName || '').trim()) return
  try {
    await client.post('/workspace/rename', { workspaceId: id, name: name.trim() })
    toast(t('toast.saved'), 'success')
    await loadWorkspaces({ quiet: true })
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

async function deleteWorkspaceById(id, name) {
  if (!(await confirmDialog({ title: t('workspaces.delete'), message: t('workspaces.deleteConfirm', { name }), confirmText: t('workspaces.delete'), danger: true }))) return
  try {
    await client.post('/workspace/delete', { workspaceId: id })
    toast(t('workspaces.deleted'), 'success')
    await loadWorkspaces({ quiet: true })
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

// ── Files & inbox ───────────────────────────────────────────────────────

function workspaceOptions(selected) {
  const workspaces = data.workspaces?.workspaces || []
  return workspaces.map((w) => `<option value="${esc(w.id)}" ${w.id === selected ? 'selected' : ''}>${esc(w.name)}${w.branch ? ` · ${esc(w.branch)}` : ''}</option>`).join('')
}

function renderFiles() {
  const workspaces = data.workspaces?.workspaces || []
  if (!workspaces.length) {
    return `<main class="page">
      ${pageHead(t('files.title'), t('files.noWorkspace'), `<button class="btn" data-action="files-inbox">${icon('inbox')}${esc(t('files.inbox'))}</button>`)}
      ${emptyBlock('folder', t('files.noWorkspace'), '', `<button class="btn primary" data-action="new-workspace">${icon('plus')}${esc(t('workspaces.new'))}</button>`)}
    </main>`
  }
  const currentWs = route.query.get('ws') || workspaces[0]?.id || ''
  const workspace = workspaces.find((w) => w.id === currentWs) || workspaces[0]
  if (ui.fileView) return renderFileViewer(workspace)
  const files = data.files && data.files.workspaceId === currentWs ? data.files : null
  if (!files) return `<main class="page">${pageHead(t('files.title'))}${loadingBlock()}</main>`
  const currentPath = files.path || ''
  const segments = currentPath ? currentPath.split('/') : []
  const crumbs = [];
  segments.forEach((segment, index) => {
    crumbs.push({ name: segment, path: segments.slice(0, index + 1).join('/') })
  })
  return `<main class="page">
    ${pageHead(
      t('files.title'),
      `${workspace?.name || ''}${currentPath ? ` / ${currentPath}` : ''}`,
      `<button class="btn sm" data-action="file-upload-click">${icon('upload')}${esc(t('files.upload'))}</button>
       <button class="btn sm soft" data-action="file-new">${icon('plus')}${esc(t('files.newFile'))}</button>
       <button class="btn sm soft" data-action="file-new-folder">${icon('folder')}${esc(t('files.newFolder'))}</button>
       <button class="btn sm ghost" data-action="files-inbox">${icon('inbox')}${esc(t('files.inbox'))}</button>`
    )}
    <div class="row wrap">
      <select id="files-workspace" class="select" style="max-width:280px" data-change="files-workspace" aria-label="${esc(t('files.workspace'))}">${workspaceOptions(currentWs)}</select>
      <button class="btn sm ghost" data-action="file-refresh">${icon('refresh')}${esc(t('common.refresh'))}</button>
      <button class="btn sm ghost" data-action="files-inbox">${icon('inbox')}${esc(t('files.inbox'))}</button>
    </div>
    <div class="breadcrumb">
      <button data-action="file-goto" data-path="">${icon('folder')} ${esc(workspace?.name || 'workspace')}</button>
      ${crumbs.map((crumb) => `<span>/</span><button data-action="file-goto" data-path="${esc(crumb.path)}">${esc(crumb.name)}</button>`).join('')}
    </div>
    <input type="file" id="file-upload-input" class="hidden" multiple />
    ${
      files.entries?.length
        ? `<div class="list">${files.entries
            .map(
              (entry) => `<div class="list-row">
                <div class="folder-icon ${entry.type === 'dir' ? 'dir' : 'file'}">${icon(entry.type === 'dir' ? 'folder' : 'file')}</div>
                <button class="list-row-main" data-action="file-open" data-type="${esc(entry.type)}" data-path="${esc(entry.path)}">
                  <strong>${esc(entry.name)}</strong>
                  <small>${entry.type === 'dir' ? t('common.open') : `${formatBytes(entry.size)} · ${esc(formatDate(entry.modifiedAt))}`}</small>
                </button>
                <button class="icon-btn" data-action="file-rename" data-path="${esc(entry.path)}" aria-label="${esc(t('files.rename'))}" title="${esc(t('files.rename'))}">${icon('edit')}</button>
                <button class="icon-btn" data-action="file-delete" data-path="${esc(entry.path)}" data-name="${esc(entry.name)}" aria-label="${esc(t('common.delete'))}" title="${esc(t('common.delete'))}">${icon('trash')}</button>
              </div>`
            )
            .join('')}</div>
          ${files.truncated ? `<div class="callout warning">${esc(t('files.truncated'))}</div>` : ''}`
        : emptyBlock('folder', t('files.empty'), '', `<button class="btn primary" data-action="file-upload-click">${icon('upload')}${esc(t('files.upload'))}</button>`)
    }
    <div class="row wrap">
      <button class="btn sm ghost" data-action="files-inbox">${icon('inbox')}${esc(t('files.inbox'))}</button>
    </div>
  </main>`
}

function renderFileViewer(workspace) {
  const file = ui.fileView
  const wsId = route.query.get('ws') || workspace?.id
  const ext = String(file.path || '').split('.').pop()?.toLowerCase() || ''
  const isImage = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].includes(ext)
  const isAudio = ['mp3', 'wav', 'm4a', 'ogg'].includes(ext)
  const isVideo = ['mp4', 'webm', 'mov'].includes(ext)
  let preview = ''
  if (file.binary) {
    if (isImage && file.base64) {
      preview = `<img class="image-preview" src="data:${esc(file.mime || 'image/png')};base64,${file.base64}" alt="${esc(file.name || '')}" />`
    } else if (isAudio && file.base64) {
      preview = `<audio class="media-preview" controls src="data:${esc(file.mime || 'audio/mpeg')};base64,${file.base64}"></audio>`
    } else if (isVideo && file.base64) {
      preview = `<video class="media-preview" controls src="data:${esc(file.mime || 'video/mp4')};base64,${file.base64}"></video>`
    } else {
      preview = `<div class="callout">${esc(t('files.binary'))}</div>`
    }
  } else {
    preview = `<pre class="code-view">${esc(file.text || '')}</pre>`
  }
  return `<main class="page">
    ${pageHead(
      file.name || file.path,
      `${workspace?.name || ''} / ${file.path || ''}`,
      `<button class="btn sm ghost" data-action="file-back">${icon('back')}${esc(t('common.back'))}</button>
       ${!file.binary ? `<button class="btn sm soft" data-action="file-edit">${icon('edit')}${esc(t('files.edit'))}</button>` : ''}
       <button class="btn sm ghost" data-action="file-copy">${icon('copy')}${esc(t('common.copy'))}</button>`
    )}
    <div class="card">
      <div class="meta-line">
        <span>${formatBytes(file.size)}</span>
        <span>· ${esc(formatDate(file.modifiedAt))}</span>
        <span>· ${esc(file.mime || 'file')}</span>
        ${file.truncated ? `<span class="pill warning"><span class="dot"></span>${esc(t('files.truncated', { size: formatBytes(262144) }))}</span>` : ''}
      </div>
      ${preview}
    </div>
    <input type="file" id="file-upload-input" class="hidden" multiple />
  </main>`
}

async function loadFiles({ quiet = false } = {}) {
  if (!client) return
  try {
    const workspaces = await ensureWorkspaces()
    if (!workspaces.length) {
      data.files = { workspaceId: null, path: '', entries: [] }
      ui.loadedKey = currentRouteRenderKey()
      render()
      return
    }
    const ws = route.query.get('ws') || workspaces[0].id
    if (!route.query.get('ws')) route.query.set('ws', ws)
    const dir = route.query.get('path') || ''
    const result = await client.get(`/file/list?workspaceId=${encodeURIComponent(ws)}&path=${encodeURIComponent(dir)}`)
    markOnline()
    data.files = result
    ui.loadedKey = currentRouteRenderKey()
    if (!quiet) render()
  } catch (error) {
    handleLoadError(error)
  }
}

async function loadInbox({ quiet = false } = {}) {
  if (!client) return
  try {
    const result = await client.get('/inbox/status')
    markOnline()
    data.inbox = result
    ui.loadedKey = currentRouteRenderKey()
    render()
  } catch (error) {
    handleLoadError(error)
  }
}

function renderInbox() {
  if (!data.inbox) return `<main class="page">${pageHead(t('files.inboxTitle'))}${loadingBlock()}</main>`
  const inbox = data.inbox
  const files = [...(inbox.files || [])].sort((a, b) => b.uploadedAt - a.uploadedAt)
  return `<main class="page">
    ${pageHead(
      t('files.inboxTitle'),
      `${inbox.count || 0} files · ${formatBytes(inbox.bytes)}`,
      `<button class="btn sm soft" data-action="inbox-upload-click">${icon('upload')}${esc(t('files.upload'))}</button>
       <button class="btn sm danger" data-action="inbox-clear" ${files.length ? '' : 'disabled'}>${icon('trash')}${esc(t('files.clearInbox'))}</button>`
    )}
    <input type="file" id="inbox-upload-input" class="hidden" multiple />
    <div class="card">
      <div class="sub">${esc(t('files.inboxEmpty'))}</div>
      <div class="path">${esc(inbox.dir)}</div>
      <div class="row wrap">
        <button class="btn sm ghost" data-action="files-inbox-back">${icon('back')}${esc(t('files.title'))}</button>
        <button class="btn sm primary" data-action="inbox-upload-click">${icon('upload')}${esc(t('files.uploadToInbox'))}</button>
      </div>
    </div>
    ${
      files.length
        ? `<div class="list">${files
            .map(
              (file) => `<div class="list-row">
                <div class="folder-icon file">${icon('file')}</div>
                <div class="list-row-main">
                  <strong>${esc(file.name)}</strong>
                  <small>${formatBytes(file.size)} · ${esc(formatDate(file.uploadedAt))}${file.fromDevice ? ` · ${esc(file.fromDevice)}` : ''}</small>
                  <small class="path">${esc(file.path)}</small>
                </div>
              </div>`
            )
            .join('')}</div>`
        : emptyBlock('inbox', t('files.inboxEmpty'))
    }
  </main>`
}

async function openFile(path) {
  if (!client || !path) return
  const ws = route.query.get('ws')
  try {
    const result = await client.get(`/file/read?workspaceId=${encodeURIComponent(ws)}&path=${encodeURIComponent(path)}`)
    markOnline()
    if (result.isDirectory) {
      navigate('files', { ws, path })
      return
    }
    ui.fileView = result
    render()
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

async function uploadFilesToWorkspace(fileList) {
  if (!client || !route.query.get('ws')) return
  const ws = route.query.get('ws')
  const dir = route.query.get('path') || ''
  let uploaded = 0
  for (const file of fileList) {
    try {
      await client.uploadFile(file, { workspaceId: ws, dir })
      uploaded += 1
    } catch (error) {
      toast(`${file.name}: ${localizeError(error)}`, 'error')
    }
  }
  if (uploaded) {
    markOnline()
    toast(t('files.uploaded', { name: uploaded === 1 ? fileList[0].name : `${uploaded} files` }), 'success')
    await loadFiles()
  }
}

async function uploadFilesToInbox(fileList) {
  if (!client) return
  let uploaded = 0
  for (const file of fileList) {
    try {
      await client.uploadFile(file, { kind: 'inbox' })
      uploaded += 1
    } catch (error) {
      toast(`${file.name}: ${localizeError(error)}`, 'error')
    }
  }
  if (uploaded) {
    markOnline()
    toast(t('files.uploaded', { name: uploaded === 1 ? fileList[0].name : `${uploaded} files` }), 'success')
    await loadInbox()
  }
}

async function editFileInModal() {
  const file = ui.fileView
  if (!file || file.binary) return
  const ws = route.query.get('ws')
  openModal({
    title: `${t('files.edit')} · ${file.path}`,
    body: `<div class="field"><label>${esc(file.name || '')}</label><textarea id="file-edit-text" class="textarea" rows="16" spellcheck="false" style="font-family:var(--mono);font-size:12.5px">${esc(file.text || '')}</textarea></div>`,
    footer: `<button class="btn ghost" data-modal-close>${esc(t('common.cancel'))}</button><button class="btn primary" id="file-edit-save">${esc(t('files.save'))}</button>`,
    onMount(modal, close) {
      const button = modal.querySelector('#file-edit-save')
      button.addEventListener('click', async () => {
        const content = modal.querySelector('#file-edit-text').value
        button.disabled = true
        button.innerHTML = `<span class="spinner"></span>${esc(t('common.saving'))}`
        try {
          await client.post('/file/create', { workspaceId: ws, path: file.path, content })
          markOnline()
          close()
          toast(t('files.saved'), 'success')
          ui.fileView = await client.get(`/file/read?workspaceId=${encodeURIComponent(ws)}&path=${encodeURIComponent(file.path)}`)
          render()
        } catch (error) {
          toast(localizeError(error), 'error')
          button.disabled = false
          button.textContent = t('files.save')
        }
      })
    }
  })
}

// ── Git ─────────────────────────────────────────────────────────────────

function gitStatusBadge(status) {
  const code = String(status || '??')
  if (code === '??') return `<span class="git-status add">U</span>`
  const letter = code.replace(/\s/g, '').slice(0, 1) || 'M'
  if (letter === 'A') return `<span class="git-status add">A</span>`
  if (letter === 'D') return `<span class="git-status del">D</span>`
  if (letter === 'R' || letter === 'C') return `<span class="git-status mod">${esc(letter)}</span>`
  return `<span class="git-status mod">M</span>`
}

function renderGit() {
  const workspaces = data.workspaces?.workspaces || []
  if (!workspaces.length) return `<main class="page">${pageHead(t('git.title'))}${emptyBlock('folder', t('workspaces.empty'))}</main>`
  const currentWs = route.query.get('ws') || workspaces[0]?.id || ''
  if (!data.git || data.git.workspaceId !== currentWs) {
    return `<main class="page">${pageHead(t('git.title'))}${loadingBlock()}</main>`
  }
  const git = data.git
  if (git.notRepo) {
    return `<main class="page">
      ${pageHead(t('git.title'), workspaces.find((w) => w.id === currentWs)?.name || '')}
      <div class="callout warning">${esc(t('git.noRepo'))}</div>
    </main>`
  }
  const staged = git.staged || 0
  const unstaged = git.unstaged || 0
  const files = git.files || []
  const branches = git.branches || []
  const log = git.log || []
  return `<main class="page">
    ${pageHead(
      t('git.title'),
      `${git.workspaceName || ''}${git.branch ? ` · ${git.branch}` : ''}`,
      `<button class="btn sm ghost" data-action="git-refresh">${icon('refresh')}${esc(t('common.refresh'))}</button>`
    )}
    <div class="row wrap">
      <select id="git-workspace" class="select" style="max-width:300px" data-change="git-workspace" aria-label="${esc(t('git.workspace'))}">${workspaceOptions(currentWs)}</select>
    </div>
    <section class="card">
      <div class="row between wrap">
        <div class="row" style="gap:10px">
          <div class="workspace-icon">${icon('branch')}</div>
          <div>
            <div class="row wrap" style="gap:6px">
              <strong class="mono" style="font-size:14.5px">${esc(git.branch || 'HEAD')}</strong>
              ${git.upstream ? `<span class="tag">${esc(git.upstream)}</span>` : ''}
              ${git.ahead ? pill(t('git.ahead', { n: git.ahead }), 'accent') : ''}
              ${git.behind ? pill(t('git.behind', { n: git.behind }), 'warning') : ''}
              ${git.clean ? pill(t('git.clean'), 'success') : pill(`${files.length} ${t('git.changes').toLowerCase()}`, 'warning')}
            </div>
            ${git.head ? `<div class="meta-line" style="margin-top:4px"><span class="mono">${esc(git.head.shortHash || '')}</span><span class="truncate" style="max-width:340px">${esc(git.head.subject || '')}</span><span>· ${esc(formatTime(git.head.date ? Date.parse(git.head.date) : null))}</span></div>` : ''}
          </div>
        </div>
        <button class="btn sm primary" data-action="git-push" ${git.branch ? '' : 'disabled'}>${icon('upload')}${esc(t('git.push'))}</button>
      </div>
    </section>
    ${
      files.length
        ? `<section class="card">
            <div class="card-head">
              <div><h3>${esc(t('git.changes'))} <span class="muted">(${files.length})</span></h3></div>
              <div class="row" style="gap:6px">
                ${unstaged ? `<button class="btn sm soft" data-action="git-stage-all">${esc(t('git.stageAll'))}</button>` : ''}
                ${staged ? `<button class="btn sm ghost" data-action="git-unstage-all">${esc(t('git.unstageAll'))}</button>` : ''}
              </div>
            </div>
            <div class="list" style="border:0;border-radius:0;background:transparent">
              ${files
                .map(
                  (file) => `<div class="git-file">
                    ${gitStatusBadge(file.status)}
                    <div class="git-file-path">${esc(file.path)}${file.renamedFrom ? `<span class="muted"> ← ${esc(file.renamedFrom)}</span>` : ''}
                      <div class="meta-line" style="margin-top:2px">
                        ${file.staged ? '<span class="pill accent"><span class="dot"></span>' + esc(t('git.staged')) + '</span>' : ''}
                        ${file.unstaged || file.untracked ? '<span class="pill warning"><span class="dot"></span>' + esc(t('git.unstaged')) + '</span>' : ''}
                      </div>
                    </div>
                    <div class="row" style="gap:3px">
                      ${file.unstaged || file.untracked ? `<button class="btn sm ghost" data-action="git-diff" data-path="${esc(file.path)}" data-staged="0">${esc(t('git.diff'))}</button>` : ''}
                      ${file.staged ? `<button class="btn sm ghost" data-action="git-diff" data-path="${esc(file.path)}" data-staged="1">${esc(t('git.staged'))}</button>` : ''}
                      ${file.unstaged || file.untracked ? `<button class="btn sm soft" data-action="git-stage" data-path="${esc(file.path)}">${esc(t('git.stage'))}</button>` : ''}
                      ${file.staged ? `<button class="btn sm ghost" data-action="git-unstage" data-path="${esc(file.path)}">${esc(t('git.unstage'))}</button>` : ''}
                    </div>
                  </div>`
                )
                .join('')}
            </div>
          </section>`
        : `<div class="callout success">${esc(t('git.clean'))} — ${esc(t('git.cleanHint'))}</div>`
    }
    <section class="card">
      <div class="card-head"><h3>${esc(t('git.commit'))}</h3></div>
      <div class="field">
        <label for="git-commit-message">${esc(t('git.commitMessage'))}</label>
        <textarea id="git-commit-message" class="textarea" rows="3" placeholder="${esc(t('git.commitPlaceholder'))}" data-input="git-commit-message">${esc(ui.gitCommitMessage)}</textarea>
      </div>
      <div class="row wrap">
        <button class="btn soft" data-action="git-suggest">${icon('spark')}${esc(t('git.suggest'))}</button>
        <button class="btn primary" data-action="git-commit" ${files.length ? '' : 'disabled'}>${icon('check')}${esc(t('git.commit'))}${staged ? ` (${staged})` : ''}</button>
      </div>
    </section>
    <section class="card">
      <div class="card-head">
        <h3>${esc(t('git.branches'))}</h3>
        <button class="btn sm ghost" data-action="git-new-branch">${icon('plus')}${esc(t('git.newBranch'))}</button>
      </div>
      <div>
        ${branches
          .map(
            (branch) => `<div class="branch-row">
              <div class="grow">
                <div class="row" style="gap:6px"><strong class="mono" style="font-size:12.5px">${esc(branch.name)}</strong>${branch.current ? pill('HEAD', 'success') : ''}</div>
                <small class="muted truncate" style="display:block">${esc(branch.subject || '')}${branch.upstream ? ` · ${esc(branch.upstream)}` : ''}</small>
              </div>
              ${!branch.current ? `<button class="btn sm" data-action="git-checkout" data-branch="${esc(branch.name)}">${esc(t('git.checkout'))}</button>` : ''}
            </div>`
          )
          .join('')}
      </div>
    </section>
    <section class="card">
      <div class="card-head"><h3>${esc(t('git.log'))}</h3></div>
      <div>
        ${log.length
          ? log
              .map(
                (commit) => `<div class="commit-row">
                  <span class="commit-hash">${esc(commit.shortHash || '')}</span>
                  <div class="commit-main">
                    <strong>${esc(commit.subject || '')}</strong>
                    <small>${esc(commit.author || '')} · ${esc(formatTime(commit.date ? Date.parse(commit.date) : null))}</small>
                  </div>
                  <div class="row" style="gap:2px">
                    <button class="icon-btn" data-action="git-show-commit" data-hash="${esc(commit.hash || '')}" title="${esc(t('git.diff'))}" aria-label="${esc(t('git.diff'))}">${icon('eye')}</button>
                    <button class="icon-btn" data-action="copy" data-copy="${esc(commit.hash || '')}" title="${esc(t('git.copyHash'))}" aria-label="${esc(t('git.copyHash'))}">${icon('copy')}</button>
                  </div>
                </div>`
              )
              .join('')
          : emptyBlock('branch', t('git.cleanHint'))}
      </div>
    </section>
  </main>`
}

async function loadGit({ quiet = false } = {}) {
  if (!client) return
  try {
    const workspaces = await ensureWorkspaces()
    if (!workspaces.length) {
      data.git = { workspaceId: null, notRepo: true, files: [], branches: [], log: [] }
      ui.loadedKey = currentRouteRenderKey()
      render()
      return
    }
    const ws = route.query.get('ws') || workspaces[0].id
    if (!route.query.get('ws')) route.query.set('ws', ws)
    try {
      const result = await client.get(`/git/overview?workspaceId=${encodeURIComponent(ws)}`)
      markOnline()
      data.git = result
    } catch (error) {
      if (error.code !== 'network_error' && /not a git repository|not a git/i.test(error.message || '')) {
        data.git = { workspaceId: ws, notRepo: true, files: [], branches: [], log: [] }
      } else {
        throw error
      }
    }
    ui.loadedKey = currentRouteRenderKey()
    if (!quiet) render()
  } catch (error) {
    handleLoadError(error)
  }
}

async function openGitDiff(path, staged) {
  if (!client) return
  const ws = route.query.get('ws')
  try {
    const result = await client.get(
      `/git/diff?workspaceId=${encodeURIComponent(ws)}&path=${encodeURIComponent(path)}&staged=${staged ? '1' : '0'}`
    )
    openModal({
      title: `${staged ? t('git.staged') : t('git.unstaged')} · ${path}`,
      body: renderDiff(result.diff || ''),
      footer: `<button class="btn ghost" data-modal-close>${esc(t('common.close'))}</button>`
    })
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

async function openCommitShow(hash) {
  if (!client || !hash) return
  const ws = route.query.get('ws')
  try {
    const result = await client.get(`/git/show?workspaceId=${encodeURIComponent(ws)}&ref=${encodeURIComponent(hash)}`)
    openModal({
      title: t('git.commitHash', { hash: hash.slice(0, 8) }),
      body: renderDiff(result.diff || ''),
      footer: `<button class="btn ghost" data-modal-close>${esc(t('common.close'))}</button>`
    })
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

async function gitCommit() {
  if (!client || !data.git) return
  const message = ui.gitCommitMessage.trim()
  if (!message) {
    toast(t('git.commitPlaceholder'), 'error')
    document.getElementById('git-commit-message')?.focus()
    return
  }
  const ws = data.git.workspaceId
  const all = !data.git.staged
  try {
    const result = await client.post('/git/commit', { workspaceId: ws, message, all })
    markOnline()
    ui.gitCommitMessage = ''
    toast(t('git.committed', { hash: String(result.hash || '').slice(0, 8) }), 'success')
    await loadGit()
  } catch (error) {
    toast(localizeError(error, 'git.commitError'), 'error')
  }
}

async function gitSuggest() {
  if (!client || !data.git) return
  const button = document.querySelector('[data-action="git-suggest"]')
  if (button) {
    button.disabled = true
    button.innerHTML = `<span class="spinner"></span>${esc(t('git.suggesting'))}`
  }
  try {
    const result = await client.post('/git/commit-message', { workspaceId: data.git.workspaceId })
    markOnline()
    ui.gitCommitMessage = result.message || ''
    render()
  } catch (error) {
    toast(localizeError(error), 'error')
    if (button) {
      button.disabled = false
      button.innerHTML = `${icon('spark')}${esc(t('git.suggest'))}`
    }
  }
}

async function gitPush() {
  const git = data.git
  if (!git?.branch) return
  if (!(await confirmDialog({ title: t('git.push'), message: t('git.pushConfirm', { branch: git.branch }), confirmText: t('git.push') }))) return
  try {
    await client.post('/git/push', { workspaceId: git.workspaceId, branch: git.branch })
    toast(t('git.pushed'), 'success')
    await loadGit({ quiet: true })
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

async function gitCheckout(branch) {
  if (!client || !data.git || !branch) return
  try {
    await client.post('/git/checkout', { workspaceId: data.git.workspaceId, branch })
    toast(t('git.checkout'), 'success')
    await loadGit()
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

async function gitNewBranch() {
  const branch = await promptDialog({
    title: t('git.newBranch'),
    label: t('git.branch'),
    placeholder: 'feature/my-branch',
    confirmText: t('git.createBranch')
  })
  if (!branch || !branch.trim()) return
  try {
    await client.post('/git/checkout', { workspaceId: data.git.workspaceId, branch: branch.trim(), create: true })
    toast(t('git.createBranch'), 'success')
    await loadGit()
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

// ── Automations ─────────────────────────────────────────────────────────

function renderAutomations() {
  const automations = data.automations?.automations || []
  return `<main class="page">
    ${pageHead(
      t('automations.title'),
      `${automations.length} scheduled`,
      `<button class="btn primary" data-action="auto-new">${icon('plus')}${esc(t('automations.new'))}</button>`
    )}
    ${
      automations.length
        ? `<div class="stack">${automations
            .map(
              (auto) => `<div class="auto-card">
                <div class="auto-card-head">
                  <div class="workspace-icon">${icon('clock')}</div>
                  <div class="grow">
                    <div class="row wrap" style="gap:6px">
                      <h4>${esc(auto.name)}</h4>
                      ${auto.enabled === false ? pill(t('plugins.disabled'), '') : pill(t('common.enabled'), 'success')}
                    </div>
                    <div class="meta-line">
                      <span>${esc(auto.agent || 'agent')}</span>
                      <span class="tag">${esc(auto.schedule || '—')}</span>
                      ${auto.timezone ? `<span>${esc(auto.timezone)}</span>` : ''}
                    </div>
                  </div>
                </div>
                <p class="prompt-preview">${esc(auto.prompt || '')}</p>
                <div class="meta-line">
                  ${auto.nextRunAt ? `<span>${esc(t('automations.nextRun', { time: formatDate(auto.nextRunAt) }))}</span>` : ''}
                  ${auto.lastRunAt ? `<span>${esc(t('automations.lastRun', { time: formatTime(auto.lastRunAt) }))}</span>` : ''}
                </div>
                <div class="row wrap" style="gap:6px">
                  <button class="btn sm soft" data-action="auto-run" data-id="${esc(auto.id)}">${icon('play')}${esc(t('automations.runNow'))}</button>
                  <button class="btn sm" data-action="auto-toggle" data-id="${esc(auto.id)}" data-enabled="${auto.enabled === false ? '0' : '1'}">${icon(auto.enabled === false ? 'play' : 'pause')}${esc(auto.enabled === false ? t('common.resume') : t('common.pause'))}</button>
                  <button class="btn sm ghost" data-action="auto-edit" data-id="${esc(auto.id)}">${icon('edit')}${esc(t('automations.edit'))}</button>
                  <button class="btn sm danger" data-action="auto-delete" data-id="${esc(auto.id)}" data-name="${esc(auto.name)}">${icon('trash')}${esc(t('automations.delete'))}</button>
                </div>
              </div>`
            )
            .join('')}</div>`
        : emptyBlock('clock', t('automations.empty'), t('automations.emptyHint'), `<button class="btn primary" data-action="auto-new">${icon('plus')}${esc(t('automations.new'))}</button>`)
    }
  </main>`
}

async function loadAutomations({ quiet = false } = {}) {
  if (!client) return
  try {
    const result = await client.get('/schedule/list')
    markOnline()
    data.automations = result
    ui.loadedKey = currentRouteRenderKey()
    if (!quiet) render()
  } catch (error) {
    handleLoadError(error)
  }
}

async function openAutomationModal(existing = null) {
  if (!client) return
  let catalog = data.scheduleCatalog
  if (!catalog) {
    try {
      const result = await client.get('/schedule/catalog')
      data.scheduleCatalog = result
      catalog = result
    } catch {
      catalog = { presets: [] }
    }
  }
  const presets = catalog.presets || catalog.catalog || []
  const value = existing || { name: '', agent: 'codex', prompt: '', schedule: '0 9 * * *', timezone: '', enabled: true }
  openModal({
    title: existing ? t('automations.editTitle') : t('automations.newTitle'),
    body: `
      <div class="field"><label for="auto-name">${esc(t('automations.name'))}</label><input id="auto-name" class="input" value="${esc(value.name || '')}" placeholder="${esc(t('automations.name'))}" /></div>
      <div class="field"><label for="auto-agent">${esc(t('automations.agent'))}</label>
        <select id="auto-agent" class="select">${COMMON_AGENTS.map((a) => `<option value="${esc(a)}" ${a === (value.agent || 'codex') ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></div>
      <div class="field"><label for="auto-prompt">${esc(t('automations.prompt'))}</label><textarea id="auto-prompt" class="textarea" rows="5" placeholder="${esc(t('automations.promptPlaceholder'))}">${esc(value.prompt || '')}</textarea></div>
      <div class="field"><label for="auto-preset">${esc(t('automations.preset'))}</label>
        <select id="auto-preset" class="select">
          <option value="">${esc(t('automations.customSchedule'))}</option>
          ${presets.map((preset) => `<option value="${esc(preset.schedule)}">${esc(hasKey(`schedule.preset.${preset.id}`) ? t(`schedule.preset.${preset.id}`) : preset.label)}</option>`).join('')}
        </select></div>
      <div class="field"><label for="auto-schedule">${esc(t('automations.schedule'))}</label><input id="auto-schedule" class="input mono" value="${esc(value.schedule || '')}" placeholder="${esc(t('automations.schedulePlaceholder'))}" /></div>
      <div class="field"><label for="auto-tz">${esc(t('automations.timezone'))} <span class="muted">(${esc(t('common.optional'))})</span></label><input id="auto-tz" class="input" value="${esc(value.timezone || '')}" placeholder="${esc(t('automations.timezonePlaceholder'))}" /></div>
      <div class="switch-row"><div><strong>${esc(t('automations.enabled'))}</strong></div><label class="switch"><input id="auto-enabled" type="checkbox" ${value.enabled === false ? '' : 'checked'} /><span></span></label></div>`,
    footer: `<button class="btn ghost" data-modal-close>${esc(t('common.cancel'))}</button><button class="btn primary" id="auto-save">${esc(t('automations.save'))}</button>`,
    onMount(modal, close) {
      const presetSelect = modal.querySelector('#auto-preset')
      const scheduleInput = modal.querySelector('#auto-schedule')
      presetSelect.addEventListener('change', () => {
        if (presetSelect.value) scheduleInput.value = presetSelect.value
      })
      const button = modal.querySelector('#auto-save')
      button.addEventListener('click', async () => {
        const payload = {
          name: modal.querySelector('#auto-name').value.trim(),
          agent: modal.querySelector('#auto-agent').value,
          prompt: modal.querySelector('#auto-prompt').value.trim(),
          schedule: scheduleInput.value.trim(),
          timezone: modal.querySelector('#auto-tz').value.trim(),
          enabled: modal.querySelector('#auto-enabled').checked
        }
        if (!payload.name || !payload.prompt || !payload.schedule) {
          toast(t('automations.required'), 'error')
          return
        }
        button.disabled = true
        button.innerHTML = `<span class="spinner"></span>${esc(t('common.saving'))}`
        try {
          if (existing) {
            await client.post('/schedule/update', { id: existing.id, ...payload })
            toast(t('automations.updated'), 'success')
          } else {
            await client.post('/schedule/create', payload)
            toast(t('automations.created'), 'success')
          }
          close()
          await loadAutomations()
        } catch (error) {
          toast(localizeError(error), 'error')
          button.disabled = false
          button.textContent = t('automations.save')
        }
      })
    }
  })
}

async function automationToggle(id, enabled) {
  try {
    await client.post(enabled ? '/schedule/pause' : '/schedule/resume', { id })
    toast(enabled ? t('automations.paused') : t('automations.resumed'), 'success')
    await loadAutomations({ quiet: true })
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

async function automationRun(id) {
  try {
    await client.post('/schedule/run', { id })
    toast(t('automations.running'), 'success')
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

async function automationDelete(id, name) {
  if (!(await confirmDialog({ title: t('automations.delete'), message: t('automations.deleteConfirm', { name }), confirmText: t('automations.delete'), danger: true }))) return
  try {
    await client.post('/schedule/delete', { id })
    toast(t('toast.deleted'), 'success')
    await loadAutomations()
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

// ── Plugins ─────────────────────────────────────────────────────────────

function renderPlugins() {
  const info = data.plugins || { plugins: [], catalogs: [], self: null }
  const plugins = info.plugins || []
  const catalogs = info.catalogs || []
  const approval = ui.pluginApproval
  return `<main class="page">
    ${pageHead(
      t('plugins.title'),
      t('plugins.installedCount', { n: plugins.length }),
      `<button class="btn sm soft" data-action="plugin-update-all">${icon('refresh')}${esc(t('plugins.updateAll'))}</button>
       <button class="btn sm ghost" data-action="plugins-refresh">${icon('refresh')}${esc(t('common.refresh'))}</button>`
    )}
    ${
      approval
        ? `<div class="card" style="border-color:rgba(245,158,11,.4);background:var(--warning-soft)">
            <div class="row between wrap">
              <div><strong>${esc(t('plugins.approvalNeeded'))}</strong><p class="sub">${esc(approval.message || t('plugins.approvalHint'))}</p></div>
              ${pill(t('plugins.approvalNeeded'), 'warning')}
            </div>
            <div class="field"><label>${esc(t('plugins.fingerprint'))}</label><code class="path" style="display:block;padding:8px;border-radius:8px;background:var(--surface-2);border:1px solid var(--border)">${esc(approval.fingerprint || '—')}</code></div>
            <div class="row wrap">
              <button class="btn primary" data-action="plugin-approve">${icon('shield')}${esc(t('plugins.approveInstall'))}</button>
              <button class="btn ghost" data-action="plugin-approval-cancel">${esc(t('common.cancel'))}</button>
            </div>
          </div>`
        : ''
    }
    <section class="card">
      <div class="card-head"><h3>${esc(t('plugins.install'))}</h3></div>
      <div class="field"><label for="plugin-target">${esc(t('plugins.target'))}</label>
        <input id="plugin-target" class="input" value="${esc(ui.pluginTarget || '')}" placeholder="${esc(t('plugins.targetPlaceholder'))}" autocomplete="off" autocapitalize="off" spellcheck="false" data-input="plugin-target" /></div>
      <div class="row wrap" style="align-items:flex-start">
        <div class="field grow" style="min-width:180px"><label for="plugin-ref">${esc(t('plugins.ref'))} <span class="muted">(${esc(t('common.optional'))})</span></label>
          <input id="plugin-ref" class="input" value="${esc(ui.pluginRef || '')}" placeholder="${esc(t('plugins.refPlaceholder'))}" autocomplete="off" data-input="plugin-ref" /></div>
        <div class="field grow" style="min-width:180px"><label for="plugin-catalog">${esc(t('plugins.catalog'))}</label>
          <select id="plugin-catalog" class="select" data-change="plugin-catalog">
            <option value="">${esc(t('plugins.autoCatalog'))}</option>
            ${catalogs.map((c) => `<option value="${esc(c.id)}" ${ui.pluginCatalog === c.id ? 'selected' : ''}>${esc(c.name || c.id)}</option>`).join('')}
          </select></div>
      </div>
      <div class="row wrap">
        <button class="btn primary" data-action="plugin-install">${icon('download')}${esc(t('plugins.installBtn'))}</button>
        <span class="muted" style="font-size:11.5px">${esc(t('plugins.approvalHint'))}</span>
      </div>
    </section>
    <section class="card">
      <div class="card-head"><h3>${esc(t('plugins.latest'))}</h3></div>
      <div class="stack">
        ${
          plugins.length
            ? plugins
                .map((plugin) => {
                  const disabled = plugin.status === 'disabled'
                  const statusTone = plugin.status === 'running' ? 'accent' : plugin.status === 'errored' ? 'danger' : disabled ? 'warning' : 'success'
                  const statusLabel = plugin.status === 'running' ? t('plugins.running') : disabled ? t('plugins.disabled') : plugin.status === 'errored' ? t('plugins.disabled') : t('plugins.idle')
                  return `<div class="plugin-card">
                    <div class="plugin-head">
                      <div class="workspace-icon">${icon('puzzle')}</div>
                      <div class="grow">
                        <div class="row wrap" style="gap:6px">
                          <h4>${esc(plugin.name || plugin.pluginKey)}</h4>
                          ${pill(statusLabel, statusTone)}
                          ${plugin.official ? pill(t('plugins.official'), 'accent') : ''}
                          ${plugin.isDev ? pill(t('plugins.dev'), 'warning') : ''}
                        </div>
                        <div class="meta-line"><span class="mono">${esc(plugin.pluginKey)}</span><span>· v${esc(plugin.version || '?')}</span><span>· ${esc(plugin.execution || 'plugin')}</span></div>
                        ${plugin.description ? `<p class="prompt-preview" style="margin-top:4px">${esc(plugin.description)}</p>` : ''}
                      </div>
                    </div>
                    <div class="row wrap" style="gap:6px">
                      <button class="btn sm ${disabled ? 'success' : ''}" data-action="plugin-toggle" data-key="${esc(plugin.pluginKey)}" data-enabled="${disabled ? '1' : '0'}">${esc(disabled ? t('plugins.enable') : t('plugins.disable'))}</button>
                      <button class="btn sm soft" data-action="plugin-update" data-key="${esc(plugin.pluginKey)}">${esc(t('plugins.update'))}</button>
                      <button class="btn sm ghost" data-action="plugin-restart" data-key="${esc(plugin.pluginKey)}">${esc(t('plugins.restart'))}</button>
                      <button class="btn sm ghost" data-action="plugin-logs" data-key="${esc(plugin.pluginKey)}">${esc(t('plugins.logs'))}</button>
                      <button class="btn sm danger" data-action="plugin-uninstall" data-key="${esc(plugin.pluginKey)}" data-name="${esc(plugin.name || plugin.pluginKey)}">${esc(t('plugins.uninstall'))}</button>
                    </div>
                  </div>`
                })
                .join('')
            : emptyBlock('puzzle', t('plugins.empty'))
        }
      </div>
    </section>
    <section class="card">
      <div class="card-head"><h3>${esc(t('plugins.catalogs'))}</h3></div>
      ${catalogs.length ? `<div class="meta-line">${catalogs.map((c) => `<span class="tag">${esc(c.name || c.id)}</span>`).join('')}</div>` : `<div class="sub">${esc(t('plugins.noCatalogs'))}</div>`}
    </section>
  </main>`
}

async function loadPlugins({ quiet = false } = {}) {
  if (!client) return
  try {
    const result = await client.get('/plugins')
    markOnline()
    data.plugins = result
    ui.loadedKey = currentRouteRenderKey()
    if (!quiet) render()
  } catch (error) {
    handleLoadError(error)
  }
}

function pluginInstallPayload() {
  return {
    target: (ui.pluginTarget || '').trim(),
    ref: (ui.pluginRef || '').trim(),
    catalog: (ui.pluginCatalog || '').trim()
  }
}

async function installPlugin(approve) {
  const payload = pluginInstallPayload()
  if (!payload.target) {
    toast(t('plugins.target'), 'error')
    return
  }
  const button = document.querySelector('[data-action="plugin-install"], [data-action="plugin-approve"]')
  if (button) {
    button.disabled = true
    button.innerHTML = `<span class="spinner"></span>${esc(t('plugins.installing'))}`
  }
  try {
    await client.post('/plugin/install', {
      target: payload.target,
      ...(payload.ref ? { ref: payload.ref } : {}),
      ...(payload.catalog ? { catalog: payload.catalog } : {}),
      ...(approve ? { approve } : {})
    })
    ui.pluginApproval = null
    ui.pluginTarget = ''
    ui.pluginRef = ''
    toast(t('plugins.installed'), 'success')
    await loadPlugins()
  } catch (error) {
    if (error.code === 'approval_required' || error.code === 'approval_stale') {
      const approvalData = error.data?.approval || error.data || {}
      const fingerprint =
        approvalData.fingerprint || approvalData.approve || (typeof approvalData === 'string' ? approvalData : '')
      ui.pluginApproval = {
        target: payload.target,
        ref: payload.ref,
        catalog: payload.catalog,
        fingerprint,
        message: localizeError(error, 'plugins.approvalHint')
      }
      render()
      toast(t('toast.installApproval'))
    } else {
      toast(localizeError(error), 'error')
      render()
    }
  }
}

async function pluginAction(name, pluginKey, extra = {}) {
  try {
    const routes = {
      enable: '/plugin/enable',
      disable: '/plugin/disable',
      restart: '/plugin/restart',
      uninstall: '/plugin/uninstall',
      update: '/plugin/update'
    }
    await client.post(routes[name], { pluginKey, ...extra })
    markOnline()
    toast(t('plugins.actionDone', { action: t(name === 'enable' ? 'plugins.enable' : name === 'disable' ? 'plugins.disable' : name) }), 'success')
    await loadPlugins()
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

async function showPluginLogs(pluginKey) {
  try {
    const result = await client.post('/plugin/logs', { pluginKey })
    const logs = typeof result.logs === 'string' ? result.logs : JSON.stringify(result.logs || '', null, 2)
    openModal({
      title: `${t('plugins.logsTitle')} · ${pluginKey}`,
      body: `<pre class="log-box">${esc(logs || t('plugins.noLogs'))}</pre>`,
      footer: `<button class="btn ghost" data-modal-close>${esc(t('common.close'))}</button>`
    })
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

// ── Models & accounts ───────────────────────────────────────────────────

function renderModels() {
  const models = data.models?.models || []
  const accounts = data.accounts?.accounts || []
  return `<main class="page">
    ${pageHead(
      t('models.title'),
      countText('models.catalogCountOne', 'models.catalogCountMany', models.length),
      `<button class="btn sm ghost" data-action="models-refresh">${icon('refresh')}${esc(t('common.refresh'))}</button>`
    )}
    <section class="stack">
      <div class="section-title" style="font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.06em">${esc(t('models.agents'))}</div>
      ${
        models.length
          ? models
              .map(
                (entry) => `<div class="model-agent">
                  <div class="model-agent-head">
                    <strong>${esc(entry.agent || 'agent')}</strong>
                    <div class="row" style="gap:6px">${entry.origin ? `<span class="tag">${esc(entry.origin)}</span>` : ''}${entry.error ? pill(t('common.error'), 'warning') : pill(t('models.modelCount', { n: (entry.models || []).length }), 'accent')}</div>
                  </div>
                  ${
                    entry.error
                      ? `<div class="model-item"><small>${esc(entry.error)}</small></div>`
                      : (entry.models || []).length
                        ? entry.models
                            .map(
                              (model) => `<div class="model-item">
                                <strong>${esc(model.label || model.id)}${model.isDefault ? pill(t('models.default'), 'success') : ''}<span class="tag">${esc(model.id)}</span></strong>
                                ${model.description ? `<small>${esc(model.description)}</small>` : ''}
                                ${model.efforts?.length ? `<div class="effort-list">${model.efforts.map((e) => `<span>${esc(e.label || e.value)}</span>`).join('')}</div>` : ''}
                              </div>`
                            )
                            .join('')
                        : `<div class="model-item"><small>${esc(t('models.noModels'))}</small></div>`
                  }
                </div>`
              )
              .join('')
          : emptyBlock('bot', t('models.empty'))
      }
    </section>
    <section class="stack">
      <div class="section-title" style="font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.06em">${esc(t('models.accounts'))}</div>
      ${
        accounts.length
          ? accounts
              .map((provider) => {
                const providerAccounts = provider.accounts || []
                return `<div class="model-agent">
                  <div class="model-agent-head">
                    <strong>${esc(provider.provider)}</strong>
                    ${providerAccounts.length ? pill(countText('models.accountCountOne', 'models.accountCountMany', providerAccounts.length), 'accent') : pill(t('models.noAccounts'), '')}
                  </div>
                  ${
                    providerAccounts.length
                      ? providerAccounts
                          .map((account) => {
                            const active = String(provider.activeAccountId) === String(account.id)
                            return `<div class="model-item">
                              <div class="row between wrap">
                                <div>
                                  <strong>${esc(account.label || account.email || account.name || account.id)}${active ? pill(t('models.active'), 'success') : ''}</strong>
                                  <small>${esc(account.email || account.id)}</small>
                                </div>
                                ${!active ? `<button class="btn sm soft" data-action="account-switch" data-agent="${esc(provider.provider)}" data-account="${esc(account.id)}">${esc(t('models.switch'))}</button>` : ''}
                              </div>
                            </div>`
                          })
                          .join('')
                      : `<div class="model-item"><small>${esc(t('models.noAccounts'))}</small></div>`
                  }
                </div>`
              })
              .join('')
          : emptyBlock('user', t('models.noAccounts'))
      }
    </section>
  </main>`
}

async function loadModels({ quiet = false } = {}) {
  if (!client) return
  try {
    const [models, accounts] = await Promise.all([client.get('/llm/models'), client.get('/accounts')])
    markOnline()
    data.models = models
    data.accounts = accounts
    ui.loadedKey = currentRouteRenderKey()
    if (!quiet) render()
  } catch (error) {
    handleLoadError(error)
  }
}

async function switchAccount(agent, account) {
  try {
    await client.post('/account/select', { agent, account })
    markOnline()
    toast(t('models.switched'), 'success')
    await loadModels({ quiet: true })
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

// ── Subagents ───────────────────────────────────────────────────────────

function renderSubagents() {
  const payload = data.subagents || { subagents: [], source: '' }
  const subagents = payload.subagents || []
  return `<main class="page">
    ${pageHead(
      t('subagents.title'),
      payload.source ? t('subagents.source', { source: payload.source }) : '',
      `<button class="btn sm ghost" data-action="subagents-refresh">${icon('refresh')}${esc(t('common.refresh'))}</button>`
    )}
    ${
      subagents.length
        ? `<div class="stack">${subagents
            .map((worker) => {
              const meta = stateMeta(worker.state)
              return `<div class="worker-card">
                <div class="worker-head">
                  <div class="workspace-icon">${icon('layers')}</div>
                  <div class="grow">
                    <div class="row wrap" style="gap:6px">
                      <h4>${esc(worker.title || t('subagents.worker'))}</h4>
                      ${pill(t(meta.labelKey), meta.tone)}
                    </div>
                    <div class="meta-line">
                      ${worker.agent ? `<span>${esc(worker.agent)}</span>` : ''}
                      ${worker.phase ? `<span>· ${esc(worker.phase)}</span>` : ''}
                      ${worker.updatedAt ? `<span>· ${esc(formatTime(worker.updatedAt))}</span>` : ''}
                    </div>
                    ${worker.id ? `<div class="path" style="margin-top:3px">${esc(worker.id)}</div>` : ''}
                  </div>
                </div>
                <div class="row wrap" style="gap:6px">
                  <button class="btn sm soft" data-action="subagent-prompt" data-id="${esc(worker.id || '')}" data-terminal="${esc(worker.terminalId || '')}">${icon('chat')}${esc(t('subagents.prompt'))}</button>
                  <button class="btn sm danger" data-action="subagent-interrupt" data-id="${esc(worker.id || '')}" data-terminal="${esc(worker.terminalId || '')}">${icon('stop')}${esc(t('subagents.interrupt'))}</button>
                </div>
              </div>`
            })
            .join('')}</div>`
        : emptyBlock('layers', t('subagents.empty'))
    }
  </main>`
}

async function loadSubagents({ quiet = false } = {}) {
  if (!client) return
  try {
    const result = await client.get('/subagents')
    markOnline()
    data.subagents = result
    ui.loadedKey = currentRouteRenderKey()
    if (!quiet) render()
  } catch (error) {
    handleLoadError(error)
  }
}

async function subagentPrompt(id, terminalId) {
  const text = await promptDialog({
    title: t('subagents.promptTitle'),
    label: t('subagents.prompt'),
    placeholder: t('subagents.promptPlaceholder'),
    multiline: true,
    confirmText: t('subagents.send')
  })
  if (!text || !text.trim()) return
  try {
    await client.post('/subagents/prompt', {
      ...(terminalId ? { terminalId } : { id }),
      text: text.trim()
    })
    toast(t('subagents.sent'), 'success')
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

async function subagentInterrupt(id, terminalId) {
  if (!(await confirmDialog({ title: t('subagents.interrupt'), message: t('subagents.interruptConfirm'), confirmText: t('subagents.interrupt'), danger: true }))) return
  try {
    await client.post('/subagents/interrupt', { ...(terminalId ? { terminalId } : { id }) })
    toast(t('subagents.interrupted'), 'success')
    await loadSubagents({ quiet: true })
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

// ── Extensions ──────────────────────────────────────────────────────────

function renderExtensions() {
  const cards = data.extensions?.cards || []
  return `<main class="page">
    ${pageHead(
      t('extensions.title'),
      t('extensions.subtitle'),
      `<button class="btn sm ghost" data-action="extensions-refresh">${icon('refresh')}${esc(t('common.refresh'))}</button>`
    )}
    ${
      cards.length
        ? `<div class="stack">${cards
            .map((card) => {
              const label = featureCardText(card)
              return `<div class="card tight">
                <div class="row between" style="align-items:flex-start">
                  <div class="grow">
                    <strong style="font-size:13.5px;display:block">${esc(label.title)}</strong>
                    <span class="sub">${esc(label.description)}</span>
                  </div>
                  ${pill(card.status === 'ready' ? t('extensions.ready') : card.status === 'partial' ? t('extensions.partial') : t('extensions.off'), card.status === 'ready' ? 'success' : card.status === 'partial' ? 'warning' : '')}
                </div>
              </div>`
            })
            .join('')}</div>`
        : emptyBlock('puzzle', t('extensions.empty'))
    }
  </main>`
}

async function loadExtensions({ quiet = false } = {}) {
  if (!client) return
  try {
    const result = await client.get('/extension/cards')
    markOnline()
    data.extensions = result
    ui.loadedKey = currentRouteRenderKey()
    if (!quiet) render()
  } catch (error) {
    handleLoadError(error)
  }
}

// ── Activity & diagnostics ──────────────────────────────────────────────

function renderActivity() {
  const stats = data.stats || {}
  const activity = [...(data.activity?.activity || [])].reverse()
  const logs = [...(data.logs?.logs || [])].reverse()
  const diag = ui.diagnostics
  return `<main class="page">
    ${pageHead(
      t('activity.title'),
      `${stats.server?.running ? `${t('common.online')} · :${stats.server.port || ''}` : t('common.offline')}`,
      `<button class="btn sm ghost" data-action="activity-refresh">${icon('refresh')}${esc(t('common.refresh'))}</button>`
    )}
    <div class="stat-grid">
      <div class="stat-card"><b>${esc(stats.devices ?? 0)}</b><span>${esc(t('activity.devices'))}</span></div>
      <div class="stat-card"><b>${esc(stats.stats?.requests ?? 0)}</b><span>${esc(t('activity.requests'))}</span></div>
      <div class="stat-card"><b>${esc(stats.stats?.pairings ?? 0)}</b><span>${esc(t('activity.pairings'))}</span></div>
      <div class="stat-card"><b>${esc(stats.stats?.failedAuth ?? 0)}</b><span>${esc(t('activity.failedAuth'))}</span></div>
      <div class="stat-card"><b>${esc(stats.inbox?.count ?? 0)}</b><span>${esc(t('activity.inbox'))}</span></div>
      <div class="stat-card"><b>${esc(formatDuration(stats.uptimeMs || 0))}</b><span>${esc(t('activity.uptime'))}</span></div>
    </div>
    <div class="chips">
      <button class="chip ${ui.activityTab === 'activity' ? 'active' : ''}" data-action="activity-tab" data-tab="activity">${esc(t('activity.title'))}</button>
      <button class="chip ${ui.activityTab === 'logs' ? 'active' : ''}" data-action="activity-tab" data-tab="logs">${esc(t('activity.logs'))}</button>
      <button class="chip ${ui.activityTab === 'diagnostics' ? 'active' : ''}" data-action="activity-tab" data-tab="diagnostics">${esc(t('activity.diagnostics'))}</button>
    </div>
    ${
      ui.activityTab === 'logs'
        ? `<section class="card">
            <div class="card-head">
              <div><h3>${esc(t('activity.serverLogs'))}</h3><p class="sub">${esc(t('activity.lines', { n: logs.length }))}</p></div>
              <button class="btn sm danger" data-action="activity-clear-logs">${icon('trash')}${esc(t('activity.clearLogs'))}</button>
            </div>
            ${logs.length ? `<div class="log-box">${esc(logs.map((line) => `${formatClock(line.at)} [${line.level}] ${line.message}`).join('\n'))}</div>` : emptyBlock('file', t('activity.empty'))}
          </section>`
        : ui.activityTab === 'diagnostics'
          ? `<section class="card">
              <div class="card-head">
                <div><h3>${esc(t('activity.diagnostics'))}</h3><p class="sub">${diag ? (diag.ok ? t('activity.checkOk') : t('activity.checkIssues', { n: diag.checks.filter((c) => !c.ok).length })) : ''}</p></div>
                <button class="btn sm primary" data-action="activity-run-diagnostics">${esc(t('activity.runCheck'))}</button>
              </div>
              ${
                diag
                  ? diag.checks
                      .map(
                        (check) => `<div class="check-row">
                          <span class="check-icon ${check.ok ? '' : 'bad'}">${check.ok ? '✓' : '!'}</span>
                          <div class="check-main"><strong>${esc(diagTitle(check))}</strong><small>${esc(check.detail)}</small></div>
                        </div>`
                      )
                      .join('')
                  : emptyBlock('shield', t('activity.diagnostics'), t('activity.diagEmpty'))
              }
            </section>`
          : `<section class="card">
              <div class="card-head"><h3>${esc(t('activity.title'))}</h3></div>
              ${
                activity.length
                  ? activity
                      .map(
                        (event) => `<div class="activity-row">
                          <span class="activity-dot ${esc(event.kind)}"></span>
                          <div class="activity-main"><strong>${esc(event.title)}</strong>${event.detail ? `<small>${esc(event.detail)}</small>` : ''}</div>
                          <small class="muted" style="white-space:nowrap">${esc(formatTime(event.at))}</small>
                        </div>`
                      )
                      .join('')
                  : emptyBlock('activity', t('activity.empty'))
              }
            </section>`
    }
  </main>`
}

async function loadActivity({ quiet = false } = {}) {
  if (!client) return
  try {
    const [stats, activity, logs] = await Promise.all([
      client.get('/stats/overview'),
      client.get('/activity?limit=100'),
      client.get('/logs?limit=160')
    ])
    markOnline()
    data.stats = stats
    data.activity = activity
    data.logs = logs
    ui.loadedKey = currentRouteRenderKey()
    if (!quiet) render()
  } catch (error) {
    handleLoadError(error)
  }
}

async function runDiagnosticsAction() {
  try {
    const result = await client.get('/diagnostics')
    markOnline()
    ui.diagnostics = result
    ui.activityTab = 'diagnostics'
    render()
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

// ── Devices & connection ────────────────────────────────────────────────

function renderSecurity() {
  const sec = data.security
  if (!sec) return `<main class="page">${pageHead(t('security.title'))}${loadingBlock()}</main>`
  const devices = sec.devices?.devices || []
  const phone = sec.phone || {}
  const conn = sec.connection || {}
  const currentId = phone.device?.id
  const official = sec.official?.devices || []
  return `<main class="page">
    ${pageHead(
      t('security.title'),
      creds?.hostName || '',
      `<button class="btn sm ghost" data-action="security-refresh">${icon('refresh')}${esc(t('common.refresh'))}</button>`
    )}
    <section class="card">
      <div class="card-head">
        <div><h3>${esc(t('security.connection'))}</h3><p class="sub">${esc(t('security.currentConnection'))}</p></div>
        <button class="btn sm soft" data-action="security-edit-url">${icon('edit')}${esc(t('security.editBaseUrl'))}</button>
      </div>
      <div class="path" style="padding:8px 10px;border-radius:9px;background:var(--surface-2);border:1px solid var(--border);word-break:break-all">${esc(creds?.baseUrl || '')}</div>
      <div>
        <div class="kv-row"><span>${esc(t('settings.host'))}</span><span>${esc(phone.server?.host || creds?.hostName || '—')}</span></div>
        <div class="kv-row"><span>${esc(t('settings.instance'))}</span><span class="mono">${esc(creds?.instanceId || '—')}</span></div>
        <div class="kv-row"><span>${esc(t('security.pairingPolicy'))}</span><span>${esc(conn.pairingPolicy === 'deny' ? t('plugins.disabled') : t('common.enabled'))}</span></div>
        <div class="kv-row"><span>${esc(t('security.connectInfo'))}</span><span class="mono" style="font-size:11px">${esc((conn.lanUrls || []).join(', ') || '—')}</span></div>
        ${conn.relay?.configured ? `<div class="kv-row"><span>${esc(t('security.relay'))}</span><span>${esc(conn.relay.connected ? t('common.online') : conn.relay.lastError || t('common.offline'))}</span></div>` : ''}
        ${conn.tunnel?.provider && conn.tunnel.provider !== 'off' ? `<div class="kv-row"><span>${esc(t('security.tunnel'))}</span><span>${esc(conn.tunnel.url || conn.tunnel.error || conn.tunnel.provider)}</span></div>` : ''}
        <div class="kv-row"><span>${esc(t('security.expires'))}</span><span>${esc(creds?.expiresAt ? formatDate(creds.expiresAt) : '—')}</span></div>
      </div>
    </section>
    <section class="card">
      <div class="card-head">
        <div><h3>${esc(t('security.devices'))}</h3><p class="sub">${esc(countText('security.pairedOne', 'security.pairedMany', devices.length))}</p></div>
        <button class="btn sm danger" data-action="security-revoke-all" ${devices.length ? '' : 'disabled'}>${esc(t('security.revokeAll'))}</button>
      </div>
      ${
        devices.length
          ? `<div class="stack">${devices
              .map((device) => {
                const isCurrent = device.id && device.id === currentId
                return `<div class="device-card">
                  <div class="folder-icon ${device.online ? '' : 'file'}">${icon('phone')}</div>
                  <div class="device-main">
                    <strong>${esc(device.name || t('security.phoneFallback'))}${isCurrent ? pill(t('security.thisDevice'), 'accent') : ''}${device.online ? pill(t('common.online'), 'success') : pill(t('common.offline'), '')}</strong>
                    <small>${esc(device.platform || '')}${device.osVersion ? ` ${esc(device.osVersion)}` : ''}${device.appVersion ? ` · app ${esc(device.appVersion)}` : ''} · ${esc(device.channel || 'lan')}</small>
                    <small>${esc(t('security.paired', { time: formatTime(device.createdAt) }))} · ${esc(t('security.lastSeen', { time: formatTime(device.lastSeenAt) }))}${device.lastIp ? ` · ${esc(device.lastIp)}` : ''}</small>
                    <small class="mono">${esc(device.credentialHint || device.keyIdHint || '')}</small>
                  </div>
                  ${!isCurrent ? `<button class="btn sm danger" data-action="security-revoke" data-id="${esc(device.id)}" data-name="${esc(device.name || t('security.phoneFallback'))}">${esc(t('security.revoke'))}</button>` : ''}
                </div>`
              })
              .join('')}</div>`
          : emptyBlock('lock', t('security.devices'))
      }
    </section>
    ${
      official.length
        ? `<section class="card">
            <div class="card-head"><h3>${esc(t('security.officialTitle'))}</h3></div>
            <div class="stack">${official
              .map((device) => {
                const id = String(device.id || device.deviceId || '')
                return `<div class="device-card">
                  <div class="folder-icon">${icon('phone')}</div>
                  <div class="device-main"><strong>${esc(device.name || device.deviceName || id || t('security.orcaDevice'))}</strong><small>${esc([device.platform, device.kind, device.connectionMode].filter(Boolean).join(' · '))}</small></div>
                  ${id ? `<button class="btn sm danger" data-action="security-revoke-official" data-id="${esc(id)}">${esc(t('security.revoke'))}</button>` : ''}
                </div>`
              })
              .join('')}</div>
          </section>`
        : ''
    }
    <button class="btn danger block" data-action="security-unpair">${icon('lock')}${esc(t('security.unpair'))}</button>
    <p class="sub" style="text-align:center">${esc(t('security.unpairConfirm'))}</p>
  </main>`
}

async function loadSecurity({ quiet = false } = {}) {
  if (!client) return
  try {
    const [devices, phone, connection, official] = await Promise.all([
      client.get('/devices'),
      client.get('/phone/status'),
      client.get('/connection-info'),
      client.get('/official/devices').catch(() => ({ devices: [] }))
    ])
    markOnline()
    data.security = { devices, phone, connection, official }
    ui.loadedKey = currentRouteRenderKey()
    if (!quiet) render()
  } catch (error) {
    handleLoadError(error)
  }
}

async function editBaseUrlModal() {
  const current = creds?.baseUrl || ''
  const next = await promptDialog({
    title: t('security.editBaseUrl'),
    label: t('security.baseUrl'),
    value: current,
    placeholder: 'http://192.168.1.20:51887',
    confirmText: t('security.saveAddress')
  })
  if (!next || next.trim() === current) return
  const value = next.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(value)) {
    toast(t('security.invalidAddress'), 'error')
    return
  }
  const old = client.credentials.baseUrl
  client.setBaseUrl(value)
  try {
    await client.get('/status')
    saveCreds({ ...creds, baseUrl: value })
    stopRealtime()
    startRealtime()
    toast(t('security.addressSaved'), 'success')
    render()
  } catch (error) {
    client.setBaseUrl(old)
    toast(localizeError(error), 'error')
  }
}

async function revokeDevice(id, name) {
  if (!(await confirmDialog({ title: t('security.revoke'), message: t('security.revokeConfirm', { name }), confirmText: t('security.revoke'), danger: true }))) return
  try {
    await client.post('/devices/revoke', { id })
    toast(t('toast.saved'), 'success')
    await loadSecurity({ quiet: true })
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

async function revokeAllDevices() {
  if (!(await confirmDialog({ title: t('security.revokeAll'), message: t('security.revokeAllConfirm'), confirmText: t('security.revokeAll'), danger: true }))) return
  try {
    await client.post('/devices/revoke-all', { keepCurrent: false })
  } catch {
    /* the current token may be revoked by this call; clear locally anyway */
  }
  await signOut(t('toast.unpaired'))
}

async function revokeOfficialDevice(id) {
  try {
    const result = await client.post('/official/revoke', { id })
    if (!result.revoked) throw new Error(result.error || t('security.revokeFailed'))
    toast(t('toast.saved'), 'success')
    await loadSecurity({ quiet: true })
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

async function signOut(message) {
  if (client) {
    try {
      await client.post('/device-credential/revoke', {})
    } catch {
      /* ignore */
    }
  }
  stopRealtime()
  clearCreds()
  client = null
  data = emptyData()
  ui.fileView = null
  ui.inbox = null
  ui.pluginApproval = null
  closeModal()
  renderAuth()
  if (message) toast(message)
}

async function unpairThisDevice() {
  if (!(await confirmDialog({ title: t('security.unpair'), message: t('security.unpairConfirm'), confirmText: t('security.unpair'), danger: true }))) return
  await signOut(t('security.unpaired'))
}

// ── Settings ────────────────────────────────────────────────────────────

function notificationStatus() {
  if (!('Notification' in window)) return t('settings.notificationsUnsupported')
  if (Notification.permission === 'granted') return t('settings.notificationsGranted')
  if (Notification.permission === 'denied') return t('settings.notificationsDenied')
  return t('settings.enableNotifications')
}

function renderSettings() {
  const notif = notificationStatus()
  const info = data.settingsInfo?.server || {}
  const langPref = settings.lang === 'zh' || settings.lang === 'en' ? settings.lang : 'auto'
  return `<main class="page">
    ${pageHead(t('settings.title'))}
    <div class="settings-group">
      <div class="settings-group-title">${esc(t('settings.appearance'))}</div>
      <div class="settings-row">
        <div class="label"><strong>${esc(t('settings.theme'))}</strong></div>
        <div class="control">
          <div class="segmented">
            ${['system', 'light', 'dark'].map((theme) => `<button class="${settings.theme === theme ? 'active' : ''}" data-action="theme-set" data-theme="${theme}">${esc(t(theme === 'system' ? 'settings.themeSystem' : theme === 'light' ? 'settings.themeLight' : 'settings.themeDark'))}</button>`).join('')}
          </div>
        </div>
      </div>
      <div class="settings-row">
        <div class="label"><strong>${esc(t('settings.language'))}</strong><small>${esc(t('settings.languageHint'))}</small></div>
        <div class="control">
          <div class="segmented">
            <button class="${langPref === 'auto' ? 'active' : ''}" data-action="lang-set" data-lang="auto">${esc(t('settings.languageAuto'))}</button>
            <button class="${langPref === 'zh' ? 'active' : ''}" data-action="lang-set" data-lang="zh">中文</button>
            <button class="${langPref === 'en' ? 'active' : ''}" data-action="lang-set" data-lang="en">English</button>
          </div>
        </div>
      </div>
    </div>
    <div class="settings-group">
      <div class="settings-group-title">${esc(t('settings.chat'))}</div>
      <div class="settings-row">
        <div class="label"><strong>${esc(t('settings.fontSize'))}</strong><small id="font-size-label">${Number(settings.fontSize) || 14}px</small></div>
        <div class="control"><input id="font-size-input" type="range" min="12" max="20" step="1" value="${Number(settings.fontSize) || 14}" data-input="font-size" /></div>
      </div>
      <div class="settings-row">
        <div class="label"><strong>${esc(t('settings.voiceLanguage'))}</strong><small>${esc(t('settings.voice'))}</small></div>
        <div class="control">
          <select id="voice-lang-select" class="select" data-change="voice-lang">
            ${[['zh-CN', '中文 (普通话)'], ['en-US', 'English (US)'], ['en-GB', 'English (UK)'], ['ja-JP', '日本語'], ['ko-KR', '한국어']].map(([value, label]) => `<option value="${value}" ${settings.voiceLang === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}
          </select>
        </div>
      </div>
    </div>
    <div class="settings-group">
      <div class="settings-group-title">${esc(t('settings.notifications'))}</div>
      <div class="settings-row">
        <div class="label"><strong>${esc(t('settings.enableNotifications'))}</strong><small>${esc(notif)}</small></div>
        <div class="control"><button class="btn sm soft" data-action="notifications-enable">${icon('bell')}${esc(t('common.enabled'))}</button></div>
      </div>
    </div>
    <div class="settings-group">
      <div class="settings-group-title">${esc(t('settings.account'))}</div>
      <div class="settings-row">
        <div class="label"><strong>${esc(t('security.currentConnection'))}</strong><small class="mono" style="overflow-wrap:anywhere">${esc(creds?.baseUrl || '')}</small></div>
        <div class="control"><button class="btn sm" data-action="security-edit-url">${esc(t('common.edit'))}</button></div>
      </div>
      <div class="settings-row">
        <div class="label"><strong>${esc(t('settings.changeConnection'))}</strong><small>${esc(t('settings.changeConnectionHint'))}</small></div>
        <div class="control"><button class="btn sm ghost" data-action="security-edit-url">${esc(t('security.editBaseUrl'))}</button></div>
      </div>
      <div class="settings-row">
        <div class="label"><strong>${esc(t('settings.unpair'))}</strong><small>${esc(t('settings.unpairHint'))}</small></div>
        <div class="control"><button class="btn sm danger" data-action="settings-unpair">${esc(t('settings.unpair'))}</button></div>
      </div>
    </div>
    <div class="settings-group">
      <div class="settings-group-title">${esc(t('settings.about'))}</div>
      <div class="kv-row" style="padding:11px 12px"><span>${esc(t('settings.version'))}</span><span>1.0.1</span></div>
      <div class="kv-row" style="padding:11px 12px"><span>${esc(t('settings.protocol'))}</span><span>E2EE protocol v2</span></div>
      <div class="kv-row" style="padding:11px 12px"><span>${esc(t('settings.instance'))}</span><span class="mono">${esc(creds?.instanceId || '—')}</span></div>
      <div class="kv-row" style="padding:11px 12px"><span>${esc(t('settings.host'))}</span><span>${esc(creds?.hostName || '—')}${info.port ? ` :${info.port}` : ''}</span></div>
      <div class="settings-row">
        <div class="label"><strong>${esc(t('about.title'))}</strong></div>
        <div class="control"><button class="btn sm ghost" data-action="open-about">${esc(t('common.open'))}</button></div>
      </div>
    </div>
  </main>`
}

async function loadSettingsPage() {
  if (!client) return
  try {
    const result = await client.get('/status')
    markOnline()
    data.settingsInfo = result
    ui.loadedKey = currentRouteRenderKey()
    render()
  } catch (error) {
    handleLoadError(error)
  }
}

async function enableNotifications() {
  if (!('Notification' in window)) {
    toast(t('settings.notificationsUnsupported'), 'error')
    return
  }
  try {
    const permission = await Notification.requestPermission()
    settings.notifications = permission === 'granted'
    persistSettings()
    if (permission === 'granted') {
      toast(t('toast.notificationsOn'), 'success')
      client.post('/push-token', { token: 'web-notification' }).catch(() => {})
    } else {
      toast(t('toast.notificationsOff'), 'error')
    }
    render()
  } catch (error) {
    toast(localizeError(error), 'error')
  }
}

// ── More & About ────────────────────────────────────────────────────────

function renderMore() {
  const items = [
    { nav: 'automations', icon: 'clock', title: 'more.automations', hint: 'more.automationsHint' },
    { nav: 'plugins', icon: 'puzzle', title: 'more.plugins', hint: 'more.pluginsHint' },
    { nav: 'models', icon: 'bot', title: 'more.models', hint: 'more.modelsHint' },
    { nav: 'subagents', icon: 'layers', title: 'more.subagents', hint: 'more.subagentsHint' },
    { nav: 'extensions', icon: 'zap', title: 'more.extensions', hint: 'more.extensionsHint' },
    { nav: 'activity', icon: 'activity', title: 'more.activity', hint: 'more.activityHint' },
    { nav: 'security', icon: 'shield', title: 'more.security', hint: 'more.securityHint' },
    { nav: 'settings', icon: 'settings', title: 'more.settings', hint: 'more.settingsHint' },
    { nav: 'about', icon: 'info', title: 'more.about', hint: '' }
  ]
  return `<main class="page">
    ${pageHead(t('more.title'), creds?.hostName || '')}
    <div class="more-grid">
      ${items
        .map(
          (item) => `<button class="more-item" data-nav="${item.nav}">
            <div class="more-icon">${icon(item.icon)}</div>
            <div class="more-main"><strong>${esc(t(item.title))}</strong>${item.hint ? `<small>${esc(t(item.hint))}</small>` : ''}</div>
            ${icon('chevron', 'chevron')}
          </button>`
        )
        .join('')}
    </div>
    <div class="card tight">
      <div class="row between">
        <div class="row" style="gap:8px">${icon('lock', 'chevron')}<span class="sub" style="margin:0">${esc(t('about.protocol'))}</span></div>
      </div>
    </div>
  </main>`
}

function renderAbout() {
  const features = Array.from({ length: 13 }, (_item, index) => t(`about.feature.${index + 1}`))
  return `<main class="page">
    ${pageHead(t('about.title'), t('about.instanceLine', { id: creds?.instanceId || '' }))}
    <section class="card">
      <div class="row" style="gap:12px">
        ${brandMark()}
        <div><strong style="font-size:15px">${esc(t('about.title'))}</strong><p class="sub">${esc(t('app.tagline'))}</p></div>
      </div>
      <p class="sub" style="font-size:13px;color:var(--text-dim)">${esc(t('about.description'))}</p>
      <div class="callout">${esc(t('about.protocol'))}</div>
    </section>
    <section class="card">
      <h3>${esc(t('extensions.title'))}</h3>
      <div class="stack sm">
        ${features.map((feature) => `<div class="check-row"><span class="check-icon">✓</span><div class="check-main"><strong style="font-weight:500">${esc(feature)}</strong></div></div>`).join('')}
      </div>
    </section>
    <section class="card">
      <h3>${esc(t('about.creditsTitle'))}</h3>
      <p class="sub">${esc(t('about.credits'))}</p>
      <div class="kv-row"><span>${esc(t('settings.host'))}</span><span>${esc(creds?.hostName || '—')}</span></div>
      <div class="kv-row"><span>${esc(t('settings.instance'))}</span><span class="mono">${esc(creds?.instanceId || '—')}</span></div>
      <div class="kv-row"><span>${esc(t('settings.protocol'))}</span><span>v2</span></div>
    </section>
    <button class="btn ghost block" data-action="open-settings">${icon('settings')}${esc(t('settings.title'))}</button>
  </main>`
}

// ── Route lifecycle & data loading ──────────────────────────────────────

let routeToken = 0

function handleLoadError(error) {
  if (!error) return
  const code = error.code || ''
  if (code === 'network_error') markOffline(error)
  else if (!['device-revoked', 'device-expired', 'unauthorized'].includes(code)) markOnline()
  if (['device-revoked', 'device-expired', 'unauthorized'].includes(code)) return
  if (!hasRouteData()) {
    routeError = localizeError(error)
    loading.route = false
    if (client && creds) render()
  } else if (code !== 'network_error') {
    toast(localizeError(error), 'error')
  }
}

async function loadRouteData() {
  switch (route.name) {
    case 'sessions':
      await loadSessions()
      break
    case 'chat':
      await loadChat()
      break
    case 'workspaces':
      await loadWorkspaces()
      break
    case 'files':
      if (route.query.get('inbox') === '1') await loadInbox()
      else await loadFiles()
      break
    case 'git':
      await loadGit()
      break
    case 'automations':
      await loadAutomations()
      break
    case 'plugins':
      await loadPlugins()
      break
    case 'models':
      await loadModels()
      break
    case 'subagents':
      await loadSubagents()
      break
    case 'extensions':
      await loadExtensions()
      break
    case 'activity':
      await loadActivity()
      break
    case 'security':
      await loadSecurity()
      break
    case 'settings':
      await loadSettingsPage()
      break
    case 'more':
    case 'about':
    default:
      break
  }
}

async function onRouteEnter() {
  if (!client || !creds) return
  const token = ++routeToken
  stopRouteTimer()
  closeModal()
  route = parseRoute(location.hash)
  routeError = null
  loading.route = true
  ui.loadedKey = null
  ui.fileView = null
  if (route.name === 'chat') {
    data.chat = null
    ui.composer = ''
    ui.attach = null
    ui.attachUploading = false
    ui.chatAutoScroll = true
  }
  if (route.name === 'files' && route.query.get('inbox') !== '1') {
    // Keep cached workspace list for an instant selector.
  }
  if (route.name === 'activity') ui.diagnostics = null
  render()
  try {
    await loadRouteData()
  } catch (error) {
    if (token === routeToken) handleLoadError(error)
  }
  if (token !== routeToken) return
  loading.route = false
  if (!routeError) ui.loadedKey = currentRouteRenderKey()
  render()
  if (!routeError) {
    startRouteTimer()
    if (connection.status === 'online') void flushOfflineQueue()
  }
}

function stopRouteTimer() {
  if (ui.routeTimer) {
    clearInterval(ui.routeTimer)
    ui.routeTimer = null
  }
}

function startRouteTimer() {
  stopRouteTimer()
  if (!client) return
  const visible = () => document.visibilityState !== 'hidden'
  if (route.name === 'chat') {
    ui.routeTimer = setInterval(() => {
      if (visible()) void pollChat()
    }, 1600)
  } else if (route.name === 'sessions') {
    ui.routeTimer = setInterval(() => {
      if (visible()) void loadSessions({ quiet: true })
    }, 8000)
  } else if (route.name === 'workspaces') {
    ui.routeTimer = setInterval(() => {
      if (visible()) void loadWorkspaces({ quiet: true })
    }, 12000)
  } else if (route.name === 'activity') {
    ui.routeTimer = setInterval(() => {
      if (visible()) void loadActivity({ quiet: true })
    }, 8000)
  } else if (route.name === 'security') {
    ui.routeTimer = setInterval(() => {
      if (visible()) void loadSecurity({ quiet: true })
    }, 10000)
  } else if (route.name === 'subagents') {
    ui.routeTimer = setInterval(() => {
      if (visible()) void loadSubagents({ quiet: true })
    }, 5000)
  } else if (route.name === 'automations') {
    ui.routeTimer = setInterval(() => {
      if (visible()) void loadAutomations({ quiet: true })
    }, 15000)
  }
}

async function refreshCurrent() {
  if (!client) return
  try {
    if (route.name === 'chat') {
      await pollChat()
      return
    }
    if (route.name === 'files') {
      if (route.query.get('inbox') === '1') {
        await loadInbox()
      } else if (ui.fileView) {
        const ws = route.query.get('ws')
        ui.fileView = await client.get(`/file/read?workspaceId=${encodeURIComponent(ws)}&path=${encodeURIComponent(ui.fileView.path)}`)
        render()
      } else {
        await loadFiles()
      }
      return
    }
    if (route.name === 'sessions') return await loadSessions()
    if (route.name === 'workspaces') return await loadWorkspaces()
    if (route.name === 'git') return await loadGit()
    if (route.name === 'automations') return await loadAutomations()
    if (route.name === 'plugins') return await loadPlugins()
    if (route.name === 'models') return await loadModels()
    if (route.name === 'subagents') return await loadSubagents()
    if (route.name === 'extensions') return await loadExtensions()
    if (route.name === 'activity') return await loadActivity()
    if (route.name === 'security') return await loadSecurity()
    if (route.name === 'settings') return await loadSettingsPage()
    render()
  } catch (error) {
    handleLoadError(error)
  }
}

// ── Click / input actions ───────────────────────────────────────────────

async function handleAction(action, el, event) {
  if (!action) return
  if (!client && !['copy'].includes(action)) return
  switch (action) {
    case 'refresh':
      await refreshCurrent()
      break
    case 'retry-route':
      routeError = null
      await onRouteEnter()
      break
    case 'copy': {
      const ok = await copyText(el.dataset.copy || '')
      toast(ok ? t('toast.copied') : t('common.error'), ok ? '' : 'error')
      break
    }
    case 'open-about':
      navigate('about')
      break
    case 'open-settings':
      navigate('settings')
      break
    case 'sessions-filter':
      ui.sessionsFilter = el.dataset.filter || 'all'
      render()
      break
    case 'new-session':
      await openNewSessionModal()
      break
    case 'open-session':
      openSession(el.dataset.id)
      break
    case 'chat-rename':
      await renameChat()
      break
    case 'chat-stop':
      await stopChat()
      break
    case 'chat-refresh':
      await pollChat()
      break
    case 'attach-file':
      document.getElementById('chat-attach-input')?.click()
      break
    case 'voice-toggle':
      toggleVoice()
      break
    case 'steer-mode':
      ui.steer = el.dataset.mode === 'steer'
      render()
      break
    case 'remove-attachment':
      ui.attach = null
      render()
      break
    case 'new-workspace':
      await openNewWorkspaceModal()
      break
    case 'workspace-open':
      try {
        await client.post('/workspace/open', { workspaceId: el.dataset.id })
        markOnline()
        toast(t('workspaces.open'), 'success')
      } catch (error) {
        toast(localizeError(error), 'error')
      }
      break
    case 'workspace-session':
      await openNewSessionModal(el.dataset.id)
      break
    case 'workspace-rename':
      await renameWorkspaceById(el.dataset.id, el.dataset.name)
      break
    case 'workspace-delete':
      await deleteWorkspaceById(el.dataset.id, el.dataset.name)
      break
    case 'files-inbox':
      navigate('files', { inbox: '1' })
      break
    case 'files-inbox-back':
      navigate('files', route.query.get('ws') ? { ws: route.query.get('ws') } : {})
      break
    case 'file-upload-click':
      document.getElementById('file-upload-input')?.click()
      break
    case 'inbox-upload-click':
      document.getElementById('inbox-upload-input')?.click()
      break
    case 'inbox-clear':
      if (!(await confirmDialog({ title: t('files.clearInbox'), message: t('files.clearInboxConfirm'), confirmText: t('files.clearInbox'), danger: true }))) break
      try {
        const result = await client.post('/inbox/clear', {})
        toast(t('toast.deleted'), 'success')
        await loadInbox()
        void result
      } catch (error) {
        toast(localizeError(error), 'error')
      }
      break
    case 'file-new': {
      const ws = route.query.get('ws')
      const dir = route.query.get('path') || ''
      const name = await promptDialog({ title: t('files.newFile'), label: t('files.name'), placeholder: t('files.namePlaceholder'), confirmText: t('common.create') })
      if (!name || !name.trim()) break
      try {
        const path = dir ? `${dir}/${name.trim()}` : name.trim()
        await client.post('/file/create', { workspaceId: ws, path, content: '' })
        toast(t('toast.saved'), 'success')
        await loadFiles()
      } catch (error) {
        toast(localizeError(error), 'error')
      }
      break
    }
    case 'file-new-folder': {
      const ws = route.query.get('ws')
      const dir = route.query.get('path') || ''
      const name = await promptDialog({ title: t('files.newFolder'), label: t('files.name'), placeholder: t('files.folderPlaceholder'), confirmText: t('common.create') })
      if (!name || !name.trim()) break
      try {
        const path = dir ? `${dir}/${name.trim()}` : name.trim()
        await client.post('/file/create', { workspaceId: ws, path, directory: true })
        toast(t('toast.saved'), 'success')
        await loadFiles()
      } catch (error) {
        toast(localizeError(error), 'error')
      }
      break
    }
    case 'file-open':
      if (el.dataset.type === 'dir') {
        navigate('files', { ws: route.query.get('ws'), path: el.dataset.path || '' })
      } else {
        await openFile(el.dataset.path)
      }
      break
    case 'file-goto':
      navigate('files', { ws: route.query.get('ws'), path: el.dataset.path || '' })
      break
    case 'file-refresh':
      await loadFiles()
      break
    case 'file-back':
      ui.fileView = null
      render()
      break
    case 'file-edit':
      await editFileInModal()
      break
    case 'file-copy': {
      const text = ui.fileView?.text ?? ui.fileView?.base64 ?? ''
      const ok = await copyText(text)
      toast(ok ? t('toast.copied') : t('common.error'), ok ? '' : 'error')
      break
    }
    case 'file-rename': {
      const ws = route.query.get('ws')
      const current = el.dataset.path
      const newPath = await promptDialog({ title: t('files.renameTitle'), label: t('files.newName'), value: current, confirmText: t('files.rename') })
      if (!newPath || !newPath.trim() || newPath.trim() === current) break
      try {
        await client.post('/file/rename', { workspaceId: ws, path: current, newPath: newPath.trim() })
        ui.fileView = null
        toast(t('toast.saved'), 'success')
        await loadFiles()
      } catch (error) {
        toast(localizeError(error), 'error')
      }
      break
    }
    case 'file-delete': {
      const ws = route.query.get('ws')
      const path = el.dataset.path
      const name = el.dataset.name || path
      if (!(await confirmDialog({ title: t('common.delete'), message: t('files.deleteConfirm', { name }), confirmText: t('common.delete'), danger: true }))) break
      try {
        await client.post('/file/delete', { workspaceId: ws, path, recursive: true })
        if (ui.fileView?.path === path) ui.fileView = null
        toast(t('toast.deleted'), 'success')
        await loadFiles()
      } catch (error) {
        toast(localizeError(error), 'error')
      }
      break
    }
    case 'git-refresh':
      await loadGit()
      break
    case 'git-diff':
      await openGitDiff(el.dataset.path, el.dataset.staged === '1')
      break
    case 'git-show-commit':
      await openCommitShow(el.dataset.hash)
      break
    case 'git-stage':
      try {
        await client.post('/git/stage', { workspaceId: data.git.workspaceId, paths: [el.dataset.path] })
        await loadGit({ quiet: true })
      } catch (error) {
        toast(localizeError(error), 'error')
      }
      break
    case 'git-unstage':
      try {
        await client.post('/git/unstage', { workspaceId: data.git.workspaceId, paths: [el.dataset.path] })
        await loadGit({ quiet: true })
      } catch (error) {
        toast(localizeError(error), 'error')
      }
      break
    case 'git-stage-all':
      try {
        await client.post('/git/stage', { workspaceId: data.git.workspaceId, all: true })
        await loadGit({ quiet: true })
      } catch (error) {
        toast(localizeError(error), 'error')
      }
      break
    case 'git-unstage-all':
      try {
        await client.post('/git/unstage', { workspaceId: data.git.workspaceId, all: true })
        await loadGit({ quiet: true })
      } catch (error) {
        toast(localizeError(error), 'error')
      }
      break
    case 'git-suggest':
      await gitSuggest()
      break
    case 'git-commit':
      await gitCommit()
      break
    case 'git-push':
      await gitPush()
      break
    case 'git-checkout':
      await gitCheckout(el.dataset.branch)
      break
    case 'git-new-branch':
      await gitNewBranch()
      break
    case 'auto-new':
      await openAutomationModal(null)
      break
    case 'auto-edit':
      await openAutomationModal((data.automations?.automations || []).find((a) => a.id === el.dataset.id) || null)
      break
    case 'auto-toggle':
      await automationToggle(el.dataset.id, el.dataset.enabled === '1')
      break
    case 'auto-run':
      await automationRun(el.dataset.id)
      break
    case 'auto-delete':
      await automationDelete(el.dataset.id, el.dataset.name)
      break
    case 'plugins-refresh':
      await loadPlugins()
      break
    case 'plugin-install':
      await installPlugin(null)
      break
    case 'plugin-approve':
      await installPlugin(ui.pluginApproval?.fingerprint || null)
      break
    case 'plugin-approval-cancel':
      ui.pluginApproval = null
      render()
      break
    case 'plugin-update-all':
      try {
        await client.post('/plugin/update', { all: true })
        toast(t('plugins.updating'), 'success')
        await loadPlugins()
      } catch (error) {
        toast(localizeError(error), 'error')
      }
      break
    case 'plugin-toggle':
      await pluginAction(el.dataset.enabled === '1' ? 'enable' : 'disable', el.dataset.key)
      break
    case 'plugin-update':
      await pluginAction('update', el.dataset.key)
      break
    case 'plugin-restart':
      await pluginAction('restart', el.dataset.key)
      break
    case 'plugin-uninstall':
      if (!(await confirmDialog({ title: t('plugins.uninstall'), message: t('plugins.uninstallConfirm', { name: el.dataset.name }), confirmText: t('plugins.uninstall'), danger: true }))) break
      await pluginAction('uninstall', el.dataset.key)
      break
    case 'plugin-logs':
      await showPluginLogs(el.dataset.key)
      break
    case 'models-refresh':
      await loadModels()
      break
    case 'account-switch':
      await switchAccount(el.dataset.agent, el.dataset.account)
      break
    case 'subagents-refresh':
      await loadSubagents()
      break
    case 'subagent-prompt':
      await subagentPrompt(el.dataset.id, el.dataset.terminal)
      break
    case 'subagent-interrupt':
      await subagentInterrupt(el.dataset.id, el.dataset.terminal)
      break
    case 'extensions-refresh':
      await loadExtensions()
      break
    case 'activity-refresh':
      await loadActivity()
      break
    case 'activity-tab':
      ui.activityTab = el.dataset.tab || 'activity'
      render()
      break
    case 'activity-clear-logs':
      if (!(await confirmDialog({ title: t('activity.clearLogs'), message: t('activity.clearLogs') + '?', confirmText: t('activity.clearLogs'), danger: true }))) break
      try {
        await client.post('/logs/clear', {})
        await loadActivity()
        toast(t('toast.deleted'), 'success')
      } catch (error) {
        toast(localizeError(error), 'error')
      }
      break
    case 'activity-run-diagnostics':
      await runDiagnosticsAction()
      break
    case 'security-refresh':
      await loadSecurity()
      break
    case 'security-edit-url':
      await editBaseUrlModal()
      break
    case 'security-revoke':
      await revokeDevice(el.dataset.id, el.dataset.name)
      break
    case 'security-revoke-all':
      await revokeAllDevices()
      break
    case 'security-unpair':
    case 'settings-unpair':
      await unpairThisDevice()
      break
    case 'security-revoke-official':
      await revokeOfficialDevice(el.dataset.id)
      break
    case 'theme-set':
      settings.theme = el.dataset.theme || 'system'
      persistSettings()
      applyAppearance()
      render()
      break
    case 'lang-set':
      settings.lang = el.dataset.lang === 'zh' || el.dataset.lang === 'en' ? el.dataset.lang : 'auto'
      persistSettings()
      applyAppearance()
      render()
      break
    case 'notifications-enable':
      await enableNotifications()
      break
    default:
      break
  }
  void event
}

appRoot.addEventListener('click', (event) => {
  const nav = event.target.closest('[data-nav]')
  if (nav) {
    event.preventDefault()
    const target = nav.dataset.nav
    if (target === 'more') navigate('more')
    else if (target === 'sessions') navigate('sessions')
    else if (target === 'files') navigate('files', route.name === 'files' && route.query.get('ws') ? { ws: route.query.get('ws') } : {})
    else if (target === 'git' && route.name === 'git' && route.query.get('ws')) navigate('git', { ws: route.query.get('ws') })
    else navigate(target)
    return
  }
  const button = event.target.closest('[data-action]')
  if (!button || button.disabled) return
  if (button.tagName === 'A') event.preventDefault()
  void handleAction(button.dataset.action, button, event).catch((error) => {
    toast(localizeError(error), 'error')
  })
})

appRoot.addEventListener('input', (event) => {
  const target = event.target
  if (!target) return
  if (target.id === 'composer-input') {
    ui.composer = target.value
    autoGrowComposer(target)
    updateSendButtonState()
    return
  }
  if (target.dataset.input === 'sessions-query') {
    ui.sessionsQuery = target.value
    render()
    return
  }
  if (target.dataset.input === 'ws-query') {
    ui.wsQuery = target.value
    render()
    return
  }
  if (target.dataset.input === 'git-commit-message') {
    ui.gitCommitMessage = target.value
    return
  }
  if (target.dataset.input === 'plugin-target') {
    ui.pluginTarget = target.value
    return
  }
  if (target.dataset.input === 'plugin-ref') {
    ui.pluginRef = target.value
    return
  }
  if (target.dataset.input === 'font-size') {
    settings.fontSize = Number(target.value) || 14
    persistSettings()
    applyAppearance()
    const label = document.getElementById('font-size-label')
    if (label) label.textContent = `${settings.fontSize}px`
  }
})

appRoot.addEventListener('change', (event) => {
  const target = event.target
  if (!target) return
  if (target.id === 'files-workspace') {
    navigate('files', { ws: target.value })
    return
  }
  if (target.id === 'git-workspace') {
    navigate('git', { ws: target.value })
    return
  }
  if (target.dataset.change === 'plugin-catalog') {
    ui.pluginCatalog = target.value
    return
  }
  if (target.dataset.change === 'voice-lang') {
    settings.voiceLang = target.value
    persistSettings()
    return
  }
  if (target.id === 'chat-attach-input') {
    const file = target.files?.[0]
    target.value = ''
    if (file) void uploadChatAttachment(file)
    return
  }
  if (target.id === 'file-upload-input') {
    const files = [...(target.files || [])]
    target.value = ''
    if (files.length) void uploadFilesToWorkspace(files)
    return
  }
  if (target.id === 'inbox-upload-input') {
    const files = [...(target.files || [])]
    target.value = ''
    if (files.length) void uploadFilesToInbox(files)
  }
})

appRoot.addEventListener('submit', (event) => {
  if (event.target?.id === 'composer-form') {
    event.preventDefault()
    void sendChat()
  }
})

appRoot.addEventListener('keydown', (event) => {
  if (event.target?.id === 'composer-input' && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    void sendChat()
  }
})

window.addEventListener('hashchange', () => {
  if (location.hash.startsWith('#pair=')) {
    const href = location.href
    if (creds && client) {
      void pairFromLink(href)
    } else {
      renderAuth({ pairing: true })
      void pairFromLink(href)
    }
    return
  }
  if (!client || !creds) return
  route = parseRoute(location.hash)
  void onRouteEnter()
})

window.addEventListener('online', () => {
  if (!client) return
  connection.status = 'connecting'
  updateConnUI()
  startRealtime()
  void flushOfflineQueue()
})

window.addEventListener('offline', () => {
  if (!client) return
  connection.status = 'offline'
  connection.error = null
  updateConnUI()
})

document.addEventListener('visibilitychange', () => {
  if (!client || document.visibilityState !== 'visible') return
  if (route.name === 'chat') void pollChat()
  else if (!hasRouteData()) void refreshCurrent()
})

async function boot() {
  applyAppearance()
  try {
    const raw = localStorage.getItem(LS.creds)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && parsed.baseUrl && parsed.token && parsed.deviceKey && parsed.keyId) creds = parsed
    }
  } catch {
    creds = null
  }
  if (location.hash.startsWith('#pair=')) {
    if (creds) {
      const href = location.href
      initClient()
      route = parseRoute('#/sessions')
      history.replaceState(null, '', '#/sessions')
      await onRouteEnter()
      startRealtime()
      void pairFromLink(href)
    } else {
      renderAuth({ pairing: true })
      void pairFromLink(location.href)
    }
    return
  }
  if (creds) {
    initClient()
    if (!location.hash || location.hash === '#' || location.hash === '#/') {
      history.replaceState(null, '', '#/sessions')
    }
    route = parseRoute(location.hash)
    await onRouteEnter()
    startRealtime()
  } else {
    renderAuth()
  }
}

void boot()
