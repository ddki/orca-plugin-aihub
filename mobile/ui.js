// DOM helpers, icons, safe markdown and modal/toast primitives for the mobile web client.

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      default:
        return '&#39;'
    }
  })
}

const ICONS = {
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.6"/><path d="M10.2 5.4h3.6"/><path d="M9.2 14.8a4 4 0 0 1 5.6 0M10.6 16.6a2 2 0 0 1 2.8 0"/><circle cx="12" cy="18.2" r=".9" fill="currentColor" stroke="none"/>',
  chat: '<path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.3 8.7 8.7 0 0 1-3.8-.8L3 20l1.3-4.6A8.1 8.1 0 0 1 3.5 11.5 8.4 8.4 0 0 1 12 3.2a8.4 8.4 0 0 1 9 8.3Z"/><path d="M8.2 11.5h.01M12 11.5h.01M15.8 11.5h.01"/>',
  folder: '<path d="M3.5 6.8A2.3 2.3 0 0 1 5.8 4.5h4l2 2.2h6.4a2.3 2.3 0 0 1 2.3 2.3v8.2a2.3 2.3 0 0 1-2.3 2.3H5.8a2.3 2.3 0 0 1-2.3-2.3Z"/>',
  branch: '<circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="8" r="2.2"/><path d="M6 7.2v9.6M18 10.2c0 4.3-4.2 4.4-9.2 5.6"/>',
  more: '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  send: '<path d="M21 3 10.5 13.5"/><path d="m21 3-6.3 18-4.2-7.5L3 9.3Z"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.5-4.3L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.5 4.3L20 16"/><path d="M20 20v-4h-4"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
  mic: '<rect x="9" y="2.5" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5v3.5M8.5 21h7"/>',
  clip: '<path d="m20.5 11.5-8.6 8.6a5.3 5.3 0 0 1-7.5-7.5l9.2-9.2a3.5 3.5 0 0 1 5 5l-9.2 9.2a1.8 1.8 0 0 1-2.5-2.5l8.4-8.4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  plug: '<path d="M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0Z"/><path d="M12 18v4"/>',
  bot: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 8V4M9 14h.01M15 14h.01M9 17h6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  shield: '<path d="M12 3 5 6v6c0 4.4 3 8 7 9 4-1 7-4.6 7-9V6Z"/><path d="m9 12 2 2 4-4"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  dots: '<circle cx="5" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.3" fill="currentColor" stroke="none"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5"/>',
  play: '<path d="m7 4 13 8-13 8Z"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/>',
  inbox: '<path d="M4 4h16v16H4Z"/><path d="M4 13h5l1.5 3h3L15 13h5"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 17v3h16v-3"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
  terminal: '<path d="m5 7 5 5-5 5M12 17h7"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18Z"/>',
  zap: '<path d="M13 2 4 14h7l-1 8 9-12h-7Z"/>',
  puzzle: '<path d="M9 3h6v3a2 2 0 1 0 4 0h2v6h-3a2 2 0 1 0 0 4h3v5H9v-3a2 2 0 1 0-4 0H3V9h3a2 2 0 1 0 0-4H3V3Z"/>',
  layers: '<path d="m12 2 9 5-9 5-9-5Z"/><path d="m3 12 9 5 9-5M3 17l9 5 9-5"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  warning: '<path d="M12 3 2.5 20h19Z"/><path d="M12 9v5M12 17h.01"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  spark: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8Z"/><path d="m19 16 .8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8Z"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l4 2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  code: '<path d="m8 6-6 6 6 6M16 6l6 6-6 6M13 4l-2 16"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  retry: '<path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 4v7h-7"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7-7l-1.2 1.2"/><path d="M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7 7l1.2-1.2"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/>'
  ,
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>'
}

