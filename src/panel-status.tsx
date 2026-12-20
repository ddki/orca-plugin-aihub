// Compact Orca-native status panel with the same worker contract as the full HTML panel.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Code,
  EmptyState,
  Heading,
  KeyValue,
  List,
  ListItem,
  plugin,
  read,
  Row,
  set,
  shell,
  Spinner,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import './protocol'
import type { MobileSnapshot } from './shared/types'

const snapshot = atom<MobileSnapshot | null>(null)
const busy = atom(false)
const error = atom<string | null>(null)

async function refresh(): Promise<void> {
  try {
    set(error, null)
    set(snapshot, await plugin.request('mobile.state'))
  } catch (err) {
    set(error, err instanceof Error ? err.message : String(err))
  }
}

async function run(action: () => Promise<MobileSnapshot>): Promise<void> {
  if (read(busy)) return
  set(busy, true)
  set(error, null)
  try {
    set(snapshot, await action())
  } catch (err) {
    set(error, err instanceof Error ? err.message : String(err))
  } finally {
    set(busy, false)
  }
}

function toggleServer(): Promise<void> {
  const current = read(snapshot)
  return run(() => plugin.request('mobile.server.toggle', { enabled: !(current?.server.running ?? false) }))
}

function regenerate(): Promise<void> {
  return run(() => plugin.request('mobile.regenerate'))
}

function reconnectRelay(): Promise<void> {
  return run(() => plugin.request('mobile.relay.reconnect'))
}

async function openWeb(): Promise<void> {
  const current = read(snapshot)
  const url = current?.pairing.qrPayload || current?.pairing.preferredUrl
  if (!url) return
  try {
    const result = await shell.openExternal(url)
    if (!result.opened) set(error, result.reason === 'cancelled' ? 'Open request was cancelled.' : 'Could not open the browser.')
  } catch (err) {
    set(error, err instanceof Error ? err.message : String(err))
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('mobile.state.changed', (next) => set(snapshot, next))
  )
  void refresh()
}

function relative(ms: number | null | undefined): string {
  if (!ms) return 'never'
  const delta = Math.max(0, Date.now() - ms)
  const seconds = Math.floor(delta / 1000)
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

export default function Panel() {
  const state = read(snapshot)
  const working = read(busy)
  const problem = read(error)

  if (!state) {
    return (
      <Stack gap="md">
        <Heading>AI-HUB Mobile</Heading>
        {problem ? (
          <Callout tone="danger" title="Could not load mobile status">
            {problem}
          </Callout>
        ) : (
          <Row gap="sm" align="center">
            <Spinner label="Loading mobile status" />
            <Text muted>Loading mobile status…</Text>
          </Row>
        )}
        <Button variant="outline" onPress={() => void refresh()}>
          Retry
        </Button>
      </Stack>
    )
  }

  const { server, pairing, relay, tunnel, devices } = state
  const statusText = server.starting ? 'Starting' : server.running ? 'Running' : 'Stopped'
  const statusTone = server.starting ? 'accent' : server.running ? 'success' : server.error ? 'warning' : 'neutral'
  const online = devices.filter((d) => d.online).length

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Stack gap="xs">
          <Heading>AI-HUB Mobile</Heading>
          <Text muted size="xs">
            v{state.version} · {state.hostName}
          </Text>
        </Stack>
        <Badge tone={statusTone}>{statusText}</Badge>
      </Row>

      {problem ? (
        <Callout tone="danger" title="Action failed">
          {problem}
        </Callout>
      ) : null}

      {!server.running && !server.starting ? (
        <Callout tone="warning" title="Mobile server is stopped">
          Turn it on to accept phone connections. E2EE protocol v2 protects every request after pairing.
        </Callout>
      ) : null}

      <Card title="Connection" description="LAN, relay and pairing state">
        <Stack gap="sm">
          <KeyValue
            items={[
              { label: 'Port', value: server.port ? String(server.port) : '—' },
              { label: 'LAN URL', value: pairing.lanUrl || '—', code: true },
              { label: 'Public URL', value: pairing.publicUrl || '—', ...(pairing.publicUrl ? { code: true } : {}) },
              { label: 'Relay', value: relay.configured ? (relay.connected ? 'Connected' : 'Offline') : 'Off', tone: relay.connected ? 'success' : 'neutral' },
              { label: 'Tunnel', value: tunnel.provider === 'off' ? 'Off' : tunnel.running ? tunnel.url || 'Running' : tunnel.error || 'Stopped' },
              { label: 'Paired devices', value: `${devices.length} (${online} online)` },
              { label: 'Pairing policy', value: pairing.policy === 'deny' ? 'Refuse new devices' : 'Accept QR/link' }
            ]}
          />
        </Stack>
      </Card>

      <Row gap="xs" wrap>
        <Button icon={server.running ? 'stop' : 'play'} disabled={working} onPress={() => void toggleServer()}>
          {server.running ? 'Stop server' : 'Start server'}
        </Button>
        <Button variant="outline" icon="refresh" disabled={working} onPress={() => void regenerate()}>
          New pairing code
        </Button>
        <Button variant="outline" icon="plug" disabled={working || !relay.configured} onPress={() => void reconnectRelay()}>
          Reconnect relay
        </Button>
        <Button variant="ghost" icon="globe" disabled={!pairing.qrPayload} onPress={() => void openWeb()}>
          Open mobile web
        </Button>
      </Row>

      {pairing.qrPayload ? (
        <Card title="Pairing link" description="Open the full AI-HUB Mobile panel for the QR code">
          <Stack gap="sm">
            <Text muted size="xs">
              One-time ticket prefix {pairing.ticketPrefix}. The link contains the pairing ticket; share it only with your phone.
            </Text>
            <Code block>{pairing.qrPayload}</Code>
          </Stack>
        </Card>
      ) : null}

      {devices.length === 0 ? (
        <EmptyState
          icon="agent"
          title="No paired devices"
          description="Scan the pairing QR from the AI-HUB Mobile panel or use the official Orca Mobile pairing card."
        />
      ) : (
        <List label="Paired devices">
          {devices.map((device) => (
            <ListItem
              key={device.id}
              icon="agent"
              title={device.name}
              description={`${device.platform} · ${device.online ? 'online' : `last seen ${relative(device.lastSeenAt)}`} · ${device.channel || 'lan'}`}
              current={device.online}
            />
          ))}
        </List>
      )}

      <Card title="Recent activity" description="Latest mobile server events">
        {state.activity.length === 0 ? (
          <Text muted size="xs">
            No activity yet. Start the server or pair a phone.
          </Text>
        ) : (
          <Stack gap="xs">
            {state.activity
              .slice(-4)
              .reverse()
              .map((event, index) => (
                <Row key={`${event.at}-${index}`} justify="between" gap="sm">
                  <Text size="xs" truncate>
                    {event.title}
                  </Text>
                  <Text muted size="xs">
                    {relative(event.at)}
                  </Text>
                </Row>
              ))}
          </Stack>
        )}
      </Card>

      <Row justify="between" align="center">
        <Text muted size="xs">
          Inbox: {state.inbox.count} file(s)
        </Text>
        <Button variant="ghost" size="sm" icon="refresh" disabled={working} onPress={() => void refresh()}>
          Refresh
        </Button>
      </Row>
    </Stack>
  )
}
