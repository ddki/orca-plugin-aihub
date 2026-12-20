# AI-HUB Mobile — Orca plugin

> A feature-complete Orca port of [dsh-mobile-plugin](https://github.com/WNLUO/dsh-mobile-plugin).
> Scan a QR code, then control your Orca workspace from a phone — sessions, chat, files, Git, plugins, models, automations, subagents and remote computers. No public IP required. Protocol v2 end-to-end encryption throughout.

<p align="center">
  <img src="assets/screenshots/panel-light.png" alt="AI-HUB Mobile desktop panel" width="760" />
</p>

## What it is

An Orca **trusted-worker plugin** named `mobile` that ships:

- **Single desktop HTML panel**: pairing QR/link, device management, LAN/relay/tunnel settings, official Orca Mobile pairing, remote-computer link, activity and logs. The former external Mobile Status panel is merged into an internal **Status** tab right after **Devices**; defaults to Orca/computer language (Chinese/English) with an Auto / 中文 / English selector.
- **Mobile service**: LAN HTTP + encrypted SSE, protocol v2 pairing, E2EE envelopes, device credentials, revocation, expiry, rate limits and replay protection.
- **Responsive mobile PWA**: opens from the pairing link; uses pure-JS noble crypto so E2EE works even on plain-HTTP LAN pages where `crypto.subtle` is unavailable.
- **Internationalization**: the desktop panel (including the built-in Status tab) and mobile PWA are bilingual (Chinese/English) and default to the computer/device language; manual choices are remembered.
- **Self-hosted relay**: dependency-free `relay/server.mjs` (HTTP long-poll reverse tunnel) + plugin relay client, plus optional Cloudflare Quick Tunnel (`cloudflared`) and `frpc` launchers.
- **Official Orca integration**: generate official Orca Mobile pairing QR (`orca pair --mobile`) and remote-computer access links (`orca pair`) from the panel.

## Features

- **Sessions & chat**: list/filter/search/new sessions; Markdown chat view with tool calls; send, queue, steer, stop, rename, attachments, voice dictation, offline send queue; live polling + SSE signals.
- **Workspaces**: list, open in Orca, rename, delete, create worktree, start session.
- **Files & inbox**: browse/read/preview (text, image, audio, video), create/edit/rename/delete, chunked uploads (>512 KB), inbox upload/view/clear.
- **Git**: status, branches, ahead/behind, diffs, commit show/log, stage/unstage single/all, commit, commit-message suggestion, push, checkout/new branch.
- **Automations**: list, create, edit, pause/resume, run now, delete, history.
- **Plugins**: list/catalogs, install with approval fingerprint, update single/all, enable/disable, restart, logs, uninstall.
- **Models & accounts**: model catalogs per agent, managed accounts, switch account.
- **Subagents**: orchestration worker list, send prompt, interrupt (terminal fallback).
- **Approvals**: `agent.tool.before` bridge lets a phone approve/deny within Orca's 2-second hook window (desktop prompt still appears).
- **Connections**: LAN direct (default 51887, auto next free port, fixed-port option), self-hosted relay, cloudflared/frpc, Tailscale/IPv6/custom addresses, official Orca Mobile, remote computer.
- **Security**: exact protocol v2 bytes (shared vectors), one-time tickets, hashed device credentials, 180-day expiry, revoke immediately, replay protection, per-frame encrypted SSE.
- **Language**: the desktop panel (including the Status tab) defaults to `Auto (computer)` using `window.orca.locale` with navigator fallback; the mobile PWA defaults to the device language and offers Auto / 中文 / English in Settings; worker notifications, status bar, commands, activity events, server diagnostics and common mobile error messages are localized. Orca manifest metadata (setting/command titles) remains English because Orca renders fixed manifest strings.

See [docs/feature-matrix.md](docs/feature-matrix.md) for the item-by-item comparison with dsh-mobile-plugin.

## Install / load

```sh
cd orca-plugin-aihub
orca plugin validate .
orca plugin dev load .                 # first call prints an approval fingerprint
orca plugin dev load . --approve ap1-...
```

The status bar shows `Mobile :51887` (or the next free port), the right sidebar gets a single **AI-HUB Mobile** panel (tabs: Overview / Devices / Status / Network / Remote & App / Activity / Logs), and five commands are registered. The plugin icon is a phone; no separate Mobile Status tab is created.

## Pairing

Open the **AI-HUB Mobile** panel on the computer, scan the QR with the phone camera (or copy the link), and open it. Pairing uses a one-time 32-byte ticket and protocol v2; the ticket rotates immediately after one phone pairs. In **More → Devices & connection** you can revoke devices, edit the computer address while keeping credentials, or unpair this phone.

The panel's **Remote & App** tab creates:
- Official Orca Mobile pairing QR/links (`orca pair --mobile`) and lists/revokes official devices.
- Remote-computer access links/QR (`orca pair`) for opening full Orca on another computer.

## Relay

```sh
PORT=8787 RELAY_SECRET='long-random-secret' node relay/server.mjs
```

In panel **Network**, set `Relay server URL` and `Relay shared secret`, then press **Save & connect** — it also applies the URL above and the fallback option and reconnects immediately. Leaving the secret box empty keeps the existing secret; use **Clear secret** to remove it. The pairing link switches to `https://relay/r/<instance>`. Streaming over relay returns `relay_stream_unsupported`, so the mobile client automatically falls back to polling. See [docs/deployment.md](docs/deployment.md).

## API

Full endpoint and protocol reference: [docs/mobile-api.md](docs/mobile-api.md).

## Development

```sh
npm install
npm run typecheck
npm run validate
npm run test        # 22 tests
npm run check
node scripts/relay-smoke.mjs "<pairing link>"
```

Architecture: [docs/architecture.md](docs/architecture.md). Security: [SECURITY.md](SECURITY.md). Privacy: [PRIVACY.md](PRIVACY.md).

## Known differences / limits

- No native AI-HUB iOS/Android binary is included; the mobile client is a PWA and the official Orca Mobile app can be paired from the panel.
- The relay is a self-hosted long-poll HTTP tunnel; SSE falls back to polling through it.
- No bundled public relay fleet, ZeroNews/JDXB/Tailcat/QUIC/P2P sidecars; use a self-hosted relay, cloudflared/frpc or a reachable Tailscale/IPv6 address.
- Approval bridge is limited by Orca's 2-second hook window and the desktop prompt remains.
- Chat updates use interval snapshots + SSE status signals rather than token-by-token streaming.
- Commit message suggestion is heuristic, not model-generated.
- Offline push, OTA/self-update and a third-party mobile extension SDK are not included; Orca's plugin manager handles updates.
- Orca manifest strings (setting labels, command titles) are English-only; technical server logs stay in English while activity events, notifications and diagnostics are localized.

## License & credits

MIT. Protocol v2, test vectors and AI-HUB design reference [WNLUO/dsh-mobile-plugin](https://github.com/WNLUO/dsh-mobile-plugin) (MIT). QR by qrcode-generator (MIT). Pure-JS crypto by @noble/ciphers and @noble/hashes (MIT).