export function icon(name, className = '') {
  const body = ICONS[name] || ICONS.puzzle
  return `<svg class="${esc(className)}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
}

export function brandMark() {
  return `<div class="logo" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><rect x="7" y="2.5" width="10" height="19" rx="2.6" stroke="white" stroke-width="1.7"/><path d="M10.2 5.4h3.6" stroke="white" stroke-width="1.4" stroke-linecap="round"/><path d="M9.2 14.8a4 4 0 0 1 5.6 0M10.6 16.6a2 2 0 0 1 2.8 0" stroke="#dbeafe" stroke-width="1.5" stroke-linecap="round"/><circle cx="12" cy="18.2" r=".9" fill="#dbeafe"/></svg></div>`
}

export function pill(text, tone = '') {
  return `<span class="pill ${esc(tone)}"><span class="dot"></span>${esc(text)}</span>`
}

export function stateMeta(state) {
  const s = String(state || 'unknown')
  if (s === 'working') return { tone: 'accent', dot: 'working', labelKey: 'common.working' }
  if (s === 'blocked') return { tone: 'warning', dot: 'blocked', labelKey: 'common.blocked' }
  if (s === 'waiting') return { tone: 'warning', dot: 'waiting', labelKey: 'common.waiting' }
  if (s === 'done') return { tone: 'success', dot: 'done', labelKey: 'common.done' }
  if (s === 'idle') return { tone: '', dot: '', labelKey: 'common.idle' }
  return { tone: '', dot: '', labelKey: 'common.unknown' }
}

export function relativeTime(ms, t) {
  if (!ms) return '—'
  const diff = Date.now() - Number(ms)
  if (diff < 0) {
    const min = Math.round(-diff / 60000)
    if (min < 60) return `in ${min}m`
    if (min < 1440) return `in ${Math.round(min / 60)}h`
    return `in ${Math.round(min / 1440)}d`
  }
  const sec = Math.floor(diff / 1000)
  if (sec < 15) return t('common.justNow')
  if (sec < 60) return t('common.secondsAgo', { n: sec })
  const min = Math.floor(sec / 60)
  if (min < 60) return t('common.minutesAgo', { n: min })
  const hr = Math.floor(min / 60)
  if (hr < 24) return t('common.hoursAgo', { n: hr })
  return t('common.daysAgo', { n: Math.floor(hr / 24) })
}

export function formatBytes(n) {
  const value = Number(n) || 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
  return `${(value / 1024 / 1024 / 1024).toFixed(1)} GB`
}

export function formatDuration(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const mins = Math.floor((total % 3600) / 60)
  if (days) return `${days}d ${hours}h`
  if (hours) return `${hours}h ${mins}m`
  if (mins) return `${mins}m`
  return `${total}s`
}

export function formatClock(ms) {
  if (!ms) return '—'
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export function formatDate(ms) {
  if (!ms) return '—'
  return new Date(ms).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function inlineMarkdown(escaped) {
  let out = escaped
  out = out.replace(/`([^`\n]+)`/g, '<code>$1</code>')
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`)
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  out = out.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
  return out
}

/** Small, sanitized Markdown renderer for agent replies. */
export function renderMarkdown(source) {
  let text = String(source ?? '').replace(/\r\n/g, '\n')
  const codeBlocks = []
  text = text.replace(/```([\w+-]*)\n?([\s\S]*?)```/g, (_m, lang, code) => {
    const index = codeBlocks.length
    codeBlocks.push(`<pre><code class="lang-${esc(lang || 'text')}">${esc(code.replace(/\n$/, ''))}</code></pre>`)
    return `\u0000CODE${index}\u0000`
  })
  const lines = text.split('\n')
  const html = []
  let listType = null
  let paragraph = []
  let quote = []
  const flushParagraph = () => {
    if (!paragraph.length) return
    html.push(`<p>${inlineMarkdown(esc(paragraph.join('\n'))).replace(/\n/g, '<br/>')}</p>`)
    paragraph = []
  }
  const flushQuote = () => {
    if (!quote.length) return
    html.push(`<blockquote>${inlineMarkdown(esc(quote.join('\n'))).replace(/\n/g, '<br/>')}</blockquote>`)
    quote = []
  }
  const closeList = () => {
    if (listType) {
      html.push(`</${listType}>`)
      listType = null
    }
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed) {
      flushParagraph()
      flushQuote()
      closeList()
      continue
    }
    if (/^\u0000CODE\d+\u0000$/.test(trimmed)) {
      flushParagraph()
      flushQuote()
      closeList()
      const idx = Number(trimmed.replace(/\D/g, ''))
      html.push(codeBlocks[idx] || '')
      continue
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(trimmed)
    if (heading) {
      flushParagraph()
      flushQuote()
      closeList()
      const level = heading[1].length + 1
      html.push(`<h${level}>${inlineMarkdown(esc(heading[2]))}</h${level}>`)
      continue
    }
    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      flushParagraph()
      flushQuote()
      closeList()
      html.push('<hr/>')
      continue
    }
    if (trimmed.startsWith('> ')) {
      flushParagraph()
      closeList()
      quote.push(trimmed.slice(2))
      continue
    }
    // Simple pipe table: header + separator line
    if (trimmed.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      flushParagraph()
      flushQuote()
      closeList()
      const splitRow = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
      const headers = splitRow(line)
      const rows = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitRow(lines[i]))
        i += 1
      }
      i -= 1
      html.push(
        `<table><thead><tr>${headers.map((h) => `<th>${inlineMarkdown(esc(h))}</th>`).join('')}</tr></thead><tbody>${rows
          .map((row) => `<tr>${row.map((c) => `<td>${inlineMarkdown(esc(c))}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`
      )
      continue
    }
    const ul = /^[-*+]\s+(.+)$/.exec(trimmed)
    const ol = /^\d+[.)]\s+(.+)$/.exec(trimmed)
    if (ul || ol) {
      flushParagraph()
      flushQuote()
      const wanted = ul ? 'ul' : 'ol'
      if (listType !== wanted) {
        closeList()
        html.push(`<${wanted}>`)
        listType = wanted
      }
      html.push(`<li>${inlineMarkdown(esc((ul || ol)[1]))}</li>`)
      continue
    }
    if (quote.length) {
      flushQuote()
    }
    closeList()
    paragraph.push(line)
  }
  flushParagraph()
  flushQuote()
  closeList()
  return html.join('')
}

let roots = null

export function ensureRoots() {
  if (roots) return roots
  let toastRoot = document.getElementById('toast-root')
  if (!toastRoot) {
    toastRoot = document.createElement('div')
    toastRoot.id = 'toast-root'
    toastRoot.className = 'toast-stack'
    document.body.appendChild(toastRoot)
  }
  let modalRoot = document.getElementById('modal-root')
  if (!modalRoot) {
    modalRoot = document.createElement('div')
    modalRoot.id = 'modal-root'
    document.body.appendChild(modalRoot)
  }
  roots = { toastRoot, modalRoot }
  return roots
}

export function toast(message, tone = '', duration = 3000) {
  const { toastRoot } = ensureRoots()
  const el = document.createElement('div')
  el.className = `toast ${tone}`
  el.textContent = message
  toastRoot.appendChild(el)
  setTimeout(() => {
    el.style.opacity = '0'
    el.style.transform = 'translateY(-6px)'
    el.style.transition = 'opacity .18s, transform .18s'
    setTimeout(() => el.remove(), 200)
  }, duration)
}

export function closeModal() {
  const { modalRoot } = ensureRoots()
  modalRoot.innerHTML = ''
  document.body.style.overflow = ''
}

export function openModal({ title, body, footer = '', onMount, dismissible = true, className = '' }) {
  const { modalRoot } = ensureRoots()
  modalRoot.innerHTML = `
    <div class="modal-backdrop" data-modal-backdrop>
      <div class="modal ${esc(className)}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="modal-head">
          <h3>${esc(title)}</h3>
          <button class="icon-btn" data-modal-close aria-label="Close">${icon('close')}</button>
        </div>
        <div class="modal-body">${body}</div>
        ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
      </div>
    </div>`
  document.body.style.overflow = 'hidden'
  const backdrop = modalRoot.querySelector('[data-modal-backdrop]')
  const close = () => closeModal()
  modalRoot.querySelectorAll('[data-modal-close]').forEach((btn) => btn.addEventListener('click', close))
  if (dismissible) {
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close()
    })
  }
  const onKey = (event) => {
    if (event.key === 'Escape' && dismissible) {
      document.removeEventListener('keydown', onKey)
      close()
    }
  }
  document.addEventListener('keydown', onKey)
  const modal = modalRoot.querySelector('.modal')
  onMount?.(modal, close)
  const firstInput = modal.querySelector('input, textarea, select')
  if (firstInput && !/hidden/.test(firstInput.type)) setTimeout(() => firstInput.focus(), 60)
  return close
}

export function confirmDialog({ title = '', message, confirmText = 'Confirm', cancelText = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      closeModal()
      resolve(value)
    }
    openModal({
      title: title || confirmText,
      body: `<p style="margin:0;color:var(--text-dim);font-size:14px;line-height:1.5;overflow-wrap:anywhere">${esc(message)}</p>`,
      footer: `<button class="btn ghost" data-cancel>${esc(cancelText)}</button><button class="btn ${danger ? 'danger' : 'primary'}" data-confirm>${esc(confirmText)}</button>`,
      onMount(modal) {
        modal.querySelector('[data-cancel]').addEventListener('click', () => finish(false))
        modal.querySelector('[data-confirm]').addEventListener('click', () => finish(true))
        modal.querySelector('[data-modal-close]')?.addEventListener('click', () => finish(false))
        modal.querySelector('[data-modal-backdrop]')?.addEventListener('click', (event) => {
          if (event.target === modal.parentElement) finish(false)
        })
      }
    })
  })
}

export function promptDialog({ title, label, value = '', placeholder = '', multiline = false, confirmText = 'Save', cancelText = 'Cancel' }) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      closeModal()
      resolve(result)
    }
    openModal({
      title,
      body: `<div class="field"><label>${esc(label)}</label>${
        multiline
          ? `<textarea class="textarea" id="prompt-input" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`
          : `<input class="input" id="prompt-input" value="${esc(value)}" placeholder="${esc(placeholder)}" />`
      }</div>`,
      footer: `<button class="btn ghost" data-cancel>${esc(cancelText)}</button><button class="btn primary" data-ok>${esc(confirmText)}</button>`,
      onMount(modal) {
        const input = modal.querySelector('#prompt-input')
        const submit = () => finish(input.value)
        modal.querySelector('[data-ok]').addEventListener('click', submit)
        modal.querySelector('[data-cancel]').addEventListener('click', () => finish(null))
        modal.querySelector('[data-modal-close]')?.addEventListener('click', () => finish(null))
        modal.querySelector('[data-modal-backdrop]')?.addEventListener('click', (event) => {
          if (event.target === modal.parentElement) finish(null)
        })
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            submit()
          }
        })
      }
    })
  })
}

export async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* fall through */
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

export function renderDiff(diff) {
  if (!diff) return '<div class="empty-state"><span>No diff.</span></div>'
  return `<pre class="diff-view">${String(diff)
    .split('\n')
    .map((line) => {
      const cls = line.startsWith('@@')
        ? 'hunk'
        : line.startsWith('+') && !line.startsWith('+++')
          ? 'add'
          : line.startsWith('-') && !line.startsWith('---')
            ? 'rem'
            : line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('---') || line.startsWith('+++')
              ? 'meta'
              : ''
      return `<span class="diff-line ${cls}">${esc(line) || ' '}</span>`
    })
    .join('')}</pre>`
}
